/**
 * Sauvegardes automatiques de la base SQLite de l'APM.
 *
 *  - Chaque nuit (BACKUP_HOUR, 2 h heure de Paris par défaut) : copie cohérente de la base
 *    (VACUUM INTO, sans arrêter le service), compressée en .sqlite.gz dans BACKUP_DIR
 *    (/app/backups, monté depuis le serveur hôte).
 *  - Test de restauration aussitôt : la copie est décompressée dans un fichier temporaire, ouverte,
 *    contrôlée (PRAGMA quick_check) et ses tables principales comparées à la base en service.
 *  - Rétention : 7 sauvegardes quotidiennes, puis 1 par semaine sur 4 semaines, puis 1 par mois sur 6 mois.
 *  - Échec de la sauvegarde ou du test : mail aux administrateurs.
 *
 * Restaurer : arrêter le conteneur, `gunzip -c apm-AAAAMMJJ-HHMM.sqlite.gz > backend/database.sqlite`, redémarrer.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');

const DIR = process.env.BACKUP_DIR || path.join(__dirname, 'backups');
const HOUR = parseInt(process.env.BACKUP_HOUR || '2', 10);
const TABLES = ['users', 'external_apps', 'nova_keys', 'calendar_closures'];

const parisParts = (d = new Date()) => Object.fromEntries(new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
const stamp = () => { const p = parisParts(); return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}`; };
const fileRe = /^apm-(\d{8})-(\d{4})\.sqlite\.gz$/;

async function ensureTable(db) {
    await db.exec(`CREATE TABLE IF NOT EXISTS backup_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, started_at DATETIME DEFAULT CURRENT_TIMESTAMP, file TEXT, size INTEGER,
        duration_ms INTEGER, status TEXT, check_result TEXT, error TEXT, trigger TEXT)`);
}

function listBackups() {
    if (!fs.existsSync(DIR)) return [];
    return fs.readdirSync(DIR).filter(f => fileRe.test(f)).sort().reverse()
        .map(f => { const st = fs.statSync(path.join(DIR, f)); return { file: f, size: st.size, day: f.match(fileRe)[1] }; });
}

/** Fichiers à garder : 7 derniers jours distincts, 1 par semaine (4), 1 par mois (6). */
function retentionKeep(files) {
    const keep = new Set(), days = new Set(), weeks = new Set(), months = new Set();
    for (const f of files) {   // du plus récent au plus ancien
        const d = f.day, dt = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T12:00:00Z`);
        const week = `${dt.getUTCFullYear()}-${Math.floor((dt - new Date(Date.UTC(dt.getUTCFullYear(), 0, 1))) / 6048e5)}`;
        const month = d.slice(0, 6);
        if (days.size < 7 && !days.has(d)) { days.add(d); keep.add(f.file); continue; }
        if (weeks.size < 4 && !weeks.has(week) && !days.has(d)) { weeks.add(week); keep.add(f.file); continue; }
        if (months.size < 6 && !months.has(month)) { months.add(month); keep.add(f.file); }
    }
    return keep;
}

async function restoreTest(db, gzFile) {
    const sqlite3 = require('sqlite3');
    const { open } = require('sqlite');
    const tmp = path.join(DIR, `.restore-test-${process.pid}.sqlite`);
    try {
        await pipeline(fs.createReadStream(gzFile), zlib.createGunzip(), fs.createWriteStream(tmp));
        const copy = await open({ filename: tmp, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
        try {
            const qc = await copy.get('PRAGMA quick_check');
            if (Object.values(qc)[0] !== 'ok') throw new Error(`contrôle d'intégrité : ${Object.values(qc)[0]}`);
            const diffs = [];
            for (const t of TABLES) {
                const a = await copy.get(`SELECT COUNT(*) n FROM ${t}`).catch(() => null);
                const b = await db.get(`SELECT COUNT(*) n FROM ${t}`).catch(() => null);
                if (a && b && a.n !== b.n) diffs.push(`${t} ${a.n}/${b.n}`);
                if (!a && b) diffs.push(`${t} absente`);
            }
            const logs = await copy.get('SELECT COUNT(*) n FROM proxy_logs').catch(() => ({ n: '?' }));
            return `intégrité ok · ${logs.n} journaux${diffs.length ? ` · écarts depuis la copie : ${diffs.join(', ')}` : ' · tables identiques'}`;
        } finally { await copy.close(); }
    } finally { fs.rmSync(tmp, { force: true }); }
}

let running = false;
async function runBackup(app, db, trigger = 'auto') {
    if (running) throw new Error('Sauvegarde déjà en cours');
    running = true;
    const t0 = Date.now();
    fs.mkdirSync(DIR, { recursive: true });
    const name = `apm-${stamp()}.sqlite.gz`, raw = path.join(DIR, `.vacuum-${process.pid}.sqlite`), out = path.join(DIR, name);
    try {
        fs.rmSync(raw, { force: true });
        await db.exec(`VACUUM INTO '${raw.replace(/'/g, "''")}'`);
        await pipeline(fs.createReadStream(raw), zlib.createGzip({ level: 6 }), fs.createWriteStream(out));
        fs.rmSync(raw, { force: true });
        const check = await restoreTest(db, out);
        const size = fs.statSync(out).size;
        // Rétention
        const all = listBackups(), keep = retentionKeep(all);
        const removed = all.filter(f => !keep.has(f.file));
        for (const f of removed) fs.rmSync(path.join(DIR, f.file), { force: true });
        await db.run('INSERT INTO backup_runs (file, size, duration_ms, status, check_result, trigger) VALUES (?, ?, ?, ?, ?, ?)', [name, size, Date.now() - t0, 'ok', check, trigger]);
        console.log(`[BACKUP] ${name} (${(size / 1048576).toFixed(1)} Mo, ${Date.now() - t0} ms) — ${check}${removed.length ? ` — ${removed.length} ancienne(s) supprimée(s)` : ''}`);
        return { file: name, size, check, removed: removed.length };
    } catch (e) {
        fs.rmSync(raw, { force: true });
        await db.run('INSERT INTO backup_runs (file, duration_ms, status, error, trigger) VALUES (?, ?, ?, ?, ?)', [name, Date.now() - t0, 'error', e.message, trigger]).catch(() => {});
        console.error('[BACKUP] Échec :', e.message);
        app.locals.notifySecurity?.({ action: 'Échec de la sauvegarde de la base APM', keyName: name, actor: "sauvegarde automatique de l'APM",
            details: [`Erreur : ${e.message}`, `Dossier : ${DIR}`], sensitive: true,
            footer: "Alerte automatique de l'APM (sauvegardes). Vérifiez l'espace disque et le dossier de sauvegarde sur le serveur." });
        throw e;
    } finally { running = false; }
}

module.exports = async function setupBackups(app, db, authenticateAdmin) {
    await ensureTable(db);
    // Planification : chaque jour à BACKUP_HOUR (Paris), une seule fois par jour
    const tick = async () => {
        const p = parisParts();
        if (Number(p.hour) < HOUR) return;
        const today = `${p.year}${p.month}${p.day}`;
        const done = await db.get("SELECT 1 FROM backup_runs WHERE status = 'ok' AND trigger = 'auto' AND file LIKE ?", [`apm-${today}-%`]);
        if (!done && !running) runBackup(app, db, 'auto').catch(() => {});
    };
    setTimeout(tick, 5 * 60 * 1000);
    setInterval(tick, 15 * 60 * 1000);

    app.get('/api/admin/backups', authenticateAdmin, async (req, res) => {
        const runs = await db.all('SELECT * FROM backup_runs ORDER BY id DESC LIMIT 30');
        const files = listBackups();
        res.json({ dir: DIR, hour: HOUR, files, runs, total_size: files.reduce((s, f) => s + f.size, 0), last_ok: runs.find(r => r.status === 'ok') || null });
    });
    app.post('/api/admin/backups/run', authenticateAdmin, async (req, res) => {
        try { res.json(await runBackup(app, db, `manuel (${req.user?.username || '?'})`)); } catch (e) { res.status(500).json({ error: e.message }); }
    });
    app.locals.backupStatus = async () => (await db.get('SELECT * FROM backup_runs ORDER BY id DESC LIMIT 1')) || null;
};
module.exports.retentionKeep = retentionKeep;
