/**
 * Secrets internes de l'APM, conservés dans la base (table app_secrets) pour survivre
 * aux redéploiements, et chiffrement symétrique des valeurs sensibles stockées en base
 * (ex. secrets des sous-clés API Nova, que l'APM doit pouvoir relire pour relayer les
 * appels).
 */
const crypto = require('crypto');

async function getOrCreateSecret(db, name, bytes = 32) {
    await db.exec('CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const row = await db.get('SELECT value FROM app_secrets WHERE name = ?', [name]);
    if (row) return row.value;
    const value = crypto.randomBytes(bytes).toString('hex');
    await db.run('INSERT OR IGNORE INTO app_secrets (name, value) VALUES (?, ?)', [name, value]);
    return (await db.get('SELECT value FROM app_secrets WHERE name = ?', [name])).value;
}

/** Chiffreur AES-256-GCM dont la clé est le secret `name` (créé au besoin). */
async function createCipher(db, name = 'data_encryption_key') {
    const key = Buffer.from(await getOrCreateSecret(db, name, 32), 'hex');
    return {
        encrypt(plain) {
            const iv = crypto.randomBytes(12);
            const c = crypto.createCipheriv('aes-256-gcm', key, iv);
            const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
            return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
        },
        decrypt(token) {
            const [v, iv, tag, enc] = String(token || '').split(':');
            if (v !== 'v1') throw new Error('Format de secret chiffré inconnu');
            const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
            d.setAuthTag(Buffer.from(tag, 'base64'));
            return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
        },
    };
}

module.exports = { getOrCreateSecret, createCipher };
