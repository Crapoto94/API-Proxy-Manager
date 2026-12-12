/**
 * Intégration API Nova (proxy d'accès aux bases Oracle : Sedit Finances, Astech,
 * Sedit RH, Arpège…).
 *
 * API Nova est une série d'API, une par domaine (un port chacune), avec ses propres
 * clés, journaux d'appels et comptes d'administration. L'APM s'y connecte avec un
 * compte d'administration API Nova (rôle « admin ») et :
 *   - demande automatiquement les sous-clés API Nova d'une application APM
 *     (POST {api}/api/admin/keys), en conserve le secret chiffré et la rattache à
 *     l'application ;
 *   - relaie les appels des applications : /api/v1/nova/{api}/{chemin} avec la seule
 *     clé APM ; l'APM ajoute la sous-clé API Nova correspondante (plus besoin de gérer
 *     deux clés côté application) ;
 *   - expose à la console l'état, les statistiques, les clés et les journaux d'appels
 *     de chaque API Nova.
 *
 * Admin (console)   : /api/admin/nova/...
 * Client (clé APM)  : /api/v1/nova/:api/*   (permission nova_access)
 */
const { notifyKeyChange } = require('../key_alerts');
const axios = require('axios');
const { createCipher } = require('../secrets');

const DEFAULT_APIS = [
    ['seditgf', 'Sedit Finances', 3420],
    ['astech', 'Astech (patrimoine)', 3430],
    ['seditrh', 'Sedit RH', 3440],
    ['arpegeconcerto', 'Arpège Concerto', 3450],
    ['arpegegeneral', 'Arpège Général', 3460],
    ['opensub', 'OpenSub', 3470],
];

module.exports = async function registerNova(app, db, authenticateAdmin) {
    await db.exec(`
        CREATE TABLE IF NOT EXISTS nova_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            is_enabled INTEGER DEFAULT 0,
            admin_login TEXT,
            admin_password TEXT
        );
        CREATE TABLE IF NOT EXISTS nova_apis (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            base_url TEXT NOT NULL,
            is_enabled INTEGER DEFAULT 1,
            sort INTEGER DEFAULT 0
        );
        -- Sous-clés API Nova demandées par l'APM pour une application APM (une par API et base).
        CREATE TABLE IF NOT EXISTS nova_keys (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            app_id INTEGER NOT NULL,
            nova_api TEXT NOT NULL,
            nova_key_id TEXT NOT NULL,
            prefix TEXT,
            secret_enc TEXT NOT NULL,
            environnement TEXT,
            scopes TEXT,
            perimetre TEXT,
            status TEXT DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            created_by TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_nova_keys_app ON nova_keys(app_id, nova_api);
    `);
    await db.run('INSERT OR IGNORE INTO nova_settings (id) VALUES (1)');
    // Jeton de service (ADMIN_SERVICE_TOKENS côté API Nova), chiffré : remplace le couple identifiant / mot de passe.
    const cols = (await db.all('PRAGMA table_info(nova_settings)')).map(c => c.name);
    if (!cols.includes('service_token_enc')) await db.exec('ALTER TABLE nova_settings ADD COLUMN service_token_enc TEXT');
    for (const [i, [id, name, port]] of DEFAULT_APIS.entries()) {
        await db.run('INSERT OR IGNORE INTO nova_apis (id, name, base_url, sort) VALUES (?, ?, ?, ?)', [id, name, `http://10.103.130.106:${port}`, i]);
    }
    const cipher = await createCipher(db);

    // ---------------------------------------------------------------- client admin Nova
    const tokens = new Map(); // api -> { token, exp }

    async function getApi(id) {
        const api = await db.get('SELECT * FROM nova_apis WHERE id = ?', [id]);
        if (!api) { const e = new Error(`API Nova inconnue : ${id}`); e.status = 404; throw e; }
        return api;
    }

    async function adminToken(api, force = false) {
        const s = await db.get('SELECT * FROM nova_settings WHERE id = 1');
        if (s?.service_token_enc) return cipher.decrypt(s.service_token_enc);
        const cached = tokens.get(api.id);
        if (!force && cached && cached.exp > Date.now()) return cached.token;
        if (!s?.admin_login || !s?.admin_password) {
            const e = new Error("Jeton de service API Nova non renseigné (API Nova > Paramètres)"); e.status = 503; throw e;
        }
        const r = await axios.post(`${api.base_url}/api/admin/auth/login`, { username: s.admin_login, password: s.admin_password }, { timeout: 10000, validateStatus: () => true });
        if (r.status !== 200 || !r.data?.token) {
            const e = new Error(`Connexion à ${api.name} refusée : ${r.data?.detail || r.data?.title || 'HTTP ' + r.status}`); e.status = 502; throw e;
        }
        tokens.set(api.id, { token: r.data.token, exp: Date.now() + 7 * 3600 * 1000, user: r.data.user });
        return r.data.token;
    }

    /** Appel de l'API d'administration d'une API Nova (reconnexion automatique sur 401). */
    async function novaAdmin(apiId, method, path, { data, params } = {}) {
        const api = await getApi(apiId);
        for (let attempt = 0; attempt < 2; attempt++) {
            const token = await adminToken(api, attempt > 0);
            const r = await axios({ method, url: `${api.base_url}/api/admin${path}`, data, params, timeout: 20000, headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true });
            if (r.status === 401 && attempt === 0) continue;
            if (r.status >= 400) {
                const e = new Error(r.data?.detail || r.data?.title || `HTTP ${r.status}`); e.status = r.status; e.nova = r.data; throw e;
            }
            return r.data;
        }
    }

    const fail = (res, e) => res.status(e.status && e.status < 600 ? e.status : 502).json({ error: e.message, nova: e.nova || undefined });

    // ---------------------------------------------------------------- admin : paramètres
    app.get('/api/admin/nova/settings', authenticateAdmin, async (req, res) => {
        const s = await db.get('SELECT is_enabled, admin_login, admin_password, service_token_enc FROM nova_settings WHERE id = 1');
        const apis = await db.all('SELECT * FROM nova_apis ORDER BY sort, id');
        res.json({ is_enabled: s.is_enabled, has_token: !!s.service_token_enc, legacy_login: !s.service_token_enc && !!s.admin_login, apis });
    });

    app.put('/api/admin/nova/settings', authenticateAdmin, async (req, res) => {
        const { is_enabled, service_token, apis } = req.body || {};
        if (service_token && String(service_token).trim().length < 32) return res.status(400).json({ error: 'Jeton de service : 32 caractères minimum' });
        await db.run('UPDATE nova_settings SET is_enabled = ? WHERE id = 1', [is_enabled ? 1 : 0]);
        if (service_token) {
            // Le jeton remplace l'ancien compte : plus aucun mot de passe d'administrateur conservé.
            await db.run('UPDATE nova_settings SET service_token_enc = ?, admin_login = NULL, admin_password = NULL WHERE id = 1', [cipher.encrypt(String(service_token).trim())]);
            tokens.clear();
        }
        if (Array.isArray(apis)) {
            for (const a of apis) {
                if (!a.id || !/^[a-z0-9_-]+$/i.test(a.id)) continue;
                await db.run(`INSERT INTO nova_apis (id, name, base_url, is_enabled, sort) VALUES (?, ?, ?, ?, ?)
                              ON CONFLICT(id) DO UPDATE SET name = excluded.name, base_url = excluded.base_url, is_enabled = excluded.is_enabled`,
                    [a.id, a.name || a.id, String(a.base_url || '').replace(/\/+$/, ''), a.is_enabled ? 1 : 0, a.sort ?? 99]);
            }
        }
        tokens.clear();
        res.json({ ok: true });
    });

    // État de chaque API : santé publique + connexion d'administration
    let statusCache = { at: 0, data: null };
    async function apisStatus(force = false) {
        if (!force && statusCache.data && Date.now() - statusCache.at < 60000) return statusCache.data;
        const apis = await db.all('SELECT * FROM nova_apis WHERE is_enabled = 1 ORDER BY sort, id');
        const data = await Promise.all(apis.map(async api => {
            const t = Date.now();
            const st = await axios.get(`${api.base_url}/api/status`, { timeout: 4000, validateStatus: () => true }).catch(e => ({ status: 0, error: e.message }));
            let admin = null;
            try { await adminToken(api); admin = { ok: true, user: tokens.get(api.id)?.user || null }; }
            catch (e) { admin = { ok: false, error: e.message }; }
            return { id: api.id, name: api.name, base_url: api.base_url, up: st.status === 200 && st.data?.ok !== false, app: st.data?.app, ms: Date.now() - t, error: st.error, admin };
        }));
        statusCache = { at: Date.now(), data };
        return data;
    }
    app.locals.novaStatus = apisStatus;

    /** Révoque (côté API Nova) les sous-clés d'une clé APM supprimée ; renvoie le nombre révoqué et les échecs. */
    app.locals.novaRevokeForApp = async (appId) => {
        const list = await db.all("SELECT * FROM nova_keys WHERE app_id = ? AND status <> 'revoked'", [appId]);
        let revoked = 0; const errors = [];
        for (const k of list) {
            try { await novaAdmin(k.nova_api, 'post', `/keys/${k.nova_key_id}/revoke`); revoked++; }
            catch (e) { errors.push(`${k.nova_api} : ${e.message}`); }
            await db.run("UPDATE nova_keys SET status = 'revoked', secret_enc = NULL WHERE id = ?", [k.id]);
        }
        return { revoked, total: list.length, errors };
    };

    app.get('/api/admin/nova/status', authenticateAdmin, async (req, res) => {
        try { res.json(await apisStatus(!!req.query.refresh)); } catch (e) { fail(res, e); }
    });

    // Lecture : catalogue des droits, statistiques, journaux, clés (avec rattachement APM)
    for (const [route, path] of [['catalogue', '/catalogue'], ['stats', '/stats'], ['audit', '/audit']]) {
        app.get(`/api/admin/nova/apis/:api/${route}`, authenticateAdmin, async (req, res) => {
            try { res.json(await novaAdmin(req.params.api, 'get', path, { params: req.query })); } catch (e) { fail(res, e); }
        });
    }

    app.get('/api/admin/nova/apis/:api/keys', authenticateAdmin, async (req, res) => {
        try {
            const out = await novaAdmin(req.params.api, 'get', '/keys', { params: req.query });
            const managed = await db.all(`SELECT nk.nova_key_id, nk.app_id, ea.name AS app_name FROM nova_keys nk LEFT JOIN external_apps ea ON ea.id = nk.app_id WHERE nk.nova_api = ?`, [req.params.api]);
            const byId = Object.fromEntries(managed.map(m => [m.nova_key_id, m]));
            res.json({ data: (out.data || []).map(k => ({ ...k, apm: byId[k.id] || null })) });
        } catch (e) { fail(res, e); }
    });

    app.get('/api/admin/nova/apis/:api/keys/:id', authenticateAdmin, async (req, res) => {
        try { res.json(await novaAdmin(req.params.api, 'get', `/keys/${encodeURIComponent(req.params.id)}`)); } catch (e) { fail(res, e); }
    });

    // ---------------------------------------------------------------- admin : sous-clés d'une application APM
    app.get('/api/admin/nova/apps', authenticateAdmin, async (req, res) => {
        const rows = await db.all(`SELECT nk.id, nk.app_id, ea.name AS app_name, nk.nova_api, na.name AS api_name, nk.nova_key_id, nk.prefix, nk.environnement, nk.scopes, nk.perimetre, nk.status, nk.created_at, nk.created_by
                                   FROM nova_keys nk LEFT JOIN external_apps ea ON ea.id = nk.app_id LEFT JOIN nova_apis na ON na.id = nk.nova_api
                                   ORDER BY ea.name, nk.nova_api`);
        res.json(rows.map(r => ({ ...r, scopes: JSON.parse(r.scopes || '[]'), perimetre: JSON.parse(r.perimetre || '{}') })));
    });

    /** Crée ou ajuste la sous-clé d'une application pour une API Nova et une base ; renvoie { row, existing }. */
    async function upsertSubKey(appRow, api, environnement, scopes, perimetre, req) {
            const existing = await db.get("SELECT * FROM nova_keys WHERE app_id = ? AND nova_api = ? AND environnement = ? AND status <> 'revoked'", [appRow.id, api, environnement]);

            let row;
            if (existing) {
                // Même application, même API et même base : on ajuste les droits de la clé existante.
                const out = await novaAdmin(api, 'patch', `/keys/${existing.nova_key_id}`, { data: { scopes, perimetre } });
                await db.run('UPDATE nova_keys SET scopes = ?, perimetre = ? WHERE id = ?', [JSON.stringify(out.key.scopes || scopes), JSON.stringify(out.key.perimetre || perimetre), existing.id]);
                row = { id: existing.id, updated: true };
            } else {
                const out = await novaAdmin(api, 'post', '/keys', {
                    data: {
                        nom: `APM · ${appRow.name}`,
                        application: appRow.name,
                        proprietaire: 'API Proxy Manager',
                        notes: `Sous-clé gérée automatiquement par l'API Proxy Manager pour l'application « ${appRow.name} » (#${appRow.id}). Ne pas modifier ici : passer par la console APM.`,
                        environnement, scopes, perimetre,
                    },
                });
                const r = await db.run(`INSERT INTO nova_keys (app_id, nova_api, nova_key_id, prefix, secret_enc, environnement, scopes, perimetre, status, created_by)
                                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
                    [appRow.id, api, out.key.id, out.key.prefix || null, cipher.encrypt(out.secret), environnement, JSON.stringify(out.key.scopes || scopes), JSON.stringify(out.key.perimetre || perimetre), req.user?.username || null]);
                row = { id: r.lastID, created: true };
            }
            return { row, existing };
    }

    /** Permission nova_access de la clé APM : présente si et seulement si la clé a au moins une sous-clé active. */
    async function syncNovaAccess(appId) {
        const appRow = await db.get('SELECT authorized_routes FROM external_apps WHERE id = ?', [appId]);
        if (!appRow) return;
        const routes = JSON.parse(appRow.authorized_routes || '[]');
        if (routes.includes('*')) return;
        const n = (await db.get("SELECT COUNT(*) n FROM nova_keys WHERE app_id = ? AND status <> 'revoked'", [appId])).n;
        const next = n ? [...new Set([...routes, 'nova_access'])] : routes.filter(r => r !== 'nova_access');
        if (JSON.stringify(next) !== JSON.stringify(routes)) await db.run('UPDATE external_apps SET authorized_routes = ? WHERE id = ?', [JSON.stringify(next), appId]);
    }

    /**
     * Demande (ou met à jour) la sous-clé API Nova d'une application APM.
     * Corps : { api, environnement: prod|test|both, scopes: [...], perimetre: {...} }
     */
    app.post('/api/admin/nova/apps/:appId/keys', authenticateAdmin, async (req, res) => {
        const { api, environnement = 'prod', scopes = [], perimetre = {} } = req.body || {};
        try {
            const appRow = await db.get('SELECT id, name, authorized_routes FROM external_apps WHERE id = ?', [req.params.appId]);
            if (!appRow) return res.status(404).json({ error: 'Application introuvable' });
            if (!Array.isArray(scopes) || !scopes.length) return res.status(400).json({ error: 'Au moins un droit (scope) est requis' });
            const { row, existing } = await upsertSubKey(appRow, api, environnement, scopes, perimetre, req);

            // La clé APM doit porter la permission nova_access (sauf accès total).
            const routes = JSON.parse(appRow.authorized_routes || '["*"]');
            if (!routes.includes('*') && !routes.includes('nova_access')) {
                await db.run('UPDATE external_apps SET authorized_routes = ? WHERE id = ?', [JSON.stringify([...routes, 'nova_access']), appRow.id]);
            }
            console.log(`[NOVA] Sous-clé ${row.created ? 'créée' : 'mise à jour'} : ${appRow.name} → ${api} (${environnement}) ${scopes.join(',')} par ${req.user?.username}`);
            notifyKeyChange(app, db, {
                action: row.created ? `Nouvelle sous-clé API Nova (${api})` : `Sous-clé API Nova modifiée (${api})`, keyName: appRow.name, req,
                sensitive: scopes.some(x => String(x).endsWith(':write')),
                details: [`API Nova : ${api}, base : ${environnement}`, `Droits : ${scopes.join(', ') || 'aucun'}`,
                    Object.keys(perimetre || {}).length ? `Périmètre : ${Object.entries(perimetre).map(([k, v]) => `${k} = ${[].concat(v).join(', ')}`).join(' ; ')}` : 'Périmètre : tout',
                    ...(existing ? [`Droits précédents : ${JSON.parse(existing.scopes || '[]').join(', ') || 'aucun'}`] : [])],
            });
            res.status(row.created ? 201 : 200).json(row);
        } catch (e) { fail(res, e); }
    });

    // ---------------------------------------------------------------- droits fins : catalogue de toutes les API Nova
    // Fonctions (scopes) de chaque API, lues en direct dans son catalogue, avec les routes qu'elles ouvrent (OpenAPI x-scopes).
    let catCache = { at: 0, data: null };
    async function catalogues(refresh = false) {
        if (!refresh && catCache.data && Date.now() - catCache.at < 10 * 60000) return catCache.data;
        const apis = await db.all('SELECT * FROM nova_apis WHERE is_enabled = 1 ORDER BY sort, id');
        const data = await Promise.all(apis.map(async (a) => {
            try {
                const [cat, spec] = await Promise.all([
                    novaAdmin(a.id, 'get', '/catalogue'),
                    axios.get(`${a.base_url}/api/v1/openapi.json`, { timeout: 10000 }).then(r => r.data).catch(() => null),
                ]);
                const routes = {};
                for (const [p, ops] of Object.entries(spec?.paths || {})) {
                    for (const [m, op] of Object.entries(ops || {})) {
                        for (const sc of [].concat(op?.['x-scopes'] || [])) (routes[sc] = routes[sc] || []).push({ method: m.toUpperCase(), path: p.replace(/^\/api\/v1/, ''), summary: op.summary || '' });
                    }
                }
                return {
                    id: a.id, name: a.name, ok: true,
                    scopes: (cat.scopes || []).map(s => ({ id: s.id, groupe: s.groupe || 'Autres', libelle: s.libelle || s.id, description: s.description || '', sensible: !!s.sensible, write: !!s.ecriture || String(s.id).endsWith(':write'), routes: routes[s.id] || [] })),
                    dimensions: cat.dimensions || [], presets: (cat.presets || []).map(p => ({ nom: p.nom, description: p.description, scopes: p.scopes || [] })),
                    bases: Object.keys(cat.bases || { prod: 1 }),
                };
            } catch (e) { return { id: a.id, name: a.name, ok: false, error: e.message, scopes: [], dimensions: [], presets: [] }; }
        }));
        catCache = { at: Date.now(), data };
        return data;
    }
    app.locals.novaCatalogues = catalogues;
    app.get('/api/admin/nova/catalogues', authenticateAdmin, async (req, res) => {
        try { res.json(await catalogues(!!req.query.refresh)); } catch (e) { fail(res, e); }
    });

    /**
     * Droits Nova d'une clé APM, API par API, en une fois (éditeur de clé).
     * Corps : { access: { <api>: { environnement: prod|test|both, scopes: [...], perimetre: {...} } } }
     * scopes vide → les sous-clés de cette API sont révoquées. Les API absentes du corps ne changent pas.
     */
    app.put('/api/admin/nova/apps/:appId/access', authenticateAdmin, async (req, res) => {
        const access = req.body?.access || {};
        const appRow = await db.get('SELECT id, name, authorized_routes FROM external_apps WHERE id = ?', [req.params.appId]);
        if (!appRow) return res.status(404).json({ error: 'Application introuvable' });
        const results = [], details = [];
        let sensitive = false;
        for (const [api, conf] of Object.entries(access)) {
            if (!(await db.get('SELECT id FROM nova_apis WHERE id = ?', [api]))) { results.push({ api, error: 'API inconnue' }); continue; }
            const scopes = Array.isArray(conf?.scopes) ? [...new Set(conf.scopes.map(String))] : [];
            const env = ['prod', 'test', 'both'].includes(conf?.environnement) ? conf.environnement : 'prod';
            const perimetre = conf?.perimetre && typeof conf.perimetre === 'object' ? conf.perimetre : {};
            try {
                const current = await db.all("SELECT * FROM nova_keys WHERE app_id = ? AND nova_api = ? AND status <> 'revoked'", [appRow.id, api]);
                if (!scopes.length) {
                    for (const k of current) {
                        try { await novaAdmin(api, 'post', `/keys/${k.nova_key_id}/revoke`); } catch (e) { results.push({ api, warning: e.message }); }
                        await db.run("UPDATE nova_keys SET status = 'revoked', secret_enc = NULL WHERE id = ?", [k.id]);
                    }
                    if (current.length) { results.push({ api, revoked: current.length }); details.push(`${api} : accès retiré (sous-clé révoquée)`); }
                    continue;
                }
                const same = current.find(k => k.environnement === env);
                const before = same ? JSON.parse(same.scopes || '[]') : [];
                if (same && JSON.stringify([...before].sort()) === JSON.stringify([...scopes].sort()) && JSON.stringify(JSON.parse(same.perimetre || '{}')) === JSON.stringify(perimetre)) { results.push({ api, unchanged: true }); continue; }
                const { row } = await upsertSubKey(appRow, api, env, scopes, perimetre, req);
                // Une autre base que celle demandée : l'ancienne sous-clé est révoquée
                for (const k of current.filter(k => k.environnement !== env)) {
                    try { await novaAdmin(api, 'post', `/keys/${k.nova_key_id}/revoke`); } catch { /* déjà révoquée */ }
                    await db.run("UPDATE nova_keys SET status = 'revoked', secret_enc = NULL WHERE id = ?", [k.id]);
                }
                results.push({ api, ...row });
                const added = scopes.filter(s => !before.includes(s)), removed = before.filter(s => !scopes.includes(s));
                if (added.some(s => s.endsWith(':write'))) sensitive = true;
                details.push(`${api} (${env}) : ${row.created ? 'nouvelle sous-clé' : 'droits ajustés'}${added.length ? ` · ajoutés : ${added.join(', ')}` : ''}${removed.length ? ` · retirés : ${removed.join(', ')}` : ''}`);
            } catch (e) { results.push({ api, error: e.message }); }
        }
        await syncNovaAccess(appRow.id);
        if (details.length) notifyKeyChange(app, db, { action: 'Droits API Nova modifiés', keyName: appRow.name, req, sensitive, details });
        res.json({ results });
    });

    app.post('/api/admin/nova/keys/:id/:action', authenticateAdmin, async (req, res) => {
        const { action } = req.params;
        if (!['suspend', 'resume', 'revoke', 'rotate'].includes(action)) return res.status(400).json({ error: 'Action inconnue' });
        try {
            const k = await db.get('SELECT * FROM nova_keys WHERE id = ?', [req.params.id]);
            if (!k) return res.status(404).json({ error: 'Sous-clé introuvable' });
            if (action === 'rotate') {
                const out = await novaAdmin(k.nova_api, 'post', `/keys/${k.nova_key_id}/rotate`, { data: { recouvrement_heures: 0 } });
                await db.run("UPDATE nova_keys SET nova_key_id = ?, prefix = ?, secret_enc = ?, status = 'active' WHERE id = ?", [out.key.id, out.key.prefix || null, cipher.encrypt(out.secret), k.id]);
            } else {
                const out = await novaAdmin(k.nova_api, 'post', `/keys/${k.nova_key_id}/${action}`);
                await db.run('UPDATE nova_keys SET status = ? WHERE id = ?', [out.key?.status || { suspend: 'suspended', resume: 'active', revoke: 'revoked' }[action], k.id]);
            }
            console.log(`[NOVA] ${action} sous-clé #${k.id} (${k.nova_api}) par ${req.user?.username}`);
            const appRow = await db.get('SELECT name FROM external_apps WHERE id = ?', [k.app_id]);
            notifyKeyChange(app, db, {
                action: `Sous-clé API Nova ${{ suspend: 'suspendue', resume: 'réactivée', revoke: 'révoquée', rotate: 'renouvelée' }[action]} (${k.nova_api})`,
                keyName: appRow?.name || `#${k.app_id}`, req, sensitive: action === 'resume', details: [`API Nova : ${k.nova_api}, base : ${k.environnement}`],
            });
            res.json({ ok: true });
        } catch (e) { fail(res, e); }
    });

    // ---------------------------------------------------------------- client : relais /api/v1/nova/:api/*
    const { proxyRouter, verifyApiKey } = app.locals;

    /**
     * @openapi
     * /api/v1/nova/{api}/{chemin}:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Relais vers API Nova (bases Oracle) avec la seule clé APM
     *     description: |
     *       Relaie l'appel vers la route /api/v1/{chemin} de l'API Nova {api} (seditgf, astech,
     *       seditrh, arpegeconcerto…) en ajoutant la sous-clé API Nova de l'application, demandée
     *       et gérée par l'APM. Méthodes GET, POST, PATCH, DELETE acceptées ; paramètres, corps et
     *       en-têtes X-Api-Env, X-User-Username, X-User-Email, X-User-Name transmis tels quels.
     *       Exemple : GET /api/v1/nova/seditgf/factures?limit=50
     *     security:
     *       - ApiKeyAuth: []
     *     parameters:
     *       - { in: path, name: api, required: true, schema: { type: string }, example: seditgf }
     *       - { in: path, name: chemin, required: true, schema: { type: string }, example: factures }
     *     responses:
     *       200: { description: Réponse de l'API Nova }
     *       403: { description: Aucune sous-clé API Nova pour cette application et cette API }
     */
    proxyRouter.all('/nova/:api/*path', verifyApiKey, async (req, res) => {
        const appEntry = req.externalApp;
        const apiId = req.params.api;
        try {
            const api = await getApi(apiId);
            const env = String(req.headers['x-api-env'] || '').toLowerCase();
            const keys = await db.all("SELECT * FROM nova_keys WHERE app_id = ? AND nova_api = ? AND status = 'active'", [appEntry.id, apiId]);
            // Clé de la base demandée en priorité, sinon clé « both », sinon la seule disponible.
            const key = keys.find(k => k.environnement === env) || keys.find(k => k.environnement === 'both') || (env ? null : keys.find(k => k.environnement === 'prod') || keys[0]);
            if (!key) {
                return res.status(403).json({ error: `Aucune sous-clé API Nova active pour « ${appEntry.name} » sur ${api.name}${env ? ` (base ${env})` : ''}. À demander dans la console APM, page API Nova.` });
            }
            const rest = req.originalUrl.replace(/^\/api\/v1\/nova\/[^/]+/, '');
            const headers = {
                Authorization: `Bearer ${cipher.decrypt(key.secret_enc)}`,
                'X-Client-App': appEntry.name,
                Accept: req.headers.accept || 'application/json',
            };
            for (const h of ['x-api-env', 'x-user-username', 'x-user-email', 'x-user-name', 'content-type']) if (req.headers[h]) headers[h] = req.headers[h];
            const hasJson = req.is('application/json');
            const r = await axios({
                method: req.method, url: `${api.base_url}/api/v1${rest}`, headers,
                data: ['GET', 'HEAD'].includes(req.method) ? undefined : (hasJson ? req.body : req),
                responseType: 'arraybuffer', timeout: 120000, maxBodyLength: Infinity, maxContentLength: Infinity,
                validateStatus: () => true,
            });
            const type = String(r.headers['content-type'] || '');
            if (type.includes('json')) {
                let body; try { body = JSON.parse(Buffer.from(r.data).toString('utf8')); } catch { body = { raw: Buffer.from(r.data).toString('utf8') }; }
                return res.status(r.status).json(body); // journalisé par proxyLogger
            }
            // Réponse binaire (pièce jointe, document…) : transmise telle quelle et journalisée ici.
            for (const h of ['content-type', 'content-disposition', 'content-length']) if (r.headers[h]) res.setHeader(h, r.headers[h]);
            db.run('INSERT INTO proxy_logs (app_id, endpoint, method, query_params, payload, status, response_payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [appEntry.id, req.originalUrl, req.method, JSON.stringify(req.query || {}), null, r.status, `[${type || 'binaire'} ${Buffer.byteLength(r.data)} octets]`]).catch(() => {});
            res.status(r.status).send(Buffer.from(r.data));
        } catch (e) {
            res.status(e.status && e.status < 600 ? e.status : 502).json({ error: `API Nova : ${e.message}` });
        }
    });
};
