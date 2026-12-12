/**
 * Sauvegardes automatiques des bases SQLite de l'APM.
 *
 *  - Chaque nuit (BACKUP_HOUR, 2 h heure de Paris par défaut) : copie cohérente des deux bases
 *    (VACUUM INTO, sans arrêter le service), compressées dans BACKUP_DIR (/app/backups, monté depuis
 *    le serveur hôte) :
 *      apm-AAAAMMJJ-HHMM.sqlite.gz       base opérationnelle (configuration, clés, utilisateurs…)
 *      apm-logs-AAAAMMJJ-HHMM.sqlite.gz  base des journaux (proxy_logs, proxy_logs_daily, admin_audit)
 *  - Test de restauration aussitôt : chaque copie est décompressée dans un fichier temporaire, ouverte,
 *    contrôlée (PRAGMA quick_check) ; les tables principales sont comparées à la base en service.
 *  - Rétention : 7 sauvegardes quotidiennes, puis 1 par semaine sur 4 semaines, puis 1 par mois sur 6 mois
 *    (appliquée séparément aux deux séries de fichiers, avec le même résultat pour une même date).
 *  - Échec de la sauvegarde ou du test : mail aux administrateurs.
 *
 * Restaurer : arrêter le conteneur, puis dans le dossier des données (DB_PATH / LOGS_DB_PATH) :
 *   gunzip -c apm-AAAAMMJJ-HHMM.sqlite.gz > database.sqlite
 *   gunzip -c apm-logs-AAAAMMJJ-HHMM.sqlite.gz > logs.sqlite
 * supprimer les éventuels database.sqlite-wal/-shm et logs.sqlite-wal/-shm, redémarrer.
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
const logsFileRe = /^apm-logs-(\d{8})-(\d{4})\.sqlite\.gz$/;
const logsNameFor = (mainName) => mainName.replace(/^apm-/, 'apm-logs-');

async function ensureTable(db) {
    await db.exec(`CREATE TABLE IF NOT EXISTS backup_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, started_at DATETIME DEFAULT CURRENT_TIMESTAMP, file TEXT, size INTEGER,
        duration_ms INTEGER, status TEXT, check_result TEXT, error TEXT, trigger TEXT)`);
    // Sauvegarde de la base des journaux (fichier séparé depuis la séparation des bases).
    const cols = (await db.all('PRAGMA main.table_info(backup_runs)')).map(c => c.name);
    if (!cols.includes('logs_file')) await db.exec('ALTER TABLE backup_runs ADD COLUMN logs_file TEXT');
    if (!cols.includes('logs_size')) await db.exec('ALTER TABLE backup_runs ADD COLUMN logs_size INTEGER');
}

const listFiles = (re) => !fs.existsSync(DIR) ? [] : fs.readdirSync(DIR).filter(f => re.test(f)).sort().reverse()
    .map(f => { const st = fs.statSync(path.join(DIR, f)); return { file: f, size: st.size, day: f.match(re)[1] }; });

/** Sauvegardes de la base opérationnelle, avec la sauvegarde des journaux associée (logs_file / logs_size). */
function listBackups() {
    const logs = new Map(listFiles(logsFileRe).map(f => [f.file, f]));
    return listFiles(fileRe).map(f => {
        const l = logs.get(logsNameFor(f.file));
        return { ...f, logs_file: l ? l.file : null, logs_size: l ? l.size : null };
    });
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

/** Décompresse une sauvegarde dans un fichier temporaire, l'ouvre en lecture et la contrôle. */
async function withRestoredCopy(gzFile, tag, fn) {
    const sqlite3 = require('sqlite3');
    const { open } = require('sqlite');
    const tmp = path.join(DIR, `.restore-test-${tag}-${process.pid}.sqlite`);
    try {
        await pipeline(fs.createReadStream(gzFile), zlib.createGunzip(), fs.createWriteStream(tmp));
        const copy = await open({ filename: tmp, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
        try {
            const qc = await copy.get('PRAGMA quick_check');
            if (Object.values(qc)[0] !== 'ok') throw new Error(`contrôle d'intégrité (${tag}) : ${Object.values(qc)[0]}`);
            return await fn(copy);
        } finally { await copy.close(); }
    } finally { fs.rmSync(tmp, { force: true }); }
}

async function restoreTest(db, gzFile, logsGzFile) {
    const { diffs, legacyLogs } = await withRestoredCopy(gzFile, 'main', async (copy) => {
        const diffs = [];
        for (const t of TABLES) {
            const a = await copy.get(`SELECT COUNT(*) n FROM ${t}`).catch(() => null);
            const b = await db.get(`SELECT COUNT(*) n FROM main.${t}`).catch(() => null);
            if (a && b && a.n !== b.n) diffs.push(`${t} ${a.n}/${b.n}`);
            if (!a && b) diffs.push(`${t} absente`);
        }
        // Ancienne base unique (journaux encore dans main) : compte conservé pour information.
        const legacyLogs = logsGzFile ? null : await copy.get('SELECT COUNT(*) n FROM proxy_logs').catch(() => ({ n: '?' }));
        return { diffs, legacyLogs };
    });
    let logsInfo;
    if (logsGzFile) {
        logsInfo = await withRestoredCopy(logsGzFile, 'logs', async (copy) => {
            const n = async (t) => (await copy.get(`SELECT COUNT(*) n FROM ${t}`).catch(() => ({ n: '?' }))).n;
            return `${await n('proxy_logs')} journaux · ${await n('admin_audit')} actions d'administration`;
        });
    } else {
        logsInfo = `${legacyLogs.n} journaux`;
    }
    return `intégrité ok · ${logsInfo}${diffs.length ? ` · écarts depuis la copie : ${diffs.join(', ')}` : ' · tables identiques'}`;
}

const hasLogsSchema = async (db) => (await db.all('PRAGMA database_list')).some(d => d.name === 'logs');

async function vacuumInto(db, schema, raw, out) {
    fs.rmSync(raw, { force: true });
    await db.exec(`VACUUM ${schema} INTO '${raw.replace(/'/g, "''")}'`);
    await pipeline(fs.createReadStream(raw), zlib.createGzip({ level: 6 }), fs.createWriteStream(out));
    fs.rmSync(raw, { force: true });
    return fs.statSync(out).size;
}

let running = false;
async function runBackup(app, db, trigger = 'auto') {
    if (running) throw new Error('Sauvegarde déjà en cours');
    running = true;
    const t0 = Date.now();
    fs.mkdirSync(DIR, { recursive: true });
    const name = `apm-${stamp()}.sqlite.gz`, out = path.join(DIR, name);
    const logsName = logsNameFor(name), logsOut = path.join(DIR, logsName);
    const raw = path.join(DIR, `.vacuum-${process.pid}.sqlite`), rawLogs = path.join(DIR, `.vacuum-logs-${process.pid}.sqlite`);
    try {
        const size = await vacuumInto(db, 'main', raw, out);
        const withLogs = await hasLogsSchema(db);
        const logsSize = withLogs ? await vacuumInto(db, 'logs', rawLogs, logsOut) : null;
        const check = await restoreTest(db, out, withLogs ? logsOut : null);
        // Rétention (séparément pour chaque série ; mêmes dates conservées)
        const removed = [];
        for (const re of [fileRe, logsFileRe]) {
            const all = listFiles(re), keep = retentionKeep(all);
            for (const f of all.filter(f => !keep.has(f.file))) { fs.rmSync(path.join(DIR, f.file), { force: true }); removed.push(f.file); }
        }
        const removedMain = removed.filter(f => fileRe.test(f)).length;
        await db.run('INSERT INTO backup_runs (file, size, duration_ms, status, check_result, trigger, logs_file, logs_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [name, size, Date.now() - t0, 'ok', check, trigger, withLogs ? logsName : null, logsSize]);
        const mo = (n) => (n / 1048576).toFixed(1);
        console.log(`[BACKUP] ${name} (${mo(size)} Mo)${withLogs ? ` + ${logsName} (${mo(logsSize)} Mo)` : ''}, ${Date.now() - t0} ms — ${check}${removed.length ? ` — ${removed.length} ancien(s) fichier(s) supprimé(s)` : ''}`);
        return { file: name, size, check, removed: removedMain, logs_file: withLogs ? logsName : null, logs_size: logsSize, removed_files: removed.length };
    } catch (e) {
        fs.rmSync(raw, { force: true });
        fs.rmSync(rawLogs, { force: true });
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
        const logsTotal = listFiles(logsFileRe).reduce((s, f) => s + f.size, 0);
        const mainTotal = files.reduce((s, f) => s + f.size, 0);
        // total_size : place occupée par toutes les sauvegardes (opérationnelle + journaux).
        res.json({ dir: DIR, hour: HOUR, files, runs, total_size: mainTotal + logsTotal, main_total_size: mainTotal, logs_total_size: logsTotal, last_ok: runs.find(r => r.status === 'ok') || null });
    });
    app.post('/api/admin/backups/run', authenticateAdmin, async (req, res) => {
        try { res.json(await runBackup(app, db, `manuel (${req.user?.username || '?'})`)); } catch (e) { res.status(500).json({ error: e.message }); }
    });
    app.locals.backupStatus = async () => (await db.get('SELECT * FROM backup_runs ORDER BY id DESC LIMIT 1')) || null;
};
module.exports.retentionKeep = retentionKeep;
