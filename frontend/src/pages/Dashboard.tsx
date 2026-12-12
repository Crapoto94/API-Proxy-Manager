import React, { useState, useEffect } from 'react';
import axios from 'axios';
import {
    Activity, AlertTriangle, Clock, Box, Database, ShieldCheck, Mail, Smartphone, Loader2,
    ExternalLink, Globe, CalendarDays, LifeBuoy, ShieldAlert, Bot, BarChart3, KeyRound, History
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { API_BASE_URL } from '../config';
import { Kpi, Panel, fmtAgo, fmtNum, fmtPct, fmtTime } from '../components/Charts';

const API_BASE = `${API_BASE_URL}/api`;

const SERVICE_ICONS: Record<string, React.ElementType> = {
    'Active Directory': ShieldCheck, 'Azure AD': Globe, 'SMTP Mail': Mail, 'Frizbi SMS': Smartphone,
    'Oracle': Database, 'Oracle (direct)': Database, 'API Nova': Database, 'Office 365': CalendarDays, 'GLPI': LifeBuoy, 'Sophos Central': ShieldAlert,
    'Intelligence Artificielle': Bot, 'Calendrier': CalendarDays,
};

const STATUS: Record<string, { label: string; cls: string; dot: string }> = {
    online: { label: 'Actif', cls: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
    degraded: { label: 'Partiel', cls: 'bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
    error: { label: 'Erreur', cls: 'bg-rose-50 text-rose-700', dot: 'bg-rose-500' },
    offline: { label: 'Inactif', cls: 'bg-slate-100 text-slate-500', dot: 'bg-slate-300' },
};

const statusCls = (s: number) => s >= 500 ? 'bg-rose-50 text-rose-700' : s >= 400 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700';

const Dashboard: React.FC = () => {
    const [data, setData] = useState<any>(null);
    const [error, setError] = useState<string | null>(null);
    const [lastUpdate, setLastUpdate] = useState(new Date());
    const [recentCount, setRecentCount] = useState(12);
    const [anomalies, setAnomalies] = useState<any[]>([]);

    const fetchData = async () => {
        try {
            const res = await axios.get(`${API_BASE}/admin/usage/dashboard`);
            setData(res.data);
            setError(null);
            setLastUpdate(new Date());
            axios.get(`${API_BASE}/admin/anomalies`).then(r => setAnomalies(r.data.current || [])).catch(() => setAnomalies([]));
        } catch (err: any) {
            setError(err.response?.data?.error || err.message);
        }
    };

    useEffect(() => {
        fetchData();
        const interval = setInterval(fetchData, 15000);
        return () => clearInterval(interval);
    }, []);

    if (!data) {
        return (
            <div className="flex flex-col items-center justify-center p-20 gap-4">
                {error ? <p className="text-rose-600 font-bold text-sm">{error}</p> : <Loader2 className="animate-spin text-blue-600" size={32} />}
            </div>
        );
    }

    const k = data.kpis;

    return (
        <div className="space-y-5 animate-in fade-in duration-300">
            <div className="flex items-end justify-between gap-4 flex-wrap">
                <div>
                    <h2 className="text-xl sm:text-2xl font-black text-slate-900">Tableau de bord</h2>
                    <p className="text-slate-500 text-sm font-medium flex items-center gap-2">
                        Activité de l'API Proxy Manager en temps réel
                        <span className="inline-block w-2 h-2 bg-emerald-500 rounded-full animate-pulse" />
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <Link to="/usage" className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 px-3 py-2 rounded-md flex items-center gap-1.5">
                        <BarChart3 size={14} /> Analyse des usages
                    </Link>
                    <span className="hidden sm:inline text-[10px] font-black text-slate-400 bg-white px-3 py-2 rounded-md border border-slate-200 uppercase tracking-wider">
                        MAJ {lastUpdate.toLocaleTimeString('fr-FR')}
                    </span>
                </div>
            </div>

            {error && <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-3 py-2 rounded-md">Actualisation impossible : {error}</div>}

            {/* KPI */}
            <div className="grid grid-cols-3 xl:grid-cols-6 gap-2 sm:gap-3">
                <Kpi label="Requêtes 24 h" value={fmtNum(k.requests_24h)} sub={`${fmtNum(Math.round(k.requests_24h / 24))} / heure en moyenne`} icon={Activity} />
                <Kpi label="Erreurs 24 h" value={fmtNum(k.errors_24h)} sub={`taux ${fmtPct(k.error_rate_24h)}`} tone={k.error_rate_24h > 0.05 ? 'bad' : k.error_rate_24h > 0.01 ? 'warn' : 'good'} icon={AlertTriangle} />
                <Kpi label="Temps de réponse" value={k.avg_ms_24h != null ? `${fmtNum(k.avg_ms_24h)} ms` : '—'} sub={k.avg_ms_24h != null ? 'moyenne 24 h' : 'mesuré depuis cette version'} icon={Clock} />
                <Kpi label="Applis actives 24 h" value={`${k.active_apps_24h} / ${k.apps_total}`} sub={`${k.apps_enabled} clés activées`} icon={Box} />
                <Kpi label="Requêtes 7 jours" value={fmtNum(k.requests_7d)} sub={`${fmtNum(Math.round(k.requests_7d / 7))} / jour`} icon={BarChart3} />
                <Kpi label="Historique total" value={fmtNum(k.requests_total)} sub="détaillé + archivé" icon={History} />
            </div>

            {anomalies.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-md divide-y divide-amber-100">
                    {anomalies.slice(0, 5).map((a, i) => (
                        <Link key={i} to="/usage" className="px-3 py-2 text-xs text-amber-900 flex items-start gap-2 hover:bg-amber-100/60">
                            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                            <span><b>{a.name}</b> : {a.title}</span>
                        </Link>
                    ))}
                </div>
            )}

            {data.unknown_key_24h > 0 && (
                <div className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-md flex items-center gap-2">
                    <KeyRound size={14} /> {fmtNum(data.unknown_key_24h)} appel(s) refusé(s) sur 24 h avec une clé d'API absente, invalide ou désactivée.
                    <Link to="/usage" className="underline ml-auto">Détail</Link>
                </div>
            )}

            {/* Services */}
            <Panel title="État des services" icon={ShieldCheck} actions={<span className="text-[10px] font-bold text-slate-400">appels 24 h</span>}>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {data.services.map((s: any) => {
                        const Icon = SERVICE_ICONS[s.name] || ShieldCheck;
                        const st = STATUS[s.status] || STATUS.offline;
                        return (
                            <div key={s.name} className="px-3 py-2 rounded-md border border-slate-100 flex items-center gap-3 hover:bg-slate-50" title={s.detail}>
                                <div className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 ${st.cls}`}><Icon size={16} /></div>
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-bold text-slate-900 truncate">{s.name}</p>
                                    <p className="text-[10px] text-slate-400 font-medium truncate">{s.type} · {s.detail}</p>
                                </div>
                                <div className="text-right shrink-0">
                                    <span className={`inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full ${st.cls}`}>
                                        <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />{st.label}
                                    </span>
                                    <p className="text-[10px] font-bold text-slate-500 mt-0.5">
                                        {fmtNum(s.calls_24h)}{s.errors_24h ? <span className="text-rose-600"> · {s.errors_24h} err.</span> : null}
                                        {s.control_24h ? <span className="text-slate-400 font-medium" title="Appels de contrôle (liste des modèles, suivi d'avancement), non comptés"> (+{fmtNum(s.control_24h)} ctrl)</span> : null}
                                    </p>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </Panel>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                {/* Dernières requêtes */}
                <Panel
                    title="Dernières requêtes" icon={Activity} bodyClassName=""
                    actions={
                        <div className="flex items-center gap-2">
                            <select value={recentCount} onChange={e => setRecentCount(parseInt(e.target.value, 10))} className="text-[10px] font-bold border border-slate-200 rounded px-1.5 py-1 bg-white">
                                <option value={12}>12</option><option value={25}>25</option>
                            </select>
                            <Link to="/logs" className="text-[10px] font-black text-blue-600 hover:text-blue-800 bg-blue-50 px-2 py-1 rounded flex items-center gap-1">
                                Tous les logs <ExternalLink size={11} />
                            </Link>
                        </div>
                    }
                >
                    <div className="sm:hidden divide-y divide-slate-50">
                        {data.recent.slice(0, recentCount).map((l: any) => (
                            <div key={l.id} className="px-3 py-1.5 text-xs flex items-center gap-2">
                                <span className={`font-black px-1 py-0.5 rounded text-[10px] ${statusCls(l.status)}`}>{l.status}</span>
                                <div className="min-w-0 flex-1">
                                    <div className="font-bold text-slate-900 truncate">{l.app_id ? (l.app_name || `#${l.app_id}`) : <span className="text-amber-600">clé inconnue</span>}</div>
                                    <div className="text-[10px] text-slate-500 truncate">{l.method} {String(l.endpoint).replace(/^\/api\/v1/, '')}</div>
                                </div>
                                <span className="text-[10px] text-slate-400 font-mono shrink-0">{fmtTime(l.timestamp)}</span>
                            </div>
                        ))}
                    </div>
                    <div className="overflow-x-auto hidden sm:block">
                        <table data-desktop-only className="w-full text-xs">
                            <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                                <tr><th className="text-left px-3 py-2">Heure</th><th className="text-left px-2">Application</th><th className="text-left px-2">Requête</th><th className="px-2">Statut</th><th className="text-right px-3">Durée</th></tr>
                            </thead>
                            <tbody>
                                {data.recent.slice(0, recentCount).map((l: any) => (
                                    <tr key={l.id} className="border-t border-slate-50 hover:bg-slate-50">
                                        <td className="px-3 py-1.5 text-slate-500 font-mono whitespace-nowrap">{fmtTime(l.timestamp)}</td>
                                        <td className="px-2 font-bold text-blue-700 truncate max-w-[130px]">
                                            {l.app_id ? <Link to={`/usage?app=${l.app_id}`} className="hover:underline">{l.app_name || `#${l.app_id}`}</Link> : <span className="text-amber-600">clé inconnue</span>}
                                        </td>
                                        <td className="px-2 truncate max-w-[260px]" title={l.endpoint}>
                                            <span className="font-black text-slate-400 mr-1">{l.method}</span>
                                            <span className="text-slate-800 font-medium">{String(l.endpoint).replace(/^\/api\/v1/, '')}</span>
                                        </td>
                                        <td className="px-2 text-center"><span className={`font-black px-1.5 py-0.5 rounded ${statusCls(l.status)}`}>{l.status}</span></td>
                                        <td className="px-3 text-right text-slate-500 whitespace-nowrap">{l.duration_ms != null ? `${fmtNum(l.duration_ms)} ms` : '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Panel>

                {/* Applications connectées */}
                <Panel className="order-first xl:order-none"
                    title={`Applications connectées (${data.apps.length})`} icon={Box} bodyClassName=""
                    actions={<Link to="/apps" className="text-[10px] font-black text-blue-600 hover:text-blue-800 bg-blue-50 px-2 py-1 rounded flex items-center gap-1">Gérer <ExternalLink size={11} /></Link>}
                >
                    <div className="sm:hidden divide-y divide-slate-50">
                        {[...data.apps].filter((a: any) => a.is_active).sort((a: any, b: any) => b.calls_24h - a.calls_24h || b.calls_7d - a.calls_7d).map((a: any) => (
                            <Link key={a.id} to={`/apps/${a.id}/fiche`} className="px-3 py-2 flex items-center gap-2 text-xs">
                                <span className={`w-2 h-2 rounded-full shrink-0 ${a.calls_24h ? 'bg-emerald-500' : a.calls_7d ? 'bg-amber-400' : 'bg-slate-300'}`} />
                                <span className="font-bold text-slate-900 flex-1 truncate">{a.name}</span>
                                <span className="text-right shrink-0"><b className="text-slate-900">{fmtNum(a.calls_24h)}</b>{a.errors_24h ? <span className="text-rose-600 font-bold"> ({a.errors_24h})</span> : null}<span className="block text-[10px] text-slate-400">{fmtAgo(a.last_call)}</span></span>
                            </Link>
                        ))}
                    </div>
                    <div className="overflow-auto max-h-[460px] hidden sm:block">
                        <table data-desktop-only className="w-full text-xs">
                            <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50 sticky top-0">
                                <tr><th className="text-left px-3 py-2">Application</th><th className="text-right px-2">24 h</th><th className="text-right px-2">7 j</th><th className="text-left px-2">Dernier appel</th><th className="text-left px-3">Droits</th></tr>
                            </thead>
                            <tbody>
                                {data.apps.map((a: any) => (
                                    <tr key={a.id} className={`border-t border-slate-50 hover:bg-slate-50 ${a.is_active ? '' : 'opacity-50'}`}>
                                        <td className="px-3 py-1.5">
                                            <Link to={`/usage?app=${a.id}`} className="font-bold text-slate-900 hover:text-blue-700 flex items-center gap-1.5">
                                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${!a.is_active ? 'bg-slate-300' : a.calls_24h ? 'bg-emerald-500' : a.calls_7d ? 'bg-amber-400' : 'bg-slate-300'}`} />
                                                {a.name}
                                            </Link>
                                        </td>
                                        <td className="px-2 text-right font-black text-slate-900">
                                            {fmtNum(a.calls_24h)}{a.errors_24h ? <span className="text-rose-600 font-bold"> ({a.errors_24h})</span> : null}
                                        </td>
                                        <td className="px-2 text-right text-slate-600">{fmtNum(a.calls_7d)}</td>
                                        <td className="px-2 text-slate-500 whitespace-nowrap">{fmtAgo(a.last_call)}</td>
                                        <td className="px-3 whitespace-nowrap">
                                            {!a.is_active ? <span className="text-[10px] font-black text-slate-400">désactivée</span>
                                                : a.all_access ? <span className="text-[10px] font-black text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">accès total</span>
                                                : <span className="text-[10px] font-bold text-slate-500">{a.granted_count} fonction(s)</span>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Panel>
            </div>
        </div>
    );
};

export default Dashboard;
