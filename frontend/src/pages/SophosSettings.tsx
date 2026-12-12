import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { ShieldAlert, Settings, ShieldCheck, RefreshCw, Loader2, AlertTriangle, Send, Trash2, Eye, Truck, Search, Save, Info } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Sheet, Notice, Toast, Loading, Tabs, type Tone } from '../components/ui';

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

const STATUS_TONES: Record<string, Tone> = {
  deliverySuccessful: 'emerald', tlsDelivery: 'emerald', encryptedDelivery: 'emerald', portalDelivery: 'emerald',
  deliveryFailed: 'rose', tlsDeliveryFailed: 'rose', bounced: 'rose',
  quarantined: 'amber', queuedForDelivery: 'blue', processing: 'blue'
};

const SophosSettings: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'config' | 'quarantine' | 'delivery'>('config');
  const [settings, setSettings] = useState({ client_id: '', client_secret: '', tenant_id: '', data_region: '', is_enabled: 0 });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);
  const notify = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 4000); };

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
    setSaving(true);
    try {
      await axios.put(`${API_BASE}/settings`, settings);
      notify(true, 'Paramètres enregistrés');
      fetchSettings();
    } catch (err) {
      notify(false, 'Erreur lors de l\'enregistrement');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTestLoading(true);
    setTestResult(null);
    try {
      const res = await axios.post(`${API_BASE}/test`);
      setTestResult(res.data.success ? { ok: true, msg: res.data.message } : { ok: false, msg: 'Échec du test : ' + res.data.error });
      fetchSettings();
    } catch (err: any) {
      setTestResult({ ok: false, msg: 'Erreur réseau ou serveur : ' + errMsg(err) });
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
  const toggleSel = (m: QuarantinedMessage, on: boolean) => setSelected(on ? [...selected, key(m)] : selected.filter(k => k !== key(m)));

  const runAction = async (action: 'release' | 'delete', list = selectedItems()) => {
    if (!list.length) return;
    const verb = action === 'release' ? 'libérer' : 'supprimer définitivement';
    if (!window.confirm(`Voulez-vous ${verb} ${list.length} message(s) ?`)) return;
    try {
      await axios.post(`${API_BASE}/email/quarantine/messages/${action}`, { items: list });
      notify(true, action === 'release' ? 'Libération demandée' : 'Suppression effectuée');
      setPreview(null);
      searchQuarantine();
    } catch (err: any) {
      notify(false, 'Erreur : ' + errMsg(err));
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

  if (loading) return <Loading />;

  const disabledBlock = (
    <div className="p-10 text-center space-y-2">
      <AlertTriangle size={32} className="mx-auto text-amber-500" />
      <h4 className="text-sm font-black text-slate-700">Service désactivé</h4>
      <p className="text-xs text-slate-500">Activez le service dans l'onglet Configuration</p>
    </div>
  );

  const configured = !!settings.client_id;
  const fmtDate = (v?: string) => v ? new Date(v).toLocaleString('fr-FR') : '';
  const reason = (m: QuarantinedMessage) => <Badge tone="amber">{REASON_LABELS[m.reason] || m.reason}</Badge>;
  const rowActions = (m: QuarantinedMessage) => (
    <div className="flex items-center justify-end shrink-0">
      <button onClick={() => openPreview(m)} title="Aperçu" className="p-2 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded"><Eye size={15} /></button>
      <button onClick={() => checkStatus(m.id)} title="Statut de délivrance" className="p-2 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded"><Truck size={15} /></button>
    </div>
  );

  return (
    <div className="space-y-4 animate-in fade-in duration-300">
      <PageHeader
        icon={ShieldAlert}
        title="Antispam Sophos"
        subtitle="Quarantaine, statut de délivrance et API Sophos Central Email / XDR"
        actions={<>
          <Badge tone={settings.is_enabled ? 'emerald' : 'slate'}>{settings.is_enabled ? 'Activé' : 'Désactivé'}</Badge>
          <Badge tone={configured ? 'blue' : 'amber'}>{configured ? 'Configuré' : 'Non configuré'}</Badge>
          {settings.data_region && <Badge tone="slate" title="Région de données">{settings.data_region}</Badge>}
        </>}
      />

      <Tabs value={activeTab} onChange={setActiveTab} tabs={[
        { id: 'config', label: <><span className="sm:hidden">Config.</span><span className="hidden sm:inline">Configuration</span></>, icon: Settings },
        { id: 'quarantine', label: 'Quarantaine', icon: ShieldAlert },
        { id: 'delivery', label: <><span className="sm:hidden">Délivrance</span><span className="hidden sm:inline">Statut de délivrance</span></>, icon: Truck },
      ]} />

      {activeTab === 'config' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <form onSubmit={handleSave} className="lg:col-span-2">
            <Card title="Identifiant API" icon={Settings}>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Field label="Client ID" className="md:col-span-2">
                  <input type="text" value={settings.client_id} onChange={e => setSettings({ ...settings, client_id: e.target.value })} className={`${inputCls} font-mono`} placeholder="00000000-0000-0000-0000-000000000000" />
                </Field>
                <Field label="Client Secret" className="md:col-span-2" hint="Laisser vide pour conserver le secret actuel">
                  <input type="password" value={settings.client_secret} onChange={e => setSettings({ ...settings, client_secret: e.target.value })} className={inputCls} placeholder="Laisser vide pour conserver le secret actuel" autoComplete="new-password" />
                </Field>
                <Field label="Tenant ID (auto)">
                  <input type="text" value={settings.tenant_id || '—'} readOnly className={`${inputCls} font-mono bg-slate-50 text-slate-500`} />
                </Field>
                <Field label="Région de données (auto)">
                  <input type="text" value={settings.data_region || '—'} readOnly className={`${inputCls} bg-slate-50 text-slate-500`} />
                </Field>
                <div className="md:col-span-2">
                  <Toggle checked={!!settings.is_enabled} onChange={v => setSettings({ ...settings, is_enabled: v ? 1 : 0 })} label="Activer le service" />
                </div>
              </div>
              {testResult && <div className="mt-3"><Notice tone={testResult.ok ? 'ok' : 'error'}>{testResult.msg}</Notice></div>}
              <div className="mt-4 pt-3 border-t border-slate-100 flex gap-2 flex-wrap">
                <Button type="submit" variant="primary" icon={Save} loading={saving}>Enregistrer</Button>
                <Button type="button" icon={ShieldCheck} onClick={handleTest} loading={testLoading}>Tester la connexion</Button>
              </div>
            </Card>
          </form>

          <Card title="Identifiant API Sophos Central" icon={Info} className="h-fit">
            <div className="space-y-2 text-xs text-slate-600 leading-relaxed">
              <p>Créez un identifiant dans Sophos Central (Paramètres généraux &gt; Identifiants API) avec le rôle :</p>
              <div className="flex flex-wrap gap-1.5">
                <Badge tone="blue">Gestion de principal du service</Badge>
                <Badge tone="slate">Lecture seule : consultation uniquement</Badge>
              </div>
              <p className="text-slate-500">Le tenant et la région sont détectés automatiquement au premier test. L'historique des messages via XDR Query nécessite une licence Sophos XDR ou MDR.</p>
            </div>
          </Card>
        </div>
      )}

      {activeTab === 'quarantine' && (
        <div className="bg-white rounded-lg border border-slate-200">
          <div className="px-3 py-2 border-b border-slate-100 flex flex-wrap items-center gap-2">
            <select value={days} onChange={e => setDays(parseInt(e.target.value, 10))} className="text-xs border border-slate-200 rounded px-2 py-1.5 bg-white">
              <option value={1}>24 heures</option>
              <option value={7}>7 jours</option>
              <option value={14}>14 jours</option>
              <option value={30}>30 jours</option>
            </select>
            <div className="relative flex-1 min-w-[180px]">
              <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && searchQuarantine()}
                placeholder="Objet, ou expéditeur (contient @)"
                className="w-full text-xs border border-slate-200 rounded pl-7 pr-2 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
            <Button icon={RefreshCw} onClick={searchQuarantine} loading={qLoading} title="Rechercher / actualiser" />
            <div className="flex items-center gap-2 flex-wrap">
              <button onClick={() => runAction('release')} disabled={!selected.length} className="text-xs font-bold px-3 py-2 rounded-md inline-flex items-center gap-1.5 text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed">
                <Send size={13} /> Libérer ({selected.length})
              </button>
              <Button variant="danger" icon={Trash2} onClick={() => runAction('delete')} disabled={!selected.length}>Supprimer</Button>
            </div>
            {total !== null && <span className="text-[11px] font-bold text-slate-400 sm:ml-auto">{items.length} affiché(s) / {total}</span>}
          </div>

          {!settings.is_enabled ? disabledBlock : qError ? (
            <div className="p-3"><Notice tone="error">{qError}</Notice></div>
          ) : (
            <>
              {/* Ordinateur : tableau */}
              <table data-desktop-only className="hidden md:table w-full text-xs table-fixed">
                <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                  <tr>
                    <th className="px-3 py-2 w-9">
                      <input type="checkbox" aria-label="Tout sélectionner" checked={items.length > 0 && selected.length === items.length} onChange={e => setSelected(e.target.checked ? items.map(key) : [])} />
                    </th>
                    <th className="text-left px-2 w-32">Date</th>
                    <th className="text-left px-2">Expéditeur</th>
                    <th className="text-left px-2">Destinataire</th>
                    <th className="text-left px-2 w-[30%]">Objet</th>
                    <th className="text-left px-2 w-28">Motif</th>
                    <th className="px-3 w-20"></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map(m => (
                    <tr key={key(m)} className="border-t border-slate-100 hover:bg-slate-50">
                      <td className="px-3 py-1.5 text-center">
                        <input type="checkbox" checked={selected.includes(key(m))} onChange={e => toggleSel(m, e.target.checked)} />
                      </td>
                      <td className="px-2 whitespace-nowrap text-slate-500">{fmtDate(m.quarantinedAt)}</td>
                      <td className="px-2 truncate" title={addr(m.from || m.envelopeSender)}>{addr(m.from || m.envelopeSender)}</td>
                      <td className="px-2 truncate" title={m.forRecipient}>{m.forRecipient}</td>
                      <td className="px-2 truncate font-bold text-slate-800" title={m.subject}>{m.subject || '(sans objet)'}</td>
                      <td className="px-2">{reason(m)}</td>
                      <td className="px-3">{rowActions(m)}</td>
                    </tr>
                  ))}
                  {!qLoading && items.length === 0 && (
                    <tr><td colSpan={7} className="p-6 text-center text-slate-400 italic">Aucun message en quarantaine</td></tr>
                  )}
                </tbody>
              </table>

              {/* Smartphone : cartes */}
              <div className="md:hidden">
                {items.length > 0 && (
                  <label className="px-3 py-2 border-b border-slate-100 flex items-center gap-2 text-xs font-bold text-slate-600">
                    <input type="checkbox" checked={selected.length === items.length} onChange={e => setSelected(e.target.checked ? items.map(key) : [])} />
                    Tout sélectionner
                  </label>
                )}
                <div className="divide-y divide-slate-100">
                  {items.map(m => (
                    <div key={key(m)} className="px-3 py-2.5 flex gap-2.5">
                      <input type="checkbox" className="mt-1 shrink-0" checked={selected.includes(key(m))} onChange={e => toggleSel(m, e.target.checked)} />
                      <div className="min-w-0 flex-1">
                        <button onClick={() => openPreview(m)} className="block w-full text-left text-sm font-bold text-slate-900 truncate">{m.subject || '(sans objet)'}</button>
                        <div className="text-[11px] text-slate-500 truncate">De : {addr(m.from || m.envelopeSender)}</div>
                        <div className="text-[11px] text-slate-500 truncate">À : {m.forRecipient}</div>
                        <div className="mt-1 flex items-center gap-2 flex-wrap">{reason(m)}<span className="text-[11px] text-slate-400">{fmtDate(m.quarantinedAt)}</span></div>
                      </div>
                      {rowActions(m)}
                    </div>
                  ))}
                  {!qLoading && items.length === 0 && <div className="p-6 text-center text-slate-400 italic text-xs">Aucun message en quarantaine</div>}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'delivery' && (
        <Card title="Statut de délivrance" icon={Truck}>
          {!settings.is_enabled ? disabledBlock : (
            <div className="space-y-3">
              <Field label="Identifiant Sophos du message (en-tête X-Sophos-Email-ID)"
                hint="« deliverySuccessful » signifie que Sophos a remis le message au serveur suivant (Exchange Online) ; la présence en boîte se vérifie dans le suivi des messages O365.">
                <div className="flex gap-2 flex-wrap sm:flex-nowrap">
                  <input value={statusId} onChange={e => setStatusId(e.target.value)} onKeyDown={e => e.key === 'Enter' && checkStatus()} className={`${inputCls} font-mono flex-1 min-w-0`} placeholder="15a7f8ea-691c-4f03-862e-3cefb102818e" />
                  <Button variant="primary" icon={Search} onClick={() => checkStatus()} loading={statusLoading} className="mt-1 shrink-0">Vérifier</Button>
                </div>
              </Field>
              {statusError && <Notice tone="error">{statusError}</Notice>}
              {statusResult && (
                statusResult.length === 0 ? <Notice tone="info">Aucun destinataire renvoyé</Notice> : (
                  <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
                    <div className="px-3 py-1.5 bg-slate-50/60 text-[10px] uppercase font-black text-slate-400 flex justify-between"><span>Destinataire</span><span>Statut</span></div>
                    {statusResult.map(r => (
                      <div key={r.recipient} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                        <span className="truncate min-w-0" title={r.recipient}>{r.recipient}</span>
                        <Badge tone={STATUS_TONES[r.status] || 'slate'}>{r.status}</Badge>
                      </div>
                    ))}
                  </div>
                )
              )}
            </div>
          )}
        </Card>
      )}

      {preview && (
        <Sheet wide title={preview.msg.subject || '(sans objet)'} onClose={() => setPreview(null)}
          footer={<>
            <button onClick={() => runAction('release', [{ id: preview.msg.id, forRecipients: [preview.msg.forRecipient] }])} className="text-xs font-bold px-3 py-2 rounded-md inline-flex items-center gap-1.5 text-white bg-emerald-600 hover:bg-emerald-700"><Send size={13} /> Libérer</button>
            <Button variant="danger" icon={Trash2} onClick={() => runAction('delete', [{ id: preview.msg.id, forRecipients: [preview.msg.forRecipient] }])}>Supprimer</Button>
          </>}
        >
          <div className="space-y-1 text-xs">
            <p className="text-slate-600 break-words">{addr(preview.msg.from || preview.msg.envelopeSender)} → {preview.msg.forRecipient}</p>
            <div className="flex items-center gap-2 flex-wrap">
              {reason(preview.msg)}
              {preview.msg.reasonDetail && <span className="text-amber-800">{preview.msg.reasonDetail}</span>}
            </div>
          </div>
          {preview.htmlBody === undefined && preview.textBody === undefined ? (
            <div className="flex justify-center p-8"><Loader2 className="animate-spin text-blue-600" size={24} /></div>
          ) : preview.htmlBody ? (
            // Contenu potentiellement malveillant : iframe sandboxée sans scripts.
            <iframe title="Aperçu" sandbox="" srcDoc={preview.htmlBody} className="w-full h-[55vh] border border-slate-200 rounded-md" />
          ) : (
            <pre className="whitespace-pre-wrap break-words text-xs text-slate-700">{preview.textBody}</pre>
          )}
        </Sheet>
      )}

      <Toast toast={toast} />
    </div>
  );
};

export default SophosSettings;
