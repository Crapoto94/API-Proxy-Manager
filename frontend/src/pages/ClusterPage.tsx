import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import {
    ServerCog, RefreshCw, Plus, Pencil, Trash2, Activity, RotateCcw, Loader2, X, Check, AlertTriangle, Crown,
    Server, Info, GitMerge, History, ChevronDown, ChevronRight, Link2, Wifi, WifiOff
} from 'lucide-react';
import { API_BASE_URL } from '../config';
import { useActiveBackend, refreshBackends } from '../failover';

const API = `${API_BASE_URL}/api`;

type Status = 'up' | 'down' | 'unknown' | 'syncing';
interface ClusterNode {
    id: string; name: string; internal_url: string; public_url: string; console_path: string;
    priority: number; enabled: boolean | number; is_self: boolean;
    status: Status; latency_ms: number | null; last_ok: string | number | null; last_error: string | null;
    down_since: string | number | null; ops_lag: number | null; logs_lag: number | null;
    last_sync: string | number | null; conflicts: number | null;
}
interface ClusterInfo {
    cluster_enabled: boolean;
    self: { id: string; name: string; leader: string | boolean | null; version?: string; started_at?: string | number | null; pending_changes?: number | null };
    nodes: ClusterNode[];
    conflicts: { ts: string | number; tbl: string; pk: string; detail: string }[];
    events: { ts: string | number; node: string; event: string }[];
}

/** Date reçue du backend : ISO, « AAAA-MM-JJ HH:MM:SS » (UTC) ou horodatage en s / ms. */
const toDate = (v?: string | number | null) => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number' || /^\d+$/.test(String(v))) { const n = Number(v); return new Date(n < 1e12 ? n * 1000 : n); }
    const s = String(v);
    const d = new Date(s.includes('T') || s.length > 19 ? s : s.replace(' ', 'T') + 'Z');
    return isNaN(d.getTime()) ? null : d;
};
const ago = (v?: string | number | null, never = 'jamais') => {
    const d = toDate(v); if (!d) return never;
    const s = (Date.now() - d.getTime()) / 1000;
    if (s < 60) return `il y a ${Math.max(0, Math.round(s))} s`;
    if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
    if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
    return d.toLocaleString('fr-FR');
};
const full = (v?: string | number | null) => toDate(v)?.toLocaleString('fr-FR') || '';
const num = (n?: number | null) => (n === null || n === undefined ? '—' : n.toLocaleString('fr-FR'));
const isOn = (n: ClusterNode) => !!Number(n.enabled) || n.enabled === true;

const Badge: React.FC<{ tone: 'slate' | 'blue' | 'amber' | 'emerald' | 'rose' | 'violet'; children: React.ReactNode; title?: string }> = ({ tone, children, title }) => {
    const c = { slate: 'bg-slate-100 text-slate-600', blue: 'bg-blue-50 text-blue-700', amber: 'bg-amber-50 text-amber-800', emerald: 'bg-emerald-50 text-emerald-700', rose: 'bg-rose-50 text-rose-700', violet: 'bg-violet-50 text-violet-700' }[tone];
    return <span title={title} className={`inline-flex items-center gap-1 text-[10px] font-black px-1.5 py-0.5 rounded whitespace-nowrap ${c}`}>{children}</span>;
};

const STATUS: Record<Status, { tone: 'emerald' | 'rose' | 'blue' | 'slate'; label: string }> = {
    up: { tone: 'emerald', label: 'en ligne' },
    down: { tone: 'rose', label: 'hors ligne' },
    syncing: { tone: 'blue', label: 'synchronisation' },
    unknown: { tone: 'slate', label: 'inconnu' },
};

const ClusterPage: React.FC = () => {
    const [info, setInfo] = useState<ClusterInfo | null>(null);
    const [error, setError] = useState<{ msg: string; notSupported: boolean } | null>(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
    const [editing, setEditing] = useState<ClusterNode | 'new' | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);
    const [howOpen, setHowOpen] = useState(false);
    const { active, backup } = useActiveBackend();
    const inFlight = useRef(false);

    const notify = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 5000); };

    const load = useCallback(async (manual = false) => {
        if (inFlight.current) return;
        inFlight.current = true;
        if (manual) setRefreshing(true);
        try {
            const r = await axios.get(`${API}/admin/cluster`);
            if (!r.data || !Array.isArray(r.data.nodes)) throw Object.assign(new Error('Réponse inattendue du backend'), { notSupported: true });
            setInfo(r.data); setError(null); setUpdatedAt(new Date());
        } catch (e: any) {
            const status = e.response?.status;
            setError({
                notSupported: status === 404 || !!e.notSupported,
                msg: status === 404 ? 'Ce backend ne connaît pas encore la haute disponibilité (version antérieure).'
                    : e.response?.data?.message || (!e.response ? 'Backend injoignable' : e.message),
            });
        } finally {
            inFlight.current = false; setLoading(false); setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        load();
        const t = window.setInterval(() => { if (!document.hidden) load(); }, 10000);
        return () => window.clearInterval(t);
    }, [load]);

    const nodes = useMemo(() => [...(info?.nodes || [])].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0)), [info]);
    const primaryId = useMemo(() => nodes.find(isOn)?.id, [nodes]);
    // Leader : identifiant (ou booléen « ce backend est leader », ou leader_id), selon la version du backend
    const leaderId: string | null = !info ? null : typeof info.self.leader === 'string' ? info.self.leader
        : (info as any).leader_id ?? (info.self.leader ? info.self.id : (nodes.find((n: any) => n.leader === true)?.id ?? null));
    const leader = nodes.find(n => n.id === leaderId);
    const down = nodes.filter(n => isOn(n) && n.status === 'down');

    const act = async (n: ClusterNode, fn: () => Promise<string>) => {
        setBusy(n.id);
        try { notify(true, await fn()); await load(); }
        catch (e: any) { notify(false, e.response?.data?.message || e.message); }
        finally { setBusy(null); }
    };
    const test = (n: ClusterNode) => act(n, async () => {
        const r = await axios.post(`${API}/admin/cluster/nodes/${encodeURIComponent(n.id)}/test`);
        if (!r.data?.ok) throw new Error(`« ${n.name} » ne répond pas${r.data?.error ? ' : ' + r.data.error : ''}`);
        return `« ${n.name} » répond en ${num(r.data.latency_ms)} ms${r.data.version ? ` · version ${r.data.version}` : ''}`;
    });
    const resync = (n: ClusterNode) => {
        if (!window.confirm(`Resynchroniser « ${n.name} » ?\n\nCe backend va recharger entièrement sa base opérationnelle puis ses journaux depuis le leader${leader ? ` (« ${leader.name} »)` : ''}, puis redémarrer. Ses modifications locales non encore transmises seront perdues.\nPendant le rechargement, la console et les applications basculent sur les autres backends.`)) return;
        act(n, async () => (await axios.post(`${API}/admin/cluster/nodes/${encodeURIComponent(n.id)}/resync`)).data?.message || 'Resynchronisation lancée');
    };
    const remove = (n: ClusterNode) => {
        if (!window.confirm(`Retirer « ${n.name} » (${n.id}) de la grappe ?\nIl ne recevra plus de données et ne sera plus proposé comme secours à la console ni aux applications.`)) return;
        act(n, async () => { await axios.delete(`${API}/admin/cluster/nodes/${encodeURIComponent(n.id)}`); refreshBackends(); return `« ${n.name} » retiré`; });
    };

    if (loading) return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-blue-600" size={32} /></div>;

    const badges = (n: ClusterNode) => (
        <>
            {n.id === primaryId ? <Badge tone="blue">Principal</Badge> : <Badge tone="slate">Secours</Badge>}
            {n.id === leaderId && <Badge tone="violet" title="Nœud qui exécute les tâches planifiées (mails, rapports, anomalies)"><Crown size={10} />Leader</Badge>}
            {n.is_self && <Badge tone="amber" title="Backend qui a répondu à cette page">ce backend</Badge>}
            {!isOn(n) && <Badge tone="rose">désactivé</Badge>}
        </>
    );
    const statusCell = (n: ClusterNode) => (
        <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 flex-wrap">
                <Badge tone={STATUS[n.status]?.tone || 'slate'} title={n.last_error || ''}>{n.status === 'down' ? <WifiOff size={10} /> : n.status === 'syncing' ? <Loader2 size={10} className="animate-spin" /> : <Wifi size={10} />}{STATUS[n.status]?.label || n.status}</Badge>
                {n.latency_ms !== null && n.latency_ms !== undefined && n.status !== 'down' && <span className="text-[11px] text-slate-500 tabular-nums">{num(n.latency_ms)} ms</span>}
            </div>
            <div className="text-[11px] text-slate-500" title={full(n.last_ok)}>{n.is_self ? 'ce backend' : `contact ${ago(n.last_ok)}`}</div>
            {n.down_since && n.status === 'down' && <div className="text-[11px] text-rose-700 font-bold" title={full(n.down_since)}>hors ligne depuis {ago(n.down_since).replace('il y a ', '')}</div>}
            {n.last_error && n.status !== 'up' && <div className="text-[10px] text-rose-600 truncate max-w-[160px] xl:max-w-[240px]" title={n.last_error}>{n.last_error}</div>}
        </div>
    );
    const syncCell = (n: ClusterNode) => n.is_self ? <span className="text-[11px] text-slate-400 italic">—</span> : (
        <div className="space-y-0.5 text-[11px] text-slate-600">
            <div title="Changements de la base opérationnelle pas encore appliqués chez ce backend"><span className={`font-black tabular-nums ${(n.ops_lag || 0) > 0 ? 'text-amber-700' : 'text-slate-900'}`}>{num(n.ops_lag)}</span> changement(s) en retard</div>
            <div title="Lignes de journaux (proxy, audit) pas encore copiées"><span className={`font-black tabular-nums ${(n.logs_lag || 0) > 0 ? 'text-amber-700' : 'text-slate-900'}`}>{num(n.logs_lag)}</span> ligne(s) de journaux</div>
            <div className="text-slate-500" title={full(n.last_sync)}>synchro {ago(n.last_sync)}</div>
            {(n.conflicts || 0) > 0 && <Badge tone="amber"><GitMerge size={10} />{n.conflicts} conflit(s)</Badge>}
        </div>
    );
    const urls = (n: ClusterNode, narrow = false) => (
        <div className={`space-y-0.5 text-[11px] font-mono text-slate-600 min-w-0 [&>div]:truncate ${narrow ? 'max-w-[170px] xl:max-w-[260px]' : ''}`}>
            <div title={`Adresse interne (réplication entre backends) : ${n.internal_url || '—'}`}><span className="font-sans font-bold text-slate-400 mr-1">int.</span>{n.internal_url || '—'}</div>
            <div title={`Adresse publique transmise aux applications : ${n.public_url || '—'}`}><span className="font-sans font-bold text-slate-400 mr-1">pub.</span>{n.public_url || '—'}</div>
            <div title="Chemin de la console vers ce backend (relais nginx)"><span className="font-sans font-bold text-slate-400 mr-1">console</span>{n.console_path || '/'}</div>
        </div>
    );
    const actions = (n: ClusterNode) => (
        <div className="flex items-center justify-end gap-0.5">
            {busy === n.id && <Loader2 size={14} className="animate-spin text-blue-600 mr-1" />}
            <button onClick={() => setEditing(n)} className="p-2 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded" title="Modifier"><Pencil size={15} /></button>
            {!n.is_self && <button onClick={() => test(n)} disabled={!!busy} className="p-2 text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 rounded disabled:opacity-40" title="Tester la liaison"><Activity size={15} /></button>}
            {info?.cluster_enabled && n.id !== leaderId && <button onClick={() => resync(n)} disabled={!!busy} className="p-2 text-slate-500 hover:text-amber-700 hover:bg-amber-50 rounded disabled:opacity-40" title="Resynchroniser depuis le leader"><RotateCcw size={15} /></button>}
            {!n.is_self && <button onClick={() => remove(n)} disabled={!!busy} className="p-2 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded disabled:opacity-40" title="Supprimer"><Trash2 size={15} /></button>}
        </div>
    );

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <div className="flex items-end justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                    <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><ServerCog className="text-blue-600" /> Haute disponibilité</h2>
                    {info ? (
                        <p className="text-slate-500 text-sm font-medium">
                            Page servie par <b className="text-slate-700">{info.self.name}</b> ({info.self.id})
                            {info.cluster_enabled && <> · leader : <b className="text-slate-700">{leader?.name || leaderId || 'aucun'}</b></>}
                            {info.self.version && <> · v{info.self.version}</>}
                            {info.self.started_at && <> · démarré {ago(info.self.started_at)}</>}
                            {info.cluster_enabled && info.self.pending_changes !== undefined && info.self.pending_changes !== null && <> · {num(info.self.pending_changes)} changement(s) à diffuser</>}
                        </p>
                    ) : <p className="text-slate-500 text-sm font-medium">Backends de l'APM, réplication et bascule</p>}
                </div>
                <div className="flex items-center gap-2">
                    <span className="hidden sm:inline text-[11px] text-slate-400">{updatedAt ? `mis à jour à ${updatedAt.toLocaleTimeString('fr-FR')}` : ''}</span>
                    <button onClick={() => load(true)} className="text-xs font-bold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 px-3 py-2 rounded-md flex items-center gap-1.5" title="Actualisé automatiquement toutes les 10 s">
                        <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} /> Actualiser
                    </button>
                    {info?.cluster_enabled && (
                        <button onClick={() => setEditing('new')} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 px-3 py-2 rounded-md flex items-center gap-1.5">
                            <Plus size={14} /> Ajouter un backend
                        </button>
                    )}
                </div>
            </div>

            {/* Backend utilisé par cette console */}
            <div className={`text-xs rounded-md px-3 py-2 flex items-center gap-2 border ${backup ? 'text-amber-900 bg-amber-50 border-amber-200' : 'text-slate-600 bg-white border-slate-200'}`}>
                <span className={`w-2 h-2 rounded-full shrink-0 ${backup ? 'bg-amber-500' : 'bg-emerald-500'}`} />
                <span className="min-w-0">
                    Cette console passe par <b>{active.name}</b> <span className="font-mono text-[11px] text-slate-500 break-all">({active.base})</span>
                    {backup && <> : le backend principal ne répond pas, retour automatique dès qu'il sera de nouveau joignable.</>}
                </span>
            </div>

            {error && (
                <div className={`text-xs rounded-md px-3 py-2.5 flex gap-2 border ${error.notSupported ? 'text-slate-700 bg-slate-50 border-slate-200' : 'text-rose-800 bg-rose-50 border-rose-200'}`}>
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                    <div>
                        <b>Impossible de lire l'état de la haute disponibilité.</b> {error.msg}
                        {info && <span className="text-slate-500"> Les informations ci-dessous datent de {updatedAt?.toLocaleTimeString('fr-FR')}.</span>}
                        {error.notSupported && <div className="mt-1 text-slate-500">Mettez à jour le backend pour activer cette page. La console fonctionne normalement en mode mono-serveur.</div>}
                    </div>
                </div>
            )}

            {info && down.length > 0 && (
                <div className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md px-3 py-2 flex gap-2">
                    <WifiOff size={14} className="shrink-0 mt-0.5" />
                    <span>Hors ligne : <b>{down.map(n => n.name).join(', ')}</b>. Les autres backends continuent de servir la console et les applications ; la resynchronisation sera automatique à son retour.</span>
                </div>
            )}

            {info && !info.cluster_enabled && (
                <div className="bg-white rounded-lg border border-blue-200 p-4 space-y-2">
                    <div className="flex items-center gap-2 font-black text-sm text-slate-900"><Info size={16} className="text-blue-600" /> Mode mono-serveur</div>
                    <p className="text-xs text-slate-600">La réplication n'est pas activée : un seul backend sert la console et les applications. S'il s'arrête, l'APM est indisponible jusqu'à son redémarrage.</p>
                    <div className="text-xs text-slate-600">
                        <p className="font-bold text-slate-800">Pour activer la haute disponibilité :</p>
                        <ol className="list-decimal ml-5 mt-1 space-y-1">
                            <li>Définir sur <b>chaque</b> backend le même <code className="bg-slate-100 px-1 rounded">CLUSTER_SECRET</code> (longue chaîne aléatoire, en-tête <code className="bg-slate-100 px-1 rounded">X-Cluster-Token</code> entre backends) et un <code className="bg-slate-100 px-1 rounded">NODE_ID</code> distinct (<code className="bg-slate-100 px-1 rounded">node1</code>, <code className="bg-slate-100 px-1 rounded">node2</code>…).</li>
                            <li>Décrire les nœuds avec <code className="bg-slate-100 px-1 rounded break-all">CLUSTER_NODES=node1|Principal|http://backend:8001|https://apm…|""|1;node2|Secours|http://backend2:8001|https://apm…/node2|/node2|2</code> (amorçage, ensuite modifiable ici).</li>
                            <li>Démarrer le second service (<code className="bg-slate-100 px-1 rounded">backend2</code> dans docker compose) avec un dossier de données vide et <code className="bg-slate-100 px-1 rounded">CLUSTER_BOOTSTRAP_FROM=http://backend:8001</code> : il copie les données du principal avant de démarrer.</li>
                            <li>Le nginx de la console relaie déjà <code className="bg-slate-100 px-1 rounded">/node2/api/</code> vers <code className="bg-slate-100 px-1 rounded">backend2</code>.</li>
                        </ol>
                    </div>
                </div>
            )}

            {/* Backends : tableau sur ordinateur, cartes sur smartphone */}
            {info && (
                <div className="bg-white rounded-lg border border-slate-200">
                    <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2">
                        <Server size={14} className="text-slate-500" />
                        <span className="text-xs font-black text-slate-700 uppercase">Backends</span>
                        <span className="text-[10px] font-black text-slate-400">{nodes.length}</span>
                    </div>
                    <table data-desktop-only className="hidden md:table w-full text-xs">
                        <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                            <tr><th className="text-left px-3 py-2">Backend</th><th className="text-left px-2">État</th><th className="text-left px-2">Synchronisation</th><th className="text-left px-2">Adresses</th><th className="text-right px-3">Actions</th></tr>
                        </thead>
                        <tbody>
                            {nodes.map(n => (
                                <tr key={n.id} className={`border-t border-slate-100 align-top hover:bg-slate-50 ${!isOn(n) ? 'opacity-60' : ''}`}>
                                    <td className="px-3 py-2.5">
                                        <button onClick={() => setEditing(n)} className="font-bold text-slate-900 hover:text-blue-700 text-left">{n.name}</button>
                                        <div className="text-[11px] text-slate-500 font-mono">{n.id} · priorité {n.priority}</div>
                                        <div className="flex flex-wrap gap-1 mt-1">{badges(n)}</div>
                                    </td>
                                    <td className="px-2 py-2.5">{statusCell(n)}</td>
                                    <td className="px-2 py-2.5">{syncCell(n)}</td>
                                    <td className="px-2 py-2.5">{urls(n, true)}</td>
                                    <td className="px-3 py-2">{actions(n)}</td>
                                </tr>
                            ))}
                            {nodes.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-slate-400 italic">Aucun backend déclaré</td></tr>}
                        </tbody>
                    </table>
                    <div className="md:hidden divide-y divide-slate-100">
                        {nodes.map(n => (
                            <div key={n.id} className={`px-3 py-2.5 space-y-2 ${!isOn(n) ? 'opacity-60' : ''}`}>
                                <div className="flex items-start gap-2">
                                    <button onClick={() => setEditing(n)} className="flex-1 min-w-0 text-left">
                                        <div className="font-bold text-sm text-slate-900 truncate">{n.name}</div>
                                        <div className="text-[11px] text-slate-500 font-mono">{n.id} · priorité {n.priority}</div>
                                    </button>
                                    <Badge tone={STATUS[n.status]?.tone || 'slate'}>{STATUS[n.status]?.label || n.status}</Badge>
                                </div>
                                <div className="flex flex-wrap gap-1">{badges(n)}</div>
                                <div className="grid grid-cols-2 gap-2">{statusCell(n)}{syncCell(n)}</div>
                                {urls(n)}
                                <div className="-mr-2">{actions(n)}</div>
                            </div>
                        ))}
                        {nodes.length === 0 && <p className="p-6 text-center text-slate-400 italic text-xs">Aucun backend déclaré</p>}
                    </div>
                </div>
            )}

            {info?.cluster_enabled && (
                <div className="grid lg:grid-cols-2 gap-3">
                    <div className="bg-white rounded-lg border border-slate-200">
                        <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2">
                            <GitMerge size={14} className="text-amber-600" />
                            <span className="text-xs font-black text-slate-700 uppercase">Conflits récents</span>
                            <span className="text-[10px] font-black text-slate-400">{info.conflicts?.length || 0}</span>
                        </div>
                        <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                            {(info.conflicts || []).map((c, i) => (
                                <div key={i} className="px-3 py-2 text-xs">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <Badge tone="amber">{c.tbl}</Badge>
                                        <span className="font-mono text-[11px] text-slate-600 break-all">{c.pk}</span>
                                        <span className="ml-auto text-[11px] text-slate-400 whitespace-nowrap" title={full(c.ts)}>{ago(c.ts)}</span>
                                    </div>
                                    <div className="text-slate-600 mt-0.5 break-words">{c.detail}</div>
                                </div>
                            ))}
                            {!info.conflicts?.length && <p className="p-4 text-center text-slate-400 italic text-xs">Aucun conflit : les modifications concurrentes sont résolues automatiquement (la plus récente l'emporte).</p>}
                        </div>
                    </div>
                    <div className="bg-white rounded-lg border border-slate-200">
                        <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2">
                            <History size={14} className="text-slate-500" />
                            <span className="text-xs font-black text-slate-700 uppercase">Événements</span>
                            <span className="text-[10px] font-black text-slate-400">{info.events?.length || 0}</span>
                        </div>
                        <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                            {(info.events || []).map((e, i) => (
                                <div key={i} className="px-3 py-2 text-xs flex items-start gap-2">
                                    <span className="text-[11px] text-slate-400 whitespace-nowrap w-24 shrink-0 tabular-nums" title={full(e.ts)}>{toDate(e.ts)?.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) || '—'}</span>
                                    <Badge tone="slate">{nodes.find(n => n.id === e.node)?.name || e.node}</Badge>
                                    <span className="text-slate-700 min-w-0 break-words">{e.event}</span>
                                </div>
                            ))}
                            {!info.events?.length && <p className="p-4 text-center text-slate-400 italic text-xs">Aucun événement récent</p>}
                        </div>
                    </div>
                </div>
            )}

            <div className="bg-white rounded-lg border border-slate-200">
                <button onClick={() => setHowOpen(!howOpen)} className="w-full px-3 py-2 flex items-center gap-2 text-left">
                    {howOpen ? <ChevronDown size={14} className="text-slate-400" /> : <ChevronRight size={14} className="text-slate-400" />}
                    <Info size={14} className="text-blue-600" />
                    <span className="text-xs font-black text-slate-700 uppercase">Comment ça marche</span>
                </button>
                {howOpen && (
                    <div className="px-4 pb-4 grid sm:grid-cols-2 gap-3 text-xs text-slate-600">
                        <div><p className="font-bold text-slate-800">Synchronisation quasi temps réel</p><p>Chaque modification (clés, utilisateurs, paramètres…) est enregistrée puis transmise en quelques secondes aux autres backends. En cas de modification simultanée, la plus récente l'emporte ; les collisions d'identifiants sont renumérotées côté secours et listées dans « Conflits ».</p></div>
                        <div><p className="font-bold text-slate-800">Base opérationnelle, puis journaux</p><p>Au retour d'un backend, la base opérationnelle est remise à jour en premier (il peut servir aussitôt), puis les journaux (logs proxy, audit) sont rattrapés. Les alertes, rapports et mails planifiés ne sont exécutés que par le leader.</p></div>
                        <div><p className="font-bold text-slate-800">Bascule transparente de la console</p><p>Si le backend principal ne répond plus, la console rejoue la requête sur le secours et continue d'y travailler, sans reconnexion. Elle revient au principal dès qu'il répond (vérification toutes les 30 s).</p></div>
                        <div><p className="font-bold text-slate-800 flex items-center gap-1"><Link2 size={12} />URLs de secours pour les applications</p><p>Chaque réponse de l'API porte l'en-tête <code className="bg-slate-100 px-1 rounded">X-APM-Backends</code> (adresses publiques des backends actifs) et <code className="bg-slate-100 px-1 rounded">GET /api/cluster/endpoints</code> les liste sans authentification : les applications clientes peuvent les mémoriser et essayer l'adresse suivante si la première échoue.</p></div>
                    </div>
                )}
            </div>

            {editing && <NodeEditor node={editing === 'new' ? null : editing} nextPriority={Math.max(0, ...nodes.map(n => n.priority || 0)) + 1}
                onClose={() => setEditing(null)} onSaved={(m) => { setEditing(null); notify(true, m); load(); refreshBackends(); }} />}

            {toast && (
                <div className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] max-w-[92vw] text-xs font-bold px-4 py-2.5 rounded-md shadow-lg flex items-center gap-2 ${toast.ok ? 'bg-slate-900 text-white' : 'bg-rose-600 text-white'}`}>
                    {toast.ok ? <Check size={14} /> : <AlertTriangle size={14} />}{toast.msg}
                </div>
            )}
        </div>
    );
};

/** Fenêtre : plein écran sur smartphone, centrée sur ordinateur. */
const Sheet: React.FC<{ title: string; onClose: () => void; footer: React.ReactNode; children: React.ReactNode }> = ({ title, onClose, footer, children }) => (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-stretch sm:items-center justify-center sm:p-4" onClick={onClose}>
        <div className="bg-white w-full sm:max-w-lg sm:rounded-lg flex flex-col max-h-full sm:max-h-[92vh] shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between shrink-0">
                <h3 className="font-black text-slate-900 truncate">{title}</h3>
                <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-800"><X size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">{children}</div>
            <div className="px-4 py-3 border-t border-slate-100 flex items-center gap-2 flex-wrap justify-end bg-slate-50/60 sm:rounded-b-lg shrink-0">{footer}</div>
        </div>
    </div>
);

const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
    <div>
        <label className="text-[10px] font-black text-slate-500 uppercase">{label}</label>
        <div className="mt-1">{children}</div>
        {hint && <p className="text-[11px] text-slate-400 mt-0.5">{hint}</p>}
    </div>
);
const inputCls = 'w-full text-sm border border-slate-300 rounded px-2.5 py-2 focus:border-blue-500 outline-none';

const NodeEditor: React.FC<{ node: ClusterNode | null; nextPriority: number; onClose: () => void; onSaved: (msg: string) => void }> = ({ node, nextPriority, onClose, onSaved }) => {
    const [f, setF] = useState({
        id: node?.id || '', name: node?.name || '', internal_url: node?.internal_url || '', public_url: node?.public_url || '',
        console_path: node?.console_path || '', priority: String(node?.priority ?? nextPriority), enabled: node ? isOn(node) : true,
    });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

    const save = async () => {
        const id = f.id.trim();
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) return setError('Identifiant : lettres, chiffres, - ou _ (ex. node3)');
        if (!f.name.trim()) return setError('Nom obligatoire');
        if (!/^https?:\/\/\S+$/.test(f.internal_url.trim())) return setError('Adresse interne : http(s)://hôte:port');
        if (f.public_url.trim() && !/^https?:\/\/\S+$/.test(f.public_url.trim())) return setError('Adresse publique : http(s)://…');
        const priority = Number(f.priority);
        if (!Number.isInteger(priority)) return setError('Priorité : nombre entier (la plus basse = principal)');
        const cp = f.console_path.trim().replace(/\/+$/, '');
        setSaving(true); setError(null);
        try {
            await axios.put(`${API}/admin/cluster/nodes/${encodeURIComponent(id)}`, {
                name: f.name.trim(), internal_url: f.internal_url.trim().replace(/\/+$/, ''), public_url: f.public_url.trim().replace(/\/+$/, ''),
                console_path: cp && !cp.startsWith('/') ? '/' + cp : cp, priority, enabled: f.enabled,
            });
            onSaved(node ? `« ${f.name.trim()} » mis à jour` : `Backend « ${f.name.trim()} » ajouté`);
        } catch (e: any) { setError(e.response?.data?.message || e.message); setSaving(false); }
    };

    return (
        <Sheet title={node ? `Backend « ${node.name} »` : 'Ajouter un backend'} onClose={onClose} footer={<>
            {error && <span className="text-xs font-bold text-rose-600 mr-auto">{error}</span>}
            <button onClick={onClose} className="text-xs font-bold text-slate-600 px-3 py-2 rounded hover:bg-slate-100">Annuler</button>
            <button onClick={save} disabled={saving} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 px-4 py-2 rounded flex items-center gap-1.5">{saving && <Loader2 size={12} className="animate-spin" />}{node ? 'Enregistrer' : 'Ajouter'}</button>
        </>}>
            <div className="grid grid-cols-2 gap-3">
                <Field label="Identifiant" hint={node ? 'Non modifiable' : 'NODE_ID du backend'}>
                    <input value={f.id} onChange={set('id')} disabled={!!node} placeholder="node3" className={`${inputCls} font-mono disabled:bg-slate-50 disabled:text-slate-500`} />
                </Field>
                <Field label="Nom"><input value={f.name} onChange={set('name')} placeholder="Secours site B" className={inputCls} /></Field>
            </div>
            <Field label="Adresse interne" hint="Utilisée entre backends pour la réplication (réseau docker ou LAN)">
                <input value={f.internal_url} onChange={set('internal_url')} placeholder="http://backend3:8001" className={`${inputCls} font-mono`} />
            </Field>
            <Field label="Adresse publique" hint="Transmise aux applications clientes (en-tête X-APM-Backends)">
                <input value={f.public_url} onChange={set('public_url')} placeholder="https://apm.exemple.fr/node3" className={`${inputCls} font-mono`} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label="Chemin console" hint="Relais nginx, vide pour /api">
                    <input value={f.console_path} onChange={set('console_path')} placeholder="/node3" className={`${inputCls} font-mono`} />
                </Field>
                <Field label="Priorité" hint="La plus basse = principal">
                    <input type="number" value={f.priority} onChange={set('priority')} className={`${inputCls} tabular-nums`} />
                </Field>
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={f.enabled} onChange={e => setF({ ...f, enabled: e.target.checked })} className="mt-0.5" />
                <span><b>Actif</b><br /><span className="text-slate-500">Un backend inactif ne reçoit plus de données et n'est plus proposé comme secours.</span></span>
            </label>
        </Sheet>
    );
};

export default ClusterPage;
