/**
 * Alertes d'anomalies sur le trafic des clés API (contrôle toutes les 15 minutes).
 *
 * Détecte, sur la dernière heure :
 *  - erreurs     : plus de ANOMALY_ERROR_RATE (50 %) d'appels en erreur (≥ 400) pour une clé, avec au moins 20 appels ;
 *  - pic         : plus de ANOMALY_SPIKE_FACTOR (5) fois le volume horaire moyen des 7 derniers jours, avec au moins 300 appels ;
 *  - limites     : au moins 10 refus pour dépassement de limite (429) pour une clé ;
 *  - clés refusées : au moins ANOMALY_INVALID_KEYS (20) appels avec une clé inconnue ou désactivée (adresses d'origine citées) ;
 *  - silence     : une clé habituellement utilisée (≥ 20 appels en moyenne sur ce créneau de 2 h, les 7 derniers jours)
 *                  qui n'a fait aucun appel depuis 2 h (application cliente probablement en panne).
 *
 * Une même anomalie (type + clé) n'est signalée qu'une fois toutes les 6 heures. Un seul mail regroupe
 * les anomalies d'un contrôle. Les mails partent aux administrateurs (et à KEY_ALERT_EMAILS).
 */
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : d; };

const invalidHits = new Map(); // ip → [timestamps]
function noteInvalidKey(ip) {
    const now = Date.now(), list = (invalidHits.get(ip) || []).filter(t => now - t < 3600e3);
    list.push(now); invalidHits.set(ip, list);
    if (invalidHits.size > 5000) invalidHits.clear();
}
function topInvalidIps() {
    const now = Date.now();
    return [...invalidHits.entries()].map(([ip, l]) => [ip, l.filter(t => now - t < 3600e3).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, 5);
}

async function recipients(db) {
    const admins = await db.all("SELECT email FROM users WHERE role = 'admin' AND COALESCE(is_disabled, 0) = 0 AND email IS NOT NULL AND trim(email) <> ''");
    const extra = (process.env.KEY_ALERT_EMAILS || '').split(',').map(s => s.trim()).filter(Boolean);
    return [...new Set([...admins.map(a => a.email.trim()), ...extra])];
}

/** Calcule les anomalies actuelles (sans envoi). */
async function detect(db) {
    const RATE = num('ANOMALY_ERROR_RATE', 0.5), SPIKE = num('ANOMALY_SPIKE_FACTOR', 5), INVALID = num('ANOMALY_INVALID_KEYS', 20);
    const out = [];
    const hour = await db.all(`SELECT pl.app_id, ea.name, COUNT(*) n, SUM(pl.status >= 400) err, SUM(pl.status = 429) lim
        FROM proxy_logs pl LEFT JOIN external_apps ea ON ea.id = pl.app_id
        WHERE pl.timestamp >= datetime('now', '-1 hour') GROUP BY pl.app_id`);
    const base = Object.fromEntries((await db.all(`SELECT app_id, COUNT(*) / 168.0 avg FROM proxy_logs
        WHERE timestamp >= datetime('now', '-169 hours') AND timestamp < datetime('now', '-1 hour') AND app_id IS NOT NULL GROUP BY app_id`)).map(r => [r.app_id, r.avg]));

    for (const r of hour) {
        if (r.app_id == null) {
            if (r.n >= INVALID) {
                const ips = topInvalidIps();
                out.push({ kind: 'invalid', app_id: 0, name: 'Clés inconnues ou désactivées', title: `${r.n} appels refusés (clé inconnue ou désactivée) en 1 h`,
                    detail: ips.length ? `Origines principales : ${ips.map(([ip, n]) => `${ip} (${n})`).join(', ')}` : 'Une application utilise peut-être encore une clé désactivée ou supprimée.' });
            }
            continue;
        }
        if (r.n >= 20 && r.err / r.n > RATE)
            out.push({ kind: 'errors', app_id: r.app_id, name: r.name, title: `${Math.round(100 * r.err / r.n)} % d'erreurs sur 1 h (${r.err} / ${r.n} appels)`, detail: 'Voir les journaux de la clé dans « Logs Proxy ».' });
        if (r.lim >= 10)
            out.push({ kind: 'limits', app_id: r.app_id, name: r.name, title: `${r.lim} appels refusés pour dépassement de limite en 1 h`, detail: 'Limite par minute ou quota quotidien atteint : à relever si l\'usage est légitime.' });
        const avg = base[r.app_id] || 0;
        if (r.n >= 300 && r.n > SPIKE * Math.max(avg, 1))
            out.push({ kind: 'spike', app_id: r.app_id, name: r.name, title: `Pic d'appels : ${r.n} en 1 h (habituellement ${avg.toFixed(0)} / h)`, detail: 'Boucle côté client, import massif ou usage anormal de la clé.' });
    }

    // Silence : clé active habituellement utilisée sur ce créneau, muette depuis 2 h
    const silent = await db.all(`
        WITH usual AS (
            SELECT app_id, COUNT(*) / 7.0 avg FROM proxy_logs
            WHERE timestamp >= datetime('now', '-7 days', '-2 hours') AND timestamp < datetime('now', '-2 hours') AND app_id IS NOT NULL
              AND ((strftime('%s', timestamp) - strftime('%s', 'now')) % 86400 + 86400) % 86400 >= 86400 - 7200
            GROUP BY app_id)
        SELECT u.app_id, ea.name, u.avg FROM usual u JOIN external_apps ea ON ea.id = u.app_id AND ea.is_active = 1
        WHERE u.avg >= 20 AND NOT EXISTS (SELECT 1 FROM proxy_logs p WHERE p.app_id = u.app_id AND p.timestamp >= datetime('now', '-2 hours'))`);
    for (const s of silent)
        out.push({ kind: 'silent', app_id: s.app_id, name: s.name, title: `Aucun appel depuis 2 h (habituellement ${Math.round(s.avg)} sur ce créneau)`, detail: 'L\'application cliente est peut-être arrêtée ou n\'arrive plus à joindre l\'APM.' });
    return out;
}

async function runAnomalyCheck(app, db) {
    const found = await detect(db);
    const fresh = [];
    for (const a of found) {
        const seen = await db.get("SELECT 1 FROM anomaly_alerts WHERE kind = ? AND app_id = ? AND sent_at >= datetime('now', '-6 hours')", [a.kind, a.app_id]);
        if (!seen) fresh.push(a);
    }
    if (!fresh.length) return { found: found.length, sent: 0 };
    for (const a of fresh) await db.run('INSERT INTO anomaly_alerts (kind, app_id, name, title) VALUES (?, ?, ?, ?)', [a.kind, a.app_id, a.name, a.title]);
    for (const a of fresh) console.warn(`[ANOMALIE] ${a.name} : ${a.title}`);
    const to = await recipients(db);
    if (app.locals.sendMail && to.length) {
        const when = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
        const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#0f172a">
  <h2 style="font-size:16px;margin:0 0 8px">Anomalie${fresh.length > 1 ? 's' : ''} détectée${fresh.length > 1 ? 's' : ''} sur l'APM</h2>
  <p style="margin:0 0 10px;font-size:13px;color:#334155">Contrôle du ${esc(when)}</p>
  ${fresh.map(a => `<div style="border-left:3px solid #f59e0b;padding:4px 10px;margin:8px 0"><b>${esc(a.name)}</b><br>${esc(a.title)}<br><span style="font-size:12px;color:#64748b">${esc(a.detail)}</span></div>`).join('')}
  <p style="margin-top:16px;font-size:12px;color:#64748b">Alerte automatique de l'APM. Une même anomalie n'est signalée qu'une fois toutes les 6 heures.</p></div>`;
        try { await app.locals.sendMail(to.join(','), `[APM] ⚠ ${fresh.length === 1 ? `${fresh[0].name} : ${fresh[0].title}` : `${fresh.length} anomalies détectées`}`, html); }
        catch (e) { console.error('[ANOMALIE] Échec de l\'envoi :', e.message); }
    }
    return { found: found.length, sent: fresh.length };
}

async function setupAnomalies(app, db, authenticateAdmin) {
    await db.exec(`CREATE TABLE IF NOT EXISTS anomaly_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, app_id INTEGER, name TEXT, title TEXT, sent_at DATETIME DEFAULT CURRENT_TIMESTAMP);
        CREATE INDEX IF NOT EXISTS idx_anomaly_alerts ON anomaly_alerts(kind, app_id, sent_at);`);
    app.locals.noteInvalidKey = noteInvalidKey;
    const cache = { t: 0, v: [] };
    app.get('/api/admin/anomalies', authenticateAdmin, async (req, res) => {
            if (Date.now() - cache.t > 60e3) { cache.v = await detect(db).catch(() => cache.v); cache.t = Date.now(); }
        try {
            res.json({ current: cache.v, recent: await db.all("SELECT * FROM anomaly_alerts WHERE sent_at >= datetime('now', '-30 days') ORDER BY id DESC LIMIT 100") });
        } catch (e) { res.status(500).json({ message: e.message }); }
    });
    // Plusieurs backends (cluster/) : seul le leader exécute la tâche planifiée.
    const run = () => (app.locals.isLeader && !app.locals.isLeader()) ? null : runAnomalyCheck(app, db).catch(e => console.error('[ANOMALIE] Contrôle en échec :', e.message));
    setTimeout(run, 180e3);
    setInterval(run, 15 * 60e3);
}

module.exports = { setupAnomalies, detect, runAnomalyCheck, noteInvalidKey };
