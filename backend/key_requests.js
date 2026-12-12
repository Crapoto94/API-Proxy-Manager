/**
 * Demandes de clés API en libre-service.
 *
 * Tout compte de la console peut demander une clé (application, responsable, droits souhaités, justification).
 * Les administrateurs sont prévenus par mail ; ils accordent (en ajustant au besoin les droits et l'environnement)
 * ou refusent. À l'accord, la clé est créée et conservée chiffrée jusqu'à ce que le demandeur la récupère,
 * UNE seule fois, dans la console (elle n'est jamais envoyée par mail) ; non récupérée sous 14 jours, elle est
 * effacée (la clé reste créée : un administrateur peut alors la renouveler).
 *
 * Demande faite par l'APPLICATION elle-même (guichet automatique, ex. socle VibeCore au premier démarrage) :
 *   POST /api/key-requests/application   { name, owner, owner_email, justification, rights[], …, claim_secret }
 *   GET  /api/key-requests/application   (en-tête X-Claim-Secret) → état de la demande
 *   POST /api/key-requests/application/retrieve (X-Claim-Secret) → la clé, une seule fois
 * Sans compte : l'application tire un secret aléatoire (≥ 32 caractères) qu'elle garde ; l'APM n'en stocke que
 * l'empreinte. Renvoyer la même demande avec le même secret ne crée pas de doublon (redémarrages). Rien n'est
 * accordé sans un administrateur ; limites par adresse IP contre les abus.
 */
const crypto = require('crypto');
const keyPolicy = require('./key_policy');
const { PERMISSIONS } = require('./permissions');
const { createCipher } = require('./secrets');
const { notifyKeyChange } = require('./key_alerts');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const parse = (v) => { try { const r = JSON.parse(v || '[]'); return Array.isArray(r) ? r : []; } catch { return []; } };
const VALID = new Set(PERMISSIONS.map(p => p.id));
const PUBLIC = 'id, source, app_url, requested_by, name, description, owner, owner_email, tech_contact, tech_email, environment, rights, nova_note, justification, status, decided_by, decided_at, decision_note, app_id, key_retrieved_at, created_at, (key_enc IS NOT NULL) key_ready';

/**
 * Accorde une demande : crée la clé (droits et environnement éventuellement ajustés, champs de clé en plus, ex.
 * expires_at) et la garde chiffrée jusqu'à sa récupération. Partagé par la console et par
 * scripts/approve-key-request.js (validation par un opérateur sur le serveur).
 */
async function approveRequest(db, cipher, q, { rights: wanted, environment, fields: extra, name: newName, note, by }) {
    const rights = Array.isArray(wanted) ? wanted.filter(r => VALID.has(r)) : parse(q.rights);
    const input = { owner: q.owner, owner_email: q.owner_email, tech_contact: q.tech_contact, tech_email: q.tech_email, description: q.description,
        environment: environment === 'test' || environment === 'live' ? environment : q.environment, ...(extra || {}) };
    const { fields, errors } = keyPolicy.cleanKeyFields(input, { creating: true });
    if (errors.length) throw Object.assign(new Error(errors.join(' ; ')), { status: 400 });
    const name = String(newName || q.name).trim();
    const apiKey = keyPolicy.generateKey(fields.environment);
    const routesJson = JSON.stringify(rights);
    const cols = ['name', 'key_hash', 'key_prefix', 'key_last4', 'authorized_routes', 'created_at', ...Object.keys(fields)];
    const vals = [name, keyPolicy.hashKey(apiKey), apiKey.slice(0, 13), apiKey.slice(-4), routesJson, new Date().toISOString().slice(0, 19).replace('T', ' '), ...Object.values(fields)];
    if (await db.get('SELECT 1 FROM external_apps WHERE name = ?', [name])) throw Object.assign(new Error(`Une clé nommée « ${name} » existe déjà : choisissez un autre nom`), { status: 409 });
    const ins = await db.run(`INSERT INTO external_apps (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals);
    const upd = await db.run("UPDATE key_requests SET status = 'approved', decided_by = ?, decided_at = CURRENT_TIMESTAMP, decision_note = ?, app_id = ?, key_enc = ?, rights = ? WHERE id = ? AND status = 'pending'",
        [by, String(note || '').slice(0, 1000) || null, ins.lastID, cipher.encrypt(apiKey), routesJson, q.id]);
    if (!upd.changes) { await db.run('DELETE FROM external_apps WHERE id = ?', [ins.lastID]); throw Object.assign(new Error('Demande déjà traitée'), { status: 409 }); }
    return { appId: ins.lastID, name, routesJson, fields };
}

module.exports = async function setupKeyRequests(app, db, { authenticateJWT, authenticateAdmin }) {
    await db.exec(`CREATE TABLE IF NOT EXISTS key_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT, requested_by TEXT, requested_by_id INTEGER, name TEXT NOT NULL, description TEXT,
        owner TEXT, owner_email TEXT, tech_contact TEXT, tech_email TEXT, environment TEXT DEFAULT 'live', rights TEXT, nova_note TEXT,
        justification TEXT, status TEXT DEFAULT 'pending', decided_by TEXT, decided_at DATETIME, decision_note TEXT, app_id INTEGER,
        key_enc TEXT, key_retrieved_at DATETIME, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
    for (const col of ['claim_hash TEXT', "source TEXT DEFAULT 'console'", 'requester_ip TEXT', 'app_url TEXT']) {
        await db.run(`ALTER TABLE key_requests ADD COLUMN ${col}`).catch(() => {});
    }
    await db.run('CREATE UNIQUE INDEX IF NOT EXISTS ux_key_requests_claim ON key_requests(claim_hash) WHERE claim_hash IS NOT NULL').catch(() => {});
    const cipher = await createCipher(db);
    const audit = (...a) => app.locals.adminAudit?.(...a);

    const mail = async (to, subject, lines, footer) => {
        if (!app.locals.sendMail || !to.length) return;
        const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#0f172a">${lines.map(l => `<p style="margin:4px 0">${l}</p>`).join('')}
            <p style="margin-top:16px;font-size:12px;color:#64748b">${esc(footer || "Message automatique de l'APM (demandes de clés API).")}</p></div>`;
        try { await app.locals.sendMail([...new Set(to)].join(','), subject, html); } catch (e) { console.error('[DEMANDES] Mail non envoyé :', e.message); }
    };
    const adminMails = async () => (await db.all("SELECT email FROM users WHERE role = 'admin' AND COALESCE(is_disabled, 0) = 0 AND email IS NOT NULL AND trim(email) <> ''")).map(r => r.email.trim());
    const userMail = async (id) => (await db.get('SELECT email FROM users WHERE id = ?', [id]))?.email;
    /** Destinataires des décisions : le compte demandeur, ou pour une demande d'application ses contacts. */
    const requesterMails = async (q) => q.source === 'application' ? [q.tech_email, q.owner_email].filter(Boolean) : [await userMail(q.requested_by_id)].filter(Boolean);
    const rightsLabel = (ids) => ids.map(id => { const p = PERMISSIONS.find(x => x.id === id); return p ? `${p.service} : ${p.label}${p.access === 'write' ? ' (écriture)' : ''}` : id; });

    // Clés accordées non récupérées depuis 14 jours : on efface la copie chiffrée
    const purge = () => db.run("UPDATE key_requests SET key_enc = NULL WHERE key_enc IS NOT NULL AND decided_at < datetime('now', '-14 days')").catch(() => {});
    purge(); setInterval(purge, 6 * 3600e3);

    // ---------------------------------------------------------------- côté demandeur (tout compte connecté)
    app.get('/api/key-requests/permissions', authenticateJWT, (req, res) => res.json(PERMISSIONS.map(({ id, label, service, access }) => ({ id, label, service, access }))));

    app.get('/api/key-requests/mine', authenticateJWT, async (req, res) => {
        res.json((await db.all(`SELECT ${PUBLIC} FROM key_requests WHERE requested_by_id = ? ORDER BY id DESC`, [req.user.id])).map(r => ({ ...r, rights: parse(r.rights), key_ready: !!r.key_ready })));
    });

    app.post('/api/key-requests', authenticateJWT, async (req, res) => {
        const b = req.body || {};
        const name = String(b.name || '').trim().slice(0, 80);
        const rights = parse(JSON.stringify(b.rights || [])).filter(r => VALID.has(r));
        const errors = [];
        if (!name) errors.push("Nom de l'application obligatoire");
        if (!String(b.owner || '').trim()) errors.push('Responsable obligatoire');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.owner_email || '').trim())) errors.push('Mail du responsable invalide');
        if (!String(b.justification || '').trim()) errors.push('Justification obligatoire');
        if (!rights.length && !String(b.nova_note || '').trim()) errors.push('Choisissez au moins une fonction');
        if (errors.length) return res.status(400).json({ message: errors.join(' ; ') });
        const pending = await db.get("SELECT COUNT(*) n FROM key_requests WHERE requested_by_id = ? AND status = 'pending'", [req.user.id]);
        if (pending.n >= 5) return res.status(429).json({ message: 'Vous avez déjà 5 demandes en attente' });
        const t = (v, n = 300) => String(v || '').trim().slice(0, n) || null;
        const r = await db.run(`INSERT INTO key_requests (requested_by, requested_by_id, name, description, owner, owner_email, tech_contact, tech_email, environment, rights, nova_note, justification)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [req.user.username, req.user.id, name, t(b.description, 500), t(b.owner), t(b.owner_email), t(b.tech_contact), t(b.tech_email),
            b.environment === 'test' ? 'test' : 'live', JSON.stringify(rights), t(b.nova_note, 1000), t(b.justification, 2000)]);
        res.status(201).json({ id: r.lastID });
        audit({ actor: req.user.username, action: 'Demande de clé API', target: name, details: `${rights.length} fonction(s)` });
        mail(await adminMails(), `[APM] Demande de clé API : ${name}`, [
            `<b>${esc(req.user.username)}</b> demande une clé API pour <b>${esc(name)}</b> (${b.environment === 'test' ? 'test' : 'production'}).`,
            `Responsable : ${esc(b.owner)} &lt;${esc(b.owner_email)}&gt;`,
            `Justification : ${esc(b.justification)}`,
            `Fonctions demandées :<br>${rightsLabel(rights).map(esc).join('<br>') || '—'}`,
            ...(b.nova_note ? [`Accès Nova souhaité : ${esc(b.nova_note)}`] : []),
            'À traiter dans la console, page « Demandes de clés ».']);
    });

    // ---------------------------------------------------------------- guichet automatique (l'application elle-même)
    const claimHash = (secret) => crypto.createHash('sha256').update(String(secret)).digest('hex');
    const secretOf = (req) => String(req.headers['x-claim-secret'] || req.body?.claim_secret || '');
    const clientIp = (req) => String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().replace(/^::ffff:/, '');
    const hits = new Map();   // ip -> horodatages des demandes de la dernière heure
    const tooMany = (ip) => { const now = Date.now(); const h = (hits.get(ip) || []).filter(t => now - t < 3600e3); h.push(now); hits.set(ip, h); return h.length > 20; };
    const appView = (r) => ({ id: r.id, status: r.status, name: r.name, environment: r.environment, rights: parse(r.rights), decision_note: r.decision_note || null,
        decided_at: r.decided_at || null, created_at: r.created_at, key_ready: !!r.key_enc, key_retrieved: !!r.key_retrieved_at });

    app.post('/api/key-requests/application', async (req, res) => {
        const b = req.body || {};
        const secret = secretOf(req);
        if (secret.length < 32) return res.status(400).json({ message: "claim_secret obligatoire (32 caractères aléatoires au moins, à conserver par l'application)" });
        const ip = clientIp(req);
        if (tooMany(ip)) return res.status(429).json({ message: 'Trop de demandes depuis cette adresse, réessayez plus tard' });
        const existing = await db.get('SELECT * FROM key_requests WHERE claim_hash = ?', [claimHash(secret)]);
        if (existing) return res.json(appView(existing));   // même secret : la demande existe déjà (redémarrage)
        const name = String(b.name || '').trim().slice(0, 80);
        const rights = parse(JSON.stringify(b.rights || [])).filter(r => VALID.has(r));
        const errors = [];
        if (!name) errors.push("Nom de l'application obligatoire");
        if (!String(b.owner || '').trim()) errors.push('Responsable obligatoire');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.owner_email || '').trim())) errors.push('Mail du responsable invalide');
        if (!rights.length) errors.push('Choisissez au moins une fonction (rights)');
        if (errors.length) return res.status(400).json({ message: errors.join(' ; ') });
        const pendingIp = await db.get("SELECT COUNT(*) n FROM key_requests WHERE source = 'application' AND requester_ip = ? AND status = 'pending'", [ip]);
        if (pendingIp.n >= 5) return res.status(429).json({ message: 'Déjà 5 demandes en attente depuis cette adresse' });
        const pendingAll = await db.get("SELECT COUNT(*) n FROM key_requests WHERE source = 'application' AND status = 'pending'");
        if (pendingAll.n >= 50) return res.status(429).json({ message: 'Trop de demandes en attente : contactez la DSI' });
        const t = (v, n = 300) => String(v || '').trim().slice(0, n) || null;
        const env = b.environment === 'test' ? 'test' : 'live';
        const justification = t(b.justification, 2000) || "Demande automatique au déploiement de l'application";
        const r = await db.run(`INSERT INTO key_requests (requested_by, requested_by_id, name, description, owner, owner_email, tech_contact, tech_email, environment, rights, justification, claim_hash, source, requester_ip, app_url)
            VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'application', ?, ?)`, [`application ${name}`, name, t(b.description, 500), t(b.owner), t(b.owner_email), t(b.tech_contact), t(b.tech_email),
            env, JSON.stringify(rights), justification, claimHash(secret), ip, t(b.app_url, 300)]);
        const row = await db.get('SELECT * FROM key_requests WHERE id = ?', [r.lastID]);
        res.status(201).json(appView(row));
        audit({ actor: `application ${name}`, action: 'Demande de clé API (guichet automatique)', target: name, details: `${rights.length} fonction(s), depuis ${ip}` });
        mail(await adminMails(), `[APM] Demande de clé API automatique : ${name}`, [
            `L'application <b>${esc(name)}</b> demande une clé API (${env === 'test' ? 'test' : 'production'}) depuis l'adresse ${esc(ip)}${b.app_url ? ` (${esc(b.app_url)})` : ''}.`,
            `Responsable : ${esc(b.owner)} &lt;${esc(b.owner_email)}&gt;${b.tech_email ? ` · technique : ${esc(b.tech_contact || '')} &lt;${esc(b.tech_email)}&gt;` : ''}`,
            `Justification : ${esc(justification)}`,
            `Fonctions demandées :<br>${rightsLabel(rights).map(esc).join('<br>')}`,
            "À traiter dans la console, page « Demandes de clés ». Une fois accordée, l'application récupère sa clé seule."]);
    });

    app.get('/api/key-requests/application', async (req, res) => {
        const secret = secretOf(req);
        if (secret.length < 32) return res.status(400).json({ message: 'En-tête X-Claim-Secret obligatoire' });
        const r = await db.get('SELECT * FROM key_requests WHERE claim_hash = ?', [claimHash(secret)]);
        if (!r) return res.status(404).json({ message: 'Aucune demande pour ce secret' });
        res.json(appView(r));
    });

    app.post('/api/key-requests/application/retrieve', async (req, res) => {
        const secret = secretOf(req);
        if (secret.length < 32) return res.status(400).json({ message: 'En-tête X-Claim-Secret obligatoire' });
        const r = await db.get('SELECT * FROM key_requests WHERE claim_hash = ?', [claimHash(secret)]);
        if (!r) return res.status(404).json({ message: 'Aucune demande pour ce secret' });
        if (r.status !== 'approved') return res.status(409).json({ message: `Demande ${r.status === 'pending' ? 'en attente de validation' : r.status === 'rejected' ? 'refusée' : 'annulée'}`, status: r.status });
        if (!r.key_enc) return res.status(410).json({ message: 'Clé déjà récupérée ou délai de 14 jours dépassé : demandez à un administrateur de la renouveler' });
        const done = await db.run('UPDATE key_requests SET key_enc = NULL, key_retrieved_at = CURRENT_TIMESTAMP WHERE id = ? AND key_enc IS NOT NULL', [r.id]);
        if (!done.changes) return res.status(410).json({ message: 'Clé déjà récupérée' });
        audit({ actor: `application ${r.name}`, action: "Clé API récupérée par l'application (guichet automatique)", target: r.name, details: `depuis ${clientIp(req)}` });
        res.json({ api_key: cipher.decrypt(r.key_enc), app_id: r.app_id, rights: parse(r.rights), environment: r.environment });
    });

    app.delete('/api/key-requests/:id', authenticateJWT, async (req, res) => {
        const r = await db.run("UPDATE key_requests SET status = 'cancelled', decided_at = CURRENT_TIMESTAMP, decided_by = ? WHERE id = ? AND requested_by_id = ? AND status = 'pending'", [req.user.username, req.params.id, req.user.id]);
        if (!r.changes) return res.status(404).json({ message: 'Demande introuvable ou déjà traitée' });
        res.json({ success: true });
    });

    /** Récupération unique de la clé accordée. */
    app.post('/api/key-requests/:id/retrieve', authenticateJWT, async (req, res) => {
        const r = await db.get("SELECT id, name, key_enc FROM key_requests WHERE id = ? AND requested_by_id = ? AND status = 'approved'", [req.params.id, req.user.id]);
        if (!r) return res.status(404).json({ message: 'Demande introuvable' });
        if (!r.key_enc) return res.status(410).json({ message: 'Clé déjà récupérée ou délai de 14 jours dépassé : demandez à un administrateur de la renouveler' });
        const done = await db.run('UPDATE key_requests SET key_enc = NULL, key_retrieved_at = CURRENT_TIMESTAMP WHERE id = ? AND key_enc IS NOT NULL', [r.id]);
        if (!done.changes) return res.status(410).json({ message: 'Clé déjà récupérée' });
        audit({ actor: req.user.username, action: 'Clé API récupérée par le demandeur', target: r.name });
        res.json({ api_key: cipher.decrypt(r.key_enc) });
    });

    // ---------------------------------------------------------------- côté administrateur
    app.get('/api/admin/key-requests', authenticateAdmin, async (req, res) => {
        res.json((await db.all(`SELECT ${PUBLIC} FROM key_requests ORDER BY (status = 'pending') DESC, id DESC LIMIT 200`)).map(r => ({ ...r, rights: parse(r.rights), key_ready: !!r.key_ready })));
    });

    app.post('/api/admin/key-requests/:id/approve', authenticateAdmin, async (req, res) => {
        const q = await db.get("SELECT * FROM key_requests WHERE id = ? AND status = 'pending'", [req.params.id]);
        if (!q) return res.status(404).json({ message: 'Demande introuvable ou déjà traitée' });
        const b = req.body || {};
        let done;
        try { done = await approveRequest(db, cipher, q, { ...b, by: req.user.username }); }
        catch (e) { return res.status(e.status || 500).json({ message: e.message }); }
        const { appId, name, routesJson, fields } = done;
        res.json({ app_id: appId });
        audit({ actor: req.user.username, action: 'Demande de clé accordée', target: name, details: `demandée par ${q.requested_by}` });
        notifyKeyChange(app, db, { action: 'Nouvelle clé API (demande accordée)', keyName: name, req, before: [], after: routesJson, keyRow: fields,
            details: [`Demandée par ${q.requested_by}`, `Responsable : ${fields.owner} <${fields.owner_email}>`, q.source === 'application' ? "La clé sera récupérée une seule fois par l'application (guichet automatique)." : 'La clé sera récupérée une seule fois par le demandeur dans la console.'] });
        mail(await requesterMails(q), `[APM] Votre demande de clé « ${name} » est accordée`, [
            `Votre demande de clé API pour <b>${esc(name)}</b> a été accordée par ${esc(req.user.username)}.`,
            ...(b.note ? [`Message : ${esc(b.note)}`] : []),
            ...(q.source === 'application' ? ["L'application va récupérer sa clé automatiquement (une seule fois, sous 14 jours) : aucune action de votre part."] : []),
            ...(q.source === 'application' ? [] : ['Récupérez la clé dans la console APM, page « Demandes de clés ». Elle ne sera affichée <b>qu\'une seule fois</b> et doit être récupérée sous 14 jours.'])]);
    });

    app.post('/api/admin/key-requests/:id/reject', authenticateAdmin, async (req, res) => {
        const note = String(req.body?.note || '').trim();
        if (!note) return res.status(400).json({ message: 'Indiquez le motif du refus' });
        const q = await db.get("SELECT * FROM key_requests WHERE id = ? AND status = 'pending'", [req.params.id]);
        if (!q) return res.status(404).json({ message: 'Demande introuvable ou déjà traitée' });
        await db.run("UPDATE key_requests SET status = 'rejected', decided_by = ?, decided_at = CURRENT_TIMESTAMP, decision_note = ? WHERE id = ?", [req.user.username, note.slice(0, 1000), q.id]);
        res.json({ success: true });
        audit({ actor: req.user.username, action: 'Demande de clé refusée', target: q.name, details: note });
        mail(await requesterMails(q), `[APM] Votre demande de clé « ${q.name} » est refusée`, [
            `Votre demande de clé API pour <b>${esc(q.name)}</b> a été refusée par ${esc(req.user.username)}.`, `Motif : ${esc(note)}`]);
    });
};
module.exports.approveRequest = approveRequest;
