import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { History, GitCommit, Search, ChevronDown, ChevronRight, Server } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Loading, Notice, inputCls } from '../components/ui';
import type { Tone } from '../components/ui';

interface Commit { hash: string; date: string; subject: string }
interface Release { version: string | null; date: string; commit: string | null; title: string; summary: string[]; commits: Commit[] }
interface Changelog { current: string; generated_at: string | null; started_at: string; releases: Release[] }

const fmtDay = (d: string) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const fmtTime = (d: string) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fmtMonth = (d: string) => new Date(d).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

/** Majeure / mineure / correctif, d'après le numéro par rapport à la version précédente. */
const kind = (v: string | null, prev: string | null): { label: string; tone: Tone } => {
    if (!v || !prev) return { label: 'Version', tone: 'slate' };
    const [a, b] = [v.split('.').map(Number), prev.split('.').map(Number)];
    if (a[0] !== b[0]) return { label: 'Majeure', tone: 'violet' };
    if (a[1] !== b[1]) return { label: 'Nouveautés', tone: 'blue' };
    return { label: 'Correctif', tone: 'emerald' };
};

const ReleaseCard: React.FC<{ r: Release; prev: Release | undefined; current: string }> = ({ r, prev, current }) => {
    const [open, setOpen] = useState(false);
    const k = kind(r.version, prev?.version ?? null);
    return (
        <div className="relative pl-6 pb-4">
            <span className={`absolute -left-[7px] top-5 w-3 h-3 rounded-full border-2 ${r.version === current ? 'bg-blue-600 border-blue-600' : 'bg-white border-slate-300'}`} />
            <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-slate-900">v{r.version ?? '?'}</span>
                    <Badge tone={k.tone}>{k.label}</Badge>
                    {r.version === current && <Badge tone="blue">En service</Badge>}
                    {!r.commit && <Badge tone="amber">En cours de publication</Badge>}
                    <span className="ml-auto text-xs text-slate-500">{fmtDay(r.date)} à {fmtTime(r.date)}</span>
                </div>
                <h3 className="mt-2 font-semibold text-slate-800">{r.title}</h3>
                <ul className="mt-2 space-y-1 text-sm text-slate-600 list-disc pl-5">
                    {r.summary.map((s, i) => <li key={i}>{s}</li>)}
                </ul>
                {r.commits.length > 0 && (
                    <button onClick={() => setOpen(o => !o)} className="mt-3 flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-blue-600">
                        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        {r.commits.length} commit{r.commits.length > 1 ? 's' : ''}{r.commit && <> · push <span className="font-mono">{r.commit}</span></>}
                    </button>
                )}
                {open && (
                    <ul className="mt-2 space-y-1 border-t border-slate-100 pt-2">
                        {r.commits.map(c => (
                            <li key={c.hash} className="flex gap-2 text-xs text-slate-600 min-w-0">
                                <GitCommit size={13} className="shrink-0 mt-0.5 text-slate-400" />
                                <span className="font-mono text-slate-400 shrink-0">{c.hash}</span>
                                <span className="break-words min-w-0">{c.subject}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
};

const Changelog: React.FC = () => {
    const [data, setData] = useState<Changelog | null>(null);
    const [error, setError] = useState('');
    const [q, setQ] = useState('');

    useEffect(() => {
        axios.get(`${API_BASE_URL}/api/changelog`).then(r => setData(r.data)).catch(e => setError(e.response?.data?.error || e.message));
    }, []);

    const filtered = useMemo(() => {
        if (!data) return [];
        const t = q.trim().toLowerCase();
        return t ? data.releases.filter(r => [r.version, r.title, ...r.summary, ...r.commits.map(c => c.subject + ' ' + c.hash)].join(' ').toLowerCase().includes(t)) : data.releases;
    }, [data, q]);

    if (error) return <Notice tone="error">Impossible de lire l'historique : {error}</Notice>;
    if (!data) return <Loading />;

    const cur = data.releases.find(r => r.version === data.current);
    const byMonth: [string, Release[]][] = [];
    for (const r of filtered) {
        const m = fmtMonth(r.date);
        if (byMonth.length && byMonth[byMonth.length - 1][0] === m) byMonth[byMonth.length - 1][1].push(r); else byMonth.push([m, [r]]);
    }
    const prevOf = (r: Release) => data.releases[data.releases.indexOf(r) + 1];

    return (
        <div className="space-y-4 max-w-3xl">
            <PageHeader icon={History} title="Historique des versions" subtitle="Une synthèse par push sur le dépôt, du plus récent au plus ancien." />
            <Card>
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                    <div><span className="text-slate-500">Version en service</span> <span className="font-mono font-bold text-slate-900 ml-1">v{data.current}</span></div>
                    {cur && <div className="text-slate-500">publiée le {fmtDay(cur.date)}</div>}
                    <div className="flex items-center gap-1 text-slate-500"><Server size={14} /> backend démarré le {fmtDay(data.started_at)} à {fmtTime(data.started_at)}</div>
                    <div className="text-slate-500">{data.releases.length} pushs</div>
                </div>
            </Card>
            <div className="relative">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 mt-0.5 text-slate-400" />
                <input className={`${inputCls} pl-9`} placeholder="Rechercher (fonction, version, commit)…" value={q} onChange={e => setQ(e.target.value)} />
            </div>
            {byMonth.length === 0 && <Notice>Aucune version ne correspond à la recherche.</Notice>}
            {byMonth.map(([month, list]) => (
                <section key={month}>
                    <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-2 first-letter:uppercase">{month}</h2>
                    <div className="border-l border-slate-200 ml-1.5">
                        {list.map(r => <ReleaseCard key={(r.commit || 'pending') + r.date} r={r} prev={prevOf(r)} current={data.current} />)}
                    </div>
                </section>
            ))}
        </div>
    );
};

export default Changelog;
