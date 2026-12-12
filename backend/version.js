/**
 * Version de l'APM et historique des pushs (backend/changelog.json, produit par scripts/changelog.js).
 *  - GET /api/version   : public, version seule (utile aux sondes et à l'écran de connexion)
 *  - GET /api/changelog : utilisateur connecté, historique complet avec la synthèse de chaque push
 */
const fs = require('fs');
const path = require('path');

let cache = null;
function load() {
    if (cache) return cache;
    try { cache = JSON.parse(fs.readFileSync(path.join(__dirname, 'changelog.json'), 'utf8')); }
    catch { cache = { current: process.env.APP_VERSION || '0.0.0', releases: [] }; }
    return cache;
}

const version = () => process.env.APP_VERSION || load().current;

function setup(app, { authenticateJWT }) {
    const startedAt = new Date().toISOString();
    app.get('/api/version', (req, res) => {
        const r = load().releases.find(x => x.version === version());
        res.json({ version: version(), released_at: r?.date || null, commit: r?.commit || null, started_at: startedAt });
    });
    app.get('/api/changelog', authenticateJWT, (req, res) => {
        const c = load();
        res.json({ current: version(), generated_at: c.generated_at || null, started_at: startedAt, releases: c.releases });
    });
}

module.exports = { setup, version };
