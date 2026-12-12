// Politique des clés (empreintes, restrictions) et principe « la lecture ne permet jamais d'écrire ».
// Lancer : node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const kp = require('../key_policy');
const { PERMISSIONS, permissionForRequest } = require('../permissions');

test('empreinte : stable, jamais égale à la clé ; clés générées préfixées live / test', () => {
    assert.strictEqual(kp.hashKey('abc'), kp.hashKey('abc'));
    assert.notStrictEqual(kp.hashKey('abc'), 'abc');
    assert.match(kp.generateKey('prod'), /^apm_live_[0-9a-f]{48}$/);
    assert.match(kp.generateKey('test'), /^apm_test_[0-9a-f]{48}$/);
});

test('adresses IP : exactes, réseaux CIDR, IPv4 mappée en IPv6', () => {
    assert.ok(kp.ipAllowed('10.103.130.5', ['10.103.130.0/24']));
    assert.ok(kp.ipAllowed('::ffff:10.103.130.5', ['10.103.130.5']));
    assert.ok(!kp.ipAllowed('10.103.131.5', ['10.103.130.0/24']));
    assert.ok(!kp.ipAllowed('10.1.1.1', []));
});

const fakeDb = { get: async () => ({ n: 0 }) };
const req = (ip = '10.0.0.1') => ({ ip });

test('clé expirée : 401', async () => {
    const r = await kp.checkPolicy(fakeDb, { id: 901, expires_at: '2020-01-01 00:00:00' }, req());
    assert.strictEqual(r.status, 401);
    assert.strictEqual(await kp.checkPolicy(fakeDb, { id: 902, expires_at: '2999-01-01 00:00:00' }, req()), null);
});

test('IP hors liste : 403', async () => {
    const r = await kp.checkPolicy(fakeDb, { id: 903, allowed_ips: '["10.0.0.0/8"]' }, req('192.168.1.1'));
    assert.strictEqual(r.status, 403);
    assert.strictEqual(await kp.checkPolicy(fakeDb, { id: 903, allowed_ips: '["10.0.0.0/8"]' }, req('10.2.3.4')), null);
});

test('appels par minute et par jour : 429 au-delà de la limite', async () => {
    const a = { id: 904, rate_per_min: 2 };
    assert.strictEqual(await kp.checkPolicy(fakeDb, a, req()), null);
    assert.strictEqual(await kp.checkPolicy(fakeDb, a, req()), null);
    const r = await kp.checkPolicy(fakeDb, a, req());
    assert.strictEqual(r.status, 429);
    assert.ok(r.retryAfter > 0);
    const d = { id: 905, quota_daily: 1 };
    assert.strictEqual(await kp.checkPolicy(fakeDb, d, req()), null);
    assert.strictEqual((await kp.checkPolicy(fakeDb, d, req())).status, 429);
});

test('SMS : numéros autorisés et plafond quotidien', () => {
    const a = { id: 906, sms_allowed_numbers: '["0650000000"]', sms_daily_max: 2 };
    assert.strictEqual(kp.checkSms(a, ['0611111111']).status, 403);
    assert.strictEqual(kp.checkSms(a, ['+33650000000']), null);
    assert.strictEqual(kp.checkSms(a, ['0650000000']), null);
    assert.strictEqual(kp.checkSms(a, ['0650000000']).status, 429);
});

test('création : responsable obligatoire ; clé de test avec expiration par défaut', () => {
    assert.ok(kp.cleanKeyFields({}, { creating: true }).errors.length >= 2);
    const { fields, errors } = kp.cleanKeyFields({ owner: 'Service X', owner_email: 'x@ivry94.fr', environment: 'test' }, { creating: true });
    assert.deepStrictEqual(errors, []);
    assert.ok(fields.expires_at);
    assert.ok(kp.cleanKeyFields({ allowed_ips: 'pas-une-ip' }).errors.length);
});

test('la lecture ne permet jamais d\'écrire : toute route d\'écriture exige une permission « write »', () => {
    const byId = Object.fromEntries(PERMISSIONS.map(p => [p.id, p]));
    const writes = [
        ['POST', '/sms/send'], ['POST', '/mail/send'], ['POST', '/o365/calendar/events'], ['DELETE', '/o365/calendar/events/X'],
        ['PATCH', '/o365/calendar/events/X'],
    ];
    for (const [m, p] of writes) {
        const perm = permissionForRequest(m, p);
        assert.ok(perm && byId[perm], `${m} ${p} : permission inconnue (${perm})`);
        assert.strictEqual(byId[perm].access, 'write', `${m} ${p} → ${perm} devrait être une permission d'écriture`);
    }
    for (const [m, p] of [['GET', '/sms/status'], ['POST', '/sms/status'], ['GET', '/o365/calendar/events'], ['GET', '/calendar/day']]) {
        assert.strictEqual(byId[permissionForRequest(m, p)].access, 'read', `${m} ${p} devrait être en lecture`);
    }
});
