import { Children, isValidElement, useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Link, useLocation, Navigate } from 'react-router-dom';
import axios from 'axios';
import { 
  LayoutDashboard, 
  MessageSquare, 
  Settings, 
  Database, 
  Search, 
  ShieldCheck, 
  Users,
  Globe,
  LogOut,
  Mail,
  X,
  ScrollText,
  Bell,
  Menu,
  Bot,
  ShieldAlert,
  BarChart3,
  CalendarDays,
  Network,
  History,
  UserCircle,
  Inbox,
  ServerCrash,
  Layers,
  Send,
  FileText,
  Smartphone,
  BookOpen,
  ChevronDown,
} from 'lucide-react';
import EmailTemplates from './pages/EmailTemplates';
import AdminMessages from './pages/AdminMessages';
import Changelog from './pages/Changelog';
import { useActiveBackend, getBackends, getPrimaryBackend } from './failover';

const SidebarLink = ({ to, icon: Icon, children }: { to: string, icon: any, children: React.ReactNode }) => {
  const location = useLocation();
  const isActive = location.pathname === to;
  
  return (
    <Link 
      to={to} 
      className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all text-sm font-semibold relative ${
        isActive 
          ? 'bg-blue-600 text-white shadow-[0_4px_12px_rgba(59,130,246,0.3)]' 
          : 'text-[#94a3b8] hover:bg-white/5 hover:text-white'
      }`}
    >
      <Icon size={18} />
      <span>{children}</span>
      {isActive && <div className="absolute right-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-white rounded-l-md" />}
    </Link>
  );
};

/** Bloc replié / déplié du menu ; s'ouvre seul s'il contient la page affichée. État mémorisé. */
const NavGroup: React.FC<{ id: string; title: string; hint: string; icon: any; tone: 'emerald' | 'blue'; children: React.ReactNode }> = ({ id, title, hint, icon: Icon, tone, children }) => {
  const location = useLocation();
  const key = `apm_nav_${id}`;
  const items = Children.toArray(children).filter(c => isValidElement(c) && (c as any).type === SidebarLink) as React.ReactElement<any>[];
  const containsActive = items.some(c => c.props.to.split('?')[0] === location.pathname);
  const [open, setOpen] = useState(() => localStorage.getItem(key) !== '0');
  useEffect(() => { if (containsActive && !open) setOpen(true); }, [containsActive]);
  if (!items.length) return null;
  const toggle = () => { const v = !open; setOpen(v); localStorage.setItem(key, v ? '1' : '0'); };
  const c = tone === 'emerald' ? { bar: 'bg-emerald-400', text: 'text-emerald-300', icon: 'text-emerald-400' } : { bar: 'bg-blue-400', text: 'text-blue-300', icon: 'text-blue-400' };
  return (
    <div className="rounded-xl bg-white/[0.03] border border-white/5">
      <button onClick={toggle} aria-expanded={open} className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left">
        <span className={`w-1 self-stretch rounded-full ${c.bar}`} />
        <Icon size={16} className={`shrink-0 ${c.icon}`} />
        <span className="flex-1 min-w-0">
          <span className={`block text-[11px] font-black uppercase tracking-wider ${c.text}`}>{title}</span>
          <span className="block text-[10px] text-slate-500 truncate">{hint}</span>
        </span>
        <ChevronDown size={14} className={`shrink-0 text-slate-500 transition-transform ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && <div className="px-1.5 pb-1.5 space-y-0.5 [&_a]:py-1.5 [&_a]:text-[13px] [&_a]:gap-2.5 [&_a_svg]:w-4 [&_a_svg]:h-4">{children}</div>}
    </div>
  );
};

const NavLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="px-3 pt-2 pb-0.5 text-[9px] font-black uppercase tracking-widest text-slate-600">{children}</div>
);

/** Bas du menu : backends actifs (principal et secours), leur état et celui qu'utilise la console. */
const BackendsStatus: React.FC = () => {
  const { active } = useActiveBackend();
  const [version, setVersion] = useState<string | null>(null);
  const [nodes, setNodes] = useState<{ id: string; name: string; priority: number; up: boolean; enabled: boolean }[] | null>(null);
  useEffect(() => {
    let stop = false;
    const load = () => axios.get(`${getPrimaryBackend().base}/api/cluster/endpoints`, { timeout: 5000 })
      .then(r => { if (!stop) setNodes((r.data?.nodes || []).filter((n: any) => n.enabled !== false && n.enabled !== 0).sort((a: any, b: any) => a.priority - b.priority).map((n: any) => ({ ...n, up: !!n.up }))); })
      .catch(() => { if (!stop) setNodes(null); });
    load(); const t = setInterval(load, 30000);
    axios.get(`${getPrimaryBackend().base}/api/version`, { timeout: 5000 }).then(r => { if (!stop) setVersion(r.data?.version || null); }).catch(() => {});
    return () => { stop = true; clearInterval(t); };
  }, []);
  const list = nodes || getBackends().map((b, i) => ({ id: b.id, name: b.name, priority: i + 1, up: b.id === active.id, enabled: true }));
  const down = list.filter(n => !n.up).length;
  const activeId = active.id;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-xs font-bold text-slate-400">
        <div className={`w-2 h-2 rounded-full ${down ? 'bg-amber-400' : 'bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.5)]'}`}></div>
        <span>{down ? `Mode dégradé : ${down} backend(s) injoignable(s)` : 'Système opérationnel'}</span>
      </div>
      <div className="flex flex-col gap-1 pl-4 border-l border-white/5">
        <span className="text-[9px] font-black text-slate-600 uppercase tracking-tighter">Backends</span>
        {list.map((n, i) => (
          <div key={n.id} className="flex items-center gap-1.5 text-[10px] min-w-0" title={n.up ? 'Joignable' : 'Injoignable'}>
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${n.up ? 'bg-green-500' : 'bg-rose-500'}`} />
            <span className={`font-bold truncate ${n.up ? 'text-slate-300' : 'text-slate-500 line-through'}`}>{n.name}</span>
            <span className="text-slate-600 shrink-0">{i === 0 ? 'principal' : 'secours'}</span>
            {n.id === activeId && <span className="ml-auto shrink-0 text-[9px] font-black text-blue-400" title="Backend utilisé par cette console">● utilisé</span>}
          </div>
        ))}
      </div>
      {version && <Link to="/changelog" className="pl-4 text-[10px] font-bold text-slate-500 hover:text-blue-400" title="Historique des versions">Version v{version} · historique</Link>}
    </div>
  );
};

const Layout = ({ children, onLogout, user }: { children: React.ReactNode, onLogout: () => void, user: any }) => {
  // Smartphone / tablette : menu replié par défaut (tiroir), refermé après chaque navigation
  const isNarrow = () => typeof window !== 'undefined' && window.innerWidth < 1024;
  const [isSidebarOpen, setSidebarOpen] = useState(() => !isNarrow());
  const location = useLocation();
  useEffect(() => { if (isNarrow()) setSidebarOpen(false); }, [location.pathname]);
  const { active: backend, backup: onBackup } = useActiveBackend();

  const hasPermission = (route: string) => {
    if (!user) return false;
    if (user.role === 'admin') return true;
    if (user.permissions && Array.isArray(user.permissions)) {
       return user.permissions.includes(route) || user.permissions.includes('*');
    }
    return false;
  };

  return (
    <div className="h-screen bg-slate-100 flex overflow-hidden">
      {/* Voile derrière le menu ouvert sur mobile : un appui le referme */}
      {isSidebarOpen && <div className="fixed inset-0 z-40 bg-slate-900/50 lg:hidden" onClick={() => setSidebarOpen(false)} />}
      {/* Sidebar */}
      <aside className={`fixed lg:static inset-y-0 left-0 z-50 w-64 bg-[#1a2234] text-[#a3b1cc] flex flex-col border-r border-slate-900 transition-transform duration-300 transform ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}>
        <div className="flex items-center gap-3 p-6 border-b border-white/5 font-extrabold text-[#f8fafc] tracking-tight">
          <ShieldCheck size={24} className="text-blue-500" />
          <span>Console Admin</span>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-3">
          {hasPermission('/') && <SidebarLink to="/" icon={LayoutDashboard}>Tableau de bord</SidebarLink>}

          <NavGroup id="services" title="Services de l'API" hint="Ce que l'APM offre aux applications" icon={Layers} tone="emerald">
            {hasPermission('/directory') && <SidebarLink to="/directory" icon={ShieldCheck}>Annuaire AD / Entra ID</SidebarLink>}
            {hasPermission('/o365') && <SidebarLink to="/o365" icon={Mail}>Messagerie O365</SidebarLink>}
            {hasPermission('/mail-settings') && <SidebarLink to="/mail-settings" icon={Send}>Envoi de mails</SidebarLink>}
            {hasPermission('/mail-settings') && <SidebarLink to="/email-templates" icon={FileText}>Modèles de mail</SidebarLink>}
            {hasPermission('/mail-settings') && <SidebarLink to="/messages" icon={MessageSquare}>Messages</SidebarLink>}
            {hasPermission('/frizbi-settings') && <SidebarLink to="/frizbi-settings" icon={Smartphone}>SMS Frizbi</SidebarLink>}
            {hasPermission('/calendar') && <SidebarLink to="/calendar" icon={CalendarDays}>Calendrier & fermetures</SidebarLink>}
            {hasPermission('/sophos') && <SidebarLink to="/sophos" icon={ShieldAlert}>Antispam Sophos</SidebarLink>}
            {hasPermission('/ai-settings') && <SidebarLink to="/ai-settings" icon={Bot}>Intelligence artificielle</SidebarLink>}
            {(hasPermission('/nova') || hasPermission('/database')) && <SidebarLink to="/nova" icon={Database}>API Nova (Oracle)</SidebarLink>}
            {hasPermission('/dsihub') && <SidebarLink to="/dsihub" icon={Network}>Services du DSIHUB</SidebarLink>}
          </NavGroup>

          <NavGroup id="admin" title="Administration de l'APM" hint="La console et l'API elles-mêmes" icon={Settings} tone="blue">
            <NavLabel>Accès</NavLabel>
            {hasPermission('/apps') && <SidebarLink to="/apps" icon={Globe}>Clés API</SidebarLink>}
            <SidebarLink to="/key-requests" icon={Inbox}>Demandes de clés</SidebarLink>
            {hasPermission('/users') && <SidebarLink to="/users" icon={Users}>Utilisateurs & rôles</SidebarLink>}
            <NavLabel>Suivi</NavLabel>
            {hasPermission('/usage') && <SidebarLink to="/usage" icon={BarChart3}>Analyse des usages</SidebarLink>}
            {hasPermission('/logs') && <SidebarLink to="/logs" icon={ScrollText}>Logs Proxy</SidebarLink>}
            {hasPermission('/audit') && <SidebarLink to="/audit" icon={History}>Journal d'administration</SidebarLink>}
            <NavLabel>Plateforme</NavLabel>
            {hasPermission('/security') && <SidebarLink to="/security" icon={ShieldCheck}>Sécurité & haute dispo.</SidebarLink>}
            {hasPermission('/architecture') && <SidebarLink to="/architecture" icon={Network}>Architecture & flux</SidebarLink>}
            {hasPermission('/sql') && <SidebarLink to="/sql" icon={Search}>SQL Explorer</SidebarLink>}
            {hasPermission('/api-docs') && <SidebarLink to="/api-docs" icon={BookOpen}>Documentation API</SidebarLink>}
          </NavGroup>
        </nav>

        <div className="p-5 border-t border-white/5 space-y-4">
          <BackendsStatus />
          
          <div className="pt-2 space-y-1">
            <SidebarLink to="/account" icon={UserCircle}>Mon compte</SidebarLink>
            <button 
              onClick={onLogout}
              className="w-full flex items-center gap-3 px-3 py-2 text-xs font-bold text-slate-400 hover:text-rose-400 hover:bg-rose-500/5 rounded-lg transition-all"
            >
              <LogOut size={16} />
              <span>Déconnexion</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0">
        <header className="h-14 lg:h-16 bg-white border-b border-slate-200 px-3 lg:px-8 flex items-center justify-between z-30 shrink-0">
          <div className="flex items-center gap-2 lg:gap-4 min-w-0">
            <button className="lg:hidden p-2 text-slate-500 hover:bg-slate-100 rounded-lg transition-all" onClick={() => setSidebarOpen(!isSidebarOpen)}>
              {isSidebarOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
            <div className="flex items-center gap-2 font-semibold text-sm min-w-0">
               <span className="hidden sm:inline text-slate-400">Admin</span>
               <span className="hidden sm:inline text-slate-300">/</span>
               <span className="text-slate-800 truncate">APM Manager</span>
               <span className="hidden sm:inline text-slate-300 mx-1">•</span>
               <span className="bg-slate-100 px-2 py-0.5 rounded text-[10px] font-black text-blue-600 uppercase tabular-nums">{user?.username || 'Guest'}</span>
            </div>
          </div>
          

          <div className="flex items-center gap-2 lg:gap-3">
            {onBackup && (
              <Link to={hasPermission('/security') ? '/security?tab=cluster' : location.pathname} title={`Backend principal injoignable : la console passe par « ${backend.name} » (${backend.base}). Retour automatique dès qu'il répond.`}
                className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-[11px] font-black whitespace-nowrap">
                <ServerCrash size={14} className="shrink-0" />
                <span className="hidden sm:inline">Secours : {backend.name}</span>
              </Link>
            )}
            <button className="p-2 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-all border border-slate-200 bg-slate-50">
              <Bell size={18} />
            </button>
            <button onClick={onLogout} title="Déconnexion" className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all border border-slate-200 bg-slate-50">
              <LogOut size={18} />
            </button>
          </div>
        </header>

        <section className="flex-1 p-3 sm:p-5 lg:p-8 overflow-y-auto overflow-x-hidden bg-slate-50">
          {children}
        </section>
      </main>
    </div>
  );
};

import Dashboard from './pages/Dashboard';
import UsageAnalytics from './pages/UsageAnalytics';
import NovaPage from './pages/NovaPage';
import CalendarPage from './pages/CalendarPage';
import ArchitecturePage from './pages/ArchitecturePage';
import AccountPage from './pages/AccountPage';
import AdminAuditPage from './pages/AdminAuditPage';
import MailSettings from './pages/MailSettings';
import FrizbiSettings from './pages/FrizbiSettings';
import AdminSQL from './pages/AdminSQL';
import DirectorySettings from './pages/DirectorySettings';
import OracleSettings from './pages/OracleSettings';
import ApiDocs from './pages/ApiDocs';
import UserSettings from './pages/UserSettings';
import AppManagement from './pages/AppManagement';
import KeySheet from './pages/KeySheet';
import KeyRequests from './pages/KeyRequests';
import SecuritySettings from './pages/SecuritySettings';
import O365Settings from './pages/O365Settings';
import SophosSettings from './pages/SophosSettings';
import DsihubSettings from './pages/DsihubSettings';
import AISettings from './pages/AISettings';
import ProxyLogs from './pages/ProxyLogs';
import Login from './pages/Login';

// Jeton ajouté à chaque requête, lu au moment de l'appel. Installé une seule fois, au chargement du
// module : un intercepteur posé dans un useEffect du composant racine arrivait APRÈS les premières
// requêtes des pages (les effets des enfants s'exécutent avant ceux du parent), d'où des 401.
axios.interceptors.request.use(config => {
  const t = localStorage.getItem('apm_token');
  if (t && !config.headers.Authorization) config.headers.Authorization = `Bearer ${t}`;
  return config;
});

const App = () => {
  const [token, setToken] = useState<string | null>(localStorage.getItem('apm_token'));
  const [user, setUser] = useState<any>(JSON.parse(localStorage.getItem('apm_user') || 'null'));

  useEffect(() => {
    if (!token) return;
    // Intercepteurs retirés au changement de jeton : sans cela, l'ancien jeton (ajouté
    // en premier, donc appliqué en dernier) écrasait le nouveau après une reconnexion.
    // Jeton refusé (expiré, ou signé avec une ancienne clé du serveur) : retour à
    // l'écran de connexion au lieu de pages en erreur 403.
    const res = axios.interceptors.response.use(undefined, error => {
      const status = error.response?.status;
      const message = error.response?.data?.message;
      if ((status === 403 && message === 'Token invalide ou expiré') || (status === 401 && message === 'Authentification requise')) {
        handleLogout();
      }
      return Promise.reject(error);
    });
    return () => {
      axios.interceptors.response.eject(res);
    };
  }, [token]);

  const handleLogin = (newToken: string, newUser: any) => {
    localStorage.setItem('apm_token', newToken);
    localStorage.setItem('apm_user', JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
  };

  const handleLogout = () => {
    localStorage.removeItem('apm_token');
    localStorage.removeItem('apm_user');
    setToken(null);
    setUser(null);
  };

  if (!token) {
    return <Login onLogin={handleLogin} />;
  }

  return (
    <BrowserRouter>
      <Layout onLogout={handleLogout} user={user}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/mail-settings" element={<MailSettings />} />
          <Route path="/email-templates" element={<EmailTemplates />} />
          <Route path="/messages" element={<AdminMessages />} />
          <Route path="/frizbi-settings" element={<FrizbiSettings />} />
          <Route path="/usage" element={<UsageAnalytics />} />
          <Route path="/nova" element={<NovaPage />} />
          <Route path="/dsihub" element={<DsihubSettings />} />
          <Route path="/calendar" element={<CalendarPage />} />
          <Route path="/architecture" element={<ArchitecturePage />} />
          <Route path="/account" element={<AccountPage user={user} />} />
          <Route path="/changelog" element={<Changelog />} />
          <Route path="/audit" element={<AdminAuditPage />} />
          <Route path="/logs" element={<ProxyLogs />} />
          <Route path="/directory" element={<DirectorySettings />} />
          <Route path="/database" element={<OracleSettings />} />
          <Route path="/sql" element={<AdminSQL />} />
          <Route path="/users" element={<UserSettings />} />
          <Route path="/apps" element={<AppManagement />} />
          <Route path="/apps/:id/fiche" element={<KeySheet />} />
          <Route path="/key-requests" element={<KeyRequests isAdmin={user?.role === 'admin'} />} />
          <Route path="/security" element={<SecuritySettings />} />
          <Route path="/o365" element={<O365Settings />} />
          <Route path="/sophos" element={<SophosSettings />} />
          <Route path="/ai-settings" element={<AISettings />} />
          <Route path="/api-docs" element={<ApiDocs />} />
          <Route path="/cluster" element={<Navigate to="/security?tab=cluster" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
};

export default App;
