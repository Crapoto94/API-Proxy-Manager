/**
 * Protection des comptes Active Directory contre le verrouillage.
 *
 * L'AD verrouille un compte après quelques mauvais mots de passe ; ce verrouillage bloque aussi la
 * session Windows de l'agent. L'APM arrête donc d'interroger l'AD pour un identifiant AVANT ce seuil :
 * après LOGIN_MAX_FAILURES échecs (3 par défaut) en LOGIN_BLOCK_MINUTES minutes (15 par défaut),
 * l'identifiant est bloqué par l'APM pendant LOGIN_BLOCK_MINUTES, sans appel à l'AD.
 *
 * S'applique à la connexion à la console et au relais /api/v1/ad/authenticate des applications.
 * Le compteur est commun : un identifiant bloqué l'est partout dans l'APM. Une réussite le remet à zéro.
 * Les administrateurs reçoivent un mail à chaque blocage.
 */
const MAX = () => Math.max(1, parseInt(process.env.LOGIN_MAX_FAILURES || '3', 10) || 3);
const WINDOW_MS = () => Math.max(1, parseInt(process.env.LOGIN_BLOCK_MINUTES || '15', 10) || 15) * 60000;

const state = new Map();   // identifiant normalisé → { fails: [timestamps], blockedUntil }
let notify = null;          // (evt) => envoi d'alerte, branché par setup()

const norm = (u) => String(u || '').trim().toLowerCase().normalize('NFC').replace(/@ivry94\.fr$/i, '').replace(/^ivry\\/i, '');

function status(username) {
    const s = state.get(norm(username));
    if (!s?.blockedUntil) return { blocked: false };
    const left = s.blockedUntil - Date.now();
    if (left <= 0) { state.delete(norm(username)); return { blocked: false }; }
    return { blocked: true, retryAfter: Math.ceil(left / 1000), minutes: Math.ceil(left / 60000) };
}

function message(st) {
    return `Trop d'échecs de connexion : identifiant bloqué ${st.minutes} min par l'APM pour éviter le verrouillage de votre compte Windows. Vérifiez votre mot de passe avant de réessayer.`;
}

function fail(username, source = 'console', ip = '') {
    const k = norm(username);
    if (!k) return;
    const now = Date.now();
    const s = state.get(k) || { fails: [] };
    s.fails = s.fails.filter(t => now - t < WINDOW_MS());
    s.fails.push(now);
    if (s.fails.length >= MAX() && !s.blockedUntil) {
        s.blockedUntil = now + WINDOW_MS();
        console.warn(`[LOGIN GUARD] Identifiant « ${k} » bloqué ${WINDOW_MS() / 60000} min après ${s.fails.length} échecs (${source}${ip ? ', ' + ip : ''})`);
        notify?.({
            action: 'Identifiant bloqué après des échecs de connexion', keyName: k, actor: `règle automatique de l'APM (${source})`,
            details: [`${s.fails.length} mots de passe refusés en moins de ${WINDOW_MS() / 60000} minutes.`,
                `Origine : ${source}${ip ? ` depuis ${ip}` : ''}.`,
                `L'APM n'interroge plus l'AD pour cet identifiant pendant ${WINDOW_MS() / 60000} minutes, afin que le compte Windows ne soit pas verrouillé.`],
            footer: "Alerte automatique de l'APM (protection des comptes contre le verrouillage AD). Si ces tentatives ne viennent pas de l'agent, signalez-les à la sécurité.",
        });
    }
    state.set(k, s);
    if (state.size > 5000) for (const [key, v] of state) if (!v.blockedUntil && !v.fails.some(t => now - t < WINDOW_MS())) state.delete(key);
}

const success = (username) => state.delete(norm(username));

/** Identifiants actuellement bloqués (console). */
const blockedList = () => [...state.entries()].filter(([, v]) => v.blockedUntil > Date.now()).map(([k, v]) => ({ username: k, until: new Date(v.blockedUntil).toISOString(), failures: v.fails.length }));

function setup(app) {
    notify = (evt) => app.locals.notifySecurity?.(evt);
    app.locals.loginGuard = module.exports;
}

module.exports = { status, message, fail, success, blockedList, setup, _reset: () => state.clear() };
