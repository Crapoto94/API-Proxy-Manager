/**
 * Politique des clés API de l'APM.
 *
 *  - Empreintes : la clé n'est plus stockée en clair, seulement son empreinte SHA-256 (+ préfixe et
 *    4 derniers caractères pour la reconnaître). Elle est affichée une seule fois, à la création ou au
 *    renouvellement. Migration automatique des clés existantes (elles continuent de fonctionner).
 *  - Renouvellement sans coupure : nouvelle clé, l'ancienne reste valable pendant un délai de grâce.
 *  - Restrictions par clé : expiration, adresses IP / réseaux autorisés, appels par minute,
 *    appels par jour, SMS par jour et numéros autorisés (clés de test).
 *  - Responsable : propriétaire et contact technique (destinataires des alertes de leur clé).
 */
const crypto = require('crypto');

const hashKey = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
const generateKey = (environment) => `apm_${environment === 'test' ? 'test' : 'live'}_${crypto.randomBytes(24).toString('hex')}`;
const TEST_KEY_DAYS = Number(process.env.TEST_KEY_DAYS) || 30;

const COLUMNS = [
    ['key_hash', 'TEXT'], ['key_prefix', 'TEXT'], ['key_last4', 'TEXT'],
    ['old_key_hash', 'TEXT'], ['old_key_expires', 'DATETIME'], ['rotated_at', 'DATETIME'],
    ['environment', "TEXT DEFAULT 'prod'"], ['expires_at', 'DATETIME'],
    ['allowed_ips', 'TEXT'], ['rate_per_min', 'INTEGER'], ['quota_daily', 'INTEGER'],
    ['sms_daily_max', 'INTEGER'], ['sms_allowed_numbers', 'TEXT'],
    ['owner', 'TEXT'], ['owner_email', 'TEXT'], ['tech_contact', 'TEXT'], ['tech_email', 'TEXT'], ['description', 'TEXT'],
    ['last_review_at', 'DATETIME'], ['activated_at', 'DATETIME'], ['disabled_at', 'DATETIME'], ['disabled_reason', 'TEXT'],
];

/** Colonnes exposées à la console (jamais d'empreinte ni de clé). */
const PUBLIC_COLUMNS = 'id, name, is_active, authorized_routes, created_at, key_prefix, key_last4, rotated_at, old_key_expires, environment, expires_at, allowed_ips, rate_per_min, quota_daily, sms_daily_max, sms_allowed_numbers, owner, owner_email, tech_contact, tech_email, description, last_review_at, activated_at, disabled_at, disabled_reason';

async function migrateKeys(db) {
    const cols = (await db.all('PRAGMA table_info(external_apps)')).map(c => c.name);
    for (const [c, t] of COLUMNS) if (!cols.includes(c)) await db.exec(`ALTER TABLE external_apps ADD COLUMN ${c} ${t}`);
    if (!cols.includes('created_at')) await db.exec('ALTER TABLE external_apps ADD COLUMN created_at DATETIME');
    await db.exec('CREATE INDEX IF NOT EXISTS idx_external_apps_key_hash ON external_apps(key_hash)');
    await db.exec('CREATE INDEX IF NOT EXISTS idx_external_apps_old_key_hash ON external_apps(old_key_hash)');
    // Clés encore en clair : empreinte, puis effacement de la valeur
    const plain = await db.all("SELECT id, api_key FROM external_apps WHERE api_key IS NOT NULL AND api_key <> ''");
    for (const r of plain) {
        await db.run('UPDATE external_apps SET key_hash = ?, key_prefix = ?, key_last4 = ?, api_key = NULL WHERE id = ?',
            [hashKey(r.api_key), r.api_key.slice(0, 8), r.api_key.slice(-4), r.id]);
    }
    if (plain.length) console.log(`[KEYS] ${plain.length} clé(s) convertie(s) en empreinte : plus aucune clé stockée en clair`);
}

/** Retrouve la clé active correspondant à une valeur présentée (clé courante, ou ancienne clé en période de grâce). */
async function findApp(db, apiKey) {
    const h = hashKey(apiKey);
    const row = await db.get(`SELECT * FROM external_apps WHERE is_active = 1 AND (key_hash = ? OR (old_key_hash = ? AND old_key_expires > datetime('now')))`, [h, h]);
    if (row) row.using_old_key = row.key_hash !== h;
    return row;
}

// ---------------------------------------------------------------- adresses IP
function ipv4ToInt(ip) {
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
    if (!m) return null;
    const p = m.slice(1).map(Number);
    if (p.some(x => x > 255)) return null;
    return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}
function ipAllowed(ip, list) {
    const clean = String(ip || '').replace(/^::ffff:/, '');
    return list.some(rule => {
        rule = String(rule).trim();
        if (!rule) return false;
        if (!rule.includes('/')) return rule === clean;
        const [net, bits] = rule.split('/');
        const a = ipv4ToInt(clean), n = ipv4ToInt(net), b = Number(bits);
        if (a === null || n === null || !(b >= 0 && b <= 32)) return false;
        const mask = b === 0 ? 0 : (~0 << (32 - b)) >>> 0;
        return ((a & mask) >>> 0) === ((n & mask) >>> 0);
    });
}
const parseList = (v) => { try { const r = JSON.parse(v || '[]'); return Array.isArray(r) ? r.filter(Boolean) : []; } catch { return String(v || '').split(/[\s,;]+/).filter(Boolean); } };

// ---------------------------------------------------------------- compteurs (mémoire)
const parisDay = () => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const minuteHits = new Map();   // appId → [timestamps]
const dayHits = new Map();      // `${appId}|${day}` → n
const smsHits = new Map();      // `${appId}|${day}` → n

async function dailyCount(db, appId) {
    const k = `${appId}|${parisDay()}`;
    if (!dayHits.has(k)) {
        // Amorçage depuis les journaux (redémarrage du serveur) : appels depuis minuit (heure de Paris ≈ UTC-1/-2)
        const r = await db.get("SELECT COUNT(*) n FROM proxy_logs WHERE app_id = ? AND timestamp >= datetime('now', 'start of day', '-2 hours')", [appId]).catch(() => ({ n: 0 }));
        dayHits.set(k, r?.n || 0);
        if (dayHits.size > 10000) dayHits.clear();
    }
    return k;
}

/** Contrôle des restrictions de la clé ; renvoie null si l'appel est autorisé, sinon { status, error, retryAfter? }. */
async function checkPolicy(db, app, req) {
    if (app.expires_at && new Date(String(app.expires_at).replace(' ', 'T') + (String(app.expires_at).length <= 19 ? 'Z' : '')) < new Date()) {
        return { status: 401, error: 'Clé API expirée' };
    }
    const ips = parseList(app.allowed_ips);
    if (ips.length) {
        const ip = req.ip || req.socket?.remoteAddress;
        if (!ipAllowed(ip, ips)) return { status: 403, error: `Adresse IP non autorisée pour cette clé (${String(ip).replace(/^::ffff:/, '')})` };
    }
    if (app.rate_per_min > 0) {
        const now = Date.now();
        const arr = (minuteHits.get(app.id) || []).filter(t => now - t < 60000);
        if (arr.length >= app.rate_per_min) { minuteHits.set(app.id, arr); return { status: 429, error: `Limite de ${app.rate_per_min} appels par minute atteinte`, retryAfter: Math.ceil((60000 - (now - arr[0])) / 1000) }; }
        arr.push(now); minuteHits.set(app.id, arr);
    }
    if (app.quota_daily > 0) {
        const k = await dailyCount(db, app.id);
        if (dayHits.get(k) >= app.quota_daily) return { status: 429, error: `Quota de ${app.quota_daily} appels par jour atteint`, retryAfter: 3600 };
        dayHits.set(k, dayHits.get(k) + 1);
    }
    return null;
}

const normMobile = (m) => { const d = String(m || '').replace(/[^\d+]/g, ''); return d.startsWith('+33') ? '0' + d.slice(3) : d.startsWith('0033') ? '0' + d.slice(4) : d; };
/** Contrôle d'un envoi de SMS (numéros autorisés, plafond quotidien) ; enregistre l'envoi s'il est autorisé. */
function checkSms(app, mobiles) {
    const allowed = parseList(app.sms_allowed_numbers).map(normMobile);
    if (allowed.length) {
        const bad = mobiles.map(normMobile).filter(m => !allowed.includes(m));
        if (bad.length) return { status: 403, error: `Numéro(s) non autorisé(s) pour cette clé : ${bad.join(', ')}` };
    }
    if (app.sms_daily_max > 0) {
        const k = `${app.id}|${parisDay()}`;
        const n = smsHits.get(k) || 0;
        if (n + mobiles.length > app.sms_daily_max) return { status: 429, error: `Plafond de ${app.sms_daily_max} SMS par jour atteint pour cette clé` };
        smsHits.set(k, n + mobiles.length);
        if (smsHits.size > 10000) smsHits.clear();
    }
    return null;
}

/** Validation / normalisation des champs de clé saisis dans la console. */
function cleanKeyFields(b = {}, { creating = false } = {}) {
    const out = {}, errors = [];
    const str = (v, max = 200) => (v === undefined ? undefined : (String(v ?? '').trim().slice(0, max) || null));
    const int = (v) => (v === undefined ? undefined : (v === null || v === '' ? null : Math.max(0, parseInt(v, 10) || 0) || null));
    const email = (v) => { const s = str(v); if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) errors.push(`Adresse mail invalide : ${s}`); return s; };
    for (const k of ['owner', 'tech_contact']) if (b[k] !== undefined) out[k] = str(b[k]);
    for (const k of ['owner_email', 'tech_email']) if (b[k] !== undefined) out[k] = email(b[k]);
    if (b.description !== undefined) out.description = str(b.description, 1000);
    if (b.environment !== undefined) out.environment = b.environment === 'test' ? 'test' : 'prod';
    if (b.expires_at !== undefined) {
        const s = str(b.expires_at, 30);
        if (s && isNaN(new Date(s))) errors.push('Date d\'expiration invalide');
        out.expires_at = s ? new Date(s.length === 10 ? s + 'T23:59:59' : s).toISOString().slice(0, 19).replace('T', ' ') : null;
    }
    for (const k of ['rate_per_min', 'quota_daily', 'sms_daily_max']) if (b[k] !== undefined) out[k] = int(b[k]);
    if (b.allowed_ips !== undefined) {
        const l = parseList(Array.isArray(b.allowed_ips) ? JSON.stringify(b.allowed_ips) : b.allowed_ips);
        const bad = l.filter(x => !/^[\d.]+(\/\d{1,2})?$/.test(x) && !/^[0-9a-f:]+$/i.test(x));
        if (bad.length) errors.push(`Adresse IP ou réseau invalide : ${bad.join(', ')}`);
        out.allowed_ips = l.length ? JSON.stringify(l) : null;
    }
    if (b.sms_allowed_numbers !== undefined) {
        const l = parseList(Array.isArray(b.sms_allowed_numbers) ? JSON.stringify(b.sms_allowed_numbers) : b.sms_allowed_numbers).map(normMobile);
        const bad = l.filter(x => !/^0[1-9]\d{8}$/.test(x));
        if (bad.length) errors.push(`Numéro invalide : ${bad.join(', ')}`);
        out.sms_allowed_numbers = l.length ? JSON.stringify(l) : null;
    }
    if (creating) {
        if (!out.owner) errors.push('Responsable de la clé obligatoire');
        if (!out.owner_email) errors.push('Adresse mail du responsable obligatoire');
        if (out.environment === 'test' && !out.expires_at) out.expires_at = new Date(Date.now() + TEST_KEY_DAYS * 86400000).toISOString().slice(0, 19).replace('T', ' ');
    }
    return { fields: out, errors };
}

module.exports = { hashKey, generateKey, migrateKeys, findApp, checkPolicy, checkSms, cleanKeyFields, ipAllowed, PUBLIC_COLUMNS, parseList };
