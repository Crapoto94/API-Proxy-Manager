/**
 * Double authentification (TOTP, RFC 6238) des comptes de la console APM.
 *
 * Principe : FACULTATIVE et activée par l'utilisateur lui-même (« Mon compte ») :
 * un compte sans double authentification se connecte exactement comme avant.
 * Aucune obligation globale n'est appliquée, pour ne jamais bloquer un administrateur.
 *
 *  - GET  /api/me/2fa                 état pour l'utilisateur connecté
 *  - POST /api/me/2fa/setup           nouveau secret (en attente) + QR code
 *  - POST /api/me/2fa/enable  {code}  active, renvoie 10 codes de secours (affichés une fois)
 *  - POST /api/me/2fa/disable {code}  désactive (code TOTP ou code de secours)
 *  - POST /api/auth/login/mfa {mfa_token, code}   2e étape de connexion
 *  - POST /api/users/:id/2fa/reset    (admin) réinitialise le 2FA d'un compte (téléphone perdu)
 *
 * Secret chiffré (AES-256-GCM, secrets.js) ; codes de secours hachés (SHA-256) ; anti-rejeu par pas de 30 s.
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const { createCipher } = require('./secrets');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
    let bits = 0, value = 0, out = '';
    for (const byte of buf) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
    if (bits > 0) out += B32[(value << (5 - bits)) & 31];
    return out;
}
function base32Decode(s) {
    const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0, value = 0; const out = [];
    for (const c of clean) { value = (value << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
    return Buffer.from(out);
}
function hotp(secretB32, counter) {
    const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
    const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(buf).digest();
    const o = h[h.length - 1] & 15;
    return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}
/** Renvoie le pas de temps accepté (fenêtre ±1 pas de 30 s) ou null. */
function verifyTotp(secretB32, code, now = Date.now()) {
    const c = String(code || '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(c)) return null;
    const step = Math.floor(now / 30000);
    for (const d of [0, -1, 1]) {
        const expected = hotp(secretB32, step + d);
        if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return step + d;
    }
    return null;
}
const sha = (s) => crypto.createHash('sha256').update(String(s).replace(/[\s-]/g, '').toUpperCase()).digest('hex');

module.exports = async function registerMfa(app, db, { authenticateJWT, authenticateAdmin, getSecret, issueToken }) {
    const cols = (await db.all('PRAGMA table_info(users)')).map(c => c.name);
    for (const [c, t] of [['totp_secret_enc', 'TEXT'], ['totp_pending_enc', 'TEXT'], ['totp_enabled', 'INTEGER DEFAULT 0'], ['totp_enabled_at', 'DATETIME'], ['totp_last_step', 'INTEGER'], ['recovery_codes', 'TEXT'], ['last_login', 'DATETIME']]) {
        if (!cols.includes(c)) await db.exec(`ALTER TABLE users ADD COLUMN ${c} ${t}`);
    }
    const cipher = await createCipher(db);
    const audit = (...a) => app.locals.adminAudit?.(...a);
    const alert = (evt) => app.locals.notifySecurity?.(evt);

    /** Vérifie un code TOTP (anti-rejeu) ou un code de secours (consommé). */
    async function checkSecondFactor(user, code) {
        if (user.totp_secret_enc) {
            const step = verifyTotp(cipher.decrypt(user.totp_secret_enc), code);
            if (step !== null && step > (user.totp_last_step || 0)) {
                await db.run('UPDATE users SET totp_last_step = ? WHERE id = ?', [step, user.id]);
                return 'totp';
            }
        }
        const codes = JSON.parse(user.recovery_codes || '[]');
        const h = sha(code);
        if (codes.includes(h)) {
            await db.run('UPDATE users SET recovery_codes = ? WHERE id = ?', [JSON.stringify(codes.filter(x => x !== h)), user.id]);
            return 'recovery';
        }
        return null;
    }

    /** Fin de connexion : jeton complet, ou défi 2FA si le compte l'a activé. */
    app.locals.completeLogin = async (user) => {
        if (user.is_disabled) { const e = new Error('Compte désactivé : contactez un administrateur de l\'APM'); e.status = 403; throw e; }
        if (user.totp_enabled) {
            const mfa_token = jwt.sign({ uid: user.id, purpose: 'mfa' }, getSecret(), { expiresIn: '5m' });
            return { mfa_required: true, mfa_token, username: user.username };
        }
        await db.run('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?', [user.id]);
        return issueToken(user);
    };

    const attempts = new Map(); // mfa_token → essais
    app.post('/api/auth/login/mfa', async (req, res) => {
        const { mfa_token, code } = req.body || {};
        let p;
        try { p = jwt.verify(String(mfa_token || ''), getSecret()); } catch { return res.status(401).json({ message: 'Étape expirée : reconnectez-vous' }); }
        if (p.purpose !== 'mfa') return res.status(401).json({ message: 'Jeton invalide' });
        const n = (attempts.get(mfa_token) || 0) + 1; attempts.set(mfa_token, n);
        if (attempts.size > 5000) attempts.clear();
        if (n > 5) return res.status(429).json({ message: 'Trop d\'essais : reconnectez-vous' });
        const user = await db.get('SELECT * FROM users WHERE id = ?', [p.uid]);
        if (!user || !user.totp_enabled) return res.status(401).json({ message: 'Compte introuvable' });
        if (user.is_disabled) return res.status(403).json({ message: 'Compte désactivé : contactez un administrateur de l\'APM' });
        const how = await checkSecondFactor(user, code);
        if (!how) return res.status(401).json({ message: 'Code incorrect' });
        attempts.delete(mfa_token);
        await db.run('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?', [user.id]);
        if (how === 'recovery') {
            const left = JSON.parse((await db.get('SELECT recovery_codes FROM users WHERE id = ?', [user.id])).recovery_codes || '[]').length;
            audit({ actor: user.username, action: 'Connexion avec un code de secours', target: user.username, details: `${left} code(s) restant(s)` });
            alert({ action: 'Connexion avec un code de secours', keyName: user.username, req: { user: { username: user.username }, ip: req.ip }, details: [`${left} code(s) de secours restant(s).`] });
        }
        res.json(await issueToken(user));
    });

    // ------------------------------------------------------------ Mon compte
    app.get('/api/me/2fa', authenticateJWT, async (req, res) => {
        const u = await db.get('SELECT totp_enabled, totp_enabled_at, recovery_codes FROM users WHERE id = ?', [req.user.id]);
        if (!u) return res.status(404).json({ message: 'Compte introuvable' });
        res.json({ enabled: !!u.totp_enabled, enabled_at: u.totp_enabled_at, recovery_left: JSON.parse(u.recovery_codes || '[]').length });
    });

    app.post('/api/me/2fa/setup', authenticateJWT, async (req, res) => {
        const u = await db.get('SELECT id, username, totp_enabled FROM users WHERE id = ?', [req.user.id]);
        if (!u) return res.status(404).json({ message: 'Compte introuvable' });
        if (u.totp_enabled) return res.status(400).json({ message: 'Double authentification déjà active' });
        const secret = base32Encode(crypto.randomBytes(20));
        await db.run('UPDATE users SET totp_pending_enc = ? WHERE id = ?', [cipher.encrypt(secret), u.id]);
        const label = encodeURIComponent(`APM Ivry:${u.username}`);
        const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('APM Ivry')}&algorithm=SHA1&digits=6&period=30`;
        res.json({ secret, uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
    });

    app.post('/api/me/2fa/enable', authenticateJWT, async (req, res) => {
        const u = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
        if (!u?.totp_pending_enc) return res.status(400).json({ message: 'Commencez par générer le QR code' });
        const secret = cipher.decrypt(u.totp_pending_enc);
        const step = verifyTotp(secret, req.body?.code);
        if (step === null) return res.status(400).json({ message: 'Code incorrect : vérifiez l\'heure du téléphone et réessayez' });
        const codes = Array.from({ length: 10 }, () => crypto.randomBytes(5).toString('hex').toUpperCase().replace(/(.{5})/, '$1-'));
        await db.run('UPDATE users SET totp_secret_enc = ?, totp_pending_enc = NULL, totp_enabled = 1, totp_enabled_at = CURRENT_TIMESTAMP, totp_last_step = ?, recovery_codes = ? WHERE id = ?',
            [u.totp_pending_enc, step, JSON.stringify(codes.map(sha)), u.id]);
        audit({ actor: u.username, action: 'Double authentification activée', target: u.username });
        alert({ action: 'Double authentification activée', keyName: u.username, req });
        res.json({ enabled: true, recovery_codes: codes });
    });

    app.post('/api/me/2fa/disable', authenticateJWT, async (req, res) => {
        const u = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
        if (!u?.totp_enabled) return res.status(400).json({ message: 'Double authentification non active' });
        if (!(await checkSecondFactor(u, req.body?.code))) return res.status(400).json({ message: 'Code incorrect' });
        await db.run('UPDATE users SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_enabled = 0, totp_enabled_at = NULL, recovery_codes = NULL WHERE id = ?', [u.id]);
        audit({ actor: u.username, action: 'Double authentification désactivée', target: u.username });
        alert({ action: 'Double authentification désactivée', keyName: u.username, req, sensitive: true });
        res.json({ enabled: false });
    });

    // ------------------------------------------------------------ administration
    app.post('/api/users/:id/2fa/reset', authenticateAdmin, async (req, res) => {
        const u = await db.get('SELECT id, username, totp_enabled FROM users WHERE id = ?', [req.params.id]);
        if (!u) return res.status(404).json({ message: 'Compte introuvable' });
        await db.run('UPDATE users SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_enabled = 0, totp_enabled_at = NULL, recovery_codes = NULL WHERE id = ?', [u.id]);
        audit({ actor: req.user.username, action: 'Double authentification réinitialisée', target: u.username, ip: req.ip });
        alert({ action: 'Double authentification réinitialisée par un administrateur', keyName: u.username, req, sensitive: true });
        res.json({ ok: true });
    });
};

module.exports.verifyTotp = verifyTotp;
module.exports.hotp = hotp;
module.exports.base32Encode = base32Encode;
