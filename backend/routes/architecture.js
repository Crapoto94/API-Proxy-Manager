/**
 * Documentation technique vivante : dépendances de l'APM, flux entrants / sortants et matrice des flux.
 *
 * GET /api/admin/architecture?days=30
 *   - core          : composants de l'APM (frontend, backend, base)
 *   - dependencies  : systèmes appelés par l'APM, avec l'hôte RÉELLEMENT configuré (jamais de secret),
 *                     protocole, authentification, données échangées, droits exposés, appels sur la période
 *   - jobs          : tâches planifiées (flux sortants sans client)
 *   - clients       : clés API (applications) et volumes
 *   - matrix        : application × service (nombre d'appels sur la période, dont écritures et erreurs)
 *
 * Tout est calculé à la demande (cache 5 min) : la documentation suit la configuration et l'usage réels.
 */
const { PERMISSIONS, permissionForLoggedEndpoint, isControlEndpoint } = require('../permissions');

const PERM = Object.fromEntries(PERMISSIONS.map(p => [p.id, p]));
const hostOf = (u) => { try { const x = new URL(u); return x.host; } catch { return u || null; } };

// Descriptif statique des dépendances ; l'hôte et l'état viennent de la configuration.
const DEPENDENCIES = [
    { id: 'ad', name: 'Active Directory', category: 'Identité', service: 'Active Directory', protocol: 'LDAP / LDAPS (389 / 636)', auth: 'Compte de service (bind DN)', data: 'Annuaire des agents, groupes, authentification des utilisateurs des applications', direction: 'APM → AD (lecture)', criticity: 'haute' },
    { id: 'azure', name: 'Azure AD / Entra ID', category: 'Identité', service: 'Azure AD', protocol: 'HTTPS 443 (Microsoft Graph)', auth: 'OAuth2 client credentials (application Entra)', data: 'Comptes et groupes cloud', direction: 'APM → Microsoft (lecture)', criticity: 'moyenne', fixedHosts: ['login.microsoftonline.com', 'graph.microsoft.com'] },
    { id: 'o365', name: 'Office 365 (Exchange Online)', category: 'Messagerie', service: 'Office 365', protocol: 'HTTPS 443 (Microsoft Graph)', auth: 'OAuth2 client credentials (application Entra)', data: 'Boîte aux lettres partagée, agendas (lecture / écriture selon les droits de la clé)', direction: 'APM ↔ Microsoft', criticity: 'moyenne', fixedHosts: ['login.microsoftonline.com', 'graph.microsoft.com'] },
    { id: 'smtp', name: 'Relais SMTP / Brevo', category: 'Messagerie', service: 'SMTP Mail', protocol: 'SMTP 587 (STARTTLS) ou HTTPS (API Brevo)', auth: 'Compte SMTP ou clé API Brevo', data: 'Mails envoyés pour les applications, alertes de l\'APM aux administrateurs', direction: 'APM → relais (envoi)', criticity: 'haute' },
    { id: 'frizbi', name: 'Frizbi (SMS)', category: 'Messagerie', service: 'Frizbi SMS', protocol: 'HTTPS 443', auth: 'OAuth2 (client id / secret)', data: 'SMS envoyés (numéro, texte), statuts de remise', direction: 'APM → Frizbi', criticity: 'moyenne' },
    { id: 'nova', name: 'API Nova (proxy Oracle)', category: 'Données métier', service: 'API Nova', protocol: 'HTTP (réseau interne)', auth: 'Jeton de service (administration) + sous-clé par application (données)', data: 'Finances (Sedit GF), RH (Sedit RH), patrimoine (Astech), Arpège, OpenSub : lecture, écritures limitées', direction: 'APM ↔ API Nova', criticity: 'haute' },
    { id: 'dsihub', name: 'DSIHUB (AppDSI)', category: 'Données métier', service: 'DSIHUB', protocol: 'HTTP (réseau interne)', auth: 'Clé API du DSIHUB détenue par l\'APM (lecture seule), droit par service sur chaque clé APM', data: 'Tickets, parc, télécom, contrats, projets, finances, RH… : lecture seule, service par service', direction: 'APM → DSIHUB (lecture)', criticity: 'moyenne' },
    { id: 'oracle', name: 'Oracle (accès direct, obsolète)', category: 'Données métier', service: 'Oracle (direct, obsolète)', protocol: 'Oracle Net (1521)', auth: 'Compte Oracle', data: 'Requêtes SQL et synchronisations (remplacé par API Nova)', direction: 'APM → Oracle', criticity: 'basse' },
    { id: 'sophos', name: 'Sophos Central', category: 'Sécurité', service: 'Sophos Central', protocol: 'HTTPS 443', auth: 'OAuth2 client credentials', data: 'Quarantaine antispam, requêtes XDR', direction: 'APM ↔ Sophos', criticity: 'moyenne', fixedHosts: ['id.sophos.com', 'api.central.sophos.com'] },
    { id: 'glpi', name: 'GLPI', category: 'Assistance', service: 'GLPI', protocol: 'HTTPS (API REST)', auth: 'App token + user token', data: 'Tickets et statistiques (retiré du catalogue des droits)', direction: 'APM → GLPI (lecture)', criticity: 'basse' },
    { id: 'vllm', name: 'IA locale vLLM', category: 'Intelligence artificielle', service: 'Intelligence Artificielle', protocol: 'HTTP (API OpenAI compatible)', auth: 'Réseau interne', data: 'Prompts et réponses des applications (données restant sur site)', direction: 'APM → serveur IA', criticity: 'moyenne' },
    { id: 'whisper', name: 'Transcription Faster-Whisper', category: 'Intelligence artificielle', service: 'Intelligence Artificielle', protocol: 'HTTP', auth: 'Réseau interne', data: 'Fichiers audio à transcrire', direction: 'APM → serveur IA', criticity: 'basse' },
    { id: 'ollama', name: 'Ollama', category: 'Intelligence artificielle', service: 'Intelligence Artificielle', protocol: 'HTTP', auth: 'Réseau interne', data: 'Prompts et réponses', direction: 'APM → serveur IA', criticity: 'basse' },
    { id: 'groq', name: 'Groq (cloud)', category: 'Intelligence artificielle', service: 'Intelligence Artificielle', protocol: 'HTTPS 443', auth: 'Clé API', data: 'Prompts et réponses (données sortant du SI)', direction: 'APM → cloud', criticity: 'basse', fixedHosts: ['api.groq.com'] },
    { id: 'nvidia', name: 'NVIDIA NIM (cloud)', category: 'Intelligence artificielle', service: 'Intelligence Artificielle', protocol: 'HTTPS 443', auth: 'Clé API', data: 'Prompts et réponses (données sortant du SI)', direction: 'APM → cloud', criticity: 'basse', fixedHosts: ['integrate.api.nvidia.com'] },
    { id: 'gouv', name: 'API publiques de l\'État', category: 'Référentiels publics', service: 'Calendrier', protocol: 'HTTPS 443', auth: 'Aucune (données ouvertes)', data: 'Jours fériés (calendrier.api.gouv.fr), vacances scolaires (data.education.gouv.fr)', direction: 'APM → Internet (lecture, 1 fois par jour)', criticity: 'basse', fixedHosts: ['calendrier.api.gouv.fr', 'data.education.gouv.fr'] },
];

module.exports = function registerArchitecture(app, db, authenticateAdmin) {
    const get = (sql, p = []) => db.get(sql, p).catch(() => null);
    const all = (sql, p = []) => db.all(sql, p).catch(() => []);
    let cache = { key: null, at: 0, data: null };

    async function configured() {
        const [ad, az, o365, mail, fz, ora, so, glpi, ai, novaApis, nova, dsihub] = await Promise.all([
            get('SELECT host, port, is_enabled FROM ad_settings WHERE id = 1'),
            get('SELECT tenant_id, is_enabled FROM azure_ad_settings WHERE id = 1'),
            get('SELECT mailbox, is_enabled FROM o365_settings WHERE id = 1'),
            get('SELECT smtp_host, smtp_port, use_api, api_url, global_enable FROM mail_settings WHERE id = 1'),
            get('SELECT api_url, is_enabled FROM frizbi_settings WHERE id = 1'),
            all('SELECT type, host, port, service_name, is_enabled FROM oracle_settings'),
            get('SELECT data_region, is_enabled FROM sophos_settings WHERE id = 1'),
            get('SELECT url, is_enabled FROM glpi_settings WHERE id = 1'),
            get('SELECT ollama_url, ollama_enabled, vllm_url, vllm_enabled, whisper_url, whisper_enabled, groq_api_key IS NOT NULL AND groq_api_key <> \'\' groq, nvidia_api_key IS NOT NULL AND nvidia_api_key <> \'\' nvidia FROM ai_settings WHERE id = 1'),
            all('SELECT id, name, base_url, is_enabled FROM nova_apis ORDER BY sort, id'),
            get('SELECT is_enabled, service_token_enc IS NOT NULL tok FROM nova_settings WHERE id = 1'),
            get('SELECT is_enabled, base_url, api_key_enc IS NOT NULL k FROM dsihub_settings WHERE id = 1'),
        ]);
        return {
            ad: { hosts: ad?.host ? [`${ad.host}:${ad.port || 389}`] : [], enabled: !!ad?.is_enabled },
            azure: { hosts: [], enabled: !!az?.is_enabled, note: az?.tenant_id ? 'tenant configuré' : null },
            o365: { hosts: [], enabled: !!o365?.is_enabled, note: o365?.mailbox ? `boîte ${o365.mailbox}` : null },
            smtp: { hosts: mail?.use_api ? [hostOf(mail.api_url || 'https://api.brevo.com')] : (mail?.smtp_host ? [`${mail.smtp_host}:${mail.smtp_port}`] : []), enabled: !!mail?.global_enable, note: mail?.use_api ? 'mode API Brevo' : 'mode SMTP' },
            frizbi: { hosts: fz?.api_url ? [hostOf(fz.api_url)] : [], enabled: !!fz?.is_enabled },
            nova: { hosts: novaApis.filter(a => a.is_enabled).map(a => `${hostOf(a.base_url)} (${a.name})`), enabled: !!nova?.is_enabled, note: nova?.tok ? 'jeton de service configuré' : 'jeton de service absent' },
            dsihub: { hosts: dsihub?.base_url ? [hostOf(dsihub.base_url)] : [], enabled: !!dsihub?.is_enabled, note: dsihub?.k ? 'clé du DSIHUB configurée' : 'clé du DSIHUB absente' },
            oracle: { hosts: ora.map(o => `${o.host}:${o.port || 1521}/${o.service_name || ''} (${o.type})`), enabled: ora.some(o => o.is_enabled) },
            sophos: { hosts: [], enabled: !!so?.is_enabled, note: so?.data_region ? `région ${so.data_region}` : null },
            glpi: { hosts: glpi?.url ? [hostOf(glpi.url)] : [], enabled: !!glpi?.is_enabled },
            vllm: { hosts: ai?.vllm_url ? [hostOf(ai.vllm_url)] : [], enabled: !!ai?.vllm_enabled },
            whisper: { hosts: ai?.whisper_url ? [hostOf(ai.whisper_url)] : [], enabled: !!ai?.whisper_enabled },
            ollama: { hosts: ai?.ollama_url ? [hostOf(ai.ollama_url)] : [], enabled: !!ai?.ollama_enabled },
            groq: { hosts: [], enabled: !!ai?.groq },
            nvidia: { hosts: [], enabled: !!ai?.nvidia },
            gouv: { hosts: [], enabled: true },
        };
    }

    async function build(days) {
        const since = `-${days} days`;
        const [conf, apps, rows] = await Promise.all([
            configured(),
            all('SELECT id, name, is_active, authorized_routes FROM external_apps ORDER BY name'),
            all(`SELECT app_id, method, endpoint, COUNT(*) n, SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) err
                 FROM proxy_logs WHERE timestamp >= datetime('now', ?) AND app_id IS NOT NULL
                 GROUP BY app_id, method, endpoint`, [since]),
        ]);

        // Matrice application × service. Les appels de contrôle (liste des modèles IA, suivi d'avancement
        // d'une requête asynchrone) ne sont pas de vrais usages : ils sont exclus des flux et comptés à part.
        const cells = {}; const byService = {}; const byApp = {}; const controlByService = {};
        for (const r of rows) {
            if (isControlEndpoint(r.endpoint)) {
                const ps = PERM[permissionForLoggedEndpoint(r.method, r.endpoint)]?.service || 'Autre';
                controlByService[ps] = (controlByService[ps] || 0) + r.n;
                continue;
            }
            const permId = permissionForLoggedEndpoint(r.method, r.endpoint);
            const p = PERM[permId];
            const service = p?.service || (permId === 'glpi_read' ? 'GLPI' : 'Autre');
            const k = `${r.app_id}|${service}`;
            const c = cells[k] || (cells[k] = { app_id: r.app_id, service, calls: 0, writes: 0, errors: 0 });
            c.calls += r.n; c.errors += r.err || 0; if (p?.access === 'write') c.writes += r.n;
            byService[service] = (byService[service] || 0) + r.n;
            byApp[r.app_id] = (byApp[r.app_id] || 0) + r.n;
        }

        const services = [...new Set([...PERMISSIONS.map(p => p.service), ...Object.keys(byService)])];
        const permsByService = {};
        for (const p of PERMISSIONS) (permsByService[p.service] = permsByService[p.service] || []).push({ id: p.id, label: p.label, access: p.access });

        // IA : chaque vrai appel est attribué au fournisseur qui a répondu (champ « provider » de la réponse
        // journalisée) ; à défaut (requête asynchrone), au fournisseur du modèle demandé, sinon du modèle par défaut.
        // La transcription va à Faster-Whisper. Sans cela, chaque fournisseur affichait le total du service IA.
        const aiByProvider = {};
        try {
            const [models, settings, aiRows] = await Promise.all([
                all('SELECT id, provider, name, model FROM ai_models'),
                get('SELECT default_model_id FROM ai_settings WHERE id = 1'),
                all(`SELECT endpoint, substr(response_payload, 1, 300) r, substr(payload, 1, 2000) p FROM proxy_logs
                     WHERE timestamp >= datetime('now', ?) AND app_id IS NOT NULL AND endpoint LIKE '/api/v1/ai/%'
                       AND endpoint NOT LIKE '/api/v1/ai/models%' AND endpoint NOT LIKE '/api/v1/ai/query-progress%'`, [since]),
            ]);
            const byModel = {};
            for (const m of models) for (const k of [m.id, m.name, m.model]) if (k != null) byModel[String(k)] = m.provider;
            const def = models.find(m => m.id === settings?.default_model_id)?.provider || null;
            for (const r of aiRows) {
                let prov = null;
                if (String(r.endpoint).startsWith('/api/v1/ai/transcribe')) prov = 'whisper';
                else {
                    prov = (/"provider"\s*:\s*"([^"]+)"/.exec(r.r || '') || [])[1] || null;
                    if (!prov) { const m = (/"model"\s*:\s*"?([^",}]+)"?/.exec(r.p || '') || [])[1]; prov = (m && byModel[m.trim()]) || def; }
                }
                const k = prov || 'inconnu';
                aiByProvider[k] = (aiByProvider[k] || 0) + 1;
            }
        } catch (e) { console.error('[ARCHITECTURE] Attribution des appels IA :', e.message); }

        const dependencies = DEPENDENCIES.map(d => ({
            ...d,
            hosts: [...(conf[d.id]?.hosts || []), ...(d.fixedHosts || [])],
            enabled: conf[d.id]?.enabled ?? false,
            note: conf[d.id]?.note || null,
            permissions: permsByService[d.service] || [],
            calls: d.service === 'Intelligence Artificielle' ? (aiByProvider[d.id] || 0) : (byService[d.service] || 0),
            control_calls: controlByService[d.service] || 0,
        }));

        return {
            generated_at: new Date().toISOString(),
            days,
            core: [
                { id: 'frontend', name: 'Console d\'administration', tech: 'React + Vite, servi par nginx', port: '8000 → 80 (conteneur apm-frontend)', role: 'Interface des administrateurs (session de 10 h, double authentification facultative)' },
                { id: 'backend', name: 'Backend APM', tech: 'Node.js / Express 5', port: '8001 (conteneur apm-backend)', role: 'API /api/v1 des applications (clé X-API-KEY), API /api/admin de la console' },
                { id: 'db', name: 'Base SQLite', tech: 'Fichier database.sqlite monté dans le conteneur', port: '—', role: 'Configuration, clés, journaux (30 j détaillés, 1 an agrégés), secrets chiffrés (AES-256-GCM)' },
            ],
            inbound: [
                { from: 'Applications de la Ville', to: 'Backend APM', protocol: 'HTTP(S) /api/v1/…', auth: 'Clé API (en-tête X-API-KEY), droits par service', data: 'Requêtes métier relayées vers les dépendances' },
                { from: 'Administrateurs', to: 'Console', protocol: 'HTTP(S) navigateur', auth: 'Compte local ou AD + JWT', data: 'Paramétrage, clés, journaux' },
            ],
            jobs: [
                { name: 'Maintenance des journaux', when: '2 min après le démarrage puis toutes les 24 h', target: 'Base SQLite', detail: 'Détail conservé 30 j, agrégation journalière, purge au-delà d\'un an' },
                { name: 'Contrôle des modèles IA', when: 'Au démarrage puis toutes les heures', target: 'Serveurs IA', detail: 'Test rapide de chaque modèle configuré' },
                { name: 'Synchronisation du calendrier', when: 'Au démarrage puis toutes les 24 h', target: 'API publiques de l\'État', detail: 'Jours fériés (4 ans) et vacances scolaires de l\'académie' },
                { name: 'État des API Nova', when: 'À la demande (cache 60 s)', target: 'API Nova', detail: '/api/status de chaque API' },
            ],
            dependencies,
            services,
            clients: apps.map(a => ({ id: a.id, name: a.name, active: !!a.is_active, all_access: String(a.authorized_routes || '').includes('"*"'), calls: byApp[a.id] || 0 }))
                .sort((x, y) => y.calls - x.calls || x.name.localeCompare(y.name)),
            matrix: Object.values(cells),
        };
    }

    app.get('/api/admin/architecture', authenticateAdmin, async (req, res) => {
        const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
        const now = Date.now();
        if (cache.key !== days || now - cache.at > 5 * 60000 || req.query.refresh) cache = { key: days, at: now, data: await build(days) };
        res.json(cache.data);
    });
};
