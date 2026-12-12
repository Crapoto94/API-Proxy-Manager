import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import {
    Users, UserPlus, Search, Shield, ShieldCheck, ShieldOff, Trash2, Pencil, X, Loader2, Power, RotateCcw,
    AlertTriangle, KeyRound, Plus, Check, Building2, Lock
} from 'lucide-react';
import { API_BASE_URL } from '../config';

const API = `${API_BASE_URL}/api`;

interface User {
    id: number; username: string; email: string; role: string; is_ad: number;
    totp_enabled?: boolean; totp_enabled_at?: string | null; recovery_left?: number | null;
    last_login?: string | null; default_password?: boolean;
    is_disabled?: boolean; disabled_at?: string | null; disabled_by?: string | null; created_at?: string | null;
}
interface Role { id: number; name: string; permissions: string[] }

/** Pages de la console qu'un rôle peut ouvrir (les administrateurs ont tout). */
const PAGES: { route: string; label: string; group: string }[] = [
    { route: '/', label: 'Tableau de bord', group: 'Suivi' },
    { route: '/usage', label: 'Analyse des usages', group: 'Suivi' },
    { route: '/logs', label: 'Logs Proxy', group: 'Suivi' },
    { route: '/architecture', label: 'Architecture & flux', group: 'Suivi' },
    { route: '/audit', label: "Journal d'administration", group: 'Suivi' },
    { route: '/mail-settings', label: 'Mails SMTP', group: 'Services' },
    { route: '/frizbi-settings', label: 'SMS Frizbi', group: 'Services' },
    { route: '/calendar', label: 'Calendrier & fermetures', group: 'Services' },
    { route: '/directory', label: 'Annuaire AD', group: 'Services' },
    { route: '/o365', label: 'Messagerie O365', group: 'Services' },
    { route: '/sophos', label: 'Antispam Sophos', group: 'Services' },
    { route: '/nova', label: 'API Nova (Oracle)', group: 'Services' },
    { route: '/dsihub', label: 'Services du DSIHUB', group: 'Services' },
    { route: '/database', label: 'Oracle direct (obsolète)', group: 'Services' },
    { route: '/sql', label: 'SQL Explorer', group: 'Services' },
    { route: '/apps', label: 'Clés API', group: 'Administration' },
    { route: '/users', label: 'Utilisateurs & rôles', group: 'Administration' },
    { route: '/security', label: 'Sécurité, proxies & haute disponibilité', group: 'Administration' },
    { route: '/key-requests', label: 'Demandes de clés', group: 'Administration' },
    { route: '/api-docs', label: 'Documentation API', group: 'Administration' },
];

const utc = (v?: string | null) => v ? new Date(v.replace(' ', 'T') + (v.length <= 19 ? 'Z' : '')) : null;
const ago = (v?: string | null) => {
    const d = utc(v); if (!d) return 'jamais';
    const s = (Date.now() - d.getTime()) / 1000;
    if (s < 3600) return `il y a ${Math.max(1, Math.round(s / 60))} min`;
    if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
    if (s < 86400 * 30) return `il y a ${Math.round(s / 86400)} j`;
    return d.toLocaleDateString('fr-FR');
};

const Badge: React.FC<{ tone: 'slate' | 'blue' | 'amber' | 'emerald' | 'rose' | 'violet'; children: React.ReactNode; title?: string }> = ({ tone, children, title }) => {
    const c = { slate: 'bg-slate-100 text-slate-600', blue: 'bg-blue-50 text-blue-700', amber: 'bg-amber-50 text-amber-800', emerald: 'bg-emerald-50 text-emerald-700', rose: 'bg-rose-50 text-rose-700', violet: 'bg-violet-50 text-violet-700' }[tone];
    return <span title={title} className={`inline-flex items-center gap-1 text-[10px] font-black px-1.5 py-0.5 rounded whitespace-nowrap ${c}`}>{children}</span>;
};

const UserSettings: React.FC = () => {
    const [tab, setTab] = useState<'users' | 'roles'>('users');
    const [users, setUsers] = useState<User[]>([]);
    const [roles, setRoles] = useState<Role[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<'all' | 'admin' | 'no2fa' | 'disabled'>('all');
    const [editing, setEditing] = useState<User | 'new' | null>(null);
    const [editingRole, setEditingRole] = useState<Role | 'new' | null>(null);
    const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);
    const [busy, setBusy] = useState<number | null>(null);

    const notify = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 4000); };
    const load = async () => {
        try {
            const [u, r] = await Promise.all([axios.get(`${API}/users`), axios.get(`${API}/users/roles`)]);
            setUsers(u.data); setRoles(r.data);
        } catch (e: any) { notify(false, e.response?.data?.message || e.message); }
        finally { setLoading(false); }
    };
    useEffect(() => { load(); }, []);

    const act = async (u: User, fn: () => Promise<any>, okMsg: string) => {
        setBusy(u.id);
        try { await fn(); notify(true, okMsg); await load(); }
        catch (e: any) { notify(false, e.response?.data?.message || e.message); }
        finally { setBusy(null); }
    };
    const toggleDisabled = (u: User) => {
        const off = !u.is_disabled;
        if (off && !window.confirm(`Désactiver le compte « ${u.username} » ?\nIl ne pourra plus se connecter et ses sessions en cours seront coupées. Le compte n'est pas supprimé : vous pourrez le réactiver.`)) return;
        act(u, () => axios.post(`${API}/users/${u.id}/disable`, { disabled: off }), off ? `Compte « ${u.username} » désactivé` : `Compte « ${u.username} » réactivé`);
    };
    const reset2fa = (u: User) => {
        if (!window.confirm(`Réinitialiser la double authentification de « ${u.username} » ?\nÀ utiliser si la personne a perdu son téléphone : elle se connectera avec son seul mot de passe, puis pourra la réactiver depuis « Mon compte ».`)) return;
        act(u, () => axios.post(`${API}/users/${u.id}/2fa/reset`), 'Double authentification réinitialisée');
    };
    const remove = (u: User) => {
        if (!window.confirm(`Supprimer définitivement le compte « ${u.username} » ?\nIrréversible : en cas de doute, préférez « Désactiver ».`)) return;
        act(u, () => axios.delete(`${API}/users/${u.id}`), `Compte « ${u.username} » supprimé`);
    };

    const stats = useMemo(() => {
        const active = users.filter(u => !u.is_disabled);
        return {
            total: users.length, active: active.length, disabled: users.length - active.length,
            admins: active.filter(u => u.role === 'admin').length,
            mfa: active.filter(u => u.totp_enabled).length,
            adminsNo2fa: active.filter(u => u.role === 'admin' && !u.totp_enabled),
            defaultPw: users.filter(u => u.default_password && !u.is_disabled),
        };
    }, [users]);

    const rows = useMemo(() => users
        .filter(u => !search || `${u.username} ${u.email || ''} ${u.role}`.toLowerCase().includes(search.toLowerCase()))
        .filter(u => filter === 'all' || (filter === 'admin' ? u.role === 'admin' : filter === 'disabled' ? u.is_disabled : (!u.totp_enabled && !u.is_disabled)))
        .sort((a, b) => Number(!!a.is_disabled) - Number(!!b.is_disabled) || Number(b.role === 'admin') - Number(a.role === 'admin') || a.username.localeCompare(b.username)), [users, search, filter]);

    if (loading) return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-blue-600" size={32} /></div>;

    const actions = (u: User) => (
        <div className="flex items-center justify-end gap-0.5">
            {busy === u.id && <Loader2 size={14} className="animate-spin text-blue-600 mr-1" />}
            <button onClick={() => setEditing(u)} className="p-2 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded" title="Modifier"><Pencil size={15} /></button>
            {u.totp_enabled && <button onClick={() => reset2fa(u)} className="p-2 text-slate-500 hover:text-amber-700 hover:bg-amber-50 rounded" title="Réinitialiser la double authentification"><RotateCcw size={15} /></button>}
            <button onClick={() => toggleDisabled(u)} className={`p-2 rounded ${u.is_disabled ? 'text-emerald-600 hover:bg-emerald-50' : 'text-slate-500 hover:text-amber-700 hover:bg-amber-50'}`} title={u.is_disabled ? 'Réactiver' : 'Désactiver'}><Power size={15} /></button>
            <button onClick={() => remove(u)} className="p-2 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded" title="Supprimer"><Trash2 size={15} /></button>
        </div>
    );
    const badges = (u: User) => (
        <>
            <Badge tone={u.role === 'admin' ? 'blue' : 'slate'}>{u.role === 'admin' ? <Shield size={10} /> : null}{u.role}</Badge>
            <Badge tone="slate" title={u.is_ad ? 'Mot de passe vérifié par l\'Active Directory' : 'Mot de passe stocké dans l\'APM'}>{u.is_ad ? <><Building2 size={10} />AD</> : <><Lock size={10} />local</>}</Badge>
            {u.totp_enabled
                ? <Badge tone="emerald" title={`Activée${u.totp_enabled_at ? ' le ' + utc(u.totp_enabled_at)!.toLocaleDateString('fr-FR') : ''} · ${u.recovery_left ?? 0} code(s) de secours`}><ShieldCheck size={10} />2FA</Badge>
                : <Badge tone={u.role === 'admin' ? 'amber' : 'slate'}><ShieldOff size={10} />sans 2FA</Badge>}
            {u.default_password && <Badge tone="rose">mot de passe par défaut</Badge>}
            {u.is_disabled && <Badge tone="rose" title={u.disabled_by ? `par ${u.disabled_by}` : ''}>désactivé{u.disabled_at ? ` le ${utc(u.disabled_at)!.toLocaleDateString('fr-FR')}` : ''}</Badge>}
        </>
    );

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <div className="flex items-end justify-between gap-3 flex-wrap">
                <div>
                    <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2"><Users className="text-blue-600" /> Utilisateurs & rôles</h2>
                    <p className="text-slate-500 text-sm font-medium">
                        {stats.active} compte(s) actif(s) · {stats.admins} administrateur(s) · {stats.mfa} / {stats.active} en double authentification
                        {stats.disabled > 0 && <> · {stats.disabled} désactivé(s)</>}
                    </p>
                </div>
                <button onClick={() => tab === 'users' ? setEditing('new') : setEditingRole('new')} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 px-3 py-2 rounded-md flex items-center gap-1.5">
                    {tab === 'users' ? <><UserPlus size={14} /> Nouveau compte</> : <><Plus size={14} /> Nouveau rôle</>}
                </button>
            </div>

            {(stats.defaultPw.length > 0 || stats.adminsNo2fa.length > 0) && (
                <div className="space-y-2">
                    {stats.defaultPw.length > 0 && <div className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md px-3 py-2 flex gap-2"><AlertTriangle size={14} className="shrink-0 mt-0.5" /><span>Mot de passe par défaut : <b>{stats.defaultPw.map(u => u.username).join(', ')}</b>. Il devra être changé à la prochaine connexion.</span></div>}
                    {stats.adminsNo2fa.length > 0 && <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 flex gap-2"><ShieldOff size={14} className="shrink-0 mt-0.5" /><span>Administrateurs sans double authentification : <b>{stats.adminsNo2fa.map(u => u.username).join(', ')}</b>. Chacun peut l'activer depuis « Mon compte ».</span></div>}
                </div>
            )}

            <div className="flex border-b border-slate-200 gap-1">
                {([['users', 'Comptes', Users, users.length], ['roles', 'Rôles', Shield, roles.length]] as const).map(([v, l, I, n]) => (
                    <button key={v} onClick={() => setTab(v)} className={`px-3 py-2 text-sm font-bold flex items-center gap-1.5 border-b-2 -mb-px ${tab === v ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
                        <I size={15} />{l}<span className="text-[10px] font-black text-slate-400">{n}</span>
                    </button>
                ))}
            </div>

            {tab === 'users' && (
                <div className="bg-white rounded-lg border border-slate-200">
                    <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2 flex-wrap">
                        <div className="relative flex-1 min-w-[180px] max-w-xs">
                            <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Rechercher un compte…" className="w-full text-xs border border-slate-200 rounded pl-7 pr-2 py-1.5" />
                        </div>
                        <div className="flex flex-wrap border border-slate-200 rounded overflow-hidden">
                            {([['all', 'Tous'], ['admin', 'Admins'], ['no2fa', 'Sans 2FA'], ['disabled', 'Désactivés']] as const).map(([v, l]) => (
                                <button key={v} onClick={() => setFilter(v)} className={`px-2.5 py-1 text-[11px] font-bold ${filter === v ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{l}</button>
                            ))}
                        </div>
                    </div>

                    {/* Ordinateur : tableau */}
                    <table data-desktop-only className="hidden md:table w-full text-xs">
                        <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                            <tr><th className="text-left px-3 py-2">Compte</th><th className="text-left px-2">Accès</th><th className="text-left px-2">Dernière connexion</th><th className="text-right px-3">Actions</th></tr>
                        </thead>
                        <tbody>
                            {rows.map(u => (
                                <tr key={u.id} className={`border-t border-slate-100 hover:bg-slate-50 ${u.is_disabled ? 'opacity-60' : ''}`}>
                                    <td className="px-3 py-2">
                                        <button onClick={() => setEditing(u)} className="font-bold text-slate-900 hover:text-blue-700 text-left">{u.username}</button>
                                        <div className="text-[11px] text-slate-500">{u.email || '—'}</div>
                                    </td>
                                    <td className="px-2"><div className="flex flex-wrap gap-1">{badges(u)}</div></td>
                                    <td className="px-2 text-slate-500 whitespace-nowrap" title={utc(u.last_login)?.toLocaleString('fr-FR') || ''}>{ago(u.last_login)}</td>
                                    <td className="px-3">{actions(u)}</td>
                                </tr>
                            ))}
                            {rows.length === 0 && <tr><td colSpan={4} className="p-6 text-center text-slate-400 italic">Aucun compte</td></tr>}
                        </tbody>
                    </table>

                    {/* Smartphone : cartes */}
                    <div className="md:hidden divide-y divide-slate-100">
                        {rows.map(u => (
                            <div key={u.id} className={`px-3 py-2.5 ${u.is_disabled ? 'opacity-60' : ''}`}>
                                <div className="flex items-start gap-2">
                                    <button onClick={() => setEditing(u)} className="flex-1 min-w-0 text-left">
                                        <div className="font-bold text-sm text-slate-900 truncate">{u.username}</div>
                                        <div className="text-[11px] text-slate-500 truncate">{u.email || '—'} · {ago(u.last_login)}</div>
                                    </button>
                                </div>
                                <div className="flex flex-wrap gap-1 mt-1.5">{badges(u)}</div>
                                <div className="mt-1 -mr-2">{actions(u)}</div>
                            </div>
                        ))}
                        {rows.length === 0 && <p className="p-6 text-center text-slate-400 italic text-xs">Aucun compte</p>}
                    </div>
                </div>
            )}

            {tab === 'roles' && (
                <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
                    <div className="bg-white rounded-lg border border-blue-200 p-3">
                        <div className="flex items-center gap-2"><Shield size={15} className="text-blue-600" /><span className="font-black text-sm text-slate-900">admin</span><Badge tone="blue">intégré</Badge></div>
                        <p className="text-xs text-slate-500 mt-1">Accès complet à la console, y compris les comptes, les clés et la sécurité.</p>
                        <p className="text-[11px] text-slate-400 mt-2">{users.filter(u => u.role === 'admin' && !u.is_disabled).length} compte(s)</p>
                    </div>
                    {roles.filter(r => r.name !== 'admin').map(r => {
                        const n = users.filter(u => u.role === r.name && !u.is_disabled).length;
                        return (
                            <div key={r.id} className="bg-white rounded-lg border border-slate-200 p-3">
                                <div className="flex items-center gap-2">
                                    <KeyRound size={15} className="text-slate-500" />
                                    <span className="font-black text-sm text-slate-900 flex-1 truncate">{r.name}</span>
                                    <button onClick={() => setEditingRole(r)} className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded" title="Modifier"><Pencil size={14} /></button>
                                    <button onClick={async () => {
                                        if (!window.confirm(`Supprimer le rôle « ${r.name} » ?${n ? ` ${n} compte(s) l'utilisent et perdront ces accès.` : ''}`)) return;
                                        try { await axios.delete(`${API}/users/roles/${r.id}`); notify(true, 'Rôle supprimé'); load(); } catch (e: any) { notify(false, e.response?.data?.message || e.message); }
                                    }} className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded" title="Supprimer"><Trash2 size={14} /></button>
                                </div>
                                <div className="flex flex-wrap gap-1 mt-2">
                                    {r.permissions.includes('*') ? <Badge tone="amber">toutes les pages</Badge>
                                        : r.permissions.length ? r.permissions.map(p => <Badge key={p} tone="slate">{PAGES.find(x => x.route === p)?.label || p}</Badge>)
                                            : <span className="text-xs text-slate-400 italic">aucune page</span>}
                                </div>
                                <p className="text-[11px] text-slate-400 mt-2">{n} compte(s)</p>
                            </div>
                        );
                    })}
                </div>
            )}

            {editing && <UserEditor user={editing === 'new' ? null : editing} roles={roles} onClose={() => setEditing(null)} onSaved={(m) => { setEditing(null); notify(true, m); load(); }} />}
            {editingRole && <RoleEditor role={editingRole === 'new' ? null : editingRole} onClose={() => setEditingRole(null)} onSaved={(m) => { setEditingRole(null); notify(true, m); load(); }} />}

            {toast && (
                <div className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] max-w-[92vw] text-xs font-bold px-4 py-2.5 rounded-md shadow-lg flex items-center gap-2 ${toast.ok ? 'bg-slate-900 text-white' : 'bg-rose-600 text-white'}`}>
                    {toast.ok ? <Check size={14} /> : <AlertTriangle size={14} />}{toast.msg}
                </div>
            )}
        </div>
    );
};

/** Fenêtre : plein écran sur smartphone, centrée sur ordinateur. */
const Sheet: React.FC<{ title: string; onClose: () => void; footer: React.ReactNode; children: React.ReactNode }> = ({ title, onClose, footer, children }) => (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-stretch sm:items-center justify-center sm:p-4" onClick={onClose}>
        <div className="bg-white w-full sm:max-w-lg sm:rounded-lg flex flex-col max-h-full sm:max-h-[92vh] shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between shrink-0">
                <h3 className="font-black text-slate-900 truncate">{title}</h3>
                <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-800"><X size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">{children}</div>
            <div className="px-4 py-3 border-t border-slate-100 flex items-center gap-2 flex-wrap justify-end bg-slate-50/60 sm:rounded-b-lg shrink-0">{footer}</div>
        </div>
    </div>
);

const UserEditor: React.FC<{ user: User | null; roles: Role[]; onClose: () => void; onSaved: (msg: string) => void }> = ({ user, roles, onClose, onSaved }) => {
    const [f, setF] = useState({ username: user?.username || '', email: user?.email || '', role: user?.role || 'user', password: '', is_ad: user ? !!user.is_ad : true });
    const [q, setQ] = useState('');
    const [results, setResults] = useState<any[]>([]);
    const [searching, setSearching] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const roleNames = [...new Set(['admin', 'user', ...roles.map(r => r.name), f.role])];

    useEffect(() => {
        if (!f.is_ad || user || q.trim().length < 3) { setResults([]); return; }
        const t = setTimeout(async () => {
            setSearching(true);
            try { const r = await axios.get(`${API}/admin/ad/search`, { params: { q: q.trim() } }); setResults((r.data || []).slice(0, 8)); }
            catch { setResults([]); } finally { setSearching(false); }
        }, 300);
        return () => clearTimeout(t);
    }, [q, f.is_ad]);

    const save = async () => {
        if (!f.username.trim()) return setError('Identifiant obligatoire');
        if (!f.is_ad && !user && f.password.length < 12) return setError('Mot de passe local : au moins 12 caractères');
        setSaving(true); setError(null);
        try {
            const body = { ...f, username: f.username.trim(), password: f.is_ad ? '' : f.password };
            if (user) await axios.put(`${API}/users/${user.id}`, body); else await axios.post(`${API}/users`, body);
            onSaved(user ? 'Compte mis à jour' : `Compte « ${body.username} » créé`);
        } catch (e: any) { setError(e.response?.data?.message || e.message); setSaving(false); }
    };

    return (
        <Sheet title={user ? `Compte « ${user.username} »` : 'Nouveau compte'} onClose={onClose} footer={<>
            {error && <span className="text-xs font-bold text-rose-600 mr-auto">{error}</span>}
            <button onClick={onClose} className="text-xs font-bold text-slate-600 px-3 py-2 rounded hover:bg-slate-100">Annuler</button>
            <button onClick={save} disabled={saving} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 px-4 py-2 rounded flex items-center gap-1.5">{saving && <Loader2 size={12} className="animate-spin" />}{user ? 'Enregistrer' : 'Créer le compte'}</button>
        </>}>
            <div>
                <label className="text-[10px] font-black text-slate-500 uppercase">Type de compte</label>
                <div className="mt-1 grid grid-cols-2 border border-slate-200 rounded overflow-hidden">
                    {([[true, 'Active Directory', 'mot de passe Windows'], [false, 'Local', 'mot de passe propre à l\'APM']] as const).map(([v, l, d]) => (
                        <button key={l} type="button" onClick={() => setF({ ...f, is_ad: v })} className={`px-3 py-2 text-left ${f.is_ad === v ? 'bg-slate-800 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>
                            <div className="text-xs font-black">{l}</div><div className={`text-[10px] ${f.is_ad === v ? 'text-slate-300' : 'text-slate-400'}`}>{d}</div>
                        </button>
                    ))}
                </div>
            </div>

            {f.is_ad && !user && (
                <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase">Rechercher dans l'annuaire</label>
                    <div className="relative mt-1">
                        <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Nom, prénom ou identifiant (3 lettres min.)" className="w-full text-sm border border-slate-300 rounded pl-8 pr-8 py-2 focus:border-blue-500 outline-none" />
                        {searching && <Loader2 size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin text-blue-600" />}
                    </div>
                    {results.length > 0 && (
                        <div className="mt-1 border border-slate-200 rounded divide-y divide-slate-100 max-h-56 overflow-y-auto">
                            {results.map((r, i) => (
                                <button key={i} type="button" onClick={() => { setF({ ...f, username: r.sAMAccountName || '', email: r.mail || '' }); setResults([]); setQ(''); }} className="w-full text-left px-3 py-2 hover:bg-blue-50">
                                    <div className="text-xs font-bold text-slate-900">{r.displayName || r.cn || r.sAMAccountName}</div>
                                    <div className="text-[11px] text-slate-500">{r.sAMAccountName}{r.mail ? ` · ${r.mail}` : ''}{r.department ? ` · ${r.department}` : ''}</div>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}

            <div className="grid sm:grid-cols-2 gap-3">
                <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase">Identifiant</label>
                    <input value={f.username} onChange={e => setF({ ...f, username: e.target.value })} className="mt-1 w-full text-sm border border-slate-300 rounded px-3 py-2 focus:border-blue-500 outline-none" placeholder={f.is_ad ? 'ex. MaChevalier' : 'ex. supervision'} />
                </div>
                <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase">Mail</label>
                    <input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} className="mt-1 w-full text-sm border border-slate-300 rounded px-3 py-2 focus:border-blue-500 outline-none" placeholder="prenom.nom@ivry94.fr" />
                </div>
            </div>
            {!f.is_ad && (
                <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase">{user ? 'Nouveau mot de passe (laisser vide pour ne pas changer)' : 'Mot de passe'}</label>
                    <input type="password" autoComplete="new-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} className="mt-1 w-full text-sm border border-slate-300 rounded px-3 py-2 focus:border-blue-500 outline-none" placeholder="12 caractères minimum, lettres et chiffres" />
                </div>
            )}
            <div>
                <label className="text-[10px] font-black text-slate-500 uppercase">Rôle</label>
                <div className="mt-1 flex flex-wrap gap-1.5">
                    {roleNames.map(r => (
                        <button key={r} type="button" onClick={() => setF({ ...f, role: r })} className={`text-xs font-bold px-3 py-1.5 rounded border ${f.role === r ? (r === 'admin' ? 'bg-blue-600 border-blue-600 text-white' : 'bg-slate-800 border-slate-800 text-white') : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}>{r}</button>
                    ))}
                </div>
                {f.role === 'admin' && <p className="text-[11px] text-amber-800 mt-1.5">Administrateur : accès complet. Les autres administrateurs seront prévenus par mail.</p>}
            </div>
        </Sheet>
    );
};

const RoleEditor: React.FC<{ role: Role | null; onClose: () => void; onSaved: (msg: string) => void }> = ({ role, onClose, onSaved }) => {
    const [name, setName] = useState(role?.name || '');
    const [perms, setPerms] = useState<string[]>(role?.permissions || ['/']);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const groups = PAGES.reduce((m: Record<string, typeof PAGES>, p) => { (m[p.group] = m[p.group] || []).push(p); return m; }, {});
    const toggle = (r: string) => setPerms(perms.includes(r) ? perms.filter(x => x !== r) : [...perms, r]);
    const save = async () => {
        if (!name.trim()) return setError('Nom obligatoire');
        setSaving(true); setError(null);
        try {
            const body = { name: name.trim(), permissions: perms };
            if (role) await axios.put(`${API}/users/roles/${role.id}`, body); else await axios.post(`${API}/users/roles`, body);
            onSaved(role ? 'Rôle mis à jour' : `Rôle « ${body.name} » créé`);
        } catch (e: any) { setError(e.response?.data?.message || e.message); setSaving(false); }
    };
    return (
        <Sheet title={role ? `Rôle « ${role.name} »` : 'Nouveau rôle'} onClose={onClose} footer={<>
            {error && <span className="text-xs font-bold text-rose-600 mr-auto">{error}</span>}
            <span className="text-[11px] text-slate-500 mr-auto">{perms.length} page(s)</span>
            <button onClick={onClose} className="text-xs font-bold text-slate-600 px-3 py-2 rounded hover:bg-slate-100">Annuler</button>
            <button onClick={save} disabled={saving} className="text-xs font-black text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 px-4 py-2 rounded flex items-center gap-1.5">{saving && <Loader2 size={12} className="animate-spin" />}Enregistrer</button>
        </>}>
            <div>
                <label className="text-[10px] font-black text-slate-500 uppercase">Nom du rôle</label>
                <input value={name} onChange={e => setName(e.target.value)} className="mt-1 w-full text-sm border border-slate-300 rounded px-3 py-2 focus:border-blue-500 outline-none" placeholder="ex. Supervision" />
            </div>
            <div className="space-y-3">
                <label className="text-[10px] font-black text-slate-500 uppercase">Pages accessibles</label>
                {Object.entries(groups).map(([g, list]) => (
                    <div key={g}>
                        <p className="text-[10px] font-black text-slate-400 uppercase mb-1">{g}</p>
                        <div className="grid sm:grid-cols-2 gap-1">
                            {list.map(p => (
                                <label key={p.route} className={`flex items-center gap-2 text-xs px-2 py-2 rounded border cursor-pointer ${perms.includes(p.route) ? 'border-blue-300 bg-blue-50 text-blue-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                                    <input type="checkbox" checked={perms.includes(p.route)} onChange={() => toggle(p.route)} />{p.label}
                                </label>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
        </Sheet>
    );
};

export default UserSettings;
