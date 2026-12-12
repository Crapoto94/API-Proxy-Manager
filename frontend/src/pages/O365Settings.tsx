import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Mail, Settings, ShieldCheck, RefreshCw, Clock, User, ChevronRight, Loader2, AlertTriangle, Save } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Sheet, Notice, Toast, Loading, Tabs } from '../components/ui';

const API_BASE = `${API_BASE_URL}/api/o365`;

interface Message {
    id: string;
    subject: string;
    receivedDateTime: string;
    from: {
        emailAddress: {
            name: string;
            address: string;
        };
    };
    isRead: boolean;
    body?: {
        contentType: string;
        content: string;
    };
}

const O365Settings: React.FC = () => {
    const [activeTab, setActiveTab] = useState<'config' | 'inbox'>('config');
    const [settings, setSettings] = useState({
        tenant_id: '',
        client_id: '',
        client_secret: '',
        mailbox: '',
        is_enabled: 0
    });
    const [messages, setMessages] = useState<Message[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [testLoading, setTestLoading] = useState(false);
    const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
    const [refreshLoading, setRefreshLoading] = useState(false);
    const [selectedMessage, setSelectedMessage] = useState<Message | null>(null);
    const [messageLoading, setMessageLoading] = useState(false);
    const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);

    const notify = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 4000); };

    useEffect(() => {
        fetchSettings();
    }, []);

    useEffect(() => {
        if (activeTab === 'inbox' && settings.is_enabled) {
            fetchMessages();
        }
    }, [activeTab]);

    const fetchSettings = async () => {
        try {
            const res = await axios.get(`${API_BASE}/settings`);
            setSettings(res.data);
        } catch (err) {
            console.error('Failed to fetch settings:', err);
        } finally {
            setLoading(false);
        }
    };

    const fetchMessages = async () => {
        setRefreshLoading(true);
        try {
            const res = await axios.get(`${API_BASE}/messages`);
            setMessages(res.data);
        } catch (err) {
            console.error('Failed to fetch messages:', err);
        } finally {
            setRefreshLoading(false);
        }
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        try {
            await axios.put(`${API_BASE}/settings`, settings);
            notify(true, 'Paramètres enregistrés');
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
            if (res.data.success) {
                setTestResult({ ok: true, msg: res.data.message });
            } else {
                setTestResult({ ok: false, msg: 'Échec du test : ' + res.data.error });
            }
        } catch (err: any) {
            setTestResult({ ok: false, msg: 'Erreur réseau ou serveur : ' + (err.response?.data?.message || err.message) });
        } finally {
            setTestLoading(false);
        }
    };

    const readMessage = async (id: string) => {
        setMessageLoading(true);
        try {
            const res = await axios.get(`${API_BASE}/messages/${id}`);
            setSelectedMessage(res.data);
        } catch (err) {
            notify(false, 'Erreur lors de la lecture du message');
        } finally {
            setMessageLoading(false);
        }
    };

    if (loading) return <Loading />;

    const configured = !!(settings.tenant_id && settings.client_id && settings.mailbox);

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <PageHeader
                icon={Mail}
                title="Messagerie Office 365"
                subtitle="Consultez et moissonnez vos boîtes mail via Microsoft Graph API"
                actions={<>
                    <Badge tone={settings.is_enabled ? 'emerald' : 'slate'}>{settings.is_enabled ? 'Activé' : 'Désactivé'}</Badge>
                    <Badge tone={configured ? 'blue' : 'amber'}>{configured ? 'Configuré' : 'Non configuré'}</Badge>
                </>}
            />

            <Tabs value={activeTab} onChange={setActiveTab} tabs={[
                { id: 'config', label: 'Configuration', icon: Settings },
                { id: 'inbox', label: 'Boîte de réception', icon: Mail },
            ]} />

            {activeTab === 'config' ? (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <form onSubmit={handleSave} className="lg:col-span-2">
                        <Card title="Application Entra ID" icon={Settings}>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <Field label="Tenant ID (Directory)">
                                    <input type="text" value={settings.tenant_id} onChange={e => setSettings({ ...settings, tenant_id: e.target.value })}
                                        className={`${inputCls} font-mono`} placeholder="00000000-0000-0000-0000-000000000000" />
                                </Field>
                                <Field label="Client ID (Application)">
                                    <input type="text" value={settings.client_id} onChange={e => setSettings({ ...settings, client_id: e.target.value })}
                                        className={`${inputCls} font-mono`} placeholder="00000000-0000-0000-0000-000000000000" />
                                </Field>
                                <Field label="Client Secret" className="md:col-span-2">
                                    <input type="password" value={settings.client_secret} onChange={e => setSettings({ ...settings, client_secret: e.target.value })}
                                        className={inputCls} placeholder="••••••••••••••••" autoComplete="new-password" />
                                </Field>
                                <Field label="Adresse Mailbox à surveiller">
                                    <input type="email" value={settings.mailbox} onChange={e => setSettings({ ...settings, mailbox: e.target.value })}
                                        className={inputCls} placeholder="mailbox@votre-domaine.com" />
                                </Field>
                                <div className="flex items-end pb-2">
                                    <Toggle checked={!!settings.is_enabled} onChange={v => setSettings({ ...settings, is_enabled: v ? 1 : 0 })} label="Activer le moissonnage" />
                                </div>
                            </div>
                            {testResult && <div className="mt-3"><Notice tone={testResult.ok ? 'ok' : 'error'}>{testResult.msg}</Notice></div>}
                            <div className="mt-4 pt-3 border-t border-slate-100 flex gap-2 flex-wrap">
                                <Button type="submit" variant="primary" icon={Save} loading={saving}>Enregistrer</Button>
                                <Button type="button" icon={ShieldCheck} onClick={handleTest} loading={testLoading}>Tester la connexion</Button>
                            </div>
                        </Card>
                    </form>

                    <Card title="Sécurité Azure AD" icon={ShieldCheck} className="h-fit">
                        <p className="text-xs text-slate-600 leading-relaxed">
                            Configurez une <b>App Registration</b> dans votre tenant Entra ID (Azure AD) avec les permissions suivantes :
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                            <Badge tone="blue">Mail.Read (Application)</Badge>
                            <Badge tone="blue">User.Read.All (Application)</Badge>
                        </div>
                    </Card>
                </div>
            ) : (
                <Card
                    title="Messages récents"
                    icon={Mail}
                    actions={<Button icon={RefreshCw} onClick={fetchMessages} loading={refreshLoading} title="Actualiser">Actualiser</Button>}
                    bodyClassName=""
                >
                    {!settings.is_enabled ? (
                        <div className="p-10 text-center space-y-2">
                            <AlertTriangle size={32} className="mx-auto text-amber-500" />
                            <h4 className="text-sm font-black text-slate-700">Service désactivé</h4>
                            <p className="text-xs text-slate-500">Activez le service dans l'onglet Configuration</p>
                        </div>
                    ) : messages.length === 0 ? (
                        <div className="p-10 text-center space-y-2">
                            <Mail size={32} className="mx-auto text-slate-300" />
                            <h4 className="text-sm font-bold text-slate-400">{refreshLoading ? 'Chargement…' : 'Aucun message trouvé'}</h4>
                        </div>
                    ) : (
                        <div className="divide-y divide-slate-100">
                            {messages.map(msg => (
                                <button
                                    key={msg.id}
                                    onClick={() => readMessage(msg.id)}
                                    className="w-full text-left px-3 sm:px-4 py-2.5 flex items-center gap-3 hover:bg-slate-50 group"
                                >
                                    <div className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 ${msg.isRead ? 'bg-slate-100 text-slate-400' : 'bg-blue-50 text-blue-600'}`}>
                                        <Mail size={15} />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <div className={`text-sm truncate ${msg.isRead ? 'font-medium text-slate-600' : 'font-black text-slate-900'}`}>{msg.subject || '(sans objet)'}</div>
                                        <div className="flex items-center gap-x-3 gap-y-0.5 flex-wrap text-[11px] text-slate-500">
                                            <span className="flex items-center gap-1 min-w-0 truncate"><User size={11} className="shrink-0" />{msg.from?.emailAddress?.name || 'Inconnu'}</span>
                                            <span className="flex items-center gap-1 whitespace-nowrap"><Clock size={11} />{new Date(msg.receivedDateTime).toLocaleString('fr-FR')}</span>
                                        </div>
                                    </div>
                                    {!msg.isRead && <Badge tone="blue">non lu</Badge>}
                                    <ChevronRight size={16} className="text-slate-300 group-hover:text-blue-600 shrink-0" />
                                </button>
                            ))}
                        </div>
                    )}
                </Card>
            )}

            {selectedMessage && (
                <Sheet wide title={selectedMessage.subject || '(sans objet)'} onClose={() => setSelectedMessage(null)}>
                    <div className="flex flex-wrap gap-1.5 text-xs">
                        <span className="inline-flex items-center gap-1.5 border border-slate-200 rounded px-2 py-1 text-slate-600 min-w-0 max-w-full">
                            <User size={12} className="text-blue-600 shrink-0" />
                            <span className="truncate">{selectedMessage.from?.emailAddress?.name} ({selectedMessage.from?.emailAddress?.address})</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 border border-slate-200 rounded px-2 py-1 text-slate-600">
                            <Clock size={12} className="text-blue-600" />
                            {new Date(selectedMessage.receivedDateTime).toLocaleString('fr-FR')}
                        </span>
                    </div>
                    <div className="overflow-x-auto">
                        {selectedMessage.body?.contentType === 'html' ? (
                            <div
                                className="prose prose-slate prose-sm max-w-none text-slate-800 break-words"
                                dangerouslySetInnerHTML={{ __html: selectedMessage.body.content }}
                            />
                        ) : (
                            <pre className="whitespace-pre-wrap break-words font-sans text-sm text-slate-800 leading-relaxed">
                                {selectedMessage.body?.content}
                            </pre>
                        )}
                    </div>
                </Sheet>
            )}

            {messageLoading && (
                <div className="fixed inset-0 z-[55] bg-white/50 flex items-center justify-center">
                    <Loader2 className="animate-spin text-blue-600" size={32} />
                </div>
            )}

            <Toast toast={toast} />
        </div>
    );
};

export default O365Settings;
