import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
    Plus, Search, KeyRound, Trash2, Copy, Check, Loader2, Power, Pencil, ScrollText, BarChart3,
    ChevronDown, ChevronRight, X, AlertTriangle, Eye, PenLine, Database
} from 'lucide-react';
import { API_BASE_URL } from '../config';
import { Sparkline, fmtAgo, fmtNum } from '../components/Charts';

const API = `${API_BASE_URL}/api`;

type Perm = { id: string; label: string; service: string; access: 'read' | 'write' };
type AppRow = { id: number; name: string; api_key: string; is_active: number; authorized_routes: string; created_at: string };

const parseRoutes = (json: string): string[] => {
    try { const r = JSON.parse(json || '["*"]'); return Array.isArray(r) ? r : ['*']; } catch { return ['*']; }
};

/** Regroupe le catalogue par service, dans l'ordre d'apparition. */
const groupByService = (catalog: Perm[]) => {
    const groups: { service: string; perms: Perm[] }[] = [];
    for (const p of catalog) {
        let g = groups.find(x => x.service === p.service);
        if (!g) groups.push(g = { service: p.service, perms: [] });
        g.perms.push(p);
    }
    return groups;
};

/** Résumé lisible des droits d'une clé : un badge par service, L (lecture) / É (écriture). */
const RightsSummary: React.FC<{ routes: string[]; catalog: Perm[] }> = ({ routes, catalog }) => {
    if (routes.includes('*')) return <span className="text-[10px] font-black text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded">ACCÈS TOTAL</span>;
    const groups = groupByService(catalog).map(g => {
        const has = g.perms.filter(p => routes.includes(p.id));
        return { service: g.service, read: has.some(p => p.access === 'read'), write: has.some(p => p.access === 'write') };
    }).filter(g => g.read || g.write);
    if (!groups.length) return <span className="text-[10px] font-bold text-rose-600">aucun droit</span>;
    return (
        <div className="flex flex-wrap gap-1">
            {groups.map(g => (
                <span key={g.service} className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${g.write ? 'bg-orange-50 border-orange-200 text-orange-800' : 'bg-slate-50 border-slate-200 text-slate-700'}`}
                    title={g.write ? 'Lecture et/ou écriture' : 'Lecture seule'}>
                    {g.service}{g.write ? ' · É' : ''}
                </span>
            ))}
        </div>
    );
};

const AppManagement: React.FC = () => {
    const navigate = useNavigate();
    const [apps, setApps] = useState<AppRow[]>([]);
    const [catalog, setCatalog] = useState<Perm[]>([]);
    const [usage, setUsage] = useState<Record<number, any>>({});
    const [nova, setNova] = useState<Record<number, any[]>>({});
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'unused'>('all');
    const [editing, setEditing] = useState<AppRow | 'new' | null>(null);
    const [copied, setCopied] = useState<number | null>(null);
    const [created, setCreated] = useState<{ name: string; api_key: string } | null>(null);

    const load = async () => {
        try {
            const [a, c] = await Promise.all([axios.get(`${API}/admin/external/apps`), axios.get(`${API}/admin/external/permissions`)]);
            setApps(a.data); setCatalog(c.data);
        } finally { setLoading(false); }
        // Usage et sous-clés Nova : non bloquants
        axios.get(`${API}/admin/usage/overview`, { params: { days: 30 } })
            .then(r => setUsage(Object.fromEntries(r.data.apps.map((x: any) => [x.id, x])))).catch(() => {});
        axios.get(`${API}/admin/nova/apps`).then(r => {
            const m: Record<number, any[]> = {};
            for (const k of r.data) if (k.status !== 'revoked') (m[k.app_id] = m[k.app_id] || []).push(k);
            setNova(m);
        }).catch(() => {});
    };
    useEffect(() => { load(); }, []);

    const copyKey = async (app: AppRow) => {
        await navigator.clipboard.writeText(app.api_key);
        setCopied(app.id); setTimeout(() => setCopied(null), 1500);
    };
    const toggle = async (app: AppRow) => {
        if (app.is_active && !window.confirm(`Désactiver la clé « ${app.name} » ? Ses appels seront refusés.`)) return;
        await axios.put(`${API}/admin/external/apps/${app.id}/toggle`); load();
    };
    const [deleting, setDeleting] = useState<AppRow | null>(null);
    const remove = (app: AppRow) => setDeleting(app);

    const rows = useMemo(() => apps
        .filter(a => !search || a.name.toLowerCase().includes(search.toLowerCase()))
        .filter(a => statusFilter === 'all' || (statusFilter === 'active' ? a.is_active : statusFilter === 'inactive' ? !a.is_active : (a.is_active && !(usage[a.id]?.total))))
        .sort((x, y) => (usage[y.id]?.total || 0) - (usage[x.id]?.total || 0) || x.name.localeCompare(y.name)), [apps, search, statusFilter, usage]);

    const totalAccess = apps.filter(a => a.is_active && parseRoutes(a.authorized_routes).includes('*')).length;
    const unused = apps.filter(a => a.is_active && usage[a.id] && !usage[a.id].total).length;

    if (loading) return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-blue-600" size={32} /></div>;

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <div className="flex items-end justify-between gap-3 flex-wrap">
                <div>
                    <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><KeyRound className="text-blue-600" /> Clés API</h2>
                    <p className="text-slate-500 text-sm font-medium">
                        {apps.length} clés · {apps.filter(a => a.is_active).length} actives
                        {totalAccess > 0 && <> · <span className="text-amber-700 font-bold">{totalAccess} en accès total</span></>}
                        {unused > 0 && <> · <span className="text-slate-700 font-bold">{unused} sans appel sur 30 j</span></>}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <Link to="/usage" className="text-xs font-black text-blue-700 bg-blue-50 hover:bg-blue-100 px-3 py-2 rounded-md flex items-center gap-1.5"><BarChart3 size={14} /> Analyse des usages</Link>
                    <button onClick={() => setEditing('new')} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 px-3 py-2 rounded-md flex items-center gap-1.5"><Plus size={14} /> Nouvelle clé</button>
                </div>
            </div>

            <div className="text-xs text-slate-600 bg-white border border-slate-200 rounded-md px-3 py-2">
                Les applications appellent <code className="font-mono text-slate-800">/api/v1/…</code> avec l'en-tête <code className="font-mono text-slate-800">X-API-KEY</code>.
                Pour Oracle, la même clé donne accès à <code className="font-mono text-slate-800">/api/v1/nova/&lt;api&gt;/…</code> : l'APM ajoute automatiquement la sous-clé API Nova.
            </div>

            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2 flex-wrap">
                    <div className="relative">
                        <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Rechercher une clé…" className="text-xs border border-slate-200 rounded pl-7 pr-2 py-1.5 w-56" />
                    </div>
                    <div className="flex border border-slate-200 rounded overflow-hidden">
                        {([['all', 'Toutes'], ['active', 'Actives'], ['unused', 'Inutilisées'], ['inactive', 'Désactivées']] as const).map(([v, l]) => (
                            <button key={v} onClick={() => setStatusFilter(v)} className={`px-2.5 py-1 text-[11px] font-bold ${statusFilter === v ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{l}</button>
                        ))}
                    </div>
                    <span className="ml-auto text-[10px] font-bold text-slate-400">usage sur 30 jours · trié par volume</span>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                        <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                            <tr>
                                <th className="text-left px-3 py-2">Clé / application</th>
                                <th className="text-left px-2">Droits</th>
                                <th className="text-left px-2">Usage 30 j</th>
                                <th className="text-right px-2">Appels</th>
                                <th className="text-left px-2">Dernier appel</th>
                                <th className="text-left px-2">Sous-clés Nova</th>
                                <th className="text-right px-3">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(a => {
                                const u = usage[a.id];
                                const routes = parseRoutes(a.authorized_routes);
                                return (
                                    <tr key={a.id} className={`border-t border-slate-100 hover:bg-slate-50 ${a.is_active ? '' : 'opacity-50'}`}>
                                        <td className="px-3 py-2">
                                            <div className="flex items-center gap-1.5">
                                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${!a.is_active ? 'bg-slate-300' : u?.calls_7d ? 'bg-emerald-500' : u?.total ? 'bg-amber-400' : 'bg-slate-300'}`} />
                                                <button onClick={() => setEditing(a)} className="font-bold text-slate-900 hover:text-blue-700 text-left">{a.name}</button>
                                                {!a.is_active && <span className="text-[9px] font-black text-slate-500">DÉSACTIVÉE</span>}
                                            </div>
                                            <button onClick={() => copyKey(a)} className="mt-0.5 font-mono text-[10px] text-slate-400 hover:text-blue-700 flex items-center gap-1" title="Copier la clé">
                                                {a.api_key.slice(0, 8)}…{a.api_key.slice(-4)} {copied === a.id ? <Check size={10} className="text-emerald-600" /> : <Copy size={10} />}
                                            </button>
                                        </td>
                                        <td className="px-2 py-2 max-w-[320px]"><RightsSummary routes={routes} catalog={catalog} /></td>
                                        <td className="px-2">{u ? <Sparkline values={u.series} width={120} height={24} /> : <span className="text-slate-300">—</span>}</td>
                                        <td className="px-2 text-right">
                                            <span className="font-black text-slate-900">{fmtNum(u?.total)}</span>
                                            {u?.errors ? <span className="block text-[10px] text-rose-600 font-bold">{fmtNum(u.errors)} err.</span> : null}
                                        </td>
                                        <td className="px-2 text-slate-500 whitespace-nowrap">{u ? fmtAgo(u.last_call) : '—'}</td>
                                        <td className="px-2">
                                            {(nova[a.id] || []).length
                                                ? <div className="flex flex-wrap gap-1">{nova[a.id].map(k => <span key={k.id} className="text-[10px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded" title={(k.scopes || []).join(', ')}>{k.nova_api}{k.environnement !== 'prod' ? ` (${k.environnement})` : ''}</span>)}</div>
                                                : <span className="text-slate-300">—</span>}
                                        </td>
                                        <td className="px-3 text-right whitespace-nowrap">
                                            <button onClick={() => setEditing(a)} className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded" title="Modifier les droits"><Pencil size={14} /></button>
                                            <button onClick={() => navigate(`/usage?app=${a.id}`)} className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded" title="Statistiques d'usage"><BarChart3 size={14} /></button>
                                            <button onClick={() => navigate(`/logs?app=${a.id}`)} className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded" title="Journaux"><ScrollText size={14} /></button>
                                            <button onClick={() => toggle(a)} className={`p-1.5 rounded ${a.is_active ? 'text-slate-500 hover:text-amber-700 hover:bg-amber-50' : 'text-emerald-600 hover:bg-emerald-50'}`} title={a.is_active ? 'Désactiver' : 'Réactiver'}><Power size={14} /></button>
                                            <button onClick={() => remove(a)} className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded" title="Supprimer"><Trash2 size={14} /></button>
                                        </td>
                                    </tr>
                                );
                            })}
                            {rows.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-slate-400 italic">Aucune clé</td></tr>}
                        </tbody>
                    </table>
                </div>
            </div>

            {editing && (
                <KeyEditor
                    app={editing === 'new' ? null : editing}
                    catalog={catalog}
                    usage={editing === 'new' ? null : usage[editing.id]}
                    novaKeys={editing === 'new' ? [] : nova[editing.id] || []}
                    onClose={() => setEditing(null)}
                    onSaved={(res) => { setEditing(null); if (res) setCreated(res); load(); }}
                />
            )}

            {deleting && <DeleteKey app={deleting} onClose={() => setDeleting(null)} onDone={() => { setDeleting(null); load(); }} />}

            {created && (
                <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-lg w-full max-w-lg p-5 space-y-3">
                        <h3 className="font-black text-slate-900">Clé créée pour « {created.name} »</h3>
                        <p className="text-xs text-slate-600">À transmettre à l'application (en-tête <code>X-API-KEY</code>). Elle reste consultable dans cette page.</p>
                        <div className="font-mono text-xs bg-slate-50 border border-slate-200 rounded p-2 break-all">{created.api_key}</div>
                        <div className="flex justify-end gap-2">
                            <button onClick={() => navigator.clipboard.writeText(created.api_key)} className="text-xs font-black text-blue-700 bg-blue-50 px-3 py-1.5 rounded flex items-center gap-1"><Copy size={12} /> Copier</button>
                            <button onClick={() => setCreated(null)} className="text-xs font-black text-white bg-slate-800 px-3 py-1.5 rounded">Fermer</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

/** Suppression d'une clé : propose de supprimer aussi ses journaux (cascade) ou de les conserver. */
const DeleteKey: React.FC<{ app: AppRow; onClose: () => void; onDone: () => void }> = ({ app, onClose, onDone }) => {
    const [p, setP] = useState<any>(null);
    const [purge, setPurge] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => { axios.get(`${API}/admin/external/apps/${app.id}/delete-preview`).then(r => setP(r.data)).catch(e => setError(e.message)); }, [app.id]);
    const go = async () => {
        setBusy(true);
        try { await axios.delete(`${API}/admin/external/apps/${app.id}`, { params: { purge_logs: purge ? 1 : 0 } }); onDone(); }
        catch (e: any) { setError(e.response?.data?.error || e.message); setBusy(false); }
    };
    return (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" onClick={onClose}>
            <div className="bg-white rounded-lg w-full max-w-lg p-5 space-y-3" onClick={e => e.stopPropagation()}>
                <h3 className="font-black text-slate-900 flex items-center gap-2"><Trash2 size={16} className="text-rose-600" /> Supprimer la clé « {app.name} » ?</h3>
                <p className="text-xs text-slate-600">L'application qui l'utilise ne pourra plus appeler l'API. Irréversible : en cas de doute, préférez « Désactiver ».</p>
                {!p ? (error ? <p className="text-xs text-rose-600">{error}</p> : <Loader2 className="animate-spin text-blue-600" size={18} />) : (
                    <div className="space-y-2 text-xs">
                        <div className="border border-slate-200 rounded p-2 space-y-1.5">
                            <p className="font-bold text-slate-700">Journaux de cette clé : {fmtNum(p.logs)} appel(s) détaillé(s){p.daily_rows ? ` + ${fmtNum(p.daily_calls)} appel(s) archivé(s) par jour` : ''}{p.first ? ` (du ${new Date(p.first.replace(' ', 'T') + 'Z').toLocaleDateString('fr-FR')} au ${new Date(p.last.replace(' ', 'T') + 'Z').toLocaleDateString('fr-FR')})` : ''}</p>
                            <label className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={!purge} onChange={() => setPurge(false)} /> Conserver les journaux (traçabilité ; ils restent dans « Journaux » et les statistiques)</label>
                            <label className="flex items-center gap-2 cursor-pointer text-rose-700 font-bold"><input type="radio" checked={purge} onChange={() => setPurge(true)} disabled={!p.logs && !p.daily_rows} /> Supprimer aussi les journaux de cette clé</label>
                        </div>
                        {p.nova_keys.length > 0 && <p className="text-indigo-800 bg-indigo-50 rounded p-2">Ses sous-clés API Nova seront révoquées : {p.nova_keys.map((k: any) => `${k.nova_api} (${k.environnement})`).join(', ')}.</p>}
                    </div>
                )}
                {error && p && <p className="text-xs font-bold text-rose-600">{error}</p>}
                <div className="flex justify-end gap-2">
                    <button onClick={onClose} className="text-xs font-bold text-slate-600 px-3 py-2">Annuler</button>
                    <button onClick={go} disabled={busy || !p} className="text-xs font-black text-white bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 px-4 py-2 rounded flex items-center gap-1">{busy && <Loader2 size={12} className="animate-spin" />}Supprimer{purge ? ' la clé et ses journaux' : ' la clé'}</button>
                </div>
            </div>
        </div>
    );
};

/** Éditeur de clé : nom + droits par service (aucun / lecture seule / lecture et écriture). */
const KeyEditor: React.FC<{ app: AppRow | null; catalog: Perm[]; usage: any; novaKeys: any[]; onClose: () => void; onSaved: (created?: { name: string; api_key: string }) => void }> = ({ app, catalog, usage, novaKeys, onClose, onSaved }) => {
    const initialRoutes = app ? parseRoutes(app.authorized_routes) : [];
    const [name, setName] = useState(app?.name || '');
    const [allAccess, setAllAccess] = useState(initialRoutes.includes('*'));
    const [selected, setSelected] = useState<string[]>(initialRoutes.includes('*') ? catalog.filter(p => p.access === 'read').map(p => p.id) : initialRoutes);
    const [open, setOpen] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const groups = groupByService(catalog);
    const used: Record<string, any> = Object.fromEntries((usage?.permissions || []).map((p: any) => [p.id, p]));

    const level = (g: { perms: Perm[] }) => {
        const has = g.perms.filter(p => selected.includes(p.id));
        if (!has.length) return 'none';
        if (has.some(p => p.access === 'write')) return 'write';
        return 'read';
    };
    const setLevel = (g: { perms: Perm[] }, lvl: 'none' | 'read' | 'write') => {
        const ids = g.perms.map(p => p.id);
        const keep = selected.filter(s => !ids.includes(s));
        const add = lvl === 'none' ? [] : g.perms.filter(p => p.access === 'read' || lvl === 'write').map(p => p.id);
        setSelected([...keep, ...add]);
    };
    const togglePerm = (id: string) => setSelected(selected.includes(id) ? selected.filter(s => s !== id) : [...selected, id]);

    const save = async () => {
        if (!name.trim()) return setError('Nom obligatoire');
        setSaving(true); setError(null);
        const authorized_routes = allAccess ? ['*'] : selected.filter(s => catalog.some(c => c.id === s));
        try {
            if (app) { await axios.put(`${API}/admin/external/apps/${app.id}`, { name: name.trim(), authorized_routes }); onSaved(); }
            else { const r = await axios.post(`${API}/admin/external/apps`, { name: name.trim(), authorized_routes }); onSaved(r.data); }
        } catch (e: any) {
            setError(e.response?.data?.error || e.message); setSaving(false);
        }
    };

    const writeCount = allAccess ? null : selected.filter(s => catalog.find(c => c.id === s)?.access === 'write').length;

    return (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" onClick={onClose}>
            <div className="bg-white rounded-lg w-full max-w-3xl max-h-[92vh] flex flex-col shadow-xl" onClick={e => e.stopPropagation()}>
                <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between">
                    <h3 className="font-black text-slate-900">{app ? `Clé « ${app.name} »` : 'Nouvelle clé API'}</h3>
                    <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-800"><X size={18} /></button>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                    <div>
                        <label className="text-[10px] font-black text-slate-500 uppercase">Nom de l'application</label>
                        <input value={name} onChange={e => setName(e.target.value)} className="mt-1 w-full text-sm border border-slate-300 rounded px-3 py-2 focus:border-blue-500 outline-none" placeholder="ex. Gestion locative" />
                    </div>

                    <div>
                        <div className="flex items-center justify-between">
                            <label className="text-[10px] font-black text-slate-500 uppercase">Droits</label>
                            <label className="flex items-center gap-1.5 text-xs font-bold text-amber-800 cursor-pointer">
                                <input type="checkbox" checked={allAccess} onChange={e => setAllAccess(e.target.checked)} />
                                Accès total (toutes les fonctions, présentes et futures — déconseillé)
                            </label>
                        </div>
                        {allAccess ? (
                            <div className="mt-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded p-3 flex gap-2">
                                <AlertTriangle size={16} className="shrink-0" />
                                <div>
                                    Cette clé peut tout faire, y compris envoyer des SMS et des mails, modifier des agendas ou libérer des messages en quarantaine.
                                    {usage?.used_permissions?.length ? <> Sur 30 jours, elle n'a utilisé que : <b>{usage.used_permissions.map((id: string) => catalog.find(c => c.id === id)?.label || id).join(', ')}</b>. Décochez « Accès total » pour la restreindre.</> : null}
                                </div>
                            </div>
                        ) : (
                            <div className="mt-2 border border-slate-200 rounded divide-y divide-slate-100">
                                {groups.map(g => {
                                    const lvl = level(g);
                                    const hasRead = g.perms.some(p => p.access === 'read');
                                    const hasWrite = g.perms.some(p => p.access === 'write');
                                    const isOpen = open === g.service;
                                    const partial = lvl !== 'none' && g.perms.filter(p => p.access === 'read' || lvl === 'write').some(p => !selected.includes(p.id));
                                    const opts: ['none' | 'read' | 'write', string][] = [['none', 'Aucun']];
                                    if (hasRead) opts.push(['read', 'Lecture seule']);
                                    if (hasWrite) opts.push(['write', hasRead ? 'Lecture + écriture' : 'Écriture']);
                                    const usedCount = g.perms.reduce((n, p) => n + (used[p.id]?.count || 0), 0);
                                    return (
                                        <div key={g.service}>
                                            <div className="flex items-center gap-3 px-3 py-2">
                                                <button onClick={() => setOpen(isOpen ? null : g.service)} className="flex items-center gap-1 text-sm font-bold text-slate-800 flex-1 text-left min-w-0">
                                                    {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                                    <span className="truncate">{g.service}</span>
                                                    {g.service === 'Oracle (direct)' && <span className="text-[9px] font-black text-slate-400 ml-1">OBSOLÈTE</span>}
                                                    {partial && <span className="text-[9px] font-black text-blue-600 ml-1">PERSONNALISÉ</span>}
                                                    {usedCount > 0 && <span className="text-[10px] font-medium text-slate-400 ml-1">· {fmtNum(usedCount)} appels / 30 j</span>}
                                                </button>
                                                <div className="flex border border-slate-200 rounded overflow-hidden shrink-0">
                                                    {opts.map(([v, l]) => (
                                                        <button key={v} onClick={() => setLevel(g, v)}
                                                            className={`px-2.5 py-1 text-[11px] font-bold flex items-center gap-1 ${lvl === v ? (v === 'write' ? 'bg-orange-600 text-white' : v === 'read' ? 'bg-blue-600 text-white' : 'bg-slate-600 text-white') : 'text-slate-600 hover:bg-slate-50'}`}>
                                                            {v === 'read' && <Eye size={11} />}{v === 'write' && <PenLine size={11} />}{l}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                            {isOpen && (
                                                <div className="px-9 pb-2 space-y-1">
                                                    {g.perms.map(p => (
                                                        <label key={p.id} className="flex items-center gap-2 text-xs cursor-pointer">
                                                            <input type="checkbox" checked={selected.includes(p.id)} onChange={() => togglePerm(p.id)} />
                                                            <span className={`text-[9px] font-black px-1 rounded ${p.access === 'write' ? 'bg-orange-100 text-orange-800' : 'bg-blue-100 text-blue-800'}`}>{p.access === 'write' ? 'ÉCRITURE' : 'LECTURE'}</span>
                                                            <span className="text-slate-800">{p.label}</span>
                                                            <span className="font-mono text-[10px] text-slate-400">{p.id}</span>
                                                            {used[p.id] && <span className="ml-auto text-[10px] text-emerald-700 font-bold">{fmtNum(used[p.id].count)} appels</span>}
                                                        </label>
                                                    ))}
                                                    {g.service === 'API Nova' && (
                                                        <p className="text-[11px] text-slate-500 pt-1 flex items-center gap-1"><Database size={11} />
                                                            Les droits fins (base, tables métier, lecture/écriture) sont ceux des sous-clés API Nova : page <Link to="/nova" className="text-blue-700 underline">API Nova</Link>.
                                                            {novaKeys.length ? ` Sous-clés actuelles : ${novaKeys.map(k => k.nova_api).join(', ')}.` : ' Aucune sous-clé pour cette application.'}
                                                        </p>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>

                <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-3 bg-slate-50/60 rounded-b-lg">
                    <span className="text-[11px] text-slate-500 flex-1">
                        {allAccess ? 'Accès total' : `${selected.length} fonction(s) autorisée(s)${writeCount ? `, dont ${writeCount} en écriture` : ', lecture seule'}`}
                    </span>
                    {error && <span className="text-xs font-bold text-rose-600">{error}</span>}
                    <button onClick={onClose} className="text-xs font-bold text-slate-600 px-3 py-2 rounded hover:bg-slate-100">Annuler</button>
                    <button onClick={save} disabled={saving} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 px-4 py-2 rounded flex items-center gap-1.5">
                        {saving && <Loader2 size={12} className="animate-spin" />}{app ? 'Enregistrer' : 'Créer la clé'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default AppManagement;
