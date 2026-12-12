import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Network, Loader2, RefreshCw, Download, Printer, ArrowRight } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { Panel, fmtNum } from '../components/Charts';

const API = `${API_BASE_URL}/api/admin/architecture`;
const CAT_COLORS: Record<string, string> = {
    'Identité': '#2563eb', 'Messagerie': '#0891b2', 'Données métier': '#7c3aed', 'Sécurité': '#dc2626',
    'Assistance': '#64748b', 'Intelligence artificielle': '#ea580c', 'Référentiels publics': '#16a34a',
};
const CRIT_CLS: Record<string, string> = { haute: 'bg-rose-50 text-rose-700', moyenne: 'bg-amber-50 text-amber-700', basse: 'bg-slate-100 text-slate-600' };

/** Schéma : applications (gauche) → APM (centre) → dépendances (droite), épaisseur des liens = volume d'appels. */
const Diagram: React.FC<{ d: any }> = ({ d }) => {
    const clients = d.clients.filter((c: any) => c.calls > 0).slice(0, 14);
    const others = d.clients.filter((c: any) => c.calls > 0).slice(14);
    const otherCalls = others.reduce((n: number, c: any) => n + c.calls, 0);
    const left = [...clients.map((c: any) => ({ label: c.name, calls: c.calls, warn: c.all_access })), ...(others.length ? [{ label: `${others.length} autres applications`, calls: otherCalls }] : [])];
    const deps = d.dependencies.filter((x: any) => x.enabled || x.calls > 0);
    const W = 1100, rowL = 30, rowR = 34;
    const H = Math.max(left.length * rowL, deps.length * rowR, 260) + 40;
    const cx = W / 2, cy = H / 2;
    const maxL = Math.max(1, ...left.map(l => l.calls));
    const maxR = Math.max(1, ...deps.map((x: any) => x.calls));
    const yL = (i: number) => 30 + i * ((H - 60) / Math.max(1, left.length - 1 || 1));
    const yR = (i: number) => 30 + i * ((H - 60) / Math.max(1, deps.length - 1 || 1));
    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Schéma des flux de l'APM">
            {left.map((l, i) => {
                const y = left.length === 1 ? cy : yL(i);
                return <path key={'l' + i} d={`M 250 ${y} C 380 ${y}, 400 ${cy}, ${cx - 90} ${cy}`} fill="none" stroke="#94a3b8" strokeOpacity={0.55} strokeWidth={1 + 9 * Math.sqrt(l.calls / maxL)} />;
            })}
            {deps.map((x: any, i: number) => {
                const y = deps.length === 1 ? cy : yR(i);
                return <path key={'r' + i} d={`M ${cx + 90} ${cy} C ${cx + 200} ${cy}, ${W - 400} ${y}, ${W - 270} ${y}`} fill="none" stroke={CAT_COLORS[x.category] || '#94a3b8'} strokeOpacity={x.enabled ? 0.55 : 0.2} strokeDasharray={x.enabled ? undefined : '4 4'} strokeWidth={1 + 9 * Math.sqrt((x.calls || 0) / maxR)} />;
            })}
            {left.map((l, i) => {
                const y = left.length === 1 ? cy : yL(i);
                return (
                    <g key={'lt' + i}>
                        <rect x={10} y={y - 11} width={240} height={22} rx={3} fill="#fff" stroke={l.warn ? '#f59e0b' : '#cbd5e1'} />
                        <text x={18} y={y + 4} fontSize={11} fill="#0f172a" fontWeight={600}>{l.label.length > 26 ? l.label.slice(0, 25) + '…' : l.label}</text>
                        <text x={244} y={y + 4} fontSize={10} fill="#64748b" textAnchor="end">{fmtNum(l.calls)}</text>
                    </g>
                );
            })}
            <g>
                <rect x={cx - 90} y={cy - 50} width={180} height={100} rx={6} fill="#1a2234" />
                <text x={cx} y={cy - 18} fontSize={15} fill="#fff" fontWeight={800} textAnchor="middle">APM</text>
                <text x={cx} y={cy + 2} fontSize={10} fill="#a3b1cc" textAnchor="middle">API Proxy Manager</text>
                <text x={cx} y={cy + 20} fontSize={10} fill="#a3b1cc" textAnchor="middle">clés · droits · journaux</text>
                <text x={cx} y={cy + 36} fontSize={9} fill="#64748b" textAnchor="middle">Node.js · SQLite</text>
            </g>
            {deps.map((x: any, i: number) => {
                const y = deps.length === 1 ? cy : yR(i);
                return (
                    <g key={'rt' + i} opacity={x.enabled ? 1 : 0.55}>
                        <rect x={W - 270} y={y - 13} width={260} height={26} rx={3} fill="#fff" stroke={CAT_COLORS[x.category] || '#cbd5e1'} />
                        <rect x={W - 270} y={y - 13} width={4} height={26} fill={CAT_COLORS[x.category] || '#cbd5e1'} />
                        <text x={W - 260} y={y - 1} fontSize={11} fill="#0f172a" fontWeight={600}>{x.name.length > 30 ? x.name.slice(0, 29) + '…' : x.name}</text>
                        <text x={W - 260} y={y + 10} fontSize={9} fill="#64748b">{x.protocol.length > 44 ? x.protocol.slice(0, 43) + '…' : x.protocol}{x.enabled ? '' : ' · non configuré'}</text>
                        <text x={W - 16} y={y + 4} fontSize={10} fill="#64748b" textAnchor="end">{x.calls ? fmtNum(x.calls) : ''}</text>
                    </g>
                );
            })}
        </svg>
    );
};

const ArchitecturePage: React.FC = () => {
    const [d, setD] = useState<any>(null);
    const [days, setDays] = useState(30);
    const [error, setError] = useState<string | null>(null);
    const [onlyActive, setOnlyActive] = useState(true);
    const load = (refresh = false) => {
        setD(null); setError(null);
        axios.get(API, { params: { days, refresh: refresh ? 1 : undefined } }).then(r => setD(r.data)).catch(e => setError(e.response?.data?.error || e.message));
    };
    useEffect(() => { load(); }, [days]);

    const matrix = useMemo(() => {
        if (!d) return null;
        const cell: Record<string, any> = {};
        for (const c of d.matrix) cell[`${c.app_id}|${c.service}`] = c;
        const services = d.services.filter((s: string) => d.matrix.some((c: any) => c.service === s));
        const apps = d.clients.filter((a: any) => !onlyActive || a.calls > 0);
        return { cell, services, apps };
    }, [d, onlyActive]);

    const exportCsv = () => {
        if (!d || !matrix) return;
        const q = (s: any) => `"${String(s ?? '').replace(/"/g, '""')}"`;
        const lines = [['Application', 'Active', 'Accès total', ...matrix.services, 'Total'].map(q).join(';')];
        for (const a of matrix.apps) lines.push([a.name, a.active ? 'oui' : 'non', a.all_access ? 'oui' : 'non', ...matrix.services.map((s: string) => matrix.cell[`${a.id}|${s}`]?.calls || 0), a.calls].map(q).join(';'));
        lines.push('');
        lines.push(['Dépendance', 'Catégorie', 'Hôtes', 'Protocole', 'Authentification', 'Données', 'Sens', 'Criticité', 'Configurée', `Appels ${d.days} j`].map(q).join(';'));
        for (const x of d.dependencies) lines.push([x.name, x.category, x.hosts.join(', '), x.protocol, x.auth, x.data, x.direction, x.criticity, x.enabled ? 'oui' : 'non', x.calls].map(q).join(';'));
        const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `apm-matrice-flux-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    };

    if (error) return <p className="p-6 text-sm text-rose-600">{error}</p>;
    if (!d || !matrix) return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-blue-600" size={32} /></div>;
    const maxCell = Math.max(1, ...d.matrix.map((c: any) => c.calls));

    return (
        <div className="space-y-4 animate-in fade-in duration-300 print:space-y-2">
            <div className="flex items-end justify-between gap-3 flex-wrap">
                <div>
                    <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><Network className="text-blue-600" /> Architecture & flux</h2>
                    <p className="text-slate-500 text-sm font-medium">Documentation technique générée à partir de la configuration et des appels réels — {new Date(d.generated_at).toLocaleString('fr-FR')}</p>
                </div>
                <div className="flex flex-wrap gap-2 print:hidden">
                    <select value={days} onChange={e => setDays(Number(e.target.value))} className="text-xs border border-slate-200 rounded-md px-2 py-2 bg-white">
                        {[7, 30, 90, 365].map(n => <option key={n} value={n}>{n} jours</option>)}
                    </select>
                    <button onClick={() => load(true)} className="text-xs font-bold text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-md flex items-center gap-1.5"><RefreshCw size={14} /> Actualiser</button>
                    <button onClick={exportCsv} className="text-xs font-bold text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-md flex items-center gap-1.5"><Download size={14} /> Export CSV</button>
                    <button onClick={() => window.print()} className="text-xs font-bold text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-md flex items-center gap-1.5"><Printer size={14} /> Imprimer</button>
                </div>
            </div>

            <Panel title={`Schéma des flux (${d.days} derniers jours)`} icon={Network}>
                <Diagram d={d} />
                <div className="flex flex-wrap gap-3 mt-2 text-[10px] font-bold text-slate-500">
                    {Object.entries(CAT_COLORS).map(([k, c]) => <span key={k} className="flex items-center gap-1"><span className="w-3 h-1.5 inline-block" style={{ background: c }} />{k}</span>)}
                    <span className="flex items-center gap-1"><span className="w-3 h-2.5 inline-block border border-amber-500" />clé en accès total</span>
                    <span>· épaisseur = volume d'appels · pointillés = non configuré</span>
                </div>
            </Panel>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {d.core.map((c: any) => (
                    <div key={c.id} className="bg-white border border-slate-200 rounded-lg p-3">
                        <p className="text-sm font-black text-slate-900">{c.name}</p>
                        <p className="text-[11px] text-slate-500">{c.tech} · port {c.port}</p>
                        <p className="text-xs text-slate-700 mt-1">{c.role}</p>
                    </div>
                ))}
            </div>

            <Panel title="Flux sortants : dépendances de l'APM" bodyClassName="">
                <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                        <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                            <tr><th className="text-left px-3 py-2">Dépendance</th><th className="text-left px-2">Hôte(s) configuré(s)</th><th className="text-left px-2">Protocole</th><th className="text-left px-2">Authentification</th><th className="text-left px-2">Données échangées</th><th className="text-left px-2">Sens</th><th className="text-left px-2">Droits exposés</th><th className="text-left px-2">Criticité</th><th className="text-right px-3">Appels</th></tr>
                        </thead>
                        <tbody>
                            {d.dependencies.map((x: any) => (
                                <tr key={x.id} className={`border-t border-slate-100 align-top ${x.enabled ? '' : 'opacity-50'}`}>
                                    <td className="px-3 py-2">
                                        <span className="inline-block w-1.5 h-3 mr-1.5 align-middle" style={{ background: CAT_COLORS[x.category] }} />
                                        <span className="font-bold text-slate-900">{x.name}</span>
                                        <span className="block text-[10px] text-slate-400 ml-3">{x.category}{x.enabled ? '' : ' · non configuré'}{x.note ? ` · ${x.note}` : ''}</span>
                                    </td>
                                    <td className="px-2 py-2 font-mono text-[10px] text-slate-600 max-w-[220px] break-all">{x.hosts.length ? x.hosts.join(', ') : '—'}</td>
                                    <td className="px-2 py-2 text-slate-700">{x.protocol}</td>
                                    <td className="px-2 py-2 text-slate-700">{x.auth}</td>
                                    <td className="px-2 py-2 text-slate-700 max-w-[260px]">{x.data}</td>
                                    <td className="px-2 py-2 text-slate-600 whitespace-nowrap">{x.direction}</td>
                                    <td className="px-2 py-2">
                                        <div className="flex flex-wrap gap-0.5">{x.permissions.map((p: any) => <span key={p.id} title={p.label} className={`text-[9px] font-bold px-1 rounded ${p.access === 'write' ? 'bg-orange-100 text-orange-800' : 'bg-blue-50 text-blue-800'}`}>{p.id}</span>)}</div>
                                    </td>
                                    <td className="px-2 py-2"><span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${CRIT_CLS[x.criticity]}`}>{x.criticity}</span></td>
                                    <td className="px-3 py-2 text-right font-bold">{fmtNum(x.calls)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </Panel>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Panel title="Flux entrants">
                    <div className="space-y-2 text-xs">
                        {d.inbound.map((f: any, i: number) => (
                            <div key={i} className="border border-slate-100 rounded p-2">
                                <p className="font-bold text-slate-900 flex items-center gap-1">{f.from} <ArrowRight size={12} /> {f.to}</p>
                                <p className="text-slate-600">{f.protocol} · {f.auth}</p>
                                <p className="text-slate-500">{f.data}</p>
                            </div>
                        ))}
                    </div>
                </Panel>
                <Panel title="Tâches planifiées">
                    <div className="space-y-2 text-xs">
                        {d.jobs.map((j: any, i: number) => (
                            <div key={i} className="border border-slate-100 rounded p-2">
                                <p className="font-bold text-slate-900">{j.name} <span className="font-normal text-slate-500">→ {j.target}</span></p>
                                <p className="text-slate-600">{j.when}</p>
                                <p className="text-slate-500">{j.detail}</p>
                            </div>
                        ))}
                    </div>
                </Panel>
            </div>

            <Panel title={`Matrice des flux : application × service (${d.days} j)`} bodyClassName=""
                actions={<label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 print:hidden"><input type="checkbox" checked={onlyActive} onChange={e => setOnlyActive(e.target.checked)} /> seulement les applications ayant appelé</label>}>
                <div className="overflow-x-auto">
                    <table className="text-xs">
                        <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                            <tr>
                                <th className="text-left px-3 py-2 sticky left-0 bg-slate-50 min-w-[200px]">Application</th>
                                {matrix.services.map((s: string) => <th key={s} className="px-2 py-2 text-center min-w-[84px]">{s}</th>)}
                                <th className="px-3 text-right">Total</th>
                            </tr>
                        </thead>
                        <tbody>
                            {matrix.apps.map((a: any) => (
                                <tr key={a.id} className="border-t border-slate-100">
                                    <td className="px-3 py-1.5 sticky left-0 bg-white font-bold text-slate-800">
                                        {a.name}{!a.active && <span className="ml-1 text-[9px] text-slate-400">désactivée</span>}{a.all_access && <span className="ml-1 text-[9px] font-black text-amber-700">ACCÈS TOTAL</span>}
                                    </td>
                                    {matrix.services.map((s: string) => {
                                        const c = matrix.cell[`${a.id}|${s}`];
                                        if (!c) return <td key={s} className="text-center text-slate-200">·</td>;
                                        const alpha = 0.08 + 0.6 * Math.sqrt(c.calls / maxCell);
                                        return (
                                            <td key={s} className="text-center px-1" title={`${c.calls} appel(s), dont ${c.writes} en écriture et ${c.errors} en erreur`}>
                                                <span className="inline-block min-w-[60px] px-1 py-0.5 rounded font-bold" style={{ background: `rgba(37,99,235,${alpha})`, color: alpha > 0.45 ? '#fff' : '#0f172a' }}>{fmtNum(c.calls)}</span>
                                                {c.writes > 0 && <span className="block text-[9px] font-black text-orange-700">{fmtNum(c.writes)} écr.</span>}
                                            </td>
                                        );
                                    })}
                                    <td className="px-3 text-right font-black">{fmtNum(a.calls)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </Panel>
        </div>
    );
};

export default ArchitecturePage;
