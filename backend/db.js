const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const path = require('path');

/**
 * Deux fichiers SQLite :
 *  - base opérationnelle (DB_PATH, défaut backend/database.sqlite) : configuration, clés, utilisateurs… ;
 *  - base des journaux (LOGS_DB_PATH, défaut logs.sqlite dans le même dossier que DB_PATH), attachée
 *    sous le nom de schéma `logs` : proxy_logs, proxy_logs_daily, admin_audit.
 * Les requêtes existantes écrivent ces tables SANS préfixe : comme elles n'existent plus dans main,
 * SQLite les résout dans `logs`. Seuls les CREATE / ALTER / index sont qualifiés `logs.`.
 */
function dbPaths() {
    const main = path.resolve(process.env.DB_PATH || path.join(__dirname, 'database.sqlite'));
    const logs = path.resolve(process.env.LOGS_DB_PATH || path.join(path.dirname(main), 'logs.sqlite'));
    return { main, logs };
}

// Tables déplacées vers la base des journaux.
const LOG_TABLES = ['proxy_logs', 'proxy_logs_daily', 'admin_audit'];

// Schéma des tables de journaux (dans `logs`). origin / origin_id : NULL = ligne produite par ce
// backend ; sinon identifiant du backend d'origine et id de la ligne chez lui (réplication).
// Pas de FOREIGN KEY vers external_apps : une contrainte entre deux fichiers n'a pas de sens.
const LOG_SCHEMA = `
    CREATE TABLE IF NOT EXISTS logs.proxy_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER,
        endpoint TEXT,
        method TEXT,
        query_params TEXT,
        payload TEXT,
        status INTEGER,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        response_payload TEXT,
        duration_ms INTEGER,
        origin TEXT,
        origin_id INTEGER
    );

    -- Archive agrégée des journaux anciens (voir log_maintenance.js) : une ligne par
    -- jour × application × route × méthode, avec le nombre d'appels et d'erreurs.
    CREATE TABLE IF NOT EXISTS logs.proxy_logs_daily (
        day TEXT NOT NULL,
        app_id INTEGER,
        endpoint TEXT NOT NULL,
        method TEXT,
        total INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        last_status INTEGER,
        UNIQUE(day, app_id, endpoint, method)
    );

    -- Journal des actions d'administration (voir admin_audit.js).
    CREATE TABLE IF NOT EXISTS logs.admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts DATETIME DEFAULT CURRENT_TIMESTAMP,
        actor TEXT, action TEXT, target TEXT, method TEXT, path TEXT, status INTEGER, details TEXT, ip TEXT,
        origin TEXT,
        origin_id INTEGER
    );
`;

// Colonnes ajoutées après coup (fichier journaux créé par une version antérieure).
const LOG_COLUMNS = [
    ['proxy_logs', 'response_payload', 'TEXT'],
    ['proxy_logs', 'duration_ms', 'INTEGER'],
    ['proxy_logs', 'origin', 'TEXT'],
    ['proxy_logs', 'origin_id', 'INTEGER'],
    ['admin_audit', 'origin', 'TEXT'],
    ['admin_audit', 'origin_id', 'INTEGER'],
];

// Index créés APRÈS la migration (insertion en masse plus rapide sans index).
const LOG_INDEXES = `
    -- Index de proxy_logs : sans eux, l'affichage des derniers journaux (tableau de
    -- bord, page Journaux) relisait toute la table (2 Go en prod, ~18 s) pour trier.
    CREATE INDEX IF NOT EXISTS logs.idx_proxy_logs_timestamp ON proxy_logs(timestamp);
    -- Index « couvrant » des statistiques d'usage (routes/usage.js) : les agrégats
    -- se calculent sans lire les lignes, donc sans toucher aux gros payloads.
    CREATE INDEX IF NOT EXISTS logs.idx_proxy_logs_stats ON proxy_logs(timestamp, app_id, status, method, endpoint, duration_ms);
    CREATE INDEX IF NOT EXISTS logs.idx_proxy_logs_app_id ON proxy_logs(app_id, id);
    CREATE INDEX IF NOT EXISTS logs.idx_proxy_logs_status ON proxy_logs(status, id);
    CREATE UNIQUE INDEX IF NOT EXISTS logs.ux_proxy_logs_origin ON proxy_logs(origin, origin_id);
    CREATE INDEX IF NOT EXISTS logs.idx_proxy_logs_daily_day ON proxy_logs_daily(day);
    CREATE INDEX IF NOT EXISTS logs.idx_admin_audit_ts ON admin_audit(id);
    CREATE UNIQUE INDEX IF NOT EXISTS logs.ux_admin_audit_origin ON admin_audit(origin, origin_id);
`;

/** Crochet facultatif du lot cluster (instantané depuis un pair pour un nœud vide). */
async function runBootstrapHook(paths) {
    let hook;
    try {
        hook = require('./cluster/bootstrap');
    } catch (e) {
        // Module absent : on ignore. Toute autre erreur (y compris un module manquant
        // À L'INTÉRIEUR de bootstrap.js, dont le message cite un autre nom) est propagée.
        const first = String((e && e.message) || '').split('\n')[0];
        if (e && e.code === 'MODULE_NOT_FOUND' && first.includes("'./cluster/bootstrap'")) return;
        throw e;
    }
    if (hook && typeof hook.beforeOpen === 'function') {
        await hook.beforeOpen({ mainPath: paths.main, logsPath: paths.logs });
    }
}

const hasTable = async (db, schema, t) =>
    !!(await db.get(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`, [t]));
const columnsOf = async (db, schema, t) =>
    (await db.all(`PRAGMA ${schema}.table_info(${t})`)).map(c => c.name);

/**
 * Migration unique : déplace les tables de journaux de main vers logs.
 * Par table, copie + suppression dans une même transaction (reprise sûre si interrompue).
 * Si logs contient déjà des lignes (copie déjà faite avant un arrêt brutal, ou ancienne base
 * restaurée), la table de main est soit supprimée (même contenu), soit renommée
 * `<table>_avant_migration` : on ne perd jamais de données et main ne masque jamais logs
 * (une table non qualifiée est cherchée dans main avant les bases attachées).
 * Retourne le nombre de tables traitées.
 */
async function migrateLogTables(db) {
    let moved = 0;
    for (const t of LOG_TABLES) {
        if (!(await hasTable(db, 'main', t))) continue;
        const t0 = Date.now();
        const mainCols = await columnsOf(db, 'main', t);
        const logCols = new Set(await columnsOf(db, 'logs', t));
        const cols = mainCols.filter(c => logCols.has(c)).map(c => `"${c}"`).join(', ');
        const hasId = mainCols.includes('id');
        await db.exec('BEGIN IMMEDIATE');
        try {
            const agg = `COUNT(*) n${hasId ? ', MAX(id) m' : ''}`;
            const src = await db.get(`SELECT ${agg} FROM main.${t}`);
            const dst = await db.get(`SELECT ${agg} FROM logs.${t}`);
            if (dst.n === 0) {
                await db.run(`INSERT INTO logs.${t} (${cols}) SELECT ${cols} FROM main.${t}`);
                await db.exec(`DROP TABLE main.${t}`);
                console.log(`[DB] ${t} : ${src.n} ligne(s) déplacée(s) vers la base des journaux (${Date.now() - t0} ms)`);
            } else if (dst.n >= src.n && (!hasId || (dst.m || 0) >= (src.m || 0))) {
                await db.exec(`DROP TABLE main.${t}`);
                console.log(`[DB] ${t} : déjà présente dans la base des journaux (${dst.n} ligne(s)), copie de main (${src.n}) supprimée`);
            } else {
                let name = `${t}_avant_migration`, i = 1;
                while (await hasTable(db, 'main', name)) name = `${t}_avant_migration_${++i}`;
                await db.exec(`ALTER TABLE main.${t} RENAME TO "${name}"`);
                console.warn(`[DB] ${t} : la base des journaux contient déjà ${dst.n} ligne(s) ; les ${src.n} ligne(s) de main sont conservées dans main.${name} (à fusionner manuellement si besoin)`);
            }
            await db.exec('COMMIT');
            moved++;
        } catch (e) {
            await db.exec('ROLLBACK').catch(() => {});
            throw e;
        }
    }
    return moved;
}

async function setupDb() {
    const paths = dbPaths();
    await runBootstrapHook(paths);

    const db = await open({
        // DB_PATH : permet de pointer une autre base (tests sur une copie) ; défaut inchangé.
        filename: paths.main,
        driver: sqlite3.Database
    });

    // Réglages de performance SQLite :
    // - busy_timeout : attend un verrou au lieu d'échouer en SQLITE_BUSY ;
    // - cache 64 Mo et tables temporaires en mémoire (tris, COUNT sur sous-requête).
    await db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA cache_size = -65536;
        PRAGMA temp_store = MEMORY;
    `);

    // Base des journaux, attachée sous le schéma `logs`.
    await db.run('ATTACH DATABASE ? AS logs', [paths.logs]);
    if (!(await db.get('SELECT 1 FROM logs.sqlite_master LIMIT 1'))) {
        // Fichier neuf : auto_vacuum incrémental d'emblée (doit précéder la 1re table), la
        // maintenance des journaux rendra la place au disque sans VACUUM complet.
        await db.exec('PRAGMA logs.auto_vacuum = INCREMENTAL');
    }
    await db.exec(LOG_SCHEMA);
    for (const [t, c, type] of LOG_COLUMNS) {
        if (!(await columnsOf(db, 'logs', t)).includes(c)) {
            await db.run(`ALTER TABLE logs.${t} ADD COLUMN ${c} ${type}`);
            console.log(`[DB] Colonne ${c} ajoutée à logs.${t}`);
        }
    }

    // Migration depuis l'ancienne base unique. Faite AVANT le passage en WAL : en mode
    // journal classique, une transaction sur deux fichiers attachés reste atomique.
    const moved = await migrateLogTables(db);
    if (moved) {
        const t0 = Date.now();
        console.log('[DB] Compactage de la base opérationnelle (VACUUM)…');
        await db.exec('VACUUM main');
        console.log(`[DB] Base opérationnelle compactée (${Date.now() - t0} ms)`);
    }
    await db.exec(LOG_INDEXES);

    // WAL sur les deux bases : lectures sans bloquer les écritures. Le dossier entier des
    // données est monté (docker), les fichiers -wal / -shm sont donc conservés.
    await db.exec('PRAGMA main.journal_mode = WAL');
    await db.exec('PRAGMA logs.journal_mode = WAL');

    // Ensure core tables exist (in case of fresh start)
    // Most tables will already be there from the copy
    
    await db.exec(`
        CREATE TABLE IF NOT EXISTS roles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE,
            permissions TEXT
        );

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE,
            password TEXT,
            role TEXT DEFAULT 'user',
            email TEXT,
            is_ad INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE,
            libelle TEXT,
            content TEXT
        );

        CREATE TABLE IF NOT EXISTS email_templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE,
            subject TEXT,
            content TEXT
        );

        CREATE TABLE IF NOT EXISTS mail_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            smtp_host TEXT,
            smtp_port INTEGER,
            smtp_user TEXT,
            smtp_pass TEXT,
            smtp_secure TEXT,
            sender_name TEXT,
            sender_email TEXT,
            global_enable INTEGER DEFAULT 1,
            template_html TEXT,
            use_api INTEGER DEFAULT 0,
            api_key TEXT,
            api_url TEXT,
            proxy_host TEXT,
            proxy_port TEXT,
            footer_line1 TEXT,
            footer_line2 TEXT,
            footer_line3 TEXT,
            footer_color TEXT
        );

        CREATE TABLE IF NOT EXISTS frizbi_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            api_url TEXT,
            client_id TEXT,
            client_secret TEXT,
            sender_id TEXT,
            is_enabled INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS ad_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            host TEXT,
            port INTEGER,
            bind_dn TEXT,
            bind_password TEXT,
            base_dn TEXT,
            is_enabled INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS azure_ad_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            client_id TEXT,
            client_secret TEXT,
            tenant_id TEXT,
            redirect_uri TEXT,
            is_enabled INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS oracle_settings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT UNIQUE,
            host TEXT,
            port INTEGER,
            service_name TEXT,
            connectString TEXT,
            username TEXT,
            password TEXT,
            is_enabled INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS oracle_sync_config (
            type TEXT PRIMARY KEY,
            table_name TEXT,
            columns TEXT,
            last_sync TEXT
        );

        CREATE TABLE IF NOT EXISTS rh_sync_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            level TEXT,
            message TEXT,
            details TEXT
        );

        CREATE TABLE IF NOT EXISTS external_apps (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE,
            api_key TEXT UNIQUE,
            is_active INTEGER DEFAULT 1,
            authorized_routes TEXT DEFAULT '["*"]',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS security_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            trust_proxies_enabled INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS trusted_ips (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ip_address TEXT UNIQUE,
            description TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS o365_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            tenant_id TEXT,
            client_id TEXT,
            client_secret TEXT,
            mailbox TEXT,
            is_enabled INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS o365_messages (
            id TEXT PRIMARY KEY,
            subject TEXT,
            from_name TEXT,
            from_email TEXT,
            received_at DATETIME,
            body_preview TEXT,
            is_processed INTEGER DEFAULT 0,
            harvested_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        -- Sophos Central (antispam Sophos Email + XDR Query) : identifiant API "Service
        -- Principal". tenant_id et data_region sont renseignés automatiquement via whoami.
        CREATE TABLE IF NOT EXISTS sophos_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            client_id TEXT,
            client_secret TEXT,
            tenant_id TEXT,
            data_region TEXT,
            is_enabled INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS glpi_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            url TEXT,
            app_token TEXT,
            user_token TEXT,
            login TEXT,
            password TEXT,
            is_enabled INTEGER DEFAULT 0
        );

        -- Paramétrage IA (mêmes fournisseurs/paramètres que l'outil analyse-mail : Groq,
        -- NVIDIA NIM, Ollama, plus deux fournisseurs LOCAUX : vLLM Qwen3-Omni (LLM
        -- multimodal) et Faster-Whisper (transcription audio STT)). ai_models : un modèle
        -- nommé par fournisseur (plusieurs possibles). ai_model_status : résultat du dernier
        -- test (manuel ou planifié toutes les heures) par modèle, consulté par l'API externe
        -- sans re-tester en direct.
        CREATE TABLE IF NOT EXISTS ai_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            groq_api_key TEXT,
            nvidia_api_key TEXT,
            ollama_url TEXT,
            ollama_enabled INTEGER DEFAULT 0,
            vllm_url TEXT DEFAULT 'http://10.103.130.166:8090/v1',
            vllm_enabled INTEGER DEFAULT 1,
            whisper_url TEXT DEFAULT 'http://10.103.130.166:8091/v1',
            whisper_enabled INTEGER DEFAULT 1,
            default_model_id INTEGER,
            query_timeout_ms INTEGER DEFAULT 300000,
            max_tokens INTEGER DEFAULT 16000
        );

        CREATE TABLE IF NOT EXISTS ai_models (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider TEXT NOT NULL,
            name TEXT NOT NULL,
            model TEXT NOT NULL,
            is_active INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS ai_model_status (
            model_id INTEGER PRIMARY KEY,
            status TEXT DEFAULT 'unknown',
            message TEXT,
            latency_ms INTEGER,
            tested_at DATETIME,
            FOREIGN KEY(model_id) REFERENCES ai_models(id) ON DELETE CASCADE
        );
    `);

    // Migration to add authorized_routes if it doesn't exist (for existing databases)
    try {
        await db.run('ALTER TABLE external_apps ADD COLUMN authorized_routes TEXT DEFAULT \'["*"]\'');
    } catch (e) {
        // Column probably already exists
    }

    try {
        await db.run('ALTER TABLE users ADD COLUMN is_ad INTEGER DEFAULT 0');
    } catch (e) {
        // Column probably already exists
    }

    // Délai d'attente (ms) pour /api/v1/ai/query — configurable, car une IA locale
    // (Ollama, gros modèle) peut être bien plus lente que les API cloud (Groq/NVIDIA).
    // Défaut 300000 (5 min), au lieu des 60000 auparavant codés en dur dans runAiQuery.
    try {
        await db.run('ALTER TABLE ai_settings ADD COLUMN query_timeout_ms INTEGER DEFAULT 300000');
        console.log('[DB] Colonne query_timeout_ms ajoutée à ai_settings');
    } catch (e) {
        // Column probably already exists
    }

    // Longueur max de réponse (max_tokens) — configurable, car codée en dur à 4000
    // auparavant (callOpenAiCompatible) : trop court pour un modèle local puissant
    // (ex. gros modèle tournant sur du matériel dédié en local) dont les réponses se
    // faisaient couper ("⚠️ Réponse tronquée..."), sans lien avec un coût API à limiter.
    try {
        await db.run('ALTER TABLE ai_settings ADD COLUMN max_tokens INTEGER DEFAULT 16000');
        console.log('[DB] Colonne max_tokens ajoutée à ai_settings');
    } catch (e) {
        // Column probably already exists
    }

    // Fournisseurs IA locaux (matériel dédié sur le réseau interne) : vLLM Qwen3-Omni
    // (LLM multimodal) et Faster-Whisper (transcription audio STT). Mêmes paramètres que
    // les autres fournisseurs (URL + activation), préremplis avec l'infrastructure connue.
    try {
        await db.run("ALTER TABLE ai_settings ADD COLUMN vllm_url TEXT DEFAULT 'http://10.103.130.166:8090/v1'");
        console.log('[DB] Colonne vllm_url ajoutée à ai_settings');
    } catch (e) {
        // Column probably already exists
    }

    try {
        await db.run('ALTER TABLE ai_settings ADD COLUMN vllm_enabled INTEGER DEFAULT 1');
        console.log('[DB] Colonne vllm_enabled ajoutée à ai_settings');
    } catch (e) {
        // Column probably already exists
    }

    try {
        await db.run("ALTER TABLE ai_settings ADD COLUMN whisper_url TEXT DEFAULT 'http://10.103.130.166:8091/v1'");
        console.log('[DB] Colonne whisper_url ajoutée à ai_settings');
    } catch (e) {
        // Column probably already exists
    }

    try {
        await db.run('ALTER TABLE ai_settings ADD COLUMN whisper_enabled INTEGER DEFAULT 1');
        console.log('[DB] Colonne whisper_enabled ajoutée à ai_settings');
    } catch (e) {
        // Column probably already exists
    }

    // Insert default mail settings if not exists
    await db.run('INSERT OR IGNORE INTO mail_settings (id) VALUES (1)');
    await db.run('INSERT OR IGNORE INTO frizbi_settings (id) VALUES (1)');
    await db.run('INSERT OR IGNORE INTO ad_settings (id) VALUES (1)');
    await db.run('INSERT OR IGNORE INTO azure_ad_settings (id) VALUES (1)');
    await db.run('INSERT OR IGNORE INTO oracle_settings (type) VALUES (\'RH\')');
    await db.run('INSERT OR IGNORE INTO oracle_settings (type) VALUES (\'FINANCES\')');
    await db.run('INSERT OR IGNORE INTO security_settings (id) VALUES (1)');
    await db.run('INSERT OR IGNORE INTO o365_settings (id) VALUES (1)');
    await db.run('INSERT OR IGNORE INTO glpi_settings (id) VALUES (1)');
    await db.run('INSERT OR IGNORE INTO sophos_settings (id) VALUES (1)');
    await db.run('INSERT OR IGNORE INTO ai_settings (id) VALUES (1)');

    // Seed des deux IA locales par défaut : vLLM Qwen3-Omni (LLM multimodal) et
    // Faster-Whisper (STT). Insérées une seule fois (si aucun modèle de ce fournisseur
    // n'existe déjà), pour qu'elles apparaissent d'emblée dans l'écran Paramétrage IA et
    // dans /api/v1/ai/models. L'identifiant technique de vLLM est celui réellement exposé
    // par son /v1/models.
    const vllmCount = await db.get("SELECT COUNT(*) as c FROM ai_models WHERE provider = 'vllm'");
    if (vllmCount.c === 0) {
        await db.run(
            "INSERT INTO ai_models (provider, name, model) VALUES ('vllm', ?, ?)",
            ['Qwen3-Omni 30B (local)', '/models/Qwen3-Omni-30B-A3B-Instruct']
        );
        console.log('[DB] Modèle IA local vLLM (Qwen3-Omni) ajouté');
    }

    const whisperCount = await db.get("SELECT COUNT(*) as c FROM ai_models WHERE provider = 'whisper'");
    if (whisperCount.c === 0) {
        await db.run(
            "INSERT INTO ai_models (provider, name, model) VALUES ('whisper', ?, ?)",
            ['Faster-Whisper STT (local)', 'whisper-1']
        );
        console.log('[DB] Modèle IA local Faster-Whisper (STT) ajouté');
    }

    // Seed default admin user if no users exist
    const userCount = await db.get('SELECT COUNT(*) as c FROM users');
    if (userCount.c === 0) {
        const bcrypt = require('bcryptjs');
        const hashedPassword = await bcrypt.hash('admin', 10);
        await db.run('INSERT INTO users (username, password, role, email) VALUES (?, ?, ?, ?)', 
            ['admin', hashedPassword, 'admin', 'admin@dsihub.local']);
        console.log('[APM DB] Default admin user created (admin / admin)');
    }

    return db;
}

module.exports = setupDb;
module.exports.dbPaths = dbPaths;
module.exports.LOG_TABLES = LOG_TABLES;
