/**
 * Désactivation automatique des clés API inutilisées.
 *
 * Chaque jour, une clé active qui n'a fait aucun appel depuis INACTIVE_KEY_DAYS jours (30 par défaut)
 * est désactivée, et les administrateurs (ainsi que le responsable et le contact technique de la clé)
 * reçoivent un mail donnant la raison et la durée d'inactivité.
 *
 * Dernière activité = le plus récent de : dernier appel journalisé (détaillé ou agrégé), création,
 * renouvellement, réactivation. Une clé réactivée à la main repart donc pour une nouvelle période.
 * INACTIVE_KEY_DAYS=0 désactive la règle. La clé n'est pas supprimée : elle se réactive en un clic.
 */
const { notifyKeyChange } = require('./key_alerts');

const DAYS = () => { const v = parseInt(process.env.INACTIVE_KEY_DAYS ?? '30', 10); return Number.isFinite(v) ? v : 30; };

// Horodatages SQLite « AAAA-MM-JJ HH:MM:SS » en UTC ; jours agrégés « AAAA-MM-JJ »
const ts = (v) => {
    if (!v) return NaN;
    const s = String(v);
    return Date.parse(s.length === 10 ? s + 'T23:59:59Z' : s.replace(' ', 'T') + (s.length <= 19 ? 'Z' : ''));
};

async function candidates(db, days) {
    const rows = await db.all(`
        SELECT ea.id, ea.name, ea.created_at, ea.rotated_at, ea.activated_at, ea.owner_email, ea.tech_email,
               (SELECT MAX(timestamp) FROM proxy_logs WHERE app_id = ea.id) AS last_call,
               (SELECT MAX(day) FROM proxy_logs_daily WHERE app_id = ea.id) AS last_day
        FROM external_apps ea WHERE ea.is_active = 1`);
    const now = Date.now();
    return rows.map(r => {
        const calls = [r.last_call, r.last_day].map(ts).filter(Number.isFinite);
        const lastCall = calls.length ? Math.max(...calls) : null;
        const marks = [r.created_at, r.rotated_at, r.activated_at].map(ts).filter(Number.isFinite);
        if (lastCall) marks.push(lastCall);
        const since = marks.length ? Math.max(...marks) : null;
        return { ...r, lastCall, idleDays: since ? Math.floor((now - since) / 86400000) : null };
    }).filter(r => r.idleDays === null || r.idleDays >= days);
}

async function runInactivityCheck(app, db) {
    const days = DAYS();
    if (days <= 0) return [];
    const list = await candidates(db, days);
    for (const k of list) {
        const idle = k.idleDays ?? `plus de ${days}`;
        const r = await db.run("UPDATE external_apps SET is_active = 0, disabled_at = datetime('now'), disabled_reason = ? WHERE id = ? AND is_active = 1",
            [`Inactivité : aucun appel depuis ${idle} jours`, k.id]);
        if (!r.changes) continue;
        const last = k.lastCall ? new Date(k.lastCall).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' }) : 'jamais utilisée';
        console.log(`[KEYS] Clé « ${k.name} » désactivée : inactive depuis ${idle} jours (dernier appel : ${last})`);
        await notifyKeyChange(app, db, {
            action: 'Clé API désactivée pour inactivité', keyName: k.name, actor: 'règle automatique de l\'APM', keyRow: k,
            details: [
                `Raison : aucun appel depuis ${idle} jours (seuil : ${days} jours).`,
                `Dernier appel : ${last}.`,
                'La clé n\'est pas supprimée : un administrateur peut la réactiver dans la page « Clés API » ; elle repart alors pour une nouvelle période.',
            ],
            footer: 'Alerte automatique de l\'APM (désactivation des clés inutilisées).',
        });
    }
    return list;
}

function scheduleInactivityCheck(app, db) {
    // Plusieurs backends (cluster/) : seul le leader exécute la tâche planifiée.
    const run = () => (app.locals.isLeader && !app.locals.isLeader()) ? null : runInactivityCheck(app, db).catch(e => console.error('[KEYS] Contrôle d\'inactivité :', e.message));
    setTimeout(run, 90 * 1000);
    setInterval(run, 24 * 3600 * 1000);
}

module.exports = { runInactivityCheck, scheduleInactivityCheck, candidates };
