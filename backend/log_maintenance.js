/**
 * Compactage des journaux d'appels d'API externes (table proxy_logs).
 *
 * Les journaux gardent tout leur détail pendant LOG_DETAIL_DAYS jours, puis on n'en
 * conserve que l'essentiel :
 *
 *   0 → LOG_DETAIL_DAYS jours       : ligne complète (corps de requête et de réponse).
 *   LOG_DETAIL_DAYS → LOG_ARCHIVE_DAYS : la ligne reste (qui, quoi, quand, statut) mais les
 *                                     corps sont retirés ; pour les erreurs on garde les
 *                                     ERROR_KEEP_CHARS premiers caractères pour le diagnostic.
 *   au-delà de LOG_ARCHIVE_DAYS     : les lignes sont agrégées dans proxy_logs_daily
 *                                     (1 ligne par jour × appli × route × méthode, avec le
 *                                     nombre d'appels et d'erreurs) puis supprimées.
 *
 * La place libérée est rendue au disque : la base des journaux (schéma `logs`) passe une fois en
 * auto_vacuum=INCREMENTAL (VACUUM complet, uniquement la première fois), puis chaque
 * passage fait un incremental_vacuum. La base garde ainsi une taille à peu près
 * stable au lieu de grossir indéfiniment.
 *
 * Réglable par variables d'environnement : LOG_DETAIL_DAYS (défaut 30),
 * LOG_ARCHIVE_DAYS (défaut 365, 0 = jamais agréger).
 */

const DETAIL_DAYS = Math.max(1, parseInt(process.env.LOG_DETAIL_DAYS, 10) || 30);
const ARCHIVE_DAYS = process.env.LOG_ARCHIVE_DAYS === '0'
    ? 0
    : Math.max(DETAIL_DAYS + 1, parseInt(process.env.LOG_ARCHIVE_DAYS, 10) || 365);
const ERROR_KEEP_CHARS = 2000;
const BATCH = 2000;

/** Route sans query string ni identifiants variables (ex. /ai/query-progress/q_1789… → /ai/query-progress/:id ;
 *  segments longs type identifiant de message O365 → :id). */
function normalizeEndpoint(endpoint) {
    const pathOnly = String(endpoint || '').split('?')[0];
    return pathOnly
        .split('/')
        .map(seg => (/^\d+$/.test(seg) || /\d{4,}/.test(seg) || /^[0-9a-f-]{32,36}$/i.test(seg) || seg.length >= 24) ? ':id' : seg)
        .join('/') || '/';
}

/** Étape 1 : retire les corps des journaux de plus de DETAIL_DAYS jours. */
async function stripOldPayloads(db) {
    let total = 0;
    for (;;) {
        // Par lots (sur l'id) pour ne pas bloquer la base longtemps.
        const r = await db.run(`
            UPDATE proxy_logs SET
                payload = CASE WHEN status >= 400 THEN substr(payload, 1, ${ERROR_KEEP_CHARS}) ELSE NULL END,
                response_payload = CASE WHEN status >= 400 THEN substr(response_payload, 1, ${ERROR_KEEP_CHARS}) ELSE NULL END
            WHERE id IN (
                SELECT id FROM proxy_logs
                WHERE timestamp < datetime('now', ?)
                  AND (
                        (status < 400 OR status IS NULL) AND (payload IS NOT NULL OR response_payload IS NOT NULL)
                     OR status >= 400 AND (length(payload) > ${ERROR_KEEP_CHARS} OR length(response_payload) > ${ERROR_KEEP_CHARS})
                  )
                LIMIT ${BATCH}
            )`, [`-${DETAIL_DAYS} days`]);
        total += r.changes || 0;
        if (!r.changes) break;
    }
    return total;
}

/** Étape 2 : agrège dans proxy_logs_daily puis supprime les journaux de plus de ARCHIVE_DAYS jours. */
async function archiveOldLogs(db) {
    if (!ARCHIVE_DAYS) return 0;
    let total = 0;
    for (;;) {
        const rows = await db.all(`
            SELECT id, app_id, endpoint, method, status, date(timestamp) AS day
            FROM proxy_logs
            WHERE timestamp < datetime('now', ?)
            ORDER BY id LIMIT ${BATCH}`, [`-${ARCHIVE_DAYS} days`]);
        if (!rows.length) break;

        const groups = new Map();
        for (const r of rows) {
            const endpoint = normalizeEndpoint(r.endpoint);
            const key = JSON.stringify([r.day, r.app_id, endpoint, r.method]);
            const g = groups.get(key) || { day: r.day, app_id: r.app_id, endpoint, method: r.method, total: 0, errors: 0, last_status: null };
            g.total++;
            if (r.status >= 400) g.errors++;
            g.last_status = r.status;
            groups.set(key, g);
        }

        await db.exec('BEGIN');
        try {
            for (const g of groups.values()) {
                await db.run(`
                    INSERT INTO proxy_logs_daily (day, app_id, endpoint, method, total, errors, last_status)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(day, app_id, endpoint, method) DO UPDATE SET
                        total = total + excluded.total,
                        errors = errors + excluded.errors,
                        last_status = excluded.last_status`,
                    [g.day, g.app_id, g.endpoint, g.method, g.total, g.errors, g.last_status]);
            }
            await db.run('DELETE FROM proxy_logs WHERE id BETWEEN ? AND ? AND timestamp < datetime(\'now\', ?)',
                [rows[0].id, rows[rows.length - 1].id, `-${ARCHIVE_DAYS} days`]);
            await db.exec('COMMIT');
        } catch (e) {
            await db.exec('ROLLBACK');
            throw e;
        }
        total += rows.length;
    }
    return total;
}

/**
 * Étape 3 : rend la place libérée au disque. Les journaux sont dans la base attachée
 * `logs` (voir db.js) : c'est elle qu'on compacte (main si elle n'est pas attachée).
 */
async function reclaimSpace(db) {
    const s = (await db.all('PRAGMA database_list')).some(d => d.name === 'logs') ? 'logs' : 'main';
    const { auto_vacuum } = await db.get(`PRAGMA ${s}.auto_vacuum`);
    const { freelist_count } = await db.get(`PRAGMA ${s}.freelist_count`);
    const { page_count } = await db.get(`PRAGMA ${s}.page_count`);
    if (auto_vacuum !== 2) {
        // Première fois seulement : passage en auto_vacuum incrémental, qui exige un
        // VACUUM complet (réécrit la base ; peut bloquer l'APM quelques secondes).
        // Fait seulement s'il y a vraiment de la place à récupérer (> 20 %).
        if (freelist_count > page_count * 0.2) {
            console.log(`[LOG MAINT] VACUUM initial de ${s} (${freelist_count}/${page_count} pages libres)…`);
            await db.exec(`PRAGMA ${s}.auto_vacuum = INCREMENTAL`);
            await db.exec(`VACUUM ${s}`);
            return 'vacuum';
        }
        return 'none';
    }
    if (freelist_count > 0) {
        await db.exec(`PRAGMA ${s}.incremental_vacuum`);
        return 'incremental';
    }
    return 'none';
}

async function runLogMaintenance(db) {
    const started = Date.now();
    const stripped = await stripOldPayloads(db);
    const archived = await archiveOldLogs(db);
    const reclaim = await reclaimSpace(db);
    console.log(`[LOG MAINT] ${stripped} journaux allégés (> ${DETAIL_DAYS} j), ${archived} agrégés (> ${ARCHIVE_DAYS || '∞'} j), récupération d'espace : ${reclaim} — ${Date.now() - started} ms`);
    return { stripped, archived, reclaim };
}

/** Lance la maintenance 2 min après le démarrage, puis toutes les 24 h. */
function scheduleLogMaintenance(db) {
    let running = false;
    const run = async () => {
        if (running) return;
        running = true;
        try { await runLogMaintenance(db); }
        catch (e) { console.error('[LOG MAINT] Erreur :', e.message); }
        finally { running = false; }
    };
    setTimeout(run, 2 * 60 * 1000);
    setInterval(run, 24 * 60 * 60 * 1000);
}

module.exports = { runLogMaintenance, scheduleLogMaintenance, normalizeEndpoint };
