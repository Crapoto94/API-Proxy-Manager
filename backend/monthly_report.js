/**
 * Rapport mensuel de l'APM, envoyé par mail aux administrateurs le 1er du mois à 8 h (heure de Paris).
 *
 * Contenu : volume d'appels et erreurs (comparés au mois précédent), détail par clé, fonctions les plus
 * appelées, clés créées / désactivées / bientôt expirées / sans responsable, anomalies signalées,
 * comptes de la console, sauvegardes.
 *
 * Routes : GET /api/admin/reports/monthly?month=AAAA-MM (aperçu HTML + données),
 *          POST /api/admin/reports/monthly/send { month } (envoi immédiat).
 */
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n) => Number(n || 0).toLocaleString('fr-FR');
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

/** Mois précédent (AAAA-MM) en heure de Paris. */
function previousMonth(d = new Date()) {
    const [y, m] = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit' }).format(d).split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
function bounds(month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) throw Object.assign(new Error('Mois attendu au format AAAA-MM'), { status: 400 });
    const [y, m] = month.split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    return { from: `${month}-01 00:00:00`, to: `${next}-01 00:00:00`, prevFrom: `${prev}-01 00:00:00`, label: `${MONTHS[m - 1]} ${y}` };
}
const has = async (db, table) => !!(await db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [table]));

async function buildReport(db, month) {
    const b = bounds(month);
    const totals = async (from, to) => db.get(`SELECT COUNT(*) n, SUM(status >= 500) e5, SUM(status >= 400 AND status < 500) e4, AVG(duration_ms) ms
        FROM proxy_logs WHERE timestamp >= ? AND timestamp < ?`, [from, to]);
    const cur = await totals(b.from, b.to), prev = await totals(b.prevFrom, b.from);
    const perKey = await db.all(`SELECT ea.id, ea.name, ea.owner, ea.is_active, COUNT(pl.id) n, SUM(pl.status >= 400) err, AVG(pl.duration_ms) ms, MAX(pl.timestamp) last
        FROM external_apps ea LEFT JOIN proxy_logs pl ON pl.app_id = ea.id AND pl.timestamp >= ? AND pl.timestamp < ?
        GROUP BY ea.id ORDER BY n DESC, ea.name`, [b.from, b.to]);
    const endpoints = await db.all(`SELECT method, CASE WHEN instr(endpoint, '?') > 0 THEN substr(endpoint, 1, instr(endpoint, '?') - 1) ELSE endpoint END ep,
        COUNT(*) n, SUM(status >= 400) err FROM proxy_logs WHERE timestamp >= ? AND timestamp < ? GROUP BY 1, 2 ORDER BY n DESC LIMIT 10`, [b.from, b.to]);
    const created = await db.all('SELECT name, owner, environment FROM external_apps WHERE created_at >= ? AND created_at < ? ORDER BY created_at', [b.from, b.to]);
    const disabled = await db.all('SELECT name, disabled_reason FROM external_apps WHERE is_active = 0 AND disabled_at >= ? AND disabled_at < ? ORDER BY disabled_at', [b.from, b.to]);
    const expiring = await db.all("SELECT name, expires_at FROM external_apps WHERE is_active = 1 AND expires_at IS NOT NULL AND expires_at < datetime('now', '+30 days') ORDER BY expires_at");
    const noOwner = await db.all("SELECT name FROM external_apps WHERE is_active = 1 AND (owner IS NULL OR trim(owner) = '') ORDER BY name");
    const anomalies = (await has(db, 'anomaly_alerts')) ? await db.all('SELECT kind, name, title, sent_at FROM anomaly_alerts WHERE sent_at >= ? AND sent_at < ? ORDER BY id', [b.from, b.to]) : [];
    const users = await db.all('SELECT username, role, totp_enabled, is_disabled, created_at, disabled_at FROM users');
    const backups = (await has(db, 'backup_runs')) ? await db.get("SELECT COUNT(*) n, SUM(status = 'ok') ok, MAX(CASE WHEN status = 'ok' THEN started_at END) last FROM backup_runs WHERE started_at >= ? AND started_at < ?", [b.from, b.to]).catch(() => null) : null;

    const data = { month, label: b.label, totals: cur, previous: prev, perKey, endpoints, created, disabled, expiring, noOwner, anomalies,
        users: {
            active: users.filter(u => !u.is_disabled).length,
            created: users.filter(u => u.created_at >= b.from && u.created_at < b.to).map(u => u.username),
            disabled: users.filter(u => u.is_disabled && u.disabled_at >= b.from && u.disabled_at < b.to).map(u => u.username),
            adminsNo2fa: users.filter(u => u.role === 'admin' && !u.is_disabled && !u.totp_enabled).map(u => u.username),
        }, backups };

    const evo = cur.n && prev.n ? ` (${cur.n >= prev.n ? '+' : ''}${Math.round(100 * (cur.n - prev.n) / prev.n)} % par rapport au mois précédent)` : '';
    const pct = (e, n) => n ? `${(100 * (e || 0) / n).toFixed(1)} %` : '—';
    const th = 'style="text-align:left;padding:4px 8px;border-bottom:1px solid #cbd5e1;font-size:11px;color:#64748b;text-transform:uppercase"';
    const td = 'style="padding:3px 8px;border-bottom:1px solid #f1f5f9"';
    const tdr = 'style="padding:3px 8px;border-bottom:1px solid #f1f5f9;text-align:right"';
    const list = (arr, f) => arr.length ? `<ul style="margin:4px 0">${arr.map(x => `<li>${f(x)}</li>`).join('')}</ul>` : '<p style="margin:4px 0;color:#64748b">Aucune.</p>';
    const h3 = (t) => `<h3 style="font-size:14px;margin:18px 0 4px;color:#1e3a8a">${t}</h3>`;
    const used = perKey.filter(k => k.n), unused = perKey.filter(k => !k.n && k.is_active);

    const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:13px;color:#0f172a;max-width:760px">
<h2 style="font-size:18px;margin:0 0 4px">Rapport mensuel de l'APM — ${esc(b.label)}</h2>
<p style="margin:0 0 10px;color:#334155"><b>${fmt(cur.n)}</b> appels${esc(evo)} · erreurs serveur ${pct(cur.e5, cur.n)} · refus client ${pct(cur.e4, cur.n)} · temps moyen ${fmt(Math.round(cur.ms || 0))} ms</p>
${h3('Appels par clé')}
<table style="border-collapse:collapse;font-size:12px;width:100%"><tr><th ${th}>Clé</th><th ${th}>Responsable</th><th ${th} align="right">Appels</th><th ${th} align="right">Erreurs</th><th ${th} align="right">Temps moyen</th></tr>
${used.map(k => `<tr><td ${td}>${esc(k.name)}${k.is_active ? '' : ' <span style="color:#be123c">(désactivée)</span>'}</td><td ${td}>${esc(k.owner || '—')}</td><td ${tdr}>${fmt(k.n)}</td><td ${tdr}>${pct(k.err, k.n)}</td><td ${tdr}>${fmt(Math.round(k.ms || 0))} ms</td></tr>`).join('')}
</table>
${unused.length ? `<p style="margin:6px 0;color:#64748b">Clés actives sans aucun appel ce mois-ci : ${unused.map(k => esc(k.name)).join(', ')}. Elles seront désactivées après 30 jours d'inactivité.</p>` : ''}
${h3('Fonctions les plus appelées')}
<table style="border-collapse:collapse;font-size:12px;width:100%"><tr><th ${th}>Fonction</th><th ${th} align="right">Appels</th><th ${th} align="right">Erreurs</th></tr>
${endpoints.map(e => `<tr><td ${td}><code>${esc(e.method)} ${esc(e.ep)}</code></td><td ${tdr}>${fmt(e.n)}</td><td ${tdr}>${pct(e.err, e.n)}</td></tr>`).join('')}</table>
${h3('Clés créées')}${list(created, k => `${esc(k.name)} — ${esc(k.owner || 'sans responsable')}${k.environment === 'test' ? ' (test)' : ''}`)}
${h3('Clés désactivées')}${list(disabled, k => `${esc(k.name)}${k.disabled_reason ? ` — ${esc(k.disabled_reason)}` : ''}`)}
${h3('À surveiller')}
<ul style="margin:4px 0">
<li>Clés expirant dans les 30 jours : ${expiring.length ? expiring.map(k => `${esc(k.name)} (${esc(String(k.expires_at).slice(0, 10))})`).join(', ') : 'aucune'}</li>
<li>Clés actives sans responsable : ${noOwner.length ? noOwner.map(k => esc(k.name)).join(', ') : 'aucune'}</li>
<li>Anomalies signalées : ${anomalies.length ? `${anomalies.length} (${[...new Set(anomalies.map(a => a.name))].map(esc).join(', ')})` : 'aucune'}</li>
</ul>
${h3('Console d\'administration')}
<ul style="margin:4px 0">
<li>${data.users.active} compte(s) actif(s)${data.users.created.length ? ` · créés ce mois-ci : ${data.users.created.map(esc).join(', ')}` : ''}${data.users.disabled.length ? ` · désactivés : ${data.users.disabled.map(esc).join(', ')}` : ''}</li>
<li>Administrateurs sans double authentification : ${data.users.adminsNo2fa.length ? data.users.adminsNo2fa.map(esc).join(', ') : 'aucun'}</li>
<li>Sauvegardes : ${backups && backups.n ? `${backups.ok || 0} réussie(s) sur ${backups.n}, dernière réussie le ${esc(String(backups.last || '—').slice(0, 16))}` : 'aucune exécution enregistrée sur la période'}</li>
</ul>
<p style="margin-top:18px;font-size:11px;color:#64748b">Rapport automatique de l'APM, envoyé le 1er de chaque mois aux administrateurs.</p></div>`;
    return { html, data };
}

async function sendReport(app, db, month) {
    const { html, data } = await buildReport(db, month);
    const admins = await db.all("SELECT email FROM users WHERE role = 'admin' AND COALESCE(is_disabled, 0) = 0 AND email IS NOT NULL AND trim(email) <> ''");
    const extra = (process.env.REPORT_EMAILS || process.env.KEY_ALERT_EMAILS || '').split(',').map(s => s.trim()).filter(Boolean);
    const to = [...new Set([...admins.map(a => a.email.trim()), ...extra])];
    if (!to.length) throw new Error('Aucun destinataire');
    if (!app.locals.sendMail) throw new Error('Service mail indisponible');
    await app.locals.sendMail(to.join(','), `[APM] Rapport mensuel — ${data.label}`, html);
    await db.run('INSERT OR REPLACE INTO report_runs (month, sent_at, recipients) VALUES (?, CURRENT_TIMESTAMP, ?)', [month, to.length]);
    console.log(`[RAPPORT] Rapport de ${data.label} envoyé à ${to.length} destinataire(s)`);
    return { month, recipients: to.length };
}

async function setupMonthlyReport(app, db, authenticateAdmin) {
    await db.exec('CREATE TABLE IF NOT EXISTS report_runs (month TEXT PRIMARY KEY, sent_at DATETIME, recipients INTEGER)');
    app.get('/api/admin/reports/monthly', authenticateAdmin, async (req, res) => {
        try {
            const month = String(req.query.month || previousMonth());
            const r = await buildReport(db, month);
            const sent = await db.get('SELECT sent_at, recipients FROM report_runs WHERE month = ?', [month]);
            res.json({ ...r, sent: sent || null });
        } catch (e) { res.status(e.status || 500).json({ message: e.message }); }
    });
    app.post('/api/admin/reports/monthly/send', authenticateAdmin, async (req, res) => {
        try { res.json(await sendReport(app, db, String(req.body?.month || previousMonth()))); }
        catch (e) { res.status(e.status || 500).json({ message: e.message }); }
    });
    // Toutes les heures : le 1er du mois à partir de 8 h (Paris), envoi du rapport du mois écoulé s'il n'est pas déjà parti
    const tick = async () => {
        if (app.locals.isLeader && !app.locals.isLeader()) return;   // plusieurs backends (cluster/) : seul le leader envoie le rapport
        const p = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', hour: 'numeric', hour12: false }).formatToParts(new Date());
        const day = Number(p.find(x => x.type === 'day').value), hour = Number(p.find(x => x.type === 'hour').value);
        if (day !== 1 || hour < 8) return;
        const month = previousMonth();
        if (await db.get('SELECT 1 FROM report_runs WHERE month = ?', [month])) return;
        await sendReport(app, db, month);
    };
    setInterval(() => tick().catch(e => console.error('[RAPPORT] Échec :', e.message)), 3600e3);
    setTimeout(() => tick().catch(e => console.error('[RAPPORT] Échec :', e.message)), 120e3);
}

module.exports = { setupMonthlyReport, buildReport, previousMonth };
