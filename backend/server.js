require('dotenv').config();
const express = require('express');

const cors = require('cors');
const path = require('path');
const setupDb = require('./db');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const swaggerJsDoc = require('swagger-jsdoc');
const swaggerUi = require('swagger-ui-express');

const app = express();
const accountStatus = require('./account_status');

// Mots de passe refusés pour les comptes locaux : par défaut, égaux à l'identifiant, trop courts.
const WEAK = ['admin', 'password', 'motdepasse', 'changeme', '123456', 'azerty', 'user'];
function isWeakPassword(username, pw) {
    const p = String(pw || '').toLowerCase();
    return WEAK.includes(p) || p === String(username || '').toLowerCase();
}
function passwordProblem(username, pw) {
    if (pw.length < 12) return 'Au moins 12 caractères';
    if (isWeakPassword(username, pw)) return 'Mot de passe trop évident';
    if (!/[a-z]/i.test(pw) || !/\d/.test(pw)) return 'Mélangez lettres et chiffres';
    return null;
}
const PORT = Number(process.env.PORT) || 8001;
// Clé de signature des jetons JWT : variable d'environnement JWT_SECRET, sinon clé
// aléatoire générée au premier démarrage et conservée dans la base (table app_secrets),
// pour survivre aux redéploiements. Plus de clé codée en dur (n'importe qui lisant le
// dépôt pouvait fabriquer un jeton admin). Initialisée dans startServer(), avant
// l'enregistrement des routes.
let SECRET_KEY = process.env.JWT_SECRET || null;

// Filet de sécurité global : sans ça, une seule promesse rejetée non gérée n'importe où dans
// l'appli (ex. un événement 'error' de flux SSE émis en dehors du executor de la Promise qui
// l'attend) fait planter TOUT le process Node (comportement par défaut depuis Node 15) — ce qui
// coupe l'accès à l'APM pour toutes les applications qui en dépendent (AppDSI, etc.), pas
// seulement la requête fautive. On journalise et on continue plutôt que de crasher.
process.on('unhandledRejection', (reason) => {
    console.error('[UNHANDLED REJECTION]', reason);
});
process.on('uncaughtException', (err) => {
    console.error('[UNCAUGHT EXCEPTION]', err);
});

// Swagger Configuration
const swaggerOptions = {
    definition: {
        openapi: '3.0.0',
        info: {
            title: 'API Proxy Manager (APM) Documentation',
            version: '1.0.0',
            description: 'Documentation interactive des API du portail APM (Mail, SMS, AD, Oracle, etc.)',
            contact: {
                name: 'DSI Hub Support'
            },
        },
        servers: [
            {
                url: process.env.BACKEND_URL || 'http://localhost:8001',
                description: 'Serveur Backend API'
            },
        ],
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'JWT',
                },
                ApiKeyAuth: {
                    type: 'apiKey',
                    in: 'header',
                    name: 'X-API-KEY'
                }
            }
        },
        security: [
            { bearerAuth: [] },
            { ApiKeyAuth: [] }
        ]
    },
    apis: [path.join(__dirname, 'server.js'), path.join(__dirname, 'routes', '*.js')],
};

const swaggerDocs = swaggerJsDoc(swaggerOptions);
// Routes Sophos générées depuis un catalogue : leur doc OpenAPI est produite par le module.
Object.assign(swaggerDocs.paths = swaggerDocs.paths || {}, require('./routes/sophos').openapiPaths);

app.use(cors({ exposedHeaders: ['X-APM-Backends'] }));
// 30 Mo : les requêtes IA peuvent embarquer des pièces jointes (images / PDF) en base64.
app.use(express.json({ limit: '30mb' }));
app.use('/magapp_img', express.static(path.join(__dirname, 'magapp_img')));
// Haute disponibilité (cluster/) : chaque réponse de l'API des applications indique les backends
// actifs (URL publiques, par priorité) pour que les clients puissent basculer seuls.
app.use('/api/v1', (req, res, next) => {
    if (app.locals.clusterBackendsHeader) res.setHeader('X-APM-Backends', app.locals.clusterBackendsHeader);
    next();
});

// Middleware d'authentification simple (à affiner)
const authenticateJWT = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (authHeader) {
        const token = authHeader.split(' ')[1];
        jwt.verify(token, SECRET_KEY, (err, user) => {
            if (err || user.purpose) return res.sendStatus(403);
            if (accountStatus.isDisabled(user.id)) return res.status(401).json({ message: 'Compte désactivé' });
            req.user = user;
            next();
        });
    } else {
        res.sendStatus(401);
    }
};

const authenticateAdmin = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (authHeader) {
        const token = authHeader.split(' ')[1];
        jwt.verify(token, SECRET_KEY, (err, user) => {
            if (err || user.purpose) return res.status(403).json({ message: 'Token invalide ou expiré' });
            if (accountStatus.isDisabled(user.id)) return res.status(401).json({ message: 'Compte désactivé' });
            if (user.role !== 'admin') return res.status(403).json({ message: 'Droits insuffisants' });
            req.user = user;
            next();
        });
    } else {
        res.status(401).json({ message: 'Authentification requise' });
    }
};

let db;

async function startServer() {
    db = await setupDb();
    // Journal des actions d'administration : avant toutes les routes (middleware)
    await require('./admin_audit')(app, db, authenticateAdmin);
    app.locals.notifySecurity = (evt) => require('./key_alerts').notifyKeyChange(app, db, evt);
    require('./login_guard').setup(app);
    await accountStatus.setup(db);

    const issueToken = async (user) => {
        let permissions = [];
        if (user.role === 'admin') {
            // Les admins ont accès à tout, on laissera le frontend gérer, mais mettons ["*"]
            permissions = ["*"];
        } else {
            const roleObj = await db.get('SELECT permissions FROM roles WHERE name = ?', [user.role]);
            if (roleObj && roleObj.permissions) {
                try { permissions = JSON.parse(roleObj.permissions); } catch (e) {}
            }
        }
        const token = jwt.sign({
            id: user.id,
            username: user.username,
            role: user.role,
            permissions,
            is_ad: user.is_ad
        }, SECRET_KEY, { expiresIn: '10h' });
        return { token, user: { id: user.id, username: user.username, role: user.role, permissions, is_ad: user.is_ad } };
    };

    // Double authentification (facultative, activée par chaque utilisateur)
    await require('./mfa')(app, db, { authenticateJWT, authenticateAdmin, getSecret: () => SECRET_KEY, issueToken });
    
    // --- DATA RECOVERY SCRIPT (from DsiHUB) ---
    try {
        const dsiHubDbPath = path.resolve(__dirname, '../../DsiHUB/backend/database.sqlite');
        const fs = require('fs');
        if (fs.existsSync(dsiHubDbPath)) {
            const sqlite3 = require('sqlite3').verbose();
            const { open } = require('sqlite');
            const dsiHubDb = await open({
                filename: dsiHubDbPath,
                driver: sqlite3.Database
            });

            const importTable = async (tableName) => {
                const count = await db.get(`SELECT COUNT(*) as c FROM ${tableName}`);
                if (count.c === 0) {
                    console.log(`[APM INIT] Importing ${tableName} from DsiHUB...`);
                    try {
                        const rows = await dsiHubDb.all(`SELECT * FROM ${tableName}`);
                        if (rows.length > 0) {
                            const keys = Object.keys(rows[0]);
                            const placeholders = keys.map(() => '?').join(',');
                            const stmt = await db.prepare(`INSERT INTO ${tableName} (${keys.join(',')}) VALUES (${placeholders})`);
                            for (const row of rows) {
                                await stmt.run(Object.values(row));
                            }
                            await stmt.finalize();
                            console.log(`[APM INIT] ${rows.length} rows imported into ${tableName}`);
                        }
                    } catch (e) {
                         console.warn(`[APM INIT] Failed to import ${tableName}: ${e.message}`);
                    }
                }
            };

            await importTable('ad_settings');
            await importTable('azure_ad_settings');
            await importTable('oracle_settings');
            await importTable('glpi_settings');
            await importTable('oracle_sync_config');
            await importTable('mail_settings');
            await importTable('frizbi_settings');
            await importTable('messages');
            await importTable('email_templates');
            
            await dsiHubDb.close();
        }
    } catch (e) {
        console.error('[APM INIT] Data recovery error:', e.message);
    }
    // ------------------------------------------

    // --- CLÉ JWT ---
    if (!SECRET_KEY) {
        await db.exec('CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
        const row = await db.get("SELECT value FROM app_secrets WHERE name = 'jwt_secret'");
        if (row) {
            SECRET_KEY = row.value;
        } else {
            SECRET_KEY = crypto.randomBytes(48).toString('hex');
            await db.run("INSERT INTO app_secrets (name, value) VALUES ('jwt_secret', ?)", [SECRET_KEY]);
            console.log('[APM] Nouvelle clé JWT générée (les sessions existantes doivent se reconnecter)');
        }
    }

    // --- ENSURE ADMIN USER ---
    // Créé une seule fois s'il n'existe pas (mot de passe ADMIN_INITIAL_PASSWORD, sinon
    // aléatoire affiché une fois dans les logs). Auparavant le mot de passe était remis
    // à « admin » à CHAQUE démarrage, annulant tout changement.
    try {
        const existing = await db.get('SELECT password FROM users WHERE username = ?', ['admin']);
        if (!existing) {
            const initial = process.env.ADMIN_INITIAL_PASSWORD || crypto.randomBytes(9).toString('base64url');
            await db.run('INSERT INTO users (username, password, role, email) VALUES (?, ?, ?, ?)',
                ['admin', await bcrypt.hash(initial, 10), 'admin', 'admin@dsihub.local']);
            console.log(process.env.ADMIN_INITIAL_PASSWORD
                ? '[APM] Compte admin créé (mot de passe ADMIN_INITIAL_PASSWORD)'
                : `[APM] Compte admin créé, mot de passe initial : ${initial} — à changer dans Utilisateurs`);
        } else if (existing.password && await bcrypt.compare('admin', existing.password)) {
            console.warn('[APM] ATTENTION : le compte admin a encore le mot de passe par défaut « admin » — à changer dans Utilisateurs');
        }
    } catch (e) {
        console.error('[APM] Admin init error:', e.message);
    }
    // --------------------------

    // --- SWAGGER ROUTES ---
    /**
     * @openapi
     * /api/status:
     *   get:
     *     tags: [System]
     *     summary: Vérifie l'état de l'API APM
     *     responses:
     *       200:
     *         description: API opérationnelle
     */
    app.get('/api/status', (req, res) => {
        res.json({ status: 'APM Core API is running', version: '1.0.0' });
    });

    /**
     * @openapi
     * /api-docs:
     *   get:
     *     tags: [System]
     *     summary: Documentation Swagger UI
     */
    app.use('/api-docs', swaggerUi.serve, (req, res) => {
        const dynamicDocs = JSON.parse(JSON.stringify(swaggerDocs));
        const host = req.get('host');
        const protocol = req.protocol; 
        
        // Priorité : 1. Query Param ?url= | 2. ENV BACKEND_URL | 3. Host actuel
        const serverUrl = req.query.url || process.env.BACKEND_URL || `${protocol}://${host}`;
        
        dynamicDocs.servers = [
            {
                url: serverUrl,
                description: 'Backend API'
            }
        ];
        swaggerUi.setup(dynamicDocs)(req, res);
    });

    /**
     * @openapi
     * /swagger.json:
     *   get:
     *     tags: [System]
     *     summary: Récupère la spécification OpenAPI brute (JSON)
     */
    app.get('/swagger.json', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.send(swaggerDocs);
    });

    // Login (pour l'admin APM)
    /**
     * @openapi
     * /api/auth/login:
     *   post:
     *     tags: [Auth]
     *     summary: Authentification Administrateur APM
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               username:
     *                 type: string
     *               password:
     *                 type: string
     *     responses:
     *       200:
     *         description: Authentification réussie
     *       401:
     *         description: Identifiants invalides
     */
    app.post('/api/auth/login', async (req, res) => {
        let { username, password } = req.body;
        if (!username || !password) {
            return res.status(400).json({ message: 'Identifiants manquants' });
        }
        username = String(username).trim();
        // Comme AppDSI (server.js) : si l'utilisateur saisit son adresse mail plutôt que
        // son identifiant AD nu (réflexe naturel), on retire le suffixe avant la recherche
        // sAMAccountName — sinon la recherche AD ne trouve rien (identifiants pourtant
        // corrects) et la connexion échoue en 401.
        username = username.replace(/@ivry94\.fr$/i, '');

        // Comparaison insensible à la casse ET aux accents faite côté JS : le LOWER()
        // de SQLite ne sait pas mettre en minuscule les lettres accentuées (pas d'ICU
        // par défaut — LOWER('FOURBÉ') reste 'fourbÉ'), ce qui bloquait en 401 les
        // agents dont le nom/prénom contient un accent (ex. Valérie Fourbé) dès que la
        // casse de la lettre accentuée différait entre la saisie et la valeur stockée.
        const normalize = (s) => String(s || '').trim().toLowerCase().normalize('NFC');
        const targetUsername = normalize(username);

        // Protection contre le verrouillage AD (login_guard.js) : au-delà de 3 échecs, l'APM
        // n'interroge plus l'AD pour cet identifiant pendant 15 minutes.
        const guard = require('./login_guard');
        const blocked = guard.status(username);
        if (blocked.blocked) {
            res.set('Retry-After', String(blocked.retryAfter));
            return res.status(429).json({ message: guard.message(blocked) });
        }
        const sendJson = res.json.bind(res);
        res.json = (body) => {
            if (res.statusCode === 401) guard.fail(username, 'console APM', req.ip);
            else if (res.statusCode < 300) guard.success(username);
            return sendJson(body);
        };


        try {
            const allUsers = await db.all('SELECT * FROM users');
            let user = allUsers.find((u) => normalize(u.username) === targetUsername);

            // 1. Authentification AD en priorité — même logique que AppDSI (qui fonctionne
            //    pour les comptes accentués) : on tente l'AD dès qu'il est actif, SANS exiger
            //    qu'un compte local "is_ad" ait été créé au préalable. C'est ce prérequis
            //    manquant (aucune ligne locale pour l'agent) qui provoquait un 401
            //    "Identifiants invalides" alors que les identifiants AD étaient corrects : la
            //    recherche locale échouait avant même d'essayer l'AD. Le compte "admin" local
            //    reste toujours vérifié en local, pour ne jamais se retrouver bloqué dehors si
            //    l'AD est en panne.
            if (targetUsername !== 'admin') {
                const adConfig = await db.get('SELECT * FROM ad_settings WHERE id = 1');
                if (adConfig && adConfig.is_enabled && app.locals.authenticateAD) {
                    if (adConfig.bind_password === '********' || adConfig.bind_password === '••••••••') {
                        const dbConfig = await db.get('SELECT bind_password FROM ad_settings WHERE id = 1');
                        adConfig.bind_password = dbConfig.bind_password;
                    }

                    let adUser = null;
                    try {
                        adUser = await app.locals.authenticateAD(username, password, adConfig);
                    } catch (adErr) {
                        console.error('[AUTH] Erreur AD pendant le login:', adErr.message);
                    }

                    if (adUser) {
                        if (!user) {
                            // Auto-provisionnement au premier login AD réussi (comme AppDSI) :
                            // plus besoin qu'un admin crée le compte local à la main au préalable.
                            const result = await db.run(
                                'INSERT INTO users (username, password, email, role, is_ad, created_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)',
                                [username, '', adUser.mail || adUser.email || '', 'user']
                            );
                            user = await db.get('SELECT * FROM users WHERE id = ?', [result.lastID]);
                            app.locals.notifySecurity?.({ action: 'Nouveau compte dans la console APM', keyName: username, req,
                                actor: `${username} (création automatique à la première connexion AD)`,
                                details: ['Rôle : user', 'Type : compte Active Directory', `Mail : ${user.email || '—'}`],
                                footer: 'Alerte automatique de l\'APM (comptes de la console). Si ce compte n\'est pas attendu, supprimez-le dans la page « Utilisateurs ».' });
                        } else if (!user.is_ad) {
                            await db.run('UPDATE users SET is_ad = 1 WHERE id = ?', [user.id]);
                            user.is_ad = 1;
                        }
                        return res.json(await app.locals.completeLogin(user));
                    }
                }
            }

            // 2. Authentification locale (compte admin, comptes non-AD, ou repli si AD
            //    désactivé/en échec — ex. un compte local créé avec is_ad=0)
            if (!user || !user.password) {
                return res.status(401).json({ message: 'Identifiants invalides' });
            }
            const isValid = await bcrypt.compare(password, user.password);
            if (!isValid) {
                return res.status(401).json({ message: 'Identifiants invalides' });
            }

            // Mot de passe par défaut ou égal à l'identifiant : changement obligatoire avant d'entrer.
            if (isWeakPassword(user.username, password)) {
                const change_token = jwt.sign({ id: user.id, username: user.username, purpose: 'pwchange' }, SECRET_KEY, { expiresIn: '10m' });
                return res.json({ must_change_password: true, change_token, username: user.username });
            }

            res.json(await app.locals.completeLogin(user));
        } catch (error) {
            if (!error.status) console.error('[AUTH ERROR]', error);
            res.status(error.status || 500).json({ message: error.message });
        }
    });

    /**
     * Changement obligatoire du mot de passe (compte local au mot de passe par défaut).
     * Corps : { change_token, new_password } ; renvoie ensuite la suite normale de la connexion
     * (jeton de session, ou étape de double authentification si elle est activée).
     */
    let pwChangeTries = 0;
    app.post('/api/auth/change-password', async (req, res) => {
        const { change_token, new_password } = req.body || {};
        let claims;
        try { claims = jwt.verify(String(change_token || ''), SECRET_KEY); } catch { return res.status(401).json({ message: 'Étape expirée : reconnectez-vous' }); }
        if (claims.purpose !== 'pwchange') return res.status(401).json({ message: 'Jeton invalide' });
        if (++pwChangeTries > 200) return res.status(429).json({ message: 'Trop de tentatives' });
        const pw = String(new_password || '');
        const problem = passwordProblem(claims.username, pw);
        if (problem) return res.status(400).json({ message: problem });
        const user = await db.get('SELECT * FROM users WHERE id = ?', [claims.id]);
        if (!user) return res.status(404).json({ message: 'Compte introuvable' });
        await db.run('UPDATE users SET password = ? WHERE id = ?', [await bcrypt.hash(pw, 10), user.id]);
        console.log(`[AUTH] Mot de passe par défaut remplacé pour ${user.username}`);
        app.locals.notifySecurity?.({ action: 'Mot de passe par défaut remplacé', keyName: user.username, req, actor: user.username,
            details: ['Le compte utilisait un mot de passe par défaut ; il a été changé à la connexion.'],
            footer: "Alerte automatique de l'APM (comptes de la console)." });
        try { res.json(await app.locals.completeLogin(user)); } catch (e) { res.status(e.status || 500).json({ message: e.message }); }
    });

    // Dashboard Stats API
    app.get('/api/dashboard/stats', authenticateAdmin, async (req, res) => {
        try {
            // Journaux détaillés + journaux anciens agrégés (proxy_logs_daily).
            const logStats = await db.get(
                'SELECT (SELECT COUNT(*) FROM proxy_logs) + (SELECT COALESCE(SUM(total), 0) FROM proxy_logs_daily) as c'
            );
            const appCount = await db.get('SELECT COUNT(*) as c FROM external_apps');
            
            const stats = {
                requests: logStats.c,
                alerts: 0,
                latency: '42ms',
                apps: appCount.c,
                services: [
                    { name: 'Active Directory', status: 'online', type: 'Auth' },
                    { name: 'SMTP Mail', status: 'online', type: 'Notification' },
                    { name: 'Frizbi SMS', status: 'online', type: 'Notification' },
                    { name: 'Oracle Production', status: 'online', type: 'Database' }
                ]
            };
            
            // Real check for AD
            const ad = await db.get('SELECT is_enabled FROM ad_settings WHERE id = 1');
            stats.services[0].status = ad?.is_enabled ? 'online' : 'offline';
            
            // Real check for Frizbi
            const frizbi = await db.get('SELECT is_enabled FROM frizbi_settings WHERE id = 1');
            stats.services[2].status = frizbi?.is_enabled ? 'online' : 'offline';

            res.json(stats);
        } catch (error) {
            res.status(500).json({ message: error.message });
        }
    });

    // Importation des futurs modules de routes ici...
    require('./routes/content')(app, db, authenticateAdmin);
    require('./routes/notifications')(app, db, authenticateAdmin);
    require('./routes/directory')(app, db, authenticateAdmin, SECRET_KEY);
    require('./routes/database')(app, db, authenticateAdmin);
    require('./routes/glpi')(app, db, authenticateAdmin);
    require('./routes/users')(app, db, authenticateAdmin);
    require('./routes/ai')(app, db, authenticateAdmin);
    require('./routes/proxy')(app, db, authenticateAdmin);
    require('./routes/o365')(app, db, authenticateAdmin);
    require('./routes/sophos')(app, db, authenticateAdmin);
    require('./routes/usage')(app, db, authenticateAdmin);
    await require('./routes/nova')(app, db, authenticateAdmin);
    await require('./routes/dsihub')(app, db, authenticateAdmin);
    await require('./routes/calendar')(app, db, authenticateAdmin);
    require('./routes/architecture')(app, db, authenticateAdmin);
    await require('./permissions').migratePermissions(db);
    await require('./key_policy').migrateKeys(db);
    require('./key_inactivity').scheduleInactivityCheck(app, db);
    await require('./backup')(app, db, authenticateAdmin);
    await require('./anomalies').setupAnomalies(app, db, authenticateAdmin);
    await require('./monthly_report').setupMonthlyReport(app, db, authenticateAdmin);
    require('./key_sheet')(app, db, authenticateAdmin);
    await require('./key_requests')(app, db, { authenticateJWT, authenticateAdmin });
    require('./version').setup(app, { authenticateJWT });
    // Haute disponibilité : en dernier, une fois toutes les tables créées (déclencheurs de capture).
    await require('./cluster').setup(app, db, { authenticateAdmin });

    app.listen(PORT, () => {
        console.log(`[APM] Backend started on http://localhost:${PORT}`);
    });

    // --- Compactage des journaux proxy_logs (voir log_maintenance.js) ---
    require('./log_maintenance').scheduleLogMaintenance(db);

    // --- AI health check scheduler ---
    // Teste rapidement tous les modèles IA configurés toutes les heures (comme demandé),
    // pour que /api/v1/ai/models puisse renvoyer un statut sans re-tester en direct à
    // chaque appel. Premier passage peu après le démarrage pour ne pas partir avec un
    // statut "jamais testé", puis un passage par heure — même esprit que le
    // monitoring_scheduler_loop d'analyse-mail, sans dépendance supplémentaire (setInterval).
    setTimeout(() => {
        app.locals.testAllModels().catch(e => console.error('[AI HEALTHCHECK] Error:', e.message));
    }, 10000);
    setInterval(() => {
        app.locals.testAllModels().catch(e => console.error('[AI HEALTHCHECK] Error:', e.message));
    }, 60 * 60 * 1000);
}

startServer().catch(err => {
    console.error('Failed to start APM server:', err);
});
