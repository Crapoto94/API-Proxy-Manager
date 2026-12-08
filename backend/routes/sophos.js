const express = require('express');
const axios = require('axios');

/**
 * Sophos Central — Email (antispam) et XDR Query.
 *
 * Authentification : identifiant API « Service Principal » créé dans Sophos Central
 * (Paramètres > Identifiants API). Rôle conseillé : « Gestion de principal du service »
 * (lecture seule suffit pour consulter, mais pas pour libérer / supprimer).
 *
 *   1. POST https://id.sophos.com/api/v2/oauth2/token  (client_credentials, scope=token)
 *   2. GET  https://api.central.sophos.com/whoami/v1  -> id du tenant + dataRegion
 *   3. Appels sur <dataRegion>/email/v1/... et <dataRegion>/xdr-query/v1/...
 *      avec Authorization: Bearer <jwt> et X-Tenant-ID: <tenant>
 *
 * Toutes les opérations publiées par Sophos (developer.sophos.com/reference/email-v1 et
 * xdr-query-v1) sont décrites dans le catalogue OPERATIONS ci-dessous. Chaque entrée
 * génère automatiquement :
 *   - une route externe  /api/v1/sophos/<api>/<chemin Sophos>  (clé API, permissions sophos_*)
 *   - une route admin    /api/sophos/<api>/<chemin Sophos>     (console APM, JWT admin)
 *   - sa documentation Swagger (openapiPaths, fusionné dans server.js)
 * Le chemin APM reprend exactement le chemin Sophos : la doc Sophos s'applique telle quelle.
 */

const TOKEN_URL = 'https://id.sophos.com/api/v2/oauth2/token';
const WHOAMI_URL = 'https://api.central.sophos.com/whoami/v1';
const DOC_BASE = 'https://developer.sophos.com/reference';

// Permissions (champ authorized_routes des applications externes) :
//   sophos_read        consultation (GET, recherches, statut de délivrance)
//   sophos_quarantine  actions sur les messages : libérer, supprimer, retirer / remettre des PJ,
//                      télécharger des PJ, clawback
//   sophos_admin       gestion des boîtes aux lettres et de S/MIME (écriture)
//   sophos_xdr         requêtes XDR Data Lake (historique des messages, etc.)
const R = 'sophos_read', Q = 'sophos_quarantine', A = 'sophos_admin', X = 'sophos_xdr';

// [méthode, api, chemin Sophos, permission, résumé, page de doc Sophos]
const OPERATIONS = [
    // --- Quarantaine ---
    ['post', 'email', '/quarantine/messages/search', R, 'Recherche dans la quarantaine (beginDate, endDate, filter, pageFromKey, pageSize ≤ 100)', 'email-v1/quarantine/search-quarantine'],
    ['post', 'email', '/quarantine/messages/release', Q, 'Libère des messages de la quarantaine (items[{id, forRecipients}], allowSender, submitMessageToLabs…)', 'email-v1/quarantine/release-quarantine-message'],
    ['post', 'email', '/quarantine/messages/delete', Q, 'Supprime des messages de la quarantaine (items[{id, forRecipients}], blockSender)', 'email-v1/quarantine/delete-quarantine-message'],
    ['get', 'email', '/quarantine/messages/{id}/preview', R, 'Aperçu d\'un message en quarantaine (en-têtes, corps texte / HTML)', 'email-v1/quarantine/preview-quarantine-message'],
    ['get', 'email', '/quarantine/messages/{id}/attachments', R, 'Liste les pièces jointes d\'un message en quarantaine', 'email-v1/quarantine/get-attachments-in-quarantine-message'],
    ['get', 'email', '/quarantine/messages/{id}/urls', R, 'Liste les URL trouvées dans le corps d\'un message en quarantaine', 'email-v1/quarantine/get-urls-in-quarantine-message'],
    ['post', 'email', '/quarantine/messages/{id}/attachments/download', Q, 'Crée une tâche de téléchargement de pièces jointes (zip protégé par mot de passe)', 'email-v1/quarantine/download-quarantine-message'],
    ['get', 'email', '/quarantine/downloads/{downloadId}/status', R, 'Statut d\'une tâche de téléchargement (url + password quand status = completed)', 'email-v1/quarantine/download-quarantine-status'],
    ['post', 'email', '/quarantine/messages/{id}/attachments/strip', Q, 'Retire des pièces jointes d\'un message en quarantaine', 'email-v1/quarantine/strip-quarantine-message-attachment'],
    ['post', 'email', '/quarantine/messages/{id}/attachments/reattach', Q, 'Remet des pièces jointes retirées sur un message en quarantaine', 'email-v1/quarantine/re-attach-quarantine-message-attachment'],

    // --- Quarantaine post-délivrance ---
    ['post', 'email', '/post-delivery-quarantine/messages/search', R, 'Recherche dans la quarantaine post-délivrance (beginDate, endDate, filter, page, pageSize ≤ 100)', 'email-v1/post-delivery-quarantine/search-post-delivery-quarantine'],
    ['post', 'email', '/post-delivery-quarantine/messages/release', Q, 'Libère des messages de la quarantaine post-délivrance', 'email-v1/post-delivery-quarantine/release-post-delivery-quarantine-message'],
    ['post', 'email', '/post-delivery-quarantine/messages/delete', Q, 'Supprime des messages de la quarantaine post-délivrance', 'email-v1/post-delivery-quarantine/delete-post-delivery-quarantine-message'],
    ['get', 'email', '/post-delivery-quarantine/messages/{id}/preview', R, 'Aperçu d\'un message en quarantaine post-délivrance', 'email-v1/post-delivery-quarantine/preview-post-delivery-quarantine-message'],
    ['get', 'email', '/post-delivery-quarantine/messages/{id}/attachments', R, 'Liste les pièces jointes d\'un message en quarantaine post-délivrance', 'email-v1/post-delivery-quarantine/get-attachments-in-post-delivery-quarantine-message'],
    ['post', 'email', '/post-delivery-quarantine/messages/{id}/attachments/download', Q, 'Crée une tâche de téléchargement de pièces jointes (post-délivrance)', 'email-v1/post-delivery-quarantine/download-post-delivery-quarantine-message'],
    ['get', 'email', '/post-delivery-quarantine/downloads/{downloadId}/status', R, 'Statut d\'une tâche de téléchargement (post-délivrance)', 'email-v1/post-delivery-quarantine/download-post-delivery-quarantine-status'],

    // --- Clawback et statut de délivrance ---
    ['get', 'email', '/messages/{id}/status', R, 'Statut de délivrance par destinataire (deliverySuccessful, deliveryFailed, queuedForDelivery, quarantined, bounced…). id = en-tête X-Sophos-Email-ID', 'email-v1/clawback/message-status'],
    ['post', 'email', '/messages/{id}/clawback', Q, 'Rappelle (clawback) un message délivré (recipients, reason: malware|phishing|spam|unwanted)', 'email-v1/clawback/clawback-message'],

    // --- Boîtes aux lettres ---
    ['get', 'email', '/mailboxes', R, 'Liste / recherche les boîtes protégées (name, email, type, alias, pageFromKey, pageSize…)', 'email-v1/mailbox-management/list-mailboxes'],
    ['post', 'email', '/mailboxes', A, 'Ajoute une boîte (type, email, name)', 'email-v1/mailbox-management/add-new-mailbox'],
    ['post', 'email', '/mailboxes/bulk', A, 'Ajoute jusqu\'à 10 boîtes', 'email-v1/mailbox-management/add-mailboxes-in-bulk'],
    ['post', 'email', '/mailboxes/delete', A, 'Supprime jusqu\'à 20 boîtes', 'email-v1/mailbox-management/delete-mailboxes'],
    ['get', 'email', '/mailboxes/{id}', R, 'Détail d\'une boîte', 'email-v1/mailbox-management/get-mailbox'],
    ['patch', 'email', '/mailboxes/{id}', A, 'Renomme une boîte', 'email-v1/mailbox-management/update-mailbox'],
    ['delete', 'email', '/mailboxes/{id}', A, 'Supprime une boîte', 'email-v1/mailbox-management/delete-mailbox'],
    ['post', 'email', '/mailboxes/{id}/aliases', A, 'Ajoute / retire des alias (add, remove)', 'email-v1/mailbox-management/update-aliases'],
    ['post', 'email', '/mailboxes/{id}/delegates', A, 'Ajoute / retire des délégués (add, remove)', 'email-v1/mailbox-management/update-delegates'],
    ['post', 'email', '/mailboxes/{id}/distribution-list-owners', A, 'Ajoute / retire des propriétaires de liste de distribution', 'email-v1/mailbox-management/update-distribution-list-owners'],
    ['post', 'email', '/mailboxes/{id}/bulksender-privilege-request', A, 'Demande le privilège d\'envoi en masse (count, period, purpose)', 'email-v1/mailbox-management/bulk-sender-privilege-request'],

    // --- S/MIME ---
    ['get', 'email', '/smime/config', R, 'Configuration S/MIME', 'email-v1/smime/get-configuration'],
    ['post', 'email', '/smime/config', A, 'Crée la configuration S/MIME', 'email-v1/smime/create-configuration'],
    ['patch', 'email', '/smime/config', A, 'Modifie la configuration S/MIME', 'email-v1/smime/update-configuration'],
    ['delete', 'email', '/smime/config/{deleteToken}', A, 'Supprime TOUTE la configuration S/MIME (certificats et clés privées)', 'email-v1/smime/delete-configuration'],
    ['get', 'email', '/smime/ca/internal', R, 'Informations sur le certificat de l\'autorité interne', 'email-v1/smime/get-internal-ca-cert-metadata'],
    ['post', 'email', '/smime/ca/internal', A, 'Crée le certificat de l\'autorité interne', 'email-v1/smime/create-internal-ca-cert'],
    ['get', 'email', '/smime/ca/internal/certificate', R, 'Télécharge le certificat PEM de l\'autorité interne', 'email-v1/smime/get-internal-ca-cert'],
    ['post', 'email', '/smime/ca/internal/certificate', A, 'Importe l\'autorité interne (PKCS#12 base64)', 'email-v1/smime/upload-internal-ca-certificate'],
    ['get', 'email', '/smime/cas/external', R, 'Informations sur les autorités externes de confiance', 'email-v1/smime/get-external-ca-cert-metadata'],
    ['delete', 'email', '/smime/cas/external', A, 'Retire une autorité externe (?certFingerprint=)', 'email-v1/smime/delete-external-ca-cert'],
    ['post', 'email', '/smime/cas/external/certificate', A, 'Importe une autorité externe de confiance', 'email-v1/smime/upload-external-ca-certificate'],
    ['get', 'email', '/smime/cas/external/certificate/{fingerprint}', R, 'Télécharge le certificat PEM d\'une autorité externe', 'email-v1/smime/get-external-ca-cert-by-fingerprint'],
    ['get', 'email', '/smime/users/internal', R, 'Utilisateurs internes S/MIME et leurs certificats', 'email-v1/smime/get-internal-user-cert-metadata'],
    ['post', 'email', '/smime/users/internal', A, 'Crée un certificat pour un utilisateur interne', 'email-v1/smime/create-internal-user-cert'],
    ['delete', 'email', '/smime/users/internal', A, 'Retire un certificat d\'utilisateur interne (?email=&certFingerprint=)', 'email-v1/smime/delete-internal-user-cert'],
    ['post', 'email', '/smime/users/internal/certificate', A, 'Importe un certificat utilisateur interne (PKCS#12 base64)', 'email-v1/smime/upload-internal-user-certificate'],
    ['get', 'email', '/smime/users/internal/certificate/{fingerprint}', R, 'Télécharge le certificat PEM d\'un utilisateur interne', 'email-v1/smime/get-internal-user-cert-by-fingerprint'],
    ['get', 'email', '/smime/users/external', R, 'Utilisateurs externes S/MIME et leurs certificats', 'email-v1/smime/get-external-user-cert-metadata'],
    ['delete', 'email', '/smime/users/external', A, 'Retire un certificat d\'utilisateur externe (?email=&certFingerprint=)', 'email-v1/smime/delete-external-user-cert'],
    ['post', 'email', '/smime/users/external/certificate', A, 'Importe le certificat d\'un utilisateur externe', 'email-v1/smime/upload-external-user-certificate'],
    ['get', 'email', '/smime/users/external/certificate/{fingerprint}', R, 'Télécharge le certificat PEM d\'un utilisateur externe', 'email-v1/smime/get-external-user-cert-by-fingerprint'],

    // --- XDR Query (Data Lake : historique des messages, etc. — licence XDR ou MDR requise) ---
    ['get', 'xdr-query', '/queries/categories', X, 'Liste les catégories de requêtes', 'xdr-query-v1/category/list-categories'],
    ['get', 'xdr-query', '/queries/categories/{categoryId}', X, 'Détail d\'une catégorie de requêtes', 'xdr-query-v1/category/get-category'],
    ['get', 'xdr-query', '/queries', X, 'Liste les requêtes enregistrées (categoryId, search, page, pageSize)', 'xdr-query-v1/query/list-queries'],
    ['get', 'xdr-query', '/queries/runs', X, 'Liste les exécutions de requêtes (statuses, page, pageSize, order)', 'xdr-query-v1/runs/get-query-runs'],
    ['post', 'xdr-query', '/queries/runs', X, 'Lance une requête Data Lake (adHocQuery.template = SQL, ou savedQuery ; from / to)', 'xdr-query-v1/runs/start-query-run'],
    ['get', 'xdr-query', '/queries/runs/{runId}', X, 'Statut d\'une exécution (status: started|pending|finished, result)', 'xdr-query-v1/runs/get-query-run'],
    ['post', 'xdr-query', '/queries/runs/{runId}/cancel', X, 'Annule une exécution', 'xdr-query-v1/runs/cancel-query-run'],
    ['get', 'xdr-query', '/queries/runs/{runId}/results', X, 'Résultats paginés d\'une exécution (pageFromKey | page, pageSize)', 'xdr-query-v1/runs/get-query-results'],
    ['get', 'xdr-query', '/queries/{queryId}', X, 'Détail d\'une requête enregistrée', 'xdr-query-v1/query/get-query'],
].map(([method, api, path, perm, summary, doc]) => ({
    method, api, path, perm, summary, doc: `${DOC_BASE}/${doc}/`,
    // Préfixe APM : "email" ou "xdr" ; route Express (":id") et regex de correspondance.
    prefix: api === 'email' ? 'email' : 'xdr',
    expressPath: `/${api === 'email' ? 'email' : 'xdr'}${path.replace(/\{(\w+)\}/g, ':$1')}`,
    params: [...path.matchAll(/\{(\w+)\}/g)].map(m => m[1]),
    regex: new RegExp(`^/${api === 'email' ? 'email' : 'xdr'}${path.replace(/\{\w+\}/g, '[^/]+')}/?$`)
}))
// Les routes sans paramètre d'abord : "/queries/runs" ne doit pas être capturée par "/queries/:queryId".
.sort((a, b) => a.params.length - b.params.length);

/** Permission requise pour une route externe /sophos/... (chemin relatif à /api/v1). */
function sophosPermission(method, path) {
    const rel = path.replace(/^\/sophos/, '');
    if (rel === '/xdr/queries/runs/execute') return X;
    const op = OPERATIONS.find(o => o.method === method.toLowerCase() && o.regex.test(rel));
    if (op) return op.perm;
    // Route inconnue (renverra 404) : on exige la permission la plus forte de la famille.
    return rel.startsWith('/xdr') ? X : A;
}

// Sérialise la query string en répétant les clés pour les tableaux (fields=a&fields=b),
// format attendu par Sophos (axios produirait fields[]=a).
function serializeQuery(query) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) {
        if (v === undefined || v === null || v === '') continue;
        (Array.isArray(v) ? v : [v]).forEach(x => sp.append(k, String(x)));
    }
    return sp.toString();
}

function createSophosClient(db) {
    let token = null, tokenExp = 0, credKey = '', ctx = null;

    async function loadSettings({ requireEnabled = true } = {}) {
        const s = await db.get('SELECT * FROM sophos_settings WHERE id = 1');
        if (!s || !s.client_id || !s.client_secret) {
            const e = new Error('Sophos non configuré (client_id / client_secret manquants)'); e.status = 503; throw e;
        }
        if (requireEnabled && !s.is_enabled) { const e = new Error('Service Sophos désactivé'); e.status = 503; throw e; }
        const key = `${s.client_id}:${s.client_secret}:${s.tenant_id || ''}`;
        if (key !== credKey) { credKey = key; token = null; tokenExp = 0; ctx = null; }
        return s;
    }

    async function getToken(s) {
        if (token && Date.now() < tokenExp) return token;
        const r = await axios.post(TOKEN_URL, new URLSearchParams({
            grant_type: 'client_credentials', client_id: s.client_id, client_secret: s.client_secret, scope: 'token'
        }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000 });
        token = r.data.access_token;
        tokenExp = Date.now() + Math.max((r.data.expires_in || 3600) - 120, 60) * 1000;
        return token;
    }

    async function getContext(s) {
        if (ctx) return ctx;
        const jwt = await getToken(s);
        const r = await axios.get(WHOAMI_URL, { headers: { Authorization: `Bearer ${jwt}` }, timeout: 15000 });
        const who = r.data || {};
        if (who.idType !== 'tenant') {
            const e = new Error(`Identifiant de type "${who.idType}" : seuls les identifiants API de niveau tenant sont pris en charge`);
            e.status = 400; throw e;
        }
        const region = who.apiHosts?.dataRegion;
        if (!region) { const e = new Error('whoami n\'a pas renvoyé de dataRegion'); e.status = 502; throw e; }
        ctx = { tenantId: who.id, region, idType: who.idType };
        await db.run('UPDATE sophos_settings SET tenant_id = ?, data_region = ? WHERE id = 1', [ctx.tenantId, ctx.region])
            .catch(e => console.error('[SOPHOS] Mise à jour tenant/région :', e.message));
        return ctx;
    }

    /** Appel générique : api = 'email' | 'xdr-query', path = chemin Sophos (déjà encodé). */
    async function request(api, method, path, { query, data, requireEnabled = true } = {}, retried = false) {
        const s = await loadSettings({ requireEnabled });
        const { tenantId, region } = await getContext(s);
        const qs = serializeQuery(query);
        try {
            return await axios({
                method,
                url: `${region}/${api}/v1${path}${qs ? `?${qs}` : ''}`,
                headers: {
                    Authorization: `Bearer ${await getToken(s)}`,
                    'X-Tenant-ID': tenantId,
                    Accept: 'application/json',
                    ...(data !== undefined ? { 'Content-Type': 'application/json' } : {})
                },
                data,
                timeout: 60000,
                maxContentLength: 50 * 1024 * 1024
            });
        } catch (error) {
            // Jeton révoqué ou expiré côté Sophos : on en redemande un et on rejoue une fois.
            if (!retried && error.response?.status === 401) {
                token = null; tokenExp = 0; ctx = null;
                return request(api, method, path, { query, data, requireEnabled }, true);
            }
            throw error;
        }
    }

    /** Test de connexion : jeton, whoami, puis une recherche de quarantaine sur 24 h. */
    async function test() {
        token = null; tokenExp = 0; ctx = null;
        const s = await loadSettings({ requireEnabled: false });
        const c = await getContext(s);
        const end = new Date();
        const begin = new Date(end.getTime() - 24 * 3600 * 1000);
        const r = await request('email', 'post', '/quarantine/messages/search',
            { data: { beginDate: begin.toISOString(), endDate: end.toISOString(), pageSize: 1 }, requireEnabled: false });
        return { tenantId: c.tenantId, dataRegion: c.region, quarantined24h: r.data?.pages?.total ?? (r.data?.items || []).length };
    }

    return { request, test };
}

// Un seul client (donc un seul cache de jeton) par base, partagé par la console et le proxy.
const clients = new WeakMap();
function getSophosClient(db) {
    if (!clients.has(db)) clients.set(db, createSophosClient(db));
    return clients.get(db);
}

function sophosError(res, error) {
    const s = error.response?.status || error.status || 500;
    const d = error.response?.data;
    const msg = (d && (d.message || d.error_description || d.error)) || error.message;
    res.status(s >= 400 && s < 500 ? s : 502).json({
        error: typeof msg === 'string' ? msg : JSON.stringify(msg),
        ...(d && typeof d === 'object' && (d.code || d.correlationId || d.errorCode)
            ? { sophos: { code: d.code || d.errorCode, correlationId: d.correlationId, requestId: d.requestId } } : {})
    });
}

/** Renvoie la réponse Sophos au client (JSON, ou texte PEM encapsulé dans un objet JSON). */
function sendSophos(res, r) {
    const status = r.status === 204 ? 200 : r.status;
    if (r.data === undefined || r.data === null || r.data === '') return res.status(status).json({ ok: true });
    if (typeof r.data === 'string') return res.status(status).json({ contentType: r.headers?.['content-type'] || 'text/plain', content: r.data });
    res.status(status).json(r.data);
}

/**
 * Enregistre toutes les opérations du catalogue sur un routeur, avec les middlewares donnés.
 * prefix : ajouté devant chaque route. Côté proxy, les routes sont posées directement sur
 * proxyRouter avec le préfixe '/sophos' (et non via un sous-routeur) pour que verifyApiKey
 * voie le chemin complet '/sophos/...' et applique les permissions.
 */
function registerOperations(router, client, middlewares, prefix = '') {
    for (const op of OPERATIONS) {
        router[op.method](prefix + op.expressPath, ...middlewares, async (req, res) => {
            try {
                const path = op.path.replace(/\{(\w+)\}/g, (_, p) => encodeURIComponent(req.params[p]));
                const hasBody = op.method === 'post' || op.method === 'patch' || op.method === 'put';
                const r = await client.request(op.api, op.method, path, { query: req.query, data: hasBody ? (req.body || {}) : undefined });
                sendSophos(res, r);
            } catch (error) { sophosError(res, error); }
        });
    }

    // Raccourci : lance une requête XDR, attend la fin (max maxWaitSeconds, 120 s max) et renvoie
    // les résultats. Corps : { sql | adHocQuery | savedQuery, variables?, from?, to?, pageSize?, maxWaitSeconds? }.
    // Si la requête n'est pas finie à temps : 202 + run (à suivre via /xdr/queries/runs/{runId}).
    router.post(`${prefix}/xdr/queries/runs/execute`, ...middlewares, async (req, res) => {
        try {
            const b = req.body || {};
            const body = {};
            if (b.savedQuery) body.savedQuery = b.savedQuery;
            else if (b.adHocQuery) body.adHocQuery = b.adHocQuery;
            else if (b.sql) body.adHocQuery = { template: String(b.sql), ...(b.name ? { name: b.name } : {}), ...(b.variables ? { variables: b.variables } : {}) };
            else return res.status(400).json({ error: 'sql, adHocQuery ou savedQuery requis' });
            if (b.from) body.from = b.from;
            if (b.to) body.to = b.to;
            if (b.matchEndpoints) body.matchEndpoints = b.matchEndpoints;

            const started = await client.request('xdr-query', 'post', '/queries/runs', { data: body });
            let run = started.data;
            const deadline = Date.now() + Math.min(Math.max(parseInt(b.maxWaitSeconds, 10) || 60, 1), 120) * 1000;
            while (run.status !== 'finished' && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 2000));
                run = (await client.request('xdr-query', 'get', `/queries/runs/${encodeURIComponent(run.id)}`)).data;
            }
            if (run.status !== 'finished') return res.status(202).json({ run, message: 'Requête toujours en cours : suivre /xdr/queries/runs/{runId} puis /results' });
            if (run.result !== 'succeeded') return res.status(200).json({ run, items: [] });
            const results = await client.request('xdr-query', 'get', `/queries/runs/${encodeURIComponent(run.id)}/results`,
                { query: { pageSize: b.pageSize, pageFromKey: b.pageFromKey } });
            res.json({ run, ...results.data });
        } catch (error) { sophosError(res, error); }
    });
}

// --- Documentation OpenAPI générée à partir du catalogue (fusionnée dans server.js) ---
const PERM_LABEL = { [R]: 'sophos_read', [Q]: 'sophos_quarantine', [A]: 'sophos_admin', [X]: 'sophos_xdr' };
const openapiPaths = {};
for (const op of OPERATIONS) {
    const p = `/api/v1/sophos/${op.prefix}${op.path}`;
    openapiPaths[p] = openapiPaths[p] || {};
    openapiPaths[p][op.method] = {
        tags: [op.api === 'email' ? 'Sophos Email (External)' : 'Sophos XDR Query (External)'],
        summary: op.summary,
        description: `Relais de \`${op.method.toUpperCase()} ${op.api}/v1${op.path}\`. Permission : \`${PERM_LABEL[op.perm]}\`. ` +
            `Les paramètres de requête et le corps sont transmis tels quels à Sophos. Référence : ${op.doc}`,
        security: [{ ApiKeyAuth: [] }],
        parameters: op.params.map(name => ({ in: 'path', name, required: true, schema: { type: 'string' } })),
        ...(['post', 'patch', 'put'].includes(op.method)
            ? { requestBody: { required: false, content: { 'application/json': { schema: { type: 'object' } } } } } : {}),
        responses: {
            200: { description: 'Réponse Sophos (JSON). Les certificats PEM sont renvoyés sous la forme { contentType, content }.' },
            400: { description: 'Requête refusée par Sophos' },
            403: { description: 'Permission manquante (clé API) ou rôle Sophos insuffisant' },
            502: { description: 'Erreur Sophos ou réseau' },
            503: { description: 'Sophos non configuré ou désactivé' }
        }
    };
}
openapiPaths['/api/v1/sophos/xdr/queries/runs/execute'] = {
    post: {
        tags: ['Sophos XDR Query (External)'],
        summary: 'Lance une requête XDR, attend la fin et renvoie les résultats',
        description: 'Corps : `{ "sql": "SELECT …", "from": "P1D" | ISO, "to": ISO, "pageSize": 1000, "maxWaitSeconds": 60 }` ' +
            '(ou `adHocQuery` / `savedQuery` au format Sophos). Renvoie `{ run, pages, items, metadata }`, ou 202 + `run` si la requête ' +
            'n\'est pas terminée dans le délai. Permission : `sophos_xdr`. Nécessite une licence Sophos XDR ou MDR.',
        security: [{ ApiKeyAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: {
            sql: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
            pageSize: { type: 'integer' }, maxWaitSeconds: { type: 'integer', maximum: 120 }
        } } } } },
        responses: { 200: { description: 'Résultats' }, 202: { description: 'Toujours en cours' } }
    }
};

/**
 * @openapi
 * /api/sophos/settings:
 *   get:
 *     tags: [Sophos]
 *     summary: Récupère les paramètres Sophos Central (secret masqué)
 *   put:
 *     tags: [Sophos]
 *     summary: Enregistre les paramètres Sophos Central (secret inchangé si vide)
 * /api/sophos/test:
 *   post:
 *     tags: [Sophos]
 *     summary: Teste la connexion Sophos (jeton, whoami, recherche de quarantaine sur 24 h)
 */
module.exports = (app, db, authenticateAdmin) => {
    const client = getSophosClient(db);
    const router = express.Router();
    const SECRET_MASK = '********';

    router.get('/settings', authenticateAdmin, async (req, res) => {
        try {
            const s = await db.get('SELECT * FROM sophos_settings WHERE id = 1') || {};
            res.json({
                client_id: s.client_id || '',
                client_secret: s.client_secret ? SECRET_MASK : '',
                tenant_id: s.tenant_id || '',
                data_region: s.data_region || '',
                is_enabled: s.is_enabled || 0
            });
        } catch (error) { res.status(500).json({ error: error.message }); }
    });

    router.put('/settings', authenticateAdmin, async (req, res) => {
        try {
            const { client_id, client_secret, is_enabled } = req.body || {};
            const current = await db.get('SELECT * FROM sophos_settings WHERE id = 1') || {};
            const secret = (!client_secret || client_secret === SECRET_MASK) ? current.client_secret : String(client_secret).trim();
            const id = String(client_id || '').trim();
            // Identifiant changé : tenant et région seront relus via whoami.
            const resetCtx = id !== (current.client_id || '') || secret !== current.client_secret;
            await db.run(
                `UPDATE sophos_settings SET client_id = ?, client_secret = ?, is_enabled = ?${resetCtx ? ', tenant_id = NULL, data_region = NULL' : ''} WHERE id = 1`,
                [id, secret || null, is_enabled ? 1 : 0]
            );
            res.json({ message: 'Paramètres Sophos enregistrés' });
        } catch (error) { res.status(500).json({ error: error.message }); }
    });

    router.post('/test', authenticateAdmin, async (req, res) => {
        try {
            const r = await client.test();
            res.json({ success: true, message: `Connexion réussie : tenant ${r.tenantId} (${r.dataRegion}), ${r.quarantined24h} message(s) en quarantaine sur 24 h`, ...r });
        } catch (error) {
            const d = error.response?.data;
            const msg = (d && (d.message || d.error_description || d.error)) || error.message;
            console.error('[SOPHOS TEST ERROR]:', d || error.message);
            res.json({ success: false, error: typeof msg === 'string' ? msg : JSON.stringify(msg), status: error.response?.status });
        }
    });

    // Mêmes opérations pour la console d'administration (JWT admin).
    registerOperations(router, client, [authenticateAdmin]);
    app.use('/api/sophos', router);

    return client;
};

module.exports.OPERATIONS = OPERATIONS;
module.exports.openapiPaths = openapiPaths;
module.exports.sophosPermission = sophosPermission;
module.exports.getSophosClient = getSophosClient;
module.exports.registerOperations = registerOperations;
