/**
 * Statistiques d'usage de l'API par les applications externes (clés d'API).
 *
 *   GET  /api/admin/usage/dashboard          tableau de bord : KPI 24 h, état des services,
 *                                            dernières requêtes, applications connectées
 *   GET  /api/admin/usage/overview?days=30   analyse détaillée : séries, heures, jours,
 *                                            services, routes, et détail par clé d'API
 *                                            (permissions accordées / utilisées / inutilisées)
 *   POST /api/admin/usage/apps/:id/permissions  { authorized_routes: [...] }
 *                                            restreint les permissions d'une clé
 *
 * Sources : proxy_logs (détail, lu via l'index couvrant idx_proxy_logs_stats, sans
 * toucher aux payloads) + proxy_logs_daily (journaux anciens agrégés par jour, voir
 * log_maintenance.js). Les horodatages SQLite sont en UTC ; jours et heures sont
 * ramenés à l'heure de Paris.
 */
const { PERMISSIONS, permissionForLoggedEndpoint, isControlEndpoint } = require('../permissions');
const { normalizeEndpoint } = require('../log_maintenance');
const { notifyKeyChange } = require('../key_alerts');

const TZ = 'Europe/Paris';
const PERM_BY_ID = Object.fromEntries(PERMISSIONS.map(p => [p.id, p]));
const SERVICES = [...new Set(PERMISSIONS.map(p => p.service))];

const parisParts = (() => {
    const fmt = new Intl.DateTimeFormat('fr-FR', {
        timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short'
    });
    const WD = { 'lun.': 0, 'mar.': 1, 'mer.': 2, 'jeu.': 3, 'ven.': 4, 'sam.': 5, 'dim.': 6 };
    return (utcSql) => {
        // « 2026-12-12 09 » (UTC) → { day: '2026-12-12', hour: 10, weekday: 5 } à Paris
        const d = new Date(utcSql.replace(' ', 'T') + ':00:00Z');
        const parts = Object.fromEntries(fmt.formatToParts(d).map(p => [p.type, p.value]));
        return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: parseInt(parts.hour, 10), weekday: WD[parts.weekday] ?? 0 };
    };
})();

const parseRoutes = (json) => {
    try { const r = JSON.parse(json || '["*"]'); return Array.isArray(r) ? r : ['*']; } catch { return ['*']; }
};

function lastDays(n) {
    const out = [];
    const today = parisParts(new Date().toISOString().slice(0, 13).replace('T', ' ')).day;
    const base = new Date(today + 'T12:00:00Z');
    for (let i = n - 1; i >= 0; i--) out.push(new Date(base.getTime() - i * 86400000).toISOString().slice(0, 10));
    return out;
}

module.exports = function registerUsageRoutes(app, db, authenticateAdmin) {
    const cache = new Map();

    /** Lignes agrégées (app × méthode × route × heure) sur `days` jours. */
    async function loadBuckets(days) {
        const detail = await db.all(`
            SELECT app_id, method,
                   CASE WHEN instr(endpoint, '?') > 0 THEN substr(endpoint, 1, instr(endpoint, '?') - 1) ELSE endpoint END AS ep,
                   strftime('%Y-%m-%d %H', timestamp) AS hb,
                   COUNT(*) AS n, SUM(status >= 400) AS e,
                   SUM(duration_ms) AS dsum, COUNT(duration_ms) AS dn,
                   MAX(timestamp) AS last
            FROM proxy_logs
            WHERE timestamp >= datetime('now', ?)
            GROUP BY app_id, method, ep, hb`, [`-${days} days`]);
        const archived = await db.all(`
            SELECT app_id, method, endpoint AS ep, day, total AS n, errors AS e
            FROM proxy_logs_daily WHERE day >= date('now', ?)`, [`-${days} days`]);
        const rows = [];
        for (const r of detail) {
            const p = parisParts(r.hb);
            rows.push({ ...r, ep: normalizeEndpoint(r.ep), day: p.day, hour: p.hour, weekday: p.weekday, perm: permissionForLoggedEndpoint(r.method, r.ep) });
        }
        for (const r of archived) {
            const wd = (new Date(r.day + 'T12:00:00Z').getUTCDay() + 6) % 7;
            rows.push({ ...r, dsum: 0, dn: 0, last: r.day + ' 23:59:59', hour: null, weekday: wd, perm: permissionForLoggedEndpoint(r.method, r.ep) });
        }
        return rows;
    }

    async function serviceStatus() {
        const one = (sql) => db.get(sql).catch(() => null);
        const [ad, azure, mail, frizbi, o365, glpi, sophosS] = await Promise.all([
            one('SELECT is_enabled, host FROM ad_settings WHERE id = 1'),
            one('SELECT is_enabled, client_id FROM azure_ad_settings WHERE id = 1'),
            one('SELECT global_enable, smtp_host, use_api, api_url FROM mail_settings WHERE id = 1'),
            one('SELECT is_enabled, api_url FROM frizbi_settings WHERE id = 1'),
            one('SELECT is_enabled, client_id, mailbox FROM o365_settings WHERE id = 1'),
            one('SELECT is_enabled, url FROM glpi_settings WHERE id = 1'),
            one('SELECT is_enabled, client_id FROM sophos_settings WHERE id = 1'),
        ]);
        const oracle = await db.all('SELECT type, is_enabled, host FROM oracle_settings ORDER BY type').catch(() => []);
        const models = await db.all(`
            SELECT m.name, m.provider, s.status FROM ai_models m
            LEFT JOIN ai_model_status s ON s.model_id = m.id WHERE m.is_active = 1`).catch(() => []);

        const st = (on) => on ? 'online' : 'offline';
        const cal = await db.get('SELECT last_sync, last_sync_status, (SELECT COUNT(*) FROM calendar_holidays) h FROM calendar_settings WHERE id = 1').catch(() => null);
        const calendar = { name: 'Calendrier', type: 'Fériés, vacances, fermetures', status: cal?.h ? (String(cal.last_sync_status || '').includes('échec') ? 'degraded' : 'online') : 'offline', detail: cal?.last_sync_status || 'jamais synchronisé' };
        // API Nova : santé des API (mise en cache 60 s par routes/nova.js)
        let nova = { name: 'API Nova', type: 'Bases Oracle (proxy)', status: 'offline', detail: 'non configuré' };
        try {
            const ns = app.locals.novaStatus ? await app.locals.novaStatus() : [];
            const up = ns.filter(n => n.up).length;
            if (ns.length) nova = { ...nova, status: up === ns.length ? 'online' : up ? 'degraded' : 'error', detail: `${up}/${ns.length} API en ligne` + (ns.some(n => !n.admin?.ok) ? ' · admin non connecté' : '') };
        } catch { /* indisponible */ }
        const oracleOn = oracle.filter(o => o.is_enabled);
        const aiOk = models.filter(m => m.status === 'ok').length;
        return [
            { name: 'Active Directory', type: 'Authentification', status: st(ad?.is_enabled), detail: ad?.host || 'non configuré' },
            { name: 'Azure AD', type: 'Annuaire cloud', status: st(azure?.is_enabled), detail: azure?.client_id ? 'application configurée' : 'non configuré' },
            { name: 'SMTP Mail', type: 'Notification', status: st(mail?.global_enable), detail: mail?.use_api ? 'via API' : (mail?.smtp_host || 'non configuré') },
            { name: 'Frizbi SMS', type: 'Notification', status: st(frizbi?.is_enabled), detail: frizbi?.api_url || 'non configuré' },
            nova,
            calendar,
            { name: 'Oracle (direct)', type: 'Obsolète : remplacé par API Nova', status: st(oracleOn.length), detail: oracle.map(o => `${o.type} ${o.is_enabled ? '✓' : '✗'}`).join(' · ') || 'non configuré' },
            { name: 'Office 365', type: 'Messagerie / agenda', status: st(o365?.is_enabled), detail: o365?.mailbox || 'non configuré' },
            { name: 'Sophos Central', type: 'Antispam / XDR', status: st(sophosS?.is_enabled), detail: sophosS?.client_id ? 'identifiant API configuré' : 'non configuré' },
            {
                name: 'Intelligence Artificielle', type: 'IA (LLM / STT)',
                status: !models.length ? 'offline' : aiOk ? (aiOk === models.length ? 'online' : 'degraded') : 'error',
                detail: models.length ? `${aiOk}/${models.length} modèles opérationnels` : 'aucun modèle actif'
            },
        ];
    }

    // --- Tableau de bord ---
    app.get('/api/admin/usage/dashboard', authenticateAdmin, async (req, res) => {
        try {
            const [k24, k7, kAll, kArch, apps, perApp, recent, services] = await Promise.all([
                db.get(`SELECT COUNT(*) n, SUM(status >= 400) e, AVG(duration_ms) ms, COUNT(DISTINCT app_id) apps
                        FROM proxy_logs WHERE timestamp >= datetime('now', '-1 day')`),
                db.get(`SELECT COUNT(*) n FROM proxy_logs WHERE timestamp >= datetime('now', '-7 days')`),
                db.get('SELECT COUNT(*) n FROM proxy_logs'),
                db.get('SELECT COALESCE(SUM(total), 0) n FROM proxy_logs_daily'),
                db.all('SELECT id, name, is_active, authorized_routes, created_at FROM external_apps ORDER BY name'),
                db.all(`SELECT app_id,
                               SUM(timestamp >= datetime('now', '-1 day')) n24,
                               SUM(timestamp >= datetime('now', '-1 day') AND status >= 400) e24,
                               COUNT(*) n7, MAX(timestamp) last
                        FROM proxy_logs WHERE timestamp >= datetime('now', '-7 days') GROUP BY app_id`),
                db.all(`SELECT pl.id, pl.app_id, ea.name AS app_name, pl.method, pl.endpoint, pl.status, pl.timestamp, pl.duration_ms
                        FROM proxy_logs pl LEFT JOIN external_apps ea ON ea.id = pl.app_id
                        ORDER BY pl.id DESC LIMIT 25`),
                serviceStatus(),
            ]);
            // Dernier appel connu, même au-delà de 7 jours.
            const lastAll = await db.all('SELECT app_id, MAX(id) id FROM proxy_logs GROUP BY app_id');
            const lastTs = {};
            for (const l of lastAll) {
                const r = await db.get('SELECT timestamp FROM proxy_logs WHERE id = ?', [l.id]);
                lastTs[l.app_id] = r?.timestamp;
            }
            const byApp = Object.fromEntries(perApp.map(p => [p.app_id, p]));

            // Appels 24 h par service
            const svcRows = await db.all(`
                SELECT method, CASE WHEN instr(endpoint, '?') > 0 THEN substr(endpoint, 1, instr(endpoint, '?') - 1) ELSE endpoint END AS ep,
                       COUNT(*) n, SUM(status >= 400) e
                FROM proxy_logs WHERE timestamp >= datetime('now', '-1 day') GROUP BY method, ep`);
            const svcCalls = {};
            for (const r of svcRows) {
                const svc = PERM_BY_ID[permissionForLoggedEndpoint(r.method, r.ep)]?.service;
                if (!svc) continue;
                svcCalls[svc] = svcCalls[svc] || { n: 0, e: 0, c: 0 };
                if (isControlEndpoint(r.ep)) { svcCalls[svc].c += r.n; continue; }
                svcCalls[svc].n += r.n; svcCalls[svc].e += r.e;
            }

            res.json({
                kpis: {
                    requests_24h: k24.n || 0,
                    errors_24h: k24.e || 0,
                    error_rate_24h: k24.n ? (k24.e || 0) / k24.n : 0,
                    avg_ms_24h: k24.ms != null ? Math.round(k24.ms) : null,
                    active_apps_24h: k24.apps || 0,
                    requests_7d: k7.n || 0,
                    requests_total: (kAll.n || 0) + (kArch.n || 0),
                    apps_total: apps.length,
                    apps_enabled: apps.filter(a => a.is_active).length,
                },
                services: services.map(s => ({ ...s, calls_24h: svcCalls[s.name]?.n || 0, control_24h: svcCalls[s.name]?.c || 0, errors_24h: svcCalls[s.name]?.e || 0 })),
                recent,
                apps: apps.map(a => ({
                    id: a.id, name: a.name, is_active: a.is_active, created_at: a.created_at,
                    all_access: parseRoutes(a.authorized_routes).includes('*'),
                    granted_count: parseRoutes(a.authorized_routes).filter(r => r !== '*').length,
                    calls_24h: byApp[a.id]?.n24 || 0,
                    errors_24h: byApp[a.id]?.e24 || 0,
                    calls_7d: byApp[a.id]?.n7 || 0,
                    last_call: lastTs[a.id] || null,
                })).sort((x, y) => y.calls_7d - x.calls_7d || String(y.last_call || '').localeCompare(String(x.last_call || ''))),
                unknown_key_24h: byApp[null]?.n24 || 0,
            });
        } catch (e) {
            console.error('[USAGE DASHBOARD]', e);
            res.status(500).json({ error: e.message });
        }
    });

    // --- Analyse détaillée ---
    app.get('/api/admin/usage/overview', authenticateAdmin, async (req, res) => {
        const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
        const cached = cache.get(days);
        if (cached && Date.now() - cached.at < 60000 && !req.query.refresh) return res.json(cached.data);
        try {
            const [rows, apps] = await Promise.all([
                loadBuckets(days),
                db.all('SELECT id, name, is_active, authorized_routes, created_at FROM external_apps ORDER BY name'),
            ]);
            const dayList = lastDays(days);
            const dayIdx = Object.fromEntries(dayList.map((d, i) => [d, i]));
            const since7 = dayList[Math.max(0, dayList.length - 7)];
            const today = dayList[dayList.length - 1];

            const newAcc = () => ({
                total: 0, errors: 0, dsum: 0, dn: 0, last: null,
                series: dayList.map(() => 0), seriesErr: dayList.map(() => 0),
                hours: Array(24).fill(0), weekdays: Array(7).fill(0),
                perms: {}, endpoints: {}, days: new Set(), calls7: 0, callsToday: 0,
            });
            const add = (acc, r) => {
                acc.total += r.n; acc.errors += r.e || 0; acc.dsum += r.dsum || 0; acc.dn += r.dn || 0;
                if (!acc.last || r.last > acc.last) acc.last = r.last;
                const i = dayIdx[r.day];
                if (i !== undefined) { acc.series[i] += r.n; acc.seriesErr[i] += r.e || 0; }
                if (r.hour != null) acc.hours[r.hour] += r.n;
                acc.weekdays[r.weekday] += r.n;
                acc.days.add(r.day);
                if (r.day >= since7) acc.calls7 += r.n;
                if (r.day === today) acc.callsToday += r.n;
                const pk = r.perm || '_none';
                const p = acc.perms[pk] = acc.perms[pk] || { count: 0, errors: 0, last: null };
                p.count += r.n; p.errors += r.e || 0; if (!p.last || r.last > p.last) p.last = r.last;
                const ek = `${r.method} ${r.ep}`;
                const e = acc.endpoints[ek] = acc.endpoints[ek] || { method: r.method, endpoint: r.ep, perm: r.perm, count: 0, errors: 0, dsum: 0, dn: 0, last: null };
                e.count += r.n; e.errors += r.e || 0; e.dsum += r.dsum || 0; e.dn += r.dn || 0; if (!e.last || r.last > e.last) e.last = r.last;
            };

            const global = newAcc();
            const perApp = {};
            for (const r of rows) {
                add(global, r);
                const k = r.app_id == null ? 'unknown' : r.app_id;
                add(perApp[k] = perApp[k] || newAcc(), r);
            }

            const fmtEndpoints = (acc, n) => Object.values(acc.endpoints)
                .sort((a, b) => b.count - a.count).slice(0, n)
                .map(e => ({ method: e.method, endpoint: e.endpoint, permission: e.perm, count: e.count, errors: e.errors, avg_ms: e.dn ? Math.round(e.dsum / e.dn) : null, last: e.last }));
            const fmtPerms = (acc) => Object.entries(acc.perms).map(([id, p]) => ({
                id, label: PERM_BY_ID[id]?.label || (id === '_none' ? 'Routes sans permission (ex. statut)' : id),
                service: PERM_BY_ID[id]?.service || '—', count: p.count, errors: p.errors, last: p.last,
            })).sort((a, b) => b.count - a.count);

            // Usage par service, avec le détail par application et par fonction.
            const byService = {};
            for (const r of rows) {
                const perm = PERM_BY_ID[r.perm];
                if (!perm) continue;
                const s = byService[perm.service] = byService[perm.service] || { service: perm.service, count: 0, control: 0, errors: 0, apps: {}, permissions: {} };
                const ak = r.app_id == null ? 'unknown' : r.app_id;
                const a = s.apps[ak] = s.apps[ak] || { app_id: r.app_id, count: 0, control: 0, errors: 0, perms: {} };
                // count = vrais appels ; control = appels de contrôle (voir isControlEndpoint)
                if (isControlEndpoint(r.ep)) { s.control += r.n; a.control += r.n; continue; }
                s.count += r.n; s.errors += r.e || 0;
                a.count += r.n; a.errors += r.e || 0;
                a.perms[perm.id] = (a.perms[perm.id] || 0) + r.n;
                s.permissions[perm.id] = (s.permissions[perm.id] || 0) + r.n;
            }
            const appName = Object.fromEntries(apps.map(a => [a.id, a.name]));
            for (const s of Object.values(byService)) {
                s.apps = Object.values(s.apps).filter(a => a.count > 0).map(a => ({
                    ...a, name: a.app_id == null ? 'Clé invalide / absente' : (appName[a.app_id] || `#${a.app_id}`),
                    perms: Object.entries(a.perms).map(([id, count]) => ({ id, label: PERM_BY_ID[id].label, count })).sort((x, y) => y.count - x.count),
                })).sort((x, y) => y.count - x.count);
                s.permissions = Object.entries(s.permissions).map(([id, count]) => ({ id, label: PERM_BY_ID[id].label, count })).sort((x, y) => y.count - x.count);
            }

            const appStats = apps.map(a => {
                const acc = perApp[a.id] || newAcc();
                const granted = parseRoutes(a.authorized_routes);
                const allAccess = granted.includes('*');
                const usedPerms = Object.keys(acc.perms).filter(p => p !== '_none' && PERM_BY_ID[p]);
                const grantedList = allAccess ? PERMISSIONS.map(p => p.id) : granted.filter(g => PERM_BY_ID[g]);
                const unused = grantedList.filter(g => !usedPerms.includes(g));
                let suggestion = { type: 'none' };
                if (allAccess && acc.total > 0) suggestion = { type: 'replace_wildcard', keep: usedPerms };
                else if (allAccess) suggestion = { type: 'unused_key' };
                else if (unused.length && acc.total > 0) suggestion = { type: 'remove', remove: unused, keep: grantedList.filter(g => usedPerms.includes(g)) };
                else if (acc.total === 0) suggestion = { type: 'unused_key' };
                const activeDays = acc.days.size;
                return {
                    id: a.id, name: a.name, is_active: a.is_active, created_at: a.created_at,
                    all_access: allAccess, granted: allAccess ? ['*'] : granted,
                    total: acc.total, errors: acc.errors, error_rate: acc.total ? acc.errors / acc.total : 0,
                    avg_ms: acc.dn ? Math.round(acc.dsum / acc.dn) : null,
                    last_call: acc.last, active_days: activeDays,
                    avg_per_active_day: activeDays ? Math.round(acc.total / activeDays) : 0,
                    calls_7d: acc.calls7, calls_today: acc.callsToday,
                    series: acc.series, series_errors: acc.seriesErr, hours: acc.hours, weekdays: acc.weekdays,
                    permissions: fmtPerms(acc),
                    used_permissions: usedPerms,
                    unused_permissions: unused,
                    endpoints: fmtEndpoints(acc, 15),
                    suggestion,
                };
            }).sort((x, y) => y.total - x.total);

            const unknown = perApp.unknown;
            const data = {
                days, generated_at: new Date().toISOString(), day_labels: dayList,
                permissions_catalog: PERMISSIONS,
                global: {
                    total: global.total, errors: global.errors, error_rate: global.total ? global.errors / global.total : 0,
                    avg_ms: global.dn ? Math.round(global.dsum / global.dn) : null,
                    avg_per_day: Math.round(global.total / days),
                    peak_day: dayList.reduce((best, d, i) => global.series[i] > (best?.n || 0) ? { day: d, n: global.series[i] } : best, null),
                    active_apps: appStats.filter(a => a.total > 0).length,
                    series: global.series, series_errors: global.seriesErr, hours: global.hours, weekdays: global.weekdays,
                    services: Object.values(byService).sort((a, b) => b.count - a.count),
                    permissions: fmtPerms(global),
                    endpoints: fmtEndpoints(global, 25),
                },
                unknown_key: unknown ? { total: unknown.total, last: unknown.last, endpoints: fmtEndpoints(unknown, 5) } : null,
                apps: appStats,
                services: SERVICES,
            };
            cache.set(days, { at: Date.now(), data });
            res.json(data);
        } catch (e) {
            console.error('[USAGE OVERVIEW]', e);
            res.status(500).json({ error: e.message });
        }
    });

    // --- Restriction des permissions d'une clé ---
    app.post('/api/admin/usage/apps/:id/permissions', authenticateAdmin, async (req, res) => {
        const routes = req.body?.authorized_routes;
        if (!Array.isArray(routes)) return res.status(400).json({ error: 'authorized_routes (tableau) attendu' });
        const clean = routes.includes('*') ? ['*'] : [...new Set(routes.filter(r => PERM_BY_ID[r]))];
        const appRow = await db.get('SELECT id, name, authorized_routes FROM external_apps WHERE id = ?', [req.params.id]);
        if (!appRow) return res.status(404).json({ error: 'Application introuvable' });
        await db.run('UPDATE external_apps SET authorized_routes = ? WHERE id = ?', [JSON.stringify(clean), appRow.id]);
        console.log(`[USAGE] Permissions de « ${appRow.name} » : ${appRow.authorized_routes} → ${JSON.stringify(clean)} (par ${req.user?.username})`);
        cache.clear();
        res.json({ id: appRow.id, authorized_routes: clean, previous: parseRoutes(appRow.authorized_routes) });
        notifyKeyChange(app, db, { action: 'Droits de clé API modifiés (analyse des usages)', keyName: appRow.name, req, before: appRow.authorized_routes, after: clean });
    });
};
