/**
 * Catalogue des permissions accordables aux applications externes (clés d'API) et
 * correspondance route → permission. Source unique utilisée par :
 *   - le contrôle d'accès des routes /api/v1 (verifyApiKey, routes/proxy.js) ;
 *   - les statistiques d'usage (routes/usage.js), qui rapprochent les appels réels des
 *     permissions accordées pour repérer celles qui ne servent pas.
 */
const sophos = require('./routes/sophos');

const PERMISSIONS = [
    { id: 'sms_send', label: 'Envoi SMS (Frizbi)', service: 'Frizbi SMS' },
    { id: 'mail_send', label: 'Envoi Mail (SMTP)', service: 'SMTP Mail' },
    { id: 'ad_search', label: 'Recherche AD', service: 'Active Directory' },
    { id: 'ad_read', label: 'Fiche utilisateur AD', service: 'Active Directory' },
    { id: 'ad_auth', label: 'Authentification AD', service: 'Active Directory' },
    { id: 'azure_search', label: 'Recherche Azure AD', service: 'Azure AD' },
    { id: 'azure_read', label: 'Fiche utilisateur Azure AD', service: 'Azure AD' },
    { id: 'oracle_query', label: 'Requêtes Oracle', service: 'Oracle' },
    { id: 'oracle_sync', label: 'Synchro Oracle', service: 'Oracle' },
    { id: 'o365_read', label: 'Lecture O365', service: 'Office 365' },
    { id: 'o365_manage', label: 'Gestion des messages O365', service: 'Office 365' },
    { id: 'o365_harvest', label: 'Moissonnage O365', service: 'Office 365' },
    { id: 'o365_calendar', label: 'Agenda O365 (événements)', service: 'Office 365' },
    { id: 'glpi_read', label: 'Stats GLPI', service: 'GLPI' },
    { id: 'sophos_read', label: 'Sophos : consultation', service: 'Sophos Central' },
    { id: 'sophos_quarantine', label: 'Sophos : libérer / supprimer / clawback', service: 'Sophos Central' },
    { id: 'sophos_admin', label: 'Sophos : boîtes et S/MIME (écriture)', service: 'Sophos Central' },
    { id: 'sophos_xdr', label: 'Sophos : requêtes XDR', service: 'Sophos Central' },
    { id: 'ai_read', label: 'Liste modèles IA', service: 'Intelligence Artificielle' },
    { id: 'ai_query', label: 'Interrogation IA', service: 'Intelligence Artificielle' },
    { id: 'ai_transcribe', label: 'Transcription audio IA', service: 'Intelligence Artificielle' },
];

/**
 * Permission exigée par une route externe. `path` est relatif au routeur /api/v1
 * (ex. « /ad/authenticate ») ; null = route sans permission particulière.
 */
function permissionForRequest(method, path) {
    if (path.startsWith('/sms/')) return 'sms_send';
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
    if (path.startsWith('/o365/calendar')) return 'o365_calendar';
    if (path.startsWith('/glpi/')) return 'glpi_read';
    if (path.startsWith('/ai/query')) return 'ai_query';
    if (path.startsWith('/ai/transcribe')) return 'ai_transcribe';
    if (path.startsWith('/ai/models')) return 'ai_read';
    if (path.startsWith('/sophos/')) return sophos.sophosPermission(method, path);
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

module.exports = { PERMISSIONS, permissionForRequest, permissionForLoggedEndpoint, isControlEndpoint };
