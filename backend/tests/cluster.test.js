// Réplication multi-backend (cluster/replication.js) : capture, application, dernier écrit gagne,
// collisions d'identifiant, contraintes UNIQUE, journaux en ajout seul.
// Lancer : node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const repl = require('../cluster/replication');
const config = require('../cluster/config');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm-cluster-test-'));
const opened = [];

async function makeNode(id) {
    const db = await open({ filename: path.join(dir, `${id}.sqlite`), driver: sqlite3.Database });
    opened.push(db);
    await db.run('ATTACH DATABASE ? AS logs', [path.join(dir, `${id}-logs.sqlite`)]);
    await db.exec(`
        CREATE TABLE external_apps (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, is_active INTEGER DEFAULT 1);
        CREATE TABLE key_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id INTEGER, note TEXT);
        CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE, role TEXT);
        CREATE TABLE app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE mail_settings (id INTEGER PRIMARY KEY CHECK (id = 1), host TEXT);
        CREATE TABLE backup_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT);
        CREATE TABLE logs.proxy_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id INTEGER, endpoint TEXT, origin TEXT, origin_id INTEGER);
        CREATE UNIQUE INDEX logs.ux_proxy_logs_origin ON proxy_logs(origin, origin_id);
        INSERT INTO mail_settings (id, host) VALUES (1, 'smtp');
        INSERT INTO users (id, username, role) VALUES (1, 'admin', 'admin');
    `);
    await repl.ensureMetaTables(db);
    await db.run("INSERT OR REPLACE INTO _cluster_state (k, v) VALUES ('node_id', ?)", [id]);
    await repl.installCapture(db);
    return db;
}

const prios = { n1: 1, n2: 2 };
/** Tire les changements de `from` vers `to` (comme la boucle de synchronisation). */
async function pull(to, toId, from, fromId) {
    const since = await repl.changesCursor(to, fromId);
    const r = await repl.readChanges(from, since, 500);
    return repl.applyBatch(to, r.rows, { self: toId, peer: fromId, selfPriority: prios[toId], peerPriority: prios[fromId], hasLogs: true });
}
const all = (db, sql) => db.all(sql);

test.after(async () => {
    for (const db of opened) await db.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
});

test('configuration : CLUSTER_NODES et jeton en temps constant', () => {
    const n = config.parseNodes('node1|APM principal|http://backend:8001/|https://api||1;node2|Secours|http://b2:8001|https://x/node2|/node2|2;;');
    assert.strictEqual(n.length, 2);
    assert.deepStrictEqual([n[0].internal_url, n[0].console_path, n[1].priority], ['http://backend:8001', '', 2]);
    const old = process.env.CLUSTER_SECRET;
    process.env.CLUSTER_SECRET = 's3cr3t';
    assert.ok(config.tokenOk('s3cr3t'));
    assert.ok(!config.tokenOk('s3cr3T'));
    assert.ok(!config.tokenOk(undefined));
    if (old === undefined) delete process.env.CLUSTER_SECRET; else process.env.CLUSTER_SECRET = old;
});

test('tables répliquées : tables locales et _* exclues', () => {
    assert.ok(repl.isReplicated('external_apps'));
    for (const t of ['backup_runs', 'anomaly_alerts', 'ai_model_status', 'sqlite_sequence', '_changes', 'proxy_logs_avant_migration']) assert.ok(!repl.isReplicated(t), t);
});

test('capture, réplication, dernier écrit gagne, collision et UNIQUE', async () => {
    const a = await makeNode('n1'), b = await makeNode('n2');

    // Capture : insertion / modification / modification sans effet / table locale
    await a.run("INSERT INTO external_apps (name) VALUES ('alpha')");
    await a.run("UPDATE external_apps SET is_active = 0 WHERE name = 'alpha'");
    await a.run("UPDATE external_apps SET is_active = 0 WHERE name = 'alpha'");
    await a.run("INSERT INTO backup_runs (file) VALUES ('x')");
    await a.run("INSERT INTO app_secrets (name, value) VALUES ('jwt', 'k1')");
    const ch = await all(a, 'SELECT tbl, op, pk FROM _changes ORDER BY seq');
    assert.deepStrictEqual(ch.map(c => `${c.op} ${c.tbl} ${c.pk}`), ['insert external_apps [1]', 'update external_apps [1]', 'insert app_secrets ["jwt"]']);

    // Réplication a → b ; rien n'est re-capturé chez b (pas d'écho)
    let r = await pull(b, 'n2', a, 'n1');
    assert.strictEqual(r.applied, 3);
    assert.deepStrictEqual(await b.get('SELECT id, name, is_active FROM external_apps'), { id: 1, name: 'alpha', is_active: 0 });
    assert.strictEqual((await b.get('SELECT value FROM app_secrets')).value, 'k1');
    assert.strictEqual((await b.get('SELECT COUNT(*) n FROM _changes')).n, 0);
    assert.strictEqual((await pull(b, 'n2', a, 'n1')).applied, 0);   // curseur avancé

    // Modification puis suppression côté b → a
    await b.run("UPDATE app_secrets SET value = 'k2' WHERE name = 'jwt'");
    await b.run('DELETE FROM external_apps WHERE id = 1');
    r = await pull(a, 'n1', b, 'n2');
    assert.strictEqual(r.applied, 2);
    assert.strictEqual((await a.get('SELECT value FROM app_secrets')).value, 'k2');
    assert.strictEqual((await a.get('SELECT COUNT(*) n FROM external_apps')).n, 0);
    assert.strictEqual((await a.get("SELECT deleted FROM _rowmeta WHERE tbl = 'external_apps' AND pk = '[1]'")).deleted, 1);

    // Dernier écrit gagne : modification concurrente, la plus récente l'emporte des deux côtés
    await a.run("UPDATE app_secrets SET value = 'from-a' WHERE name = 'jwt'");
    await new Promise(res => setTimeout(res, 15));
    await b.run("UPDATE app_secrets SET value = 'from-b' WHERE name = 'jwt'");
    await pull(a, 'n1', b, 'n2');
    await pull(b, 'n2', a, 'n1');
    assert.strictEqual((await a.get('SELECT value FROM app_secrets')).value, 'from-b');
    assert.strictEqual((await b.get('SELECT value FROM app_secrets')).value, 'from-b');

    // Collision d'identifiant pendant une coupure : même id 2 inséré des deux côtés,
    // avec une ligne fille chez le secours (b).
    await a.run("INSERT INTO external_apps (id, name) VALUES (2, 'app-du-principal')");
    await b.run("INSERT INTO external_apps (id, name) VALUES (2, 'app-du-secours')");
    await b.run("INSERT INTO key_requests (app_id, note) VALUES (2, 'demande secours')");
    await b.run("INSERT INTO logs.proxy_logs (app_id, endpoint) VALUES (2, '/v1/secours')");
    // Le principal tire en premier : il attend (lot arrêté avant le changement en collision)
    r = await pull(a, 'n1', b, 'n2');
    assert.ok(r.blocked, 'le principal doit attendre');
    assert.strictEqual((await a.get('SELECT name FROM external_apps WHERE id = 2')).name, 'app-du-principal');
    // Le secours tire : il renumérote sa ligne (et ses références), puis applique celle du principal
    r = await pull(b, 'n2', a, 'n1');
    assert.ok(!r.blocked);
    const bApps = await all(b, 'SELECT id, name FROM external_apps ORDER BY id');
    assert.deepStrictEqual(bApps, [{ id: 2, name: 'app-du-principal' }, { id: 3, name: 'app-du-secours' }]);
    assert.strictEqual((await b.get("SELECT app_id FROM key_requests WHERE note = 'demande secours'")).app_id, 3);
    assert.strictEqual((await b.get("SELECT app_id FROM logs.proxy_logs WHERE endpoint = '/v1/secours'")).app_id, 3);
    assert.ok((await b.get("SELECT COUNT(*) n FROM _conflicts WHERE detail LIKE '%renumérotée%'")).n >= 1);
    // Le principal reprend : il reçoit la ligne renumérotée et la ligne fille corrigée
    r = await pull(a, 'n1', b, 'n2');
    assert.ok(!r.blocked);
    assert.deepStrictEqual(await all(a, 'SELECT id, name FROM external_apps ORDER BY id'), bApps);
    assert.strictEqual((await a.get("SELECT app_id FROM key_requests WHERE note = 'demande secours'")).app_id, 3);

    // UNIQUE hors clé : même utilisateur créé des deux côtés avec des id différents
    await a.run("INSERT INTO users (id, username, role) VALUES (10, 'bob', 'admin')");
    await b.run("INSERT INTO users (id, username, role) VALUES (11, 'bob', 'user')");
    await pull(a, 'n1', b, 'n2');   // principal : ignore et note le conflit
    assert.deepStrictEqual(await all(a, "SELECT id FROM users WHERE username = 'bob'"), [{ id: 10 }]);
    assert.ok((await a.get("SELECT COUNT(*) n FROM _conflicts WHERE tbl = 'users'")).n >= 1);
    await pull(b, 'n2', a, 'n1');   // secours : remplace sa ligne par celle du principal
    assert.deepStrictEqual(await all(b, "SELECT id, role FROM users WHERE username = 'bob'"), [{ id: 10, role: 'admin' }]);

    // Singleton (CHECK id = 1) : jamais renuméroté, dernier écrit gagne
    await b.run("UPDATE mail_settings SET host = 'smtp2' WHERE id = 1");
    await pull(a, 'n1', b, 'n2');
    assert.strictEqual((await a.get('SELECT host FROM mail_settings')).host, 'smtp2');

    // Journaux : ajout seul, sans doublon ni écho
    await a.run("INSERT INTO logs.proxy_logs (app_id, endpoint) VALUES (2, '/v1/a1'), (2, '/v1/a2')");
    for (let i = 0; i < 2; i++) {
        const since = await repl.logsCursor(b, 'proxy_logs', 'n1');
        const rows = (await repl.readLogs(a, 'proxy_logs', i ? 0 : since, 100)).rows;   // 2e passage : relecture complète
        await repl.applyLogs(b, 'proxy_logs', rows, 'n1');
    }
    assert.strictEqual((await b.get("SELECT COUNT(*) n FROM logs.proxy_logs WHERE origin = 'n1'")).n, 2);
    const back = await repl.readLogs(b, 'proxy_logs', 0, 100);
    assert.ok(back.rows.every(x => x.origin === null), 'seules les lignes locales sont servies');
    assert.strictEqual(back.rows.length, 1);
});
