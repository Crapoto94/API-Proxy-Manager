// Séparation base opérationnelle / base des journaux (db.js) : création, migration, idempotence.
// Lancer : node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const setupDb = require('../db');
const { dbPaths } = require('../db');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'apm-dbsplit-'));
const tablesIn = async (db, schema) => (await db.all(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table'`)).map(r => r.name);

async function openWith(mainPath, logsPath) {
    process.env.DB_PATH = mainPath;
    if (logsPath) process.env.LOGS_DB_PATH = logsPath; else delete process.env.LOGS_DB_PATH;
    return setupDb();
}

test.after(() => { delete process.env.DB_PATH; delete process.env.LOGS_DB_PATH; });

test('dbPaths : logs.sqlite à côté de DB_PATH par défaut, LOGS_DB_PATH prioritaire', () => {
    const dir = tmpDir();
    process.env.DB_PATH = path.join(dir, 'a.sqlite');
    delete process.env.LOGS_DB_PATH;
    assert.deepStrictEqual(dbPaths(), { main: path.join(dir, 'a.sqlite'), logs: path.join(dir, 'logs.sqlite') });
    process.env.LOGS_DB_PATH = path.join(dir, 'j.sqlite');
    assert.strictEqual(dbPaths().logs, path.join(dir, 'j.sqlite'));
    fs.rmSync(dir, { recursive: true, force: true });
});

test('base neuve : tables de journaux dans logs uniquement, WAL, origin/origin_id, requêtes non qualifiées', async () => {
    const dir = tmpDir();
    const db = await openWith(path.join(dir, 'database.sqlite'));
    try {
        assert.ok(fs.existsSync(path.join(dir, 'logs.sqlite')));
        const main = await tablesIn(db, 'main'), logs = await tablesIn(db, 'logs');
        for (const t of ['proxy_logs', 'proxy_logs_daily', 'admin_audit']) {
            assert.ok(logs.includes(t), `${t} dans logs`);
            assert.ok(!main.includes(t), `${t} absente de main`);
        }
        assert.ok(main.includes('users'));
        assert.strictEqual((await db.get('PRAGMA main.journal_mode')).journal_mode, 'wal');
        assert.strictEqual((await db.get('PRAGMA logs.journal_mode')).journal_mode, 'wal');
        assert.strictEqual((await db.get('PRAGMA logs.auto_vacuum')).auto_vacuum, 2);
        const cols = (await db.all('PRAGMA logs.table_info(proxy_logs)')).map(c => c.name);
        for (const c of ['response_payload', 'duration_ms', 'origin', 'origin_id']) assert.ok(cols.includes(c), c);
        const idx = (await db.all('PRAGMA logs.index_list(proxy_logs)')).find(i => i.name === 'ux_proxy_logs_origin');
        assert.ok(idx && idx.unique === 1);

        // Écriture sans préfixe → résolue dans logs
        await db.run("INSERT INTO proxy_logs (app_id, endpoint, method, status) VALUES (1, '/x', 'GET', 200)");
        assert.strictEqual((await db.get('SELECT COUNT(*) n FROM logs.proxy_logs')).n, 1);
        // Unicité (origin, origin_id) pour les lignes répliquées ; les lignes locales (NULL) ne se gênent pas
        await db.run("INSERT INTO proxy_logs (endpoint, status) VALUES ('/y', 200)");
        await db.run("INSERT INTO admin_audit (actor, origin, origin_id) VALUES ('a', 'node2', 5)");
        await assert.rejects(db.run("INSERT INTO admin_audit (actor, origin, origin_id) VALUES ('b', 'node2', 5)"), /UNIQUE/);
    } finally { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('migration depuis une base unique : copie, suppression de main, idempotente', async () => {
    const dir = tmpDir(), mainPath = path.join(dir, 'database.sqlite');
    // Ancienne base : journaux dans main (ancien schéma, avec clé étrangère)
    const old = await open({ filename: mainPath, driver: sqlite3.Database });
    await old.exec(`
        CREATE TABLE external_apps (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, api_key TEXT UNIQUE, is_active INTEGER DEFAULT 1);
        CREATE TABLE proxy_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id INTEGER, endpoint TEXT, method TEXT, query_params TEXT,
            payload TEXT, status INTEGER, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP, response_payload TEXT,
            FOREIGN KEY(app_id) REFERENCES external_apps(id));
        CREATE INDEX idx_proxy_logs_timestamp ON proxy_logs(timestamp);
        CREATE TABLE proxy_logs_daily (day TEXT NOT NULL, app_id INTEGER, endpoint TEXT NOT NULL, method TEXT,
            total INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, last_status INTEGER, UNIQUE(day, app_id, endpoint, method));
        CREATE TABLE admin_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, ts DATETIME DEFAULT CURRENT_TIMESTAMP,
            actor TEXT, action TEXT, target TEXT, method TEXT, path TEXT, status INTEGER, details TEXT, ip TEXT);
        INSERT INTO external_apps (name, api_key) VALUES ('app', 'k');
        INSERT INTO proxy_logs (id, app_id, endpoint, method, status, response_payload) VALUES (10, 1, '/a', 'GET', 200, 'r1'), (11, 1, '/b', 'POST', 500, 'r2');
        INSERT INTO proxy_logs_daily (day, app_id, endpoint, method, total, errors) VALUES ('2025-01-01', 1, '/a', 'GET', 7, 1);
        INSERT INTO admin_audit (actor, action) VALUES ('admin', 'Création de clé API');
    `);
    await old.close();

    let db = await openWith(mainPath);
    try {
        const main = await tablesIn(db, 'main');
        for (const t of ['proxy_logs', 'proxy_logs_daily', 'admin_audit']) assert.ok(!main.includes(t), `${t} retirée de main`);
        assert.deepStrictEqual(await db.all('SELECT id, endpoint, response_payload, origin FROM proxy_logs ORDER BY id'),
            [{ id: 10, endpoint: '/a', response_payload: 'r1', origin: null }, { id: 11, endpoint: '/b', response_payload: 'r2', origin: null }]);
        assert.strictEqual((await db.get('SELECT total FROM proxy_logs_daily')).total, 7);
        assert.strictEqual((await db.get('SELECT actor FROM admin_audit')).actor, 'admin');
        // Les nouveaux id continuent après les anciens (AUTOINCREMENT)
        const r = await db.run("INSERT INTO proxy_logs (endpoint, status) VALUES ('/c', 200)");
        assert.ok(r.lastID > 11);
        assert.strictEqual((await db.get('SELECT COUNT(*) n FROM external_apps')).n, 1);
    } finally { await db.close(); }

    // 2e démarrage : rien à migrer, données intactes
    db = await openWith(mainPath);
    try {
        assert.strictEqual((await db.get('SELECT COUNT(*) n FROM proxy_logs')).n, 3);
        assert.ok(!(await tablesIn(db, 'main')).includes('proxy_logs'));
    } finally { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reprise : table encore dans main alors que logs est rempli → supprimée si déjà copiée, sinon renommée', async () => {
    const dir = tmpDir(), mainPath = path.join(dir, 'database.sqlite');
    let db = await openWith(mainPath);
    await db.run("INSERT INTO proxy_logs (id, endpoint, status) VALUES (1, '/a', 200), (2, '/b', 200)");
    await db.run("INSERT INTO admin_audit (id, actor) VALUES (1, 'x')");
    // Simule une copie faite mais main non nettoyée (proxy_logs) et une ancienne base restaurée (admin_audit plus récente dans main)
    await db.exec(`
        CREATE TABLE main.proxy_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, endpoint TEXT, status INTEGER);
        INSERT INTO main.proxy_logs (id, endpoint, status) VALUES (1, '/a', 200), (2, '/b', 200);
        CREATE TABLE main.admin_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT);
        INSERT INTO main.admin_audit (id, actor) VALUES (1, 'x'), (2, 'y'), (3, 'z');
    `);
    await db.close();

    db = await openWith(mainPath);
    try {
        const main = await tablesIn(db, 'main');
        assert.ok(!main.includes('proxy_logs'));
        assert.ok(!main.includes('admin_audit'));
        assert.ok(main.includes('admin_audit_avant_migration'));
        assert.strictEqual((await db.get('SELECT COUNT(*) n FROM proxy_logs')).n, 2);
        assert.strictEqual((await db.get('SELECT COUNT(*) n FROM admin_audit')).n, 1);       // résolue dans logs
        assert.strictEqual((await db.get('SELECT COUNT(*) n FROM admin_audit_avant_migration')).n, 3);
    } finally { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
