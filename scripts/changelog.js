#!/usr/bin/env node
/**
 * Historique des versions de l'APM, un élément par push sur origin/main.
 *
 * Source : le journal local des mises à jour de origin/main (git reflog = chaque push / pull)
 * et la synthèse rédigée de chaque push dans scripts/changelog-notes.json (clé = commit poussé).
 * Produit backend/changelog.json, lu par le backend (version affichée, page « Historique »).
 *
 * Avant un push :
 *   1. commiter le travail ;
 *   2. ajouter dans changelog-notes.json une entrée "pending" { version, title, summary[] } ;
 *   3. node scripts/changelog.js  → ajoute la version en tête (commits origin/main..HEAD) ;
 *   4. commiter « chore(release): vX.Y.Z » puis pousser.
 * Au lancement suivant, l'entrée "pending" est rattachée au commit poussé.
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const notesFile = path.join(__dirname, 'changelog-notes.json');
const outFile = path.join(root, 'backend', 'changelog.json');
const git = (args) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' }).trim();
const isRelease = (s) => /^chore\(release\)/.test(s);

const notes = JSON.parse(fs.readFileSync(notesFile, 'utf8'));
const origin = git('rev-parse --short=7 origin/main');

// La version « en attente » a été poussée depuis : on la rattache au commit poussé.
if (notes.pending && notes.pending.base && notes.pending.base !== origin && !notes[origin]) {
    const { base, ...rest } = notes.pending;
    notes[origin] = rest;
    delete notes.pending;
    fs.writeFileSync(notesFile, JSON.stringify(notes, null, 2) + '\n');
    console.log(`Version ${rest.version} rattachée au push ${origin}`);
}

const commitsIn = (range) => {
    const out = git(`log --format=%h%x1f%aI%x1f%s ${range}`);
    return out ? out.split('\n').map(l => { const [hash, date, subject] = l.split('\x1f'); return { hash, date, subject }; }).filter(c => !isRelease(c.subject)) : [];
};

// Pushes, du plus ancien au plus récent
const events = git('reflog show origin/main --date=iso-strict --format=%h%x1f%gd%x1f%gs')
    .split('\n').filter(Boolean).reverse()
    .map(l => { const [hash, ref, how] = l.split('\x1f'); return { hash, date: (/@\{(.+)\}/.exec(ref) || [])[1], how }; });

const releases = [];
let prev = null;
for (const e of events) {
    const commits = commitsIn(prev ? `${prev}..${e.hash}` : e.hash);
    prev = e.hash;
    if (!commits.length) continue;
    const n = notes[e.hash];
    if (!n) { console.warn(`Pas de synthèse pour le push ${e.hash} (${e.date}) : ajoutée sans titre`); }
    releases.push({ version: n?.version || null, date: e.date, commit: e.hash, title: n?.title || commits[0].subject, summary: n?.summary || commits.map(c => c.subject), commits });
}

const pendingCommits = commitsIn('origin/main..HEAD');
if (notes.pending) {
    if (!notes.pending.base) { notes.pending.base = origin; fs.writeFileSync(notesFile, JSON.stringify(notes, null, 2) + '\n'); }
    releases.push({ version: notes.pending.version, date: new Date().toISOString(), commit: null, title: notes.pending.title, summary: notes.pending.summary, commits: pendingCommits });
} else if (pendingCommits.length) {
    console.warn(`${pendingCommits.length} commit(s) non poussé(s) sans entrée "pending" dans changelog-notes.json`);
}

releases.reverse();
const current = releases.find(r => r.version)?.version || '0.0.0';
fs.writeFileSync(outFile, JSON.stringify({ current, generated_at: new Date().toISOString(), releases }, null, 2) + '\n');
console.log(`backend/changelog.json : version ${current}, ${releases.length} push(s)`);
