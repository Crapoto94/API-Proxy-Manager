import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Printer, Loader2, KeyRound, ShieldAlert } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { BarChart, fmtNum } from '../components/Charts';

const API = `${API_BASE_URL}/api`;
const d = (v?: string | null, time = false) => {
    if (!v) return '—';
    const x = new Date(v.replace(' ', 'T') + (v.length <= 19 ? 'Z' : ''));
    return time ? x.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : x.toLocaleDateString('fr-FR');
};
const list = (v?: string | null) => (v || '').split(/[\s,;]+/).filter(Boolean);

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <div className="grid grid-cols-[130px_1fr] sm:grid-cols-[170px_1fr] gap-2 py-1 border-b border-slate-100 text-xs">
        <span className="text-slate-500">{label}</span><span className="text-slate-900 font-medium break-words">{children}</span>
    </div>
);
const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
    <section className="break-inside-avoid">
        <h3 className="text-[11px] font-black uppercase tracking-wider text-blue-800 border-b-2 border-blue-100 pb-1 mb-1.5 mt-5">{title}</h3>
        {children}
    </section>
);

/** Fiche descriptive d'une clé API, imprimable (Ctrl+P ou bouton). */
const KeySheet: React.FC = () => {
    const { id } = useParams();
    const [s, setS] = useState<any>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => { axios.get(`${API}/admin/external/apps/${id}/sheet`).then(r => setS(r.data)).catch(e => setError(e.response?.data?.message || e.message)); }, [id]);

    if (error) return <p className="p-6 text-rose-600 font-bold text-sm">{error}</p>;
    if (!s) return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-blue-600" size={28} /></div>;
    const a = s.app, u = s.usage;
    const days: string[] = Array.from({ length: 30 }, (_, i) => { const x = new Date(); x.setUTCDate(x.getUTCDate() - 29 + i); return x.toISOString().slice(0, 10); });
    const byDay = Object.fromEntries(u.daily.map((r: any) => [r.d, r]));
    const ips = list(a.allowed_ips), nums = list(a.sms_allowed_numbers);

    return (
        <div className="max-w-4xl mx-auto print:max-w-none">
            <div className="flex items-center gap-2 mb-3 print:hidden flex-wrap">
                <Link to="/apps" className="text-xs font-bold text-slate-600 hover:text-blue-700 flex items-center gap-1"><ArrowLeft size={14} /> Clés API</Link>
                <button onClick={() => window.print()} className="ml-auto text-xs font-black text-white bg-blue-600 hover:bg-blue-700 px-3 py-2 rounded-md flex items-center gap-1.5"><Printer size={14} /> Imprimer / PDF</button>
            </div>

            <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-8 print:border-0 print:p-0">
                <div className="flex items-start gap-3 flex-wrap">
                    <KeyRound className="text-blue-600 mt-1" />
                    <div className="flex-1 min-w-0">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Fiche de clé API — APM, Ville d'Ivry-sur-Seine</p>
                        <h2 className="text-2xl font-black text-slate-900">{a.name}</h2>
                        {a.description && <p className="text-sm text-slate-600 mt-0.5">{a.description}</p>}
                    </div>
                    <div className="text-right text-xs">
                        <span className={`inline-block font-black px-2 py-1 rounded ${a.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{a.is_active ? 'ACTIVE' : 'DÉSACTIVÉE'}</span>
                        {a.environment === 'test' && <span className="ml-1 inline-block font-black px-2 py-1 rounded bg-amber-50 text-amber-800">TEST</span>}
                        <p className="text-slate-400 mt-1">Fiche du {d(s.generated_at, true)}</p>
                    </div>
                </div>
                {!a.is_active && a.disabled_reason && <p className="mt-3 text-xs bg-rose-50 text-rose-800 border border-rose-200 rounded px-3 py-2">Désactivée le {d(a.disabled_at)} : {a.disabled_reason}</p>}

                <div className="grid md:grid-cols-2 gap-x-8 print:grid-cols-2">
                    <Section title="Identité">
                        <Row label="Identifiant">#{a.id}</Row>
                        <Row label="Clé"><span className="font-mono">{a.key_prefix ? `${a.key_prefix}…${a.key_last4}` : 'ancienne clé'}</span> <span className="text-slate-400">(jamais stockée en clair)</span></Row>
                        <Row label="Créée le">{d(a.created_at)}</Row>
                        <Row label="Renouvelée le">{d(a.rotated_at)}{a.old_key_expires ? ` · ancienne clé valable jusqu'au ${d(a.old_key_expires, true)}` : ''}</Row>
                        <Row label="Expiration">{a.expires_at ? d(a.expires_at) : 'aucune'}</Row>
                        <Row label="Dernière revue">{d(a.last_review_at)}</Row>
                    </Section>
                    <Section title="Responsables">
                        <Row label="Responsable">{a.owner || <span className="text-rose-600">non renseigné</span>}</Row>
                        <Row label="Mail du responsable">{a.owner_email || '—'}</Row>
                        <Row label="Contact technique">{a.tech_contact || '—'}</Row>
                        <Row label="Mail technique">{a.tech_email || '—'}</Row>
                    </Section>
                </div>

                <Section title="Restrictions">
                    <div className="grid md:grid-cols-2 gap-x-8 print:grid-cols-2">
                        <Row label="Adresses autorisées">{ips.length ? ips.join(', ') : 'toutes (réseau de confiance)'}</Row>
                        <Row label="Appels par minute">{a.rate_per_min || 'sans limite'}</Row>
                        <Row label="Appels par jour">{a.quota_daily || 'sans limite'}</Row>
                        <Row label="SMS par jour">{a.sms_daily_max || 'sans limite'}</Row>
                        {nums.length > 0 && <Row label="Numéros SMS autorisés">{nums.join(', ')}</Row>}
                    </div>
                </Section>

                <Section title={`Droits accordés (${s.rights.length})`}>
                    {s.rights.length === 0 ? <p className="text-xs text-slate-400 italic">Aucun droit.</p> :
                        <table data-desktop-only className="w-full text-xs">
                            <tbody>{s.rights.map((r: any) => (
                                <tr key={r.id} className="border-b border-slate-100">
                                    <td className="py-1 pr-2 w-20"><span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${r.access === 'write' ? 'bg-orange-50 text-orange-800' : 'bg-blue-50 text-blue-800'}`}>{r.access === 'write' ? 'ÉCRITURE' : 'LECTURE'}</span></td>
                                    <td className="py-1 pr-2 text-slate-500 w-36">{r.service}</td>
                                    <td className="py-1 text-slate-900">{r.label}</td>
                                </tr>))}</tbody>
                        </table>}
                </Section>

                {s.nova.length > 0 && (
                    <Section title="Accès aux API Nova (Oracle)">
                        {s.nova.map((k: any, i: number) => (
                            <div key={i} className="text-xs mb-2">
                                <p><b>{k.api_name}</b> <span className="text-slate-500">· base {k.environnement || 'prod'} · sous-clé {k.prefix || '—'} · depuis le {d(k.created_at)}</span></p>
                                <ul className="list-disc pl-5 mt-0.5 text-slate-700">{k.scopes.map((sc: any) => <li key={sc.id}>{sc.label} <span className="text-slate-400 font-mono text-[10px]">{sc.id}</span></li>)}</ul>
                                {k.perimetre && Object.keys(k.perimetre).length > 0 && <p className="text-slate-500 mt-0.5">Périmètre : {Object.entries(k.perimetre).map(([dim, v]) => `${dim} = ${[].concat(v as any).join(', ')}`).join(' ; ')}</p>}
                            </div>
                        ))}
                    </Section>
                )}

                <Section title="Usage des 30 derniers jours">
                    <p className="text-xs text-slate-700 mb-2">
                        <b>{fmtNum(u.n)}</b> appels · erreurs {u.n ? `${(100 * (u.err || 0) / u.n).toFixed(1)} %` : '—'} · temps moyen {u.ms != null ? `${fmtNum(Math.round(u.ms))} ms` : '—'} · dernier appel {d(u.last_ever, true)} · premier appel {d(u.first_ever)}
                    </p>
                    {u.n > 0 && <BarChart values={days.map(x => byDay[x]?.n || 0)} errors={days.map(x => byDay[x]?.err || 0)} labels={days.map(x => x.slice(8, 10) + '/' + x.slice(5, 7))} height={90} labelEvery={5} />}
                    {u.endpoints.length > 0 && (
                        <table data-desktop-only className="w-full text-xs mt-3">
                            <thead className="text-[10px] uppercase text-slate-400"><tr><th className="text-left py-1">Fonction appelée</th><th className="text-right">Appels</th><th className="text-right">Erreurs</th><th className="text-right">Temps</th></tr></thead>
                            <tbody>{u.endpoints.map((e: any, i: number) => (
                                <tr key={i} className="border-t border-slate-100">
                                    <td className="py-1 font-mono text-[11px] break-all pr-2"><b className="text-slate-400">{e.method}</b> {String(e.ep).replace(/^\/api\/v1/, '')}</td>
                                    <td className="text-right">{fmtNum(e.n)}</td>
                                    <td className="text-right">{e.err ? `${(100 * e.err / e.n).toFixed(1)} %` : '—'}</td>
                                    <td className="text-right whitespace-nowrap">{e.ms != null ? `${fmtNum(Math.round(e.ms))} ms` : '—'}</td>
                                </tr>))}</tbody>
                        </table>)}
                </Section>

                {s.anomalies.length > 0 && (
                    <Section title="Anomalies (90 jours)">
                        <ul className="text-xs space-y-0.5">{s.anomalies.map((x: any, i: number) => <li key={i} className="flex gap-2"><ShieldAlert size={12} className="text-amber-600 mt-0.5 shrink-0" /><span className="text-slate-500 w-28 shrink-0">{d(x.sent_at, true)}</span>{x.title}</li>)}</ul>
                    </Section>
                )}

                <Section title="Historique d'administration">
                    {s.history.length === 0 ? <p className="text-xs text-slate-400 italic">Aucune action enregistrée dans le journal d'administration.</p> :
                        <ul className="text-xs space-y-0.5">{s.history.map((h: any, i: number) => <li key={i}><span className="text-slate-500">{d(h.ts, true)}</span> · <b>{h.actor}</b> · {h.action}{h.details ? <span className="text-slate-500"> — {h.details}</span> : null}</li>)}</ul>}
                </Section>

                <p className="text-[10px] text-slate-400 mt-6">Document généré par l'APM. Ne contient aucune clé ni aucun secret.</p>
            </div>
        </div>
    );
};

export default KeySheet;
