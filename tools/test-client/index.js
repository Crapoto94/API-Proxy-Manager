#!/usr/bin/env node
/**
 * Application de test de l'APM : un client qui n'a QUE sa clé APM.
 *
 *   1. liste les budgets de l'exercice (Sedit F.)  GET  /api/v1/nova/seditgf/budgets?exercice=AAAA  (sous-clé Nova « referentiels:read »)
 *   2. compte les agents en poste (Sedit RH)       GET  /api/v1/nova/seditrh/effectifs (sous-clé Nova « effectifs:read », agrégé, non nominatif)
 *   3. envoie le résultat par SMS                  POST /api/v1/sms/send               (permission APM « sms_send »)
 *
 * L'APM ajoute lui-même les sous-clés API Nova : le client ne connaît aucune clé Nova.
 *
 * Usage :
 *   APM_URL=http://10.103.130.106:8001 APM_KEY=<clé APM> node index.js <mobile> [--dry-run]
 */
const [mobile, flag] = process.argv.slice(2);
const base = (process.env.APM_URL || 'http://10.103.130.106:8001').replace(/\/$/, '') + '/api/v1';
const key = process.env.APM_KEY;
const dryRun = flag === '--dry-run';

if (!key) { console.error('APM_KEY manquante'); process.exit(2); }
if (!dryRun && !/^0[67]\d{8}$|^\+33[67]\d{8}$/.test(mobile || '')) { console.error('Usage : node index.js <mobile 06…/07…> [--dry-run]'); process.exit(2); }

async function call(method, path, body) {
    const t0 = Date.now();
    const r = await fetch(base + path, {
        method,
        headers: { 'X-API-KEY': key, 'X-Client-App': 'apm-test-client', 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60000),
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    console.log(`${method} ${path} → ${r.status} (${Date.now() - t0} ms)`);
    if (!r.ok) throw new Error(`${method} ${path} : HTTP ${r.status} ${typeof data === 'string' ? data.slice(0, 200) : JSON.stringify(data).slice(0, 300)}`);
    return data;
}

(async () => {
    const exercice = new Date().getFullYear();
    const budgets = await call('GET', `/nova/seditgf/budgets?exercice=${exercice}`);
    const listB = Array.isArray(budgets) ? budgets : budgets.data || [];
    const libelles = [...new Set(listB.map(b => b.libelle || b.budget || b.code).filter(Boolean))];
    console.log(`Budgets : ${listB.length} ligne(s) — ${libelles.slice(0, 12).join(', ')}${libelles.length > 12 ? '…' : ''}`);

    const eff = await call('GET', '/nova/seditrh/effectifs?par=direction');
    const agents = eff.meta?.total ?? (eff.data || []).reduce((n, x) => n + (x.effectif || 0), 0);
    console.log(`Agents en poste : ${agents} (${eff.meta?.count ?? '?'} directions)`);

    const message = `Test APM : ${listB.length} budgets Sedit Finances en ${exercice} et ${agents} agents en poste (Sedit RH). Lu via API Nova avec une seule cle APM.`;
    console.log(`SMS : « ${message} »`);
    if (dryRun) { console.log('(--dry-run : SMS non envoyé)'); return; }
    const sms = await call('POST', '/sms/send', { mobile, message });
    console.log('Réponse SMS :', JSON.stringify(sms).slice(0, 300));
})().catch(e => { console.error('ÉCHEC :', e.message); process.exit(1); });
