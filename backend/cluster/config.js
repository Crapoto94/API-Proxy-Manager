/**
 * Paramètres du mode multi-backend (haute disponibilité), lus dans l'environnement.
 *
 *  NODE_ID                 identifiant de ce backend (défaut 'node1')
 *  NODE_NAME               nom affiché (défaut : celui de CLUSTER_NODES, sinon NODE_ID)
 *  CLUSTER_SECRET          secret partagé entre backends (en-tête X-Cluster-Token).
 *                          Absent → mode mono-nœud : aucun déclencheur, aucune boucle.
 *  CLUSTER_NODES           "id|nom|internal_url|public_url|console_path|priorité;..." (amorçage de cluster_nodes)
 *  CLUSTER_BOOTSTRAP_FROM  URL interne d'un pair : un nœud vide s'initialise par un instantané complet.
 *  PUBLIC_URL              URL publique de ce backend en mode mono-nœud (en-tête X-APM-Backends).
 */
const crypto = require('crypto');

const nodeId = () => String(process.env.NODE_ID || 'node1').trim() || 'node1';
const secret = () => process.env.CLUSTER_SECRET || '';
const enabled = () => !!secret();

/** Analyse CLUSTER_NODES ; lignes invalides ignorées. */
function parseNodes(str = process.env.CLUSTER_NODES || '') {
    return String(str).split(';').map(s => s.trim()).filter(Boolean).map(s => {
        const [id, name, internal_url, public_url, console_path, priority] = s.split('|').map(x => (x ?? '').trim());
        if (!id) return null;
        return {
            id, name: name || id,
            internal_url: (internal_url || '').replace(/\/+$/, ''),
            public_url: (public_url || '').replace(/\/+$/, ''),
            console_path: console_path || '',
            priority: Number.isFinite(parseInt(priority, 10)) ? parseInt(priority, 10) : 100,
            enabled: 1,
        };
    }).filter(Boolean);
}

/** Comparaison en temps constant du jeton inter-nœuds. */
function tokenOk(given) {
    const s = secret();
    if (!s || typeof given !== 'string') return false;
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(s).digest();
    return crypto.timingSafeEqual(a, b);
}

let pkgVersion = null;
function version() {
    if (process.env.APP_VERSION) return process.env.APP_VERSION;
    if (pkgVersion === null) {
        try { pkgVersion = require('../package.json').version || '1.0.0'; } catch { pkgVersion = '1.0.0'; }
    }
    return pkgVersion;
}

module.exports = { nodeId, secret, enabled, parseNodes, tokenOk, version };
