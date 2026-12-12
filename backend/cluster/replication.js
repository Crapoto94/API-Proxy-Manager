/**
 * Réplication de la base opérationnelle entre backends APM.
 *
 * Capture : des déclencheurs `_repl_<table>_ins|_upd|_upk|_del` (régénérés à chaque démarrage, le
 * schéma pouvant avoir changé) écrivent chaque modification locale dans `_changes` (clé primaire en
 * tableau JSON, ligne complète en objet JSON) et tiennent `_rowmeta` (qui a créé la ligne, dernier
 * auteur, horodatage, suppression). Ils ne capturent rien pendant l'application de changements reçus
 * (`_cluster_state.applying = '1'`, positionné uniquement à l'intérieur d'une transaction IMMEDIATE
 * de la connexion d'application : la connexion principale ne voit jamais ce drapeau à 1).
 *
 * Application : par lots, dans une transaction `BEGIN IMMEDIATE` ; dernier écrit gagne (ts puis
 * origine) ; collision d'identifiant (même id inséré des deux côtés pendant une coupure) : le nœud de
 * plus haute priorité (secours) renumérote sa propre ligne, le principal attend ; violation d'une
 * contrainte UNIQUE autre que la clé : le secours remplace sa ligne locale, le principal ignore le
 * changement et l'inscrit dans `_conflicts`.
 *
 * Journaux (proxy_logs, admin_audit, dans la base attachée `logs`) : ajout seul, lignes locales
 * (origin IS NULL) lues par curseur d'id, insérées chez le pair avec origin / origin_id.
 */

// Tables propres à chaque nœud (jamais répliquées), en plus des tables `_*` et `sqlite_*`.
const LOCAL_TABLES = new Set(['sqlite_sequence', 'backup_runs', 'anomaly_alerts', 'ai_model_status']);
const LOG_TABLES = ['proxy_logs', 'admin_audit'];

const isReplicated = (name) => !LOCAL_TABLES.has(name) && !name.startsWith('_') && !name.startsWith('sqlite_')
    && !/_avant_migration/.test(name);

// Références à mettre à jour quand une ligne est renumérotée (en plus des FOREIGN KEY déclarées).
// local : table non répliquée ; logs : table de la base des journaux (seulement les lignes locales).
const EXTRA_REFS = {
    external_apps: [
        { tbl: 'nova_keys', col: 'app_id' },
        { tbl: 'key_requests', col: 'app_id' },
        { tbl: 'anomaly_alerts', col: 'app_id', local: true },
        { tbl: 'proxy_logs', col: 'app_id', logs: true },
    ],
    users: [{ tbl: 'key_requests', col: 'requested_by_id' }],
    ai_models: [
        { tbl: 'ai_model_status', col: 'model_id', local: true },
        { tbl: 'ai_settings', col: 'default_model_id' },
    ],
};

const BLOB_PREFIX = '\u0001blob:';
const q = (n) => '"' + String(n).replace(/"/g, '""') + '"';
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const NODE_EXPR = "(SELECT v FROM _cluster_state WHERE k = 'node_id')";
const TS_EXPR = "strftime('%Y-%m-%d %H:%M:%f', 'now')";
const NOT_APPLYING = "(SELECT v FROM _cluster_state WHERE k = 'applying') IS NOT '1'";

async function ensureMetaTables(db) {
    await db.exec(`
        CREATE TABLE IF NOT EXISTS _cluster_state (k TEXT PRIMARY KEY, v TEXT);
        CREATE TABLE IF NOT EXISTS _changes (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            tbl TEXT NOT NULL, pk TEXT NOT NULL, op TEXT NOT NULL, data TEXT, ts TEXT NOT NULL, origin TEXT
        );
        CREATE INDEX IF NOT EXISTS _changes_tbl_pk ON _changes(tbl, pk);
        CREATE INDEX IF NOT EXISTS _changes_ts ON _changes(ts);
        CREATE TABLE IF NOT EXISTS _rowmeta (
            tbl TEXT NOT NULL, pk TEXT NOT NULL, ins_origin TEXT, last_origin TEXT, last_ts TEXT,
            deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tbl, pk)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS _peer_cursors (
            peer TEXT NOT NULL, stream TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, updated_at TEXT,
            PRIMARY KEY (peer, stream)
        );
        CREATE TABLE IF NOT EXISTS _peer_acks (peer TEXT PRIMARY KEY, seq INTEGER NOT NULL, ts TEXT);
        CREATE TABLE IF NOT EXISTS _conflicts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT DEFAULT CURRENT_TIMESTAMP, node TEXT, tbl TEXT, pk TEXT, detail TEXT
        );
        CREATE TABLE IF NOT EXISTS _cluster_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT DEFAULT CURRENT_TIMESTAMP, node TEXT, event TEXT
        );
    `);
}

/** Description d'une table (colonnes, clé primaire, singleton, colonnes pouvant contenir un BLOB). */
async function tableInfo(db, tbl, schema = 'main') {
    const cols = await db.all(`PRAGMA ${schema}.table_info(${q(tbl)})`);
    if (!cols.length) return null;
    const row = await db.get(`SELECT sql FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`, [tbl]);
    const pk = cols.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name);
    const pkCol = pk.length === 1 ? cols.find(c => c.name === pk[0]) : null;
    return {
        name: tbl,
        cols: cols.map(c => c.name),
        colSet: new Set(cols.map(c => c.name)),
        pk,
        intPk: !!pkCol && /^INTEGER$/i.test(String(pkCol.type).trim()),
        singleton: /CHECK\s*\(\s*"?id"?\s*=\s*1\s*\)/i.test(row?.sql || ''),
        blobCols: new Set(cols.filter(c => !c.type || /BLOB/i.test(c.type)).map(c => c.name)),
    };
}

async function replicatedTables(db) {
    const rows = await db.all("SELECT name FROM main.sqlite_master WHERE type = 'table' ORDER BY name");
    return rows.map(r => r.name).filter(isReplicated);
}

async function dropCapture(db) {
    const trg = await db.all("SELECT name FROM main.sqlite_master WHERE type = 'trigger' AND name LIKE '\\_repl\\_%' ESCAPE '\\'");
    for (const t of trg) await db.exec(`DROP TRIGGER IF EXISTS main.${q(t.name)}`);
    return trg.length;
}

function valueExpr(info, prefix, c) {
    const v = `${prefix}.${q(c)}`;
    return info.blobCols.has(c) ? `CASE WHEN typeof(${v}) = 'blob' THEN ${lit(BLOB_PREFIX)} || hex(${v}) ELSE ${v} END` : v;
}

// json_object est limité en nombre d'arguments : par paquets de 30 colonnes, complétés par json_set.
function dataExpr(info, prefix) {
    const chunks = [];
    for (let i = 0; i < info.cols.length; i += 30) chunks.push(info.cols.slice(i, i + 30));
    let expr = `json_object(${chunks[0].map(c => `${lit(c)}, ${valueExpr(info, prefix, c)}`).join(', ')})`;
    for (const ch of chunks.slice(1)) {
        expr = `json_set(${expr}, ${ch.map(c => `${lit('$."' + c.replace(/"/g, '\\"') + '"')}, ${valueExpr(info, prefix, c)}`).join(', ')})`;
    }
    return expr;
}

const pkExpr = (info, prefix) => `json_array(${info.pk.map(c => `${prefix}.${q(c)}`).join(', ')})`;

/** (Re)crée les déclencheurs de capture sur toutes les tables répliquées. */
async function installCapture(db) {
    await ensureMetaTables(db);
    const tables = await replicatedTables(db);
    const done = [], skipped = [];
    await db.exec('BEGIN IMMEDIATE');
    try {
        await dropCapture(db);
        for (const t of tables) {
            const info = await tableInfo(db, t);
            if (!info || !info.pk.length) { skipped.push(t); continue; }
            const T = lit(t), name = (s) => q(`_repl_${t}_${s}`);
            const pkNew = pkExpr(info, 'NEW'), pkOld = pkExpr(info, 'OLD');
            const samePk = info.pk.map(c => `OLD.${q(c)} IS NEW.${q(c)}`).join(' AND ');
            const nonPk = info.cols.filter(c => !info.pk.includes(c));
            const changed = nonPk.length ? nonPk.map(c => `OLD.${q(c)} IS NOT NEW.${q(c)}`).join(' OR ') : '0';
            const meta = (pk, ins, del) => `INSERT OR REPLACE INTO _rowmeta (tbl, pk, ins_origin, last_origin, last_ts, deleted)
                    VALUES (${T}, ${pk}, ${ins}, ${NODE_EXPR}, ${TS_EXPR}, ${del});`;
            const keepIns = (pk) => `(SELECT ins_origin FROM _rowmeta WHERE tbl = ${T} AND pk = ${pk})`;
            const change = (pk, op, data) => `INSERT INTO _changes (tbl, pk, op, data, ts, origin)
                    VALUES (${T}, ${pk}, '${op}', ${data}, ${TS_EXPR}, ${NODE_EXPR});`;
            await db.exec(`
                CREATE TRIGGER ${name('ins')} AFTER INSERT ON ${q(t)} WHEN ${NOT_APPLYING} BEGIN
                    ${change(pkNew, 'insert', dataExpr(info, 'NEW'))}
                    ${meta(pkNew, NODE_EXPR, 0)}
                END;
                CREATE TRIGGER ${name('upd')} AFTER UPDATE ON ${q(t)} WHEN ${NOT_APPLYING} AND (${samePk}) AND (${changed}) BEGIN
                    ${change(pkNew, 'update', dataExpr(info, 'NEW'))}
                    ${meta(pkNew, keepIns(pkNew), 0)}
                END;
                CREATE TRIGGER ${name('upk')} AFTER UPDATE ON ${q(t)} WHEN ${NOT_APPLYING} AND NOT (${samePk}) BEGIN
                    ${change(pkOld, 'delete', 'NULL')}
                    ${meta(pkOld, keepIns(pkOld), 1)}
                    ${change(pkNew, 'insert', dataExpr(info, 'NEW'))}
                    ${meta(pkNew, NODE_EXPR, 0)}
                END;
                CREATE TRIGGER ${name('del')} AFTER DELETE ON ${q(t)} WHEN ${NOT_APPLYING} BEGIN
                    ${change(pkOld, 'delete', 'NULL')}
                    ${meta(pkOld, keepIns(pkOld), 1)}
                END;
            `);
            done.push(t);
        }
        await db.exec('COMMIT');
    } catch (e) {
        await db.exec('ROLLBACK').catch(() => {});
        throw e;
    }
    return { tables: done, skipped };
}

// ---------------------------------------------------------------------------------------------
// Lecture (côté nœud qui sert ses changements)

async function readChanges(db, since, limit) {
    const rows = await db.all('SELECT seq, tbl, pk, op, data, ts, origin FROM _changes WHERE seq > ? ORDER BY seq LIMIT ?', [since, limit]);
    const head = (await db.get('SELECT MAX(seq) m FROM _changes')).m || 0;
    return { rows, head };
}

async function hasSchema(db, name) {
    return (await db.all('PRAGMA database_list')).some(d => d.name === name);
}

async function readLogs(db, table, since, limit) {
    if (!LOG_TABLES.includes(table)) throw Object.assign(new Error('Table inconnue'), { status: 400 });
    const rows = await db.all(`SELECT * FROM logs.${table} WHERE origin IS NULL AND id > ? ORDER BY id LIMIT ?`, [since, limit]);
    const head = (await db.get(`SELECT MAX(id) m FROM logs.${table} WHERE origin IS NULL`)).m || 0;
    return { rows, head };
}

// ---------------------------------------------------------------------------------------------
// Application (côté nœud qui reçoit)

function decodeRow(info, data) {
    const out = {};
    for (const [k, v] of Object.entries(data || {})) {
        if (!info.colSet.has(k)) continue;   // colonne inconnue ici (schéma plus récent chez le pair)
        out[k] = (typeof v === 'string' && v.startsWith(BLOB_PREFIX)) ? Buffer.from(v.slice(BLOB_PREFIX.length), 'hex') : v;
    }
    return out;
}

const localIsNewer = (meta, c) => !!meta && !!meta.last_ts
    && (meta.last_ts > c.ts || (meta.last_ts === c.ts && String(meta.last_origin || '') >= String(c.origin || '')));

async function addConflict(adb, ctx, tbl, pk, detail) {
    await adb.run('INSERT INTO _conflicts (node, tbl, pk, detail) VALUES (?, ?, ?, ?)', [ctx.peer, tbl, pk, detail]);
    ctx.onConflict?.({ tbl, pk, detail });
}

async function setMeta(adb, tbl, pk, ins, lastOrigin, ts, deleted) {
    await adb.run('INSERT OR REPLACE INTO _rowmeta (tbl, pk, ins_origin, last_origin, last_ts, deleted) VALUES (?, ?, ?, ?, ?, ?)',
        [tbl, pk, ins, lastOrigin, ts, deleted]);
}

/** Références vers une table : EXTRA_REFS + FOREIGN KEY déclarées vers sa clé. */
async function refsFor(adb, info, cache) {
    if (cache.refs?.[info.name]) return cache.refs[info.name];
    const refs = [...(EXTRA_REFS[info.name] || [])];
    for (const t of await adb.all("SELECT name FROM main.sqlite_master WHERE type = 'table'")) {
        if (t.name.startsWith('sqlite_')) continue;
        for (const fk of await adb.all(`PRAGMA main.foreign_key_list(${q(t.name)})`)) {
            if (fk.table !== info.name || (fk.to && fk.to !== info.pk[0])) continue;
            if (!refs.some(r => r.tbl === t.name && r.col === fk.from && !r.logs)) refs.push({ tbl: t.name, col: fk.from, local: !isReplicated(t.name) });
        }
    }
    (cache.refs ||= {})[info.name] = refs;
    return refs;
}

/** Fait pointer les références de oldId vers newId (lignes et changements locaux en attente). */
async function remapRefs(adb, info, oldId, newId, ctx, cache) {
    for (const r of await refsFor(adb, info, cache)) {
        if (r.logs) {
            if (cache.hasLogs && (await adb.all(`PRAGMA logs.table_info(${q(r.tbl)})`)).some(c => c.name === r.col))
                await adb.run(`UPDATE logs.${q(r.tbl)} SET ${q(r.col)} = ? WHERE ${q(r.col)} = ? AND origin IS NULL`, [newId, oldId]);
            continue;
        }
        const cols = await adb.all(`PRAGMA main.table_info(${q(r.tbl)})`);
        if (!cols.some(c => c.name === r.col)) continue;   // table ou colonne absente ici
        await adb.run(`UPDATE main.${q(r.tbl)} SET ${q(r.col)} = ? WHERE ${q(r.col)} = ?`, [newId, oldId]);
        if (!r.local) {
            const path = '$."' + r.col + '"';
            await adb.run(`UPDATE _changes SET data = json_set(data, ?, ?) WHERE tbl = ? AND origin = ? AND data IS NOT NULL AND json_extract(data, ?) = ?`,
                [path, newId, r.tbl, ctx.self, path, oldId]);
        }
    }
}

/** Collision d'identifiant : la ligne locale (insérée ici) prend un nouvel id. */
async function renumber(adb, info, oldId, ctx, cache) {
    const t = info.name, col = info.pk[0];
    const mx = (await adb.get(`SELECT MAX(${q(col)}) m FROM main.${q(t)}`)).m || 0;
    const sq = (await adb.get("SELECT seq FROM main.sqlite_sequence WHERE name = ?", [t]).catch(() => null))?.seq || 0;
    const newId = Math.max(mx, sq) + 1;
    await adb.run(`UPDATE main.${q(t)} SET ${q(col)} = ? WHERE ${q(col)} = ?`, [newId, oldId]);
    await remapRefs(adb, info, oldId, newId, ctx, cache);
    const oldPk = JSON.stringify([oldId]), newPk = JSON.stringify([newId]);
    await adb.run(`UPDATE _changes SET pk = ?, data = CASE WHEN data IS NULL THEN NULL ELSE json_set(data, ?, ?) END
                   WHERE tbl = ? AND pk = ? AND origin = ?`, [newPk, '$."' + col + '"', newId, t, oldPk, ctx.self]);
    await adb.run('DELETE FROM _rowmeta WHERE tbl = ? AND pk = ?', [t, newPk]);
    await adb.run('UPDATE _rowmeta SET pk = ? WHERE tbl = ? AND pk = ?', [newPk, t, oldPk]);
    const detail = `Collision d'identifiant avec ${ctx.peer} : ligne locale ${t} #${oldId} renumérotée en #${newId}`;
    await addConflict(adb, ctx, t, oldPk, detail);
    console.warn(`[CLUSTER] ${detail}`);
    return newId;
}

function upsertSql(info, cols) {
    const nonPk = cols.filter(c => !info.pk.includes(c));
    const set = nonPk.length ? `DO UPDATE SET ${nonPk.map(c => `${q(c)} = excluded.${q(c)}`).join(', ')}` : 'DO NOTHING';
    return `INSERT INTO main.${q(info.name)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
            ON CONFLICT (${info.pk.map(q).join(', ')}) ${set}`;
}

/** Violation UNIQUE hors clé : renvoie les lignes locales en conflit (clé primaire) ou null. */
async function uniqueConflicts(adb, info, row, err) {
    const m = /UNIQUE constraint failed: (.+)$/.exec(err.message || '');
    if (!m || m[1].startsWith('index')) return null;
    const cols = m[1].split(',').map(s => s.trim().split('.').pop());
    if (cols.every(c => info.pk.includes(c))) return null;
    if (!cols.every(c => c in row)) return null;
    const where = cols.map(c => `${q(c)} = ?`).join(' AND ');
    const notSelf = info.pk.map(c => `${q(c)} IS NOT ?`).join(' OR ');
    const rows = await adb.all(`SELECT ${info.pk.map(q).join(', ')} FROM main.${q(info.name)} WHERE ${where} AND (${notSelf})`,
        [...cols.map(c => row[c]), ...info.pk.map(c => row[c])]);
    return { cols, rows: rows.map(r => info.pk.map(c => r[c])) };
}

async function getInfo(adb, tbl, cache) {
    if (!(tbl in (cache.info ||= {}))) cache.info[tbl] = isReplicated(tbl) ? await tableInfo(adb, tbl) : null;
    return cache.info[tbl];
}

const isSecondary = (ctx) => ctx.selfPriority > ctx.peerPriority || (ctx.selfPriority === ctx.peerPriority && ctx.self > ctx.peer);

/**
 * Applique un changement. Retourne 'applied' | 'skipped' | 'blocked' (collision : le principal attend
 * que le secours renumérote, le lot s'arrête avant ce changement).
 */
async function applyOne(adb, c, ctx, cache) {
    const info = await getInfo(adb, c.tbl, cache);
    if (!info || !info.pk.length) {
        await addConflict(adb, ctx, c.tbl, c.pk, `Table ${c.tbl} absente ou non répliquée ici : changement ignoré`);
        return 'skipped';
    }
    const pkVals = JSON.parse(c.pk);
    const whereSql = info.pk.map(k => `${q(k)} = ?`).join(' AND ');
    let meta = await adb.get('SELECT * FROM _rowmeta WHERE tbl = ? AND pk = ?', [c.tbl, c.pk]);

    // Collision : même id inséré ici et chez le pair pendant une coupure.
    if (c.op === 'insert' && info.intPk && !info.singleton && meta && !meta.deleted && meta.ins_origin === ctx.self && c.origin !== ctx.self
        && (await adb.get(`SELECT 1 FROM main.${q(c.tbl)} WHERE ${whereSql}`, pkVals))) {
        if (!isSecondary(ctx)) return 'blocked';
        await renumber(adb, info, pkVals[0], ctx, cache);
        meta = null;
    }

    if (localIsNewer(meta, c)) return 'skipped';

    if (c.op === 'delete') {
        await adb.run(`DELETE FROM main.${q(c.tbl)} WHERE ${whereSql}`, pkVals);
        await setMeta(adb, c.tbl, c.pk, meta?.ins_origin ?? null, c.origin, c.ts, 1);
        return 'applied';
    }

    const row = decodeRow(info, JSON.parse(c.data || '{}'));
    info.pk.forEach((k, i) => { row[k] = pkVals[i]; });
    const cols = Object.keys(row);
    const sql = upsertSql(info, cols);
    for (let attempt = 0; ; attempt++) {
        try {
            await adb.run(sql, cols.map(k => row[k]));
            break;
        } catch (e) {
            if (!/UNIQUE/.test(e.message || '') || attempt > 3) throw e;
            const u = await uniqueConflicts(adb, info, row, e);
            if (!u || !u.rows.length) throw e;
            const desc = u.cols.map(col => `${col}=${JSON.stringify(row[col])}`).join(', ');
            if (!isSecondary(ctx)) {
                await addConflict(adb, ctx, c.tbl, c.pk, `Valeur unique déjà présente ici (${desc}) : changement de ${ctx.peer} ignoré`);
                return 'skipped';
            }
            for (const localPk of u.rows) {
                const lpk = JSON.stringify(localPk);
                await adb.run(`DELETE FROM main.${q(c.tbl)} WHERE ${whereSql}`, localPk);
                if (info.intPk) await remapRefs(adb, info, localPk[0], pkVals[0], ctx, cache);
                await adb.run('DELETE FROM _rowmeta WHERE tbl = ? AND pk = ?', [c.tbl, lpk]);
                await adb.run('DELETE FROM _changes WHERE tbl = ? AND pk = ? AND origin = ?', [c.tbl, lpk, ctx.self]);
                await addConflict(adb, ctx, c.tbl, lpk, `Valeur unique en double (${desc}) : ligne locale ${lpk} remplacée par celle de ${ctx.peer} ${c.pk}`);
            }
        }
    }
    const ins = c.op === 'insert' ? c.origin : (meta?.ins_origin ?? null);
    await setMeta(adb, c.tbl, c.pk, ins, c.origin, c.ts, 0);
    return 'applied';
}

/**
 * Applique un lot de changements reçus de ctx.peer et avance le curseur dans la même transaction.
 * ctx = { self, peer, selfPriority, peerPriority, hasLogs, onConflict }
 * Retourne { applied, skipped, last, blocked }.
 */
async function applyBatch(adb, changes, ctx) {
    const cache = { hasLogs: ctx.hasLogs };
    const res = { applied: 0, skipped: 0, last: null, blocked: null };
    if (!changes.length) return res;
    await adb.exec('BEGIN IMMEDIATE');
    try {
        await adb.run("INSERT OR REPLACE INTO _cluster_state (k, v) VALUES ('applying', '1')");
        for (const c of changes) {
            await adb.exec('SAVEPOINT one');
            let r;
            try {
                r = await applyOne(adb, c, ctx, cache);
                await adb.exec('RELEASE one');
            } catch (e) {
                await adb.exec('ROLLBACK TO one');
                await adb.exec('RELEASE one');
                await addConflict(adb, ctx, c.tbl, c.pk, `Changement ${c.op} non applicable : ${e.message}`);
                console.error(`[CLUSTER] Changement ${c.peer || ctx.peer}#${c.seq} (${c.op} ${c.tbl} ${c.pk}) non applicable :`, e.message);
                r = 'skipped';
            }
            if (r === 'blocked') { res.blocked = c; break; }
            res[r === 'applied' ? 'applied' : 'skipped']++;
            res.last = c.seq;
        }
        await adb.run("INSERT OR REPLACE INTO _cluster_state (k, v) VALUES ('applying', '0')");
        if (res.last !== null) {
            await adb.run(`INSERT INTO _peer_cursors (peer, stream, cursor, updated_at) VALUES (?, 'changes', ?, CURRENT_TIMESTAMP)
                           ON CONFLICT (peer, stream) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`, [ctx.peer, res.last]);
        }
        await adb.exec('COMMIT');
    } catch (e) {
        await adb.exec('ROLLBACK').catch(() => {});
        throw e;
    }
    return res;
}

/** Insère des journaux reçus d'un pair (INSERT OR IGNORE grâce à l'index unique origin/origin_id). */
async function applyLogs(adb, table, rows, peer) {
    if (!rows.length) return { inserted: 0, last: null };
    const info = await tableInfo(adb, table, 'logs');
    const cols = info.cols.filter(c => !['id', 'origin', 'origin_id'].includes(c) && c in rows[0]);
    const sql = `INSERT OR IGNORE INTO logs.${q(table)} (${[...cols, 'origin', 'origin_id'].map(q).join(', ')})
                 VALUES (${[...cols, 'o', 'i'].map(() => '?').join(', ')})`;
    let inserted = 0, last = null;
    await adb.exec('BEGIN IMMEDIATE');
    try {
        for (const r of rows) {
            inserted += (await adb.run(sql, [...cols.map(c => r[c]), peer, r.id])).changes;
            last = r.id;
        }
        await adb.run(`INSERT INTO _peer_cursors (peer, stream, cursor, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                       ON CONFLICT (peer, stream) DO UPDATE SET cursor = MAX(cursor, excluded.cursor), updated_at = excluded.updated_at`, [peer, table, last]);
        await adb.exec('COMMIT');
    } catch (e) {
        await adb.exec('ROLLBACK').catch(() => {});
        throw e;
    }
    return { inserted, last };
}

/** Curseur des journaux d'un pair : max(curseur mémorisé, plus grand origin_id déjà reçu). */
async function logsCursor(db, table, peer) {
    const stored = (await db.get("SELECT cursor FROM _peer_cursors WHERE peer = ? AND stream = ?", [peer, table]))?.cursor || 0;
    const seen = (await db.get(`SELECT MAX(origin_id) m FROM logs.${q(table)} WHERE origin = ?`, [peer]))?.m || 0;
    return Math.max(stored, seen);
}

async function changesCursor(db, peer) {
    return (await db.get("SELECT cursor FROM _peer_cursors WHERE peer = ? AND stream = 'changes'", [peer]))?.cursor || 0;
}

module.exports = {
    LOCAL_TABLES, LOG_TABLES, isReplicated, ensureMetaTables, tableInfo, replicatedTables,
    installCapture, dropCapture, readChanges, readLogs, applyBatch, applyLogs, logsCursor, changesCursor, hasSchema,
};
