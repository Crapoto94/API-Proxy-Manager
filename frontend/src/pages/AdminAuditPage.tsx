import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { History, Loader2, Search } from 'lucide-react';
import { API_BASE_URL } from '../config';

const API = `${API_BASE_URL}/api/admin/audit`;

/** Journal des actions d'administration : qui a fait quoi dans la console. */
const AdminAuditPage: React.FC = () => {
    const [f, setF] = useState({ actor: '', q: '', from: '', to: '' });
    const [offset, setOffset] = useState(0);
    const [d, setD] = useState<any>(null);
    const load = () => {
        setD(null);
        const params: any = { limit: 100, offset };
        for (const [k, v] of Object.entries(f)) if (v) params[k] = v;
        axios.get(API, { params }).then(r => setD(r.data)).catch(() => setD({ data: [], total: 0, actors: [] }));
    };
    useEffect(() => { load(); }, [offset]);
    const set = (k: string, v: string) => setF({ ...f, [k]: v });

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <div>
                <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><History className="text-blue-600" /> Journal d'administration</h2>
                <p className="text-slate-500 text-sm font-medium">Toutes les modifications faites depuis la console (clés, droits, paramètres, utilisateurs, double authentification). Mots de passe et secrets jamais enregistrés.</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg">
                <div className="px-3 py-2 border-b border-slate-100 flex flex-wrap gap-2 items-center text-xs">
                    <select value={f.actor} onChange={e => set('actor', e.target.value)} className="border border-slate-200 rounded px-2 py-1"><option value="">Tous les comptes</option>{(d?.actors || []).map((a: string) => <option key={a}>{a}</option>)}</select>
                    <div className="relative"><Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" /><input placeholder="Action, cible, route…" value={f.q} onChange={e => set('q', e.target.value)} className="border border-slate-200 rounded pl-6 pr-2 py-1 w-56" /></div>
                    <input type="date" value={f.from} onChange={e => set('from', e.target.value)} className="border border-slate-200 rounded px-2 py-1" />
                    <input type="date" value={f.to} onChange={e => set('to', e.target.value)} className="border border-slate-200 rounded px-2 py-1" />
                    <button onClick={() => { setOffset(0); load(); }} className="font-black text-white bg-blue-600 px-3 py-1 rounded">Filtrer</button>
                    {d && <span className="ml-auto text-[10px] font-bold text-slate-400">{d.total} entrée(s)</span>}
                </div>
                {!d ? <div className="p-4"><Loader2 className="animate-spin text-blue-600" /></div> : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                            <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60"><tr><th className="text-left px-3 py-2">Date</th><th className="text-left px-2">Compte</th><th className="text-left px-2">Action</th><th className="text-left px-2">Cible / route</th><th className="px-2">Résultat</th><th className="text-left px-2">Détail</th><th className="text-left px-3">IP</th></tr></thead>
                            <tbody>
                                {d.data.map((a: any) => (
                                    <tr key={a.id} className="border-t border-slate-50 align-top">
                                        <td className="px-3 py-1.5 whitespace-nowrap text-slate-500">{new Date(String(a.ts).replace(' ', 'T') + 'Z').toLocaleString('fr-FR')}</td>
                                        <td className="px-2 font-bold text-slate-800">{a.actor}</td>
                                        <td className="px-2 text-slate-800">{a.action}</td>
                                        <td className="px-2 text-slate-600 max-w-[260px] break-all">{a.target || <span className="font-mono text-[10px]">{a.method} {a.path}</span>}</td>
                                        <td className="px-2 text-center">{a.status != null && <span className={`font-black px-1.5 py-0.5 rounded ${a.status >= 400 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>{a.status}</span>}</td>
                                        <td className="px-2 font-mono text-[10px] text-slate-500 max-w-[340px] break-all">{a.details}</td>
                                        <td className="px-3 text-slate-400 font-mono text-[10px]">{a.ip}</td>
                                    </tr>
                                ))}
                                {d.data.length === 0 && <tr><td colSpan={7} className="p-4 text-center text-slate-400 italic">Aucune entrée</td></tr>}
                            </tbody>
                        </table>
                    </div>
                )}
                <div className="px-3 py-2 border-t border-slate-100 flex justify-end gap-2 text-xs">
                    <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))} className="px-2 py-1 border rounded disabled:opacity-40">Précédent</button>
                    <button disabled={!d || offset + 100 >= d.total} onClick={() => setOffset(offset + 100)} className="px-2 py-1 border rounded disabled:opacity-40">Suivant</button>
                </div>
            </div>
        </div>
    );
};

export default AdminAuditPage;
