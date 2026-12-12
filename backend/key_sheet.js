/**
 * Fiche descriptive d'une clé API (affichable et imprimable depuis la console).
 * GET /api/admin/external/apps/:id/sheet : identité, responsables, restrictions, droits (libellés),
 * accès API Nova, usage des 30 derniers jours, anomalies et historique d'administration.
 * Ne contient jamais la clé ni un secret (seulement le préfixe et les 4 derniers caractères).
 */
const { PUBLIC_COLUMNS } = require('./key_policy');
const { PERMISSIONS } = require('./permissions');
const BY_ID = Object.fromEntries(PERMISSIONS.map(p => [p.id, p]));
const parse = (v) => { try { const r = JSON.parse(v || '[]'); return Array.isArray(r) ? r : []; } catch { return []; } };
// Les tables de journaux (admin_audit…) sont dans la base attachée `logs`
const has = async (db, t) => !!(await db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? UNION ALL SELECT 1 FROM logs.sqlite_master WHERE type = 'table' AND name = ?", [t, t]).catch(() => db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [t])));

module.exports = function setupKeySheet(app, db, authenticateAdmin) {
    app.get('/api/admin/external/apps/:id/sheet', authenticateAdmin, async (req, res) => {
        try {
            const a = await db.get(`SELECT ${PUBLIC_COLUMNS} FROM external_apps WHERE id = ?`, [req.params.id]);
            if (!a) return res.status(404).json({ message: 'Clé introuvable' });
            const routes = parse(a.authorized_routes);
            const rights = routes.includes('*')
                ? [{ id: '*', service: 'Toutes', label: 'Accès total à toutes les fonctions', access: 'write' }]
                : routes.map(id => BY_ID[id] ? { id, ...BY_ID[id] } : { id, service: '—', label: id, access: 'read' });

            const nova = (await has(db, 'nova_keys'))
                ? await db.all(`SELECT k.nova_api, COALESCE(n.name, k.nova_api) api_name, k.environnement, k.scopes, k.perimetre, k.status, k.prefix, k.created_at, k.created_by
                    FROM nova_keys k LEFT JOIN nova_apis n ON n.id = k.nova_api WHERE k.app_id = ? AND k.status = 'active' ORDER BY k.nova_api`, [a.id]) : [];
            // Libellés des fonctions Nova (catalogue en cache ; on n'attend pas plus de 4 s une API injoignable)
            const catalog = {};
            if (nova.length && app.locals.novaCatalogues) {
                const cats = await Promise.race([app.locals.novaCatalogues().catch(() => []), new Promise(r => setTimeout(() => r([]), 4000))]);
                for (const c of cats || []) catalog[c.id] = Object.fromEntries((c.scopes || []).map(s => [s.id, s.libelle + (s.write ? ' (écriture)' : '')]));
            }

            const since = "datetime('now', '-30 days')";
            const totals = await db.get(`SELECT COUNT(*) n, SUM(status >= 400) err, SUM(status >= 500) e5, AVG(duration_ms) ms, MAX(timestamp) last
                FROM proxy_logs WHERE app_id = ? AND timestamp >= ${since}`, [a.id]);
            const lastEver = await db.get('SELECT MAX(timestamp) last, MIN(timestamp) first FROM proxy_logs WHERE app_id = ?', [a.id]);
            const daily = await db.all(`SELECT date(timestamp) d, COUNT(*) n, SUM(status >= 400) err FROM proxy_logs WHERE app_id = ? AND timestamp >= ${since} GROUP BY 1 ORDER BY 1`, [a.id]);
            const endpoints = await db.all(`SELECT method, CASE WHEN instr(endpoint, '?') > 0 THEN substr(endpoint, 1, instr(endpoint, '?') - 1) ELSE endpoint END ep,
                COUNT(*) n, SUM(status >= 400) err, AVG(duration_ms) ms FROM proxy_logs WHERE app_id = ? AND timestamp >= ${since} GROUP BY 1, 2 ORDER BY n DESC LIMIT 15`, [a.id]);
            const anomalies = (await has(db, 'anomaly_alerts')) ? await db.all("SELECT kind, title, sent_at FROM anomaly_alerts WHERE app_id = ? AND sent_at >= datetime('now', '-90 days') ORDER BY id DESC LIMIT 20", [a.id]) : [];
            const history = (await has(db, 'admin_audit')) ? await db.all('SELECT ts, actor, action, details FROM admin_audit WHERE target = ? ORDER BY id DESC LIMIT 20', [a.name]) : [];

            res.json({
                app: a, rights,
                nova: nova.map(k => ({ ...k, scopes: parse(k.scopes).map(s => ({ id: s, label: catalog[k.nova_api]?.[s] || s })), perimetre: (() => { try { return JSON.parse(k.perimetre || 'null'); } catch { return k.perimetre; } })() })),
                usage: { ...totals, last_ever: lastEver.last, first_ever: lastEver.first, daily, endpoints },
                anomalies, history,
                generated_at: new Date().toISOString(),
            });
        } catch (e) { res.status(500).json({ message: e.message }); }
    });
};
