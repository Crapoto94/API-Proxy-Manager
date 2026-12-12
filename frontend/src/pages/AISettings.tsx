import React, { useState, useEffect } from 'react';
import axios from 'axios';
import {
    Bot,
    Loader2,
    ShieldCheck,
    Plus,
    Trash2,
    CheckCircle2,
    XCircle,
    HelpCircle,
    RefreshCw,
    Zap,
    Search,
    Save,
    Cloud,
    Server,
    SlidersHorizontal,
    Cpu
} from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Notice, Toast, Loading } from '../components/ui';

const API_BASE = `${API_BASE_URL}/api/ai`;

interface AiSettings {
    groq_api_key: string;
    nvidia_api_key: string;
    ollama_url: string;
    ollama_enabled: number;
    vllm_url: string;
    vllm_enabled: number;
    whisper_url: string;
    whisper_enabled: number;
    default_model_id: number | null;
    query_timeout_ms: number;
    max_tokens: number;
}

interface AiModel {
    id: number;
    key: string;
    provider: 'groq' | 'nvidia' | 'ollama' | 'vllm' | 'whisper';
    provider_label: string;
    local?: boolean;
    capabilities?: string[];
    name: string;
    model: string;
    is_active: boolean;
    active: boolean;
    is_default: boolean;
    last_test: {
        status: 'ok' | 'error' | 'unknown';
        message: string | null;
        latency_ms: number | null;
        tested_at: string | null;
    };
}

const PROVIDER_OPTIONS = [
    { id: 'groq', label: 'Groq' },
    { id: 'nvidia', label: 'NVIDIA NIM' },
    { id: 'ollama', label: 'Ollama' },
    { id: 'vllm', label: 'vLLM Qwen3-Omni (local)' },
    { id: 'whisper', label: 'Faster-Whisper STT (local)' }
];

interface CatalogModel {
    id: string;
    context_length?: number | null;
    owned_by?: string | null;
    size?: number | null;
    parameter_size?: string | null;
    quantization?: string | null;
    family?: string | null;
}

const StatusBadge: React.FC<{ lastTest: AiModel['last_test'] }> = ({ lastTest }) => {
    const title = lastTest.tested_at
        ? `${lastTest.message || ''}\nTesté le ${new Date(lastTest.tested_at).toLocaleString()}`
        : 'Jamais testé';
    if (lastTest.status === 'ok') return <Badge tone="emerald" title={title}><CheckCircle2 size={10} /> OK{lastTest.latency_ms != null ? ` · ${lastTest.latency_ms} ms` : ''}</Badge>;
    if (lastTest.status === 'error') return <Badge tone="rose" title={title}><XCircle size={10} /> Erreur</Badge>;
    return <Badge tone="slate" title={title}><HelpCircle size={10} /> Jamais testé</Badge>;
};

const AISettings: React.FC = () => {
    const [settings, setSettings] = useState<AiSettings>({
        groq_api_key: '',
        nvidia_api_key: '',
        ollama_url: '',
        ollama_enabled: 0,
        vllm_url: '',
        vllm_enabled: 0,
        whisper_url: '',
        whisper_enabled: 0,
        default_model_id: null,
        query_timeout_ms: 300000,
        max_tokens: 16000
    });
    const [models, setModels] = useState<AiModel[]>([]);
    const [loading, setLoading] = useState(true);
    const [savingSettings, setSavingSettings] = useState(false);
    const [testingAll, setTestingAll] = useState(false);
    const [testingId, setTestingId] = useState<number | null>(null);
    const [newModel, setNewModel] = useState({ provider: 'groq', name: '', model: '' });
    const [adding, setAdding] = useState(false);
    const [catalog, setCatalog] = useState<CatalogModel[] | null>(null);
    const [catalogLoading, setCatalogLoading] = useState(false);
    const [catalogError, setCatalogError] = useState<string | null>(null);
    const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);

    const notify = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 5000); };

    const load = async () => {
        try {
            const [settingsRes, modelsRes] = await Promise.all([
                axios.get(`${API_BASE}/settings`),
                axios.get(`${API_BASE}/models`)
            ]);
            setSettings(settingsRes.data);
            setModels(modelsRes.data);
        } catch (err) {
            console.error('Failed to load AI settings:', err);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { load(); }, []);

    const handleSaveSettings = async (e: React.FormEvent) => {
        e.preventDefault();
        setSavingSettings(true);
        try {
            await axios.put(`${API_BASE}/settings`, settings);
            await load();
            notify(true, 'Paramètres IA enregistrés');
        } catch (err: any) {
            notify(false, 'Erreur lors de l\'enregistrement : ' + (err.response?.data?.error || err.message));
        } finally {
            setSavingSettings(false);
        }
    };

    const handleAddModel = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newModel.name.trim() || !newModel.model.trim()) return;
        setAdding(true);
        try {
            await axios.post(`${API_BASE}/models`, newModel);
            setNewModel({ provider: newModel.provider, name: '', model: '' });
            await load();
            notify(true, 'Modèle ajouté');
        } catch (err: any) {
            notify(false, 'Erreur lors de l\'ajout : ' + (err.response?.data?.error || err.message));
        } finally {
            setAdding(false);
        }
    };

    const handleFetchCatalog = async () => {
        setCatalogLoading(true);
        setCatalogError(null);
        setCatalog(null);
        try {
            // Envoie la clé/URL telle que saisie à l'écran (même non sauvegardée) : évite
            // d'obliger l'admin à cliquer sur "Sauvegarder" avant de pouvoir lister les modèles.
            const params: Record<string, string> = { provider: newModel.provider };
            if (newModel.provider === 'groq') params.api_key = settings.groq_api_key || '';
            if (newModel.provider === 'nvidia') params.api_key = settings.nvidia_api_key || '';
            if (newModel.provider === 'ollama') params.url = settings.ollama_url || '';
            if (newModel.provider === 'vllm') params.url = settings.vllm_url || '';
            if (newModel.provider === 'whisper') params.url = settings.whisper_url || '';
            const res = await axios.get(`${API_BASE}/models/catalog`, { params });
            setCatalog(res.data);
        } catch (err: any) {
            setCatalogError(err.response?.data?.error || err.message);
        } finally {
            setCatalogLoading(false);
        }
    };

    const handleDeleteModel = async (id: number) => {
        if (!confirm('Supprimer ce modèle ?')) return;
        try {
            await axios.delete(`${API_BASE}/models/${id}`);
            await load();
            notify(true, 'Modèle supprimé');
        } catch (err) {
            notify(false, 'Erreur lors de la suppression');
        }
    };

    const handleToggleActive = async (m: AiModel) => {
        try {
            await axios.put(`${API_BASE}/models/${m.id}`, { name: m.name, model: m.model, is_active: !m.is_active });
            await load();
        } catch (err) {
            notify(false, 'Erreur lors de la mise à jour');
        }
    };

    const handleTestModel = async (id: number) => {
        setTestingId(id);
        try {
            const res = await axios.post(`${API_BASE}/models/${id}/test`);
            await load();
            if (!res.data.success) notify(false, 'Échec du test : ' + res.data.message);
            else notify(true, 'Test réussi');
        } catch (err: any) {
            notify(false, 'Erreur réseau ou serveur : ' + (err.response?.data?.message || err.message));
        } finally {
            setTestingId(null);
        }
    };

    const handleTestAll = async () => {
        setTestingAll(true);
        try {
            const res = await axios.post(`${API_BASE}/test-all`);
            await load();
            notify(res.data.ok === res.data.tested, `${res.data.ok}/${res.data.tested} modèle(s) opérationnel(s)`);
        } catch (err: any) {
            notify(false, 'Erreur lors du test global : ' + (err.response?.data?.error || err.message));
        } finally {
            setTestingAll(false);
        }
    };

    if (loading) return <Loading />;

    const activeModels = models.filter(m => m.active);
    const okModels = activeModels.filter(m => m.last_test.status === 'ok');
    const errModels = activeModels.filter(m => m.last_test.status === 'error');
    const serviceTone = activeModels.length === 0 ? 'slate' : errModels.length === 0 && okModels.length === activeModels.length ? 'emerald' : okModels.length === 0 ? 'rose' : 'amber';

    const set = <K extends keyof AiSettings>(k: K, v: AiSettings[K]) => setSettings({ ...settings, [k]: v });

    const testBtn = (m: AiModel) => (
        <button onClick={() => handleTestModel(m.id)} disabled={testingId === m.id} className="p-2 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded" title="Tester maintenant">
            {testingId === m.id ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
        </button>
    );
    const deleteBtn = (m: AiModel) => (
        <button onClick={() => handleDeleteModel(m.id)} className="p-2 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded" title="Supprimer"><Trash2 size={15} /></button>
    );
    const providerCell = (m: AiModel) => (
        <>
            <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-bold text-slate-800">{m.provider_label}</span>
                {m.local && <Badge tone="emerald">LOCAL</Badge>}
            </div>
            {m.capabilities && m.capabilities.length > 0 && (
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wide mt-0.5">{m.capabilities.join(' · ')}</div>
            )}
        </>
    );

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <PageHeader
                icon={Bot}
                title="Intelligence Artificielle"
                subtitle={<>Fournisseurs IA (Groq, NVIDIA NIM, Ollama) et IA <b>locales</b> (vLLM Qwen3-Omni, Faster-Whisper), exposés via l'API Ville.</>}
                actions={<>
                    <Badge tone={serviceTone}>
                        {activeModels.length === 0 ? 'Aucun modèle actif' : `${okModels.length}/${activeModels.length} modèle(s) actif(s) opérationnel(s)`}
                    </Badge>
                    <Button variant="primary" icon={Zap} loading={testingAll} onClick={handleTestAll}>Tester tous les modèles</Button>
                </>}
            />

            <Notice tone="info">
                <span className="inline-flex items-center gap-1 font-bold"><ShieldCheck size={12} /> Surveillance automatique :</span> chaque modèle actif est testé <b>toutes les heures</b>.
                L'API externe <code className="bg-white border border-slate-200 px-1 rounded">/api/v1/ai/models</code> renvoie l'état du dernier test sans re-tester en direct.
            </Notice>

            <form onSubmit={handleSaveSettings} className="space-y-4">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <Card title="Fournisseurs cloud" icon={Cloud}>
                        <div className="grid grid-cols-1 gap-3">
                            <Field label="Clé API Groq">
                                <input type="password" value={settings.groq_api_key || ''} onChange={e => set('groq_api_key', e.target.value)} className={inputCls} placeholder="gsk_••••••••••••••••" autoComplete="off" />
                            </Field>
                            <Field label="Clé API NVIDIA NIM">
                                <input type="password" value={settings.nvidia_api_key || ''} onChange={e => set('nvidia_api_key', e.target.value)} className={inputCls} placeholder="nvapi-••••••••••••••••" autoComplete="off" />
                            </Field>
                        </div>
                    </Card>

                    <Card title="Ollama" icon={Server} actions={<Toggle checked={!!settings.ollama_enabled} onChange={v => set('ollama_enabled', v ? 1 : 0)} label="Activer Ollama" />}>
                        <Field label="URL instance Ollama">
                            <input type="text" value={settings.ollama_url || ''} onChange={e => set('ollama_url', e.target.value)} className={inputCls} placeholder="http://10.103.130.166:11434" />
                        </Field>
                    </Card>

                    <Card title={<>vLLM — Qwen3-Omni <Badge tone="emerald">LOCAL</Badge></>} icon={Cpu} actions={<Toggle checked={!!settings.vllm_enabled} onChange={v => set('vllm_enabled', v ? 1 : 0)} label="Activer" />}>
                        <Field label="Base URL vLLM" hint="LLM multimodal hébergé sur le réseau interne (texte, image, audio). Participe au flux d'interrogation comme les autres fournisseurs.">
                            <input type="text" value={settings.vllm_url || ''} onChange={e => set('vllm_url', e.target.value)} className={inputCls} placeholder="http://10.103.130.166:8090/v1" />
                        </Field>
                    </Card>

                    <Card title={<>Faster-Whisper — STT <Badge tone="emerald">LOCAL</Badge></>} icon={Cpu} actions={<Toggle checked={!!settings.whisper_enabled} onChange={v => set('whisper_enabled', v ? 1 : 0)} label="Activer" />}>
                        <Field label="Base URL Faster-Whisper" hint={<>Transcription audio hébergée sur le réseau interne. Exposé via <code className="bg-slate-100 px-1 rounded">/api/v1/ai/transcribe</code> (ne répond pas au chat).</>}>
                            <input type="text" value={settings.whisper_url || ''} onChange={e => set('whisper_url', e.target.value)} className={inputCls} placeholder="http://10.103.130.166:8091/v1" />
                        </Field>
                    </Card>
                </div>

                <Card title="Requêtes" icon={SlidersHorizontal}>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <Field label="Délai d'attente /api/v1/ai/query (secondes)" hint="Augmentez si une IA locale (Ollama) ou un prompt long (ex. résumé de réunion) dépasse le délai par défaut (5 min). Pensez aussi au délai du reverse-proxy éventuel devant cette API.">
                            <input type="number" min={10} max={1200} step={10}
                                value={Math.round((settings.query_timeout_ms ?? 300000) / 1000)}
                                onChange={e => set('query_timeout_ms', (Number(e.target.value) || 300) * 1000)}
                                className={inputCls} />
                        </Field>
                        <Field label="Longueur max de réponse (tokens)" hint="Si une réponse se termine par « ⚠️ Réponse tronquée (limite de longueur atteinte). », augmentez cette valeur. Un modèle local peut monter bien plus haut que ce défaut.">
                            <input type="number" min={256} max={128000} step={500}
                                value={settings.max_tokens ?? 16000}
                                onChange={e => set('max_tokens', Number(e.target.value) || 16000)}
                                className={inputCls} />
                        </Field>
                        <Field label="Modèle par défaut" className="md:col-span-2">
                            <select value={settings.default_model_id ?? ''} onChange={e => set('default_model_id', e.target.value ? Number(e.target.value) : null)} className={inputCls}>
                                <option value="">Automatique (premier fournisseur actif)</option>
                                {models.map(m => (
                                    <option key={m.id} value={m.id}>{m.provider_label} — {m.name} ({m.model})</option>
                                ))}
                            </select>
                        </Field>
                    </div>
                </Card>

                <div className="flex justify-end">
                    <Button type="submit" variant="primary" icon={Save} loading={savingSettings}>{savingSettings ? 'Enregistrement…' : 'Enregistrer les paramètres'}</Button>
                </div>
            </form>

            <Card title={<>Modèles configurés <span className="text-[10px] font-black text-slate-400">{models.length}</span></>} icon={Bot} bodyClassName="">
                {/* Ordinateur : tableau */}
                <table data-desktop-only className="hidden md:table w-full text-xs">
                    <thead className="text-[10px] uppercase text-slate-400 font-black bg-slate-50/60">
                        <tr>
                            <th className="text-left px-3 py-2">Fournisseur</th>
                            <th className="text-left px-2">Nom</th>
                            <th className="text-left px-2">Modèle technique</th>
                            <th className="text-left px-2">Actif</th>
                            <th className="text-left px-2">Dernier test</th>
                            <th className="text-right px-3">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {models.map(m => (
                            <tr key={m.id} className={`border-t border-slate-100 hover:bg-slate-50 ${!m.active ? 'opacity-50' : ''}`}>
                                <td className="px-3 py-2">{providerCell(m)}</td>
                                <td className="px-2 font-bold text-slate-900">
                                    <div className="flex items-center gap-1.5 flex-wrap">{m.name}{m.is_default && <Badge tone="blue">DÉFAUT</Badge>}</div>
                                </td>
                                <td className="px-2 font-mono text-[11px] text-slate-500 max-w-[260px] truncate" title={m.model}>{m.model}</td>
                                <td className="px-2"><Toggle checked={!!m.is_active} onChange={() => handleToggleActive(m)} /></td>
                                <td className="px-2"><StatusBadge lastTest={m.last_test} /></td>
                                <td className="px-3"><div className="flex items-center justify-end gap-0.5">{testBtn(m)}{deleteBtn(m)}</div></td>
                            </tr>
                        ))}
                        {models.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-slate-400 italic">Aucun modèle configuré pour l'instant</td></tr>}
                    </tbody>
                </table>

                {/* Smartphone : cartes */}
                <div className="md:hidden divide-y divide-slate-100">
                    {models.map(m => (
                        <div key={m.id} className={`p-3 space-y-1.5 ${!m.active ? 'opacity-50' : ''}`}>
                            <div className="flex items-start gap-2">
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-bold text-sm text-slate-900">{m.name}</span>
                                        {m.is_default && <Badge tone="blue">DÉFAUT</Badge>}
                                    </div>
                                    <div className="font-mono text-[11px] text-slate-500 truncate" title={m.model}>{m.model}</div>
                                </div>
                                <Toggle checked={!!m.is_active} onChange={() => handleToggleActive(m)} />
                            </div>
                            <div className="text-xs">{providerCell(m)}</div>
                            <div className="flex items-center gap-2">
                                <StatusBadge lastTest={m.last_test} />
                                <div className="ml-auto flex items-center gap-0.5">{testBtn(m)}{deleteBtn(m)}</div>
                            </div>
                        </div>
                    ))}
                    {models.length === 0 && <p className="p-6 text-center text-xs text-slate-400 italic">Aucun modèle configuré pour l'instant</p>}
                </div>

                <form onSubmit={handleAddModel} className="p-3 sm:p-4 bg-slate-50/60 border-t border-slate-100 space-y-3">
                    <div className="text-[10px] font-black text-slate-500 uppercase tracking-wide flex items-center gap-1.5"><Plus size={12} /> Ajouter un modèle</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto] gap-3 items-end">
                        <Field label="Fournisseur">
                            <select
                                value={newModel.provider}
                                onChange={e => {
                                    setNewModel({ ...newModel, provider: e.target.value });
                                    setCatalog(null);
                                    setCatalogError(null);
                                }}
                                className={inputCls}
                            >
                                {PROVIDER_OPTIONS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                            </select>
                        </Field>
                        <Field label="Nom">
                            <input type="text" value={newModel.name} onChange={e => setNewModel({ ...newModel, name: e.target.value })} placeholder="Rapide" className={inputCls} />
                        </Field>
                        <Field label="Identifiant technique" className="sm:col-span-2 lg:col-span-1">
                            <input type="text" value={newModel.model} onChange={e => setNewModel({ ...newModel, model: e.target.value })} placeholder="llama-3.1-8b-instant" className={`${inputCls} font-mono`} />
                        </Field>
                        <div className="flex gap-2 flex-wrap sm:col-span-2 lg:col-span-1">
                            <Button type="button" icon={Search} loading={catalogLoading} onClick={handleFetchCatalog} title="Interroger l'API du fournisseur pour lister les modèles disponibles">Modèles dispo</Button>
                            <Button type="submit" variant="primary" icon={Plus} loading={adding}>Ajouter</Button>
                        </div>
                    </div>

                    {catalogError && <Notice tone="error">{catalogError}</Notice>}

                    {catalog && (
                        <div className="space-y-2">
                            <div className="text-[10px] font-black text-slate-500 uppercase tracking-wide">
                                {catalog.length > 0
                                    ? `${catalog.length} modèle(s) disponible(s) chez ${PROVIDER_OPTIONS.find(p => p.id === newModel.provider)?.label} — cliquez pour choisir`
                                    : 'Aucun modèle retourné par le fournisseur'}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-56 overflow-y-auto">
                                {catalog.map(m => {
                                    const meta = [
                                        m.context_length ? `contexte ${m.context_length.toLocaleString()}` : null,
                                        m.parameter_size ? `${m.parameter_size} params` : null,
                                        m.quantization || null,
                                        m.family || null,
                                        m.size ? `${(m.size / 1e9).toFixed(1)} Go` : null,
                                        m.owned_by || null
                                    ].filter(Boolean).join(' · ');
                                    return (
                                        <button
                                            key={m.id}
                                            type="button"
                                            onClick={() => setNewModel({ ...newModel, model: m.id, name: newModel.name || m.id })}
                                            className={`min-w-0 text-left px-2.5 py-1.5 rounded-md border ${newModel.model === m.id ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-white hover:border-blue-300'}`}
                                        >
                                            <div className="font-mono text-[11px] font-bold text-slate-700 truncate" title={m.id}>{m.id}</div>
                                            {meta && <div className="text-[10px] text-slate-400 truncate" title={meta}>{meta}</div>}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </form>
            </Card>

            <Toast toast={toast} />
        </div>
    );
};

export default AISettings;
