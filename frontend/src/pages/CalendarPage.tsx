import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { CalendarDays, ChevronLeft, ChevronRight, Loader2, RefreshCw, Plus, Trash2, Clock, X } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { Panel } from '../components/Charts';

const API = `${API_BASE_URL}/api/admin/calendar`;
const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtDay = (s: string) => new Date(s + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

const CalendarPage: React.FC = () => {
    const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
    const [data, setData] = useState<any>(null);
    const [syncing, setSyncing] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [hours, setHours] = useState<Record<string, string[][]> | null>(null);
    const [form, setForm] = useState({ start_date: '', end_date: '', label: '', reduced: false, from: '08:30', to: '12:00' });

    const load = async () => {
        // Grille : du lundi précédant le 1er au dimanche de la 6e semaine
        const first = new Date(month); const offset = (first.getDay() + 6) % 7;
        const start = new Date(first); start.setDate(first.getDate() - offset);
        const end = new Date(start); end.setDate(start.getDate() + 41);
        const r = await axios.get(API, { params: { from: ymd(start), to: ymd(end) } });
        setData(r.data);
        setHours(prev => prev || r.data.settings.opening_hours);
    };
    useEffect(() => { load(); }, [month]);

    const sync = async () => {
        setSyncing(true);
        try { const r = await axios.post(`${API}/sync`); setNotice(`Synchronisation : ${r.data.status}`); load(); }
        catch (e: any) { setNotice(e.response?.data?.error || e.message); } finally { setSyncing(false); }
    };
    const saveHours = async () => {
        await axios.put(`${API}/settings`, { academie: data.settings.academie, zone: data.settings.zone, opening_hours: hours });
        setNotice("Horaires d'ouverture enregistrés."); load();
    };
    const addClosure = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            await axios.post(`${API}/closures`, { start_date: form.start_date, end_date: form.end_date || form.start_date, label: form.label, hours: form.reduced ? [[form.from, form.to]] : null });
            setForm({ ...form, start_date: '', end_date: '', label: '' }); load();
        } catch (er: any) { setNotice(er.response?.data?.error || er.message); }
    };
    const delClosure = async (c: any) => {
        if (!window.confirm(`Supprimer « ${c.label} » (${fmtDay(c.start_date)}) ?`)) return;
        await axios.delete(`${API}/closures/${c.id}`); load();
    };

    if (!data || !hours) return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-blue-600" size={32} /></div>;
    const todayStr = ymd(new Date());

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <div className="flex items-end justify-between gap-3 flex-wrap">
                <div>
                    <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><CalendarDays className="text-blue-600" /> Calendrier & fermetures</h2>
                    <p className="text-slate-500 text-sm font-medium">Jours fériés et vacances scolaires récupérés automatiquement (État, Éducation nationale), fermetures de la mairie saisies ici. Exposé aux applications par <code className="font-mono text-xs">/api/v1/calendar/…</code></p>
                </div>
                <button onClick={sync} disabled={syncing} className="text-xs font-bold text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-md flex items-center gap-1.5"><RefreshCw size={14} className={syncing ? 'animate-spin' : ''} /> Synchroniser maintenant</button>
            </div>
            <p className="text-[11px] text-slate-500">
                {data.counts.h} jours fériés et {data.counts.s} périodes de vacances ({data.settings.academie}, {data.settings.zone}) en base · dernière synchronisation : {data.settings.last_sync ? new Date(data.settings.last_sync.replace(' ', 'T') + 'Z').toLocaleString('fr-FR') : 'jamais'} {data.settings.last_sync_status ? `(${data.settings.last_sync_status})` : ''}
            </p>
            {notice && <div className="text-xs font-bold text-blue-800 bg-blue-50 border border-blue-200 px-3 py-2 rounded-md flex justify-between">{notice}<button onClick={() => setNotice(null)}><X size={14} /></button></div>}

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                <Panel className="xl:col-span-2" title={<span className="flex items-center gap-2">
                    <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} className="p-0.5 hover:bg-slate-200 rounded"><ChevronLeft size={16} /></button>
                    <span className="w-36 text-center capitalize">{MONTHS[month.getMonth()]} {month.getFullYear()}</span>
                    <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} className="p-0.5 hover:bg-slate-200 rounded"><ChevronRight size={16} /></button>
                </span>} actions={
                    <div className="flex flex-wrap gap-2 text-[10px] font-bold text-slate-500">
                        <span><span className="inline-block w-2.5 h-2.5 bg-emerald-100 border border-emerald-300 mr-1" />ouvert</span>
                        <span><span className="inline-block w-2.5 h-2.5 bg-slate-100 border border-slate-300 mr-1" />fermé</span>
                        <span><span className="inline-block w-2.5 h-2.5 bg-rose-100 border border-rose-300 mr-1" />férié / fermeture</span>
                        <span><span className="inline-block w-2.5 h-1 bg-violet-400 mr-1 align-middle" />vacances scolaires</span>
                    </div>
                }>
                    <div className="grid grid-cols-7 gap-1 text-[10px] font-black text-slate-400 uppercase mb-1">{WEEKDAYS.map(w => <div key={w} className="text-center">{w.slice(0, 3)}</div>)}</div>
                    <div className="grid grid-cols-7 gap-1">
                        {data.days.map((d: any) => {
                            const inMonth = new Date(d.date + 'T12:00:00').getMonth() === month.getMonth();
                            const special = d.public_holiday || (d.closure && !d.closure.reduced_hours);
                            const bg = special ? 'bg-rose-50 border-rose-200' : d.open ? 'bg-emerald-50 border-emerald-200' : 'bg-slate-50 border-slate-200';
                            return (
                                <div key={d.date} title={d.reasons.join('\n') || d.hours.map((h: any) => `${h.from}–${h.to}`).join(', ')}
                                    className={`border rounded min-h-[64px] p-1 text-[10px] relative ${bg} ${inMonth ? '' : 'opacity-40'} ${d.date === todayStr ? 'ring-2 ring-blue-500' : ''}`}>
                                    <div className="flex justify-between"><span className="font-black text-slate-700">{Number(d.date.slice(8))}</span>{d.open && <span className="text-emerald-700">{d.hours.map((h: any) => `${h.from}-${h.to}`).join(' ')}</span>}</div>
                                    {d.public_holiday && <p className="font-bold text-rose-700 leading-tight">{d.public_holiday}</p>}
                                    {d.closure && <p className={`font-bold leading-tight ${d.closure.reduced_hours ? 'text-amber-700' : 'text-rose-700'}`}>{d.closure.label}</p>}
                                    {d.school_holiday && <div className="absolute bottom-0 left-0 right-0 h-1 bg-violet-400 rounded-b" title={d.school_holiday.label} />}
                                </div>
                            );
                        })}
                    </div>
                </Panel>

                <div className="space-y-4">
                    <Panel title="Ajouter une fermeture" icon={Plus}>
                        <form onSubmit={addClosure} className="space-y-2 text-xs">
                            <input required placeholder="Motif (ex. Pont de l'Ascension)" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} className="w-full border border-slate-300 rounded px-2 py-1.5" />
                            <div className="flex gap-2 items-center">
                                <label className="flex-1">Du <input required type="date" value={form.start_date} onChange={e => setForm({ ...form, start_date: e.target.value })} className="w-full border border-slate-300 rounded px-2 py-1" /></label>
                                <label className="flex-1">Au <input type="date" value={form.end_date} min={form.start_date} onChange={e => setForm({ ...form, end_date: e.target.value })} className="w-full border border-slate-300 rounded px-2 py-1" /></label>
                            </div>
                            <label className="flex items-center gap-1.5"><input type="checkbox" checked={form.reduced} onChange={e => setForm({ ...form, reduced: e.target.checked })} /> Ouverture réduite (pas une fermeture complète)</label>
                            {form.reduced && (
                                <div className="flex gap-2 items-center"><Clock size={12} /> de <input type="time" value={form.from} onChange={e => setForm({ ...form, from: e.target.value })} className="border rounded px-1" /> à <input type="time" value={form.to} onChange={e => setForm({ ...form, to: e.target.value })} className="border rounded px-1" /></div>
                            )}
                            <button className="w-full font-black text-white bg-blue-600 hover:bg-blue-700 rounded py-1.5">Ajouter</button>
                        </form>
                    </Panel>

                    <Panel title="Fermetures saisies" icon={CalendarDays} bodyClassName="">
                        <div className="max-h-[260px] overflow-y-auto divide-y divide-slate-100">
                            {data.closures.length === 0 && <p className="p-3 text-xs text-slate-400 italic">Aucune fermeture saisie.</p>}
                            {data.closures.map((c: any) => (
                                <div key={c.id} className="px-3 py-1.5 flex items-center gap-2 text-xs">
                                    <div className="flex-1">
                                        <p className="font-bold text-slate-800">{c.label}</p>
                                        <p className="text-[10px] text-slate-500">{fmtDay(c.start_date)}{c.end_date !== c.start_date ? ` → ${fmtDay(c.end_date)}` : ''}{c.hours ? ` · ouvert ${c.hours.map((h: string[]) => h.join('–')).join(', ')}` : ' · fermé'}</p>
                                    </div>
                                    <button onClick={() => delClosure(c)} className="p-1 text-slate-400 hover:text-rose-700"><Trash2 size={13} /></button>
                                </div>
                            ))}
                        </div>
                    </Panel>
                </div>
            </div>

            <Panel title="Horaires d'ouverture habituels de la mairie" icon={Clock}>
                <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-2 text-xs">
                    {WEEKDAYS.map(wd => {
                        const slots = hours[wd] || [];
                        const set = (v: string[][]) => setHours({ ...hours, [wd]: v });
                        return (
                            <div key={wd} className="border border-slate-200 rounded p-2">
                                <p className="font-black text-slate-700 capitalize mb-1">{wd}</p>
                                {slots.length === 0 && <p className="text-slate-400 italic">fermé</p>}
                                {slots.map((s, i) => (
                                    <div key={i} className="flex items-center gap-1 mb-1">
                                        <input type="time" value={s[0]} onChange={e => set(slots.map((x, j) => j === i ? [e.target.value, x[1]] : x))} className="border rounded px-1 w-[72px]" />
                                        <input type="time" value={s[1]} onChange={e => set(slots.map((x, j) => j === i ? [x[0], e.target.value] : x))} className="border rounded px-1 w-[72px]" />
                                        <button onClick={() => set(slots.filter((_, j) => j !== i))} className="text-slate-400 hover:text-rose-600"><X size={12} /></button>
                                    </div>
                                ))}
                                <button onClick={() => set([...slots, ['08:30', '12:00']])} className="text-[10px] font-bold text-blue-700">+ plage</button>
                            </div>
                        );
                    })}
                </div>
                <div className="flex justify-end mt-2"><button onClick={saveHours} className="text-xs font-black text-white bg-blue-600 px-4 py-1.5 rounded">Enregistrer les horaires</button></div>
            </Panel>

            <Panel title="Utilisation par les applications" icon={CalendarDays}>
                <div className="text-xs text-slate-700 space-y-1 font-mono">
                    <p><span className="text-slate-400">GET</span> /api/v1/calendar/day?date=2026-12-24 <span className="text-slate-400 font-sans">→ ouverte ? horaires, férié, vacances, fermeture, raisons</span></p>
                    <p><span className="text-slate-400">GET</span> /api/v1/calendar/range?from=2026-12-01&amp;to=2026-12-31</p>
                    <p><span className="text-slate-400">GET</span> /api/v1/calendar/next-open?date=2026-12-25</p>
                    <p><span className="text-slate-400">GET</span> /api/v1/calendar/holidays?year=2027 · /school-holidays?from=…&amp;to=… · /closures?from=…&amp;to=…</p>
                    <p className="font-sans text-slate-500">En-tête <code>X-API-KEY</code>, permission « Calendrier » (lecture) sur la clé.</p>
                </div>
            </Panel>
        </div>
    );
};

export default CalendarPage;
