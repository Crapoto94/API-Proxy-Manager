/**
 * Relais vers les services du DSIHUB (AppDSI), en lecture seule.
 *
 * L'APM détient UNE clé API du DSIHUB (périmètre « * », lecture seule), chiffrée en base.
 * Une application appelle /api/v1/dsihub/{service}/{chemin} avec sa seule clé APM ; l'APM
 * vérifie qu'elle a le droit du service visé (dsihub_tickets, dsihub_parc… : voir
 * DSIHUB_SERVICES dans permissions.js), puis relaie vers {base_url}/api/{service}/{chemin}
 * avec sa clé DSIHUB. Le filtrage par service est donc fait ici, avant tout appel au DSIHUB.
 *
 * Seules les requêtes GET sont relayées : la passerelle du DSIHUB n'accepte que la lecture
 * pour une clé API, et l'APM ne garde aucune donnée relayée (journal d'appel seulement).
 *
 * Admin (console)   : /api/admin/dsihub/settings, /api/admin/dsihub/test
 * Client (clé APM)  : GET /api/v1/dsihub/*   (droit dsihub_<service>)
 */
const axios = require('axios');
const { createCipher } = require('../secrets');
const { DSIHUB_SERVICES, dsihubServiceForPath } = require('../permissions');

module.exports = async function registerDsihub(app, db, authenticateAdmin) {
    await db.exec(`
        CREATE TABLE IF NOT EXISTS dsihub_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            is_enabled INTEGER DEFAULT 0,
            base_url TEXT,
            api_key_enc TEXT,
            updated_at DATETIME,
            updated_by TEXT
        );
    `);
    await db.run("INSERT OR IGNORE INTO dsihub_settings (id, base_url) VALUES (1, 'http://10.103.130.106:3001')");
    const cipher = await createCipher(db);

    const settings = () => db.get('SELECT * FROM dsihub_settings WHERE id = 1');
    const sansSlash = (u) => String(u || '').trim().replace(/\/+$/, '');

    /** Appel GET au DSIHUB avec la clé de l'APM. */
    async function dsihubGet(s, chemin, { params, accept, timeout = 60000 } = {}) {
        return axios.get(`${sansSlash(s.base_url)}/api${chemin}`, {
            params,
            headers: { 'X-API-Key': cipher.decrypt(s.api_key_enc), Accept: accept || 'application/json' },
            responseType: 'arraybuffer', timeout, maxRedirects: 0, maxContentLength: Infinity,
            validateStatus: () => true,
        });
    }

    // ---------------------------------------------------------------- admin : paramètres
    app.get('/api/admin/dsihub/settings', authenticateAdmin, async (req, res) => {
        const s = await settings();
        res.json({
            is_enabled: !!s.is_enabled, base_url: s.base_url || '', has_key: !!s.api_key_enc,
            updated_at: s.updated_at, updated_by: s.updated_by,
            services: DSIHUB_SERVICES.map(d => ({ id: `dsihub_${d.scope}`, scope: d.scope, label: d.label, segments: d.segments })),
        });
    });

    app.put('/api/admin/dsihub/settings', authenticateAdmin, async (req, res) => {
        const { is_enabled, base_url, api_key } = req.body || {};
        const url = sansSlash(base_url);
        if (url && !/^https?:\/\/[^\s/]+/i.test(url)) return res.status(400).json({ error: "Adresse du DSIHUB invalide (http(s)://hôte[:port])" });
        if (api_key && !/^dsk_\S{20,}$/.test(String(api_key).trim())) return res.status(400).json({ error: 'Clé du DSIHUB invalide : elle commence par dsk_' });
        await db.run('UPDATE dsihub_settings SET is_enabled = ?, base_url = ?, updated_at = CURRENT_TIMESTAMP, updated_by = ? WHERE id = 1',
            [is_enabled ? 1 : 0, url, req.user?.username || null]);
        if (api_key) await db.run('UPDATE dsihub_settings SET api_key_enc = ? WHERE id = 1', [cipher.encrypt(String(api_key).trim())]);
        res.json({ ok: true });
    });

    /**
     * Test : le DSIHUB répond-il, et accepte-t-il la clé ? La clé est contrôlée sur un chemin non
     * exposé : une clé valide reçoit « chemin non exposé » (403), une clé refusée 401 ou 403 « désactivée/expirée ».
     */
    app.post('/api/admin/dsihub/test', authenticateAdmin, async (req, res) => {
        const s = await settings();
        if (!s.base_url) return res.status(400).json({ error: "Adresse du DSIHUB non renseignée" });
        const t = Date.now();
        const sante = await axios.get(`${sansSlash(s.base_url)}/api/health`, { timeout: 8000, validateStatus: () => true }).catch(e => ({ status: 0, error: e.code || e.message }));
        const out = { joignable: sante.status > 0 && sante.status < 500, http: sante.status || null, erreur: sante.error || null, ms: Date.now() - t, cle: null };
        if (out.joignable && s.api_key_enc) {
            const r = await dsihubGet(s, '/__controle-cle-apm', { timeout: 8000 }).catch(e => ({ status: 0, data: Buffer.from(e.message) }));
            const msg = (() => { try { return JSON.parse(Buffer.from(r.data).toString('utf8')).error || ''; } catch { return ''; } })();
            out.cle = r.status === 403 && /pas exposé/i.test(msg) ? { ok: true, message: 'Clé acceptée par le DSIHUB' }
                : { ok: false, message: msg || `HTTP ${r.status}` };
        } else if (!s.api_key_enc) out.cle = { ok: false, message: 'Aucune clé enregistrée' };
        res.json(out);
    });

    // ---------------------------------------------------------------- client : relais GET /api/v1/dsihub/*
    const { proxyRouter, verifyApiKey } = app.locals;

    /**
     * @openapi
     * /api/v1/dsihub/{service}/{chemin}:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Lecture des services du DSIHUB (tickets, parc, télécom…) avec la clé APM
     *     description: |
     *       Relaie la lecture vers /api/{service}/{chemin} du DSIHUB. La clé APM doit avoir le droit
     *       du service (ex. dsihub_tickets pour /api/v1/dsihub/tickets/…, dsihub_parc pour
     *       /api/v1/dsihub/parc/…). Lecture seule (GET). Paramètres transmis tels quels.
     *       Exemple : GET /api/v1/dsihub/tickets?status=open
     *     security:
     *       - ApiKeyAuth: []
     *     parameters:
     *       - { in: path, name: service, required: true, schema: { type: string }, example: tickets }
     *       - { in: path, name: chemin, required: false, schema: { type: string } }
     *     responses:
     *       200: { description: Réponse du DSIHUB }
     *       403: { description: La clé n'a pas le droit de ce service du DSIHUB }
     *       404: { description: Service du DSIHUB inconnu }
     *       405: { description: Seule la lecture (GET) est relayée }
     *       503: { description: Relais DSIHUB désactivé ou non configuré }
     */
    proxyRouter.all('/dsihub/*path', verifyApiKey, async (req, res) => {
        if (req.method !== 'GET') { res.set('Allow', 'GET'); return res.status(405).json({ error: 'Seule la lecture (GET) des services du DSIHUB est relayée' }); }
        const rest = req.originalUrl.split('?')[0].replace(/^\/api\/v1\/dsihub/, '');
        const service = dsihubServiceForPath(rest);
        if (!service) return res.status(404).json({ error: 'Service du DSIHUB inconnu', services: DSIHUB_SERVICES.map(d => d.segments[0]) });
        const s = await settings();
        if (!s.is_enabled || !s.base_url || !s.api_key_enc) return res.status(503).json({ error: "Le relais vers le DSIHUB n'est pas activé dans l'APM" });
        try {
            const r = await dsihubGet(s, rest, { params: req.query, accept: req.headers.accept, timeout: 120000 });
            const type = String(r.headers['content-type'] || '');
            res.set('X-DSIHUB-Service', service.scope);
            if (type.includes('json')) {
                let body; try { body = JSON.parse(Buffer.from(r.data).toString('utf8')); } catch { body = { raw: Buffer.from(r.data).toString('utf8') }; }
                return res.status(r.status).json(body); // journalisé par proxyLogger
            }
            for (const h of ['content-type', 'content-disposition', 'content-length']) if (r.headers[h]) res.setHeader(h, r.headers[h]);
            db.run('INSERT INTO proxy_logs (app_id, endpoint, method, query_params, payload, status, response_payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [req.externalApp.id, req.originalUrl, req.method, JSON.stringify(req.query || {}), null, r.status, `[${type || 'binaire'} ${Buffer.byteLength(r.data)} octets]`]).catch(() => {});
            res.status(r.status).send(Buffer.from(r.data));
        } catch (e) {
            res.status(502).json({ error: `DSIHUB injoignable : ${e.code || e.message}` });
        }
    });
};
