/**
 * Initialisation d'un backend à partir d'un instantané complet d'un pair.
 *
 * beforeOpen({ mainPath, logsPath }) est appelé par db.js AVANT l'ouverture des bases :
 *  - si une resynchronisation a été téléchargée (*.incoming) : remplacement des fichiers ;
 *  - sinon, nœud vide (pas de base opérationnelle) + CLUSTER_SECRET + CLUSTER_BOOTSTRAP_FROM :
 *    téléchargement de l'instantané (base opérationnelle puis journaux), en attendant le pair jusqu'à ~5 min.
 * Un fichier marqueur (<base>.bootstrap.json) indique ensuite à setup() de remettre à zéro l'état de
 * réplication propre au nœud (finalizeBootstrap).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rmIfExists = (f) => { try { fs.unlinkSync(f); } catch (e) { if (e.code !== 'ENOENT') throw e; } };
const SQLITE_MAGIC = Buffer.from('SQLite format 3\u0000', 'latin1');

function checkSqliteFile(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const buf = Buffer.alloc(16);
        fs.readSync(fd, buf, 0, 16, 0);
        if (!buf.equals(SQLITE_MAGIC)) throw new Error(`${path.basename(file)} : fichier reçu invalide (pas une base SQLite)`);
    } finally { fs.closeSync(fd); }
}

/** Télécharge un instantané (?db=main|logs) dans `target` ; renvoie les en-têtes utiles. */
async function downloadOne(baseUrl, which, target) {
    const axios = require('axios');
    const part = `${target}.part`;
    rmIfExists(part);
    const res = await axios.get(`${baseUrl.replace(/\/+$/, '')}/api/cluster/snapshot`, {
        params: { db: which },
        headers: { 'X-Cluster-Token': config.secret(), 'X-Cluster-Node': config.nodeId() },
        responseType: 'stream',
        timeout: 0,
        maxContentLength: Infinity,
        validateStatus: () => true,
    });
    if (res.status !== 200) {
        let body = '';
        for await (const ch of res.data) { body += ch; if (body.length > 500) break; }
        throw new Error(`instantané ${which} : HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(part);
        res.data.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        res.data.pipe(out);
    });
    const expected = Number(res.headers['content-length']);
    const size = fs.statSync(part).size;
    if (Number.isFinite(expected) && expected > 0 && size !== expected) throw new Error(`instantané ${which} incomplet (${size}/${expected} octets)`);
    checkSqliteFile(part);
    return { part, size, headers: res.headers };
}

/**
 * Télécharge l'instantané complet d'un pair dans <mainPath>.incoming / <logsPath>.incoming + marqueur.
 * Les fichiers .incoming ne sont mis en place qu'au prochain démarrage (swapIncoming).
 */
async function downloadSnapshot(baseUrl, { mainPath, logsPath }) {
    const t0 = Date.now();
    const main = await downloadOne(baseUrl, 'main', `${mainPath}.incoming`);
    const logs = await downloadOne(baseUrl, 'logs', `${logsPath}.incoming`);
    let logIds = {};
    try { logIds = JSON.parse(logs.headers['x-cluster-logids'] || '{}'); } catch { /* ignoré */ }
    const marker = {
        peer: main.headers['x-cluster-node'] || null,
        peer_url: baseUrl,
        seq: Number(main.headers['x-cluster-seq']) || 0,
        cursor_for_me: Number(main.headers['x-cluster-cursor']) || 0,
        log_ids: logIds,
        sizes: { main: main.size, logs: logs.size },
        at: new Date().toISOString(),
    };
    if (!marker.peer) throw new Error('instantané : identifiant du pair absent (X-Cluster-Node)');
    // Ordre : journaux, marqueur, puis base opérationnelle (sa présence signale un téléchargement complet).
    fs.renameSync(logs.part, `${logsPath}.incoming`);
    fs.writeFileSync(`${mainPath}.incoming.json`, JSON.stringify(marker, null, 2));
    fs.renameSync(main.part, `${mainPath}.incoming`);
    console.log(`[CLUSTER] Instantané de ${marker.peer} téléchargé (${Math.round((main.size + logs.size) / 1024)} Ko, ${Date.now() - t0} ms)`);
    return marker;
}

/** Met en place les fichiers *.incoming (bases fermées). */
function swapIncoming({ mainPath, logsPath }) {
    if (fs.existsSync(`${logsPath}.incoming`)) {
        for (const s of ['', '-wal', '-shm', '-journal']) rmIfExists(logsPath + s);
        fs.renameSync(`${logsPath}.incoming`, logsPath);
    }
    if (fs.existsSync(mainPath)) {
        // Copie de l'ancienne base opérationnelle (une seule, écrasée à la resynchronisation suivante).
        for (const s of ['', '-wal', '-shm']) rmIfExists(`${mainPath}.before-resync${s}`);
        fs.renameSync(mainPath, `${mainPath}.before-resync`);
        // Le journal WAL non reporté fait partie de l'ancienne base : il l'accompagne.
        if (fs.existsSync(`${mainPath}-wal`)) fs.renameSync(`${mainPath}-wal`, `${mainPath}.before-resync-wal`);
    }
    for (const s of ['-wal', '-shm', '-journal']) rmIfExists(mainPath + s);
    fs.renameSync(`${mainPath}.incoming`, mainPath);
    if (fs.existsSync(`${mainPath}.incoming.json`)) fs.renameSync(`${mainPath}.incoming.json`, `${mainPath}.bootstrap.json`);
    console.log('[CLUSTER] Bases remplacées par l\'instantané reçu');
}

/**
 * L'instantané porte l'identité du pair dans _cluster_state : corrigée avant que les modules du
 * démarrage n'écrivent (les déclencheurs copiés attribueraient sinon leurs écritures au pair).
 */
async function claimIdentity(mainPath) {
    const sqlite3 = require('sqlite3');
    const { open } = require('sqlite');
    const db = await open({ filename: mainPath, driver: sqlite3.Database });
    try {
        if (await db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_cluster_state'"))
            await db.run("INSERT OR REPLACE INTO _cluster_state (k, v) VALUES ('node_id', ?)", [config.nodeId()]);
    } finally { await db.close(); }
}

async function beforeOpen({ mainPath, logsPath }) {
    if (!config.enabled()) return;
    if (fs.existsSync(`${mainPath}.incoming`)) {
        swapIncoming({ mainPath, logsPath });
        return claimIdentity(mainPath);
    }
    const from = (process.env.CLUSTER_BOOTSTRAP_FROM || '').trim();
    if (!from || fs.existsSync(mainPath)) return;

    fs.mkdirSync(path.dirname(mainPath), { recursive: true });
    fs.mkdirSync(path.dirname(logsPath), { recursive: true });
    const waitMs = Number(process.env.CLUSTER_BOOTSTRAP_WAIT_MS) || 5 * 60e3;
    const deadline = Date.now() + waitMs;
    console.log(`[CLUSTER] Nœud vide : initialisation depuis ${from}…`);
    for (let attempt = 1; ; attempt++) {
        try {
            await downloadSnapshot(from, { mainPath, logsPath });
            swapIncoming({ mainPath, logsPath });
            return claimIdentity(mainPath);
        } catch (e) {
            if (Date.now() > deadline) {
                // Ne surtout pas démarrer sur une base vide : elle deviendrait un nœud indépendant.
                console.error(`[CLUSTER] Initialisation impossible depuis ${from} : ${e.message}. Arrêt (le conteneur sera relancé).`);
                process.exit(1);
            }
            console.warn(`[CLUSTER] Pair ${from} pas encore disponible (essai ${attempt}) : ${e.message}`);
            await sleep(5000);
        }
    }
}

/**
 * Après ouverture des bases : si un instantané vient d'être mis en place, remet à zéro l'état propre
 * au nœud (changements, conflits, curseurs) et marque les journaux copiés comme venant du pair.
 */
async function finalizeBootstrap(db, { mainPath, self, hasLogs }) {
    const markerFile = `${mainPath}.bootstrap.json`;
    if (!fs.existsSync(markerFile)) return null;
    const m = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    const peer = m.peer;
    await db.exec('BEGIN IMMEDIATE');
    try {
        await db.exec('DELETE FROM _changes; DELETE FROM _conflicts; DELETE FROM _peer_acks; DELETE FROM _cluster_events;');
        await db.run("DELETE FROM _cluster_state WHERE k NOT IN ('node_id')");
        await db.run("INSERT OR REPLACE INTO _cluster_state (k, v) VALUES ('node_id', ?), ('applying', '0'), ('pruned_upto', ?)", [self, String(m.cursor_for_me || 0)]);
        // Numérotation de nos changements : reprend là où le pair s'est arrêté dans notre flux.
        await db.run("DELETE FROM sqlite_sequence WHERE name = '_changes'");
        await db.run("INSERT INTO sqlite_sequence (name, seq) VALUES ('_changes', ?)", [m.cursor_for_me || 0]);
        // Curseurs : ceux du pair vers des tiers restent valables ; le nôtre est sans objet.
        await db.run('DELETE FROM _peer_cursors WHERE peer IN (?, ?)', [self, peer]);
        await db.run("INSERT INTO _peer_cursors (peer, stream, cursor, updated_at) VALUES (?, 'changes', ?, CURRENT_TIMESTAMP)", [peer, m.seq || 0]);
        if (hasLogs) {
            for (const t of ['proxy_logs', 'admin_audit']) {
                if (!(await db.get("SELECT 1 FROM logs.sqlite_master WHERE type = 'table' AND name = ?", [t]))) continue;
                const r = await db.run(`UPDATE logs.${t} SET origin = ?, origin_id = id WHERE origin IS NULL`, [peer]);
                const seen = (await db.get(`SELECT MAX(origin_id) m FROM logs.${t} WHERE origin = ?`, [peer])).m || 0;
                await db.run("INSERT INTO _peer_cursors (peer, stream, cursor, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)",
                    [peer, t, Math.max(seen, Number(m.log_ids?.[t]) || 0)]);
                // Nos futures lignes locales doivent avoir des id supérieurs à ceux déjà connus du pair.
                const mine = (await db.get(`SELECT MAX(origin_id) m FROM logs.${t} WHERE origin = ?`, [self])).m || 0;
                if (mine) await db.run(`UPDATE logs.sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?`, [mine, t]);
                console.log(`[CLUSTER] ${t} : ${r.changes} ligne(s) copiée(s) attribuée(s) à ${peer}`);
            }
        }
        await db.exec('COMMIT');
    } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
    }
    fs.renameSync(markerFile, `${markerFile}.done`);
    console.log(`[CLUSTER] Initialisation depuis ${peer} terminée (changements à partir de #${m.seq})`);
    return m;
}

const tmpName = (dir, which) => path.join(dir, `.snapshot-${which}-${process.pid}-${crypto.randomBytes(4).toString('hex')}.sqlite`);

module.exports = { beforeOpen, downloadSnapshot, swapIncoming, finalizeBootstrap, tmpName, checkSqliteFile };
