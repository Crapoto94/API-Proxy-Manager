import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import {
    Database, Loader2, RefreshCw, Settings, KeyRound, ScrollText, BarChart3, Plus, Check, X, AlertTriangle,
    Pause, Play, RotateCw, Ban, Eye, PenLine, ShieldAlert
} from 'lucide-react';
import { API_BASE_URL } from '../config';
import { BarChart, HBarList, Kpi, Panel, fmtAgo, fmtNum } from '../components/Charts';

const API = `${API_BASE_URL}/api/admin/nova`;
const err = (e: any) => e.response?.data?.error || e.message;
const STATUS_CLS: Record<string, string> = { active: 'bg-emerald-50 text-emerald-700', suspended: 'bg-amber-50 text-amber-700', revoked: 'bg-slate-100 text-slate-500' };
const STATUS_LBL: Record<string, string> = { active: 'active', suspended: 'suspendue', revoked: 'révoquée' };

const NovaPage: React.FC = () => {
    const [status, setStatus] = useState<any[] | null>(null);
    const [settings, setSettings] = useState<any>(null);
    const [showSettings, setShowSettings] = useState(false);
    const [subKeys, setSubKeys] = useState<any[]>([]);
    const [selectedApi, setSelectedApi] = useState<string | null>(null);
    const [tab, setTab] = useState<'stats' | 'keys' | 'audit'>('stats');
    const [requesting, setRequesting] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);

    const loadStatus = async (refresh = false) => {
        try {
            const r = await axios.get(`${API}/status`, { params: { refresh: refresh ? 1 : undefined } });
            setStatus(r.data);
            if (!selectedApi && r.data.length) setSelectedApi(r.data[0].id);
        } catch (e) { setNotice(err(e)); setStatus([]); }
    };
    const loadSubKeys = () => axios.get(`${API}/apps`).then(r => setSubKeys(r.data)).catch(() => {});
    useEffect(() => {
        axios.get(`${API}/settings`).then(r => { setSettings(r.data); if (!r.data.has_token) setShowSettings(true); });
        loadStatus(); loadSubKeys();
    }, []);

    const subKeyAction = async (k: any, action: string) => {
        const msg: Record<string, string> = {
            suspend: `Suspendre la sous-clé ${k.nova_api} de « ${k.app_name} » ? Ses appels Oracle seront refusés jusqu'à réactivation.`,
            resume: `Réactiver la sous-clé ${k.nova_api} de « ${k.app_name} » ?`,
            rotate: `Renouveler le secret de la sous-clé ${k.nova_api} de « ${k.app_name} » ? Transparent pour l'application (l'APM détient le secret).`,
            revoke: `Révoquer définitivement la sous-clé ${k.nova_api} de « ${k.app_name} » ? Irréversible.`,
        };
        if (!window.confirm(msg[action])) return;
        try { await axios.post(`${API}/keys/${k.id}/${action}`); setNotice('Sous-clé mise à jour.'); loadSubKeys(); }
        catch (e) { setNotice(`Échec : ${err(e)}`); }
    };

    const current = status?.find(s => s.id === selectedApi);

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <div className="flex items-end justify-between gap-3 flex-wrap">
                <div>
                    <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><Database className="text-blue-600" /> API Nova (Oracle)</h2>
                    <p className="text-slate-500 text-sm font-medium">Accès aux bases Oracle via API Nova : suivi des appels, des clés, et sous-clés délivrées automatiquement aux applications APM.</p>
                </div>
                <div className="flex gap-2">
                    <button onClick={() => setShowSettings(!showSettings)} className="text-xs font-bold text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-md flex items-center gap-1.5"><Settings size={14} /> Paramètres</button>
                    <button onClick={() => loadStatus(true)} className="text-xs font-bold text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-md flex items-center gap-1.5"><RefreshCw size={14} /> Actualiser</button>
                </div>
            </div>

            {notice && <div className="text-xs font-bold text-blue-800 bg-blue-50 border border-blue-200 px-3 py-2 rounded-md flex justify-between">{notice}<button onClick={() => setNotice(null)}><X size={14} /></button></div>}

            {showSettings && settings && <NovaSettings settings={settings} onSaved={(s: any) => { setSettings(s); setShowSettings(false); loadStatus(true); }} />}

            {/* État des API */}
            {!status ? <Loader2 className="animate-spin text-blue-600" /> : (
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2">
                    {status.map(s => (
                        <button key={s.id} onClick={() => setSelectedApi(s.id)}
                            className={`text-left bg-white border rounded-lg px-3 py-2 ${selectedApi === s.id ? 'border-blue-500 ring-1 ring-blue-500' : 'border-slate-200 hover:border-slate-300'}`}>
                            <div className="flex items-center justify-between">
                                <span className="text-sm font-bold text-slate-900 truncate">{s.name}</span>
                                <span className={`w-2 h-2 rounded-full ${s.up ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                            </div>
                            <p className="text-[10px] font-mono text-slate-400 truncate">{s.id} · {s.base_url.replace(/^https?:\/\//, '')}</p>
                            <p className={`text-[10px] font-bold mt-0.5 ${s.admin?.ok ? 'text-emerald-700' : 'text-amber-700'}`} title={s.admin?.error}>
                                {s.up ? `${s.ms} ms · ` : 'injoignable · '}{s.admin?.ok ? 'admin connecté' : 'admin non connecté'}
                            </p>
                        </button>
                    ))}
                </div>
            )}

            {/* Sous-clés gérées par l'APM */}
            <Panel title={`Sous-clés délivrées aux applications APM (${subKeys.filter(k => k.status !== 'revoked').length})`} icon={KeyRound} bodyClassName=""
                actions={<button onClick={() => setRequesting(true)} className="text-[11px] font-black text-white bg-blue-600 hover:bg-blue-700 px-2.5 py-1 rounded flex items-center gap-1"><Plus size={12} /> Donner un accès Oracle à une clé APM</button>}>
                {subKeys.length === 0 ? (
                    <p className="p-4 text-xs text-slate-500">
                        Aucune sous-clé pour l'instant. Une application qui a une clé APM peut recevoir un accès à une API Nova : l'APM demande la clé à API Nova, la conserve chiffrée
                        et l'ajoute automatiquement aux appels <code className="font-mono">/api/v1/nova/&lt;api&gt;/…</code> de l'application.
                    </p>
                ) : (
                    <table className="w-full text-xs">
                        <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                            <tr><th className="text-left px-3 py-2">Clé APM</th><th className="text-left px-2">API Nova</th><th className="text-left px-2">Base</th><th className="text-left px-2">Droits</th><th className="text-left px-2">Statut</th><th className="text-left px-2">Créée</th><th className="text-right px-3">Actions</th></tr>
                        </thead>
                        <tbody>
                            {subKeys.map(k => {
                                const writes = (k.scopes || []).filter((s: string) => s.endsWith(':write'));
                                return (
                                    <tr key={k.id} className={`border-t border-slate-100 ${k.status === 'revoked' ? 'opacity-40' : ''}`}>
                                        <td className="px-3 py-1.5 font-bold text-slate-900">{k.app_name || `#${k.app_id}`}</td>
                                        <td className="px-2">{k.api_name || k.nova_api}</td>
                                        <td className="px-2">{k.environnement}</td>
                                        <td className="px-2 max-w-[360px]">
                                            <span className="text-slate-700">{(k.scopes || []).length} droit(s)</span>
                                            {writes.length ? <span className="ml-1 text-[10px] font-black text-orange-700 bg-orange-50 px-1 rounded">{writes.length} écriture</span> : <span className="ml-1 text-[10px] font-black text-blue-700 bg-blue-50 px-1 rounded">lecture seule</span>}
                                            <p className="text-[10px] text-slate-400 truncate" title={(k.scopes || []).join(', ')}>{(k.scopes || []).join(', ')}</p>
                                        </td>
                                        <td className="px-2"><span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${STATUS_CLS[k.status] || ''}`}>{STATUS_LBL[k.status] || k.status}</span></td>
                                        <td className="px-2 text-slate-500 whitespace-nowrap">{fmtAgo(k.created_at)}</td>
                                        <td className="px-3 text-right whitespace-nowrap">
                                            {k.status === 'active' && <button onClick={() => subKeyAction(k, 'suspend')} className="p-1 text-slate-500 hover:text-amber-700" title="Suspendre"><Pause size={13} /></button>}
                                            {k.status === 'suspended' && <button onClick={() => subKeyAction(k, 'resume')} className="p-1 text-emerald-600" title="Réactiver"><Play size={13} /></button>}
                                            {k.status !== 'revoked' && <button onClick={() => subKeyAction(k, 'rotate')} className="p-1 text-slate-500 hover:text-blue-700" title="Renouveler le secret"><RotateCw size={13} /></button>}
                                            {k.status !== 'revoked' && <button onClick={() => subKeyAction(k, 'revoke')} className="p-1 text-slate-400 hover:text-rose-700" title="Révoquer"><Ban size={13} /></button>}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </Panel>

            {requesting && <RequestKey apis={status || []} onClose={() => setRequesting(false)} onDone={(m: string) => { setRequesting(false); setNotice(m); loadSubKeys(); }} />}

            {/* Détail d'une API */}
            {current && (
                <div className="space-y-3">
                    <div className="flex items-center gap-2">
                        <h3 className="text-lg font-black text-slate-900">{current.name}</h3>
                        <div className="flex flex-wrap border border-slate-200 rounded overflow-hidden bg-white">
                            {([['stats', 'Statistiques', BarChart3], ['keys', 'Toutes les clés', KeyRound], ['audit', "Journal d'accès", ScrollText]] as const).map(([v, l, I]) => (
                                <button key={v} onClick={() => setTab(v)} className={`px-3 py-1.5 text-xs font-bold flex items-center gap-1 ${tab === v ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-50'}`}><I size={12} />{l}</button>
                            ))}
                        </div>
                    </div>
                    {!current.admin?.ok ? (
                        <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded p-3 flex gap-2"><AlertTriangle size={16} />
                            L'APM n'est pas connecté à l'administration de cette API : {current.admin?.error}. Renseignez le jeton de service API Nova dans les paramètres.
                        </div>
                    ) : tab === 'stats' ? <NovaStats api={current.id} /> : tab === 'keys' ? <NovaKeys api={current.id} /> : <NovaAudit api={current.id} />}
                </div>
            )}

            <p className="text-[11px] text-slate-400">
                L'ancien accès Oracle direct de l'APM (requêtes SQL et synchronisations, sans appel depuis le 21/11/2026) reste consultable ici : <Link to="/database" className="underline">Oracle direct (obsolète)</Link>.
            </p>
        </div>
    );
};

const NovaSettings: React.FC<any> = ({ settings, onSaved }) => {
    const [form, setForm] = useState({ ...settings, service_token: '' });
    const [saving, setSaving] = useState(false);
    const save = async () => {
        setSaving(true);
        try { await axios.put(`${API}/settings`, form); const r = await axios.get(`${API}/settings`); onSaved(r.data); }
        catch (e) { alert(err(e)); } finally { setSaving(false); }
    };
    const setApi = (i: number, patch: any) => setForm({ ...form, apis: form.apis.map((a: any, j: number) => j === i ? { ...a, ...patch } : a) });
    return (
        <Panel title="Paramètres de connexion à API Nova" icon={Settings}>
            <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <p className="text-xs text-slate-600">Jeton de service de l'APM, défini côté API Nova (variable <code className="font-mono">APM_SERVICE_TOKEN</code> du fichier .env d'API-Nova). Il donne le rôle « admin » (gestion des clés, lecture du journal), jamais « super », et les actions sont tracées sous <code className="font-mono">service:apm</code>. Conservé chiffré dans l'APM.</p>
                    <label className="block text-[10px] font-black text-slate-500 uppercase">Jeton de service {settings.has_token ? <span className="normal-case font-medium text-emerald-700">(renseigné — laisser vide pour conserver)</span> : <span className="normal-case font-medium text-amber-700">(non renseigné)</span>}</label>
                    <input type="password" value={form.service_token} onChange={e => setForm({ ...form, service_token: e.target.value })} className="w-full text-sm font-mono border border-slate-300 rounded px-2 py-1.5" autoComplete="new-password" />
                    <label className="flex items-center gap-2 text-xs font-bold"><input type="checkbox" checked={!!form.is_enabled} onChange={e => setForm({ ...form, is_enabled: e.target.checked })} /> Intégration activée</label>
                </div>
                <div>
                    <p className="text-[10px] font-black text-slate-500 uppercase mb-1">API Nova connues</p>
                    <div className="space-y-1">
                        {form.apis.map((a: any, i: number) => (
                            <div key={a.id} className="flex items-center gap-2 text-xs">
                                <input type="checkbox" checked={!!a.is_enabled} onChange={e => setApi(i, { is_enabled: e.target.checked })} />
                                <span className="w-32 font-bold truncate">{a.name}</span>
                                <input value={a.base_url} onChange={e => setApi(i, { base_url: e.target.value })} className="flex-1 font-mono border border-slate-200 rounded px-1.5 py-1" />
                            </div>
                        ))}
                    </div>
                </div>
            </div>
            <div className="flex justify-end mt-3"><button onClick={save} disabled={saving} className="text-xs font-black text-white bg-blue-600 px-4 py-2 rounded">{saving ? 'Enregistrement…' : 'Enregistrer'}</button></div>
        </Panel>
    );
};

/** Demande d'une sous-clé API Nova pour une clé APM : lecture par défaut, écriture en option explicite. */
const RequestKey: React.FC<any> = ({ apis, onClose, onDone }) => {
    const [apps, setApps] = useState<any[]>([]);
    const [appId, setAppId] = useState('');
    const [api, setApi] = useState(apis.find((a: any) => a.admin?.ok)?.id || apis[0]?.id || '');
    const [env, setEnv] = useState('prod');
    const [cat, setCat] = useState<any>(null);
    const [scopes, setScopes] = useState<string[]>([]);
    const [perimetre, setPerimetre] = useState<Record<string, string>>({});
    const [allowWrite, setAllowWrite] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    useEffect(() => { axios.get(`${API_BASE_URL}/api/admin/external/apps`).then(r => setApps(r.data.filter((a: any) => a.is_active).sort((a: any, b: any) => a.name.localeCompare(b.name)))); }, []);
    useEffect(() => {
        if (!api) return;
        setCat(null); setScopes([]); setPerimetre({}); setError(null);
        axios.get(`${API}/apis/${api}/catalogue`).then(r => setCat(r.data)).catch(e => setError(err(e)));
    }, [api]);

    const isWrite = (s: any) => s.ecriture || String(s.id).endsWith(':write');
    const groups: Record<string, any[]> = {};
    for (const s of cat?.scopes || []) (groups[s.groupe || 'Autres'] = groups[s.groupe || 'Autres'] || []).push(s);
    const toggle = (id: string) => setScopes(scopes.includes(id) ? scopes.filter(x => x !== id) : [...scopes, id]);
    const applyPreset = (nom: string) => {
        const p = (cat?.presets || []).find((x: any) => x.nom === nom);
        if (!p) return;
        const list = (p.scopes || []).filter((id: string) => allowWrite || !isWrite((cat.scopes || []).find((s: any) => s.id === id) || { id }));
        setScopes(list);
        setPerimetre(Object.fromEntries(Object.entries(p.perimetre || {}).map(([k, v]: any) => [k, (v || []).join(', ')])));
    };

    const submit = async () => {
        if (!appId) return setError('Choisissez une clé APM');
        if (!scopes.length) return setError('Choisissez au moins un droit');
        const writes = scopes.filter(id => isWrite((cat.scopes || []).find((s: any) => s.id === id) || { id }));
        if (writes.length && !window.confirm(`Cette sous-clé pourra ÉCRIRE dans la base (${writes.join(', ')}). Confirmer ?`)) return;
        setSaving(true); setError(null);
        try {
            const perim = Object.fromEntries(Object.entries(perimetre).map(([k, v]) => [k, v.split(',').map(x => x.trim()).filter(Boolean)]).filter(([, v]) => (v as string[]).length));
            const r = await axios.post(`${API}/apps/${appId}/keys`, { api, environnement: env, scopes, perimetre: perim });
            onDone(r.data.updated ? 'Droits de la sous-clé existante mis à jour.' : 'Sous-clé créée et rattachée : l\'application peut appeler /api/v1/nova/' + api + '/… avec sa seule clé APM.');
        } catch (e) { setError(err(e)); setSaving(false); }
    };

    return (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" onClick={onClose}>
            <div className="bg-white rounded-lg w-full max-w-3xl max-h-[92vh] flex flex-col" onClick={e => e.stopPropagation()}>
                <div className="px-5 py-3 border-b border-slate-100 flex justify-between"><h3 className="font-black">Donner un accès Oracle (API Nova) à une clé APM</h3><button onClick={onClose}><X size={18} /></button></div>
                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                    <div className="grid grid-cols-3 gap-3">
                        <div>
                            <label className="text-[10px] font-black text-slate-500 uppercase">Clé APM</label>
                            <select value={appId} onChange={e => setAppId(e.target.value)} className="mt-1 w-full text-sm border border-slate-300 rounded px-2 py-1.5"><option value="">— choisir —</option>{apps.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                        </div>
                        <div>
                            <label className="text-[10px] font-black text-slate-500 uppercase">API Nova</label>
                            <select value={api} onChange={e => setApi(e.target.value)} className="mt-1 w-full text-sm border border-slate-300 rounded px-2 py-1.5">{apis.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                        </div>
                        <div>
                            <label className="text-[10px] font-black text-slate-500 uppercase">Base</label>
                            <select value={env} onChange={e => setEnv(e.target.value)} className="mt-1 w-full text-sm border border-slate-300 rounded px-2 py-1.5"><option value="prod">Production</option><option value="test">Test</option><option value="both">Les deux (en-tête X-Api-Env)</option></select>
                        </div>
                    </div>

                    {!cat ? (error ? null : <Loader2 className="animate-spin text-blue-600" />) : (
                        <>
                            <div className="flex items-center gap-3 flex-wrap">
                                {(cat.presets || []).length > 0 && (
                                    <select onChange={e => applyPreset(e.target.value)} defaultValue="" className="text-xs border border-slate-300 rounded px-2 py-1"><option value="" disabled>Appliquer un modèle…</option>{cat.presets.map((p: any) => <option key={p.nom} value={p.nom}>{p.nom}</option>)}</select>
                                )}
                                <label className="flex items-center gap-1.5 text-xs font-bold text-orange-800 ml-auto"><input type="checkbox" checked={allowWrite} onChange={e => { setAllowWrite(e.target.checked); if (!e.target.checked) setScopes(scopes.filter(id => !isWrite((cat.scopes || []).find((s: any) => s.id === id) || { id }))); }} /> Autoriser des droits en écriture</label>
                            </div>
                            <div className="border border-slate-200 rounded divide-y divide-slate-100">
                                {Object.entries(groups).map(([g, list]) => (
                                    <div key={g} className="px-3 py-2">
                                        <p className="text-[10px] font-black text-slate-400 uppercase mb-1">{g}</p>
                                        <div className="grid md:grid-cols-2 gap-x-4 gap-y-1">
                                            {list.map((s: any) => {
                                                const w = isWrite(s);
                                                const disabled = w && !allowWrite;
                                                return (
                                                    <label key={s.id} className={`flex items-start gap-2 text-xs ${disabled ? 'opacity-40' : 'cursor-pointer'}`} title={s.description}>
                                                        <input type="checkbox" disabled={disabled} checked={scopes.includes(s.id)} onChange={() => toggle(s.id)} className="mt-0.5" />
                                                        <span>
                                                            <span className={`text-[9px] font-black px-1 rounded mr-1 ${w ? 'bg-orange-100 text-orange-800' : 'bg-blue-100 text-blue-800'}`}>{w ? <><PenLine size={8} className="inline" /> ÉCRITURE</> : <><Eye size={8} className="inline" /> LECTURE</>}</span>
                                                            {s.sensible && <span className="text-[9px] font-black px-1 rounded mr-1 bg-rose-100 text-rose-800"><ShieldAlert size={8} className="inline" /> SENSIBLE</span>}
                                                            <span className="text-slate-800">{s.libelle}</span>
                                                            <span className="block text-[10px] text-slate-400">{s.description}</span>
                                                        </span>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ))}
                            </div>
                            {(cat.dimensions || []).length > 0 && (
                                <div>
                                    <p className="text-[10px] font-black text-slate-500 uppercase mb-1">Périmètre (facultatif : restreint les lignes visibles ; valeurs séparées par des virgules)</p>
                                    <div className="grid md:grid-cols-2 gap-2">
                                        {cat.dimensions.map((d: any) => (
                                            <label key={d.id} className="text-xs">
                                                <span className="font-bold text-slate-700">{d.libelle}</span> <span className="text-[10px] text-slate-400">{d.aide}</span>
                                                <input value={perimetre[d.id] || ''} onChange={e => setPerimetre({ ...perimetre, [d.id]: e.target.value })} className="mt-0.5 w-full border border-slate-200 rounded px-2 py-1 font-mono" placeholder="tout" />
                                            </label>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>
                <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-3 bg-slate-50/60">
                    <span className="text-[11px] text-slate-500 flex-1">{scopes.length} droit(s){cat && scopes.some(id => isWrite((cat.scopes || []).find((s: any) => s.id === id) || { id })) ? ', dont écriture' : ', lecture seule'}</span>
                    {error && <span className="text-xs font-bold text-rose-600">{error}</span>}
                    <button onClick={onClose} className="text-xs font-bold text-slate-600 px-3 py-2">Annuler</button>
                    <button onClick={submit} disabled={saving || !cat} className="text-xs font-black text-white bg-blue-600 disabled:bg-slate-300 px-4 py-2 rounded flex items-center gap-1">{saving && <Loader2 size={12} className="animate-spin" />}<Check size={12} /> Demander la sous-clé</button>
                </div>
            </div>
        </div>
    );
};

const NovaStats: React.FC<{ api: string }> = ({ api }) => {
    const [d, setD] = useState<any>(null);
    const [e, setE] = useState<string | null>(null);
    useEffect(() => { setD(null); axios.get(`${API}/apis/${api}/stats`, { params: { jours: 30 } }).then(r => setD(r.data)).catch(x => setE(err(x))); }, [api]);
    if (e) return <p className="text-xs text-rose-600">{e}</p>;
    if (!d) return <Loader2 className="animate-spin text-blue-600" />;
    const total = d.serie.reduce((n: number, x: any) => n + x.appels, 0);
    const errs = d.serie.reduce((n: number, x: any) => n + (x.erreurs || 0), 0);
    return (
        <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <Kpi label="Appels (30 j)" value={fmtNum(total)} sub={`${fmtNum(Math.round(total / 30))} / jour`} />
                <Kpi label="Erreurs (30 j)" value={fmtNum(errs)} tone={errs ? 'warn' : 'good'} />
                <Kpi label="Clés" value={d.cles.map((c: any) => `${c.n} ${STATUS_LBL[c.status] || c.status}`).join(' · ') || '0'} />
                <Kpi label="Expirent sous 30 j" value={d.expirent_bientot.length} tone={d.expirent_bientot.length ? 'warn' : 'default'} sub={d.expirent_bientot.map((k: any) => k.nom).join(', ')} />
            </div>
            <Panel title="Appels par jour" icon={BarChart3}><BarChart values={d.serie.map((x: any) => x.appels)} errors={d.serie.map((x: any) => x.erreurs)} labels={d.serie.map((x: any) => x.jour.slice(8, 10) + '/' + x.jour.slice(5, 7))} labelEvery={3} height={120} /></Panel>
            <div className="grid md:grid-cols-2 gap-3">
                <Panel title="Par application"><HBarList items={d.par_application.map((a: any) => ({ label: a.application, value: a.appels, errors: a.erreurs }))} /></Panel>
                <Panel title="Routes les plus appelées"><HBarList items={d.top_routes.map((r: any) => ({ label: `${r.method} ${r.path}`, value: r.n }))} /></Panel>
            </div>
        </div>
    );
};

const NovaKeys: React.FC<{ api: string }> = ({ api }) => {
    const [d, setD] = useState<any[] | null>(null);
    const [e, setE] = useState<string | null>(null);
    useEffect(() => { setD(null); axios.get(`${API}/apis/${api}/keys`).then(r => setD(r.data.data)).catch(x => setE(err(x))); }, [api]);
    if (e) return <p className="text-xs text-rose-600">{e}</p>;
    if (!d) return <Loader2 className="animate-spin text-blue-600" />;
    return (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
                <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60"><tr><th className="text-left px-3 py-2">Nom</th><th className="text-left px-2">Application</th><th className="text-left px-2">Préfixe</th><th className="text-left px-2">Base</th><th className="text-left px-2">Droits</th><th className="text-left px-2">Statut</th><th className="text-right px-2">Appels 7 j</th><th className="text-left px-3">Dernier usage</th></tr></thead>
                <tbody>
                    {d.map(k => {
                        const scopes: string[] = k.scopes || [];
                        const w = scopes.filter(s => s.endsWith(':write')).length;
                        return (
                            <tr key={k.id} className="border-t border-slate-100">
                                <td className="px-3 py-1.5 font-bold text-slate-900">{k.nom}{k.apm && <span className="ml-1 text-[9px] font-black text-indigo-700 bg-indigo-50 px-1 rounded">APM · {k.apm.app_name}</span>}</td>
                                <td className="px-2">{k.application || '—'}</td>
                                <td className="px-2 font-mono text-[10px] text-slate-500">{k.prefix}</td>
                                <td className="px-2">{k.environnement}</td>
                                <td className="px-2" title={scopes.join(', ')}>{scopes.length} {w ? <span className="text-[10px] font-black text-orange-700">({w} écr.)</span> : <span className="text-[10px] text-blue-700">lecture</span>}</td>
                                <td className="px-2"><span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${STATUS_CLS[k.status] || ''}`}>{STATUS_LBL[k.status] || k.status}</span></td>
                                <td className="px-2 text-right font-bold">{fmtNum(k.appels_7j)}{k.erreurs_7j ? <span className="text-rose-600"> ({k.erreurs_7j})</span> : null}</td>
                                <td className="px-3 text-slate-500">{k.last_used_at ? new Date(k.last_used_at).toLocaleString('fr-FR') : 'jamais'}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
};

const NovaAudit: React.FC<{ api: string }> = ({ api }) => {
    const [filters, setFilters] = useState({ application: '', statut: '', path: '', du: '', au: '', env: 'all' });
    const [offset, setOffset] = useState(0);
    const [d, setD] = useState<any>(null);
    const [e, setE] = useState<string | null>(null);
    const load = () => {
        setD(null); setE(null);
        const params: any = { limit: 100, offset, env: filters.env };
        for (const k of ['application', 'statut', 'path', 'du', 'au'] as const) if ((filters as any)[k]) params[k] = (filters as any)[k];
        axios.get(`${API}/apis/${api}/audit`, { params }).then(r => setD(r.data)).catch(x => setE(err(x)));
    };
    useEffect(() => { load(); }, [api, offset]);
    const set = (k: string, v: string) => setFilters({ ...filters, [k]: v });
    return (
        <div className="bg-white border border-slate-200 rounded-lg">
            <div className="px-3 py-2 border-b border-slate-100 flex flex-wrap gap-2 items-center text-xs">
                <input placeholder="Application" value={filters.application} onChange={e => set('application', e.target.value)} className="border border-slate-200 rounded px-2 py-1 w-36" />
                <input placeholder="Route contient…" value={filters.path} onChange={e => set('path', e.target.value)} className="border border-slate-200 rounded px-2 py-1 w-40" />
                <select value={filters.statut} onChange={e => set('statut', e.target.value)} className="border border-slate-200 rounded px-2 py-1"><option value="">Tous statuts</option><option value="ok">Succès</option><option value="erreurs">Erreurs</option></select>
                <select value={filters.env} onChange={e => set('env', e.target.value)} className="border border-slate-200 rounded px-2 py-1"><option value="all">Toutes bases</option><option value="prod">Production</option><option value="test">Test</option></select>
                <input type="date" value={filters.du} onChange={e => set('du', e.target.value)} className="border border-slate-200 rounded px-2 py-1" />
                <input type="date" value={filters.au} onChange={e => set('au', e.target.value)} className="border border-slate-200 rounded px-2 py-1" />
                <button onClick={() => { setOffset(0); load(); }} className="font-black text-white bg-blue-600 px-3 py-1 rounded">Filtrer</button>
            </div>
            {e ? <p className="p-3 text-xs text-rose-600">{e}</p> : !d ? <div className="p-4"><Loader2 className="animate-spin text-blue-600" /></div> : (
                <>
                    <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                            <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60"><tr><th className="text-left px-3 py-2">Date</th><th className="text-left px-2">Application</th><th className="text-left px-2">Utilisateur</th><th className="text-left px-2">Requête</th><th className="px-2">Statut</th><th className="text-right px-2">Durée</th><th className="text-left px-3">Base</th></tr></thead>
                            <tbody>
                                {d.data.map((a: any) => (
                                    <tr key={a.id} className="border-t border-slate-50" title={a.error || ''}>
                                        <td className="px-3 py-1 whitespace-nowrap text-slate-500">{new Date(a.ts).toLocaleString('fr-FR')}</td>
                                        <td className="px-2 font-bold text-slate-800">{a.client_app || a.application || '—'}</td>
                                        <td className="px-2 text-slate-600">{a.actor_name || a.actor_username || '—'}</td>
                                        <td className="px-2 max-w-[380px] truncate"><span className="font-black text-slate-400 mr-1">{a.method}</span>{a.path}{a.query ? <span className="text-slate-400">?{typeof a.query === 'string' ? a.query : new URLSearchParams(a.query).toString()}</span> : null}{a.requests > 1 ? <span className="text-slate-400"> ×{a.requests}</span> : null}</td>
                                        <td className="px-2 text-center"><span className={`font-black px-1.5 py-0.5 rounded ${a.status >= 400 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>{a.status}</span></td>
                                        <td className="px-2 text-right text-slate-500">{a.ms != null ? `${a.ms} ms` : '—'}</td>
                                        <td className="px-3 text-slate-500">{a.env}</td>
                                    </tr>
                                ))}
                                {d.data.length === 0 && <tr><td colSpan={7} className="p-4 text-center text-slate-400 italic">Aucun appel</td></tr>}
                            </tbody>
                        </table>
                    </div>
                    <div className="px-3 py-2 border-t border-slate-100 flex justify-end gap-2 text-xs">
                        <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))} className="px-2 py-1 border rounded disabled:opacity-40">Précédent</button>
                        <button disabled={!d.meta?.has_more} onClick={() => setOffset(offset + 100)} className="px-2 py-1 border rounded disabled:opacity-40">Suivant</button>
                    </div>
                </>
            )}
        </div>
    );
};

export default NovaPage;
