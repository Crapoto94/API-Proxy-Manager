/**
 * Calendrier de la collectivité : jours fériés, vacances scolaires, fermetures de la mairie.
 *
 * - Jours fériés (métropole) : https://calendrier.api.gouv.fr/jours-feries/metropole/{année}.json
 * - Vacances scolaires : jeu de données « fr-en-calendrier-scolaire » de l'Éducation nationale
 *   (académie configurable, Créteil / zone C par défaut pour Ivry-sur-Seine).
 *   Synchronisés au démarrage puis chaque jour : rien à saisir.
 * - Fermetures spécifiques de la mairie (ponts, fermetures exceptionnelles, horaires réduits)
 *   et horaires d'ouverture hebdomadaires : saisis dans la console APM.
 *
 * Client (clé APM, permission calendar_read) : /api/v1/calendar/...
 *   GET day?date=AAAA-MM-JJ             la mairie est-elle ouverte ? (et pourquoi)
 *   GET range?from=…&to=…               un objet par jour (max 400 jours)
 *   GET next-open?date=…                prochain jour d'ouverture
 *   GET holidays?year=…                 jours fériés
 *   GET school-holidays?from=…&to=…     vacances scolaires
 *   GET closures?from=…&to=…            fermetures de la mairie
 * Admin (console) : /api/admin/calendar/...
 */
// fetch (natif) plutôt qu'axios : axios suit mal un proxy HTTP d'environnement vers une URL https (boucle de redirection)
async function getJson(url, params) {
    const u = new URL(url);
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined) u.searchParams.set(k, v);
    const r = await fetch(u, { signal: AbortSignal.timeout(20000), headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
}

const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const DEFAULT_HOURS = {
    lundi: [['08:30', '17:30']], mardi: [['08:30', '17:30']], mercredi: [['08:30', '17:30']],
    jeudi: [['08:30', '17:30']], vendredi: [['08:30', '17:30']], samedi: [['08:30', '12:00']], dimanche: [],
};

const isoDay = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => isoDay(new Date(new Date(s + 'T12:00:00Z').getTime() + n * 86400000));
const weekdayOf = (s) => WEEKDAYS[(new Date(s + 'T12:00:00Z').getUTCDay() + 6) % 7];
const parisDate = (isoTs) => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(isoTs));
const today = () => parisDate(new Date().toISOString());
const validDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T12:00:00Z')) && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;

module.exports = async function registerCalendar(app, db, authenticateAdmin) {
    await db.exec(`
        CREATE TABLE IF NOT EXISTS calendar_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            academie TEXT DEFAULT 'Créteil',
            zone TEXT DEFAULT 'Zone C',
            opening_hours TEXT,
            last_sync DATETIME,
            last_sync_status TEXT
        );
        CREATE TABLE IF NOT EXISTS calendar_holidays (
            date TEXT PRIMARY KEY,
            label TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS calendar_school_holidays (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            label TEXT NOT NULL,
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            annee_scolaire TEXT,
            zone TEXT,
            UNIQUE(label, start_date, zone)
        );
        -- Fermetures / horaires particuliers de la mairie, saisis dans la console.
        -- hours NULL = fermé toute la journée ; sinon horaires réduits du jour (JSON [[début, fin], …]).
        CREATE TABLE IF NOT EXISTS calendar_closures (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            label TEXT NOT NULL,
            hours TEXT,
            created_by TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
    `);
    await db.run('INSERT OR IGNORE INTO calendar_settings (id, opening_hours) VALUES (1, ?)', [JSON.stringify(DEFAULT_HOURS)]);

    // ------------------------------------------------------------ synchronisation État
    async function sync() {
        const s = await db.get('SELECT * FROM calendar_settings WHERE id = 1');
        const y = new Date().getFullYear();
        const msgs = [];
        try {
            let n = 0;
            for (const year of [y - 1, y, y + 1, y + 2]) {
                const data = await getJson(`https://calendrier.api.gouv.fr/jours-feries/metropole/${year}.json`);
                for (const [date, label] of Object.entries(data || {})) {
                    await db.run('INSERT INTO calendar_holidays (date, label) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET label = excluded.label', [date, label]);
                    n++;
                }
            }
            msgs.push(`${n} jours fériés`);
        } catch (e) { msgs.push(`jours fériés : échec (${e.message})`); }
        try {
            const where = `location="${s.academie}"`;
            const data = await getJson('https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-en-calendrier-scolaire/records', { where, order_by: 'start_date', limit: 100 });
            const rows = (data?.results || []).filter(x => ['-', 'Élèves', ''].includes(x.population || '-'));
            await db.run('DELETE FROM calendar_school_holidays WHERE zone = ?', [s.zone]);
            for (const x of rows) {
                const start = parisDate(x.start_date);
                // end_date = jour de reprise des cours → dernier jour de vacances = veille.
                // « Début des Vacances d'Été » n'a pas de fin : jusqu'au 31 août.
                let end = x.end_date && x.end_date !== x.start_date ? addDays(parisDate(x.end_date), -1) : `${start.slice(0, 4)}-08-31`;
                if (end < start) end = start;
                await db.run('INSERT OR IGNORE INTO calendar_school_holidays (label, start_date, end_date, annee_scolaire, zone) VALUES (?, ?, ?, ?, ?)',
                    [String(x.description).replace(/^Début des /, ''), start, end, x.annee_scolaire, x.zones || s.zone]);
            }
            msgs.push(`${rows.length} périodes de vacances (${s.academie})`);
        } catch (e) { msgs.push(`vacances scolaires : échec (${e.message})`); }
        const status = msgs.join(' · ');
        await db.run('UPDATE calendar_settings SET last_sync = CURRENT_TIMESTAMP, last_sync_status = ? WHERE id = 1', [status]);
        console.log(`[CALENDAR] Synchronisation : ${status}`);
        return status;
    }
    // Plusieurs backends (cluster/) : seul le leader rafraîchit (les données sont répliquées).
    const scheduled = () => (app.locals.isLeader && !app.locals.isLeader()) ? null : sync().catch(e => console.error('[CALENDAR]', e.message));
    setTimeout(scheduled, 20000);
    setInterval(scheduled, 24 * 3600 * 1000);

    // ------------------------------------------------------------ calcul
    async function computeRange(from, to) {
        const s = await db.get('SELECT * FROM calendar_settings WHERE id = 1');
        const hours = JSON.parse(s.opening_hours || 'null') || DEFAULT_HOURS;
        const [hol, school, clo] = await Promise.all([
            db.all('SELECT * FROM calendar_holidays WHERE date BETWEEN ? AND ?', [from, to]),
            db.all('SELECT * FROM calendar_school_holidays WHERE end_date >= ? AND start_date <= ? AND zone = ?', [from, to, s.zone]),
            db.all('SELECT * FROM calendar_closures WHERE end_date >= ? AND start_date <= ? ORDER BY start_date', [from, to]),
        ]);
        const holBy = Object.fromEntries(hol.map(h => [h.date, h.label]));
        const out = [];
        for (let d = from; d <= to; d = addDays(d, 1)) {
            const wd = weekdayOf(d);
            const sh = school.find(x => x.start_date <= d && x.end_date >= d);
            const closure = clo.find(x => x.start_date <= d && x.end_date >= d);
            const reasons = [];
            let dayHours = hours[wd] || [];
            if (!dayHours.length) reasons.push(`fermé le ${wd}`);
            if (holBy[d]) { reasons.push(`jour férié : ${holBy[d]}`); dayHours = []; }
            if (closure) {
                const ch = closure.hours ? JSON.parse(closure.hours) : null;
                if (ch && ch.length && !holBy[d]) { dayHours = ch; reasons.push(`horaires particuliers : ${closure.label}`); }
                else { dayHours = []; reasons.push(`fermeture : ${closure.label}`); }
            }
            out.push({
                date: d, weekday: wd, open: dayHours.length > 0, hours: dayHours.map(([a, b]) => ({ from: a, to: b })),
                public_holiday: holBy[d] || null,
                school_holiday: sh ? { label: sh.label, from: sh.start_date, to: sh.end_date } : null,
                closure: closure ? { id: closure.id, label: closure.label, from: closure.start_date, to: closure.end_date, reduced_hours: !!closure.hours } : null,
                reasons,
            });
        }
        return out;
    }

    const rangeParams = (req, res, maxDays = 400) => {
        const from = req.query.from || today();
        if (!validDay(from)) { res.status(400).json({ error: 'Paramètre from attendu au format AAAA-MM-JJ' }); return null; }
        const to = req.query.to || addDays(from, 30);
        if (!validDay(to) || to < from) { res.status(400).json({ error: 'Paramètres from / to attendus au format AAAA-MM-JJ (from ≤ to)' }); return null; }
        if ((new Date(to) - new Date(from)) / 86400000 > maxDays) { res.status(400).json({ error: `Période limitée à ${maxDays} jours` }); return null; }
        return { from, to };
    };

    // ------------------------------------------------------------ client /api/v1/calendar
    const { proxyRouter, verifyApiKey } = app.locals;

    /**
     * @openapi
     * /api/v1/calendar/day:
     *   get:
     *     tags: [Calendrier]
     *     summary: La mairie est-elle ouverte tel jour ? (fériés, fermetures, horaires)
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters:
     *       - { in: query, name: date, schema: { type: string, example: '2026-12-24' }, description: "Jour (AAAA-MM-JJ), aujourd'hui par défaut" }
     *     responses:
     *       200:
     *         description: "{ date, weekday, open, hours:[{from,to}], public_holiday, school_holiday, closure, reasons[] }"
     * /api/v1/calendar/range:
     *   get:
     *     tags: [Calendrier]
     *     summary: Ouverture de la mairie jour par jour sur une période (max 400 jours)
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters:
     *       - { in: query, name: from, schema: { type: string } }
     *       - { in: query, name: to, schema: { type: string } }
     *     responses: { 200: { description: "{ from, to, days: [...] }" } }
     * /api/v1/calendar/next-open:
     *   get:
     *     tags: [Calendrier]
     *     summary: Prochain jour d'ouverture de la mairie (à partir de date incluse)
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters: [{ in: query, name: date, schema: { type: string } }]
     *     responses: { 200: { description: Jour d'ouverture } }
     * /api/v1/calendar/holidays:
     *   get:
     *     tags: [Calendrier]
     *     summary: Jours fériés (métropole) d'une année
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters: [{ in: query, name: year, schema: { type: integer } }]
     *     responses: { 200: { description: "[{ date, label }]" } }
     * /api/v1/calendar/school-holidays:
     *   get:
     *     tags: [Calendrier]
     *     summary: Vacances scolaires de l'académie configurée
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters: [{ in: query, name: from, schema: { type: string } }, { in: query, name: to, schema: { type: string } }]
     *     responses: { 200: { description: "[{ label, start_date, end_date, annee_scolaire, zone }]" } }
     * /api/v1/calendar/closures:
     *   get:
     *     tags: [Calendrier]
     *     summary: Fermetures et horaires particuliers de la mairie
     *     security: [{ ApiKeyAuth: [] }]
     *     parameters: [{ in: query, name: from, schema: { type: string } }, { in: query, name: to, schema: { type: string } }]
     *     responses: { 200: { description: "[{ start_date, end_date, label, hours }]" } }
     */
    proxyRouter.get('/calendar/day', verifyApiKey, async (req, res) => {
        const d = req.query.date || today();
        if (!validDay(d)) return res.status(400).json({ error: 'date au format AAAA-MM-JJ' });
        res.json((await computeRange(d, d))[0]);
    });
    proxyRouter.get('/calendar/range', verifyApiKey, async (req, res) => {
        const p = rangeParams(req, res); if (!p) return;
        res.json({ ...p, days: await computeRange(p.from, p.to) });
    });
    proxyRouter.get('/calendar/next-open', verifyApiKey, async (req, res) => {
        const d = req.query.date || today();
        if (!validDay(d)) return res.status(400).json({ error: 'date au format AAAA-MM-JJ' });
        const day = (await computeRange(d, addDays(d, 60))).find(x => x.open);
        res.json(day || { error: 'Aucun jour d\'ouverture dans les 60 jours' });
    });
    proxyRouter.get('/calendar/holidays', verifyApiKey, async (req, res) => {
        const y = parseInt(req.query.year, 10) || new Date().getFullYear();
        res.json(await db.all('SELECT date, label FROM calendar_holidays WHERE date LIKE ? ORDER BY date', [`${y}-%`]));
    });
    proxyRouter.get('/calendar/school-holidays', verifyApiKey, async (req, res) => {
        const p = rangeParams(req, res, 1500); if (!p) return;
        res.json(await db.all('SELECT label, start_date, end_date, annee_scolaire, zone FROM calendar_school_holidays WHERE end_date >= ? AND start_date <= ? ORDER BY start_date', [p.from, p.to]));
    });
    proxyRouter.get('/calendar/closures', verifyApiKey, async (req, res) => {
        const p = rangeParams(req, res, 1500); if (!p) return;
        const rows = await db.all('SELECT start_date, end_date, label, hours FROM calendar_closures WHERE end_date >= ? AND start_date <= ? ORDER BY start_date', [p.from, p.to]);
        res.json(rows.map(r => ({ ...r, hours: r.hours ? JSON.parse(r.hours) : null })));
    });

    // ------------------------------------------------------------ admin
    app.get('/api/admin/calendar', authenticateAdmin, async (req, res) => {
        const s = await db.get('SELECT * FROM calendar_settings WHERE id = 1');
        const from = req.query.from && validDay(req.query.from) ? req.query.from : `${today().slice(0, 7)}-01`;
        const to = req.query.to && validDay(req.query.to) ? req.query.to : addDays(from, 41);
        const [days, closures, counts] = await Promise.all([
            computeRange(from, to),
            db.all('SELECT * FROM calendar_closures WHERE end_date >= ? ORDER BY start_date', [addDays(today(), -365)]),
            db.get('SELECT (SELECT COUNT(*) FROM calendar_holidays) h, (SELECT COUNT(*) FROM calendar_school_holidays) s'),
        ]);
        res.json({
            settings: { ...s, opening_hours: JSON.parse(s.opening_hours || 'null') || DEFAULT_HOURS },
            days, closures: closures.map(c => ({ ...c, hours: c.hours ? JSON.parse(c.hours) : null })), counts,
        });
    });
    app.put('/api/admin/calendar/settings', authenticateAdmin, async (req, res) => {
        const { academie, zone, opening_hours } = req.body || {};
        const hours = {};
        for (const wd of WEEKDAYS) hours[wd] = (opening_hours?.[wd] || []).filter(p => Array.isArray(p) && /^\d{2}:\d{2}$/.test(p[0]) && /^\d{2}:\d{2}$/.test(p[1]));
        await db.run('UPDATE calendar_settings SET academie = ?, zone = ?, opening_hours = ? WHERE id = 1', [academie || 'Créteil', zone || 'Zone C', JSON.stringify(hours)]);
        res.json({ ok: true });
    });
    app.post('/api/admin/calendar/sync', authenticateAdmin, async (req, res) => {
        try { res.json({ status: await sync() }); } catch (e) { res.status(500).json({ error: e.message }); }
    });
    app.post('/api/admin/calendar/closures', authenticateAdmin, async (req, res) => {
        const { start_date, end_date, label, hours } = req.body || {};
        if (!validDay(start_date) || !validDay(end_date || start_date) || (end_date || start_date) < start_date || !String(label || '').trim()) {
            return res.status(400).json({ error: 'Dates (AAAA-MM-JJ) et libellé obligatoires' });
        }
        const h = Array.isArray(hours) && hours.length ? JSON.stringify(hours) : null;
        const r = await db.run('INSERT INTO calendar_closures (start_date, end_date, label, hours, created_by) VALUES (?, ?, ?, ?, ?)',
            [start_date, end_date || start_date, String(label).trim(), h, req.user?.username || null]);
        res.status(201).json({ id: r.lastID });
    });
    app.delete('/api/admin/calendar/closures/:id', authenticateAdmin, async (req, res) => {
        await db.run('DELETE FROM calendar_closures WHERE id = ?', [req.params.id]);
        res.json({ ok: true });
    });
};
