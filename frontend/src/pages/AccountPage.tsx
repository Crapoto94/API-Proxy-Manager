import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { UserCircle, ShieldCheck, ShieldOff, Loader2, Copy, Check, Smartphone, AlertTriangle } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { Panel } from '../components/Charts';

const API = `${API_BASE_URL}/api/me/2fa`;

/** Mon compte : activation de la double authentification par l'utilisateur lui-même. */
const AccountPage: React.FC<{ user: any }> = ({ user }) => {
    const [st, setSt] = useState<any>(null);
    const [setup, setSetup] = useState<any>(null);
    const [code, setCode] = useState('');
    const [codes, setCodes] = useState<string[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [disabling, setDisabling] = useState(false);

    const load = () => axios.get(API).then(r => setSt(r.data)).catch(e => setError(e.response?.data?.message || e.message));
    useEffect(() => { load(); }, []);
    const msg = (e: any) => setError(e.response?.data?.message || e.message);

    const start = async () => { setError(null); setBusy(true); try { setSetup((await axios.post(`${API}/setup`)).data); setCode(''); } catch (e) { msg(e); } finally { setBusy(false); } };
    const enable = async () => {
        setError(null); setBusy(true);
        try { const r = await axios.post(`${API}/enable`, { code }); setCodes(r.data.recovery_codes); setSetup(null); setCode(''); load(); }
        catch (e) { msg(e); } finally { setBusy(false); }
    };
    const disable = async () => {
        setError(null); setBusy(true);
        try { await axios.post(`${API}/disable`, { code }); setDisabling(false); setCode(''); load(); }
        catch (e) { msg(e); } finally { setBusy(false); }
    };

    return (
        <div className="space-y-4 max-w-3xl animate-in fade-in duration-300">
            <div>
                <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><UserCircle className="text-blue-600" /> Mon compte</h2>
                <p className="text-slate-500 text-sm font-medium">{user?.username} · {user?.role}{user?.is_ad ? ' · compte Active Directory' : ' · compte local'}</p>
            </div>
            {error && <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-3 py-2 rounded-md">{error}</div>}

            <Panel title="Double authentification" icon={ShieldCheck}>
                {!st ? <Loader2 className="animate-spin text-blue-600" /> : codes ? (
                    <div className="space-y-3">
                        <div className="text-sm font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-3 flex gap-2"><ShieldCheck size={18} /> Double authentification activée.</div>
                        <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded p-3 flex gap-2">
                            <AlertTriangle size={16} className="shrink-0" />
                            <span>Conservez ces <b>10 codes de secours</b> en lieu sûr (coffre-fort de mots de passe, papier sous clé). Chacun permet <b>une</b> connexion si vous n'avez plus votre téléphone. Ils ne seront plus affichés.</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 font-mono text-sm bg-slate-50 border border-slate-200 rounded p-3">{codes.map(c => <span key={c}>{c}</span>)}</div>
                        <div className="flex gap-2">
                            <button onClick={() => { navigator.clipboard.writeText(codes.join('\n')); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="text-xs font-black text-blue-700 bg-blue-50 px-3 py-1.5 rounded flex items-center gap-1">{copied ? <Check size={12} /> : <Copy size={12} />} Copier</button>
                            <button onClick={() => setCodes(null)} className="text-xs font-black text-white bg-slate-800 px-3 py-1.5 rounded">J'ai conservé mes codes</button>
                        </div>
                    </div>
                ) : st.enabled ? (
                    <div className="space-y-3 text-sm">
                        <p className="flex items-center gap-2 font-bold text-emerald-800"><ShieldCheck size={18} /> Activée depuis le {new Date(String(st.enabled_at).replace(' ', 'T') + 'Z').toLocaleDateString('fr-FR')}</p>
                        <p className="text-xs text-slate-600">À chaque connexion, un code à 6 chiffres de votre application d'authentification est demandé. Codes de secours restants : <b>{st.recovery_left}</b>.</p>
                        {!disabling ? (
                            <button onClick={() => { setDisabling(true); setCode(''); }} className="text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 px-3 py-1.5 rounded flex items-center gap-1"><ShieldOff size={12} /> Désactiver</button>
                        ) : (
                            <div className="flex items-center gap-2">
                                <input value={code} onChange={e => setCode(e.target.value)} placeholder="Code actuel ou code de secours" className="text-sm font-mono border border-slate-300 rounded px-2 py-1.5 w-60" autoFocus />
                                <button onClick={disable} disabled={busy || !code} className="text-xs font-black text-white bg-rose-600 disabled:bg-slate-300 px-3 py-2 rounded">Confirmer la désactivation</button>
                                <button onClick={() => setDisabling(false)} className="text-xs font-bold text-slate-500">Annuler</button>
                            </div>
                        )}
                    </div>
                ) : !setup ? (
                    <div className="space-y-3 text-sm">
                        <p className="text-slate-700">La double authentification n'est <b>pas activée</b> sur votre compte : la connexion se fait avec le seul mot de passe.</p>
                        <p className="text-xs text-slate-600">Une fois activée, un code à 6 chiffres affiché par une application d'authentification (Microsoft Authenticator, Google Authenticator, FreeOTP…) sera demandé à chaque connexion. Elle n'est obligatoire pour personne : vous l'activez quand vous êtes prêt.</p>
                        <button onClick={start} disabled={busy} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded flex items-center gap-1.5">{busy ? <Loader2 size={12} className="animate-spin" /> : <Smartphone size={14} />} Configurer la double authentification</button>
                    </div>
                ) : (
                    <div className="grid md:grid-cols-[240px_1fr] gap-4 items-start">
                        <img src={setup.qr} alt="QR code à scanner" className="border border-slate-200 rounded" width={220} height={220} />
                        <div className="space-y-3 text-sm">
                            <ol className="list-decimal ml-4 space-y-1 text-slate-700 text-xs">
                                <li>Ouvrez votre application d'authentification et ajoutez un compte en scannant ce QR code.</li>
                                <li>À défaut, saisissez la clé : <code className="font-mono bg-slate-100 px-1 break-all">{setup.secret}</code></li>
                                <li>Saisissez le code à 6 chiffres affiché pour confirmer.</li>
                            </ol>
                            <div className="flex items-center gap-2">
                                <input value={code} onChange={e => setCode(e.target.value)} placeholder="123456" inputMode="numeric" className="text-lg font-mono tracking-[0.3em] border border-slate-300 rounded px-3 py-1.5 w-40" autoFocus />
                                <button onClick={enable} disabled={busy || code.replace(/\s/g, '').length !== 6} className="text-xs font-black text-white bg-blue-600 disabled:bg-slate-300 px-4 py-2.5 rounded">Activer</button>
                                <button onClick={() => setSetup(null)} className="text-xs font-bold text-slate-500">Annuler</button>
                            </div>
                            <p className="text-[11px] text-slate-500">Tant que le code n'est pas confirmé, rien ne change pour votre connexion.</p>
                        </div>
                    </div>
                )}
            </Panel>
        </div>
    );
};

export default AccountPage;
