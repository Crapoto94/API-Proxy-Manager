import React, { useState, useEffect } from 'react';
import axios from 'axios';
import {
  Database, Save, Zap, Loader2, Users, Euro, RefreshCw, Box, Search as SearchIcon, Table, List, ChevronLeft
} from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Sheet, Notice, Loading } from '../components/ui';

const API_BASE = `${API_BASE_URL}/api`;

const OracleSettings: React.FC = () => {
    const [configs, setConfigs] = useState<any[]>([
        { type: 'FINANCES', host: '', port: 1521, service_name: '', username: '', password: '', is_enabled: 0 },
        { type: 'RH', host: '', port: 1521, service_name: '', username: '', password: '', is_enabled: 0 }
    ]);
    const [testResults, setTestResults] = useState<Record<string, { success: boolean, message: string, details?: string[] }>>({});
    const [isTesting, setIsTesting] = useState<Record<string, boolean>>({});
    const [loading, setLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [saveStatus, setSaveStatus] = useState<Record<string, { success: boolean, message: string } | null>>({});

    // Explorer State
    const [isExplorerOpen, setIsExplorerOpen] = useState(false);
    const [explorerType, setExplorerType] = useState<string | null>(null);
    const [tableList, setTableList] = useState<string[]>([]);
    const [selectedTable, setSelectedTable] = useState<string | null>(null);
    const [tableColumns, setTableColumns] = useState<string[]>([]);
    const [tablePreview, setTablePreview] = useState<any>(null);
    const [explorerLoading, setExplorerLoading] = useState(false);
    const [explorerError, setExplorerError] = useState<string | null>(null);
    const [searchTerm, setSearchTerm] = useState('');

    useEffect(() => {
        fetchSettings();
    }, []);

    const fetchSettings = async () => {
        try {
            const res = await axios.get(`${API_BASE}/oracle-settings`);
            if (res.data && Array.isArray(res.data)) {
                const types = ['FINANCES', 'RH'];
                const synced = types.map(t => {
                    const existing = res.data.find((d: any) => d.type === t);
                    return existing || { type: t, host: '', port: 1521, service_name: '', username: '', password: '', is_enabled: 0 };
                });
                setConfigs(synced);
            }
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    };

    const handleSave = async (config: any) => {
        setIsSaving(true);
        try {
            await axios.post(`${API_BASE}/oracle-settings`, config);
            setSaveStatus(prev => ({ ...prev, [config.type]: { success: true, message: 'Configuration enregistrée avec succès' } }));
            setTimeout(() => setSaveStatus(prev => ({ ...prev, [config.type]: null })), 3000);
        } catch (err: any) {
            console.error('Erreur lors de la sauvegarde');
            setSaveStatus(prev => ({ ...prev, [config.type]: { success: false, message: 'Erreur lors de la sauvegarde' } }));
        } finally {
            setIsSaving(false);
        }
    };

    const handleTest = async (type: string) => {
        const config = configs.find(c => c.type === type);
        if (!config) return;

        setIsTesting(prev => ({ ...prev, [type]: true }));
        try {
            const res = await axios.post(`${API_BASE}/oracle/test-connection`, { host: config.host, type });
            setTestResults(prev => ({ ...prev, [type]: { success: res.data.success, message: res.data.message } }));
        } catch (err: any) {
            setTestResults(prev => ({ ...prev, [type]: { success: false, message: err.response?.data?.message || 'Erreur de connexion' } }));
        } finally {
            setIsTesting(prev => ({ ...prev, [type]: false }));
        }
    };

    const openExplorer = async (type: string) => {
        setExplorerType(type);
        setIsExplorerOpen(true);
        setExplorerLoading(true);
        setExplorerError(null);
        setSelectedTable(null);
        setTableColumns([]);
        setTablePreview(null);
        setTableList([]);
        setSearchTerm('');

        try {
            const res = await axios.post(`${API_BASE}/oracle/check-tables`, { type });
            if (res.data.success) {
                setTableList(res.data.details || []);
            } else {
                setExplorerError(res.data.message || 'Impossible de lister les tables');
            }
        } catch (err: any) {
            setExplorerError(err.response?.data?.message || 'Erreur lors de la récupération des tables');
        } finally {
            setExplorerLoading(false);
        }
    };

    const exploreTable = async (tableName: string) => {
        if (!explorerType) return;
        setSelectedTable(tableName);
        setExplorerLoading(true);
        setExplorerError(null);

        try {
            const [colsRes, prevRes] = await Promise.all([
                axios.post(`${API_BASE}/oracle/table-columns`, { type: explorerType, tableName }),
                axios.post(`${API_BASE}/oracle/table-preview`, { type: explorerType, tableName })
            ]);

            setTableColumns(colsRes.data.columns || []);
            setTablePreview(prevRes.data.preview || null);
        } catch (err: any) {
            setExplorerError(err.response?.data?.message || 'Erreur lors de l\'exploration de la table');
        } finally {
            setExplorerLoading(false);
        }
    };

    const filteredTables = tableList.filter(t => t.toLowerCase().includes(searchTerm.toLowerCase()));

    if (loading) return <Loading />;

    const update = (type: string, patch: Record<string, any>) => setConfigs(configs.map(c => c.type === type ? { ...c, ...patch } : c));
    const enabledCount = configs.filter(c => c.is_enabled).length;

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <PageHeader
                icon={Database}
                title="Bases Oracle & Flux"
                subtitle="Synchronisation des données RH et Finances vers le proxy local."
                actions={<>
                    <Badge tone="orange">Accès direct obsolète</Badge>
                    <Badge tone={enabledCount ? 'emerald' : 'slate'}>{enabledCount}/{configs.length} base(s) activée(s)</Badge>
                </>}
            />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {configs.map(config => {
                    const fin = config.type === 'FINANCES';
                    const test = testResults[config.type];
                    const saved = saveStatus[config.type];
                    return (
                        <Card
                            key={config.type}
                            icon={fin ? Euro : Users}
                            title={<>Oracle {config.type} <Badge tone={config.is_enabled ? 'emerald' : 'slate'}>{config.is_enabled ? 'activée' : 'désactivée'}</Badge>{test && <Badge tone={test.success ? 'emerald' : 'rose'}>{test.success ? 'connexion OK' : 'échec connexion'}</Badge>}</>}
                            actions={<Toggle checked={!!config.is_enabled} onChange={v => update(config.type, { is_enabled: v ? 1 : 0 })} label="Activer" />}
                        >
                            <div className="space-y-3">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <Field label="Hôte / IP Scan" className="sm:col-span-2">
                                        <input className={inputCls} value={config.host} onChange={e => update(config.type, { host: e.target.value })} />
                                    </Field>
                                    <Field label="Port (Listener)">
                                        <input type="number" className={inputCls} value={config.port} onChange={e => update(config.type, { port: parseInt(e.target.value) })} />
                                    </Field>
                                    <Field label="Service Name / SID">
                                        <input className={inputCls} value={config.service_name} onChange={e => update(config.type, { service_name: e.target.value })} />
                                    </Field>
                                    <Field label="Schéma">
                                        <input className={inputCls} value={config.username} onChange={e => update(config.type, { username: e.target.value })} />
                                    </Field>
                                    <Field label="Mot de passe" hint="Laisser tel quel (ou vide) pour conserver le mot de passe enregistré.">
                                        <input type="password" placeholder="••••••••" className={inputCls} value={config.password} onChange={e => update(config.type, { password: e.target.value })} autoComplete="new-password" />
                                    </Field>
                                </div>

                                <div className="flex gap-2 flex-wrap">
                                    <Button variant="primary" icon={Save} loading={isSaving} onClick={() => handleSave(config)}>Enregistrer</Button>
                                    <Button icon={Zap} loading={!!isTesting[config.type]} onClick={() => handleTest(config.type)}>Tester</Button>
                                    <Button icon={Table} onClick={() => openExplorer(config.type)} disabled={!config.host} className="sm:ml-auto">Parcourir les tables & vues</Button>
                                </div>

                                {saved && <Notice tone={saved.success ? 'ok' : 'error'}>{saved.message}</Notice>}
                                {test && <Notice tone={test.success ? 'ok' : 'error'}><span className="break-words">{test.message}</span></Notice>}
                            </div>
                        </Card>
                    );
                })}
            </div>

            <Notice tone="info">
                <b className="inline-flex items-center gap-1"><Box size={12} /> Architecture proxy Oracle :</b> le proxy APM agit comme une zone tampon. Il gère les pools de connexions et les synchronisations asynchrones pour éviter toute saturation des ressources critiques du SI.
            </Notice>

            {/* Explorateur */}
            {isExplorerOpen && (
                <Sheet wide title={<span className="flex items-center gap-2"><Database size={16} className="text-blue-600" />Explorateur Oracle {explorerType}</span>} onClose={() => setIsExplorerOpen(false)}
                    footer={<Button onClick={() => setIsExplorerOpen(false)}>Fermer</Button>}>
                    <div className="flex flex-col md:flex-row gap-3 md:h-[60vh] min-h-0">
                        {/* Liste des tables (masquée sur smartphone quand une table est ouverte) */}
                        <div className={`md:w-64 md:shrink-0 flex flex-col min-h-0 border border-slate-200 rounded-lg ${selectedTable ? 'hidden md:flex' : 'flex'}`}>
                            <div className="p-2 border-b border-slate-100">
                                <div className="relative">
                                    <SearchIcon className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" size={13} />
                                    <input className="w-full text-xs border border-slate-200 rounded pl-7 pr-2 py-1.5 outline-none focus:border-blue-500"
                                        placeholder="Rechercher une table…" value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
                                </div>
                                <div className="text-[10px] text-slate-400 font-bold mt-1">{filteredTables.length} objet(s)</div>
                            </div>
                            <div className="flex-1 overflow-y-auto p-1 max-h-[55vh] md:max-h-none">
                                {explorerLoading && tableList.length === 0 ? (
                                    <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400"><Loader2 className="animate-spin" size={16} /> Chargement…</div>
                                ) : filteredTables.map(tableName => (
                                    <button key={tableName} onClick={() => exploreTable(tableName)}
                                        className={`w-full text-left px-2 py-1.5 rounded text-xs font-bold flex items-center gap-2 ${selectedTable === tableName ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
                                        <Box size={12} className={`shrink-0 ${selectedTable === tableName ? 'text-white/60' : 'text-slate-400'}`} />
                                        <span className="truncate font-mono">{tableName}</span>
                                    </button>
                                ))}
                                {!explorerLoading && filteredTables.length === 0 && (
                                    <p className="text-center py-8 text-xs text-slate-400 italic">Aucun objet trouvé</p>
                                )}
                            </div>
                        </div>

                        {/* Détail */}
                        <div className={`flex-1 min-w-0 min-h-0 overflow-y-auto space-y-3 ${selectedTable ? '' : 'hidden md:block'}`}>
                            {explorerError && <Notice tone="error">{explorerError}</Notice>}

                            {!selectedTable && !explorerLoading && !explorerError && (
                                <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-2 py-10">
                                    <Table size={32} className="text-slate-300" />
                                    <p className="text-xs text-center max-w-xs">Sélectionnez une table pour voir sa structure et un aperçu.</p>
                                </div>
                            )}

                            {selectedTable && (
                                <>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <Button variant="ghost" icon={ChevronLeft} className="md:hidden -ml-2" onClick={() => setSelectedTable(null)}>Tables</Button>
                                        <h4 className="text-sm font-black text-slate-900 font-mono truncate min-w-0 max-w-full">{selectedTable}</h4>
                                        <Badge tone="slate"><Box size={10} /> {tableColumns.length} colonnes</Badge>
                                        {explorerLoading && <Loader2 size={14} className="animate-spin text-blue-600" />}
                                    </div>

                                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                                        <Card title="Structure des colonnes" icon={List} bodyClassName="p-2 max-h-64 overflow-y-auto">
                                            <div className="space-y-1">
                                                {tableColumns.map(col => (
                                                    <div key={col} className="px-2 py-1 bg-slate-50 border border-slate-100 rounded text-[11px] font-mono font-bold text-slate-700 truncate" title={col}>{col}</div>
                                                ))}
                                                {tableColumns.length === 0 && <p className="text-center py-4 text-xs text-slate-400 italic">—</p>}
                                            </div>
                                        </Card>
                                        <Card title="Aperçu (1ère ligne)" icon={RefreshCw} bodyClassName="p-2 max-h-64 overflow-y-auto">
                                            {tablePreview ? (
                                                <div className="space-y-1">
                                                    {Object.entries(tablePreview).map(([key, value]) => (
                                                        <div key={key} className="px-2 py-1 bg-slate-50 rounded border border-slate-100">
                                                            <p className="text-[9px] font-black uppercase text-slate-400 truncate">{key}</p>
                                                            <p className="text-[11px] font-mono text-blue-900 break-all">{String(value)}</p>
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                <p className="text-center py-4 text-xs text-slate-400 italic">Aucune donnée trouvée</p>
                                            )}
                                        </Card>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                </Sheet>
            )}
        </div>
    );
};

export default OracleSettings;
