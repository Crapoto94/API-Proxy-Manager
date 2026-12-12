import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { Activity, Search, SlidersHorizontal, ChevronLeft, ChevronRight, X, RefreshCw, Copy, Clock, Inbox } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Badge, Button, Sheet, Toast } from '../components/ui';
import { parseUtc, fmtNum } from '../components/Charts';

/** « 2026-12-12T14:30 » (heure locale) → « 2026-12-12 13:30:00 » (UTC, format des journaux). */
const toUtcSql = (v: string) => { if (!v) return v; const d = new Date(v); return isNaN(d.getTime()) ? v : d.toISOString().slice(0, 19).replace('T', ' '); };

const API_BASE = `${API_BASE_URL}/api`;

const ctrl = 'text-xs border border-slate-300 rounded-md px-2.5 py-2 bg-white outline-none focus:border-blue-500 min-w-0';

const fmtDate = (ts?: string) => parseUtc(ts)?.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) ?? '—';
const fmtClock = (ts?: string) => parseUtc(ts)?.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) ?? '—';
const fmtFull = (ts?: string) => parseUtc(ts)?.toLocaleString('fr-FR') ?? '—';
const fmtMs = (ms?: number | null) => ms == null ? '—' : ms >= 1000 ? `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s` : `${ms} ms`;
const pretty = (v: string | null | undefined, fallback: string) => {
    if (!v) return fallback;
    try { return JSON.stringify(JSON.parse(v), null, 2); } catch { return v; }
};

const StatusBadge: React.FC<{ status: number }> = ({ status }) => (
    <Badge tone={status >= 500 ? 'rose' : status >= 400 ? 'orange' : 'emerald'}>{status}</Badge>
);
const MethodBadge: React.FC<{ method: string }> = ({ method }) => (
    <span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase shrink-0 ${method === 'POST' ? 'bg-indigo-50 text-indigo-700' : method === 'GET' ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-800'}`}>{method}</span>
);
const durTone = (ms?: number | null) => ms == null ? 'text-slate-300' : ms >= 3000 ? 'text-rose-600' : ms >= 1000 ? 'text-amber-600' : 'text-slate-500';

/** Bloc de code (payload) avec bouton copier, défilant dans la fenêtre de détail. */
const CodeBlock: React.FC<{ label: string; text: string; tone: string; onCopy: (t: string) => void }> = ({ label, text, tone, onCopy }) => (
    <div>
        <div className="flex items-center justify-between mb-1">
            <p className="text-[10px] font-black text-slate-500 uppercase tracking-wide">{label}</p>
            <button onClick={() => onCopy(text)} className="text-[11px] font-bold text-slate-500 hover:text-blue-700 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-100"><Copy size={12} /> Copier</button>
        </div>
        <pre className={`text-[11px] leading-relaxed font-mono bg-slate-900 rounded-md p-3 max-h-[45vh] overflow-auto whitespace-pre-wrap break-all ${tone}`}>{text}</pre>
    </div>
);

const ProxyLogs: React.FC = () => {
    const [logs, setLogs] = useState<any[]>([]);
    const [apps, setApps] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(0);
    const [limit] = useState(20);

    const [searchParams, setSearchParams] = useSearchParams();

    // Filtres
    const [appFilter, setAppFilter] = useState(searchParams.get('app') || 'all');
    const [statusFilter, setStatusFilter] = useState('all');
    const [searchInput, setSearchInput] = useState('');
    const [searchTerm, setSearchTerm] = useState('');
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [showFilters, setShowFilters] = useState(false);

    const [selectedLog, setSelectedLog] = useState<any>(null);
    const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);

    // Recherche appliquée après une courte pause de frappe
    useEffect(() => {
        const t = setTimeout(() => { setSearchTerm(searchInput); setPage(0); }, 300);
        return () => clearTimeout(t);
    }, [searchInput]);

    const fetchLogs = useCallback(async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams({
                limit: limit.toString(),
                offset: (page * limit).toString(),
                app_id: appFilter,
                status: statusFilter,
                search: searchTerm,
                // datetime-local = heure locale ; les journaux sont en UTC (« AAAA-MM-JJ HH:MM:SS »)
                start_date: toUtcSql(startDate),
                end_date: toUtcSql(endDate)
            });
            const res = await axios.get(`${API_BASE}/admin/external/logs?${params.toString()}`);
            setLogs(res.data.logs);
            setTotal(res.data.total);
        } catch (err) {
            console.error('Failed to fetch logs:', err);
        } finally {
            setLoading(false);
        }
    }, [page, limit, appFilter, statusFilter, searchTerm, startDate, endDate]);

    const fetchApps = async () => {
        try {
            const res = await axios.get(`${API_BASE}/admin/external/apps`);
            setApps(res.data);
        } catch (err) {
            console.error('Failed to fetch apps:', err);
        }
    };

    useEffect(() => { fetchApps(); }, []);
    useEffect(() => { fetchLogs(); }, [fetchLogs]);

    const totalPages = Math.ceil(total / limit);
    const activeFilters = [appFilter !== 'all', statusFilter !== 'all', !!startDate, !!endDate].filter(Boolean).length;
    const reset = () => { setAppFilter('all'); setStatusFilter('all'); setSearchInput(''); setSearchTerm(''); setStartDate(''); setEndDate(''); setPage(0); setSearchParams({}); };
    const change = (fn: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { fn(e.target.value); setPage(0); };
    const copy = (t: string) => { navigator.clipboard?.writeText(t); setToast({ ok: true, msg: 'Copié dans le presse-papiers' }); setTimeout(() => setToast(null), 2500); };

    // Fenêtre de numéros de page (5 au plus)
    const pages: number[] = [];
    if (totalPages > 0) {
        const start = Math.max(0, Math.min(page - 2, totalPages - 5));
        for (let i = start; i < Math.min(totalPages, start + 5); i++) pages.push(i);
    }

    return (
        <div className="space-y-3 sm:space-y-4 animate-in fade-in duration-300">
            <PageHeader icon={Activity} title="Logs Proxy" subtitle="Historique et filtrage de tous les flux transitant par l'APM."
                actions={<>
                    <Badge tone="blue">{fmtNum(total)} entrée{total > 1 ? 's' : ''}</Badge>
                    <Button icon={RefreshCw} loading={loading} onClick={fetchLogs}>Actualiser</Button>
                </>} />

            {/* Filtres : une ligne sur ordinateur, repliables sur smartphone */}
            <div className="bg-white rounded-lg border border-slate-200 p-2 sm:p-2.5 space-y-2 md:space-y-0 md:flex md:flex-wrap md:items-center md:gap-2">
                <div className="flex gap-2 md:flex-1 md:min-w-[180px]">
                    <div className="relative flex-1 min-w-0">
                        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                        <input type="text" placeholder="Endpoint, payload, application…" className={`${ctrl} w-full pl-8`} value={searchInput} onChange={e => setSearchInput(e.target.value)} />
                    </div>
                    <button onClick={() => setShowFilters(s => !s)} className={`md:hidden shrink-0 text-xs font-bold px-2.5 rounded-md border flex items-center gap-1.5 ${showFilters || activeFilters ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-slate-300 text-slate-600'}`}>
                        <SlidersHorizontal size={14} /> Filtres{activeFilters > 0 && <span className="text-[10px] font-black bg-blue-600 text-white rounded px-1">{activeFilters}</span>}
                    </button>
                </div>
                <div className={`${showFilters ? 'grid' : 'hidden'} grid-cols-2 gap-2 md:contents`}>
                    <select className={ctrl} value={appFilter} onChange={change(setAppFilter)}>
                        <option value="all">Toutes les apps</option>
                        {apps.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
                    </select>
                    <select className={ctrl} value={statusFilter} onChange={change(setStatusFilter)}>
                        <option value="all">Tous les statuts</option>
                        <option value="success">Succès (&lt; 400)</option>
                        <option value="error">Erreurs (4xx/5xx)</option>
                    </select>
                    <label className="flex flex-col md:flex-row md:items-center gap-0.5 md:gap-1.5 text-[10px] font-black text-slate-400 uppercase min-w-0">
                        Du<input type="datetime-local" className={`${ctrl} w-full md:w-auto normal-case font-normal text-slate-700`} value={startDate} onChange={change(setStartDate)} />
                    </label>
                    <label className="flex flex-col md:flex-row md:items-center gap-0.5 md:gap-1.5 text-[10px] font-black text-slate-400 uppercase min-w-0">
                        Au<input type="datetime-local" className={`${ctrl} w-full md:w-auto normal-case font-normal text-slate-700`} value={endDate} onChange={change(setEndDate)} />
                    </label>
                    <button onClick={reset} className="col-span-2 md:col-span-1 text-xs font-bold text-slate-500 hover:text-rose-700 hover:bg-rose-50 px-2.5 py-2 rounded-md flex items-center justify-center gap-1" title="Réinitialiser les filtres">
                        <X size={14} /> <span className="md:hidden">Réinitialiser</span>
                    </button>
                </div>
            </div>

            {/* Liste */}
            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                <table data-desktop-only className="hidden md:table w-full text-xs table-fixed">
                    <thead className="bg-slate-50/80 border-b border-slate-100">
                        <tr className="text-left text-[10px] font-black text-slate-400 uppercase tracking-wide">
                            <th className="px-3 py-2 w-28">Date</th>
                            <th className="px-3 py-2 w-44">Application</th>
                            <th className="px-3 py-2">Requête</th>
                            <th className="px-3 py-2 w-20 text-center">Statut</th>
                            <th className="px-3 py-2 w-20 text-right">Durée</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                        {loading && logs.length === 0 ? Array.from({ length: 6 }).map((_, i) => (
                            <tr key={i} className="animate-pulse"><td colSpan={5} className="px-3 py-3"><div className="h-3 bg-slate-100 rounded" /></td></tr>
                        )) : logs.map(log => (
                            <tr key={log.id} onClick={() => setSelectedLog(log)} className={`cursor-pointer hover:bg-blue-50/40 ${loading ? 'opacity-60' : ''}`}>
                                <td className="px-3 py-2 tabular-nums whitespace-nowrap"><span className="text-slate-400">{fmtDate(log.timestamp)}</span> <b className="text-slate-800">{fmtClock(log.timestamp)}</b></td>
                                <td className="px-3 py-2 font-bold text-slate-700 truncate" title={log.app_name || 'Inconnu'}>{log.app_name || <span className="text-slate-400 italic font-normal">Inconnu</span>}</td>
                                <td className="px-3 py-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        <MethodBadge method={log.method} />
                                        <code className="font-mono text-slate-700 truncate" title={log.endpoint}>{log.endpoint}</code>
                                    </div>
                                </td>
                                <td className="px-3 py-2 text-center"><StatusBadge status={log.status} /></td>
                                <td className={`px-3 py-2 text-right tabular-nums font-bold ${durTone(log.duration_ms)}`}>{fmtMs(log.duration_ms)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>

                <div className="md:hidden divide-y divide-slate-100">
                    {loading && logs.length === 0 && Array.from({ length: 6 }).map((_, i) => <div key={i} className="px-3 py-3 animate-pulse"><div className="h-3 bg-slate-100 rounded w-2/3 mb-2" /><div className="h-3 bg-slate-100 rounded" /></div>)}
                    {logs.map(log => (
                        <button key={log.id} onClick={() => setSelectedLog(log)} className={`w-full text-left px-3 py-2.5 active:bg-blue-50 ${loading ? 'opacity-60' : ''}`}>
                            <div className="flex items-center gap-2 text-xs">
                                <b className="text-slate-800 tabular-nums">{fmtClock(log.timestamp)}</b>
                                <span className="text-slate-400 tabular-nums">{fmtDate(log.timestamp)}</span>
                                <span className="font-bold text-slate-600 truncate flex-1 min-w-0">{log.app_name || 'Inconnu'}</span>
                                <StatusBadge status={log.status} />
                            </div>
                            <div className="flex items-center gap-1.5 mt-1 min-w-0">
                                <MethodBadge method={log.method} />
                                <code className="text-[11px] font-mono text-slate-600 truncate flex-1 min-w-0">{log.endpoint}</code>
                                <span className={`text-[11px] tabular-nums font-bold shrink-0 ${durTone(log.duration_ms)}`}>{fmtMs(log.duration_ms)}</span>
                            </div>
                        </button>
                    ))}
                </div>

                {!loading && logs.length === 0 && (
                    <div className="py-12 text-center text-slate-400 text-xs flex flex-col items-center gap-2"><Inbox size={28} className="opacity-40" />Aucun log trouvé</div>
                )}

                {/* Pagination */}
                <div className="px-3 py-2 border-t border-slate-100 bg-slate-50/60 flex items-center justify-between gap-2">
                    <p className="text-[11px] font-bold text-slate-500 tabular-nums">
                        {total > 0 ? <>{fmtNum(page * limit + 1)}–{fmtNum(Math.min(total, (page + 1) * limit))} sur {fmtNum(total)}</> : '0 résultat'}
                        <span className="text-slate-400"> · page {page + 1}/{Math.max(1, totalPages)}</span>
                    </p>
                    <div className="flex items-center gap-1">
                        <button disabled={page === 0} onClick={() => setPage(p => p - 1)} className="p-1.5 bg-white border border-slate-300 rounded-md text-slate-600 disabled:opacity-30 hover:border-blue-500 hover:text-blue-700" aria-label="Page précédente"><ChevronLeft size={15} /></button>
                        {pages.map(n => (
                            <button key={n} onClick={() => setPage(n)} className={`hidden sm:block min-w-[30px] h-[30px] px-1 rounded-md text-xs font-black ${page === n ? 'bg-blue-600 text-white' : 'bg-white border border-slate-300 text-slate-600 hover:border-blue-500'}`}>{n + 1}</button>
                        ))}
                        <button disabled={page >= totalPages - 1} onClick={() => setPage(p => p + 1)} className="p-1.5 bg-white border border-slate-300 rounded-md text-slate-600 disabled:opacity-30 hover:border-blue-500 hover:text-blue-700" aria-label="Page suivante"><ChevronRight size={15} /></button>
                    </div>
                </div>
            </div>

            {/* Détail d'une requête */}
            {selectedLog && (() => {
                const req = pretty(selectedLog.payload, '{}');
                const resp = pretty(selectedLog.response_payload, '-');
                return (
                    <Sheet wide title="Détail de la requête" onClose={() => setSelectedLog(null)} footer={<Button onClick={() => setSelectedLog(null)}>Fermer</Button>}>
                        <div className="flex items-start gap-2 min-w-0">
                            <MethodBadge method={selectedLog.method} />
                            <code className="text-xs font-mono text-slate-800 break-all flex-1 min-w-0">{selectedLog.endpoint}</code>
                            <button onClick={() => copy(selectedLog.endpoint)} className="p-1 text-slate-400 hover:text-blue-700 shrink-0" title="Copier l'endpoint"><Copy size={13} /></button>
                        </div>
                        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-2 text-xs">
                            <div className="min-w-0"><dt className="text-[10px] font-black text-slate-400 uppercase">Application</dt><dd className="font-bold text-blue-700 truncate" title={selectedLog.app_name}>{selectedLog.app_name || 'Inconnue'}</dd></div>
                            <div><dt className="text-[10px] font-black text-slate-400 uppercase">Statut</dt><dd><StatusBadge status={selectedLog.status} /></dd></div>
                            <div><dt className="text-[10px] font-black text-slate-400 uppercase">Durée</dt><dd className={`font-bold flex items-center gap-1 ${durTone(selectedLog.duration_ms)}`}><Clock size={11} />{fmtMs(selectedLog.duration_ms)}</dd></div>
                            <div><dt className="text-[10px] font-black text-slate-400 uppercase">Date</dt><dd className="font-bold text-slate-800 tabular-nums">{fmtFull(selectedLog.timestamp)}</dd></div>
                        </dl>
                        <div>
                            <p className="text-[10px] font-black text-slate-500 uppercase tracking-wide mb-1">Paramètres query</p>
                            <code className="block text-[11px] font-mono bg-slate-50 border border-slate-200 rounded-md px-3 py-2 text-slate-600 break-all">{selectedLog.query_params || '{}'}</code>
                        </div>
                        <CodeBlock label="Requête (payload)" text={req} tone="text-indigo-200" onCopy={copy} />
                        <CodeBlock label="Réponse de l'API" text={resp} tone={selectedLog.status < 400 ? 'text-emerald-300' : 'text-rose-300'} onCopy={copy} />
                    </Sheet>
                );
            })()}

            <Toast toast={toast} />
        </div>
    );
};

export default ProxyLogs;
