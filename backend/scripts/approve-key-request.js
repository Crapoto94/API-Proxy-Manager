#!/usr/bin/env node
/**
 * Validation d'une demande de clé API par un opérateur, sur le serveur (sans session de console).
 * Même traitement que le bouton « Accorder » de la page « Demandes de clés » ; l'action est inscrite au
 * journal d'administration. La base est répliquée : l'autre backend reçoit la clé et la décision.
 *
 *   docker exec apm-backend node scripts/approve-key-request.js --list
 *   docker exec apm-backend node scripts/approve-key-request.js 12 --by "Opérateur" --expires 2026-12-12T22:59:59Z \
 *       [--name "Nom de la clé"] [--rights ad_auth,mail_send] [--env test|live] [--note "Clé temporaire"]
 *
 * Les mails de décision ne partent pas d'ici (l'application récupère sa clé seule ; la console prévient sinon).
 */
const path = require('path');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const { dbPaths } = require('../db');
const { createCipher } = require('../secrets');
const { approveRequest } = require('../key_requests');

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

(async () => {
    const paths = dbPaths();
    const db = await open({ filename: paths.main, driver: sqlite3.Database });
    await db.exec('PRAGMA busy_timeout = 10000');
    await db.run('ATTACH DATABASE ? AS logs', [paths.logs]);
    try {
        if (args.includes('--list') || !args.length) {
            const rows = await db.all("SELECT id, name, source, requested_by, environment, rights, created_at FROM key_requests WHERE status = 'pending' ORDER BY id");
            if (!rows.length) console.log('Aucune demande en attente.');
            for (const r of rows) console.log(`#${r.id}  ${r.name}  (${r.source || 'console'}, ${r.environment}, demandée le ${r.created_at} par ${r.requested_by})  droits : ${r.rights}`);
            return;
        }
        const id = parseInt(args[0], 10);
        const by = opt('by');
        if (!id || !by) throw new Error('Usage : approve-key-request.js <id> --by "<nom>" [--expires <date>] [--rights a,b] [--env test|live] [--note "..."]');
        const q = await db.get("SELECT * FROM key_requests WHERE id = ? AND status = 'pending'", [id]);
        if (!q) throw new Error(`Demande #${id} introuvable ou déjà traitée`);
        const cipher = await createCipher(db);
        const expires = opt('expires');
        const r = await approveRequest(db, cipher, q, {
            by, note: opt('note'), environment: opt('env'), name: opt('name'),
            rights: opt('rights') ? opt('rights').split(',').map(s => s.trim()).filter(Boolean) : undefined,
            fields: expires ? { expires_at: expires } : undefined,
        });
        await db.run('INSERT INTO admin_audit (actor, action, target, method, path, status, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [by, 'Demande de clé accordée (opérateur, sur le serveur)', r.name, 'CLI', path.basename(__filename), 200,
                `demande #${id} de ${q.requested_by} ; droits ${r.routesJson}${r.fields.expires_at ? ` ; expire le ${r.fields.expires_at} UTC` : ''}`, null]);
        console.log(`Demande #${id} accordée : clé « ${r.name} » (application #${r.appId}), droits ${r.routesJson}${r.fields.expires_at ? `, expire le ${r.fields.expires_at} UTC` : ''}.`);
        console.log('La clé attend sa récupération par le demandeur (une seule fois, sous 14 jours).');
    } finally { await db.close(); }
})().catch(e => { console.error(`Erreur : ${e.message}`); process.exit(1); });
