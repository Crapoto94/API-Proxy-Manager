import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { useSearchParams } from 'react-router-dom';
import { ShieldCheck, Plus, Trash2, Loader2, Network, Filter, ServerCog } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Notice, Toast, Loading, Tabs } from '../components/ui';
import ClusterPage from './ClusterPage';

const API_BASE = `${API_BASE_URL}/api/admin/external`;

interface TrustedIP {
  id: number;
  ip_address: string;
  description: string;
  created_at: string;
}

const SecuritySettings: React.FC = () => {
    const [trustEnabled, setTrustEnabled] = useState(false);
    const [ips, setIps] = useState<TrustedIP[]>([]);
    const [loading, setLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);
    const [searchParams, setSearchParams] = useSearchParams();
    const tab: 'proxies' | 'cluster' = searchParams.get('tab') === 'cluster' ? 'cluster' : 'proxies';
    const setTab = (t: 'proxies' | 'cluster') => {
        const next = new URLSearchParams(searchParams);
        if (t === 'cluster') next.set('tab', 'cluster'); else next.delete('tab');
        setSearchParams(next, { replace: true });
    };
    const notify = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 4000); };

    // Add IP form state
    const [newIp, setNewIp] = useState('');
    const [newDesc, setNewDesc] = useState('');

    useEffect(() => {
        fetchSettings();
    }, []);

    const fetchSettings = async () => {
        try {
            const [settingsRes, ipsRes] = await Promise.all([
                axios.get(`${API_BASE}/settings`),
                axios.get(`${API_BASE}/trusted-ips`)
            ]);
            setTrustEnabled(settingsRes.data.trust_proxies_enabled === 1);
            setIps(ipsRes.data);
        } catch (err) {
            console.error('Failed to fetch security settings:', err);
        } finally {
            setLoading(false);
        }
    };

    const handleToggleTrust = async () => {
        setIsSaving(true);
        try {
            await axios.put(`${API_BASE}/settings`, { trust_proxies_enabled: !trustEnabled });
            setTrustEnabled(!trustEnabled);
            notify(true, !trustEnabled ? 'Filtrage IP activé' : 'Filtrage IP désactivé');
        } catch (err) {
            notify(false, 'Impossible de modifier le filtrage IP');
        } finally {
            setIsSaving(false);
        }
    };

    const handleAddIp = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            await axios.post(`${API_BASE}/trusted-ips`, { ip_address: newIp, description: newDesc });
            setNewIp('');
            setNewDesc('');
            fetchSettings();
            notify(true, 'Adresse IP ajoutée');
        } catch (err: any) {
            notify(false, err.response?.data?.error || 'Impossible d\'ajouter l\'adresse IP');
        }
    };

    const handleDeleteIp = async (id: number) => {
        if (!window.confirm('Retirer cette adresse IP de la liste de confiance ?')) return;
        try {
            await axios.delete(`${API_BASE}/trusted-ips/${id}`);
            fetchSettings();
            notify(true, 'Adresse IP retirée');
        } catch (err) {
            notify(false, 'Erreur lors de la suppression de l\'IP');
        }
    };

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <PageHeader
                icon={ShieldCheck}
                title="Sécurité & Trust Proxies"
                subtitle="Gérez la sécurité des accès API, le filtrage IP et les proxys de confiance."
                actions={!loading && tab === 'proxies' && <>
                    <Badge tone={trustEnabled ? 'emerald' : 'amber'}>{trustEnabled ? 'Filtrage actif' : 'Filtrage désactivé'}</Badge>
                    <Badge tone="slate">{ips.length} IP autorisée(s)</Badge>
                </>}
            />

            <Tabs value={tab} onChange={setTab} tabs={[
                { id: 'proxies', label: <><span className="sm:hidden">Proxies & IP</span><span className="hidden sm:inline">Proxies & IP de confiance</span></>, icon: Network },
                { id: 'cluster', label: <><span className="sm:hidden">Haute dispo.</span><span className="hidden sm:inline">Haute disponibilité</span></>, icon: ServerCog },
            ]} />

            {tab === 'cluster' ? <ClusterPage /> : loading ? <Loading /> : (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
                    <div className="space-y-3">
                        <Card title="Filtrage IP" icon={Filter} actions={isSaving ? <Loader2 size={14} className="animate-spin text-blue-600" /> : undefined}>
                            <div className="space-y-3">
                                <p className="text-xs text-slate-600 leading-relaxed">
                                    Si activé, seules les requêtes provenant des adresses IP listées seront autorisées à utiliser les jetons d'accès API.
                                </p>
                                <Toggle checked={trustEnabled} onChange={() => handleToggleTrust()} disabled={isSaving}
                                    label={trustEnabled ? 'Filtrage activé' : 'Filtrage désactivé'} />
                            </div>
                        </Card>

                        {!trustEnabled && (
                            <Notice tone="warn">
                                <b>Filtrage désactivé.</b> Toute requête possédant une clé API valide sera acceptée, sans restriction d'IP.
                            </Notice>
                        )}
                    </div>

                    <Card
                        className={`lg:col-span-2 ${trustEnabled ? '' : 'opacity-70'}`}
                        title="Liste des IP autorisées"
                        icon={Network}
                        bodyClassName=""
                    >
                        <form onSubmit={handleAddIp} className="px-3 sm:px-4 py-3 border-b border-slate-100 grid grid-cols-1 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] gap-2 items-end">
                            <Field label="Adresse IP">
                                <input
                                    type="text"
                                    disabled={!trustEnabled}
                                    placeholder="Ex: 192.168.1.50"
                                    value={newIp}
                                    onChange={(e) => setNewIp(e.target.value)}
                                    className={`${inputCls} font-mono`}
                                    required
                                />
                            </Field>
                            <Field label="Description">
                                <input
                                    type="text"
                                    disabled={!trustEnabled}
                                    placeholder="Description (opt.)"
                                    value={newDesc}
                                    onChange={(e) => setNewDesc(e.target.value)}
                                    className={inputCls}
                                />
                            </Field>
                            <Button type="submit" variant="primary" icon={Plus} disabled={!trustEnabled || !newIp} className="justify-center py-2.5">Ajouter</Button>
                        </form>

                        <div className="max-h-[500px] overflow-y-auto">
                            {ips.length === 0 ? (
                                <div className="text-center py-10 px-4">
                                    <ShieldCheck size={32} className="text-slate-200 mx-auto mb-2" />
                                    <h4 className="text-sm font-bold text-slate-700">Aucune adresse IP configurée</h4>
                                    <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
                                        Ajoutez des adresses IPv4 ou IPv6 qui seront autorisées à interroger l'API avec un jeton d'accès.
                                    </p>
                                </div>
                            ) : (
                                <div className="divide-y divide-slate-100">
                                    {ips.map(ip => (
                                        <div key={ip.id} className="px-3 sm:px-4 py-2 flex items-center justify-between gap-2 hover:bg-slate-50">
                                            <div className="min-w-0">
                                                <div className="font-mono font-bold text-slate-900 text-sm truncate">{ip.ip_address}</div>
                                                <div className="text-[11px] text-slate-500 truncate">{ip.description || 'Serveur Web'} · ajoutée le {new Date(ip.created_at).toLocaleDateString('fr-FR')}</div>
                                            </div>
                                            <button
                                                onClick={() => handleDeleteIp(ip.id)}
                                                disabled={!trustEnabled}
                                                className="p-2 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded shrink-0 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400 disabled:cursor-not-allowed"
                                                title="Supprimer cette IP"
                                            >
                                                <Trash2 size={15} />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </Card>
                </div>
            )}

            <Toast toast={toast} />
        </div>
    );
};

export default SecuritySettings;
