// Relais vers les services du DSIHUB (/api/v1/dsihub/…) face à un faux DSIHUB local : aucun appel externe.
// Lancer : node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');

const { hashKey } = require('../key_policy');
const APPS = {
    [hashKey('CLE-TICKETS')]: { id: 1, name: 'Appli tickets', is_active: 1, authorized_routes: JSON.stringify(['dsihub_tickets']) },
    [hashKey('CLE-TOUT')]: { id: 2, name: 'Accès total', is_active: 1, authorized_routes: JSON.stringify(['*']) },
    [hashKey('CLE-MAIL')]: { id: 3, name: 'Autre', is_active: 1, authorized_routes: JSON.stringify(['mail_send']) },
};
const CLE_DSIHUB = 'dsk_cle-de-service-de-l-apm-0123456789';

// Base simulée : seulement ce que proxy.js, secrets.js et routes/dsihub.js lisent ou écrivent.
const secrets = {};
const reglages = { id: 1, is_enabled: 0, base_url: null, api_key_enc: null };
const fakeDb = {
    async exec() {},
    async get(sql, params = []) {
        if (/security_settings/.test(sql)) return { trust_proxies_enabled: 0 };
        if (/external_apps/.test(sql)) return APPS[params[0]];
        if (/app_secrets/.test(sql)) return secrets[params[0]] ? { value: secrets[params[0]] } : undefined;
        if (/dsihub_settings/.test(sql)) return { ...reglages };
        return null;
    },
    async all() { return []; },
    async run(sql, params = []) {
        if (/INSERT OR IGNORE INTO app_secrets/.test(sql)) secrets[params[0]] = secrets[params[0]] || params[1];
        else if (/INSERT OR IGNORE INTO dsihub_settings/.test(sql)) reglages.base_url = reglages.base_url || 'http://defaut';
        else if (/UPDATE dsihub_settings SET is_enabled/.test(sql)) Object.assign(reglages, { is_enabled: params[0], base_url: params[1] });
        else if (/UPDATE dsihub_settings SET api_key_enc/.test(sql)) reglages.api_key_enc = params[0];
        return { lastID: 1 };
    },
};

// Faux DSIHUB : passerelle par clé (X-API-Key exacte, GET seulement), comme celle d'AppDSI.
const recus = [];
let dsihub, apm, base, admin;
test.before(async () => {
    const d = express();
    d.get('/api/health', (req, res) => res.json({ ok: true }));
    d.use('/api', (req, res) => {
        recus.push({ method: req.method, path: req.path, query: req.query, key: req.headers['x-api-key'] });
        if (req.headers['x-api-key'] !== CLE_DSIHUB) return res.status(401).json({ error: 'Clé API invalide' });
        if (req.path.startsWith('/tickets')) return res.json({ tickets: [{ id: 12 }], path: req.path, query: req.query });
        if (req.path.startsWith('/documents/fichier')) return res.type('application/pdf').send(Buffer.from('%PDF-1.4'));
        return res.status(403).json({ error: "Ce chemin n'est pas exposé via clé API" });
    });
    await new Promise((r) => { dsihub = d.listen(0, r); });

    const app = express();
    app.use(express.json());
    require('../routes/proxy')(app, fakeDb, (req, res, next) => { req.user = { username: 'test' }; next(); });
    await require('../routes/dsihub')(app, fakeDb, (req, res, next) => { req.user = { username: 'test' }; next(); });
    await new Promise((r) => { apm = app.listen(0, r); });
    base = `http://127.0.0.1:${apm.address().port}/api/v1`;
    admin = `http://127.0.0.1:${apm.address().port}/api/admin/dsihub`;
});
test.after(() => { apm.close(); dsihub.close(); });
test.beforeEach(() => { recus.length = 0; });

const get = (path, key, method = 'GET') => fetch(base + path, { method, headers: key ? { 'X-API-KEY': key } : {} });
const configurer = (body) => fetch(`${admin}/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('relais désactivé : 503, le DSIHUB n\'est pas appelé', async () => {
    const r = await get('/dsihub/tickets', 'CLE-TICKETS');
    assert.strictEqual(r.status, 503);
    assert.strictEqual(recus.length, 0);
});

test('configuration : clé contrôlée, conservée chiffrée, jamais renvoyée', async () => {
    assert.strictEqual((await configurer({ is_enabled: true, base_url: 'http://x', api_key: 'pas-une-cle' })).status, 400);
    const r = await configurer({ is_enabled: true, base_url: `http://127.0.0.1:${dsihub.address().port}/`, api_key: CLE_DSIHUB });
    assert.strictEqual(r.status, 200);
    assert.ok(reglages.api_key_enc && !reglages.api_key_enc.includes(CLE_DSIHUB));
    assert.ok(!reglages.base_url.endsWith('/'));
    const s = await (await fetch(`${admin}/settings`)).json();
    assert.strictEqual(s.has_key, true);
    assert.ok(!JSON.stringify(s).includes(CLE_DSIHUB));
    assert.ok(s.services.some((x) => x.id === 'dsihub_tickets'));
});

test('test de connexion : DSIHUB joignable et clé acceptée', async () => {
    const t = await (await fetch(`${admin}/test`, { method: 'POST' })).json();
    assert.strictEqual(t.joignable, true);
    assert.strictEqual(t.cle.ok, true);
});

test('droit du service : relayé avec la clé de l\'APM, chemin et paramètres conservés', async () => {
    const r = await get('/dsihub/tickets/12?statut=ouvert', 'CLE-TICKETS');
    assert.strictEqual(r.status, 200);
    const body = await r.json();
    assert.strictEqual(body.path, '/tickets/12');
    assert.deepStrictEqual(body.query, { statut: 'ouvert' });
    assert.strictEqual(r.headers.get('x-dsihub-service'), 'tickets');
    assert.strictEqual(recus[0].key, CLE_DSIHUB);
});

test('sans le droit du service : 403 avant tout appel au DSIHUB', async () => {
    assert.strictEqual((await get('/dsihub/rh/agents', 'CLE-TICKETS')).status, 403);
    assert.strictEqual((await get('/dsihub/admin/rh/agents', 'CLE-TICKETS')).status, 403);
    assert.strictEqual((await get('/dsihub/tickets', 'CLE-MAIL')).status, 403);
    assert.strictEqual((await get('/dsihub/tickets')).status, 401);
    assert.strictEqual(recus.length, 0);
});

test('chemin détourné (.., encodé, antislash) : refusé, même avec l\'accès total', async () => {
    // Requêtes HTTP brutes : fetch normaliserait lui-même « .. » et « %2e%2e » avant l'envoi.
    const brut = (path, key) => new Promise((resolve, reject) => {
        const req = require('http').request({ host: '127.0.0.1', port: apm.address().port, path: '/api/v1' + path, headers: { 'X-API-KEY': key } },
            (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
        req.on('error', reject);
        req.end();
    });
    for (const p of ['/dsihub/tickets/../rh/agents', '/dsihub/tickets/%2e%2e/rh', '/dsihub/tickets/..%5Crh', '/dsihub/tickets/a%2Fb']) {
        const s1 = await brut(p, 'CLE-TICKETS');
        assert.ok([403, 404].includes(s1), `${p} : ${s1}`);
        const s2 = await brut(p, 'CLE-TOUT');
        assert.ok([403, 404].includes(s2), `${p} (accès total) : ${s2}`);
    }
    assert.strictEqual(recus.length, 0);
});

test('service inconnu : 404 ; écriture : 405 ; rien n\'est relayé', async () => {
    assert.strictEqual((await get('/dsihub/inexistant', 'CLE-TOUT')).status, 404);
    assert.strictEqual((await get('/dsihub/tickets', 'CLE-TICKETS', 'POST')).status, 405);
    assert.strictEqual((await get('/dsihub/tickets/12', 'CLE-TICKETS', 'DELETE')).status, 405);
    assert.strictEqual(recus.length, 0);
});

test('réponse binaire (document) transmise telle quelle', async () => {
    APPS[hashKey('CLE-DOCS')] = { id: 4, name: 'Docs', is_active: 1, authorized_routes: JSON.stringify(['dsihub_documents']) };
    const r = await get('/dsihub/documents/fichier/3', 'CLE-DOCS');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'application/pdf');
    assert.strictEqual(Buffer.from(await r.arrayBuffer()).toString(), '%PDF-1.4');
});
