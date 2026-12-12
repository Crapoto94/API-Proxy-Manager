import React, { useState } from 'react';
import axios from 'axios';
import { ShieldCheck, User, Lock, AlertCircle, Loader2, KeyRound } from 'lucide-react';
import { API_BASE_URL, setApiBaseUrl } from '../config';
import { Settings, ServerCrash } from 'lucide-react';
import { useActiveBackend } from '../failover';

const Login: React.FC<{ onLogin: (token: string, user: any) => void }> = ({ onLogin }) => {
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [tempApiUrl, setTempApiUrl] = useState(API_BASE_URL);
    const [mfa, setMfa] = useState<{ token: string; username: string } | null>(null);
    const [code, setCode] = useState('');
    // Compte local au mot de passe par défaut : changement obligatoire avant d'entrer
    const [pwChange, setPwChange] = useState<{ token: string; username: string } | null>(null);
    const [newPw, setNewPw] = useState('');
    const [newPw2, setNewPw2] = useState('');
    // Backend en cours : la bascule vers un secours est faite par l'intercepteur (failover.ts)
    const { active: backend, backup: onBackup } = useActiveBackend();

    const handleSaveSettings = () => {
        setApiBaseUrl(tempApiUrl);
        setShowSettings(false);
        window.location.reload();
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsLoading(true);
        setError('');
        
        try {
            if (pwChange) {
                if (newPw !== newPw2) { setError('Les deux saisies diffèrent'); return; }
                const res = await axios.post(`${API_BASE_URL}/api/auth/change-password`, { change_token: pwChange.token, new_password: newPw });
                setPwChange(null); setNewPw(''); setNewPw2('');
                if (res.data.mfa_required) { setMfa({ token: res.data.mfa_token, username: res.data.username }); setCode(''); return; }
                onLogin(res.data.token, res.data.user);
                return;
            }
            if (mfa) {
                const res = await axios.post(`${API_BASE_URL}/api/auth/login/mfa`, { mfa_token: mfa.token, code });
                onLogin(res.data.token, res.data.user);
                return;
            }
            const res = await axios.post(`${API_BASE_URL}/api/auth/login`, { username, password });
            if (res.data.must_change_password) {
                setPwChange({ token: res.data.change_token, username: res.data.username }); setPassword('');
                return;
            }
            if (res.data.mfa_required) {
                // Compte protégé par la double authentification : 2e étape
                setMfa({ token: res.data.mfa_token, username: res.data.username }); setPassword(''); setCode('');
                return;
            }
            onLogin(res.data.token, res.data.user);
        } catch (err: any) {
            const st = err.response?.status;
            const unreachable = !err.response || st === 502 || st === 504 || (st === 503 && !err.response?.data?.message);
            setError(unreachable
                ? `Serveur APM injoignable (${backend.base || API_BASE_URL}) : vérifiez le réseau ou acceptez son certificat`
                : (err.response?.data?.message || (mfa ? 'Code incorrect' : 'Identifiants invalides')));
            if (pwChange && err.response?.status === 401) setPwChange(null);
            if (mfa && [401, 429].includes(err.response?.status) && /expirée|essais|reconnectez/i.test(err.response?.data?.message || '')) setMfa(null);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="min-h-screen bg-[#0f172a] flex items-center justify-center p-3 sm:p-6 bg-glow">
            <style>{`
                .bg-glow {
                    background-image: 
                        radial-gradient(circle at 10% 20%, rgba(59, 130, 246, 0.05) 0%, transparent 40%),
                        radial-gradient(circle at 90% 80%, rgba(37, 99, 235, 0.05) 0%, transparent 40%);
                }
            `}</style>
            
            <div className="w-full max-w-md animate-in fade-in zoom-in duration-500">
                <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-lg p-6 sm:p-10 shadow-xl overflow-hidden relative">
                    <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-blue-600 via-sky-400 to-blue-600"></div>
                    
                    <div className="flex flex-col items-center mb-8">
                        <div className="w-14 h-14 bg-blue-600 rounded-xl flex items-center justify-center shadow-[0_0_24px_rgba(37,99,235,0.35)] mb-4">
                            <ShieldCheck size={30} className="text-white" />
                        </div>
                        <h1 className="text-2xl font-black text-white tracking-tight">APM Console</h1>
                        <p className="text-slate-400 text-xs font-bold uppercase tracking-[0.2em] mt-1">DSI Hub Gateway</p>
                    </div>

                    {onBackup && (
                        <div className="mb-5 flex gap-2 text-xs font-semibold text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-md px-3 py-2">
                            <ServerCrash size={14} className="shrink-0 mt-0.5 text-amber-400" />
                            <span>Le backend principal ne répond pas : connexion via le backend de secours « {backend.name} ». Vos données sont synchronisées.</span>
                        </div>
                    )}

                    <form onSubmit={handleSubmit} className="space-y-4">
                        {pwChange ? (
                        <div className="space-y-3">
                            <p className="text-sm text-slate-300 text-center">Le compte <b className="text-white">{pwChange.username}</b> utilise un mot de passe par défaut.<br /><span className="text-xs text-slate-400">Choisissez-en un nouveau : au moins 12 caractères, lettres et chiffres.</span></p>
                            <div className="relative group">
                                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" size={16} />
                                <input type="password" autoComplete="new-password" autoFocus required minLength={12}
                                    className="w-full bg-white/5 border border-white/10 rounded-md py-3 pl-11 pr-4 text-sm text-white outline-none focus:border-blue-500/50 font-semibold"
                                    placeholder="Nouveau mot de passe" value={newPw} onChange={e => setNewPw(e.target.value)} />
                            </div>
                            <div className="relative group">
                                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" size={16} />
                                <input type="password" autoComplete="new-password" required minLength={12}
                                    className="w-full bg-white/5 border border-white/10 rounded-md py-3 pl-11 pr-4 text-sm text-white outline-none focus:border-blue-500/50 font-semibold"
                                    placeholder="Confirmation" value={newPw2} onChange={e => setNewPw2(e.target.value)} />
                            </div>
                            <button type="button" onClick={() => { setPwChange(null); setError(''); }} className="text-[11px] font-bold text-slate-400 hover:text-blue-400">← Annuler</button>
                        </div>
                        ) : mfa ? (
                        <div className="space-y-2">
                            <p className="text-sm text-slate-300 text-center">Double authentification pour <b className="text-white">{mfa.username}</b>.<br /><span className="text-xs text-slate-400">Saisissez le code à 6 chiffres de votre application d'authentification, ou un code de secours.</span></p>
                            <div className="relative group">
                                <KeyRound className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500 group-focus-within:text-blue-400 transition-colors" size={16} />
                                <input
                                    type="text" inputMode="numeric" autoComplete="one-time-code" autoFocus
                                    className="w-full bg-white/5 border border-white/10 rounded-md py-3 pl-11 pr-4 text-sm text-white outline-none focus:border-blue-500/50 focus:ring-4 ring-blue-500/10 transition-all font-mono text-lg tracking-[0.3em]"
                                    placeholder="123456"
                                    value={code}
                                    onChange={e => setCode(e.target.value)}
                                    required
                                />
                            </div>
                            <button type="button" onClick={() => { setMfa(null); setError(''); }} className="text-[11px] font-bold text-slate-400 hover:text-blue-400">← Changer de compte</button>
                        </div>
                        ) : (<>
                        <div className="space-y-1">
                            <label className="text-[10px] font-black text-slate-500 uppercase tracking-wide">Utilisateur</label>
                            <div className="relative group">
                                <User className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500 group-focus-within:text-blue-400 transition-colors" size={16} />
                                <input 
                                    type="text"
                                    className="w-full bg-white/5 border border-white/10 rounded-md py-3 pl-11 pr-4 text-sm text-white outline-none focus:border-blue-500/50 focus:ring-4 ring-blue-500/10 transition-all font-semibold"
                                    placeholder="Nom d'utilisateur"
                                    value={username}
                                    onChange={e => setUsername(e.target.value)}
                                    required
                                />
                            </div>
                        </div>

                        <div className="space-y-1">
                            <label className="text-[10px] font-black text-slate-500 uppercase tracking-wide">Mot de passe</label>
                            <div className="relative group">
                                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500 group-focus-within:text-blue-400 transition-colors" size={16} />
                                <input 
                                    type="password"
                                    className="w-full bg-white/5 border border-white/10 rounded-md py-3 pl-11 pr-4 text-sm text-white outline-none focus:border-blue-500/50 focus:ring-4 ring-blue-500/10 transition-all font-semibold"
                                    placeholder="••••••••"
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                    required
                                />
                            </div>
                        </div>

                        </>)}

                        {error && (
                            <div className="flex items-start gap-2 text-rose-300 text-xs font-bold bg-rose-500/10 px-3 py-2 rounded-md border border-rose-500/20 animate-in slide-in-from-top-2">
                                <AlertCircle size={14} className="shrink-0 mt-0.5" />
                                <span>{error}</span>
                            </div>
                        )}

                        <button 
                            type="submit"
                            disabled={isLoading}
                            className="w-full bg-blue-600 hover:bg-blue-500 text-white text-sm font-black py-3 rounded-md shadow-[0_4px_16px_rgba(37,99,235,0.25)] transition-all flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-70 disabled:active:scale-100"
                        >
                            {isLoading ? <Loader2 className="animate-spin" size={18} /> : (pwChange ? 'CHANGER ET ENTRER' : mfa ? 'VALIDER LE CODE' : 'SE CONNECTER')}
                        </button>
                    </form>

                    <div className="mt-4 flex items-center justify-center gap-1.5 text-[10px] font-bold text-slate-500" title={backend.base}>
                        <span className={`w-1.5 h-1.5 rounded-full ${onBackup ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.6)]' : 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.6)]'}`} />
                        <span>Backend : {backend.name}{onBackup ? ' (secours)' : ''}</span>
                    </div>

                    <div className="mt-6 pt-5 border-t border-white/5 flex flex-col items-center">
                        <button 
                            onClick={() => setShowSettings(!showSettings)}
                            className="flex items-center gap-2 text-[10px] font-black text-slate-500 hover:text-blue-400 transition-colors uppercase tracking-widest"
                        >
                            <Settings size={12} />
                            {showSettings ? 'Masquer les paramètres' : 'Paramètres de connexion'}
                        </button>

                        {showSettings && (
                            <div className="w-full mt-4 space-y-3 animate-in slide-in-from-bottom-2 duration-300">
                                <div className="space-y-2">
                                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1 text-left block">URL de l'API Backend</label>
                                    <input 
                                        type="text"
                                        className="w-full bg-white/5 border border-white/10 rounded-md py-2.5 px-3 text-xs text-blue-300 outline-none focus:border-blue-500/30 transition-all font-mono"
                                        value={tempApiUrl}
                                        onChange={e => setTempApiUrl(e.target.value)}
                                        placeholder="http://192.168.1.50:8001"
                                    />
                                </div>
                                <button 
                                    onClick={handleSaveSettings}
                                    className="w-full py-2 bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 text-[10px] font-black rounded-md border border-blue-500/20 transition-all uppercase tracking-widest"
                                >
                                    Appliquer et Recharger
                                </button>
                                <p className="text-[9px] text-slate-600 text-center uppercase font-bold tracking-tighter">
                                    L'URL est mémorisée dans votre navigateur.
                                </p>
                            </div>
                        )}

                        {!showSettings && (
                            <p className="text-slate-500 text-[10px] font-medium mt-4 text-center">
                                Accès restreint à l'administration technique.<br/>
                                Contactez la DSI pour toute demande d'accès.
                            </p>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default Login;
