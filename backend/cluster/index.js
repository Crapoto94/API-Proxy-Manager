/**
 * Haute disponibilité : plusieurs backends APM qui se synchronisent en quasi temps réel.
 *
 * setup(app, db, { authenticateAdmin }) — appelé à la fin du démarrage (toutes les tables créées).
 *  - Sans CLUSTER_SECRET : mode mono-nœud. Les routes /api/cluster/endpoints et /api/admin/cluster
 *    répondent (un seul nœud), isLeader() vaut toujours vrai, aucun déclencheur ni boucle.
 *  - Avec CLUSTER_SECRET : déclencheurs de capture, connexion d'application, boucle de synchronisation
 *    par pair (~2 s : changements puis, une fois à jour, journaux), suivi de santé, alertes mail,
 *    purge de `_changes`, désignation du leader (nœud actif joignable de plus basse priorité).
 *
 * Routes inter-nœuds (en-tête X-Cluster-Token = CLUSTER_SECRET) :
 *   GET /api/cluster/changes?since=&limit=   GET /api/cluster/logs?table=&since=&limit=
 *   GET /api/cluster/snapshot?db=main|logs   GET /api/cluster/status   POST /api/cluster/resync-self
 * Routes console : GET /api/cluster/endpoints (public), /api/admin/cluster…
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const repl = require('./replication');
const boot = require('./bootstrap');

const TICK_MS = Number(process.env.CLUSTER_TICK_MS) || 2000;
const DOWN_ALERT_MS = Number(process.env.CLUSTER_DOWN_ALERT_MS) || 60e3;
const UP_WINDOW_MS = 15e3;              // pair considéré joignable si contacté avec succès depuis moins de 15 s
const KEEP_MIN_MS = 3600e3;             // _changes : garder au moins 1 h
const KEEP_MAX_MS = 7 * 24 * 3600e3;    // _changes : purge forcée après 7 jours
const BATCH = 500, LOG_BATCH = 200;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sqlTs = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

async function ensureNodesTable(db) {
    await db.exec(`CREATE TABLE IF NOT EXISTS cluster_nodes (
        id TEXT PRIMARY KEY, name TEXT, internal_url TEXT, public_url TEXT, console_path TEXT,
        priority INTEGER DEFAULT 100, enabled INTEGER DEFAULT 1)`);
    const n = (await db.get('SELECT COUNT(*) n FROM cluster_nodes')).n;
    const seed = config.parseNodes();
    if (!n && seed.length) {
        for (const s of seed) {
            await db.run('INSERT INTO cluster_nodes (id, name, internal_url, public_url, console_path, priority, enabled) VALUES (?, ?, ?, ?, ?, ?, 1)',
                [s.id, s.name, s.internal_url, s.public_url, s.console_path, s.priority]);
        }
        console.log(`[CLUSTER] ${seed.length} backend(s) enregistré(s) depuis CLUSTER_NODES`);
    }
}

async function dbFiles(db) {
    const list = await db.all('PRAGMA database_list');
    return { main: list.find(d => d.name === 'main')?.file || null, logs: list.find(d => d.name === 'logs')?.file || null };
}

async function openApplyConnection(files) {
    const sqlite3 = require('sqlite3');
    const { open } = require('sqlite');
    const adb = await open({ filename: files.main, driver: sqlite3.Database });
    await adb.exec('PRAGMA busy_timeout = 15000; PRAGMA journal_mode = WAL;');
    if (files.logs) {
        await adb.run('ATTACH DATABASE ? AS logs', [files.logs]);
        await adb.exec('PRAGMA logs.journal_mode = WAL;');
    }
    return adb;
}

module.exports.setup = async function setup(app, db, { authenticateAdmin }) {
    const self = config.nodeId();
    const enabled = config.enabled();
    const startedAt = Date.now();
    const files = await dbFiles(db);
    const hasLogs = !!files.logs;

    await ensureNodesTable(db);

    // ----- État en mémoire -----
    let nodes = [];                      // copie de cluster_nodes
    const health = new Map();            // id → santé du pair
    let adb = null;                      // connexion d'application
    let resyncRunning = false;

    const H = (id) => {
        if (!health.has(id)) health.set(id, { status: 'unknown', latency_ms: null, last_ok: null, last_error: null, down_since: null,
            ops_lag: null, logs_lag: null, last_sync: null, fails: 0, alerted: false, recovering: null, blocked: false, needs_resync: false, version: null });
        return health.get(id);
    };
    const selfNode = () => nodes.find(n => n.id === self);
    const peers = () => nodes.filter(n => n.id !== self && n.enabled && n.internal_url);
    const isUp = (id) => {
        if (id === self) return true;
        const h = health.get(id);
        if (h?.last_ok) return Date.now() - h.last_ok < UP_WINDOW_MS;
        return Date.now() - startedAt < UP_WINDOW_MS;   // pas encore contacté : prudence au démarrage
    };
    const prio = (n) => (n && Number.isFinite(Number(n.priority)) ? Number(n.priority) : 100);
    const before = (a, b) => prio(a) < prio(b) || (prio(a) === prio(b) && a.id < b.id);

    function isLeader() {
        if (!enabled) return true;
        const me = selfNode() || { id: self, priority: 100, enabled: 1 };
        if (!me.enabled) return false;
        return !nodes.some(n => n.id !== self && n.enabled && before(n, me) && isUp(n.id));
    }
    const leaderId = () => {
        if (!enabled) return self;
        const cand = nodes.filter(n => n.enabled && isUp(n.id)).sort((a, b) => (before(a, b) ? -1 : 1));
        return cand[0]?.id || null;
    };

    async function refreshNodes() {
        nodes = (await db.all('SELECT * FROM cluster_nodes ORDER BY priority, id')).map(n => ({ ...n, enabled: n.enabled ? 1 : 0 }));
        const urls = (enabled ? nodes.filter(n => n.enabled) : []).map(n => n.public_url).filter(Boolean);
        if (!enabled && process.env.PUBLIC_URL) urls.push(process.env.PUBLIC_URL);
        app.locals.clusterBackendsHeader = urls.join(',');
    }
    await refreshNodes();

    // ----- Journal d'événements, conflits, alertes -----
    async function addEvent(node, event) {
        console.log(`[CLUSTER] ${node ? node + ' : ' : ''}${event}`);
        if (!enabled) return;
        await db.run('INSERT INTO _cluster_events (node, event) VALUES (?, ?)', [node, event]).catch(() => {});
    }
    async function mailAdmins(subject, lines) {
        if (!app.locals.sendMail) return;
        let rows;
        try { rows = await db.all("SELECT email FROM users WHERE role = 'admin' AND COALESCE(is_disabled, 0) = 0 AND COALESCE(email, '') <> ''"); }
        catch { rows = await db.all("SELECT email FROM users WHERE role = 'admin' AND COALESCE(email, '') <> ''").catch(() => []); }
        const to = [...new Set(rows.map(r => r.email))];
        if (!to.length) return;
        const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#0f172a">
  <h2 style="font-size:16px;margin:0 0 8px">${esc(subject)}</h2>
  ${lines.map(l => `<p style="margin:4px 0">${esc(l)}</p>`).join('')}
  <p style="margin-top:16px;font-size:12px;color:#64748b">Alerte automatique de l'APM (haute disponibilité), envoyée par le backend ${esc(selfNode()?.name || self)}.</p></div>`;
        try { await app.locals.sendMail(to.join(','), `[APM] ${subject}`, html); }
        catch (e) { console.error('[CLUSTER] Échec de l\'envoi de l\'alerte :', e.message); }
    }
    const nodeName = (id) => nodes.find(n => n.id === id)?.name || id;

    // ----- Mode mono-nœud -----
    if (!enabled) {
        const removed = await repl.dropCapture(db).catch(() => 0);
        if (removed) console.log(`[CLUSTER] Mode mono-nœud : ${removed} déclencheur(s) de réplication supprimé(s)`);
    }

    // ----- Initialisation du mode cluster -----
    if (enabled) {
        await repl.ensureMetaTables(db);
        await boot.finalizeBootstrap(db, { mainPath: files.main, self, hasLogs });
        await db.run("INSERT OR REPLACE INTO _cluster_state (k, v) VALUES ('node_id', ?), ('applying', '0')", [self]);
        const cap = await repl.installCapture(db);
        console.log(`[CLUSTER] Nœud ${self} : capture des changements sur ${cap.tables.length} table(s)${cap.skipped.length ? ` (sans clé primaire, ignorées : ${cap.skipped.join(', ')})` : ''}`);
        if (!hasLogs) console.warn('[CLUSTER] Base des journaux non attachée : les journaux ne sont pas répliqués');
        adb = await openApplyConnection(files);
    }

    // ----- Synchronisation avec un pair -----
    const axios = require('axios');
    const call = (peer, method, url, opts = {}) => axios({
        method, url: `${peer.internal_url.replace(/\/+$/, '')}${url}`, timeout: opts.timeout || 10000,
        headers: { 'X-Cluster-Token': config.secret(), 'X-Cluster-Node': self }, params: opts.params, data: opts.data,
    });
    const errText = (e) => e.response ? `HTTP ${e.response.status}${e.response.data?.message ? ' ' + e.response.data.message : ''}` : (e.code || e.message);

    async function syncPeer(peer) {
        const h = H(peer.id);
        const me = selfNode() || { id: self, priority: 100 };
        const ctx = { self, peer: peer.id, selfPriority: prio(me), peerPriority: prio(peer), hasLogs,
            onConflict: (c) => console.warn(`[CLUSTER] Conflit ${peer.id} ${c.tbl} ${c.pk} : ${c.detail}`) };
        let latency = null, appliedOps = 0, insertedLogs = 0, opsCaughtUp = false;
        try {
            // 1. Base opérationnelle
            for (let i = 0; i < 20; i++) {
                const since = await repl.changesCursor(adb, peer.id);
                const t0 = Date.now();
                let r;
                try { r = await call(peer, 'get', '/api/cluster/changes', { params: { since, limit: BATCH } }); }
                catch (e) {
                    if (e.response?.status === 410) {
                        if (!h.needs_resync) {
                            h.needs_resync = true;
                            await addEvent(peer.id, `historique de ${nodeName(peer.id)} purgé au-delà de notre curseur (#${since}) : resynchronisation complète nécessaire`);
                            if (isLeader() || !isUp(leaderId())) await mailAdmins(`Backend ${nodeName(self)} : resynchronisation nécessaire`, [
                                `Le backend ${nodeName(self)} a été déconnecté de ${nodeName(peer.id)} trop longtemps : l'historique des changements a été purgé.`,
                                'Lancez une resynchronisation complète depuis la page « Haute disponibilité » de la console.']);
                        }
                        h.status = 'syncing';
                        h.last_ok = Date.now(); h.last_error = 'Resynchronisation complète nécessaire';
                        return;
                    }
                    throw e;
                }
                if (latency === null) latency = Date.now() - t0;
                h.needs_resync = false;
                h.version = r.data.version || h.version;
                const res = await repl.applyBatch(adb, r.data.changes || [], ctx);
                appliedOps += res.applied;
                const cursor = res.last ?? since;
                h.ops_lag = Math.max(0, (r.data.head || 0) - cursor);
                if (res.blocked) {
                    if (!h.blocked) await addEvent(peer.id, `collision d'identifiant (${res.blocked.tbl} ${res.blocked.pk}) : en attente de la renumérotation par ${nodeName(peer.id)}`);
                    h.blocked = true;
                    break;
                }
                h.blocked = false;
                if ((r.data.changes || []).length < BATCH) { opsCaughtUp = true; break; }
            }
            // 2. Journaux, seulement une fois la base opérationnelle à jour
            if (opsCaughtUp && hasLogs) {
                let lag = 0;
                for (const table of repl.LOG_TABLES) {
                    for (let i = 0; i < 20; i++) {
                        const since = await repl.logsCursor(adb, table, peer.id);
                        const r = await call(peer, 'get', '/api/cluster/logs', { params: { table, since, limit: LOG_BATCH }, timeout: 30000 });
                        const rows = r.data.rows || [];
                        const res = await repl.applyLogs(adb, table, rows, peer.id);
                        insertedLogs += res.inserted;
                        const cursor = res.last ?? since;
                        if (rows.length < LOG_BATCH) { lag += Math.max(0, (r.data.head || 0) - cursor); break; }
                        if (i === 19) lag += Math.max(0, (r.data.head || 0) - cursor);
                    }
                }
                h.logs_lag = lag;
            }
            // Santé : succès
            const wasDown = h.status === 'down';
            h.last_ok = Date.now(); h.latency_ms = latency; h.last_error = null; h.fails = 0;
            const caughtUp = opsCaughtUp && !h.blocked && (h.logs_lag || 0) === 0;
            h.status = caughtUp ? 'up' : 'syncing';
            if (appliedOps || insertedLogs) h.last_sync = Date.now();
            if (h.recovering) { h.recovering.changes += appliedOps; h.recovering.logs += insertedLogs; }
            if (wasDown) await addEvent(peer.id, `${nodeName(peer.id)} de nouveau joignable, resynchronisation en cours`);
            // Rétabli quand les deux sens sont à jour : nous avons tout reçu, et le pair a accusé réception
            // de tous nos changements (au plus 2 min d'attente de ce côté-là).
            let ack1 = 0, peerCaughtUp = false;
            if (h.recovering && caughtUp) {
                h.recovering.reachable ||= Date.now();
                ack1 = (await db.get('SELECT seq FROM _peer_acks WHERE peer = ?', [peer.id]))?.seq || 0;
                const head = (await db.get('SELECT MAX(seq) m FROM _changes')).m || 0;
                peerCaughtUp = ack1 >= head || Date.now() - h.recovering.reachable > 120e3;
            }
            if (h.recovering && caughtUp && peerCaughtUp) {
                const rec = h.recovering, dur = Math.round((Date.now() - rec.since) / 1000);
                h.recovering = null; h.down_since = null;
                // Changements de ce nœud récupérés par le pair depuis la coupure (d'après son accusé de réception)
                const sent = ack1 > rec.ack0 ? (await db.get('SELECT COUNT(*) n FROM _changes WHERE seq > ? AND seq <= ?', [rec.ack0, ack1])).n : 0;
                await addEvent(peer.id, `rétabli après ${dur} s : reçu ${rec.changes} changement(s) et ${rec.logs} ligne(s) de journaux, transmis ${sent} changement(s)`);
                if (h.alerted) {
                    h.alerted = false;
                    if (isLeader()) await mailAdmins(`Backend ${nodeName(peer.id)} rétabli`, [
                        `Le backend ${nodeName(peer.id)} répond de nouveau (indisponible pendant environ ${Math.max(1, Math.round(dur / 60))} min).`,
                        `Reçu de ${nodeName(peer.id)} par ${nodeName(self)} : ${rec.changes} changement(s) de configuration et ${rec.logs} ligne(s) de journaux.`,
                        `Transmis par ${nodeName(self)} à ${nodeName(peer.id)} : ${sent} changement(s) de configuration (ses journaux sont rattrapés à la suite).`]);
                }
            }
        } catch (e) {
            h.fails++;
            h.last_error = errText(e);
            if (!h.down_since) {
                h.down_since = Date.now();
                const ack = (await db.get('SELECT seq FROM _peer_acks WHERE peer = ?', [peer.id]).catch(() => null))?.seq || 0;
                h.recovering = { since: h.down_since, changes: 0, logs: 0, ack0: ack };
            }
            if (h.status !== 'down' && (h.fails >= 2 || !h.last_ok || Date.now() - h.last_ok > UP_WINDOW_MS)) {
                h.status = 'down';
                await addEvent(peer.id, `${nodeName(peer.id)} injoignable (${h.last_error})`);
            }
            if (!h.alerted && Date.now() - h.down_since > DOWN_ALERT_MS) {
                h.alerted = true;
                await addEvent(peer.id, `injoignable depuis plus de ${Math.round(DOWN_ALERT_MS / 1000)} s : alerte envoyée aux administrateurs`);
                if (isLeader()) await mailAdmins(`Backend ${nodeName(peer.id)} injoignable`, [
                    `Le backend ${nodeName(peer.id)} ne répond plus depuis le ${new Date(h.down_since).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}.`,
                    `Dernière erreur : ${h.last_error}.`,
                    `Le service continue sur ${nodeName(self)}${isLeader() ? ' (désormais principal)' : ''} ; les modifications seront resynchronisées à son retour.`]);
            }
        }
    }

    // ----- Purge de _changes -----
    async function prune() {
        const ids = peers().map(p => p.id);
        let minAck = 0;
        if (ids.length) {
            const acks = await db.all(`SELECT peer, seq FROM _peer_acks WHERE peer IN (${ids.map(() => '?').join(',')})`, ids);
            minAck = acks.length === ids.length ? Math.min(...acks.map(a => a.seq)) : 0;
        } else {
            minAck = (await db.get('SELECT MAX(seq) m FROM _changes')).m || 0;   // aucun pair : rien à conserver au-delà d'1 h
        }
        const now = Date.now();
        const x = (await db.get('SELECT MAX(seq) m FROM _changes WHERE (seq <= ? AND ts < ?) OR ts < ?', [minAck, sqlTs(now - KEEP_MIN_MS), sqlTs(now - KEEP_MAX_MS)])).m;
        if (!x) return;
        const r = await db.run('DELETE FROM _changes WHERE seq <= ?', [x]);
        await db.run(`INSERT INTO _cluster_state (k, v) VALUES ('pruned_upto', ?) ON CONFLICT (k) DO UPDATE SET v = MAX(CAST(v AS INTEGER), CAST(excluded.v AS INTEGER))`, [String(x)]);
        await db.run('DELETE FROM _conflicts WHERE id <= (SELECT MAX(id) - 1000 FROM _conflicts)');
        await db.run('DELETE FROM _cluster_events WHERE id <= (SELECT MAX(id) - 1000 FROM _cluster_events)');
        if (r.changes) console.log(`[CLUSTER] Purge : ${r.changes} changement(s) déjà transmis supprimé(s) (jusqu'à #${x})`);
    }

    async function pendingChanges() {
        if (!enabled) return 0;
        const ids = peers().map(p => p.id);
        if (!ids.length) return 0;
        const acks = await db.all(`SELECT seq FROM _peer_acks WHERE peer IN (${ids.map(() => '?').join(',')})`, ids);
        const minAck = acks.length === ids.length ? Math.min(...acks.map(a => a.seq)) : 0;
        return (await db.get('SELECT COUNT(*) n FROM _changes WHERE seq > ?', [minAck])).n;
    }

    // ----- Boucles -----
    if (enabled) {
        const running = new Set();
        const tick = async () => {
            await refreshNodes().catch(e => console.error('[CLUSTER] Lecture des backends :', e.message));
            for (const p of peers()) {
                if (running.has(p.id)) continue;
                running.add(p.id);
                syncPeer(p).catch(e => console.error(`[CLUSTER] Synchronisation ${p.id} :`, e.message)).finally(() => running.delete(p.id));
            }
        };
        setTimeout(tick, 500);
        const t1 = setInterval(tick, TICK_MS);
        const t2 = setInterval(() => prune().catch(e => console.error('[CLUSTER] Purge :', e.message)), 5 * 60e3);
        t1.unref?.(); t2.unref?.();
        setTimeout(() => prune().catch(() => {}), 60e3).unref?.();
    }

    // ----- Resynchronisation complète de ce nœud -----
    async function startResyncSelf() {
        if (!enabled) throw Object.assign(new Error('Mode mono-nœud : resynchronisation sans objet'), { status: 400 });
        if (resyncRunning) throw Object.assign(new Error('Resynchronisation déjà en cours'), { status: 409 });
        const leader = leaderId();
        const candidates = peers().filter(p => isUp(p.id) && H(p.id).status !== 'down').sort((a, b) => (before(a, b) ? -1 : 1));
        const source = candidates.find(p => p.id === leader) || candidates[0];
        if (!source) throw Object.assign(new Error('Aucun autre backend joignable : resynchronisation refusée (ce backend est le seul en service)'), { status: 409 });
        resyncRunning = true;
        await addEvent(self, `resynchronisation complète depuis ${nodeName(source.id)} lancée`);
        (async () => {
            try {
                await boot.downloadSnapshot(source.internal_url, { mainPath: files.main, logsPath: files.logs || path.join(path.dirname(files.main), 'logs.sqlite') });
                await addEvent(self, `instantané de ${nodeName(source.id)} reçu : redémarrage pour le mettre en place`);
                setTimeout(() => process.exit(0), 300);
            } catch (e) {
                resyncRunning = false;
                for (const f of [`${files.main}.incoming`, `${files.main}.incoming.json`, `${files.main}.incoming.part`, `${files.logs}.incoming`, `${files.logs}.incoming.part`]) {
                    try { fs.unlinkSync(f); } catch { /* absent */ }
                }
                await addEvent(self, `échec de la resynchronisation : ${e.message}`);
            }
        })();
        return { message: `Resynchronisation de ${nodeName(self)} depuis ${nodeName(source.id)} lancée : le backend redémarrera une fois l'instantané reçu.` };
    }

    // ----- Routes inter-nœuds -----
    const requireToken = (req, res, next) => {
        if (!enabled) return res.status(404).json({ message: 'Mode mono-nœud' });
        if (!config.tokenOk(req.get('X-Cluster-Token'))) return res.status(401).json({ message: 'Jeton inter-nœuds invalide' });
        next();
    };
    const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 ? n : d; };

    app.get('/api/cluster/changes', requireToken, async (req, res) => {
        try {
            const since = int(req.query.since), limit = Math.min(int(req.query.limit, BATCH) || BATCH, 2000);
            const peer = String(req.get('X-Cluster-Node') || '').slice(0, 64);
            if (peer) await db.run('INSERT OR REPLACE INTO _peer_acks (peer, seq, ts) VALUES (?, ?, CURRENT_TIMESTAMP)', [peer, since]);
            const pruned = Number((await db.get("SELECT v FROM _cluster_state WHERE k = 'pruned_upto'"))?.v || 0);
            if (since < pruned) return res.status(410).json({ message: 'Historique purgé : resynchronisation complète nécessaire', pruned_upto: pruned });
            const r = await repl.readChanges(db, since, limit);
            res.json({ node: self, version: config.version(), head: r.head, changes: r.rows });
        } catch (e) { res.status(500).json({ message: e.message }); }
    });

    app.get('/api/cluster/logs', requireToken, async (req, res) => {
        try {
            if (!hasLogs) return res.json({ node: self, head: 0, rows: [] });
            const r = await repl.readLogs(db, String(req.query.table || ''), int(req.query.since), Math.min(int(req.query.limit, LOG_BATCH) || LOG_BATCH, 1000));
            res.json({ node: self, head: r.head, rows: r.rows });
        } catch (e) { res.status(e.status || 500).json({ message: e.message }); }
    });

    app.get('/api/cluster/snapshot', requireToken, async (req, res) => {
        const which = req.query.db === 'logs' ? 'logs' : 'main';
        const file = files[which];
        if (!file) return res.status(404).json({ message: `Base ${which} absente` });
        const tmp = boot.tmpName(path.dirname(file), which);
        const sqlite3 = require('sqlite3');
        const { open } = require('sqlite');
        let conn;
        try {
            conn = await open({ filename: file, driver: sqlite3.Database });
            await conn.exec('PRAGMA busy_timeout = 15000');
            // En-têtes lus AVANT l'instantané : ce qui arrive entre-temps sera re-transmis (application idempotente).
            if (which === 'main') {
                const requester = String(req.get('X-Cluster-Node') || '');
                res.setHeader('X-Cluster-Seq', String((await conn.get('SELECT MAX(seq) m FROM _changes')).m || 0));
                res.setHeader('X-Cluster-Cursor', String((await conn.get("SELECT cursor FROM _peer_cursors WHERE peer = ? AND stream = 'changes'", [requester]))?.cursor || 0));
            } else {
                const ids = {};
                for (const t of repl.LOG_TABLES) {
                    ids[t] = (await conn.get(`SELECT MAX(id) m FROM ${t} WHERE origin IS NULL`).catch(() => null))?.m || 0;
                }
                res.setHeader('X-Cluster-LogIds', JSON.stringify(ids));
            }
            const t0 = Date.now();
            await conn.run('VACUUM INTO ?', [tmp]);
            await conn.close(); conn = null;
            const size = fs.statSync(tmp).size;
            console.log(`[CLUSTER] Instantané ${which} pour ${req.get('X-Cluster-Node') || '?'} : ${Math.round(size / 1024)} Ko (${Date.now() - t0} ms)`);
            res.setHeader('X-Cluster-Node', self);
            res.setHeader('Content-Type', 'application/vnd.sqlite3');
            res.setHeader('Content-Length', String(size));
            const stream = fs.createReadStream(tmp);
            const cleanup = () => fs.unlink(tmp, () => {});
            stream.on('close', cleanup);
            stream.on('error', (e) => { cleanup(); res.destroy(e); });
            res.on('close', () => stream.destroy());
            stream.pipe(res);
        } catch (e) {
            if (conn) await conn.close().catch(() => {});
            fs.unlink(tmp, () => {});
            console.error('[CLUSTER] Instantané :', e.message);
            if (!res.headersSent) res.status(500).json({ message: e.message });
        }
    });

    app.get('/api/cluster/status', requireToken, async (req, res) => {
        try {
            const logHeads = {};
            if (hasLogs) for (const t of repl.LOG_TABLES) logHeads[t] = (await db.get(`SELECT MAX(id) m FROM logs.${t} WHERE origin IS NULL`)).m || 0;
            res.json({ id: self, name: nodeName(self), version: config.version(), started_at: iso(startedAt), leader: leaderId(), is_leader: isLeader(),
                head_seq: (await db.get('SELECT MAX(seq) m FROM _changes')).m || 0, pending_changes: await pendingChanges(), log_heads: logHeads });
        } catch (e) { res.status(500).json({ message: e.message }); }
    });

    app.post('/api/cluster/resync-self', requireToken, async (req, res) => {
        try { res.status(202).json(await startResyncSelf()); }
        catch (e) { res.status(e.status || 500).json({ message: e.message }); }
    });

    // ----- Routes publiques / console -----
    const singleNode = () => ({ id: self, name: process.env.NODE_NAME || nodeName(self), internal_url: '', public_url: process.env.PUBLIC_URL || '',
        console_path: '', priority: 1, enabled: 1 });

    app.get('/api/cluster/endpoints', (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-store');
        const list = enabled ? nodes : [singleNode()];
        res.json({ self, nodes: list.map(n => ({ id: n.id, name: n.name || n.id, console_path: enabled ? (n.console_path || '') : '',
            public_url: n.public_url || '', priority: prio(n), enabled: !!n.enabled, up: enabled ? (!!n.enabled && isUp(n.id)) : true })) });
    });

    app.get('/api/admin/cluster', authenticateAdmin, async (req, res) => {
        try {
            const list = enabled ? nodes : [singleNode()];
            const conflictsBy = enabled ? Object.fromEntries((await db.all("SELECT node, COUNT(*) n FROM _conflicts WHERE ts >= datetime('now', '-7 days') GROUP BY node")).map(r => [r.node, r.n])) : {};
            const me = selfNode() || singleNode();
            res.json({
                cluster_enabled: enabled,
                self: { id: self, name: me.name || self, leader: leaderId(), is_leader: isLeader(), version: config.version(), started_at: iso(startedAt), pending_changes: await pendingChanges() },
                nodes: list.map(n => {
                    const isSelf = n.id === self, h = health.get(n.id) || {};
                    return {
                        id: n.id, name: n.name || n.id, internal_url: n.internal_url || '', public_url: n.public_url || '', console_path: n.console_path || '',
                        priority: prio(n), enabled: !!n.enabled, is_self: isSelf,
                        status: isSelf ? 'up' : (!n.enabled ? 'unknown' : (h.status || 'unknown')),
                        latency_ms: isSelf ? 0 : (h.latency_ms ?? null), last_ok: isSelf ? new Date().toISOString() : iso(h.last_ok),
                        last_error: isSelf ? null : (h.last_error || null), down_since: isSelf ? null : iso(h.down_since),
                        ops_lag: isSelf ? 0 : (h.ops_lag ?? null), logs_lag: isSelf ? 0 : (h.logs_lag ?? null), last_sync: isSelf ? null : iso(h.last_sync),
                        conflicts: conflictsBy[n.id] || 0, needs_resync: !!h.needs_resync, version: isSelf ? config.version() : (h.version || null),
                    };
                }),
                conflicts: enabled ? await db.all('SELECT ts, node, tbl, pk, detail FROM _conflicts ORDER BY id DESC LIMIT 100') : [],
                events: enabled ? await db.all('SELECT ts, node, event FROM _cluster_events ORDER BY id DESC LIMIT 100') : [],
            });
        } catch (e) { res.status(500).json({ message: e.message }); }
    });

    app.put('/api/admin/cluster/nodes/:id', authenticateAdmin, async (req, res) => {
        try {
            const id = String(req.params.id || '').trim();
            if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return res.status(400).json({ message: 'Identifiant invalide (lettres, chiffres, - et _)' });
            const b = req.body || {};
            const url = (v) => String(v ?? '').trim().replace(/\/+$/, '');
            const internal = url(b.internal_url), pub = url(b.public_url);
            for (const [label, v] of [['URL interne', internal], ['URL publique', pub]]) {
                if (v && !/^https?:\/\/[^\s]+$/i.test(v)) return res.status(400).json({ message: `${label} invalide` });
            }
            let cpath = String(b.console_path ?? '').trim();
            if (cpath && !cpath.startsWith('/')) cpath = '/' + cpath;
            cpath = cpath.replace(/\/+$/, '');
            const priority = Number.isFinite(parseInt(b.priority, 10)) ? parseInt(b.priority, 10) : 100;
            const en = b.enabled === undefined ? 1 : (b.enabled ? 1 : 0);
            if (id === self && !en) return res.status(400).json({ message: 'Impossible de désactiver le backend en cours d\'utilisation' });
            await db.run(`INSERT INTO cluster_nodes (id, name, internal_url, public_url, console_path, priority, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET name = excluded.name, internal_url = excluded.internal_url, public_url = excluded.public_url,
                console_path = excluded.console_path, priority = excluded.priority, enabled = excluded.enabled`,
                [id, String(b.name || id).trim().slice(0, 100), internal, pub, cpath, priority, en]);
            await refreshNodes();
            await addEvent(self, `backend ${id} enregistré par ${req.user?.username || '?'}`);
            res.json(nodes.find(n => n.id === id));
        } catch (e) { res.status(500).json({ message: e.message }); }
    });

    app.delete('/api/admin/cluster/nodes/:id', authenticateAdmin, async (req, res) => {
        try {
            const id = String(req.params.id || '');
            if (id === self) return res.status(400).json({ message: 'Impossible de supprimer le backend en cours d\'utilisation' });
            const r = await db.run('DELETE FROM cluster_nodes WHERE id = ?', [id]);
            if (!r.changes) return res.status(404).json({ message: 'Backend inconnu' });
            health.delete(id);
            if (enabled) await db.run('DELETE FROM _peer_acks WHERE peer = ?', [id]);
            await refreshNodes();
            await addEvent(self, `backend ${id} supprimé par ${req.user?.username || '?'}`);
            res.json({ message: 'Backend supprimé' });
        } catch (e) { res.status(500).json({ message: e.message }); }
    });

    app.post('/api/admin/cluster/nodes/:id/test', authenticateAdmin, async (req, res) => {
        const id = String(req.params.id || '');
        if (id === self) return res.json({ ok: true, latency_ms: 0, version: config.version(), error: null });
        const n = nodes.find(x => x.id === id);
        if (!n) return res.status(404).json({ message: 'Backend inconnu' });
        if (!enabled) return res.json({ ok: false, latency_ms: null, version: null, error: 'Mode mono-nœud (CLUSTER_SECRET absent)' });
        if (!n.internal_url) return res.json({ ok: false, latency_ms: null, version: null, error: 'URL interne non renseignée' });
        const t0 = Date.now();
        try {
            const r = await call(n, 'get', '/api/cluster/status', { timeout: 5000 });
            res.json({ ok: true, latency_ms: Date.now() - t0, version: r.data.version || null, error: null });
        } catch (e) { res.json({ ok: false, latency_ms: null, version: null, error: errText(e) }); }
    });

    app.post('/api/admin/cluster/nodes/:id/resync', authenticateAdmin, async (req, res) => {
        const id = String(req.params.id || '');
        try {
            if (id === self) return res.json(await startResyncSelf());
            const n = nodes.find(x => x.id === id);
            if (!n) return res.status(404).json({ message: 'Backend inconnu' });
            if (!enabled) return res.status(400).json({ message: 'Mode mono-nœud' });
            const r = await call(n, 'post', '/api/cluster/resync-self', { timeout: 10000 });
            await addEvent(self, `resynchronisation de ${nodeName(id)} demandée par ${req.user?.username || '?'}`);
            res.json({ message: r.data?.message || 'Resynchronisation lancée' });
        } catch (e) {
            if (e.response) return res.status(e.response.status).json({ message: e.response.data?.message || errText(e) });
            res.status(e.status || 502).json({ message: e.status ? e.message : `Backend injoignable : ${errText(e)}` });
        }
    });

    // ----- Exposition -----
    app.locals.isLeader = isLeader;
    app.locals.cluster = {
        get enabled() { return enabled; },
        self,
        leader: leaderId,
        health: () => Object.fromEntries([...health.entries()].map(([k, v]) => [k, { ...v }])),
        nodes: () => nodes.map(n => ({ ...n })),
    };
    if (enabled) console.log(`[CLUSTER] Mode multi-backend actif : ${self} (${nodes.length} backend(s) déclaré(s), leader : ${isLeader() ? 'oui' : 'non'})`);
    return app.locals.cluster;
};
