/**
 * Journal des actions d'administration de la console APM.
 *
 * - Automatique : toute requête de modification (POST / PUT / PATCH / DELETE) sur /api/… hors /api/v1
 *   (API des applications) et hors connexion est enregistrée à la fin de la requête : qui, quoi, résultat, IP.
 *   Le corps est résumé, les champs sensibles (mots de passe, secrets, jetons, clés) sont masqués.
 * - Explicite : app.locals.adminAudit({ actor, action, target, details, ip }) pour les événements métier
 *   (clé créée, double authentification activée…).
 *
 * GET /api/admin/audit?actor=&q=&from=&to=&limit=&offset=
 */
const SENSITIVE = /pass|secret|token|api_key|apikey|key$|code|bind_password|client_secret|smtp_pass|content|html/i;

function summarize(body) {
    if (!body || typeof body !== 'object') return null;
    const out = {};
    for (const [k, v] of Object.entries(body)) {
        if (SENSITIVE.test(k)) out[k] = v ? '•••' : v;
        else if (v && typeof v === 'object') out[k] = Array.isArray(v) ? (v.length > 20 ? `[${v.length} éléments]` : v) : '{…}';
        else out[k] = typeof v === 'string' && v.length > 120 ? v.slice(0, 120) + '…' : v;
    }
    const s = JSON.stringify(out);
    return s.length > 1500 ? s.slice(0, 1500) + '…' : s;
}

// Libellés lisibles des routes les plus courantes
const LABELS = [
    [/^POST \/api\/admin\/external\/apps$/, 'Création de clé API'],
    [/^PUT \/api\/admin\/external\/apps\/\d+\/toggle$/, 'Activation / désactivation de clé API'],
    [/^PUT \/api\/admin\/external\/apps\/\d+$/, 'Modification de clé API'],
    [/^DELETE \/api\/admin\/external\/apps\/\d+$/, 'Suppression de clé API'],
    [/^POST \/api\/admin\/usage\/apps\/\d+\/permissions$/, 'Restriction des droits d\'une clé'],
    [/^\w+ \/api\/admin\/nova\//, 'API Nova'],
    [/^\w+ \/api\/admin\/calendar/, 'Calendrier'],
    [/^\w+ \/api\/users/, 'Utilisateurs'],
    [/^\w+ \/api\/me\/2fa/, 'Double authentification'],
    [/^\w+ \/api\/(mail-settings|send-test-mail)/, 'Paramètres mail'],
    [/^\w+ \/api\/admin\/frizbi/, 'Paramètres SMS'],
    [/^\w+ \/api\/admin\/key-requests/, 'Demandes de clés'],
    [/^\w+ \/api\/admin\/backups/, 'Sauvegardes'],
    [/^\w+ \/api\/admin\/cluster/, 'Haute disponibilité'],
    [/^\w+ \/api\/(admin\/)?(ad|directory|azure)([\/-]|$)/i, 'Annuaire'],
    [/^\w+ \/api\/.*security/i, 'Sécurité'],
];
const labelFor = (m, p) => (LABELS.find(([re]) => re.test(`${m} ${p}`)) || [null, 'Paramétrage'])[1];

module.exports = async function registerAdminAudit(app, db, authenticateAdmin) {
    // Table dans la base des journaux (schéma `logs`, voir db.js qui la crée et migre
    // l'ancienne table de main) ; répété ici par sûreté, sans effet si elle existe.
    // origin / origin_id : NULL = action faite sur ce backend, sinon ligne répliquée d'un pair.
    await db.exec(`
        CREATE TABLE IF NOT EXISTS logs.admin_audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts DATETIME DEFAULT CURRENT_TIMESTAMP,
            actor TEXT, action TEXT, target TEXT, method TEXT, path TEXT, status INTEGER, details TEXT, ip TEXT,
            origin TEXT,
            origin_id INTEGER
        );
        CREATE INDEX IF NOT EXISTS logs.idx_admin_audit_ts ON admin_audit(id);
        CREATE UNIQUE INDEX IF NOT EXISTS logs.ux_admin_audit_origin ON admin_audit(origin, origin_id);
    `);

    const write = (r) => db.run('INSERT INTO admin_audit (actor, action, target, method, path, status, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [r.actor || null, r.action || null, r.target || null, r.method || null, r.path || null, r.status ?? null, r.details || null, r.ip || null])
        .catch(e => console.error('[AUDIT]', e.message));
    app.locals.adminAudit = (r) => write(r);

    // Enregistrement automatique des modifications faites depuis la console
    app.use((req, res, next) => {
        const p = req.path;
        if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || !p.startsWith('/api/') || p.startsWith('/api/v1/')
            || p.startsWith('/api/auth/') || p === '/api/ai/query' || p.startsWith('/api/ai/')) return next();
        const body = summarize(req.body);
        res.on('finish', () => {
            if (!req.user) return; // requête refusée avant authentification
            write({ actor: req.user.username, action: labelFor(req.method, p), method: req.method, path: req.originalUrl.slice(0, 300), status: res.statusCode, details: body, ip: req.ip });
        });
        next();
    });

    app.get('/api/admin/audit', authenticateAdmin, async (req, res) => {
        const w = [], p = [];
        if (req.query.actor) { w.push('actor = ?'); p.push(req.query.actor); }
        if (req.query.q) { w.push('(action LIKE ? OR target LIKE ? OR path LIKE ? OR details LIKE ?)'); const q = `%${req.query.q}%`; p.push(q, q, q, q); }
        if (req.query.from) { w.push('ts >= ?'); p.push(req.query.from); }
        if (req.query.to) { w.push('ts < date(?, \'+1 day\')'); p.push(req.query.to); }
        const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500), offset = parseInt(req.query.offset, 10) || 0;
        const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
        const [rows, total, actors] = await Promise.all([
            db.all(`SELECT * FROM admin_audit ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...p, limit, offset]),
            db.get(`SELECT COUNT(*) n FROM admin_audit ${where}`, p),
            db.all('SELECT DISTINCT actor FROM admin_audit WHERE actor IS NOT NULL ORDER BY actor'),
        ]);
        res.json({ data: rows, total: total.n, actors: actors.map(a => a.actor) });
    });
};
