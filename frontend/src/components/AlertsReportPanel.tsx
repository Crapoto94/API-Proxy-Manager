import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, FileText, Loader2, Mail, Eye, EyeOff, CheckCircle2 } from 'lucide-react';
import { API_BASE_URL } from '../config';

const API = `${API_BASE_URL}/api`;
const KIND: Record<string, string> = { errors: 'Erreurs', spike: 'Pic', limits: 'Limites', invalid: 'Clés refusées', silent: 'Silence' };

/** Anomalies du trafic (en cours et 30 derniers jours) et rapport mensuel (aperçu, envoi). */
const AlertsReportPanel: React.FC = () => {
    const [anom, setAnom] = useState<{ current: any[]; recent: any[] } | null>(null);
    const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
    const [month, setMonth] = useState(months[0]);
    const [report, setReport] = useState<any>(null);
    const [show, setShow] = useState(false);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);

    useEffect(() => { axios.get(`${API}/admin/anomalies`).then(r => setAnom(r.data)).catch(() => setAnom({ current: [], recent: [] })); }, []);
    useEffect(() => { setReport(null); axios.get(`${API}/admin/reports/monthly`, { params: { month } }).then(r => setReport(r.data)).catch(e => setMsg(e.response?.data?.message || e.message)); }, [month]);

    const send = async () => {
        if (!window.confirm(`Envoyer maintenant le rapport de ${report?.data?.label} aux administrateurs ?`)) return;
        setBusy(true); setMsg(null);
        try { const r = await axios.post(`${API}/admin/reports/monthly/send`, { month }); setMsg(`Rapport envoyé à ${r.data.recipients} destinataire(s)`); setReport({ ...report, sent: { sent_at: new Date().toISOString(), recipients: r.data.recipients } }); }
        catch (e: any) { setMsg(e.response?.data?.message || e.message); }
        finally { setBusy(false); }
    };

    const list = anom ? [...anom.current.map(a => ({ ...a, live: true })), ...anom.recent.filter(r => !anom.current.some(c => c.kind === r.kind && c.app_id === r.app_id))] : [];

    return (
        <div className="grid lg:grid-cols-2 gap-3">
            <div className="bg-white rounded-lg border border-slate-200">
                <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2">
                    <AlertTriangle size={15} className="text-amber-600" />
                    <h3 className="font-black text-sm text-slate-900 flex-1">Anomalies</h3>
                    <span className="text-[10px] text-slate-400">contrôle toutes les 15 min · 30 derniers jours</span>
                </div>
                {!anom ? <div className="p-4 flex justify-center"><Loader2 size={16} className="animate-spin text-blue-600" /></div>
                    : list.length === 0 ? <p className="px-3 py-4 text-xs text-emerald-700 flex items-center gap-1.5"><CheckCircle2 size={14} /> Aucune anomalie détectée.</p>
                        : <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                            {list.slice(0, 30).map((a, i) => (
                                <div key={i} className="px-3 py-2 text-xs">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${a.live ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>{KIND[a.kind] || a.kind}</span>
                                        <b className="text-slate-900">{a.name}</b>
                                        <span className="text-slate-400 ml-auto">{a.live ? 'en cours' : new Date(a.sent_at.replace(' ', 'T') + 'Z').toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span>
                                    </div>
                                    <div className="text-slate-600 mt-0.5">{a.title}</div>
                                </div>
                            ))}
                        </div>}
            </div>

            <div className="bg-white rounded-lg border border-slate-200">
                <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2 flex-wrap">
                    <FileText size={15} className="text-blue-600" />
                    <h3 className="font-black text-sm text-slate-900 flex-1">Rapport mensuel</h3>
                    <select value={month} onChange={e => setMonth(e.target.value)} className="text-xs border border-slate-200 rounded px-1.5 py-1">
                        {months.map(m => <option key={m} value={m}>{new Date(m + '-15').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })}</option>)}
                    </select>
                </div>
                <div className="px-3 py-2.5 text-xs text-slate-600 space-y-2">
                    {!report ? <Loader2 size={16} className="animate-spin text-blue-600" /> : <>
                        <p><b className="text-slate-900">{Number(report.data.totals.n || 0).toLocaleString('fr-FR')}</b> appels · {report.data.perKey.filter((k: any) => k.n).length} clé(s) utilisée(s) · {report.data.anomalies.length} anomalie(s)</p>
                        <p className="text-slate-500">{report.sent ? `Envoyé le ${new Date(String(report.sent.sent_at).replace(' ', 'T') + (String(report.sent.sent_at).includes('Z') ? '' : 'Z')).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} à ${report.sent.recipients} destinataire(s).` : 'Pas encore envoyé. Envoi automatique le 1er du mois à 8 h.'}</p>
                        <div className="flex gap-2 flex-wrap">
                            <button onClick={() => setShow(!show)} className="text-[11px] font-bold border border-slate-300 rounded px-2.5 py-1.5 flex items-center gap-1 hover:bg-slate-50">{show ? <EyeOff size={12} /> : <Eye size={12} />}{show ? 'Masquer' : 'Aperçu'}</button>
                            <button onClick={send} disabled={busy} className="text-[11px] font-black text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded px-2.5 py-1.5 flex items-center gap-1">{busy ? <Loader2 size={12} className="animate-spin" /> : <Mail size={12} />}Envoyer maintenant</button>
                        </div>
                    </>}
                    {msg && <p className="font-bold text-slate-800">{msg}</p>}
                </div>
                {show && report && <iframe title="Rapport mensuel" srcDoc={report.html} sandbox="" className="w-full h-[480px] border-t border-slate-100" />}
            </div>
        </div>
    );
};

export default AlertsReportPanel;
