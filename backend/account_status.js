/**
 * Désactivation des comptes de la console (sans suppression).
 *
 * Un compte désactivé ne peut plus se connecter (ni en AD, ni en local) et ses sessions en cours
 * sont refusées dès la requête suivante (liste des comptes désactivés gardée en mémoire,
 * relue toutes les 30 s et à chaque changement).
 */
let disabled = new Set();
let dbRef = null;

async function refresh() {
    if (!dbRef) return;
    const rows = await dbRef.all('SELECT id FROM users WHERE is_disabled = 1').catch(() => []);
    disabled = new Set(rows.map(r => r.id));
}

async function setup(db) {
    dbRef = db;
    const cols = (await db.all('PRAGMA table_info(users)')).map(c => c.name);
    for (const [c, t] of [['is_disabled', 'INTEGER DEFAULT 0'], ['disabled_at', 'DATETIME'], ['disabled_by', 'TEXT'], ['created_at', 'DATETIME']]) {
        if (!cols.includes(c)) await db.exec(`ALTER TABLE users ADD COLUMN ${c} ${t}`);
    }
    await refresh();
    setInterval(() => refresh().catch(() => {}), 30000);
}

const isDisabled = (id) => disabled.has(Number(id));

module.exports = { setup, refresh, isDisabled };
