import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Network, Save, Shield, Server, Lock, X, ListChecks } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Notice, Loading } from '../components/ui';

const API = `${API_BASE_URL}/api`;

type Service = { id: string; scope: string; label: string; segments: string[] };
type Settings = { is_enabled: boolean; base_url: string; has_key: boolean; updated_at: string | null; updated_by: string | null; services: Service[] };
type TestResult = { joignable: boolean; http: number | null; erreur: string | null; ms: number; cle: { ok: boolean; message: string } | null };

const erreur = (e: unknown) => axios.isAxiosError(e) ? (e.response?.data?.error || e.message) : String(e);

/** Relais en lecture seule vers les services du DSIHUB (AppDSI), filtré par droit sur chaque clé APM. */
const DsihubSettings: React.FC = () => {
    const [s, setS] = useState<Settings | null>(null);
    const [cle, setCle] = useState('');
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [test, setTest] = useState<TestResult | null>(null);
    const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

    const load = () => axios.get(`${API}/admin/dsihub/settings`).then(r => setS(r.data)).catch(e => setStatus({ ok: false, msg: erreur(e) }));
    useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, []);

    const save = async () => {
        if (!s) return;
        setSaving(true); setStatus(null);
        try {
            await axios.put(`${API}/admin/dsihub/settings`, { is_enabled: s.is_enabled, base_url: s.base_url, api_key: cle || undefined });
            setCle(''); setStatus({ ok: true, msg: 'Paramètres enregistrés' }); load();
        } catch (e) { setStatus({ ok: false, msg: erreur(e) }); } finally { setSaving(false); }
    };

    const runTest = async () => {
        setTesting(true); setTest(null);
        try { setTest((await axios.post(`${API}/admin/dsihub/test`)).data); }
        catch (e) { setStatus({ ok: false, msg: erreur(e) }); } finally { setTesting(false); }
    };

    if (!s) return status ? <Notice tone="error">{status.msg}</Notice> : <Loading />;

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <PageHeader
                icon={Network}
                title="Services du DSIHUB"
                subtitle="Lecture des données du DSIHUB (tickets, parc, télécom…) par les applications, avec leur seule clé APM et un droit par service."
                actions={<>
                    <Badge tone={s.is_enabled ? 'emerald' : 'slate'}>{s.is_enabled ? 'Relais activé' : 'Relais désactivé'}</Badge>
                    <Button icon={Shield} loading={testing} onClick={runTest}>Tester la connexion</Button>
                    <Button variant="primary" icon={Save} loading={saving} onClick={save}>Enregistrer</Button>
                </>}
            />

            {status && (
                <Notice tone={status.ok ? 'ok' : 'error'}>
                    <div className="flex items-start gap-2">
                        <span className="flex-1 min-w-0 break-words font-bold">{status.msg}</span>
                        <button onClick={() => setStatus(null)} className="shrink-0 opacity-60 hover:opacity-100" aria-label="Fermer"><X size={14} /></button>
                    </div>
                </Notice>
            )}

            {test && (
                <Notice tone={test.joignable && test.cle?.ok ? 'ok' : test.joignable ? 'warn' : 'error'}>
                    <p className="font-bold">
                        {test.joignable ? `DSIHUB joignable (${test.ms} ms)` : `DSIHUB injoignable${test.erreur ? ` : ${test.erreur}` : test.http ? ` : HTTP ${test.http}` : ''}`}
                        {test.cle && <> · {test.cle.ok ? 'clé acceptée' : `clé refusée : ${test.cle.message}`}</>}
                    </p>
                </Notice>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card title="Connexion au DSIHUB" icon={Server}>
                    <div className="space-y-3">
                        <div className="flex items-center justify-between gap-3 px-3 py-2 bg-slate-50 rounded-md border border-slate-100">
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-slate-900">Relais vers le DSIHUB</p>
                                <p className="text-[11px] text-slate-500">Désactivé, les appels /api/v1/dsihub/… reçoivent une erreur 503.</p>
                            </div>
                            <Toggle checked={s.is_enabled} onChange={v => setS({ ...s, is_enabled: v })} label="Activer le relais" />
                        </div>
                        <Field label="Adresse du backend du DSIHUB" hint="Sans /api à la fin, par exemple http://10.103.130.106:3001">
                            <input className={`${inputCls} font-mono text-xs`} value={s.base_url} onChange={e => setS({ ...s, base_url: e.target.value })} />
                        </Field>
                    </div>
                </Card>

                <Card title="Clé de l'APM auprès du DSIHUB" icon={Lock}>
                    <div className="space-y-2">
                        <p className="text-xs text-slate-600">
                            Clé créée dans le DSIHUB (Admin → Clés API), périmètre <b>tous les modules</b>, permission <b>lecture</b>.
                            Elle reste dans l'APM, chiffrée : les applications ne la voient jamais.
                        </p>
                        <Badge tone={s.has_key ? 'emerald' : 'amber'}>{s.has_key ? 'Clé enregistrée' : 'Aucune clé enregistrée'}</Badge>
                        <Field label={s.has_key ? 'Remplacer la clé' : 'Clé du DSIHUB'} hint="Laisser vide pour conserver la clé enregistrée.">
                            <input type="password" className={`${inputCls} font-mono text-xs`} value={cle} onChange={e => setCle(e.target.value)} placeholder="dsk_…" autoComplete="new-password" />
                        </Field>
                        {s.updated_at && <p className="text-[11px] text-slate-500">Modifié le {new Date(s.updated_at.replace(' ', 'T') + 'Z').toLocaleString('fr-FR')}{s.updated_by ? ` par ${s.updated_by}` : ''}</p>}
                    </div>
                </Card>
            </div>

            <Card title={`Services relayés (${s.services.length})`} icon={ListChecks} bodyClassName="p-0">
                <div className="p-3 sm:p-4 text-xs text-slate-600 border-b border-slate-100">
                    Chaque service se donne sur une clé par son droit (page Clés API ou guichet de demande de clé, groupe « DSIHUB »).
                    Appel : <code className="bg-slate-100 px-1 rounded">GET /api/v1/dsihub/&lt;chemin du DSIHUB sans /api&gt;</code>,
                    par exemple <code className="bg-slate-100 px-1 rounded">/api/v1/dsihub/tickets</code>. Lecture seule.
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <caption className="sr-only">Services du DSIHUB relayés par l'APM et droit à accorder pour chacun</caption>
                        <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                            <tr>
                                <th scope="col" className="text-left px-3 py-2">Service</th>
                                <th scope="col" className="text-left px-3 py-2">Droit à accorder</th>
                                <th scope="col" className="text-left px-3 py-2">Chemins</th>
                            </tr>
                        </thead>
                        <tbody>
                            {s.services.map(d => (
                                <tr key={d.id} className="border-t border-slate-100">
                                    <td className="px-3 py-2 font-semibold text-slate-800">{d.label}</td>
                                    <td className="px-3 py-2 font-mono text-xs">{d.id}</td>
                                    <td className="px-3 py-2 font-mono text-xs text-slate-600">{d.segments.map(x => `/api/v1/dsihub/${x}`).join(', ')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </Card>
        </div>
    );
};

export default DsihubSettings;
