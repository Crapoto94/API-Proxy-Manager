import { useState, useEffect } from 'react';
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
  Inbox
} from 'lucide-react';
import { API_BASE_URL, setApiBaseUrl } from './config';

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

const Layout = ({ children, onLogout, user }: { children: React.ReactNode, onLogout: () => void, user: any }) => {
  // Smartphone / tablette : menu replié par défaut (tiroir), refermé après chaque navigation
  const isNarrow = () => typeof window !== 'undefined' && window.innerWidth < 1024;
  const [isSidebarOpen, setSidebarOpen] = useState(() => !isNarrow());
  const location = useLocation();
  useEffect(() => { if (isNarrow()) setSidebarOpen(false); }, [location.pathname]);
  const [isEditingApi, setIsEditingApi] = useState(false);
  const [newApiUrl, setNewApiUrl] = useState(API_BASE_URL);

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

        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {hasPermission('/') && <SidebarLink to="/" icon={LayoutDashboard}>Dashboard</SidebarLink>}
          {hasPermission('/mail-settings') && <SidebarLink to="/mail-settings" icon={Settings}>Mails SMTP</SidebarLink>}
          {hasPermission('/frizbi-settings') && <SidebarLink to="/frizbi-settings" icon={MessageSquare}>SMS Frizbi</SidebarLink>}
          {hasPermission('/calendar') && <SidebarLink to="/calendar" icon={CalendarDays}>Calendrier & fermetures</SidebarLink>}
          {hasPermission('/usage') && <SidebarLink to="/usage" icon={BarChart3}>Analyse des usages</SidebarLink>}
          {hasPermission('/logs') && <SidebarLink to="/logs" icon={ScrollText}>Logs Proxy</SidebarLink>}
          {hasPermission('/directory') && <SidebarLink to="/directory" icon={ShieldCheck}>Annuaire AD</SidebarLink>}
          {hasPermission('/o365') && <SidebarLink to="/o365" icon={Mail}>Messagerie O365</SidebarLink>}
          {hasPermission('/sophos') && <SidebarLink to="/sophos" icon={ShieldAlert}>Antispam Sophos</SidebarLink>}
          {hasPermission('/ai-settings') && <SidebarLink to="/ai-settings" icon={Bot}>Intelligence Artificielle</SidebarLink>}
          {(hasPermission('/nova') || hasPermission('/database')) && <SidebarLink to="/nova" icon={Database}>API Nova (Oracle)</SidebarLink>}
          {hasPermission('/sql') && <SidebarLink to="/sql" icon={Search}>SQL Explorer</SidebarLink>}
          {hasPermission('/users') && <SidebarLink to="/users" icon={Users}>Utilisateurs</SidebarLink>}
          {hasPermission('/apps') && <SidebarLink to="/apps" icon={Globe}>Clés API</SidebarLink>}
          <SidebarLink to="/key-requests" icon={Inbox}>Demandes de clés</SidebarLink>
          {hasPermission('/audit') && <SidebarLink to="/audit" icon={History}>Journal d'administration</SidebarLink>}
          {hasPermission('/security') && <SidebarLink to="/security" icon={ShieldCheck}>Sécurité & Proxies</SidebarLink>}
          {hasPermission('/architecture') && <SidebarLink to="/architecture" icon={Network}>Architecture & flux</SidebarLink>}
          {hasPermission('/api-docs') && <SidebarLink to="/api-docs" icon={Database}>Documentation API</SidebarLink>}
        </nav>

        <div className="p-5 border-t border-white/5 space-y-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-500">
              <div className="w-2 h-2 rounded-full bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.5)]"></div>
              <span>Système Opérationnel</span>
            </div>
            <div className="flex flex-col gap-1 pl-4 border-l border-white/5">
              <span className="text-[9px] font-black text-slate-600 uppercase tracking-tighter">Backend API</span>
              <div className="flex items-center justify-between group/api">
                {isEditingApi ? (
                  <div className="flex items-center gap-1 w-full mt-1">
                    <input 
                      type="text"
                      className="flex-1 bg-white/5 border border-white/20 rounded px-2 py-1 text-[10px] font-mono text-blue-300 outline-none focus:border-blue-500/50"
                      value={newApiUrl}
                      onChange={e => setNewApiUrl(e.target.value)}
                      autoFocus
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          setApiBaseUrl(newApiUrl);
                          window.location.reload();
                        } else if (e.key === 'Escape') {
                          setIsEditingApi(false);
                          setNewApiUrl(API_BASE_URL);
                        }
                      }}
                    />
                    <button 
                      onClick={() => {
                        setApiBaseUrl(newApiUrl);
                        window.location.reload();
                      }}
                      className="p-1 hover:text-green-400 text-slate-500 transition-colors"
                    >
                      <ShieldCheck size={12} />
                    </button>
                  </div>
                ) : (
                  <>
                    <span className="text-[10px] font-mono text-blue-400 truncate max-w-[120px]">{API_BASE_URL}</span>
                    <button 
                      onClick={() => setIsEditingApi(true)}
                      className="text-[9px] font-bold text-slate-500 hover:text-blue-400 transition-colors opacity-0 group-hover/api:opacity-100 transition-opacity"
                    >
                      Modifier
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
          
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
          

          <div className="flex items-center gap-3">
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
          <Route path="/frizbi-settings" element={<FrizbiSettings />} />
          <Route path="/usage" element={<UsageAnalytics />} />
          <Route path="/nova" element={<NovaPage />} />
          <Route path="/calendar" element={<CalendarPage />} />
          <Route path="/architecture" element={<ArchitecturePage />} />
          <Route path="/account" element={<AccountPage user={user} />} />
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
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
};

export default App;
