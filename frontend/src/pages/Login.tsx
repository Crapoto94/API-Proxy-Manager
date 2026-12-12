import React, { useState } from 'react';
import axios from 'axios';
import { ShieldCheck, User, Lock, AlertCircle, Loader2, KeyRound } from 'lucide-react';
import { API_BASE_URL, setApiBaseUrl } from '../config';
import { Settings } from 'lucide-react';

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
            setError(err.response?.data?.message
                || (!err.response ? `Serveur APM injoignable (${API_BASE_URL}) : vérifiez le réseau ou acceptez son certificat` : (mfa ? 'Code incorrect' : 'Identifiants invalides')));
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
                <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-lg p-6 sm:p-12 shadow-2xl overflow-hidden relative">
                    <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-blue-600 via-sky-400 to-blue-600"></div>
                    
                    <div className="flex flex-col items-center mb-10">
                        <div className="w-20 h-20 bg-blue-600 rounded-3xl flex items-center justify-center shadow-[0_0_30px_rgba(37,99,235,0.4)] mb-6 transform rotate-3 hover:rotate-0 transition-transform duration-300">
                            <ShieldCheck size={42} className="text-white" />
                        </div>
                        <h1 className="text-3xl font-black text-white tracking-tight">APM Console</h1>
                        <p className="text-slate-400 text-sm font-bold uppercase tracking-[0.2em] mt-2">DSI Hub Gateway</p>
                    </div>

                    <form onSubmit={handleSubmit} className="space-y-6">
                        {pwChange ? (
                        <div className="space-y-3">
                            <p className="text-sm text-slate-300 text-center">Le compte <b className="text-white">{pwChange.username}</b> utilise un mot de passe par défaut.<br /><span className="text-xs text-slate-400">Choisissez-en un nouveau : au moins 12 caractères, lettres et chiffres.</span></p>
                            <div className="relative group">
                                <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
                                <input type="password" autoComplete="new-password" autoFocus required minLength={12}
                                    className="w-full bg-white/5 border border-white/10 rounded-2xl py-4 pl-12 pr-4 text-white outline-none focus:border-blue-500/50 font-semibold"
                                    placeholder="Nouveau mot de passe" value={newPw} onChange={e => setNewPw(e.target.value)} />
                            </div>
                            <div className="relative group">
                                <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
                                <input type="password" autoComplete="new-password" required minLength={12}
                                    className="w-full bg-white/5 border border-white/10 rounded-2xl py-4 pl-12 pr-4 text-white outline-none focus:border-blue-500/50 font-semibold"
                                    placeholder="Confirmation" value={newPw2} onChange={e => setNewPw2(e.target.value)} />
                            </div>
                            <button type="button" onClick={() => { setPwChange(null); setError(''); }} className="text-[11px] font-bold text-slate-400 hover:text-blue-400">← Annuler</button>
                        </div>
                        ) : mfa ? (
                        <div className="space-y-2">
                            <p className="text-sm text-slate-300 text-center">Double authentification pour <b className="text-white">{mfa.username}</b>.<br /><span className="text-xs text-slate-400">Saisissez le code à 6 chiffres de votre application d'authentification, ou un code de secours.</span></p>
                            <div className="relative group">
                                <KeyRound className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 group-focus-within:text-blue-400 transition-colors" size={18} />
                                <input
                                    type="text" inputMode="numeric" autoComplete="one-time-code" autoFocus
                                    className="w-full bg-white/5 border border-white/10 rounded-2xl py-4 pl-12 pr-4 text-white outline-none focus:border-blue-500/50 focus:ring-4 ring-blue-500/10 transition-all font-mono text-lg tracking-[0.3em]"
                                    placeholder="123456"
                                    value={code}
                                    onChange={e => setCode(e.target.value)}
                                    required
                                />
                            </div>
                            <button type="button" onClick={() => { setMfa(null); setError(''); }} className="text-[11px] font-bold text-slate-400 hover:text-blue-400">← Changer de compte</button>
                        </div>
                        ) : (<>
                        <div className="space-y-2">
                            <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Utilisateur</label>
                            <div className="relative group">
                                <User className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 group-focus-within:text-blue-400 transition-colors" size={18} />
                                <input 
                                    type="text"
                                    className="w-full bg-white/5 border border-white/10 rounded-2xl py-4 pl-12 pr-4 text-white outline-none focus:border-blue-500/50 focus:ring-4 ring-blue-500/10 transition-all font-semibold"
                                    placeholder="Nom d'utilisateur"
                                    value={username}
                                    onChange={e => setUsername(e.target.value)}
                                    required
                                />
                            </div>
                        </div>

                        <div className="space-y-2">
                            <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Mot de passe</label>
                            <div className="relative group">
                                <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 group-focus-within:text-blue-400 transition-colors" size={18} />
                                <input 
                                    type="password"
                                    className="w-full bg-white/5 border border-white/10 rounded-2xl py-4 pl-12 pr-4 text-white outline-none focus:border-blue-500/50 focus:ring-4 ring-blue-500/10 transition-all font-semibold"
                                    placeholder="••••••••"
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                    required
                                />
                            </div>
                        </div>

                        </>)}

                        {error && (
                            <div className="flex items-center gap-2 text-rose-400 text-xs font-bold bg-rose-500/10 p-4 rounded-xl border border-rose-500/20 animate-in slide-in-from-top-2">
                                <AlertCircle size={14} />
                                <span>{error}</span>
                            </div>
                        )}

                        <button 
                            type="submit"
                            disabled={isLoading}
                            className="w-full bg-blue-600 hover:bg-blue-500 text-white font-black py-4 rounded-2xl shadow-[0_4px_20px_rgba(37,99,235,0.3)] hover:shadow-[0_4px_25px_rgba(37,99,235,0.4)] transition-all flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-70 disabled:active:scale-100"
                        >
                            {isLoading ? <Loader2 className="animate-spin" size={20} /> : (pwChange ? 'CHANGER ET ENTRER' : mfa ? 'VALIDER LE CODE' : 'SE CONNECTER')}
                        </button>
                    </form>

                    <div className="mt-10 pt-6 border-t border-white/5 flex flex-col items-center">
                        <button 
                            onClick={() => setShowSettings(!showSettings)}
                            className="flex items-center gap-2 text-[10px] font-black text-slate-500 hover:text-blue-400 transition-colors uppercase tracking-widest"
                        >
                            <Settings size={12} />
                            {showSettings ? 'Masquer les paramètres' : 'Paramètres de connexion'}
                        </button>

                        {showSettings && (
                            <div className="w-full mt-6 space-y-4 animate-in slide-in-from-bottom-2 duration-300">
                                <div className="space-y-2">
                                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1 text-left block">URL de l'API Backend</label>
                                    <input 
                                        type="text"
                                        className="w-full bg-white/5 border border-white/10 rounded-xl py-3 px-4 text-xs text-blue-300 outline-none focus:border-blue-500/30 transition-all font-mono"
                                        value={tempApiUrl}
                                        onChange={e => setTempApiUrl(e.target.value)}
                                        placeholder="http://192.168.1.50:8001"
                                    />
                                </div>
                                <button 
                                    onClick={handleSaveSettings}
                                    className="w-full py-2 bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 text-[10px] font-black rounded-xl border border-blue-500/20 transition-all uppercase tracking-widest"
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
