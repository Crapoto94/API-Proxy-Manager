import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { ShieldCheck, Globe, Fingerprint, Search, Radio, Save, Server } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Notice, Loading } from '../components/ui';

const API_BASE = `${API_BASE_URL}/api`;

type TestResult = { success: boolean; message: string; data?: any } | null;

/** Résultat d'un test (enregistrement, ping, recherche d'utilisateur) affiché dans la carte. */
const ResultNotice: React.FC<{ result: TestResult; fields: [string, (d: any) => React.ReactNode][] }> = ({ result, fields }) => result ? (
    <Notice tone={result.success ? 'ok' : 'error'}>
        <div className="font-bold">{result.message}</div>
        {result.data && (
            <div className="mt-1.5 pt-1.5 border-t border-black/10 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
                {fields.map(([label, get]) => (
                    <div key={label} className="min-w-0">
                        <div className="text-[9px] uppercase font-black opacity-60">{label}</div>
                        <div className="font-bold truncate">{get(result.data) || 'N/A'}</div>
                    </div>
                ))}
            </div>
        )}
    </Notice>
) : null;

const DirectorySettings: React.FC = () => {
    const [adConfig, setAdConfig] = useState({
        is_enabled: false,
        host: '', port: 389, base_dn: '', required_group: '',
        bind_dn: '', bind_password: ''
    });
    const [azureConfig, setAzureConfig] = useState({
        is_enabled: false,
        tenant_id: '', client_id: '', client_secret: '',
        redirect_uri: ''
    });

    const [testUser, setTestUser] = useState('');
    const [azureTestUser, setAzureTestUser] = useState('');
    const [testResult, setTestResult] = useState<TestResult>(null);
    const [azureTestResult, setAzureTestResult] = useState<TestResult>(null);
    const [loading, setLoading] = useState(true);
    const [isTesting, setIsTesting] = useState(false);
    const [isAzureTesting, setIsAzureTesting] = useState(false);

    useEffect(() => {
        fetchConfigs();
    }, []);

    const fetchConfigs = async () => {
        try {
            const [adRes, azureRes] = await Promise.all([
                axios.get(`${API_BASE}/ad-settings`),
                axios.get(`${API_BASE}/azure-ad-settings`)
            ]);
            if (adRes.data) setAdConfig({ ...adRes.data, bind_password: adRes.data.bind_password ? '••••••••' : '' });
            if (azureRes.data) setAzureConfig({ ...azureRes.data, client_secret: azureRes.data.client_secret ? '••••••••' : '' });
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    };

    const handleSaveAD = async () => {
        setTestResult(null);
        try {
            await axios.post(`${API_BASE}/ad-settings`, adConfig);
            setTestResult({ success: true, message: 'Configuration AD enregistrée.' });
        } catch (err) {
            setTestResult({ success: false, message: 'Erreur lors de l’enregistrement AD.' });
        }
    };

    const handleSaveAzure = async () => {
        setAzureTestResult(null);
        try {
            await axios.post(`${API_BASE}/azure-ad-settings`, azureConfig);
            setAzureTestResult({ success: true, message: 'Configuration Azure enregistrée.' });
        } catch (err) {
            setAzureTestResult({ success: false, message: 'Erreur lors de l’enregistrement Azure.' });
        }
    };

    const handlePingAD = async () => {
        setIsTesting(true);
        setTestResult(null);
        try {
            const res = await axios.post(`${API_BASE}/auth/ad-ping`, adConfig);
            setTestResult({ success: true, message: res.data.message });
        } catch (err: any) {
            setTestResult({ success: false, message: err.response?.data?.message || 'Erreur de liaison AD' });
        } finally {
            setIsTesting(false);
        }
    };

    const handleVerifyUser = async () => {
        if (!testUser) return;
        setIsTesting(true);
        setTestResult(null);
        try {
            const res = await axios.post(`${API_BASE}/auth/ad-test`, { ...adConfig, username: testUser });
            setTestResult({ success: true, message: res.data.message, data: res.data.data });
        } catch (err: any) {
            setTestResult({ success: false, message: err.response?.data?.message || 'Utilisateur non trouvé' });
        } finally {
            setIsTesting(false);
        }
    };
    const handlePingAzure = async () => {
        setIsAzureTesting(true);
        setAzureTestResult(null);
        try {
            const res = await axios.post(`${API_BASE}/azure-ad/test-connection`, azureConfig);
            setAzureTestResult({ success: true, message: res.data.message });
        } catch (err: any) {
            setAzureTestResult({ success: false, message: err.response?.data?.message || 'Erreur de connexion Azure AD' });
        } finally {
            setIsAzureTesting(false);
        }
    };

    const handleVerifyAzureUser = async () => {
        if (!azureTestUser) return;
        setIsAzureTesting(true);
        setAzureTestResult(null);
        try {
            const res = await axios.post(`${API_BASE}/admin/azure/lookup`, { username: azureTestUser });
            if (res.data.success) {
                setAzureTestResult({ success: true, message: 'Utilisateur trouvé.', data: res.data.data });
            } else {
                setAzureTestResult({ success: false, message: res.data.message || 'Utilisateur non trouvé' });
            }
        } catch (err: any) {
            setAzureTestResult({ success: false, message: err.response?.data?.message || 'Erreur de recherche Azure' });
        } finally {
            setIsAzureTesting(false);
        }
    };
    if (loading) return <Loading />;

    const adConfigured = !!(adConfig.host && adConfig.base_dn);
    const azureConfigured = !!(azureConfig.tenant_id && azureConfig.client_id);
    const status = (enabled: boolean, configured: boolean) => (
        <>
            <Badge tone={enabled ? 'emerald' : 'slate'}>{enabled ? 'Activé' : 'Désactivé'}</Badge>
            {!configured && <Badge tone="amber">Non configuré</Badge>}
        </>
    );
    const monoCls = `${inputCls} font-mono text-xs`;

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <PageHeader
                icon={ShieldCheck}
                title="Annuaire & Authentification"
                subtitle="Gestion des connecteurs Active Directory et Azure AD (Entra ID)."
                actions={<>
                    <Badge tone={adConfig.is_enabled ? 'emerald' : 'slate'}><Server size={10} />AD {adConfig.is_enabled ? 'activé' : 'désactivé'}</Badge>
                    <Badge tone={azureConfig.is_enabled ? 'emerald' : 'slate'}><Fingerprint size={10} />Entra ID {azureConfig.is_enabled ? 'activé' : 'désactivé'}</Badge>
                </>}
            />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                {/* Active Directory (LDAP) */}
                <Card
                    icon={Server}
                    title={<span className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-1.5">Active Directory<span className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">Liaison LDAP locale</span></span>}
                    actions={<>{status(!!adConfig.is_enabled, adConfigured)}<Toggle checked={!!adConfig.is_enabled} onChange={v => setAdConfig({ ...adConfig, is_enabled: v })} /></>}
                >
                    <div className="space-y-4">
                        <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${!adConfig.is_enabled ? 'opacity-60' : ''}`}>
                            <Field label="Hôte / IP du DC" className="sm:col-span-2">
                                <div className="relative">
                                    <Globe size={13} className="absolute left-3 top-1/2 -translate-y-1/2 mt-0.5 text-slate-400" />
                                    <input className={`${inputCls} pl-8`} value={adConfig.host} onChange={e => setAdConfig({ ...adConfig, host: e.target.value })} />
                                </div>
                            </Field>
                            <Field label="Port">
                                <input type="number" className={inputCls} value={adConfig.port} onChange={e => setAdConfig({ ...adConfig, port: parseInt(e.target.value) })} />
                            </Field>
                            <Field label="Groupe requis">
                                <input className={inputCls} value={adConfig.required_group} onChange={e => setAdConfig({ ...adConfig, required_group: e.target.value })} />
                            </Field>
                            <Field label="Base DN" className="sm:col-span-2">
                                <input className={monoCls} value={adConfig.base_dn} onChange={e => setAdConfig({ ...adConfig, base_dn: e.target.value })} />
                            </Field>
                            <Field label="Bind DN" className="sm:col-span-2">
                                <input className={monoCls} value={adConfig.bind_dn} onChange={e => setAdConfig({ ...adConfig, bind_dn: e.target.value })} />
                            </Field>
                            <Field label="Mot de passe du Bind" className="sm:col-span-2" hint={adConfig.bind_password === '••••••••' ? 'Laisser tel quel pour conserver le mot de passe actuel' : undefined}>
                                <input type="password" autoComplete="new-password" className={inputCls} value={adConfig.bind_password} onChange={e => setAdConfig({ ...adConfig, bind_password: e.target.value })} />
                            </Field>
                        </div>

                        <div className="flex gap-2 flex-wrap">
                            <Button variant="primary" icon={Save} onClick={handleSaveAD}>Enregistrer</Button>
                            <Button icon={Radio} onClick={handlePingAD} loading={isTesting && !testUser}>Tester la connexion</Button>
                        </div>

                        <div className="p-3 bg-slate-50 rounded-md border border-slate-100">
                            <Field label="Vérifier un utilisateur">
                                <div className="flex gap-2">
                                    <input className={`${inputCls} flex-1 min-w-0`} placeholder="s.jobs" value={testUser} onChange={e => setTestUser(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleVerifyUser()} />
                                    <Button variant="primary" icon={Search} className="mt-1 shrink-0" onClick={handleVerifyUser} disabled={isTesting || !testUser} loading={isTesting && !!testUser} title="Rechercher" />
                                </div>
                            </Field>
                        </div>

                        <ResultNotice result={testResult} fields={[['Nom affiché', d => d.displayName], ['Email', d => d.mail]]} />
                    </div>
                </Card>

                {/* Azure AD (Entra ID) */}
                <Card
                    icon={Fingerprint}
                    title={<span className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-1.5">Azure AD / Entra ID<span className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">Modern Auth</span></span>}
                    actions={<>{status(!!azureConfig.is_enabled, azureConfigured)}<Toggle checked={!!azureConfig.is_enabled} onChange={v => setAzureConfig({ ...azureConfig, is_enabled: v })} /></>}
                >
                    <div className="space-y-4">
                        <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${!azureConfig.is_enabled ? 'opacity-60' : ''}`}>
                            <Field label="Tenant ID">
                                <input className={monoCls} value={azureConfig.tenant_id} onChange={e => setAzureConfig({ ...azureConfig, tenant_id: e.target.value })} />
                            </Field>
                            <Field label="Client ID (App ID)">
                                <input className={monoCls} value={azureConfig.client_id} onChange={e => setAzureConfig({ ...azureConfig, client_id: e.target.value })} />
                            </Field>
                            <Field label="Client Secret" className="sm:col-span-2" hint={azureConfig.client_secret === '••••••••' ? 'Laisser tel quel pour conserver le secret actuel' : undefined}>
                                <input type="password" autoComplete="new-password" className={inputCls} value={azureConfig.client_secret} onChange={e => setAzureConfig({ ...azureConfig, client_secret: e.target.value })} />
                            </Field>
                            <Field label="Redirect URI" className="sm:col-span-2">
                                <input className={monoCls} value={azureConfig.redirect_uri} onChange={e => setAzureConfig({ ...azureConfig, redirect_uri: e.target.value })} placeholder="https://votre-app.fr/api/auth/azure/callback" />
                            </Field>
                        </div>

                        <div className="flex gap-2 flex-wrap">
                            <Button variant="primary" icon={Save} onClick={handleSaveAzure}>Enregistrer</Button>
                            <Button icon={Radio} onClick={handlePingAzure} disabled={isAzureTesting} loading={isAzureTesting && !azureTestUser}>Tester la connexion</Button>
                        </div>

                        <div className="p-3 bg-slate-50 rounded-md border border-slate-100">
                            <Field label="Vérifier un utilisateur (Azure)">
                                <div className="flex gap-2">
                                    <input className={`${inputCls} flex-1 min-w-0`} placeholder="prenom.nom@domaine.com" value={azureTestUser} onChange={e => setAzureTestUser(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleVerifyAzureUser()} />
                                    <Button variant="primary" icon={Search} className="mt-1 shrink-0" onClick={handleVerifyAzureUser} disabled={isAzureTesting || !azureTestUser} loading={isAzureTesting && !!azureTestUser} title="Rechercher" />
                                </div>
                            </Field>
                        </div>

                        <ResultNotice result={azureTestResult} fields={[['Nom', d => d.displayName], ['UPN / Email', d => d.userPrincipalName || d.mail]]} />
                    </div>
                </Card>
            </div>
        </div>
    );
};

export default DirectorySettings;
