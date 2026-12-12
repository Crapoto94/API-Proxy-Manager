/**
 * Demandes de clés API en libre-service.
 *
 * Tout compte de la console peut demander une clé (application, responsable, droits souhaités, justification).
 * Les administrateurs sont prévenus par mail ; ils accordent (en ajustant au besoin les droits et l'environnement)
 * ou refusent. À l'accord, la clé est créée et conservée chiffrée jusqu'à ce que le demandeur la récupère,
 * UNE seule fois, dans la console (elle n'est jamais envoyée par mail) ; non récupérée sous 14 jours, elle est
 * effacée (la clé reste créée : un administrateur peut alors la renouveler).
 */
const keyPolicy = require('./key_policy');
const { PERMISSIONS } = require('./permissions');
const { createCipher } = require('./secrets');
const { notifyKeyChange } = require('./key_alerts');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const parse = (v) => { try { const r = JSON.parse(v || '[]'); return Array.isArray(r) ? r : []; } catch { return []; } };
const VALID = new Set(PERMISSIONS.map(p => p.id));
const PUBLIC = 'id, requested_by, name, description, owner, owner_email, tech_contact, tech_email, environment, rights, nova_note, justification, status, decided_by, decided_at, decision_note, app_id, key_retrieved_at, created_at, (key_enc IS NOT NULL) key_ready';

module.exports = async function setupKeyRequests(app, db, { authenticateJWT, authenticateAdmin }) {
    await db.exec(`CREATE TABLE IF NOT EXISTS key_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT, requested_by TEXT, requested_by_id INTEGER, name TEXT NOT NULL, description TEXT,
        owner TEXT, owner_email TEXT, tech_contact TEXT, tech_email TEXT, environment TEXT DEFAULT 'live', rights TEXT, nova_note TEXT,
        justification TEXT, status TEXT DEFAULT 'pending', decided_by TEXT, decided_at DATETIME, decision_note TEXT, app_id INTEGER,
        key_enc TEXT, key_retrieved_at DATETIME, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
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
        const rights = Array.isArray(b.rights) ? b.rights.filter(r => VALID.has(r)) : parse(q.rights);
        const input = { owner: q.owner, owner_email: q.owner_email, tech_contact: q.tech_contact, tech_email: q.tech_email, description: q.description,
            environment: b.environment === 'test' || b.environment === 'live' ? b.environment : q.environment, ...(b.fields || {}) };
        const { fields, errors } = keyPolicy.cleanKeyFields(input, { creating: true });
        if (errors.length) return res.status(400).json({ message: errors.join(' ; ') });
        const name = String(b.name || q.name).trim();
        const apiKey = keyPolicy.generateKey(fields.environment);
        const routesJson = JSON.stringify(rights);
        const cols = ['name', 'key_hash', 'key_prefix', 'key_last4', 'authorized_routes', 'created_at', ...Object.keys(fields)];
        const vals = [name, keyPolicy.hashKey(apiKey), apiKey.slice(0, 13), apiKey.slice(-4), routesJson, new Date().toISOString().slice(0, 19).replace('T', ' '), ...Object.values(fields)];
        const ins = await db.run(`INSERT INTO external_apps (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals);
        await db.run("UPDATE key_requests SET status = 'approved', decided_by = ?, decided_at = CURRENT_TIMESTAMP, decision_note = ?, app_id = ?, key_enc = ?, rights = ? WHERE id = ?",
            [req.user.username, String(b.note || '').slice(0, 1000) || null, ins.lastID, cipher.encrypt(apiKey), routesJson, q.id]);
        res.json({ app_id: ins.lastID });
        audit({ actor: req.user.username, action: 'Demande de clé accordée', target: name, details: `demandée par ${q.requested_by}` });
        notifyKeyChange(app, db, { action: 'Nouvelle clé API (demande accordée)', keyName: name, req, before: [], after: routesJson, keyRow: fields,
            details: [`Demandée par ${q.requested_by}`, `Responsable : ${fields.owner} <${fields.owner_email}>`, 'La clé sera récupérée une seule fois par le demandeur dans la console.'] });
        mail([await userMail(q.requested_by_id)].filter(Boolean), `[APM] Votre demande de clé « ${name} » est accordée`, [
            `Votre demande de clé API pour <b>${esc(name)}</b> a été accordée par ${esc(req.user.username)}.`,
            ...(b.note ? [`Message : ${esc(b.note)}`] : []),
            'Récupérez la clé dans la console APM, page « Demandes de clés ». Elle ne sera affichée <b>qu\'une seule fois</b> et doit être récupérée sous 14 jours.']);
    });

    app.post('/api/admin/key-requests/:id/reject', authenticateAdmin, async (req, res) => {
        const note = String(req.body?.note || '').trim();
        if (!note) return res.status(400).json({ message: 'Indiquez le motif du refus' });
        const q = await db.get("SELECT * FROM key_requests WHERE id = ? AND status = 'pending'", [req.params.id]);
        if (!q) return res.status(404).json({ message: 'Demande introuvable ou déjà traitée' });
        await db.run("UPDATE key_requests SET status = 'rejected', decided_by = ?, decided_at = CURRENT_TIMESTAMP, decision_note = ? WHERE id = ?", [req.user.username, note.slice(0, 1000), q.id]);
        res.json({ success: true });
        audit({ actor: req.user.username, action: 'Demande de clé refusée', target: q.name, details: note });
        mail([await userMail(q.requested_by_id)].filter(Boolean), `[APM] Votre demande de clé « ${q.name} » est refusée`, [
            `Votre demande de clé API pour <b>${esc(q.name)}</b> a été refusée par ${esc(req.user.username)}.`, `Motif : ${esc(note)}`]);
    });
};
