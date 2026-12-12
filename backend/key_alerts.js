/**
 * Alerte mail aux administrateurs de l'APM à chaque création ou modification de clé API
 * (clés APM et sous-clés API Nova délivrées par l'APM).
 *
 * Destinataires : comptes « admin » de l'APM ayant une adresse mail, plus la liste
 * facultative KEY_ALERT_EMAILS (variable d'environnement, adresses séparées par des virgules).
 * Envoi via le service mail de l'APM (app.locals.sendMail), sans jamais bloquer ni faire
 * échouer l'action : une erreur d'envoi est seulement journalisée.
 * Le mail ne contient jamais la clé ni un secret.
 */
const { PERMISSIONS } = require('./permissions');
const PERM_BY_ID = Object.fromEntries(PERMISSIONS.map(p => [p.id, p]));

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const parse = (v) => { if (Array.isArray(v)) return v; try { const r = JSON.parse(v || '[]'); return Array.isArray(r) ? r : []; } catch { return []; } };

function permLabel(id) {
    if (id === '*') return '<b style="color:#b45309">ACCÈS TOTAL (toutes les fonctions)</b>';
    const p = PERM_BY_ID[id];
    if (!p) return esc(id);
    const badge = p.access === 'write'
        ? '<span style="background:#ffedd5;color:#9a3412;padding:0 4px;border-radius:2px;font-size:11px">ÉCRITURE</span>'
        : '<span style="background:#dbeafe;color:#1e40af;padding:0 4px;border-radius:2px;font-size:11px">lecture</span>';
    return `${badge} ${esc(p.service)} : ${esc(p.label)}`;
}

/** Résumé des différences de droits (avant → après), en HTML. */
function rightsDiff(before, after) {
    const b = parse(before), a = parse(after);
    const added = a.filter(x => !b.includes(x)), removed = b.filter(x => !a.includes(x));
    const rows = [];
    if (added.length) rows.push(`<p style="margin:8px 0 2px"><b>Droits ajoutés</b></p><ul style="margin:0">${added.map(x => `<li>${permLabel(x)}</li>`).join('')}</ul>`);
    if (removed.length) rows.push(`<p style="margin:8px 0 2px"><b>Droits retirés</b></p><ul style="margin:0">${removed.map(x => `<li>${permLabel(x)}</li>`).join('')}</ul>`);
    if (!added.length && !removed.length) rows.push('<p style="margin:8px 0 2px">Droits inchangés.</p>');
    rows.push(`<p style="margin:8px 0 2px"><b>Droits après modification</b></p><ul style="margin:0">${a.length ? a.map(x => `<li>${permLabel(x)}</li>`).join('') : '<li>aucun</li>'}</ul>`);
    return { html: rows.join(''), addedWrite: added.some(x => x === '*' || PERM_BY_ID[x]?.access === 'write') };
}

/**
 * @param app     application express (app.locals.sendMail)
 * @param db      base SQLite
 * @param evt     { action, keyName, req, before?, after?, details? (lignes texte), sensitive? }
 */
async function notifyKeyChange(app, db, evt) {
    try {
        const sendMail = app.locals.sendMail;
        if (!sendMail) return;
        const admins = await db.all("SELECT email FROM users WHERE role = 'admin' AND email IS NOT NULL AND trim(email) <> ''");
        const extra = (process.env.KEY_ALERT_EMAILS || '').split(',').map(s => s.trim()).filter(Boolean);
        // Responsable et contact technique de la clé concernée
        if (evt.keyRow) for (const k of ['owner_email', 'tech_email']) if (evt.keyRow[k]) extra.push(String(evt.keyRow[k]).trim());
        const to = [...new Set([...admins.map(a => a.email.trim()), ...extra])];
        if (!to.length) { console.warn('[KEY ALERT] Aucun administrateur avec adresse mail : alerte non envoyée'); return; }

        const actor = evt.actor || evt.req?.user?.username || 'inconnu';
        const ip = evt.req?.ip || evt.req?.headers?.['x-forwarded-for'] || '';
        const when = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
        let body = '', sensitive = !!evt.sensitive;
        if (evt.before !== undefined || evt.after !== undefined) {
            const d = rightsDiff(evt.before, evt.after);
            body += d.html; sensitive = sensitive || d.addedWrite;
        }
        if (evt.details?.length) body += `<ul style="margin:8px 0 0">${evt.details.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`;

        const subject = `[APM] ${sensitive ? '⚠ ' : ''}${evt.action} : ${evt.keyName}`;
        const html = `
<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#0f172a">
  <h2 style="font-size:16px;margin:0 0 8px">${esc(evt.action)} — « ${esc(evt.keyName)} »</h2>
  <table style="font-size:13px;color:#334155;border-collapse:collapse">
    <tr><td style="padding:1px 12px 1px 0">Par</td><td><b>${esc(actor)}</b></td></tr>
    <tr><td style="padding:1px 12px 1px 0">Le</td><td>${esc(when)}</td></tr>
    ${ip ? `<tr><td style="padding:1px 12px 1px 0">Depuis</td><td>${esc(ip)}</td></tr>` : ''}
  </table>
  ${body}
  <p style="margin-top:16px;font-size:12px;color:#64748b">${esc(evt.footer || "Alerte automatique de l'APM (gestion des clés API). Si cette modification n'est pas attendue, désactivez la clé dans la page « Clés API ».")}</p>
</div>`;
        await sendMail(to.join(','), subject, html);
        console.log(`[KEY ALERT] ${evt.action} « ${evt.keyName} » par ${actor} → ${to.length} destinataire(s)`);
    } catch (e) {
        console.error('[KEY ALERT] Échec de l\'envoi :', e.message);
    }
}

module.exports = { notifyKeyChange };
