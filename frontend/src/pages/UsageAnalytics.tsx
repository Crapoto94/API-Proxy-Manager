import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { useSearchParams } from 'react-router-dom';
import {
    BarChart3, Loader2, RefreshCw, Box, Clock, CalendarDays, Layers, Route, KeyRound, ShieldMinus,
    ChevronDown, ChevronRight, Check, X, AlertTriangle, Save
} from 'lucide-react';
import { API_BASE_URL } from '../config';
import AlertsReportPanel from '../components/AlertsReportPanel';
import { BarChart, HBarList, Kpi, Panel, Sparkline, fmtAgo, fmtDateTime, fmtNum, fmtPct } from '../components/Charts';

const API_BASE = `${API_BASE_URL}/api`;
const WEEKDAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
const PERIODS = [7, 30, 90, 365];

type Perm = { id: string; label: string; service: string };

const UsageAnalytics: React.FC = () => {
    const [params, setParams] = useSearchParams();
    const [days, setDays] = useState(30);
    const [data, setData] = useState<any>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState('');
    const [notice, setNotice] = useState<string | null>(null);
    const selectedId = params.get('app') ? parseInt(params.get('app')!, 10) : null;

    const load = async (refresh = false) => {
        setLoading(true);
        try {
            const res = await axios.get(`${API_BASE}/admin/usage/overview`, { params: { days, refresh: refresh ? 1 : undefined } });
            setData(res.data);
            setError(null);
        } catch (e: any) {
            setError(e.response?.data?.error || e.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { load(); }, [days]);

    useEffect(() => {
        if (selectedId && data) document.getElementById(`app-${selectedId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, [selectedId, data]);

    const toggleApp = (id: number) => {
        if (selectedId === id) { params.delete('app'); setParams(params, { replace: true }); }
        else setParams({ app: String(id) }, { replace: true });
    };

    const savePermissions = async (app: any, routes: string[], what: string) => {
        if (!window.confirm(`${what}\n\nApplication : ${app.name}\nNouvelles permissions : ${routes.length ? routes.join(', ') : 'aucune'}\n\nLes appels de cette application vers une fonction retirée seront refusés (403). Continuer ?`)) return;
        try {
            await axios.post(`${API_BASE}/admin/usage/apps/${app.id}/permissions`, { authorized_routes: routes });
            setNotice(`Permissions de « ${app.name} » mises à jour.`);
            await load(true);
        } catch (e: any) {
            setNotice(`Échec : ${e.response?.data?.error || e.message}`);
        }
    };

    const dayLabels = useMemo(() => (data?.day_labels || []).map((d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`), [data]);

    if (!data) {
        return <div className="flex justify-center p-20">{error ? <p className="text-rose-600 font-bold text-sm">{error}</p> : <Loader2 className="animate-spin text-blue-600" size={32} />}</div>;
    }

    const g = data.global;
    const catalog: Perm[] = data.permissions_catalog;
    const suggestions = data.apps.filter((a: any) => a.is_active && (a.suggestion.type === 'replace_wildcard' || a.suggestion.type === 'remove'));
    const unusedKeys = data.apps.filter((a: any) => a.is_active && a.total === 0);
    const apps = data.apps.filter((a: any) => !filter || a.name.toLowerCase().includes(filter.toLowerCase()));
    const labelEvery = Math.ceil(data.day_labels.length / 15);

    return (
        <div className="space-y-5 animate-in fade-in duration-300">
            <div className="flex items-end justify-between gap-4 flex-wrap">
                <div>
                    <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><BarChart3 className="text-blue-600" /> Analyse des usages</h2>
                    <p className="text-slate-500 text-sm font-medium">Comment les applications utilisent l'API, clé par clé : volumes, fréquence, fonctions accordées et réellement utilisées.</p>
                </div>
                <div className="flex items-center gap-2">
                    <div className="flex bg-white border border-slate-200 rounded-md overflow-hidden">
                        {PERIODS.map(p => (
                            <button key={p} onClick={() => setDays(p)} className={`px-3 py-1.5 text-xs font-black ${days === p ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
                                {p === 365 ? '1 an' : `${p} j`}
                            </button>
                        ))}
                    </div>
                    <button onClick={() => load(true)} className="p-2 bg-white border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50" title="Actualiser">
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    </button>
                </div>
            </div>

            <AlertsReportPanel />

            {notice && (
                <div className="text-xs font-bold text-blue-800 bg-blue-50 border border-blue-200 px-3 py-2 rounded-md flex items-center justify-between">
                    {notice}<button onClick={() => setNotice(null)}><X size={14} /></button>
                </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                <Kpi label={`Requêtes (${days} j)`} value={fmtNum(g.total)} sub={`${fmtNum(g.avg_per_day)} / jour en moyenne`} />
                <Kpi label="Jour le plus chargé" value={g.peak_day ? fmtNum(g.peak_day.n) : '—'} sub={g.peak_day ? new Date(g.peak_day.day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }) : ''} />
                <Kpi label="Taux d'erreur" value={fmtPct(g.error_rate)} sub={`${fmtNum(g.errors)} réponses ≥ 400`} tone={g.error_rate > 0.05 ? 'bad' : g.error_rate > 0.01 ? 'warn' : 'good'} />
                <Kpi label="Temps de réponse" value={g.avg_ms != null ? `${fmtNum(g.avg_ms)} ms` : '—'} sub={g.avg_ms != null ? 'moyenne' : 'mesuré depuis cette version'} />
                <Kpi label="Applis utilisatrices" value={`${g.active_apps} / ${data.apps.length}`} sub={`${unusedKeys.length} clé(s) active(s) sans appel`} tone={unusedKeys.length ? 'warn' : 'default'} />
                <Kpi label="Recommandations" value={suggestions.length} sub="clés aux droits trop larges" tone={suggestions.length ? 'warn' : 'good'} />
            </div>

            <Panel title={`Requêtes par jour (${days} j)`} icon={CalendarDays} actions={<span className="text-[10px] font-bold text-slate-400"><span className="inline-block w-2 h-2 bg-blue-500 mr-1" />requêtes <span className="inline-block w-2 h-2 bg-rose-500 mx-1" />erreurs</span>}>
                <BarChart values={g.series} errors={g.series_errors} labels={dayLabels} labelEvery={labelEvery} height={150} />
            </Panel>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <Panel title="Répartition par heure (heure de Paris)" icon={Clock}>
                    <BarChart values={g.hours} labels={g.hours.map((_: any, i: number) => `${i}h`)} labelEvery={2} height={110} />
                </Panel>
                <Panel title="Répartition par jour de la semaine" icon={CalendarDays}>
                    <BarChart values={g.weekdays} labels={WEEKDAYS} height={110} color="bg-indigo-500" />
                </Panel>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                <Panel title="Usage par service" icon={Layers} actions={<span className="text-[10px] font-bold text-slate-400">cliquer pour détailler</span>}>
                    <ServiceBreakdown services={g.services} onApp={toggleApp} />
                </Panel>
                <Panel title="Routes les plus appelées" icon={Route} className="lg:col-span-2" bodyClassName="">
                    <div className="overflow-auto max-h-[320px]">
                        <table className="w-full text-xs">
                            <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50 sticky top-0">
                                <tr><th className="text-left px-3 py-2">Route</th><th className="text-left px-2">Permission</th><th className="text-right px-2">Appels</th><th className="text-right px-2">Erreurs</th><th className="text-right px-2">Durée moy.</th><th className="text-left px-3">Dernier</th></tr>
                            </thead>
                            <tbody>
                                {g.endpoints.map((e: any, i: number) => (
                                    <tr key={i} className="border-t border-slate-50">
                                        <td className="px-3 py-1.5 break-all"><span className="font-black text-slate-400 mr-1">{e.method}</span><span className="font-medium text-slate-800">{e.endpoint.replace(/^\/api\/v1/, '')}</span></td>
                                        <td className="px-2 text-slate-500">{e.permission || '—'}</td>
                                        <td className="px-2 text-right font-black">{fmtNum(e.count)}</td>
                                        <td className={`px-2 text-right ${e.errors ? 'text-rose-600 font-bold' : 'text-slate-400'}`}>{fmtNum(e.errors)}</td>
                                        <td className="px-2 text-right text-slate-500">{e.avg_ms != null ? `${fmtNum(e.avg_ms)} ms` : '—'}</td>
                                        <td className="px-3 text-slate-500 whitespace-nowrap">{fmtAgo(e.last)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Panel>
            </div>

            {/* Recommandations */}
            {(suggestions.length > 0 || unusedKeys.length > 0) && (
                <Panel title="Recommandations : réduire les droits à ce qui est utilisé" icon={ShieldMinus} bodyClassName="">
                    <p className="text-xs text-slate-500 px-4 pt-3">
                        Basé sur les appels des {days} derniers jours. Une fonction rarement utilisée (ex. traitement mensuel) peut ne pas apparaître sur une période courte : choisissez 90 j ou 1 an avant de retirer un droit.
                    </p>
                    <div className="divide-y divide-slate-100">
                        {suggestions.map((a: any) => {
                            const keep: string[] = a.suggestion.keep;
                            const removed = a.all_access ? 'accès total (*)' : a.suggestion.remove.join(', ');
                            return (
                                <div key={a.id} className="px-4 py-2.5 flex items-center gap-3 flex-wrap">
                                    <button onClick={() => toggleApp(a.id)} className="font-bold text-sm text-slate-900 hover:text-blue-700 min-w-[140px] text-left">{a.name}</button>
                                    <div className="flex-1 text-xs text-slate-600 min-w-[240px]">
                                        {a.all_access
                                            ? <>A l'<b className="text-amber-700">accès total</b> mais n'utilise que <b>{keep.length}</b> fonction(s) sur {catalog.length} : </>
                                            : <>Fonctions accordées mais inutilisées : <b className="text-amber-700">{removed}</b>. Conserver : </>}
                                        <span className="font-mono text-[11px] text-slate-800">{keep.join(', ') || 'aucune'}</span>
                                    </div>
                                    <button
                                        onClick={() => savePermissions(a, keep, a.all_access ? `Remplacer l'accès total par les ${keep.length} fonction(s) utilisée(s) ?` : `Retirer les fonctions inutilisées (${removed}) ?`)}
                                        className="text-[11px] font-black text-white bg-amber-600 hover:bg-amber-700 px-3 py-1.5 rounded-md flex items-center gap-1"
                                    >
                                        <ShieldMinus size={13} /> Restreindre
                                    </button>
                                </div>
                            );
                        })}
                        {unusedKeys.length > 0 && (
                            <div className="px-4 py-2.5 text-xs text-slate-600">
                                <b>Clés actives sans aucun appel sur {days} j</b> (à désactiver si l'application n'existe plus) :{' '}
                                {unusedKeys.map((a: any, i: number) => (
                                    <span key={a.id}>{i > 0 && ', '}<button onClick={() => toggleApp(a.id)} className="font-bold text-slate-800 hover:text-blue-700">{a.name}</button></span>
                                ))}
                            </div>
                        )}
                    </div>
                </Panel>
            )}

            {data.unknown_key && (
                <Panel title={`Appels sans clé valide (${fmtNum(data.unknown_key.total)})`} icon={KeyRound}>
                    <p className="text-xs text-slate-600 mb-2">Appels refusés (clé absente, inconnue ou désactivée). Dernier : {fmtDateTime(data.unknown_key.last)}.</p>
                    <HBarList items={data.unknown_key.endpoints.map((e: any) => ({ label: `${e.method} ${e.endpoint.replace(/^\/api\/v1/, '')}`, value: e.count }))} />
                </Panel>
            )}

            {/* Détail par clé */}
            <Panel
                title="Détail par clé d'API" icon={Box} bodyClassName=""
                actions={<input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filtrer…" className="text-xs border border-slate-200 rounded px-2 py-1 w-40" />}
            >
                <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                        <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                            <tr>
                                <th className="w-6" /><th className="text-left px-2 py-2">Application</th><th className="text-right px-2">Requêtes</th><th className="text-right px-2">7 j</th>
                                <th className="text-right px-2">Moy. / jour actif</th><th className="text-right px-2">Jours actifs</th><th className="text-right px-2">Erreurs</th>
                                <th className="text-left px-2">Fonctions utilisées / accordées</th><th className="px-2">Tendance</th><th className="text-left px-3">Dernier appel</th>
                            </tr>
                        </thead>
                        <tbody>
                            {apps.map((a: any) => {
                                const open = selectedId === a.id;
                                const grantedCount = a.all_access ? catalog.length : a.granted.filter((x: string) => catalog.some(c => c.id === x)).length;
                                return (
                                    <React.Fragment key={a.id}>
                                        <tr id={`app-${a.id}`} onClick={() => toggleApp(a.id)} className={`border-t border-slate-100 cursor-pointer hover:bg-slate-50 ${open ? 'bg-blue-50/50' : ''} ${a.is_active ? '' : 'opacity-50'}`}>
                                            <td className="pl-3 text-slate-400">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                                            <td className="px-2 py-2 font-bold text-slate-900">
                                                {a.name}
                                                {!a.is_active && <span className="ml-1 text-[9px] font-black text-slate-400">(désactivée)</span>}
                                                {a.all_access && <span className="ml-1.5 text-[9px] font-black text-amber-700 bg-amber-50 px-1 py-0.5 rounded">*</span>}
                                            </td>
                                            <td className="px-2 text-right font-black">{fmtNum(a.total)}</td>
                                            <td className="px-2 text-right text-slate-600">{fmtNum(a.calls_7d)}</td>
                                            <td className="px-2 text-right text-slate-600">{fmtNum(a.avg_per_active_day)}</td>
                                            <td className="px-2 text-right text-slate-600">{a.active_days} / {days}</td>
                                            <td className={`px-2 text-right ${a.errors ? 'text-rose-600 font-bold' : 'text-slate-400'}`}>{fmtNum(a.errors)}{a.errors ? ` (${fmtPct(a.error_rate)})` : ''}</td>
                                            <td className="px-2">
                                                <div className="flex items-center gap-2">
                                                    <div className="w-20 h-1.5 bg-amber-100 rounded-sm overflow-hidden">
                                                        <div className="h-full bg-emerald-500" style={{ width: `${grantedCount ? (a.used_permissions.length / grantedCount) * 100 : 0}%` }} />
                                                    </div>
                                                    <span className="font-bold text-slate-700">{a.used_permissions.length} / {a.all_access ? 'tout' : grantedCount}</span>
                                                </div>
                                            </td>
                                            <td className="px-2"><Sparkline values={a.series} /></td>
                                            <td className="px-3 text-slate-500 whitespace-nowrap">{fmtAgo(a.last_call)}</td>
                                        </tr>
                                        {open && (
                                            <tr><td colSpan={10} className="bg-slate-50/70 border-t border-slate-100 p-4">
                                                <AppDetail key={`${a.granted.join(',')}-${days}`} app={a} catalog={catalog} dayLabels={dayLabels} labelEvery={labelEvery} days={days} onSave={savePermissions} />
                                            </td></tr>
                                        )}
                                    </React.Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </Panel>
        </div>
    );
};

/** Usage par service, dépliable : applications qui l'utilisent (et pour quelles fonctions). */
const ServiceBreakdown: React.FC<{ services: any[]; onApp: (id: number) => void }> = ({ services, onApp }) => {
    const [open, setOpen] = useState<string | null>(null);
    const max = Math.max(1, ...services.map(s => s.count));
    return (
        <div className="space-y-1">
            {services.map(s => {
                const isOpen = open === s.service;
                return (
                    <div key={s.service} className={`rounded-md ${isOpen ? 'bg-slate-50 border border-slate-200' : ''}`}>
                        <button onClick={() => setOpen(isOpen ? null : s.service)} className="w-full text-left px-2 py-1.5 hover:bg-slate-50 rounded-md">
                            <div className="flex justify-between items-center text-xs mb-0.5">
                                <span className="font-bold text-slate-700 flex items-center gap-1">
                                    {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{s.service}
                                    <span className="text-[10px] font-medium text-slate-400">· {s.apps.length} appli(s)</span>
                                </span>
                                <span className="font-black text-slate-900">
                                    {fmtNum(s.count)}{s.errors ? <span className="text-rose-600 ml-1">({fmtNum(s.errors)} err.)</span> : null}
                                    {s.control ? <span className="text-slate-400 font-medium ml-1" title="Appels de contrôle (liste des modèles, suivi d'avancement), non comptés">(+{fmtNum(s.control)} contrôles)</span> : null}
                                </span>
                            </div>
                            <div className="h-1.5 bg-slate-100 rounded-sm overflow-hidden ml-4">
                                <div className="h-full bg-blue-500" style={{ width: `${(s.count / max) * 100}%` }} />
                            </div>
                        </button>
                        {isOpen && (
                            <div className="px-2 pb-2 pl-6 space-y-2">
                                <div className="flex flex-wrap gap-1">
                                    {s.permissions.map((p: any) => (
                                        <span key={p.id} className="text-[10px] font-bold text-slate-600 bg-white border border-slate-200 px-1.5 py-0.5 rounded">{p.label} : {fmtNum(p.count)}</span>
                                    ))}
                                </div>
                                {s.apps.map((a: any) => (
                                    <div key={a.app_id ?? 'unknown'}>
                                        <div className="flex justify-between text-xs">
                                            <button disabled={a.app_id == null} onClick={() => onApp(a.app_id)} className="font-bold text-blue-700 hover:underline disabled:text-amber-700 disabled:no-underline truncate pr-2">{a.name}</button>
                                            <span className="font-black text-slate-900 shrink-0">
                                                {fmtNum(a.count)} <span className="font-medium text-slate-400">({fmtPct(a.count / s.count)})</span>
                                                {a.errors ? <span className="text-rose-600 ml-1">{fmtNum(a.errors)} err.</span> : null}
                                            </span>
                                        </div>
                                        <div className="h-1 bg-slate-200 rounded-sm overflow-hidden mt-0.5">
                                            <div className="h-full bg-indigo-500" style={{ width: `${(a.count / s.count) * 100}%` }} />
                                        </div>
                                        <p className="text-[10px] text-slate-500 mt-0.5">{a.perms.map((p: any) => `${p.label} ${fmtNum(p.count)}`).join(' · ')}</p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

const AppDetail: React.FC<{ app: any; catalog: Perm[]; dayLabels: string[]; labelEvery: number; days: number; onSave: (app: any, routes: string[], what: string) => void }> = ({ app, catalog, dayLabels, labelEvery, days, onSave }) => {
    const initial: string[] = app.all_access ? catalog.map(c => c.id) : app.granted;
    const [selection, setSelection] = useState<string[]>(initial);
    const usage = Object.fromEntries(app.permissions.map((p: any) => [p.id, p]));
    const changed = app.all_access || selection.length !== initial.length || selection.some(s => !initial.includes(s));
    const services = [...new Set(catalog.map(c => c.service))];

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                <Kpi label="Requêtes" value={fmtNum(app.total)} sub={`${fmtNum(app.calls_today)} aujourd'hui`} />
                <Kpi label="Fréquence" value={`${fmtNum(app.avg_per_active_day)} / j`} sub={`actif ${app.active_days} j sur ${days}`} />
                <Kpi label="Erreurs" value={fmtNum(app.errors)} sub={fmtPct(app.error_rate)} tone={app.error_rate > 0.05 ? 'bad' : 'default'} />
                <Kpi label="Temps de réponse" value={app.avg_ms != null ? `${fmtNum(app.avg_ms)} ms` : '—'} />
                <Kpi label="Clé créée le" value={app.created_at ? new Date(app.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('fr-FR') : '—'} sub={`dernier appel ${fmtAgo(app.last_call)}`} />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-3">
                    <p className="text-[10px] font-black text-slate-400 uppercase mb-2">Requêtes par jour</p>
                    <BarChart values={app.series} errors={app.series_errors} labels={dayLabels} labelEvery={labelEvery} height={90} />
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <p className="text-[10px] font-black text-slate-400 uppercase mb-2">Par heure</p>
                    <BarChart values={app.hours} labels={app.hours.map((_: any, i: number) => `${i}`)} labelEvery={3} height={90} color="bg-indigo-500" />
                </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {/* Matrice accordé / utilisé */}
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between gap-2 flex-wrap">
                        <p className="text-xs font-black text-slate-900">Fonctions accordées / utilisées</p>
                        <div className="flex items-center gap-1.5">
                            <button onClick={() => setSelection(app.used_permissions)} className="text-[10px] font-black text-amber-700 bg-amber-50 hover:bg-amber-100 px-2 py-1 rounded">Ne garder que les utilisées</button>
                            <button
                                disabled={!changed}
                                onClick={() => onSave(app, selection, 'Enregistrer les nouvelles permissions ?')}
                                className="text-[10px] font-black text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 px-2 py-1 rounded flex items-center gap-1"
                            ><Save size={11} /> Enregistrer</button>
                        </div>
                    </div>
                    {app.all_access && <p className="text-[11px] text-amber-800 bg-amber-50 px-3 py-1.5">Cette clé a l'<b>accès total (*)</b> : elle peut appeler toutes les fonctions, y compris les futures. Décochez ce qui n'est pas utile puis enregistrez.</p>}
                    <table className="w-full text-xs">
                        <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                            <tr><th className="px-3 py-1.5 w-8">Droit</th><th className="text-left px-2">Fonction</th><th className="text-right px-2">Appels</th><th className="text-left px-2">Dernier</th><th className="text-left px-3">Constat</th></tr>
                        </thead>
                        <tbody>
                            {services.map(svc => (
                                <React.Fragment key={svc}>
                                    <tr><td colSpan={5} className="px-3 pt-2 pb-0.5 text-[10px] font-black text-slate-400 uppercase">{svc}</td></tr>
                                    {catalog.filter(c => c.service === svc).map(c => {
                                        const granted = app.all_access || app.granted.includes(c.id);
                                        const u = usage[c.id];
                                        const state = u && granted ? 'used' : granted ? 'unused' : u ? 'blocked' : 'none';
                                        return (
                                            <tr key={c.id} className="border-t border-slate-50">
                                                <td className="px-3 py-1 text-center">
                                                    <input type="checkbox" checked={selection.includes(c.id)} onChange={e => setSelection(e.target.checked ? [...selection, c.id] : selection.filter(s => s !== c.id))} />
                                                </td>
                                                <td className="px-2"><span className="font-medium text-slate-800">{c.label}</span> <span className="text-[10px] text-slate-400 font-mono">{c.id}</span></td>
                                                <td className="px-2 text-right font-bold">{u ? fmtNum(u.count) : <span className="text-slate-300">0</span>}</td>
                                                <td className="px-2 text-slate-500 whitespace-nowrap">{u ? fmtAgo(u.last) : '—'}</td>
                                                <td className="px-3 whitespace-nowrap">
                                                    {state === 'used' && <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-700"><Check size={11} /> utilisée</span>}
                                                    {state === 'unused' && <span className="inline-flex items-center gap-1 text-[10px] font-black text-amber-700"><AlertTriangle size={11} /> accordée, inutilisée</span>}
                                                    {state === 'blocked' && <span className="inline-flex items-center gap-1 text-[10px] font-black text-rose-700"><X size={11} /> appelée sans droit</span>}
                                                    {state === 'none' && <span className="text-[10px] text-slate-300">—</span>}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </React.Fragment>
                            ))}
                        </tbody>
                    </table>
                </div>

                {/* Routes de l'application */}
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden self-start">
                    <p className="px-3 py-2 border-b border-slate-100 text-xs font-black text-slate-900">Routes appelées</p>
                    {app.endpoints.length === 0 ? <p className="p-4 text-xs text-slate-400 italic">Aucun appel sur la période.</p> : (
                        <table className="w-full text-xs">
                            <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                                <tr><th className="text-left px-3 py-1.5">Route</th><th className="text-right px-2">Appels</th><th className="text-right px-2">Erreurs</th><th className="text-right px-2">Durée</th><th className="text-left px-3">Dernier</th></tr>
                            </thead>
                            <tbody>
                                {app.endpoints.map((e: any, i: number) => (
                                    <tr key={i} className="border-t border-slate-50">
                                        <td className="px-3 py-1 break-all"><span className="font-black text-slate-400 mr-1">{e.method}</span>{e.endpoint.replace(/^\/api\/v1/, '')}</td>
                                        <td className="px-2 text-right font-bold">{fmtNum(e.count)}</td>
                                        <td className={`px-2 text-right ${e.errors ? 'text-rose-600 font-bold' : 'text-slate-300'}`}>{fmtNum(e.errors)}</td>
                                        <td className="px-2 text-right text-slate-500">{e.avg_ms != null ? `${fmtNum(e.avg_ms)} ms` : '—'}</td>
                                        <td className="px-3 text-slate-500 whitespace-nowrap">{fmtAgo(e.last)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            </div>
        </div>
    );
};

export default UsageAnalytics;
