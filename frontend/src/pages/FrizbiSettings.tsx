import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Smartphone, Shield, Send, Save, Server, Lock, X } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Notice, Loading } from '../components/ui';

interface FrizbiSettingsData {
  is_enabled: number;
  api_url: string;
  client_id: string;
  client_secret: string;
  sender_id: string;
}

const API_BASE = `${API_BASE_URL}/api`;

const FrizbiSettings: React.FC = () => {
  const [settings, setSettings] = useState<FrizbiSettingsData>({
    is_enabled: 0,
    api_url: 'https://apiv2.frizbi.evolnet.fr',
    client_id: '',
    client_secret: '',
    sender_id: 'IVRY'
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMobile, setTestMobile] = useState('');
  const [status, setStatus] = useState<{ type: 'success' | 'error', message: string } | null>(null);

  useEffect(() => { fetchSettings(); }, []);

  const fetchSettings = async () => {
    try {
      const res = await axios.get(`${API_BASE}/admin/frizbi-settings`);
      if (res.data) setSettings(res.data);
    } catch (err) {
      console.error("Error fetching Frizbi settings", err);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setStatus(null);
    try {
      await axios.post(`${API_BASE}/admin/frizbi-settings`, settings);
      setStatus({ type: 'success', message: 'Paramètres enregistrés avec succès' });
    } catch (err: any) {
      setStatus({ type: 'error', message: err.response?.data?.message || 'Erreur lors de l\'enregistrement' });
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setStatus(null);
    try {
      const res = await axios.post(`${API_BASE}/admin/frizbi/test-connection`, {
        api_url: settings.api_url,
        client_id: settings.client_id,
        client_secret: settings.client_secret
      });
      setStatus({ type: 'success', message: res.data.message });
    } catch (err: any) {
      setStatus({ type: 'error', message: err.response?.data?.message || 'Échec de la connexion' });
    } finally {
      setTesting(false);
    }
  };

  const sendTestSMS = async () => {
    if (!testMobile) return setStatus({ type: 'error', message: 'Veuillez saisir un numéro de mobile' });
    setTesting(true);
    setStatus(null);
    try {
      await axios.post(`${API_BASE}/admin/frizbi/send-test`, { mobile: testMobile });
      setStatus({ type: 'success', message: 'SMS de test envoyé avec succès !' });
    } catch (err: any) {
      setStatus({ type: 'error', message: err.response?.data?.message || 'Erreur lors de l\'envoi' });
    } finally {
      setTesting(false);
    }
  };

  if (loading) return <Loading />;

  return (
    <div className="space-y-4 animate-in fade-in duration-300">
      <PageHeader
        icon={Smartphone}
        title="SMS Frizbi"
        subtitle="Accès à l'API Frizbi pour l'envoi de SMS système."
        actions={<>
          <Badge tone={settings.is_enabled ? 'emerald' : 'slate'}>{settings.is_enabled ? 'Service activé' : 'Service désactivé'}</Badge>
          <Button icon={Shield} loading={testing} onClick={testConnection} disabled={!settings.client_id}>Tester la connexion</Button>
          <Button variant="primary" icon={Save} loading={saving} onClick={handleSave}>Enregistrer</Button>
        </>}
      />

      {status && (
        <Notice tone={status.type === 'success' ? 'ok' : 'error'}>
          <div className="flex items-start gap-2">
            <span className="flex-1 min-w-0 break-words font-bold">{status.message}</span>
            <button onClick={() => setStatus(null)} className="shrink-0 opacity-60 hover:opacity-100" aria-label="Fermer"><X size={14} /></button>
          </div>
        </Notice>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card title="Configuration générale" icon={Server}>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3 px-3 py-2 bg-slate-50 rounded-md border border-slate-100">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900">État du service</p>
                <p className="text-[11px] text-slate-500">Activer ou désactiver l'envoi de SMS</p>
              </div>
              <Toggle checked={!!settings.is_enabled} onChange={v => setSettings({ ...settings, is_enabled: v ? 1 : 0 })} />
            </div>
            <Field label="URL de l'API">
              <input className={`${inputCls} font-mono text-xs`} value={settings.api_url} onChange={e => setSettings({ ...settings, api_url: e.target.value })} />
            </Field>
            <Field label="Sender ID" hint={<>La personnalisation de l'émetteur (TPOA) est <b>activée par défaut</b> : le destinataire voit ce Sender ID (11 caractères max). Un appel à l'API d'envoi peut la désactiver avec <code className="bg-slate-100 px-1 rounded">tpoa: false</code>.</>}>
              <input className={inputCls} value={settings.sender_id} onChange={e => setSettings({ ...settings, sender_id: e.target.value })} maxLength={11} />
            </Field>
          </div>
        </Card>

        <div className="space-y-4">
          <Card title="Identifiants API Frizbi" icon={Lock}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Client ID">
                <input className={inputCls} value={settings.client_id} onChange={e => setSettings({ ...settings, client_id: e.target.value })} autoComplete="off" />
              </Field>
              <Field label="Client Secret" hint="Laisser tel quel (ou vide) pour conserver le secret enregistré.">
                <input type="password" className={inputCls} value={settings.client_secret} onChange={e => setSettings({ ...settings, client_secret: e.target.value })} autoComplete="new-password" />
              </Field>
            </div>
          </Card>

          <Card title="Test rapide" icon={Send}>
            <div className="space-y-2">
              <p className="text-xs text-slate-500">Envoie un SMS de test avec la configuration <b>enregistrée</b>.</p>
              <div className="flex gap-2 items-end">
                <Field label="Numéro de mobile" className="flex-1 min-w-0">
                  <input type="tel" className={inputCls} value={testMobile} onChange={e => setTestMobile(e.target.value)} placeholder="06XXXXXXXX" />
                </Field>
                <Button icon={Send} onClick={sendTestSMS} disabled={testing || !testMobile || !settings.client_id} className="shrink-0">Envoyer</Button>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};

export default FrizbiSettings;
