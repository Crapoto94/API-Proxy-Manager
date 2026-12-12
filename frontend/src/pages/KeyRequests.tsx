import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { Inbox, Plus, Loader2, X, Check, Copy, KeyRound, AlertTriangle, Ban, FileText } from 'lucide-react';
import { API_BASE_URL } from '../config';

const API = `${API_BASE_URL}/api`;
type Perm = { id: string; label: string; service: string; access: 'read' | 'write' };
type Req = {
    id: number; source?: string; app_url?: string; requested_by: string; name: string; description?: string; owner: string; owner_email: string; tech_contact?: string; tech_email?: string;
    environment: string; rights: string[]; nova_note?: string; justification: string; status: 'pending' | 'approved' | 'rejected' | 'cancelled';
    decided_by?: string; decided_at?: string; decision_note?: string; app_id?: number; key_retrieved_at?: string; created_at: string; key_ready: boolean;
};
const STATUS: Record<string, [string, string]> = {
    pending: ['En attente', 'bg-amber-50 text-amber-800'], approved: ['Accordée', 'bg-emerald-50 text-emerald-700'],
    rejected: ['Refusée', 'bg-rose-50 text-rose-700'], cancelled: ['Annulée', 'bg-slate-100 text-slate-500'],
};
const d = (v?: string) => v ? new Date(v.replace(' ', 'T') + (v.length <= 19 ? 'Z' : '')).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const inp = 'mt-1 w-full text-sm border border-slate-300 rounded px-3 py-2 focus:border-blue-500 outline-none';

/** Cases à cocher des fonctions, groupées par service. */
const RightsPicker: React.FC<{ perms: Perm[]; value: string[]; onChange: (v: string[]) => void }> = ({ perms, value, onChange }) => {
    const groups = useMemo(() => perms.reduce((m: Record<string, Perm[]>, p) => { (m[p.service] = m[p.service] || []).push(p); return m; }, {}), [perms]);
    return (
        <div className="space-y-2">
            {Object.entries(groups).map(([g, list]) => (
                <div key={g}>
                    <p className="text-[10px] font-black text-slate-400 uppercase mb-1">{g}</p>
                    <div className="grid sm:grid-cols-2 gap-1">
                        {list.map(p => (
                            <label key={p.id} className={`flex items-start gap-2 text-xs px-2 py-1.5 rounded border cursor-pointer ${value.includes(p.id) ? 'border-blue-300 bg-blue-50' : 'border-slate-200 hover:bg-slate-50'}`}>
                                <input type="checkbox" className="mt-0.5" checked={value.includes(p.id)} onChange={() => onChange(value.includes(p.id) ? value.filter(x => x !== p.id) : [...value, p.id])} />
                                <span className="flex-1">{p.label}</span>
                                <span className={`text-[9px] font-black px-1 rounded ${p.access === 'write' ? 'bg-orange-50 text-orange-800' : 'bg-blue-50 text-blue-800'}`}>{p.access === 'write' ? 'ÉCRIT.' : 'LECT.'}</span>
                            </label>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
};

const Sheet: React.FC<{ title: string; onClose: () => void; footer: React.ReactNode; children: React.ReactNode }> = ({ title, onClose, footer, children }) => (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-stretch sm:items-center justify-center sm:p-4" onClick={onClose}>
        <div className="bg-white w-full sm:max-w-2xl sm:rounded-lg flex flex-col max-h-full sm:max-h-[92vh] shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between shrink-0">
                <h3 className="font-black text-slate-900 truncate">{title}</h3>
                <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-800"><X size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">{children}</div>
            <div className="px-4 py-3 border-t border-slate-100 flex items-center gap-2 flex-wrap justify-end bg-slate-50/60 sm:rounded-b-lg shrink-0">{footer}</div>
        </div>
    </div>
);

const KeyRequests: React.FC<{ isAdmin: boolean }> = ({ isAdmin }) => {
    const [tab, setTab] = useState<'mine' | 'admin'>(isAdmin ? 'admin' : 'mine');
    const [perms, setPerms] = useState<Perm[]>([]);
    const [mine, setMine] = useState<Req[]>([]);
    const [all, setAll] = useState<Req[]>([]);
    const [loading, setLoading] = useState(true);
    const [creating, setCreating] = useState(false);
    const [deciding, setDeciding] = useState<Req | null>(null);
    const [revealed, setRevealed] = useState<{ name: string; key: string } | null>(null);
    const [toast, setToast] = useState<string | null>(null);

    const notify = (m: string) => { setToast(m); setTimeout(() => setToast(null), 4000); };
    const load = async () => {
        try {
            const [p, m, a] = await Promise.all([
                axios.get(`${API}/key-requests/permissions`), axios.get(`${API}/key-requests/mine`),
                isAdmin ? axios.get(`${API}/admin/key-requests`) : Promise.resolve({ data: [] }),
            ]);
            setPerms(p.data); setMine(m.data); setAll(a.data);
        } catch (e: any) { notify(e.response?.data?.message || e.message); }
        finally { setLoading(false); }
    };
    useEffect(() => { load(); }, []);

    const retrieve = async (r: Req) => {
        if (!window.confirm(`Afficher la clé « ${r.name} » ?\nElle ne sera affichée qu'une seule fois : copiez-la aussitôt dans l'application.`)) return;
        try { const res = await axios.post(`${API}/key-requests/${r.id}/retrieve`); setRevealed({ name: r.name, key: res.data.api_key }); load(); }
        catch (e: any) { notify(e.response?.data?.message || e.message); }
    };
    const cancel = async (r: Req) => {
        if (!window.confirm(`Annuler la demande « ${r.name} » ?`)) return;
        try { await axios.delete(`${API}/key-requests/${r.id}`); notify('Demande annulée'); load(); } catch (e: any) { notify(e.response?.data?.message || e.message); }
    };

    if (loading) return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-blue-600" size={28} /></div>;
    const pendingCount = all.filter(r => r.status === 'pending').length;
    const rows = tab === 'admin' ? all : mine;
    const label = (id: string) => perms.find(p => p.id === id)?.label || id;

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <div className="flex items-end justify-between gap-3 flex-wrap">
                <div>
                    <h2 className="text-xl sm:text-2xl font-black text-slate-900 flex items-center gap-2"><Inbox className="text-blue-600" /> Demandes de clés</h2>
                    <p className="text-slate-500 text-sm font-medium">Demandez une clé API pour une application ; un administrateur l'accorde ou la refuse.</p>
                </div>
                <button onClick={() => setCreating(true)} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 px-3 py-2 rounded-md flex items-center gap-1.5"><Plus size={14} /> Nouvelle demande</button>
            </div>

            {isAdmin && (
                <div className="flex border-b border-slate-200 gap-1">
                    {([['admin', `À traiter`, pendingCount], ['mine', 'Mes demandes', mine.length]] as const).map(([v, l, n]) => (
                        <button key={v} onClick={() => setTab(v)} className={`px-3 py-2 text-sm font-bold border-b-2 -mb-px flex items-center gap-1.5 ${tab === v ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
                            {l}{n > 0 && <span className={`text-[10px] font-black px-1.5 rounded ${v === 'admin' ? 'bg-amber-100 text-amber-800' : 'text-slate-400'}`}>{n}</span>}
                        </button>
                    ))}
                </div>
            )}

            <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
                {rows.length === 0 && <p className="p-6 text-center text-slate-400 italic text-xs">{tab === 'admin' ? 'Aucune demande.' : 'Vous n\'avez fait aucune demande.'}</p>}
                {rows.map(r => (
                    <div key={r.id} className={`px-3 sm:px-4 py-3 ${r.status === 'cancelled' || r.status === 'rejected' ? 'opacity-70' : ''}`}>
                        <div className="flex items-start gap-2 flex-wrap">
                            <div className="flex-1 min-w-[200px]">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <b className="text-sm text-slate-900">{r.name}</b>
                                    <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${STATUS[r.status][1]}`}>{STATUS[r.status][0]}</span>
                                    {r.environment === 'test' && <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-amber-50 text-amber-800">TEST</span>}
                                </div>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                    {tab === 'admin' && <>par <b>{r.requested_by}</b>{r.source === 'application' && <span className="ml-1 px-1.5 py-0.5 rounded bg-violet-100 text-violet-700 text-[10px] font-bold">guichet automatique</span>} · </>}le {d(r.created_at)} · responsable {r.owner} &lt;{r.owner_email}&gt;
                                </p>
                            </div>
                            <div className="flex items-center gap-1.5">
                                {tab === 'admin' && r.status === 'pending' && <button onClick={() => setDeciding(r)} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 px-3 py-1.5 rounded">Traiter</button>}
                                {tab === 'admin' && r.app_id && <Link to={`/apps/${r.app_id}/fiche`} className="p-1.5 text-slate-500 hover:text-blue-700 rounded" title="Fiche de la clé"><FileText size={15} /></Link>}
                                {tab === 'mine' && r.status === 'pending' && <button onClick={() => cancel(r)} className="text-xs font-bold text-slate-600 border border-slate-300 hover:bg-slate-50 px-2.5 py-1.5 rounded">Annuler</button>}
                                {tab === 'mine' && r.status === 'approved' && r.key_ready && <button onClick={() => retrieve(r)} className="text-xs font-black text-white bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 rounded flex items-center gap-1"><KeyRound size={13} /> Récupérer la clé</button>}
                            </div>
                        </div>
                        <p className="text-xs text-slate-700 mt-1.5"><span className="text-slate-400">Justification : </span>{r.justification}</p>
                        <div className="flex flex-wrap gap-1 mt-1.5">
                            {r.rights.map(id => <span key={id} className="text-[10px] font-bold bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded">{label(id)}</span>)}
                            {r.nova_note && <span className="text-[10px] font-bold bg-violet-50 text-violet-800 px-1.5 py-0.5 rounded">Nova : {r.nova_note}</span>}
                        </div>
                        {r.status !== 'pending' && r.decided_by && (
                            <p className="text-[11px] text-slate-500 mt-1.5">
                                {STATUS[r.status][0]} par {r.decided_by} le {d(r.decided_at)}{r.decision_note ? ` — ${r.decision_note}` : ''}
                                {r.status === 'approved' && (r.key_retrieved_at ? ` · clé récupérée le ${d(r.key_retrieved_at)}` : r.key_ready ? ' · clé pas encore récupérée' : ' · clé expirée (non récupérée sous 14 jours)')}
                            </p>
                        )}
                    </div>
                ))}
            </div>

            {creating && <RequestForm perms={perms} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); setTab('mine'); notify('Demande envoyée aux administrateurs'); load(); }} />}
            {deciding && <DecisionForm req={deciding} perms={perms} onClose={() => setDeciding(null)} onDone={(m) => { setDeciding(null); notify(m); load(); }} />}

            {revealed && (
                <Sheet title={`Clé « ${revealed.name} »`} onClose={() => setRevealed(null)} footer={<button onClick={() => setRevealed(null)} className="text-xs font-black text-white bg-blue-600 px-4 py-2 rounded">J'ai copié la clé</button>}>
                    <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-3 py-2 flex gap-2"><AlertTriangle size={14} className="shrink-0 mt-0.5" />Cette clé ne sera plus jamais affichée. Copiez-la maintenant dans la configuration de l'application (en-tête <code>X-API-KEY</code>).</p>
                    <div className="flex gap-2">
                        <code className="flex-1 text-xs bg-slate-900 text-emerald-300 px-3 py-2.5 rounded break-all select-all">{revealed.key}</code>
                        <button onClick={() => { navigator.clipboard?.writeText(revealed.key); notify('Clé copiée'); }} className="px-3 bg-slate-100 hover:bg-slate-200 rounded" title="Copier"><Copy size={15} /></button>
                    </div>
                </Sheet>
            )}

            {toast && <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] max-w-[92vw] text-xs font-bold px-4 py-2.5 rounded-md shadow-lg bg-slate-900 text-white">{toast}</div>}
        </div>
    );
};

const RequestForm: React.FC<{ perms: Perm[]; onClose: () => void; onSaved: () => void }> = ({ perms, onClose, onSaved }) => {
    const [f, setF] = useState({ name: '', description: '', owner: '', owner_email: '', tech_contact: '', tech_email: '', environment: 'live', justification: '', nova_note: '' });
    const [rights, setRights] = useState<string[]>([]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
    const save = async () => {
        setSaving(true); setError(null);
        try { await axios.post(`${API}/key-requests`, { ...f, rights }); onSaved(); }
        catch (e: any) { setError(e.response?.data?.message || e.message); setSaving(false); }
    };
    return (
        <Sheet title="Nouvelle demande de clé" onClose={onClose} footer={<>
            {error && <span className="text-xs font-bold text-rose-600 mr-auto">{error}</span>}
            <button onClick={onClose} className="text-xs font-bold text-slate-600 px-3 py-2 rounded hover:bg-slate-100">Annuler</button>
            <button onClick={save} disabled={saving} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 px-4 py-2 rounded flex items-center gap-1.5">{saving && <Loader2 size={12} className="animate-spin" />}Envoyer la demande</button>
        </>}>
            <div className="grid sm:grid-cols-2 gap-3">
                <div><label className="text-[10px] font-black text-slate-500 uppercase">Application *</label><input value={f.name} onChange={set('name')} className={inp} placeholder="ex. Portail famille" /></div>
                <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase">Environnement</label>
                    <div className="mt-1 grid grid-cols-2 border border-slate-200 rounded overflow-hidden">
                        {([['live', 'Production'], ['test', 'Test (30 jours)']] as const).map(([v, l]) => <button key={v} type="button" onClick={() => setF({ ...f, environment: v })} className={`py-2 text-xs font-bold ${f.environment === v ? 'bg-slate-800 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>{l}</button>)}
                    </div>
                </div>
            </div>
            <div><label className="text-[10px] font-black text-slate-500 uppercase">Description</label><input value={f.description} onChange={set('description')} className={inp} placeholder="À quoi sert l'application" /></div>
            <div className="grid sm:grid-cols-2 gap-3">
                <div><label className="text-[10px] font-black text-slate-500 uppercase">Responsable *</label><input value={f.owner} onChange={set('owner')} className={inp} placeholder="Service ou personne" /></div>
                <div><label className="text-[10px] font-black text-slate-500 uppercase">Mail du responsable *</label><input type="email" value={f.owner_email} onChange={set('owner_email')} className={inp} /></div>
                <div><label className="text-[10px] font-black text-slate-500 uppercase">Contact technique</label><input value={f.tech_contact} onChange={set('tech_contact')} className={inp} placeholder="Prestataire, développeur" /></div>
                <div><label className="text-[10px] font-black text-slate-500 uppercase">Mail technique</label><input type="email" value={f.tech_email} onChange={set('tech_email')} className={inp} /></div>
            </div>
            <div><label className="text-[10px] font-black text-slate-500 uppercase">Justification *</label><textarea value={f.justification} onChange={set('justification')} rows={3} className={inp} placeholder="Pourquoi l'application a besoin de ces accès" /></div>
            <div>
                <label className="text-[10px] font-black text-slate-500 uppercase">Fonctions souhaitées *</label>
                <p className="text-[11px] text-slate-500 mb-2">Ne cochez que le nécessaire : l'administrateur peut ajuster.</p>
                <RightsPicker perms={perms} value={rights} onChange={setRights} />
            </div>
            <div><label className="text-[10px] font-black text-slate-500 uppercase">Accès aux API Nova (Oracle)</label><textarea value={f.nova_note} onChange={set('nova_note')} rows={2} className={inp} placeholder="ex. lecture des commandes Sedit Finances" /></div>
        </Sheet>
    );
};

const DecisionForm: React.FC<{ req: Req; perms: Perm[]; onClose: () => void; onDone: (m: string) => void }> = ({ req, perms, onClose, onDone }) => {
    const [rights, setRights] = useState<string[]>(req.rights);
    const [env, setEnv] = useState(req.environment);
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const decide = async (approve: boolean) => {
        if (!approve && !note.trim()) return setError('Indiquez le motif du refus');
        setBusy(true); setError(null);
        try {
            if (approve) await axios.post(`${API}/admin/key-requests/${req.id}/approve`, { rights, environment: env, note });
            else await axios.post(`${API}/admin/key-requests/${req.id}/reject`, { note });
            onDone(approve ? `Clé « ${req.name} » créée : le demandeur la récupérera dans la console` : 'Demande refusée');
        } catch (e: any) { setError(e.response?.data?.message || e.message); setBusy(false); }
    };
    const writes = rights.filter(r => perms.find(p => p.id === r)?.access === 'write').length;
    return (
        <Sheet title={`Demande « ${req.name} »`} onClose={onClose} footer={<>
            {error && <span className="text-xs font-bold text-rose-600 mr-auto">{error}</span>}
            <button onClick={() => decide(false)} disabled={busy} className="text-xs font-bold text-rose-700 border border-rose-300 hover:bg-rose-50 px-3 py-2 rounded flex items-center gap-1"><Ban size={12} />Refuser</button>
            <button onClick={() => decide(true)} disabled={busy || !rights.length} className="text-xs font-black text-white bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 px-4 py-2 rounded flex items-center gap-1.5">{busy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}Accorder et créer la clé</button>
        </>}>
            <div className="text-xs space-y-1 text-slate-700">
                <p><span className="text-slate-400">Demandée par</span> <b>{req.requested_by}</b> le {d(req.created_at)}</p>
                <p><span className="text-slate-400">Responsable</span> {req.owner} &lt;{req.owner_email}&gt;{req.tech_contact ? ` · technique : ${req.tech_contact}${req.tech_email ? ` <${req.tech_email}>` : ''}` : ''}</p>
                {req.description && <p><span className="text-slate-400">Description</span> {req.description}</p>}
                <p><span className="text-slate-400">Justification</span> {req.justification}</p>
                {req.nova_note && <p className="text-violet-800"><span className="text-slate-400">Accès Nova souhaité</span> {req.nova_note} <span className="text-slate-400">(à régler ensuite dans l'éditeur de la clé)</span></p>}
            </div>
            <div>
                <label className="text-[10px] font-black text-slate-500 uppercase">Environnement</label>
                <div className="mt-1 inline-grid grid-cols-2 border border-slate-200 rounded overflow-hidden">
                    {([['live', 'Production'], ['test', 'Test (30 jours)']] as const).map(([v, l]) => <button key={v} type="button" onClick={() => setEnv(v)} className={`px-4 py-1.5 text-xs font-bold ${env === v ? 'bg-slate-800 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>{l}</button>)}
                </div>
            </div>
            <div>
                <label className="text-[10px] font-black text-slate-500 uppercase">Fonctions accordées ({rights.length}{writes ? `, dont ${writes} en écriture` : ''})</label>
                <div className="mt-1"><RightsPicker perms={perms} value={rights} onChange={setRights} /></div>
            </div>
            <div><label className="text-[10px] font-black text-slate-500 uppercase">Message au demandeur (obligatoire en cas de refus)</label><textarea value={note} onChange={e => setNote(e.target.value)} rows={2} className={inp} /></div>
        </Sheet>
    );
};

export default KeyRequests;
