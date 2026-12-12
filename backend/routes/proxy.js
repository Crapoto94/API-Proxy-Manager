const { notifyKeyChange } = require('../key_alerts');
const keyPolicy = require('../key_policy');
const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const multer = require('multer');
const { fuzzyAccentLDAPValue, decodeEntryAttrs, decodeLDAPString, buildLoginFilter } = require('./ldap_helpers');
const { prepareAttachments } = require('./ai-attachments');
const sophos = require('./sophos');
const { permissionForRequest } = require('../permissions');

/**
 * @openapi
 * tags:
 *   name: Proxy APIs (External)
 *   description: APIs sécurisées par Clé API pour applications externes (SMS, Mail, IA dont
 *     transcription audio locale Faster-Whisper via /ai/transcribe)
 */

module.exports = (app, db, authenticateAdmin) => {
    const proxyRouter = express.Router();
    const adminRouter = express.Router();

    // Upload en mémoire pour la transcription audio (Faster-Whisper) : le fichier est
    // relayé directement au service STT, jamais écrit sur disque. 100 Mo max (longs
    // enregistrements), champ multipart "file".
    const transcribeUpload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: 100 * 1024 * 1024 }
    });

    const escapeLDAPSearchFilter = (str) => {
        if (typeof str !== 'string') return str;
        return str.replace(/\\/g, '\\5c')
                  .replace(/\*/g, '\\2a')
                  .replace(/\(/g, '\\28')
                  .replace(/\)/g, '\\29')
                  .replace(/\0/g, '\\00');
    };

    function flattenLDAPEntry(entry) {
        if (!entry) return null;
        try {
            // Method 1: Standard ldapjs object (getter)
            let obj = entry.object;
            if (!(obj && Object.keys(obj).length > 0)) {
                // Method 2: Manual extraction from attributes (most robust fallback)
                const manualObj = { dn: entry.dn?.toString() || 'unknown' };
                const attributes = entry.attributes || [];
                attributes.forEach(attr => {
                    const type = attr.type || attr.description;
                    if (type) {
                        const vals = attr.values || attr._values || [];
                        manualObj[type] = vals.length === 1 ? vals[0] : vals;
                    }
                });
                obj = manualObj;
            }

            // Décode le DN s'il est échappé RFC4514 (accents, ex. "\c3\89" -> "É") — voir
            // directory.js / ldap_helpers.js pour le contexte complet (bind "Invalid Credentials").
            if (obj && typeof obj.dn === 'string' && obj.dn.includes('\\')) {
                obj = { ...obj, dn: decodeLDAPString(obj.dn) };
            }

            return obj;
        } catch (e) {
            console.error('[AD] Flatten error:', e.message);
            return { dn: entry.dn?.toString() || 'unknown', error: e.message };
        }
    }

    const maskSensitiveData = (data) => {
        if (!data) return data;
        try {
            let str = typeof data === 'string' ? data : JSON.stringify(data);
            // Replace common password fields and client secrets globally in JSON or Query strings
            // Covers "password": "...", "password": 1234, "passward": "...", etc.
            return str.replace(/"([^"]*(?:password|pass|secret|bind_password|client_secret|token|api_key)[^"]*)"\s*:\s*("[^"]*"|[^,} \]]+)/gi, (match, p1) => {
                return `"${p1}":"********"`;
            });
        } catch(e) {
            return "Unparseable Data";
        }
    };

    // Taille maximale d'un champ journalisé : évite que les réponses volumineuses
    // (ex. documents/photos Frizbi en base64) ne gonflent la table proxy_logs.
    const MAX_LOG_CHARS = 20000;
    const truncateForLog = (s) => (typeof s === 'string' && s.length > MAX_LOG_CHARS)
        ? `${s.slice(0, MAX_LOG_CHARS)}… [tronqué]`
        : s;

    // --- Middleware: Global Proxy Logger (External APIs only) ---
    const proxyLogger = async (req, res, next) => {
        const originalJson = res.json;
        const startedAt = Date.now();

        res.json = function(data) {
            const status = res.statusCode;
            const appEntry = req.externalApp || null;
            
            const safeBody = truncateForLog(maskSensitiveData(req.body || {}));
            const safeResponse = truncateForLog(maskSensitiveData(data || {}));

            // Log for external proxy routes
            db.run(
                'INSERT INTO proxy_logs (app_id, endpoint, method, query_params, payload, status, response_payload, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    appEntry ? appEntry.id : null,
                    req.originalUrl || req.path,
                    req.method,
                    maskSensitiveData(req.query || {}),
                    safeBody,
                    status,
                    safeResponse,
                    Date.now() - startedAt
                ]
            ).catch(e => console.error('[PROXY LOG ERROR]:', e.message));

            return originalJson.apply(res, arguments);
        };
        next();
    };

    const verifyApiKey = async (req, res, next) => {
        const apiKey = req.headers['x-api-key'];
        if (!apiKey) {
            return res.status(401).json({ error: 'X-API-KEY header missing' });
        }

        try {
            const appSettings = await db.get('SELECT * FROM security_settings WHERE id = 1');
            const trustProxiesEnabled = appSettings ? appSettings.trust_proxies_enabled === 1 : false;

            if (trustProxiesEnabled) {
                const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || req.ip;
                const normalizedIp = clientIp.includes('::ffff:') ? clientIp.split('::ffff:')[1] : clientIp;

                const isTrusted = await db.get('SELECT * FROM trusted_ips WHERE ip_address = ? OR ip_address = ?', [clientIp, normalizedIp]);
                
                if (!isTrusted) {
                    console.warn(`[SECURITY] Blocked proxy request from untrusted IP: ${normalizedIp}`);
                    return res.status(403).json({ error: 'IP Address not trusted' });
                }
            }

            // Clé retrouvée par son empreinte (jamais stockée en clair) ; ancienne clé acceptée pendant le délai de grâce
            const appEntry = await keyPolicy.findApp(db, apiKey);
            if (!appEntry) {
                app.locals.noteInvalidKey?.(req.ip);
                return res.status(401).json({ error: 'Invalid or inactive API Key' });
            }
            // Restrictions de la clé : expiration, adresses IP, appels par minute / par jour
            const refused = await keyPolicy.checkPolicy(db, appEntry, req);
            if (refused) {
                if (refused.retryAfter) res.set('Retry-After', String(refused.retryAfter));
                console.warn(`[SECURITY] Clé « ${appEntry.name} » : ${refused.error}`);
                return res.status(refused.status).json({ error: refused.error });
            }
            if (appEntry.using_old_key) res.set('X-APM-Key-Deprecated', `key rotated, replace it before ${appEntry.old_key_expires} UTC`);

            // --- Granular Route Authorization ---
            const path = req.path;
            // Correspondance route → permission : voir permissions.js (catalogue commun
            // avec les statistiques d'usage).
            const requiredPermission = permissionForRequest(req.method, path);

            const authorizedRoutes = JSON.parse(appEntry.authorized_routes || '["*"]');
            
            if (!authorizedRoutes.includes('*') && requiredPermission && !authorizedRoutes.includes(requiredPermission)) {
                console.warn(`[SECURITY] App "${appEntry.name}" blocked from accessing ${path} (Permission missing: ${requiredPermission})`);
                return res.status(403).json({ error: 'Insufficient permissions for this API route' });
            }

            req.externalApp = appEntry;
            next();
        } catch (error) {
            console.error('[AUTH ERROR]:', error.message);
            res.status(500).json({ error: 'Internal auth error' });
        }
    };

    proxyRouter.use(proxyLogger);

    // --- Helper: Frizbi Login ---
    async function getFrizbiToken() {
        const s = await db.get('SELECT * FROM frizbi_settings WHERE id = 1 AND is_enabled = 1');
        if (!s || !s.api_url || !s.client_id || !s.client_secret) {
            throw new Error('SMS service is not configured or disabled');
        }
        
        const response = await axios.post(`${s.api_url}/api/auth/login`, {
            login: s.client_id,
            password: s.client_secret
        });
        return { token: response.data.token, apiUrl: s.api_url, senderId: s.sender_id };
    }

    // Personnalisation de l'émetteur (TPOA) : activée par défaut ; seule une
    // valeur explicitement fausse (false, 0, "0", "false") la désactive.
    const frizbiTpoa = (v) => !(v === false || v === 0 || v === '0' || v === 'false');

    // Appel authentifié à l'API Frizbi. `auth` provient de getFrizbiToken().
    // Ne lève pas sur les statuts HTTP >= 300 : l'erreur porte frizbiStatus /
    // frizbiData pour une remontée fidèle au client.
    async function frizbiRequest(auth, method, pathSuffix, data) {
        const response = await axios({
            method,
            url: `${auth.apiUrl}${pathSuffix}`,
            data,
            headers: { 'Authorization': `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
            validateStatus: () => true
        });
        if (response.status >= 300) {
            const d = response.data || {};
            const err = new Error(d.details || d.message || `Frizbi HTTP ${response.status}`);
            err.frizbiStatus = response.status;
            err.frizbiData = d;
            throw err;
        }
        return response.data;
    }

    function frizbiErrorResponse(res, error) {
        console.error('[PROXY SMS] Error:', error.frizbiData || error.message);
        const status = (error.frizbiStatus && error.frizbiStatus < 500) ? error.frizbiStatus : 502;
        return res.status(status).json({
            error: (error.frizbiData && (error.frizbiData.details || error.frizbiData.message)) || error.message,
            frizbi: error.frizbiData || null
        });
    }

    /**
     * @openapi
     * /api/v1/sms/send:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Envoie un SMS (ou un lot) via le proxy Frizbi
     *     description: >
     *       Relaie l'envoi vers l'API Frizbi. Deux formes possibles : le raccourci
     *       `mobile` (un destinataire) ou `contacts` (unitaire ou groupé, avec
     *       variables par contact). Reprend les capacités de Frizbi : envoi
     *       différé (`date`), collecte de photo (`sendDoc`), variables de contact,
     *       identifiants de suivi personnalisés. L'émetteur est personnalisé
     *       (TPOA) par défaut.
     *     security:
     *       - ApiKeyAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [message]
     *             properties:
     *               message:
     *                 type: string
     *                 description: "Contenu du SMS. Variables de contact possibles sous la forme $cle$."
     *                 example: "Votre code de validation est 123456"
     *               mobile:
     *                 type: string
     *                 description: "Raccourci pour un destinataire unique."
     *                 example: "0601020304"
     *               contacts:
     *                 type: array
     *                 description: "Liste de destinataires (à la place de `mobile`)."
     *                 items:
     *                   type: object
     *                   required: [mobile]
     *                   properties:
     *                     mobile: { type: string }
     *                     firstName: { type: string }
     *                     lastName: { type: string }
     *                     customerSmsContactId:
     *                       type: string
     *                       description: "Identifiant de suivi (sinon généré)."
     *                     variables:
     *                       type: array
     *                       items:
     *                         type: object
     *                         properties:
     *                           variableKey: { type: string }
     *                           variableValue: { type: string }
     *               title:
     *                 type: string
     *                 description: "Titre de la campagne Frizbi (défaut : nom de l'application)."
     *               customerSmsId:
     *                 type: string
     *                 description: "Identifiant unique d'envoi (défaut : ext_<app>_<timestamp>)."
     *               customerSenderId:
     *                 type: string
     *                 description: "Identifiant d'auteur Frizbi (défaut : sender ID configuré)."
     *               date:
     *                 type: string
     *                 format: date-time
     *                 description: "Date d'envoi différé. Vide ou passée = immédiat."
     *               sendDoc:
     *                 type: boolean
     *                 description: "Ajoute un lien de collecte de photo en fin de SMS."
     *               tpoa:
     *                 type: boolean
     *                 default: true
     *                 description: >-
     *                   Personnalisation de l'émetteur (paramètre TPOA de l'API
     *                   Frizbi). ACTIVÉE par défaut ; passer `false` pour utiliser
     *                   l'émetteur par défaut de la plateforme.
     *                 example: true
     *     responses:
     *       200: { description: SMS envoyé }
     *       400: { description: Requête invalide }
     *       401: { description: Clé API manquante ou invalide }
     *       403: { description: IP non autorisée ou permissions insuffisantes }
     *       502: { description: Erreur renvoyée par Frizbi }
     */
    proxyRouter.post('/sms/send', verifyApiKey, async (req, res) => {
        const b = req.body || {};
        const message = typeof b.message === 'string' ? b.message : '';
        if (!message.trim()) return res.status(400).json({ error: 'message is required' });

        // Contacts : soit `contacts[]` (unitaire ou lot), soit le raccourci `mobile`.
        let contacts = [];
        if (Array.isArray(b.contacts) && b.contacts.length) {
            contacts = b.contacts.map((c, i) => ({
                customerSmsContactId: c.customerSmsContactId || `c_${Date.now()}_${i}`,
                mobile: c.mobile,
                ...(c.firstName ? { firstName: c.firstName } : {}),
                ...(c.lastName ? { lastName: c.lastName } : {}),
                ...(Array.isArray(c.variables) && c.variables.length
                    ? { variables: c.variables.map(v => ({ variableKey: v.variableKey, variableValue: v.variableValue })) }
                    : {})
            }));
        } else if (b.mobile) {
            contacts = [{ customerSmsContactId: `c_${Date.now()}`, mobile: b.mobile }];
        }
        if (!contacts.length) return res.status(400).json({ error: 'mobile or contacts[] is required' });
        if (contacts.some(c => !c.mobile)) return res.status(400).json({ error: 'chaque contact doit avoir un mobile' });
        // Numéros autorisés et plafond quotidien de SMS propres à la clé
        const smsRefused = keyPolicy.checkSms(req.externalApp, contacts.map(c => c.mobile));
        if (smsRefused) return res.status(smsRefused.status).json({ error: smsRefused.error });

        const tpoaEnabled = frizbiTpoa(b.tpoa);

        try {
            const auth = await getFrizbiToken();
            const customerSmsId = b.customerSmsId || `ext_${req.externalApp.id}_${Date.now()}`;
            const payload = {
                customerSmsId,
                title: b.title || req.externalApp.name,
                message,
                customerSenderId: b.customerSenderId || auth.senderId || 'APM',
                tpoa: tpoaEnabled,
                smsContacts: contacts
            };
            if (b.date) payload.date = b.date;
            if (b.sendDoc !== undefined) payload.sendDoc = !!b.sendDoc;

            const data = await frizbiRequest(auth, 'post', '/api/sms/send', payload);
            console.log(`[PROXY SMS] Sent for ${req.externalApp.name}: ${contacts.length} contact(s) (tpoa=${tpoaEnabled})`);
            res.json({ status: 'success', tpoa: tpoaEnabled, customerSmsId, data });
        } catch (error) {
            frizbiErrorResponse(res, error);
        }
    });

    /**
     * @openapi
     * /api/v1/sms/{customerSmsId}:
     *   delete:
     *     tags: [Proxy APIs (External)]
     *     summary: Supprime (annule) un envoi Frizbi programmé
     *     description: Seuls les envois différés de plus de deux minutes peuvent être supprimés (règle Frizbi).
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters:
     *       - in: path
     *         name: customerSmsId
     *         required: true
     *         schema: { type: string }
     *     responses:
     *       200: { description: Envoi supprimé }
     *       401: { description: Clé API manquante ou invalide }
     *       502: { description: Erreur Frizbi }
     */
    proxyRouter.delete('/sms/:customerSmsId', verifyApiKey, async (req, res) => {
        try {
            const auth = await getFrizbiToken();
            const data = await frizbiRequest(auth, 'delete', `/api/sms/delete/${encodeURIComponent(req.params.customerSmsId)}`);
            res.json({ status: 'success', data });
        } catch (error) {
            frizbiErrorResponse(res, error);
        }
    });

    /**
     * @openapi
     * /api/v1/sms/status/{customerSmsId}:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Statut et historique d'un envoi Frizbi
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters:
     *       - in: path
     *         name: customerSmsId
     *         required: true
     *         schema: { type: string }
     *     responses:
     *       200: { description: "Statut par contact (code, historique, réponses)" }
     *       401: { description: Clé API manquante ou invalide }
     *       502: { description: Erreur Frizbi }
     */
    proxyRouter.get('/sms/status/:customerSmsId', verifyApiKey, async (req, res) => {
        try {
            const auth = await getFrizbiToken();
            const data = await frizbiRequest(auth, 'get', `/api/sms/status/${encodeURIComponent(req.params.customerSmsId)}`);
            res.json({ status: 'success', data });
        } catch (error) {
            frizbiErrorResponse(res, error);
        }
    });

    /**
     * @openapi
     * /api/v1/sms/status:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Statuts de plusieurs SMS contacts (par customerSmsContactId)
     *     security: [{ ApiKeyAuth: [] }]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [customerSmsContactIds]
     *             properties:
     *               customerSmsContactIds:
     *                 type: array
     *                 maxItems: 500
     *                 items: { type: string }
     *     responses:
     *       200: { description: Liste des statuts }
     *       400: { description: Requête invalide }
     *       401: { description: Clé API manquante ou invalide }
     *       502: { description: Erreur Frizbi }
     */
    proxyRouter.post('/sms/status', verifyApiKey, async (req, res) => {
        const ids = Array.isArray(req.body) ? req.body
            : (req.body && Array.isArray(req.body.customerSmsContactIds) ? req.body.customerSmsContactIds : null);
        if (!ids || !ids.length) return res.status(400).json({ error: 'customerSmsContactIds[] is required' });
        if (ids.length > 500) return res.status(400).json({ error: '500 identifiants maximum par appel' });
        try {
            const auth = await getFrizbiToken();
            const data = await frizbiRequest(auth, 'post', '/api/sms/status/smsContactsIds', ids);
            res.json({ status: 'success', data });
        } catch (error) {
            frizbiErrorResponse(res, error);
        }
    });

    /**
     * @openapi
     * /api/v1/sms/responses:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Dernières réponses SMS reçues (Frizbi)
     *     security: [{ ApiKeyAuth: [] }]
     *     responses:
     *       200: { description: Réponses reçues }
     *       401: { description: Clé API manquante ou invalide }
     *       502: { description: Erreur Frizbi }
     */
    proxyRouter.get('/sms/responses', verifyApiKey, async (req, res) => {
        try {
            const auth = await getFrizbiToken();
            const data = await frizbiRequest(auth, 'get', '/api/sms/responses/last');
            res.json({ status: 'success', data });
        } catch (error) {
            frizbiErrorResponse(res, error);
        }
    });

    /**
     * @openapi
     * /api/v1/sms/documents/last-ids:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Identifiants des derniers documents (photos) non consultés
     *     security: [{ ApiKeyAuth: [] }]
     *     responses:
     *       200: { description: Liste d'identifiants de documents }
     *       401: { description: Clé API manquante ou invalide }
     *       502: { description: Erreur Frizbi }
     */
    proxyRouter.get('/sms/documents/last-ids', verifyApiKey, async (req, res) => {
        try {
            const auth = await getFrizbiToken();
            const data = await frizbiRequest(auth, 'get', '/api/sms/document/last-documentIds');
            res.json({ status: 'success', data });
        } catch (error) {
            frizbiErrorResponse(res, error);
        }
    });

    /**
     * @openapi
     * /api/v1/sms/documents/last:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Derniers documents (photos) non consultés, en base64
     *     security: [{ ApiKeyAuth: [] }]
     *     responses:
     *       200: { description: "Documents (image en base64)" }
     *       401: { description: Clé API manquante ou invalide }
     *       502: { description: Erreur Frizbi }
     */
    proxyRouter.get('/sms/documents/last', verifyApiKey, async (req, res) => {
        try {
            const auth = await getFrizbiToken();
            const data = await frizbiRequest(auth, 'get', '/api/sms/document/last-documents');
            res.json({ status: 'success', data });
        } catch (error) {
            frizbiErrorResponse(res, error);
        }
    });

    /**
     * @openapi
     * /api/v1/sms/documents/{id}:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Télécharge un document (photo) Frizbi par identifiant
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema: { type: string }
     *     responses:
     *       200: { description: "Document (image en base64)" }
     *       401: { description: Clé API manquante ou invalide }
     *       502: { description: Erreur Frizbi }
     */
    proxyRouter.get('/sms/documents/:id', verifyApiKey, async (req, res) => {
        try {
            const auth = await getFrizbiToken();
            const data = await frizbiRequest(auth, 'get', `/api/sms/document/get-doc/${encodeURIComponent(req.params.id)}`);
            res.json({ status: 'success', data });
        } catch (error) {
            frizbiErrorResponse(res, error);
        }
    });


    /**
     * @openapi
     * /api/v1/mail/send:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Envoie un email via l'un des fournisseurs configurés (SMTP ou Brevo)
     *     security:
     *       - ApiKeyAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [to, subject, content]
     *             properties:
     *               to:
     *                 type: string
     *                 description: "Destinataire(s) : une adresse, ou plusieurs séparées par une virgule ou un point-virgule"
     *                 example: "destinataire@example.com"
     *               cc:
     *                 type: string
     *                 description: "Copie (Cc), visible des destinataires. Une ou plusieurs adresses séparées par une virgule ou un point-virgule (un tableau de chaînes est aussi accepté). Les adresses déjà présentes dans « to » sont ignorées."
     *                 example: "directeur@example.com, responsable@example.com"
     *               bcc:
     *                 type: string
     *                 description: "Copie cachée (Cci), invisible des autres destinataires. Même format que « cc »."
     *                 example: "archive@example.com"
     *               subject:
     *                 type: string
     *                 example: "Sujet du mail"
     *               content:
     *                 type: string
     *                 example: "Contenu du message (HTML supporté)"
     *               from_name:
     *                 type: string
     *                 description: "Nom de l'expéditeur (optionnel)"
     *               from_email:
     *                 type: string
     *                 description: "Email de l'expéditeur (optionnel)"
     *               is_raw:
     *                 type: boolean
     *                 description: "Si true, n'utilise pas le template HTML global"
     *                 default: false
     *               footer1:
     *                 type: string
     *               footer2:
     *                 type: string
     *               footer3:
     *                 type: string
     *               footerColor:
     *                 type: string
     *               attachments:
     *                 type: array
     *                 description: "Pièces jointes (optionnel)"
     *                 items:
     *                   type: object
     *                   properties:
     *                     filename:
     *                       type: string
     *                       example: "document.pdf"
     *                     content:
     *                       type: string
     *                       description: "Contenu du fichier en Base64"
     *     responses:
     *       200:
     *         description: Email envoyé avec succès
     *       401:
     *         description: Clé API manquante ou invalide
     *       500:
     *         description: Erreur interne lors de l'envoi
     */
    proxyRouter.post('/mail/send', verifyApiKey, async (req, res) => {
        const { to, cc, bcc, subject, content, from_name, from_email, is_raw, attachments, footer1, footer2, footer3, footerColor } = req.body;
        if (!to || !subject || !content) {
            return res.status(400).json({ error: 'to, subject and content are required' });
        }

        try {
            if (app.locals.sendMail) {
                await app.locals.sendMail(to, subject, content, {
                    fromName: from_name,
                    fromEmail: from_email,
                    is_raw: is_raw,
                    attachments: attachments,
                    cc, bcc,
                    footer1, footer2, footer3, footerColor
                });
                console.log(`[PROXY MAIL] Sent for ${req.externalApp.name}: ${to}${cc ? ` (cc: ${Array.isArray(cc) ? cc.join(', ') : cc})` : ''}${bcc ? ' (+bcc)' : ''} (Attachments: ${attachments?.length || 0})`);
                res.json({ status: 'success' });
            } else {
                throw new Error('Mail provider not available');
            }
        } catch (error) {
            console.error('[PROXY MAIL] Error:', error.message);
            res.status(error.status || 500).json({ error: error.message });
        }
    });

    // --- Office 365: Boîte Mail ---
    // Réglages Graph (tenant, client, secret, boîte par défaut) : table o365_settings. `?mailbox=` permet de viser
    // une autre boîte que celle configurée (ex. plusieurs boîtes de collecte).
    async function o365Context(req) {
        const o365 = await db.get('SELECT * FROM o365_settings WHERE id = 1 AND is_enabled = 1');
        if (!o365) { const e = new Error('O365 service disabled'); e.status = 503; throw e; }
        const mailbox = String((req.query && req.query.mailbox) || (req.body && req.body.mailbox) || o365.mailbox || '').trim();
        if (!mailbox) { const e = new Error('Aucune boîte configurée'); e.status = 503; throw e; }
        const tokenRes = await axios.post(`https://login.microsoftonline.com/${o365.tenant_id}/oauth2/v2.0/token`, new URLSearchParams({
            client_id: o365.client_id, grant_type: 'client_credentials',
            scope: 'https://graph.microsoft.com/.default', client_secret: o365.client_secret
        }));
        return { mailbox, token: tokenRes.data.access_token };
    }
    const o365Error = (res, error) => {
        const s = error.response?.status || error.status || 500;
        const msg = error.response?.data?.error?.message || error.response?.data?.message || error.message;
        res.status(s >= 400 && s < 500 ? s : 502).json({ error: msg });
    };

    // --- Office 365 : événements d'agenda (création / suppression dans l'agenda d'une boîte) ---
    // La boîte visée doit être donnée explicitement (`mailbox`) : on n'écrit jamais dans la boîte de collecte configurée par défaut.
    // Seuls les champs ci-dessous sont transmis à Microsoft Graph ; le droit d'application Calendars.ReadWrite est requis côté Entra ID.
    const CAL_SHOW_AS = ['free', 'tentative', 'busy', 'oof', 'workingElsewhere'];
    const CAL_SENSITIVITY = ['normal', 'personal', 'private', 'confidential'];
    // Identifiants Graph de l'agenda : les mêmes que la fonction « rencontres » d'AppDSI, c'est-à-dire l'application Azure AD (azure_ad_settings,
    // qui a le droit Calendars.ReadWrite) et, à défaut, celle du collecteur mail (o365_settings, souvent limitée à la lecture des messages).
    async function calendarToken() {
        let s = await db.get('SELECT * FROM azure_ad_settings WHERE id = 1');
        if (!s || !s.is_enabled || !s.client_id || !s.client_secret || !s.tenant_id) s = await db.get('SELECT * FROM o365_settings WHERE id = 1 AND is_enabled = 1');
        if (!s || !s.client_id || !s.client_secret || !s.tenant_id) { const e = new Error('Aucun identifiant Microsoft configuré pour l\'agenda (azure_ad_settings ou o365_settings)'); e.status = 503; throw e; }
        const tokenRes = await axios.post(`https://login.microsoftonline.com/${s.tenant_id}/oauth2/v2.0/token`, new URLSearchParams({
            client_id: s.client_id, grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default', client_secret: s.client_secret
        }));
        return tokenRes.data.access_token;
    }
    const calMailbox = (req) => {
        const mailbox = String((req.body && req.body.mailbox) || (req.query && req.query.mailbox) || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailbox)) { const e = new Error('mailbox : adresse e-mail de la boîte à modifier obligatoire'); e.status = 400; throw e; }
        return mailbox;
    };
    const calTime = (v, name) => {
        if (!v || typeof v.dateTime !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v.dateTime) || typeof v.timeZone !== 'string' || !v.timeZone.trim()) {
            const e = new Error(`${name} : { dateTime: 'AAAA-MM-JJTHH:MM:SS', timeZone } obligatoire`); e.status = 400; throw e;
        }
        return { dateTime: v.dateTime, timeZone: v.timeZone.trim() };
    };

    /**
     * @openapi
     * /api/v1/o365/calendar/events:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Crée un événement dans l'agenda d'une boîte Office 365
     *     description: Permission `o365_calendar`. La boîte (`mailbox`) est obligatoire. Seuls subject, start, end, isAllDay, showAs, sensitivity, isReminderOn et categories sont transmis à Microsoft Graph.
     *     security: [ { ApiKeyAuth: [] } ]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [mailbox, subject, start, end]
     *             properties:
     *               mailbox: { type: string, example: prenom.nom@ville.fr }
     *               subject: { type: string, example: ABSENT }
     *               start: { type: object, properties: { dateTime: { type: string, example: '2026-11-16T00:00:00' }, timeZone: { type: string, example: Europe/Paris } } }
     *               end: { type: object, properties: { dateTime: { type: string, example: '2026-11-17T00:00:00' }, timeZone: { type: string, example: Europe/Paris } } }
     *               isAllDay: { type: boolean }
     *               showAs: { type: string, enum: [free, tentative, busy, oof, workingElsewhere] }
     *               sensitivity: { type: string, enum: [normal, personal, private, confidential] }
     *               isReminderOn: { type: boolean }
     *               categories: { type: array, items: { type: string } }
     *     responses:
     *       201: { description: 'Événement créé : { id }' }
     *       400: { description: Paramètres invalides }
     *       403: { description: Permission o365_calendar manquante }
     */
    proxyRouter.post('/o365/calendar/events', verifyApiKey, async (req, res) => {
        try {
            const mailbox = calMailbox(req);
            const b = req.body || {};
            const subject = String(b.subject || '').trim();
            if (!subject || subject.length > 255) { const e = new Error('subject : 1 à 255 caractères'); e.status = 400; throw e; }
            if (b.showAs !== undefined && !CAL_SHOW_AS.includes(b.showAs)) { const e = new Error(`showAs : ${CAL_SHOW_AS.join(', ')}`); e.status = 400; throw e; }
            if (b.sensitivity !== undefined && !CAL_SENSITIVITY.includes(b.sensitivity)) { const e = new Error(`sensitivity : ${CAL_SENSITIVITY.join(', ')}`); e.status = 400; throw e; }
            const event = { subject, start: calTime(b.start, 'start'), end: calTime(b.end, 'end'), isAllDay: b.isAllDay === true, isReminderOn: b.isReminderOn === true };
            if (b.showAs) event.showAs = b.showAs;
            if (b.sensitivity) event.sensitivity = b.sensitivity;
            if (Array.isArray(b.categories)) event.categories = b.categories.map(String).slice(0, 10);
            const token = await calendarToken();
            const r = await axios.post(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/events`, event,
                { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
            res.status(201).json({ id: r.data.id });
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/calendar/events:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Liste les événements d'une période dans l'agenda d'une boîte Office 365
     *     description: Permission `o365_calendar`. La boîte (`mailbox`) est obligatoire. Retourne uniquement id, subject, start, end et showAs (les événements supprimés n'y figurent pas).
     *     security: [ { ApiKeyAuth: [] } ]
     *     parameters:
     *       - { in: query, name: mailbox, required: true, schema: { type: string } }
     *       - { in: query, name: start, required: true, schema: { type: string, example: '2026-01-01T00:00:00' } }
     *       - { in: query, name: end, required: true, schema: { type: string, example: '2027-12-31T23:59:59' } }
     *     responses:
     *       200: { description: 'Liste : { events: [ { id, subject, start, end, showAs } ] }' }
     */
    proxyRouter.get('/o365/calendar/events', verifyApiKey, async (req, res) => {
        try {
            const mailbox = calMailbox(req);
            const re = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;
            const start = String(req.query.start || ''), end = String(req.query.end || '');
            if (!re.test(start) || !re.test(end)) { const e = new Error('start et end : AAAA-MM-JJ ou AAAA-MM-JJTHH:MM:SS obligatoires'); e.status = 400; throw e; }
            const token = await calendarToken();
            let url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/calendarView`;
            let params = { startDateTime: start.length === 10 ? start + 'T00:00:00' : start, endDateTime: end.length === 10 ? end + 'T23:59:59' : end, $select: 'id,subject,start,end,showAs', $top: 200 };
            const events = [];
            for (let page = 0; page < 50 && url; page++) {
                const r = await axios.get(url, { params, headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="Europe/Paris"' } });
                for (const ev of (r.data.value || [])) events.push({ id: ev.id, subject: ev.subject, start: ev.start && ev.start.dateTime, end: ev.end && ev.end.dateTime, showAs: ev.showAs });
                url = r.data['@odata.nextLink'] || null; params = undefined;
            }
            res.json({ events });
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/calendar/events/{id}:
     *   delete:
     *     tags: [Proxy APIs (External)]
     *     summary: Supprime un événement de l'agenda d'une boîte Office 365
     *     description: Permission `o365_calendar`. La boîte (`mailbox`) est obligatoire. Un événement déjà supprimé répond 404.
     *     security: [ { ApiKeyAuth: [] } ]
     *     parameters:
     *       - { in: path, name: id, required: true, schema: { type: string } }
     *       - { in: query, name: mailbox, required: true, schema: { type: string } }
     *     responses:
     *       204: { description: Événement supprimé }
     *       404: { description: Événement introuvable }
     */
    proxyRouter.delete('/o365/calendar/events/:id', verifyApiKey, async (req, res) => {
        try {
            const mailbox = calMailbox(req);
            const token = await calendarToken();
            await axios.delete(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/events/${encodeURIComponent(req.params.id)}`,
                { headers: { Authorization: `Bearer ${token}` } });
            res.status(204).end();
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/messages:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Liste les messages d'une boîte Office 365
     *     security: [ { ApiKeyAuth: [] } ]
     *     parameters:
     *       - { in: query, name: mailbox, schema: { type: string }, description: Boîte à lire (défaut : celle configurée) }
     *       - { in: query, name: unread, schema: { type: string, enum: ['1'] }, description: Ne garder que les non lus }
     *       - { in: query, name: attachments, schema: { type: string, enum: ['1'] }, description: Ne garder que les messages avec pièces jointes }
     *       - { in: query, name: top, schema: { type: integer } }
     *     responses:
     *       200: { description: Liste des messages }
     */
    proxyRouter.get('/o365/messages', verifyApiKey, async (req, res) => {
        try {
            const { mailbox, token } = await o365Context(req);
            const top = Math.min(Math.max(parseInt(req.query.top, 10) || 50, 1), 200);
            const params = {
                '$select': 'id,subject,from,receivedDateTime,isRead,hasAttachments',
                '$orderby': 'receivedDateTime desc', '$top': top
            };
            const filters = [];
            if (req.query.unread === '1') filters.push('isRead eq false');
            if (req.query.attachments === '1') filters.push('hasAttachments eq true');
            if (filters.length) params['$filter'] = filters.join(' and ');
            const r = await axios.get(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/messages`, { headers: { Authorization: `Bearer ${token}` }, params });
            res.json(r.data.value);
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/messages/{id}:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Lit un message Office 365 spécifique
     *     security: [ { ApiKeyAuth: [] } ]
     */
    proxyRouter.get('/o365/messages/:id', verifyApiKey, async (req, res) => {
        try {
            const { mailbox, token } = await o365Context(req);
            const r = await axios.get(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(req.params.id)}`, { headers: { Authorization: `Bearer ${token}` } });
            res.json(r.data);
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/messages/{id}/attachments:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Liste les pièces jointes d'un message
     *     security: [ { ApiKeyAuth: [] } ]
     */
    proxyRouter.get('/o365/messages/:id/attachments', verifyApiKey, async (req, res) => {
        try {
            const { mailbox, token } = await o365Context(req);
            const r = await axios.get(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(req.params.id)}/attachments`, {
                headers: { Authorization: `Bearer ${token}` },
                params: { '$select': 'id,name,size,contentType,isInline' }
            });
            res.json(r.data.value);
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/messages/{id}/attachments/{attachmentId}:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Télécharge le contenu d'une pièce jointe (base64)
     *     security: [ { ApiKeyAuth: [] } ]
     *     responses:
     *       200: { description: "{ id, name, contentType, size, contentBytes }" }
     */
    proxyRouter.get('/o365/messages/:id/attachments/:attachmentId', verifyApiKey, async (req, res) => {
        try {
            const { mailbox, token } = await o365Context(req);
            const base = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(req.params.id)}/attachments/${encodeURIComponent(req.params.attachmentId)}`;
            const meta = await axios.get(base, { headers: { Authorization: `Bearer ${token}` }, params: { '$select': 'id,name,size,contentType' } });
            const bin = await axios.get(`${base}/$value`, { headers: { Authorization: `Bearer ${token}` }, responseType: 'arraybuffer', maxContentLength: 50 * 1024 * 1024, maxBodyLength: Infinity });
            res.json({ id: meta.data.id, name: meta.data.name, contentType: meta.data.contentType, size: meta.data.size, contentBytes: Buffer.from(bin.data).toString('base64') });
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/messages/{id}:
     *   patch:
     *     tags: [Proxy APIs (External)]
     *     summary: Marque un message lu / non lu
     *     security: [ { ApiKeyAuth: [] } ]
     */
    proxyRouter.patch('/o365/messages/:id', verifyApiKey, async (req, res) => {
        try {
            const { mailbox, token } = await o365Context(req);
            const isRead = req.body?.isRead !== false;
            await axios.patch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(req.params.id)}`,
                { isRead }, { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
            res.json({ ok: true, isRead });
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/messages/{id}:
     *   delete:
     *     tags: [Proxy APIs (External)]
     *     summary: Supprime un message (Éléments supprimés)
     *     security: [ { ApiKeyAuth: [] } ]
     */
    proxyRouter.delete('/o365/messages/:id', verifyApiKey, async (req, res) => {
        try {
            const { mailbox, token } = await o365Context(req);
            await axios.delete(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(req.params.id)}`, { headers: { Authorization: `Bearer ${token}` } });
            res.json({ ok: true });
        } catch (error) { o365Error(res, error); }
    });

    /**
     * @openapi
     * /api/v1/o365/synced-messages:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Liste les messages moissonnés stockés en local
     *     security: [{ ApiKeyAuth: [] }]
     */
    proxyRouter.get('/o365/synced-messages', verifyApiKey, async (req, res) => {
        try {
            const messages = await db.all('SELECT * FROM o365_messages ORDER BY received_at DESC');
            res.json(messages);
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    /**
     * @openapi
     * /api/v1/o365/harvest:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Déclenche un moissonnage des messages O365
     *     security: [{ ApiKeyAuth: [] }]
     */
    proxyRouter.post('/o365/harvest', verifyApiKey, async (req, res) => {
        try {
            const result = await axios.post(`http://localhost:8001/api/o365/harvest`, {}, {
                headers: { 'Authorization': req.headers.authorization }
            });
            res.json(result.data);
        } catch (error) {
            res.status(500).json({ error: 'Failed to trigger harvest' });
        }
    });

    // --- Sophos Central : Email (antispam, quarantaine, statut de délivrance, clawback,
    // boîtes, S/MIME) et XDR Query. Routes générées depuis le catalogue de routes/sophos.js :
    // /api/v1/sophos/email/<chemin Sophos> et /api/v1/sophos/xdr/<chemin Sophos>.
    // Documentation Swagger : générée elle aussi (sophos.openapiPaths, fusionné dans server.js).
    sophos.registerOperations(proxyRouter, sophos.getSophosClient(db), [verifyApiKey], '/sophos');

    // --- Monitoring: GLPI ---
    /**
     * @openapi
     * /api/v1/glpi/tickets-count:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Récupère le nombre de tickets ouverts dans GLPI
     *     security: [{ ApiKeyAuth: [] }]
     */
    proxyRouter.get('/glpi/tickets-count', verifyApiKey, async (req, res) => {
        try {
            const result = await axios.get(`http://localhost:8001/api/glpi/tickets-count`, {
                headers: { 'Authorization': req.headers.authorization }
            });
            res.json(result.data);
        } catch (error) {
            res.status(500).json({ error: 'GLPI measurement failed' });
        }
    });

    /**
     * @openapi
     * /api/v1/glpi/recent-tickets:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Liste les tickets récents de GLPI
     *     security: [{ ApiKeyAuth: [] }]
     */
    proxyRouter.get('/glpi/recent-tickets', verifyApiKey, async (req, res) => {
        try {
            const result = await axios.get(`http://localhost:8001/api/glpi/recent-tickets`, {
                headers: { 'Authorization': req.headers.authorization }
            });
            res.json(result.data);
        } catch (error) {
            res.status(500).json({ error: 'GLPI listing failed' });
        }
    });

    // --- Directory: AD ---
    /**
     * @openapi
     * /api/v1/ad/search:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Recherche un utilisateur dans l'Active Directory
     *     security:
     *       - ApiKeyAuth: []
     *     parameters:
     *       - in: query
     *         name: q
     *         required: true
     *         schema:
     *           type: string
     *         description: Terme de recherche (samAccountName, mail, etc.)
     *     responses:
     *       200:
     *         description: Utilisateur trouvé
     */
    proxyRouter.get('/ad/search', verifyApiKey, async (req, res) => {
        const { q } = req.query;
        if (!q) return res.status(400).json({ error: 'Query parameter q is required' });

        const ldap = require('ldapjs');
        const config = await db.get('SELECT * FROM ad_settings WHERE id = 1 AND is_enabled = 1');
        if (!config) return res.status(503).json({ error: 'AD service disabled' });

        const client = ldap.createClient({ url: `ldap://${config.host}:${config.port}` });
        client.bind(config.bind_dn, config.bind_password, (err) => {
            if (err) { client.destroy(); return res.status(500).json({ error: err.message }); }
            
            // Filtre insensible aux accents (ex. « Valérie ») : voir ldap_helpers.js
            const safeQ = escapeLDAPSearchFilter(q);
            const fuzzyQ = fuzzyAccentLDAPValue(q);
            let searchFilter = `(|(sAMAccountName=*${safeQ}*)(mail=*${safeQ}*)(cn=*${safeQ}*)(displayName=*${safeQ}*)(sn=*${safeQ}*)(givenName=*${safeQ}*))`;
            if (fuzzyQ !== safeQ) {
                searchFilter = `(|${searchFilter}(cn=*${fuzzyQ}*)(displayName=*${fuzzyQ}*)(sn=*${fuzzyQ}*)(givenName=*${fuzzyQ}*))`;
            }
            const opts = {
                filter: searchFilter,
                scope: 'sub',
                attributes: ['sAMAccountName', 'displayName', 'mail', 'sn', 'givenName', 'cn'],
                sizeLimit: 20
            };

            client.search(config.base_dn, opts, (err, searchRes) => {
                if (err) { client.destroy(); return res.status(500).json({ error: err.message }); }
                const entries = [];
                searchRes.on('searchEntry', (entry) => {
                    entries.push(decodeEntryAttrs(flattenLDAPEntry(entry)));
                });
                searchRes.on('end', () => { client.destroy(); res.json(entries); });
                searchRes.on('error', (err) => { client.destroy(); res.status(500).json({ error: err.message }); });
            });
        });
    });

    /**
     * @openapi
     * /api/v1/ad/user:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Récupère tous les détails d'un utilisateur Active Directory
     *     security:
     *       - ApiKeyAuth: []
     *     parameters:
     *       - in: query
     *         name: identifier
     *         required: true
     *         schema:
     *           type: string
     *         description: Identifiant de l'utilisateur (sAMAccountName, mail ou userPrincipalName)
     *     responses:
     *       200:
     *         description: Détails de l'utilisateur récupérés avec succès
     *       404:
     *         description: Utilisateur non trouvé
     *       401:
     *         description: Clé API manquante ou invalide
     */
    proxyRouter.get('/ad/user', verifyApiKey, async (req, res) => {
        const { identifier } = req.query;
        if (!identifier) return res.status(400).json({ error: 'Query parameter identifier is required' });

        const ldap = require('ldapjs');
        const config = await db.get('SELECT * FROM ad_settings WHERE id = 1 AND is_enabled = 1');
        if (!config) return res.status(503).json({ error: 'AD service disabled' });

        const client = ldap.createClient({ url: `ldap://${config.host}:${config.port}` });
        client.bind(config.bind_dn, config.bind_password, (err) => {
            if (err) { client.destroy(); return res.status(500).json({ error: 'LDAP Bind Error: ' + err.message }); }
            
            // Filtre insensible aux accents (ex. « Valérie ») : voir ldap_helpers.js
            const safeId = escapeLDAPSearchFilter(identifier);
            const fuzzyId = fuzzyAccentLDAPValue(identifier);
            let filter = `(|(sAMAccountName=*${safeId}*)(mail=*${safeId}*)(userPrincipalName=*${safeId}*)(cn=*${safeId}*)(displayName=*${safeId}*)`
                + (fuzzyId !== safeId ? `(cn=*${fuzzyId}*)(displayName=*${fuzzyId}*)` : '') + `)`;

            // Support multi-term search (e.g. CHEVALIER+MARC or CHEVALIER&MARC)
            if (identifier.includes('+') || identifier.includes('&') || identifier.includes(' ')) {
                const parts = identifier.split(/[+& ]+/).filter(p => p.trim().length > 0);
                if (parts.length >= 2) {
                    const subFilters = parts.map(p => {
                        const safeP = escapeLDAPSearchFilter(p);
                        const fuzzyP = fuzzyAccentLDAPValue(p);
                        return `(|(sn=*${safeP}*)(givenName=*${safeP}*)(cn=*${safeP}*)`
                            + (fuzzyP !== safeP ? `(sn=*${fuzzyP}*)(givenName=*${fuzzyP}*)(cn=*${fuzzyP}*)` : '') + `)`;
                    });
                    filter = `(|${filter}(&${subFilters.join('')}))`;
                }
            }

            const opts = {
                filter: filter,
                scope: 'sub',
                attributes: ['*'] 
            };
            
            console.log(`[PROXY AD] Search filter: ${filter}`);
            
            client.search(config.base_dn, opts, (err, searchRes) => {
                if (err) { client.destroy(); return res.status(500).json({ error: 'LDAP Search Error: ' + err.message }); }
                
                const entries = [];
                searchRes.on('searchEntry', (entry) => {
                    const obj = { dn: entry.objectName };
                    entry.attributes.forEach(attr => {
                        obj[attr.type] = attr.values.length === 1 ? attr.values[0] : attr.values;
                    });
                    if (typeof obj.dn === 'string' && obj.dn.includes('\\')) obj.dn = decodeLDAPString(obj.dn);
                    entries.push(decodeEntryAttrs(obj));
                });
                
                searchRes.on('end', () => {
                    client.destroy();
                    if (entries.length > 0) {
                        res.json(entries);
                    } else {
                        res.status(404).json({ error: 'No user found in Active Directory matching ' + identifier });
                    }
                });
                
                searchRes.on('error', (err) => {
                    client.destroy();
                    res.status(500).json({ error: 'LDAP Search Execution Error: ' + err.message });
                });
            });
        });
    });

    /**
     * @openapi
     * /api/v1/ad/authenticate:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Vérifie les identifiants d'un utilisateur AD
     *     security:
     *       - ApiKeyAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [username, password]
     *             properties:
     *               username:
     *                 type: string
     *                 description: Identifiant AD (ex. machevalier) ou adresse mail complète (ex. machevalier@ivry94.fr)
     *               password:
     *                 type: string
     *     responses:
     *       200:
     *         description: Authentification réussie
     */
    proxyRouter.post('/ad/authenticate', verifyApiKey, async (req, res) => {
        const { username, password } = req.body;
        const ldap = require('ldapjs');
        // Protection contre le verrouillage AD (login_guard.js), commune à toutes les applications
        const guard = require('../login_guard');
        const blocked = guard.status(username);
        if (blocked.blocked) {
            res.set('Retry-After', String(blocked.retryAfter));
            return res.status(429).json({ error: 'Too many failures', message: guard.message(blocked), retry_after: blocked.retryAfter });
        }
        const config = await db.get('SELECT * FROM ad_settings WHERE id = 1 AND is_enabled = 1');
        if (!config) return res.status(503).json({ error: 'AD service disabled' });

        const client = ldap.createClient({ url: `ldap://${config.host}:${config.port}` });
        client.bind(config.bind_dn, config.bind_password, (err) => {
            if (err) { client.destroy(); return res.status(500).json({ error: err.message }); }
            
            // Accepte l'identifiant AD nu (« machevalier ») ou l'adresse mail complète
            // (« machevalier@ivry94.fr ») : voir buildLoginFilter (ldap_helpers.js).
            const loginFilter = buildLoginFilter(username);
            console.log(`[PROXY AD] Authenticating user: ${username}`);
            
            let responseSent = false;

            client.search(config.base_dn, { filter: loginFilter, scope: 'sub' }, (err, searchRes) => {
                if (err) {
                    console.error(`[PROXY AD] Search initiation error for ${username}:`, err.message);
                    client.destroy();
                    if (!responseSent) {
                        responseSent = true;
                        res.status(500).json({ error: 'LDAP search initiation error' });
                    }
                    return;
                }

                let userDn = null;
                let entryCount = 0;
                searchRes.on('searchEntry', (entry) => {
                    entryCount++;
                    userDn = entry.pojo ? entry.pojo.objectName : (entry.objectName || entry.dn);
                    // Décode le DN s'il est échappé RFC4514 (accents, ex. "\c3\89" -> "É") —
                    // sinon le bind ci-dessous échoue en "Invalid credentials" pour les DN
                    // accentués même avec le bon mot de passe. Voir directory.js/ldap_helpers.js.
                    if (typeof userDn === 'string' && userDn.includes('\\')) {
                        userDn = decodeLDAPString(userDn);
                    }
                });

                searchRes.on('end', () => {
                    if (!userDn) { 
                        console.warn(`[PROXY AD] User not found: ${username}`);
                        client.destroy(); 
                        if (!responseSent) {
                            responseSent = true;
                            res.status(401).json({ error: 'User not found' }); 
                        }
                        return;
                    }
                    
                    if (entryCount > 1) {
                        console.warn(`[PROXY AD] Ambiguous identifier (${entryCount} accounts): ${username}`);
                        client.destroy();
                        if (!responseSent) {
                            responseSent = true;
                            res.status(401).json({ error: 'Ambiguous identifier' });
                        }
                        return;
                    }

                    console.log(`[PROXY AD] Binding user DN: ${userDn}`);
                    // Force String to avoid "stringToWrite must be a string" error
                    client.bind(String(userDn), String(password || ''), (bindErr) => {
                        client.destroy();
                        if (!responseSent) {
                            responseSent = true;
                            if (bindErr) {
                                console.error(`[PROXY AD] Bind failed for ${username}:`, bindErr.message);
                                guard.fail(username, `application « ${req.externalApp?.name || '?'} »`, req.ip);
                                return res.status(401).json({ error: 'Invalid credentials' });
                            }
                            guard.success(username);
                            console.log(`[PROXY AD] Auth successful: ${username}`);
                            res.json({ success: true, dn: userDn });
                        }
                    });
                });

                searchRes.on('error', (searchErr) => {
                    console.error(`[PROXY AD] Search execution error for ${username}:`, searchErr.message);
                    client.destroy();
                    if (!responseSent) {
                        responseSent = true;
                        res.status(500).json({ error: 'LDAP search execution error' });
                    }
                });
            });
        });
    });

    // --- Directory: Azure ---
    /**
     * @openapi
     * /api/v1/azure/search:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Recherche un utilisateur dans Entra ID (Azure AD)
     *     security:
     *       - ApiKeyAuth: []
     *     parameters:
     *       - in: query
     *         name: q
     *         required: true
     *         schema:
     *           type: string
     *     responses:
     *       200:
     *         description: Utilisateur trouvé
     */
    proxyRouter.get('/azure/search', verifyApiKey, async (req, res) => {
        const { q } = req.query;
        try {
            const settings = await db.get('SELECT * FROM azure_ad_settings WHERE id = 1 AND is_enabled = 1');
            if (!settings) return res.status(503).json({ error: 'Azure service disabled' });

            const tokenRes = await axios.post(`https://login.microsoftonline.com/${settings.tenant_id}/oauth2/v2.0/token`, new URLSearchParams({
                client_id: settings.client_id,
                grant_type: 'client_credentials',
                scope: 'https://graph.microsoft.com/.default',
                client_secret: settings.client_secret
            }));

            const searchRes = await axios.get('https://graph.microsoft.com/v1.0/users', {
                headers: { Authorization: `Bearer ${tokenRes.data.access_token}` },
                params: {
                    '$filter': `startsWith(userPrincipalName, '${q}') or startsWith(displayName, '${q}') or mail eq '${q}'`,
                    '$select': 'displayName,userPrincipalName,mail,jobTitle,department,id',
                    '$top': 5
                }
            });
            res.json(searchRes.data.value);
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    /**
     * @openapi
     * /api/v1/azure/user:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Récupère tous les détails d'un utilisateur Entra ID (Azure AD)
     *     security:
     *       - ApiKeyAuth: []
     *     parameters:
     *       - in: query
     *         name: identifier
     *         required: true
     *         schema:
     *           type: string
     *         description: Identifiant de l'utilisateur (UPN, mail ou début du nom)
     *     responses:
     *       200:
     *         description: Détails de l'utilisateur Azure récupérés avec succès
     *       401:
     *         description: Clé API manquante ou invalide
     */
    proxyRouter.get('/azure/user', verifyApiKey, async (req, res) => {
        const { identifier } = req.query;
        if (!identifier) return res.status(400).json({ error: 'Query parameter identifier is required' });

        try {
            const settings = await db.get('SELECT * FROM azure_ad_settings WHERE id = 1 AND is_enabled = 1');
            if (!settings) return res.status(503).json({ error: 'Azure service disabled' });

            const tokenRes = await axios.post(`https://login.microsoftonline.com/${settings.tenant_id}/oauth2/v2.0/token`, new URLSearchParams({
                client_id: settings.client_id,
                grant_type: 'client_credentials',
                scope: 'https://graph.microsoft.com/.default',
                client_secret: settings.client_secret
            }));

            let graphFilter = `startsWith(userPrincipalName, '${identifier}') or startsWith(displayName, '${identifier}') or mail eq '${identifier}'`;
            
            // Support multi-term search (e.g. CHEVALIER+MARC or CHEVALIER&MARC)
            if (identifier.includes('+') || identifier.includes('&') || identifier.includes(' ')) {
                const parts = identifier.split(/[+& ]+/).filter(p => p.trim().length > 0);
                if (parts.length >= 2) {
                    const subFilters = parts.map(p => `(startsWith(displayName, '${p}') or contains(displayName, '${p}'))`);
                    graphFilter = `(${graphFilter}) or (${subFilters.join(' and ')})`;
                }
            }

            const searchRes = await axios.get('https://graph.microsoft.com/v1.0/users', {
                headers: { 
                    Authorization: `Bearer ${tokenRes.data.access_token}`,
                    'ConsistencyLevel': 'eventual' // Required for advanced filters like 'contains'
                },
                params: {
                    '$filter': graphFilter,
                    '$select': 'id,displayName,userPrincipalName,mail,jobTitle,department,companyName,mobilePhone,businessPhones,usageLocation,assignedLicenses,assignedPlans',
                    '$top': 10,
                    '$count': 'true' // Also required for advanced filters
                }
            });
            res.json(searchRes.data.value);
        } catch (error) {
            console.error('[PROXY AZURE] Error:', error.response?.data || error.message);
            res.status(500).json({ error: error.response?.data?.error?.message || error.message });
        }
    });

    // --- Database: Oracle ---
    const oracledb = require('oracledb');
    async function getOracleConnection(settings) {
        if (!settings || !settings.is_enabled) throw new Error('Oracle connection disabled');
        return await oracledb.getConnection({
            user: settings.username,
            password: settings.password,
            connectString: settings.connectString || `${settings.host}:${settings.port}/${settings.service_name}`
        });
    }

    /**
     * @openapi
     * /api/v1/oracle/query:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Exécute une requête lecture seule (SELECT) sur Oracle
     *     security:
     *       - ApiKeyAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [type, sql]
     *             properties:
     *               type:
     *                 type: string
     *                 example: "RH"
     *               sql:
     *                 type: string
     *                 example: "SELECT * FROM AGENT WHERE ROWNUM <= 10"
     *     responses:
     *       200:
     *         description: Résultats de la requête
     */
    proxyRouter.post('/oracle/query', verifyApiKey, async (req, res) => {
        const { type, sql } = req.body;
        if (!type || !sql) return res.status(400).json({ error: 'type and sql are required' });
        if (!sql.trim().toLowerCase().startsWith('select')) {
            return res.status(403).json({ error: 'Only SELECT queries are allowed via Proxy API' });
        }

        let connection;
        try {
            const settings = await db.get('SELECT * FROM oracle_settings WHERE type = ?', [type]);
            connection = await getOracleConnection(settings);
            const result = await connection.execute(sql, [], { outFormat: oracledb.OUT_FORMAT_OBJECT });
            res.json(result.rows);
        } catch (error) {
            res.status(500).json({ error: error.message });
        } finally {
            if (connection) { try { await connection.close(); } catch (e) {} }
        }
    });

    /**
     * @openapi
     * /api/v1/oracle/sync/{type}:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Déclenche manuellement une synchronisation Oracle
     *     security:
     *       - ApiKeyAuth: []
     *     parameters:
     *       - in: path
     *         name: type
     *         required: true
     *         schema:
     *           type: string
     *         description: Type de synchro (RH, FINANCES, etc.)
     *     responses:
     *       200:
     *         description: Synchronisation lancée
     */
    proxyRouter.post('/oracle/sync/:type', verifyApiKey, async (req, res) => {
        const { type } = req.params;
        try {
            await axios.post(`http://localhost:8001/api/oracle/import-tables`, { type }, {
                headers: { 'Authorization': req.headers.authorization }
            });
            res.json({ status: 'triggered', type });
        } catch (error) {
            res.json({ status: 'accepted', message: 'Sync request received' });
        }
    });

    // --- AI (Intelligence Artificielle) ---
    /**
     * @openapi
     * /api/v1/ai/models:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Liste les modèles IA configurés et l'état de leur dernier test (test automatique toutes les heures)
     *     security: [{ ApiKeyAuth: [] }]
     *     responses:
     *       200:
     *         description: Liste des modèles avec leur statut
     */
    // Liste des modèles mise en cache 60 s (DSI HUB l'interroge plusieurs centaines de fois par jour) ;
    // Cache-Control permet aussi aux applications de garder la réponse 60 s sans rappeler l'APM.
    let aiModelsCache = { at: 0, data: null };
    proxyRouter.get('/ai/models', verifyApiKey, async (req, res) => {
        try {
            if (!aiModelsCache.data || Date.now() - aiModelsCache.at > 60000) aiModelsCache = { at: Date.now(), data: await app.locals.getAiModelsWithStatus() };
            res.set('Cache-Control', 'private, max-age=60');
            const models = aiModelsCache.data;
            res.json(models);
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    /**
     * @openapi
     * /api/v1/ai/query:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Interroge un modèle IA configuré (bascule automatique sur un autre fournisseur en cas d'échec)
     *     security: [{ ApiKeyAuth: [] }]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [prompt]
     *             properties:
     *               prompt:
     *                 type: string
     *                 example: "Résume ce texte en une phrase : ..."
     *               model:
     *                 type: string
     *                 description: "Identifiant du modèle souhaité (voir /api/v1/ai/models). Optionnel : le modèle par défaut est utilisé sinon."
     *               attachments:
     *                 type: array
     *                 maxItems: 5
     *                 description: >-
     *                   Pièces jointes à analyser (OCR / lecture par un modèle multimodal) : images PNG/JPEG/WebP/GIF ou PDF (chaque page, 40 max par défaut,
     *                   est rendue en image ; la couche texte éventuelle est ajoutée au prompt). Taille totale 20 Mo max. Le type est reconnu par le contenu.
     *                 items:
     *                   type: object
     *                   required: [data]
     *                   properties:
     *                     name: { type: string, description: "Nom du fichier (informatif)" }
     *                     data: { type: string, description: "Contenu encodé en base64 (une data URL est acceptée)" }
     *               max_tokens:
     *                 type: integer
     *                 description: "Plafond de longueur de la réponse (64 à 16000 jetons, sans dépasser le réglage de l'administrateur). Une sortie courte (ex. JSON) est bien plus rapide."
     *               temperature:
     *                 type: number
     *                 description: "Température de génération, de 0 (déterministe) à 1. Défaut 0.3."
     *               pdf_mode:
     *                 type: string
     *                 enum: [auto, complet, rapide, texte]
     *                 description: >-
     *                   Lecture des PDF joints. complet (défaut) : chaque page rendue en image. rapide : pour un PDF numérique (couche texte), texte de toutes les pages
     *                   + image de la première et des deux dernières pages seulement (bien plus rapide). texte : texte seul. auto : rapide si le PDF est numérique, complet si c'est un scan.
     *                   Un PDF scanné est toujours lu en image. La réponse contient "lecture" (mode effectivement appliqué par pièce).
     *               pdf_scale:
     *                 type: number
     *                 description: "Échelle de rendu des pages PDF (0.8 à 3, défaut 1.6 ≈ 115 dpi)."
     *               image_max_px:
     *                 type: integer
     *                 description: "Côté maximal en pixels des images jointes (600 à 4000, défaut 1800) : les grandes photos sont réduites."
     *               providers:
     *                 type: array
     *                 items: { type: string, enum: [groq, nvidia, ollama, vllm] }
     *                 description: >-
     *                   Liste blanche de fournisseurs autorisés pour cette requête (ex. ["ollama","vllm"] pour des données personnelles) :
     *                   aucune bascule vers un autre fournisseur. Défaut : tous.
     *     responses:
     *       200:
     *         description: Réponse du modèle IA
     *       400:
     *         description: Prompt manquant
     *       503:
     *         description: Aucun modèle IA disponible ou tous les modèles ont échoué
     */
    // Prépare prompt + pièces jointes : images transmises, pages de PDF rendues, couche texte ajoutée au prompt.
    async function preparerRequeteIa(body) {
        const { prompt, attachments, providers } = body || {};
        const mt = Number(body?.max_tokens); const temp = Number(body?.temperature);
        if (!prompt || !String(prompt).trim()) throw Object.assign(new Error('Le champ prompt est requis'), { status: 400 });
        const { images, texte, warnings, lecture } = await prepareAttachments(attachments, { pdfMode: body?.pdf_mode, pdfScale: Number(body?.pdf_scale), imageMaxPx: Number(body?.image_max_px) });
        const complet = texte ? `${prompt}

${texte}` : String(prompt);
        return { prompt: complet, options: { images, providers: Array.isArray(providers) ? providers : null, maxTokens: Number.isFinite(mt) && mt > 0 ? mt : null, temperature: body?.temperature !== undefined && body?.temperature !== null && Number.isFinite(temp) ? Math.min(1, Math.max(0, temp)) : 0.3 }, warnings, lecture, nbPieces: Array.isArray(attachments) ? attachments.length : 0 };
    }

    proxyRouter.post('/ai/query', verifyApiKey, async (req, res) => {
        let prep;
        try { prep = await preparerRequeteIa(req.body); } catch (error) { return res.status(error.status || 400).json({ error: error.message }); }
        try {
            const result = await app.locals.runAiQuery(prep.prompt, req.body.model, prep.options);
            console.log(`[PROXY AI] Query for ${req.externalApp.name} answered by ${result.provider_label} (${result.model})${prep.nbPieces ? ` — ${prep.nbPieces} pièce(s) jointe(s), ${prep.options.images.length} image(s)` : ''}`);
            res.json({ status: 'success', ...result, ...(prep.warnings.length ? { warnings: prep.warnings } : {}), ...(prep.lecture.length ? { lecture: prep.lecture } : {}) });
        } catch (error) {
            res.status(503).json({ error: error.message });
        }
    });

    /**
     * @openapi
     * /api/v1/ai/query-async:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Variante asynchrone de /api/v1/ai/query — démarre la génération et renvoie
     *       immédiatement un queryId à poller sur /api/v1/ai/query-progress/{queryId}, qui
     *       remonte le nombre de tokens reçus en temps réel (streaming SSE côté fournisseur)
     *       au lieu d'attendre la réponse complète.
     *     security: [{ ApiKeyAuth: [] }]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [prompt]
     *             properties:
     *               prompt:
     *                 type: string
     *               model:
     *                 type: string
     *                 description: "Identifiant du modèle souhaité (voir /api/v1/ai/models). Optionnel."
     *               attachments:
     *                 type: array
     *                 maxItems: 5
     *                 description: >-
     *                   Pièces jointes à analyser (OCR / lecture par un modèle multimodal) : images PNG/JPEG/WebP/GIF ou PDF (chaque page, 40 max par défaut,
     *                   est rendue en image ; la couche texte éventuelle est ajoutée au prompt). Taille totale 20 Mo max. Le type est reconnu par le contenu.
     *                 items:
     *                   type: object
     *                   required: [data]
     *                   properties:
     *                     name: { type: string, description: "Nom du fichier (informatif)" }
     *                     data: { type: string, description: "Contenu encodé en base64 (une data URL est acceptée)" }
     *               max_tokens:
     *                 type: integer
     *                 description: "Plafond de longueur de la réponse (64 à 16000 jetons, sans dépasser le réglage de l'administrateur). Une sortie courte (ex. JSON) est bien plus rapide."
     *               temperature:
     *                 type: number
     *                 description: "Température de génération, de 0 (déterministe) à 1. Défaut 0.3."
     *               pdf_mode:
     *                 type: string
     *                 enum: [auto, complet, rapide, texte]
     *                 description: >-
     *                   Lecture des PDF joints. complet (défaut) : chaque page rendue en image. rapide : pour un PDF numérique (couche texte), texte de toutes les pages
     *                   + image de la première et des deux dernières pages seulement (bien plus rapide). texte : texte seul. auto : rapide si le PDF est numérique, complet si c'est un scan.
     *                   Un PDF scanné est toujours lu en image. La réponse contient "lecture" (mode effectivement appliqué par pièce).
     *               pdf_scale:
     *                 type: number
     *                 description: "Échelle de rendu des pages PDF (0.8 à 3, défaut 1.6 ≈ 115 dpi)."
     *               image_max_px:
     *                 type: integer
     *                 description: "Côté maximal en pixels des images jointes (600 à 4000, défaut 1800) : les grandes photos sont réduites."
     *               providers:
     *                 type: array
     *                 items: { type: string, enum: [groq, nvidia, ollama, vllm] }
     *                 description: >-
     *                   Liste blanche de fournisseurs autorisés pour cette requête (ex. ["ollama","vllm"] pour des données personnelles) :
     *                   aucune bascule vers un autre fournisseur. Défaut : tous.
     *     responses:
     *       200:
     *         description: queryId à poller
     *       400:
     *         description: Prompt manquant
     */
    proxyRouter.post('/ai/query-async', verifyApiKey, async (req, res) => {
        let prep;
        try { prep = await preparerRequeteIa(req.body); } catch (error) { return res.status(error.status || 400).json({ error: error.message }); }
        try {
            const queryId = app.locals.startAiQueryAsync(prep.prompt, req.body.model, prep.options);
            res.json({ queryId, ...(prep.warnings.length ? { warnings: prep.warnings } : {}), ...(prep.lecture.length ? { lecture: prep.lecture } : {}) });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    /**
     * @openapi
     * /api/v1/ai/query-progress/{queryId}:
     *   get:
     *     tags: [Proxy APIs (External)]
     *     summary: Progression d'une génération lancée via /api/v1/ai/query-async.
     *     description: >-
     *       status='running' : tokensReceived (estimation) augmente en temps réel.
     *       status='completed' : la réponse finale est dans `response` (mêmes champs que
     *       /api/v1/ai/query). status='error' : le détail est dans `error`.
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters:
     *       - in: path
     *         name: queryId
     *         required: true
     *         schema: { type: string }
     *     responses:
     *       200:
     *         description: État du job
     *       404:
     *         description: queryId introuvable (expiré après 35 min, ou jamais existé)
     */
    proxyRouter.get('/ai/query-progress/:queryId', verifyApiKey, (req, res) => {
        const job = app.locals.getQueryJobStatus(req.params.queryId);
        if (!job) return res.status(404).json({ error: 'queryId introuvable (expiré ou jamais existé)' });
        res.json(job);
    });

    /**
     * @openapi
     * /api/v1/ai/transcribe:
     *   post:
     *     tags: [Proxy APIs (External)]
     *     summary: Transcrit un fichier audio via l'IA locale Faster-Whisper (STT)
     *     description: >
     *       Relaie le fichier vers le service local Faster-Whisper (API compatible OpenAI
     *       /v1/audio/transcriptions). Accepte soit un envoi multipart/form-data avec le champ
     *       "file" (recommandé pour un fichier), soit un JSON avec le contenu audio encodé en
     *       base64 dans "audio". Options : "language" (code ISO, ex. "fr"), "prompt" (contexte
     *       pour guider la transcription) et "model".
     *     security: [{ ApiKeyAuth: [] }]
     *     requestBody:
     *       required: true
     *       content:
     *         multipart/form-data:
     *           schema:
     *             type: object
     *             properties:
     *               file:
     *                 type: string
     *                 format: binary
     *               language:
     *                 type: string
     *               model:
     *                 type: string
     *               prompt:
     *                 type: string
     *         application/json:
     *           schema:
     *             type: object
     *             required: [audio]
     *             properties:
     *               audio:
     *                 type: string
     *                 description: "Contenu audio encodé en base64"
     *               filename:
     *                 type: string
     *                 example: "reunion.wav"
     *               language:
     *                 type: string
     *                 example: "fr"
     *               model:
     *                 type: string
     *                 example: "whisper-1"
     *               prompt:
     *                 type: string
     *     responses:
     *       200:
     *         description: Transcription réussie
     *       400:
     *         description: Fichier audio manquant
     *       503:
     *         description: Service de transcription indisponible ou désactivé
     */
    proxyRouter.post('/ai/transcribe', verifyApiKey, transcribeUpload.single('file'), async (req, res) => {
        const file = req.file;
        const audio = file ? file.buffer : (req.body?.audio || req.body?.file_base64);
        if (!audio) {
            return res.status(400).json({ error: 'Fichier audio requis (champ multipart "file" ou JSON "audio" en base64)' });
        }
        try {
            const result = await app.locals.transcribeAudio(audio, {
                filename: file?.originalname || req.body?.filename || 'audio.wav',
                language: req.body?.language || null,
                prompt: req.body?.prompt || null,
                model: req.body?.model || 'whisper-1'
            });
            console.log(`[PROXY AI] Transcription for ${req.externalApp.name}: ${result.text.length} caractère(s)`);
            res.json({ status: 'success', provider: 'whisper', provider_label: 'Faster-Whisper STT (local)', text: result.text });
        } catch (error) {
            res.status(503).json({ error: error.message });
        }
    });

    // --- Admin APIs for External Apps ---
    // Catalogue des permissions (service, libellé, lecture/écriture) pour les écrans.
    adminRouter.get('/permissions', authenticateAdmin, (req, res) => {
        res.json(require('../permissions').PERMISSIONS);
    });

    // Jamais de clé ni d'empreinte renvoyée : préfixe et 4 derniers caractères seulement
    adminRouter.get('/apps', authenticateAdmin, async (req, res) => {
        const apps = await db.all(`SELECT ${keyPolicy.PUBLIC_COLUMNS} FROM external_apps`);
        res.json(apps);
    });

    // Création : la clé est renvoyée UNE SEULE FOIS ; seule son empreinte est conservée.
    adminRouter.post('/apps', authenticateAdmin, async (req, res) => {
        const { name, authorized_routes } = req.body;
        if (!String(name || '').trim()) return res.status(400).json({ error: 'Nom obligatoire' });
        const { fields, errors } = keyPolicy.cleanKeyFields(req.body, { creating: true });
        if (errors.length) return res.status(400).json({ error: errors.join(' ; ') });
        const apiKey = keyPolicy.generateKey(fields.environment);
        const routesJson = JSON.stringify(Array.isArray(authorized_routes) ? authorized_routes : []);
        try {
            const cols = ['name', 'key_hash', 'key_prefix', 'key_last4', 'authorized_routes', 'created_at', ...Object.keys(fields)];
            const vals = [String(name).trim(), keyPolicy.hashKey(apiKey), apiKey.slice(0, 13), apiKey.slice(-4), routesJson, new Date().toISOString().slice(0, 19).replace('T', ' '), ...Object.values(fields)];
            const r = await db.run(`INSERT INTO external_apps (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals);
            res.status(201).json({ id: r.lastID, name, api_key: apiKey, expires_at: fields.expires_at || null });
            notifyKeyChange(app, db, { action: 'Nouvelle clé API', keyName: name, req, before: [], after: routesJson, keyRow: fields,
                details: [`Environnement : ${fields.environment === 'test' ? 'test' : 'production'}`, `Responsable : ${fields.owner} <${fields.owner_email}>`, ...(fields.expires_at ? [`Expire le ${fields.expires_at} UTC`] : [])] });
        } catch (e) {
            res.status(400).json({ error: e.message });
        }
    });

    adminRouter.put('/apps/:id', authenticateAdmin, async (req, res) => {
        const { name, authorized_routes } = req.body;
        const { fields, errors } = keyPolicy.cleanKeyFields(req.body);
        if (errors.length) return res.status(400).json({ error: errors.join(' ; ') });
        try {
            const prev = await db.get(`SELECT ${keyPolicy.PUBLIC_COLUMNS} FROM external_apps WHERE id = ?`, [req.params.id]);
            if (!prev) return res.status(404).json({ error: 'App not found' });
            const newName = String(name ?? prev.name).trim() || prev.name;
            const routesJson = Array.isArray(authorized_routes) ? JSON.stringify(authorized_routes) : prev.authorized_routes;
            const sets = ['name = ?', 'authorized_routes = ?', ...Object.keys(fields).map(k => `${k} = ?`)];
            await db.run(`UPDATE external_apps SET ${sets.join(', ')} WHERE id = ?`, [newName, routesJson, ...Object.values(fields), req.params.id]);
            res.json({ success: true });
            const changed = Object.entries(fields).filter(([k, v]) => (prev[k] ?? null) !== (v ?? null));
            const LBL = { owner: 'Responsable', owner_email: 'Mail du responsable', tech_contact: 'Contact technique', tech_email: 'Mail technique', description: 'Description', environment: 'Environnement', expires_at: 'Expiration', allowed_ips: 'Adresses IP autorisées', rate_per_min: 'Appels / minute', quota_daily: 'Appels / jour', sms_daily_max: 'SMS / jour', sms_allowed_numbers: 'Numéros SMS autorisés' };
            if (prev.name !== newName || prev.authorized_routes !== routesJson || changed.length) {
                notifyKeyChange(app, db, { action: 'Clé API modifiée', keyName: newName, req, before: prev.authorized_routes, after: routesJson, keyRow: { ...prev, ...fields },
                    details: [...(prev.name !== newName ? [`Renommée : « ${prev.name} » → « ${newName} »`] : []),
                        ...changed.map(([k, v]) => `${LBL[k] || k} : ${prev[k] ?? '—'} → ${v ?? '—'}`)] });
            }
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Renouvellement : nouvelle clé (affichée une fois) ; l'ancienne reste valable pendant le délai de grâce.
    adminRouter.post('/apps/:id/rotate', authenticateAdmin, async (req, res) => {
        const prev = await db.get('SELECT id, name, environment, key_hash, owner_email, tech_email FROM external_apps WHERE id = ?', [req.params.id]);
        if (!prev) return res.status(404).json({ error: 'App not found' });
        const grace = Math.min(Math.max(parseInt(req.body?.grace_hours ?? 48, 10) || 0, 0), 24 * 30);
        const apiKey = keyPolicy.generateKey(prev.environment);
        const oldExpires = grace ? new Date(Date.now() + grace * 3600000).toISOString().slice(0, 19).replace('T', ' ') : null;
        await db.run(`UPDATE external_apps SET key_hash = ?, key_prefix = ?, key_last4 = ?, old_key_hash = ?, old_key_expires = ?, rotated_at = datetime('now') WHERE id = ?`,
            [keyPolicy.hashKey(apiKey), apiKey.slice(0, 13), apiKey.slice(-4), grace ? prev.key_hash : null, oldExpires, prev.id]);
        res.json({ id: prev.id, name: prev.name, api_key: apiKey, old_key_expires: oldExpires });
        notifyKeyChange(app, db, { action: 'Clé API renouvelée', keyName: prev.name, req, keyRow: prev,
            details: [grace ? `L'ancienne clé reste valable ${grace} h (jusqu'au ${oldExpires} UTC).` : 'L\'ancienne clé est révoquée immédiatement.'] });
    });

    adminRouter.put('/apps/:id/toggle', authenticateAdmin, async (req, res) => {
        try {
            const current = await db.get('SELECT is_active, name FROM external_apps WHERE id = ?', [req.params.id]);
            if (!current) return res.status(404).json({ error: 'App not found' });
            
            const newState = current.is_active === 1 ? 0 : 1;
            // Réactivation : nouvelle période avant la désactivation automatique pour inactivité
            await db.run(newState
                ? "UPDATE external_apps SET is_active = 1, activated_at = datetime('now'), disabled_at = NULL, disabled_reason = NULL WHERE id = ?"
                : "UPDATE external_apps SET is_active = 0, disabled_at = datetime('now'), disabled_reason = 'Désactivée par un administrateur' WHERE id = ?", [req.params.id]);
            res.json({ id: req.params.id, is_active: newState });
            notifyKeyChange(app, db, { action: newState ? 'Clé API réactivée' : 'Clé API désactivée', keyName: current.name, req, sensitive: !!newState });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // Ce qu'emporterait la suppression d'une clé : journaux et sous-clés API Nova
    adminRouter.get('/apps/:id/delete-preview', authenticateAdmin, async (req, res) => {
        const id = req.params.id;
        const [logs, daily, nova] = await Promise.all([
            db.get('SELECT COUNT(*) n, MIN(timestamp) first, MAX(timestamp) last FROM proxy_logs WHERE app_id = ?', [id]),
            db.get('SELECT COUNT(*) n, COALESCE(SUM(total), 0) calls FROM proxy_logs_daily WHERE app_id = ?', [id]),
            db.all("SELECT nova_api, environnement FROM nova_keys WHERE app_id = ? AND status <> 'revoked'", [id]).catch(() => []),
        ]);
        res.json({ logs: logs.n, first: logs.first, last: logs.last, daily_rows: daily.n, daily_calls: daily.calls, nova_keys: nova });
    });

    // Suppression d'une clé. ?purge_logs=1 : supprime aussi ses journaux (détaillés et agrégés) ; sinon ils restent consultables.
    // Les sous-clés API Nova de la clé sont toujours révoquées (sans clé APM, elles ne servent plus à rien).
    adminRouter.delete('/apps/:id', authenticateAdmin, async (req, res) => {
        const prev = await db.get('SELECT id, name, authorized_routes FROM external_apps WHERE id = ?', [req.params.id]);
        if (!prev) return res.status(404).json({ error: 'App not found' });
        const purge = ['1', 'true', 'yes'].includes(String(req.query.purge_logs || '').toLowerCase());
        let nova = { revoked: 0, total: 0, errors: [] };
        if (app.locals.novaRevokeForApp) nova = await app.locals.novaRevokeForApp(prev.id).catch(e => ({ revoked: 0, total: 0, errors: [e.message] }));
        let purged = 0;
        if (purge) {
            purged = (await db.run('DELETE FROM proxy_logs WHERE app_id = ?', [prev.id])).changes;
            purged += (await db.run('DELETE FROM proxy_logs_daily WHERE app_id = ?', [prev.id])).changes;
        }
        await db.run('DELETE FROM external_apps WHERE id = ?', [prev.id]);
        res.json({ message: 'App deleted', logs_purged: purged, nova });
        notifyKeyChange(app, db, { action: 'Clé API supprimée', keyName: prev.name, req, details: [
            'La clé ne permet plus aucun appel.',
            purge ? `Journaux supprimés : ${purged} ligne(s).` : 'Journaux conservés.',
            ...(nova.total ? [`Sous-clés API Nova révoquées : ${nova.revoked}/${nova.total}${nova.errors.length ? ' (échecs : ' + nova.errors.join(' ; ') + ')' : ''}`] : []),
        ] });
    });

    adminRouter.get('/apps/:id/logs', authenticateAdmin, async (req, res) => {
        const logs = await db.all(
            'SELECT * FROM proxy_logs WHERE app_id = ? ORDER BY id DESC LIMIT 100',
            [req.params.id]
        );
        res.json(logs);
    });

    adminRouter.get('/logs', authenticateAdmin, async (req, res) => {
        const { app_id, status, limit, offset, search, start_date, end_date } = req.query;
        let query = `
            SELECT pl.*, ea.name as app_name 
            FROM proxy_logs pl
            LEFT JOIN external_apps ea ON pl.app_id = ea.id
            WHERE 1=1
        `;
        const params = [];

        if (app_id && app_id !== 'all') {
            query += ' AND pl.app_id = ?';
            params.push(app_id);
        }
        if (status === 'error') {
            query += ' AND pl.status >= 400';
        } else if (status === 'success') {
            query += ' AND pl.status < 400';
        }
        if (search) {
            query += ' AND (pl.endpoint LIKE ? OR pl.payload LIKE ? OR pl.response_payload LIKE ? OR ea.name LIKE ?)';
            params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
        }
        if (start_date) {
            // datetime() seulement sur le paramètre (« 2026-12-01T10:00 » →
            // « 2026-12-01 10:00:00 ») : appliqué à la colonne, il empêchait l'index.
            query += ' AND pl.timestamp >= datetime(?)';
            params.push(start_date);
        }
        if (end_date) {
            query += ' AND pl.timestamp <= datetime(?)';
            params.push(end_date);
        }

        try {
            // Comptage sur les seuls id : évite de faire lire payload/response_payload.
            const countQuery = query.replace('SELECT pl.*, ea.name as app_name', 'SELECT pl.id');
            const count = await db.get(`SELECT COUNT(*) as total FROM (${countQuery})`, params);
            
            // Tri par id (croissant avec le temps, indexé par la clé primaire) : le tri
            // par timestamp sans index relisait toute la table (~18 s en prod).
            query += ' ORDER BY pl.id DESC LIMIT ? OFFSET ?';
            params.push(parseInt(limit) || 50, parseInt(offset) || 0);

            const logs = await db.all(query, params);
            res.json({ 
                total: count ? count.total : 0, 
                logs: logs || [] 
            });
        } catch (error) {
            console.error('[LOGS API] Error:', error.message);
            res.status(500).json({ error: error.message });
        }
    });

    // --- Security Settings API ---
    adminRouter.get('/settings', authenticateAdmin, async (req, res) => {
        const settings = await db.get('SELECT * FROM security_settings WHERE id = 1');
        res.json(settings || { trust_proxies_enabled: 0 });
    });

    adminRouter.put('/settings', authenticateAdmin, async (req, res) => {
        const { trust_proxies_enabled } = req.body;
        await db.run('UPDATE security_settings SET trust_proxies_enabled = ? WHERE id = 1', [trust_proxies_enabled ? 1 : 0]);
        res.json({ trust_proxies_enabled: trust_proxies_enabled ? 1 : 0 });
    });

    adminRouter.get('/trusted-ips', authenticateAdmin, async (req, res) => {
        const ips = await db.all('SELECT * FROM trusted_ips ORDER BY created_at DESC');
        res.json(ips);
    });

    adminRouter.post('/trusted-ips', authenticateAdmin, async (req, res) => {
        const { ip_address, description } = req.body;
        try {
            await db.run('INSERT INTO trusted_ips (ip_address, description) VALUES (?, ?)', [ip_address, description]);
            const newIp = await db.get('SELECT * FROM trusted_ips WHERE ip_address = ?', [ip_address]);
            res.status(201).json(newIp);
        } catch (e) {
            res.status(400).json({ error: 'IP Address already exists or invalid format' });
        }
    });

    adminRouter.delete('/trusted-ips/:id', authenticateAdmin, async (req, res) => {
        await db.run('DELETE FROM trusted_ips WHERE id = ?', [req.params.id]);
        res.json({ message: 'IP removed' });
    });

    app.use('/api/v1', proxyRouter);
    app.use('/api/admin/external', adminRouter);

    // Exposés pour les modules qui ajoutent des routes externes /api/v1 (ex. routes/nova.js,
    // routes/calendar.js) en bénéficiant du contrôle de clé et du journal des appels.
    app.locals.proxyRouter = proxyRouter;
    app.locals.verifyApiKey = verifyApiKey;
};
