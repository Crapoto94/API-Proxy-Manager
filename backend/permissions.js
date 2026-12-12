/**
 * Catalogue des permissions accordables aux applications externes (clés d'API) et
 * correspondance route → permission. Source unique utilisée par :
 *   - le contrôle d'accès des routes /api/v1 (verifyApiKey, routes/proxy.js) ;
 *   - les statistiques d'usage (routes/usage.js), qui rapprochent les appels réels des
 *     permissions accordées pour repérer celles qui ne servent pas.
 */
const sophos = require('./routes/sophos');

/**
 * Services du DSIHUB (AppDSI) relayés par /api/v1/dsihub/… : un droit de lecture par module.
 * Les segments reprennent la passerelle par clé API du DSIHUB (SEG_TO_SCOPE de
 * backend/shared/middleware.js d'AppDSI) : /api/v1/dsihub/tickets/… → /api/tickets/… côté DSIHUB,
 * accordé par le droit dsihub_tickets. Le préfixe « admin » est accepté (/dsihub/admin/rh/… → rh).
 * La supervision externe (supext) n'y figure pas : le DSIHUB la réserve à une clé de périmètre « supext ».
 */
const DSIHUB_SERVICES = [
    { scope: 'tickets', label: 'Tickets et résolution automatique', segments: ['tickets', 'auto-resolution'] },
    { scope: 'tasks', label: 'Tâches', segments: ['tasks'] },
    { scope: 'projets', label: 'Projets et revues de projets', segments: ['projets', 'revues'] },
    { scope: 'parc', label: 'Parc informatique', segments: ['parc'] },
    { scope: 'deploiements', label: 'Déploiements', segments: ['deploiements'] },
    { scope: 'stocks', label: 'Stocks', segments: ['stocks'] },
    { scope: 'consommables', label: 'Consommables', segments: ['consumable'] },
    { scope: 'copieurs', label: 'Copieurs', segments: ['copieurs'] },
    { scope: 'telecom', label: 'Télécom (lignes, factures)', segments: ['telecom'] },
    { scope: 'lignes_mobiles', label: 'Lignes mobiles', segments: ['lignes-mobiles'] },
    { scope: 'mobilite', label: 'Mobilité', segments: ['mobilite'] },
    { scope: 'reseau', label: 'Réseau', segments: ['network'] },
    { scope: 'infra', label: 'Infrastructure', segments: ['infra'] },
    { scope: 'certificates', label: 'Certificats', segments: ['certificates'] },
    { scope: 'contrats', label: 'Contrats', segments: ['contrats'] },
    { scope: 'finance', label: 'Finances (budget, tiers, contacts)', segments: ['budget', 'finance', 'tiers', 'contacts'] },
    { scope: 'rencontres', label: 'Rencontres budgétaires, directions et services', segments: ['rencontres-budgetaires', 'rencontres-reunions', 'directions-services', 'direction-emails'] },
    { scope: 'rh', label: 'Ressources humaines', segments: ['rh'] },
    { scope: 'ville', label: 'Référentiel Ville', segments: ['ville'] },
    { scope: 'documents', label: 'Documents et GED', segments: ['documents', 'ged', 'storage'] },
    { scope: 'calendrier', label: 'Calendrier DSI', segments: ['calendrier-dsi'] },
    { scope: 'notes', label: 'Notes', segments: ['notes'] },
    { scope: 'dashboard', label: 'Tableau de bord DSI', segments: ['dsi-dashboard'] },
    { scope: 'glpi', label: 'GLPI', segments: ['glpi'] },
    { scope: 'live', label: 'Live', segments: ['live'] },
    { scope: 'mail', label: 'Collecte de mails', segments: ['mail-collector'] },
    { scope: 'transcript', label: 'Transcriptions', segments: ['transcriptmanager'] },
    { scope: 'dxf', label: 'Plans (DXF)', segments: ['maps'] },
    { scope: 'oracle', label: 'Automatisations Oracle', segments: ['oracle-automation'] },
];
const DSIHUB_BY_SEGMENT = Object.fromEntries(DSIHUB_SERVICES.flatMap(s => s.segments.map(seg => [seg, s])));

/** Service DSIHUB visé par un chemin relayé (« /tickets/123 », « /admin/rh/agents ») ; null si inconnu. */
function dsihubServiceForPath(rest) {
    const parts = String(rest || '').split('?')[0].split('/').filter(Boolean);
    // Segments « . » / « .. » (même encodés) ou antislash refusés : sinon /tickets/../rh serait
    // autorisé au titre de « tickets » puis normalisé en /rh par le client HTTP.
    const dec = (x) => { try { return decodeURIComponent(x); } catch { return null; } };
    if (parts.some(x => { const d = dec(x); return d === null || d === '.' || d === '..' || /[\\/]/.test(d); })) return null;
    const seg = parts[0] === 'admin' ? parts[1] : parts[0];
    return DSIHUB_BY_SEGMENT[seg] || null;
}

// access : 'read' (consultation, aucune modification) ou 'write' (envoi, modification,
// suppression). Les écrans proposent la lecture par défaut et l'écriture en option.
const PERMISSIONS = [
    { id: 'sms_read', label: 'Suivi des SMS (statuts, réponses, documents)', service: 'Frizbi SMS', access: 'read' },
    { id: 'sms_send', label: 'Envoi et suppression de SMS', service: 'Frizbi SMS', access: 'write' },
    { id: 'mail_send', label: 'Envoi de mails', service: 'SMTP Mail', access: 'write' },
    { id: 'ad_search', label: "Recherche dans l'annuaire", service: 'Active Directory', access: 'read' },
    { id: 'ad_read', label: 'Fiche utilisateur', service: 'Active Directory', access: 'read' },
    { id: 'ad_auth', label: 'Vérification identifiant / mot de passe', service: 'Active Directory', access: 'read' },
    { id: 'azure_search', label: 'Recherche Azure AD', service: 'Azure AD', access: 'read' },
    { id: 'azure_read', label: 'Fiche utilisateur Azure AD', service: 'Azure AD', access: 'read' },
    { id: 'oracle_query', label: 'Requêtes SELECT (accès direct, obsolète)', service: 'Oracle (direct)', access: 'read' },
    { id: 'oracle_sync', label: 'Synchronisation (accès direct, obsolète)', service: 'Oracle (direct)', access: 'write' },
    { id: 'o365_read', label: 'Lecture des messages', service: 'Office 365', access: 'read' },
    { id: 'o365_manage', label: 'Modification / suppression de messages', service: 'Office 365', access: 'write' },
    { id: 'o365_harvest', label: 'Moissonnage de la boîte', service: 'Office 365', access: 'write' },
    { id: 'o365_calendar', label: "Lecture de l'agenda", service: 'Office 365', access: 'read' },
    { id: 'o365_calendar_write', label: "Création / suppression d'événements", service: 'Office 365', access: 'write' },
    { id: 'sophos_read', label: 'Consultation (quarantaine, délivrance)', service: 'Sophos Central', access: 'read' },
    { id: 'sophos_xdr', label: 'Requêtes XDR (historique des messages)', service: 'Sophos Central', access: 'read' },
    { id: 'sophos_quarantine', label: 'Libérer / supprimer / clawback', service: 'Sophos Central', access: 'write' },
    { id: 'sophos_admin', label: 'Boîtes et S/MIME', service: 'Sophos Central', access: 'write' },
    { id: 'ai_read', label: 'Liste des modèles', service: 'Intelligence Artificielle', access: 'read' },
    { id: 'ai_query', label: 'Interrogation (texte, documents)', service: 'Intelligence Artificielle', access: 'read' },
    { id: 'ai_transcribe', label: 'Transcription audio', service: 'Intelligence Artificielle', access: 'read' },
    { id: 'nova_access', label: 'Relais vers API Nova (droits fins portés par les sous-clés)', service: 'API Nova', access: 'read' },
    { id: 'calendar_read', label: 'Fériés, vacances, ouverture de la mairie', service: 'Calendrier', access: 'read' },
    ...DSIHUB_SERVICES.map(d => ({ id: `dsihub_${d.scope}`, label: d.label, service: 'DSIHUB', access: 'read' })),
];

/**
 * Permission exigée par une route externe. `path` est relatif au routeur /api/v1
 * (ex. « /ad/authenticate ») ; null = route sans permission particulière.
 */
function permissionForRequest(method, path) {
    // SMS : consultation (GET, et POST /sms/status qui ne fait que lire) / envoi et suppression
    if (path.startsWith('/sms/')) return (method === 'GET' || path.startsWith('/sms/status')) ? 'sms_read' : 'sms_send';
    if (path.startsWith('/mail/')) return 'mail_send';
    if (path.startsWith('/ad/search')) return 'ad_search';
    if (path.startsWith('/ad/user')) return 'ad_read';
    if (path.startsWith('/ad/authenticate')) return 'ad_auth';
    if (path.startsWith('/azure/search')) return 'azure_search';
    if (path.startsWith('/azure/user')) return 'azure_read';
    if (path.startsWith('/oracle/query')) return 'oracle_query';
    if (path.startsWith('/oracle/sync')) return 'oracle_sync';
    if (path.startsWith('/o365/messages')) return method === 'GET' ? 'o365_read' : 'o365_manage';
    if (path.startsWith('/o365/synced-messages')) return 'o365_read';
    if (path.startsWith('/o365/harvest')) return 'o365_harvest';
    if (path.startsWith('/o365/calendar')) return method === 'GET' ? 'o365_calendar' : 'o365_calendar_write';
    if (path.startsWith('/glpi/')) return 'glpi_read'; // retirée du catalogue (inutilisée) : accès total « * » seulement
    if (path.startsWith('/ai/query')) return 'ai_query';
    if (path.startsWith('/ai/transcribe')) return 'ai_transcribe';
    if (path.startsWith('/ai/models')) return 'ai_read';
    if (path.startsWith('/sophos/')) return sophos.sophosPermission(method, path);
    if (path.startsWith('/nova/')) return 'nova_access';
    if (path.startsWith('/calendar/')) return 'calendar_read';
    // Service inconnu : droit inexistant, donc refusé à toute clé qui n'a pas l'accès total.
    if (path.startsWith('/dsihub/')) { const d = dsihubServiceForPath(path.slice('/dsihub'.length)); return d ? `dsihub_${d.scope}` : 'dsihub_inconnu'; }
    return null;
}

/** Même chose à partir d'une URL journalisée (« /api/v1/ad/user?identifier=x »). */
function permissionForLoggedEndpoint(method, endpoint) {
    const path = String(endpoint || '').split('?')[0].replace(/^\/api\/v1/, '');
    return permissionForRequest(String(method || 'GET').toUpperCase(), path);
}

/**
 * Appels « de contrôle » : ils ne déclenchent aucun traitement métier (liste des modèles
 * IA, suivi de l'avancement d'une requête IA asynchrone). Comptés à part dans les
 * statistiques pour ne pas gonfler les volumes (ex. 11 000 appels /ai/models par mois
 * d'une appli qui vérifie la liste toutes les 4 minutes).
 */
function isControlEndpoint(endpoint) {
    const path = String(endpoint || '').split('?')[0].replace(/^\/api\/v1/, '');
    return path.startsWith('/ai/models') || path.startsWith('/ai/query-progress');
}

/**
 * Migration unique (déc. 2026) : sms_send et o365_calendar couvraient lecture ET écriture.
 * Ils sont scindés (sms_read / sms_send, o365_calendar / o365_calendar_write) ; pour ne
 * rien casser, les clés qui avaient l'ancienne permission reçoivent les deux.
 */
async function migratePermissions(db) {
    await db.exec('CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const flag = 'migration:permissions_rw_v1';
    if (await db.get('SELECT 1 FROM app_secrets WHERE name = ?', [flag])) return;
    const apps = await db.all('SELECT id, authorized_routes FROM external_apps');
    for (const a of apps) {
        let r; try { r = JSON.parse(a.authorized_routes || '["*"]'); } catch { continue; }
        if (!Array.isArray(r) || r.includes('*')) continue;
        const set = new Set(r);
        if (set.has('sms_send')) set.add('sms_read');
        if (set.has('o365_calendar')) set.add('o365_calendar_write');
        if (set.size !== r.length) await db.run('UPDATE external_apps SET authorized_routes = ? WHERE id = ?', [JSON.stringify([...set]), a.id]);
    }
    await db.run('INSERT INTO app_secrets (name, value) VALUES (?, ?)', [flag, new Date().toISOString()]);
    console.log('[PERMISSIONS] Migration lecture/écriture appliquée');
}

module.exports = { PERMISSIONS, DSIHUB_SERVICES, dsihubServiceForPath, permissionForRequest, permissionForLoggedEndpoint, isControlEndpoint, migratePermissions };
