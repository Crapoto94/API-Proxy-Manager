import React, { useState, useEffect } from 'react';
import axios from 'axios';
import {
  ShieldAlert,
  Settings,
  ShieldCheck,
  RefreshCw,
  Loader2,
  AlertTriangle,
  X,
  Send,
  Trash2,
  Eye,
  Truck,
  Search
} from 'lucide-react';
import { API_BASE_URL } from '../config';

const API_BASE = `${API_BASE_URL}/api/sophos`;

interface Address { name?: string; localAddress: string; domainAddress: string; }
interface QuarantinedMessage {
  id: string;
  subject?: string;
  from?: Address;
  envelopeSender?: Address;
  forRecipient: string;
  reason: string;
  reasonDetail?: string;
  direction: string;
  quarantinedAt?: string;
  sizeInBytes?: number;
}

const addr = (a?: Address) => a ? `${a.name ? a.name + ' ' : ''}<${a.localAddress}@${a.domainAddress}>` : '';

const REASON_LABELS: Record<string, string> = {
  spam: 'Spam', suspectedSpam: 'Spam suspecté', bulk: 'Envoi en masse', malware: 'Malware',
  maliciousUrl: 'URL malveillante', impersonation: 'Usurpation', dmarc: 'DMARC', dkim: 'DKIM', spf: 'SPF',
  dataControl: 'Contrôle des données', unscannable: 'Non analysable', countrySpam: 'Spam (pays)',
  languageSpam: 'Spam (langue)', nrdSpam: 'Domaine récent', batvSpam: 'BATV', headerAnomaly: 'En-tête anormal',
  domainAnomaly: 'Domaine anormal', imageAnalysis: 'Analyse d\'image', intelixMalicious: 'Intelix : malveillant',
  intelixSuspicious: 'Intelix : suspect', intelixUnscannable: 'Intelix : non analysable', 's/mime': 'S/MIME'
};

const STATUS_COLORS: Record<string, string> = {
  deliverySuccessful: 'bg-green-100 text-green-700', tlsDelivery: 'bg-green-100 text-green-700',
  encryptedDelivery: 'bg-green-100 text-green-700', portalDelivery: 'bg-green-100 text-green-700',
  deliveryFailed: 'bg-red-100 text-red-700', tlsDeliveryFailed: 'bg-red-100 text-red-700', bounced: 'bg-red-100 text-red-700',
  quarantined: 'bg-amber-100 text-amber-700', queuedForDelivery: 'bg-blue-100 text-blue-700', processing: 'bg-blue-100 text-blue-700'
};

const SophosSettings: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'config' | 'quarantine' | 'delivery'>('config');
  const [settings, setSettings] = useState({ client_id: '', client_secret: '', tenant_id: '', data_region: '', is_enabled: 0 });
  const [loading, setLoading] = useState(true);
  const [testLoading, setTestLoading] = useState(false);

  // Quarantaine
  const [days, setDays] = useState(7);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<QuarantinedMessage[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [qLoading, setQLoading] = useState(false);
  const [qError, setQError] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<{ msg: QuarantinedMessage; headers?: string[]; htmlBody?: string; textBody?: string } | null>(null);

  // Statut de délivrance
  const [statusId, setStatusId] = useState('');
  const [statusResult, setStatusResult] = useState<{ recipient: string; status: string }[] | null>(null);
  const [statusError, setStatusError] = useState('');
  const [statusLoading, setStatusLoading] = useState(false);

  useEffect(() => { fetchSettings(); }, []);
  useEffect(() => { if (activeTab === 'quarantine' && settings.is_enabled) searchQuarantine(); }, [activeTab]);

  const errMsg = (err: any) => err.response?.data?.error || err.message;

  const fetchSettings = async () => {
    try {
      const res = await axios.get(`${API_BASE}/settings`);
      setSettings(res.data);
    } catch (err) {
      console.error('Failed to fetch Sophos settings:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await axios.put(`${API_BASE}/settings`, settings);
      alert('Paramètres enregistrés');
      fetchSettings();
    } catch (err) {
      alert('Erreur lors de l\'enregistrement');
    }
  };

  const handleTest = async () => {
    setTestLoading(true);
    try {
      const res = await axios.post(`${API_BASE}/test`);
      alert(res.data.success ? res.data.message : 'Échec du test : ' + res.data.error);
      fetchSettings();
    } catch (err: any) {
      alert('Erreur réseau ou serveur : ' + errMsg(err));
    } finally {
      setTestLoading(false);
    }
  };

  const searchQuarantine = async () => {
    setQLoading(true);
    setQError('');
    setSelected([]);
    try {
      const end = new Date();
      const begin = new Date(end.getTime() - days * 24 * 3600 * 1000);
      const filter: any = {};
      const term = search.trim();
      if (term) {
        if (term.includes('@') || term.startsWith('<')) filter.fromContains = term;
        else filter.subjectContains = term;
      }
      const res = await axios.post(`${API_BASE}/email/quarantine/messages/search`, {
        beginDate: begin.toISOString(), endDate: end.toISOString(), pageSize: 100,
        sort: ['quarantinedAt:DESC'], ...(Object.keys(filter).length ? { filter } : {})
      });
      setItems(res.data.items || []);
      setTotal(res.data.pages?.total ?? null);
    } catch (err: any) {
      setQError(errMsg(err));
      setItems([]);
    } finally {
      setQLoading(false);
    }
  };

  const key = (m: QuarantinedMessage) => `${m.id}|${m.forRecipient}`;
  const selectedItems = () => items.filter(m => selected.includes(key(m))).map(m => ({ id: m.id, forRecipients: [m.forRecipient] }));

  const runAction = async (action: 'release' | 'delete', list = selectedItems()) => {
    if (!list.length) return;
    const verb = action === 'release' ? 'libérer' : 'supprimer définitivement';
    if (!window.confirm(`Voulez-vous ${verb} ${list.length} message(s) ?`)) return;
    try {
      await axios.post(`${API_BASE}/email/quarantine/messages/${action}`, { items: list });
      alert(action === 'release' ? 'Libération demandée' : 'Suppression effectuée');
      setPreview(null);
      searchQuarantine();
    } catch (err: any) {
      alert('Erreur : ' + errMsg(err));
    }
  };

  const openPreview = async (msg: QuarantinedMessage) => {
    setPreview({ msg });
    try {
      const res = await axios.get(`${API_BASE}/email/quarantine/messages/${msg.id}/preview`);
      setPreview({ msg, ...res.data });
    } catch (err: any) {
      setPreview({ msg, textBody: 'Aperçu indisponible : ' + errMsg(err) });
    }
  };

  const checkStatus = async (id = statusId) => {
    const clean = id.trim();
    if (!clean) return;
    setStatusId(clean);
    setActiveTab('delivery');
    setStatusLoading(true);
    setStatusError('');
    setStatusResult(null);
    try {
      const res = await axios.get(`${API_BASE}/email/messages/${encodeURIComponent(clean)}/status`);
      setStatusResult(res.data.items || []);
    } catch (err: any) {
      setStatusError(errMsg(err));
    } finally {
      setStatusLoading(false);
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <Loader2 className="animate-spin text-blue-600" size={48} />
    </div>
  );

  const disabledBlock = (
    <div className="p-20 text-center space-y-4 grayscale opacity-50">
      <AlertTriangle size={64} className="mx-auto text-amber-500" />
      <h4 className="text-xl font-black">Service Désactivé</h4>
      <p className="text-sm font-medium text-slate-500">Activez le service dans l'onglet Configuration</p>
    </div>
  );

  const tabBtn = (id: typeof activeTab, icon: React.ReactNode, label: string) => (
    <button
      onClick={() => setActiveTab(id)}
      className={`flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-bold transition-all ${activeTab === id ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
    >
      {icon}<span>{label}</span>
    </button>
  );

  const inputCls = 'w-full bg-slate-50 border border-slate-200 rounded-2xl py-3 px-5 outline-none focus:border-blue-500 transition-all font-bold text-sm';
  const labelCls = 'text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1';

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div>
        <h2 className="text-3xl font-black text-slate-900">Antispam Sophos</h2>
        <p className="text-slate-500 mt-2 font-medium">Quarantaine, statut de délivrance et API Sophos Central Email / XDR</p>
      </div>

      <div className="flex gap-1 p-1 bg-slate-200/50 rounded-2xl w-fit">
        {tabBtn('config', <Settings size={18} />, 'Configuration')}
        {tabBtn('quarantine', <ShieldAlert size={18} />, 'Quarantaine')}
        {tabBtn('delivery', <Truck size={18} />, 'Statut de délivrance')}
      </div>

      {activeTab === 'config' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <form onSubmit={handleSave} className="lg:col-span-2 bg-white rounded-[2.5rem] border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-8 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2 md:col-span-2">
                  <label className={labelCls}>Client ID</label>
                  <input type="text" value={settings.client_id} onChange={e => setSettings({ ...settings, client_id: e.target.value })} className={inputCls} placeholder="00000000-0000-0000-0000-000000000000" />
                </div>
                <div className="space-y-2 md:col-span-2">
                  <label className={labelCls}>Client Secret</label>
                  <input type="password" value={settings.client_secret} onChange={e => setSettings({ ...settings, client_secret: e.target.value })} className={inputCls} placeholder="Laisser vide pour conserver le secret actuel" />
                </div>
                <div className="space-y-2">
                  <label className={labelCls}>Tenant ID (auto)</label>
                  <input type="text" value={settings.tenant_id || '—'} readOnly className={`${inputCls} text-slate-400`} />
                </div>
                <div className="space-y-2">
                  <label className={labelCls}>Région de données (auto)</label>
                  <input type="text" value={settings.data_region || '—'} readOnly className={`${inputCls} text-slate-400`} />
                </div>
                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setSettings({ ...settings, is_enabled: settings.is_enabled ? 0 : 1 })}
                    className={`w-12 h-6 rounded-full transition-all relative ${settings.is_enabled ? 'bg-blue-600' : 'bg-slate-300'}`}
                  >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all ${settings.is_enabled ? 'right-1' : 'left-1'}`} />
                  </button>
                  <span className="text-sm font-bold text-slate-700">Activer le service</span>
                </div>
              </div>
            </div>
            <div className="p-8 bg-slate-50 border-t border-slate-100 flex gap-4">
              <button type="submit" className="bg-slate-900 hover:bg-slate-800 text-white px-8 py-3.5 rounded-2xl font-black text-sm shadow-xl shadow-slate-900/10 transition-all active:scale-95">
                SAUVEGARDER
              </button>
              <button type="button" onClick={handleTest} disabled={testLoading} className="flex items-center gap-2 border border-slate-200 bg-white hover:bg-slate-50 px-8 py-3.5 rounded-2xl font-black text-sm transition-all">
                {testLoading ? <Loader2 size={18} className="animate-spin" /> : <ShieldCheck size={18} />}
                <span>TESTER LA CONNEXION</span>
              </button>
            </div>
          </form>

          <div className="bg-gradient-to-br from-blue-600 to-indigo-700 p-8 rounded-[2.5rem] text-white shadow-xl shadow-blue-500/20 h-fit">
            <ShieldCheck size={32} className="mb-4 text-blue-200" />
            <h3 className="text-xl font-black mb-2">Identifiant API Sophos Central</h3>
            <p className="text-blue-100 text-sm leading-relaxed font-medium">
              Créez un identifiant dans Sophos Central (Paramètres généraux &gt; Identifiants API) avec le rôle :
            </p>
            <ul className="mt-4 space-y-2 text-xs font-bold text-white/90">
              <li className="flex items-center gap-2"><div className="w-1 h-1 bg-white rounded-full" /> Gestion de principal du service</li>
              <li className="flex items-center gap-2"><div className="w-1 h-1 bg-white rounded-full" /> (Lecture seule : consultation uniquement)</li>
            </ul>
            <p className="text-blue-100 text-xs leading-relaxed font-medium mt-4">
              Le tenant et la région sont détectés automatiquement au premier test. L'historique des messages via XDR Query nécessite une licence Sophos XDR ou MDR.
            </p>
          </div>
        </div>
      )}

      {activeTab === 'quarantine' && (
        <div className="bg-white rounded-[2.5rem] border border-slate-200 shadow-sm overflow-hidden flex flex-col min-h-[600px]">
          <div className="p-6 border-b border-slate-100 flex flex-wrap items-center gap-3 bg-slate-50/50">
            <select value={days} onChange={e => setDays(parseInt(e.target.value, 10))} className="bg-white border border-slate-200 rounded-xl py-2 px-3 text-sm font-bold">
              <option value={1}>24 heures</option>
              <option value={7}>7 jours</option>
              <option value={14}>14 jours</option>
              <option value={30}>30 jours</option>
            </select>
            <div className="relative flex-1 min-w-[220px]">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && searchQuarantine()}
                placeholder="Objet, ou expéditeur (contient @)"
                className="w-full bg-white border border-slate-200 rounded-xl py-2 pl-9 pr-3 text-sm font-medium outline-none focus:border-blue-500"
              />
            </div>
            <button onClick={searchQuarantine} disabled={qLoading} className="p-2.5 hover:bg-white rounded-xl text-slate-600 border border-slate-200 transition-all">
              <RefreshCw size={18} className={qLoading ? 'animate-spin' : ''} />
            </button>
            <button onClick={() => runAction('release')} disabled={!selected.length} className="flex items-center gap-2 bg-green-600 disabled:opacity-40 text-white px-4 py-2 rounded-xl text-sm font-bold">
              <Send size={16} /> Libérer ({selected.length})
            </button>
            <button onClick={() => runAction('delete')} disabled={!selected.length} className="flex items-center gap-2 bg-red-600 disabled:opacity-40 text-white px-4 py-2 rounded-xl text-sm font-bold">
              <Trash2 size={16} /> Supprimer
            </button>
            {total !== null && <span className="text-xs font-bold text-slate-400 ml-auto">{items.length} affiché(s) / {total}</span>}
          </div>

          <div className="flex-1 overflow-x-auto">
            {!settings.is_enabled ? disabledBlock : qError ? (
              <div className="p-12 text-center text-red-600 font-bold">{qError}</div>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-[10px] uppercase tracking-widest text-slate-400 bg-slate-50">
                  <tr>
                    <th className="p-3 w-10">
                      <input type="checkbox" checked={items.length > 0 && selected.length === items.length} onChange={e => setSelected(e.target.checked ? items.map(key) : [])} />
                    </th>
                    <th className="p-3 text-left">Date</th>
                    <th className="p-3 text-left">Expéditeur</th>
                    <th className="p-3 text-left">Destinataire</th>
                    <th className="p-3 text-left">Objet</th>
                    <th className="p-3 text-left">Motif</th>
                    <th className="p-3"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {items.map(m => (
                    <tr key={key(m)} className="hover:bg-slate-50/80">
                      <td className="p-3 text-center">
                        <input type="checkbox" checked={selected.includes(key(m))} onChange={e => setSelected(e.target.checked ? [...selected, key(m)] : selected.filter(k => k !== key(m)))} />
                      </td>
                      <td className="p-3 whitespace-nowrap text-slate-500">{m.quarantinedAt ? new Date(m.quarantinedAt).toLocaleString('fr-FR') : ''}</td>
                      <td className="p-3 max-w-[220px] truncate" title={addr(m.from || m.envelopeSender)}>{addr(m.from || m.envelopeSender)}</td>
                      <td className="p-3 max-w-[200px] truncate">{m.forRecipient}</td>
                      <td className="p-3 max-w-[300px] truncate font-bold text-slate-700">{m.subject || '(sans objet)'}</td>
                      <td className="p-3"><span className="px-2 py-1 rounded-lg bg-amber-100 text-amber-700 text-xs font-bold">{REASON_LABELS[m.reason] || m.reason}</span></td>
                      <td className="p-3 whitespace-nowrap">
                        <button onClick={() => openPreview(m)} title="Aperçu" className="p-1.5 text-slate-500 hover:text-blue-600"><Eye size={16} /></button>
                        <button onClick={() => checkStatus(m.id)} title="Statut de délivrance" className="p-1.5 text-slate-500 hover:text-blue-600"><Truck size={16} /></button>
                      </td>
                    </tr>
                  ))}
                  {!qLoading && items.length === 0 && (
                    <tr><td colSpan={7} className="p-16 text-center text-slate-300 font-black">Aucun message en quarantaine</td></tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {activeTab === 'delivery' && (
        <div className="bg-white rounded-[2.5rem] border border-slate-200 shadow-sm p-8 space-y-6">
          {!settings.is_enabled ? disabledBlock : (
            <>
              <div className="space-y-2">
                <label className={labelCls}>Identifiant Sophos du message (en-tête X-Sophos-Email-ID)</label>
                <div className="flex gap-3">
                  <input value={statusId} onChange={e => setStatusId(e.target.value)} onKeyDown={e => e.key === 'Enter' && checkStatus()} className={inputCls} placeholder="15a7f8ea-691c-4f03-862e-3cefb102818e" />
                  <button onClick={() => checkStatus()} disabled={statusLoading} className="flex items-center gap-2 bg-slate-900 text-white px-6 rounded-2xl font-black text-sm">
                    {statusLoading ? <Loader2 size={18} className="animate-spin" /> : <Search size={18} />} VÉRIFIER
                  </button>
                </div>
                <p className="text-xs text-slate-400 font-medium ml-1">
                  « deliverySuccessful » signifie que Sophos a remis le message au serveur suivant (Exchange Online) ; la présence en boîte se vérifie dans le suivi des messages O365.
                </p>
              </div>
              {statusError && <div className="text-red-600 font-bold">{statusError}</div>}
              {statusResult && (
                statusResult.length === 0 ? <div className="text-slate-400 font-bold">Aucun destinataire renvoyé</div> : (
                  <table className="w-full text-sm">
                    <thead className="text-[10px] uppercase tracking-widest text-slate-400 bg-slate-50">
                      <tr><th className="p-3 text-left">Destinataire</th><th className="p-3 text-left">Statut</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50">
                      {statusResult.map(r => (
                        <tr key={r.recipient}>
                          <td className="p-3">{r.recipient}</td>
                          <td className="p-3"><span className={`px-2 py-1 rounded-lg text-xs font-bold ${STATUS_COLORS[r.status] || 'bg-slate-100 text-slate-600'}`}>{r.status}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              )}
            </>
          )}
        </div>
      )}

      {preview && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-6" onClick={() => setPreview(null)}>
          <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="p-6 border-b border-slate-100 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-lg font-black text-slate-900 truncate">{preview.msg.subject || '(sans objet)'}</h3>
                <p className="text-xs text-slate-500 font-medium mt-1">{addr(preview.msg.from || preview.msg.envelopeSender)} → {preview.msg.forRecipient}</p>
                <p className="text-xs text-amber-700 font-bold mt-1">{REASON_LABELS[preview.msg.reason] || preview.msg.reason}{preview.msg.reasonDetail ? ` — ${preview.msg.reasonDetail}` : ''}</p>
              </div>
              <button onClick={() => setPreview(null)} className="p-2 text-slate-400 hover:text-slate-700"><X size={20} /></button>
            </div>
            <div className="flex-1 overflow-auto p-6">
              {preview.htmlBody === undefined && preview.textBody === undefined ? (
                <Loader2 className="animate-spin text-blue-600 mx-auto" size={32} />
              ) : preview.htmlBody ? (
                // Contenu potentiellement malveillant : iframe sandboxée sans scripts.
                <iframe title="Aperçu" sandbox="" srcDoc={preview.htmlBody} className="w-full h-[55vh] border border-slate-100 rounded-xl" />
              ) : (
                <pre className="whitespace-pre-wrap text-sm text-slate-700">{preview.textBody}</pre>
              )}
            </div>
            <div className="p-4 border-t border-slate-100 flex gap-3 justify-end">
              <button onClick={() => runAction('release', [{ id: preview.msg.id, forRecipients: [preview.msg.forRecipient] }])} className="flex items-center gap-2 bg-green-600 text-white px-4 py-2 rounded-xl text-sm font-bold"><Send size={16} /> Libérer</button>
              <button onClick={() => runAction('delete', [{ id: preview.msg.id, forRecipients: [preview.msg.forRecipient] }])} className="flex items-center gap-2 bg-red-600 text-white px-4 py-2 rounded-xl text-sm font-bold"><Trash2 size={16} /> Supprimer</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SophosSettings;
