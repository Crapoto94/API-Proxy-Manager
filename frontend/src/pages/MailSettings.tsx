import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Save, Send, Shield, Mail, User, Server, Code, Eye } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Badge, Field, inputCls, Toggle, Button, Notice, Loading } from '../components/ui';

const API_BASE = `${API_BASE_URL}/api`;

const MailSettings: React.FC = () => {
    const [settings, setSettings] = useState<any>({
        smtp_host: '', smtp_port: 587, smtp_user: '', smtp_pass: '',
        smtp_secure: 'tls', sender_email: '', sender_name: 'APM Proxy',
        footer_line1: 'DIRECTION DES SYSTEMES D\'INFORMATION',
        footer_line2: 'Assistance Technique',
        footer_line3: 'Téléphone : 01 49 60 29 88 • Interne : 29 88',
        footer_color: '#004a99',
        template_html: `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml">
<body style="margin: 0; padding: 0; min-width: 100%; background-color: #f4f7f9; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;">
    <table width="100%" bgcolor="#f4f7f9" border="0" cellpadding="0" cellspacing="0" style="background-color: #f4f7f9;">
    <tr>
        <td style="padding: 40px 0;">
            <table align="center" cellpadding="0" cellspacing="0" border="0" style="width: 100%; max-width: 750px;">
                <tr>
                    <td align="center" style="padding-bottom: 30px;">
                        <img src="Ivry.png" width="180" border="0" alt="Ivry s/ Seine" />
                        <div style="font-size: 18px; font-weight: 700; color: #1a202c; margin-top: 10px;">Ville d'Ivry-sur-seine</div>
                    </td>
                </tr>
                <tr>
                    <td bgcolor="#ffffff" style="background-color: #ffffff; padding: 40px; border: 1px solid #e1e7ed; border-radius: 12px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
                        <table width="100%" border="0" cellspacing="0" cellpadding="0">
                            <tr>
                                <td style="font-size: 16px; line-height: 1.6; color: #2d3748;">
                                    {{content}}
                                </td>
                            </tr>
                        </table>
                    </td>
                </tr>
                <tr>
                    <td align="center" style="padding: 30px;">
                        <table width="100%" border="0" cellspacing="0" cellpadding="0">
                            <tr>
                                <td height="4" style="height: 4px; background: linear-gradient(to right, #e53e3e, {{footerColor}}); border-radius: 2px;"></td>
                            </tr>
                        </table>
                        <br />
                        <table width="100%" border="0" cellspacing="0" cellpadding="0">
                            <tr>
                                <td align="center" style="color: #718096; font-size: 13px; line-height: 20px;">
                                    <div style="text-transform: uppercase; letter-spacing: 1.2px; font-weight: 800; color: {{footerColor}}; font-size: 11px; margin-bottom: 5px;">{{footer1}}</div>
                                    <div style="font-weight: 600; color: #4a5568;">{{footer2}}</div>
                                    <div>{{footer3}}</div>
                                </td>
                            </tr>
                        </table>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    </table>
</body>
</html>`
    });
    const [testEmail, setTestEmail] = useState('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [status, setStatus] = useState<{ type: 'success' | 'error', msg: string } | null>(null);
    const [showHtml, setShowHtml] = useState(false);
    // Où afficher le dernier message : près du bouton Enregistrer ou du test d'envoi
    const [statusFrom, setStatusFrom] = useState<'save' | 'test'>('save');

    useEffect(() => { fetchSettings(); }, []);

    const fetchSettings = async () => {
        try {
            const res = await axios.get(`${API_BASE}/mail-settings`);
            if (res.data) setSettings(res.data);
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    };

    const handleSave = async () => {
        setSaving(true);
        setStatus(null);
        setStatusFrom('save');
        try {
            await axios.post(`${API_BASE}/mail-settings`, settings);
            setStatus({ type: 'success', msg: 'Configuration enregistrée avec succès' });
        } catch (err: any) {
            setStatus({ type: 'error', msg: err.response?.data?.message || err.message });
        } finally {
            setSaving(false);
        }
    };

    const getPreviewHtml = () => {
        let html = settings.template_html || '{{content}}';
        
        // Simulation du remplacement backend pour l'aperçu
        const footer1 = settings.footer_line1 || '';
        const footer2 = settings.footer_line2 || '';
        const footer3 = settings.footer_line3 || '';
        const footerColor = settings.footer_color || '#004a99';
        const contentSample = `<div style="padding: 20px; background: #fffbeb; border: 1px dashed #f59e0b; color: #92400e; border-radius: 8px;">
            Ceci est un exemple de contenu de message ({{content}}).
        </div>`;

        html = html.split('{{content}}').join(contentSample)
                   .split('{{footer1}}').join(footer1)
                   .split('{{footer2}}').join(footer2)
                   .split('{{footer3}}').join(footer3)
                   .split('{{footerColor}}').join(footerColor);

        // Correction du logo pour l'aperçu (chemin absolu vers le backend)
        const logoUrl = `${API_BASE_URL}/magapp_img/Ivry.png`;
        html = html.split('Ivry.png').join(logoUrl);
        html = html.split('logo_dsi.png').join(`${API_BASE_URL}/magapp_img/logo_dsi.png`);
        
        return html;
    };

    const handleTest = async () => {
        if (!testEmail) return alert('Saisissez un email de destination');
        setTesting(true);
        setStatus(null);
        setStatusFrom('test');
        try {
            await axios.post(`${API_BASE}/send-test-mail`, { to: testEmail });
            setStatus({ type: 'success', msg: 'Email de test envoyé !' });
        } catch (err: any) {
            setStatus({ type: 'error', msg: `Échec de l'envoi : ${err.response?.data?.error || err.message}` });
        } finally {
            setTesting(false);
        }
    };

    if (loading) return <Loading />;

    const set = (k: string, v: any) => setSettings({ ...settings, [k]: v });
    const statusNotice = status && <Notice tone={status.type === 'success' ? 'ok' : 'error'}><span className="break-words">{status.msg}</span></Notice>;

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <PageHeader
                icon={Mail}
                title="Mails SMTP"
                subtitle="Paramétrage du relais d'envoi (SMTP ou API Brevo), de l'expéditeur et du modèle HTML des mails."
                actions={<>
                    <Badge tone={settings.global_enable ? 'emerald' : 'slate'}>{settings.global_enable ? 'Service activé' : 'Service désactivé'}</Badge>
                    <Badge tone="blue">{settings.use_api ? 'API Brevo' : 'Relais SMTP'}</Badge>
                    <Toggle checked={!!settings.global_enable} onChange={v => set('global_enable', v ? 1 : 0)} label="Activer l'envoi" />
                </>}
            />

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="lg:col-span-2 space-y-4">
                    <Card
                        title="Protocole d'envoi"
                        icon={Server}
                        actions={
                            <div className="flex border border-slate-200 rounded overflow-hidden">
                                <button type="button" onClick={() => set('use_api', 0)} className={`px-2.5 py-1 text-[11px] font-bold ${!settings.use_api ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>Relais SMTP</button>
                                <button type="button" onClick={() => set('use_api', 1)} className={`px-2.5 py-1 text-[11px] font-bold ${settings.use_api ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>API Brevo</button>
                            </div>
                        }
                    >
                        {!settings.use_api ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <Field label="Hôte SMTP" className="sm:col-span-2">
                                    <input className={inputCls} value={settings.smtp_host || ''} onChange={e => set('smtp_host', e.target.value)} placeholder="ex: smtp.office365.com" />
                                </Field>
                                <Field label="Port">
                                    <input type="number" className={inputCls} value={settings.smtp_port || 587} onChange={e => set('smtp_port', parseInt(e.target.value))} />
                                </Field>
                                <Field label="Sécurité">
                                    <select className={inputCls} value={settings.smtp_secure || 'tls'} onChange={e => set('smtp_secure', e.target.value)}>
                                        <option value="none">Aucune</option>
                                        <option value="tls">STARTTLS (587)</option>
                                        <option value="ssl">SSL/TLS (465)</option>
                                    </select>
                                </Field>
                                <Field label="Utilisateur">
                                    <input className={inputCls} value={settings.smtp_user || ''} onChange={e => set('smtp_user', e.target.value)} autoComplete="off" />
                                </Field>
                                <Field label="Mot de passe SMTP">
                                    <input type="password" className={inputCls} value={settings.smtp_pass || ''} onChange={e => set('smtp_pass', e.target.value)} autoComplete="new-password" />
                                </Field>
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 gap-3">
                                <Field label="Clé API Brevo (v3)">
                                    <input type="password" className={inputCls} value={settings.api_key || ''} onChange={e => set('api_key', e.target.value)} placeholder="xkeysib-..." autoComplete="new-password" />
                                </Field>
                                <Field label="URL de l'API">
                                    <input className={`${inputCls} font-mono text-xs`} value={settings.api_url || 'https://api.brevo.com/v3/smtp/email'} onChange={e => set('api_url', e.target.value)} />
                                </Field>
                            </div>
                        )}
                    </Card>

                    <Card title="Expéditeur & pied de page" icon={User}>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <Field label="Nom de l'expéditeur">
                                <input className={inputCls} value={settings.sender_name} onChange={e => set('sender_name', e.target.value)} />
                            </Field>
                            <Field label="Email de l'expéditeur">
                                <input className={inputCls} value={settings.sender_email} onChange={e => set('sender_email', e.target.value)} />
                            </Field>
                            <div className="sm:col-span-2 pt-2 border-t border-slate-100 text-[10px] font-black text-blue-700 uppercase tracking-wide">Variables du pied de page (mode APM)</div>
                            <Field label="Ligne 1 (Département)" className="sm:col-span-2">
                                <input className={inputCls} value={settings.footer_line1 || ''} onChange={e => set('footer_line1', e.target.value)} placeholder="ex: DIRECTION DES SYSTEMES D'INFORMATION" />
                            </Field>
                            <Field label="Ligne 2 (Contact)">
                                <input className={inputCls} value={settings.footer_line2 || ''} onChange={e => set('footer_line2', e.target.value)} placeholder="ex: Assistance Technique" />
                            </Field>
                            <Field label="Ligne 3 (Détails)">
                                <input className={inputCls} value={settings.footer_line3 || ''} onChange={e => set('footer_line3', e.target.value)} placeholder="ex: Téléphone : 01 49 60 29 88" />
                            </Field>
                            <Field label="Couleur d'accentuation (pied de page)">
                                <div className="flex gap-2 items-center">
                                    <input type="color" className="mt-1 h-9 w-10 shrink-0 rounded border border-slate-300 cursor-pointer bg-white" value={settings.footer_color || '#004a99'} onChange={e => set('footer_color', e.target.value)} />
                                    <input className={`${inputCls} uppercase font-mono`} value={settings.footer_color || '#004a99'} onChange={e => set('footer_color', e.target.value)} />
                                </div>
                            </Field>
                        </div>
                    </Card>
                </div>

                <div className="space-y-4">
                    <Card title="Test d'envoi" icon={Send}>
                        <div className="space-y-3">
                            <p className="text-xs text-slate-500">Envoie un mail de test avec la configuration <b>enregistrée</b>.</p>
                            <Field label="Destinataire">
                                <input type="email" className={inputCls} placeholder="test@example.com" value={testEmail} onChange={e => setTestEmail(e.target.value)} />
                            </Field>
                            <Button icon={Send} loading={testing} onClick={handleTest} disabled={!testEmail} className="w-full justify-center">Lancer le test</Button>
                            {statusFrom === 'test' && statusNotice}
                        </div>
                    </Card>
                    <Notice tone="info">
                        <b className="inline-flex items-center gap-1"><Shield size={12} /> Note proxy :</b> toutes les applications clientes bénéficient d'une configuration de messagerie unifiée et sécurisée.
                    </Notice>
                </div>
            </div>

            <Card
                title={<>Enveloppe HTML <code className="hidden sm:inline text-[10px] font-mono font-bold text-slate-400">{'{{content}}'}</code></>}
                icon={showHtml ? Code : Eye}
                actions={<Button icon={showHtml ? Eye : Code} onClick={() => setShowHtml(!showHtml)}>{showHtml ? 'Voir le rendu' : 'Voir le code HTML'}</Button>}
                bodyClassName=""
            >
                {showHtml ? (
                    <textarea
                        className="block w-full h-[420px] sm:h-[500px] p-3 sm:p-4 font-mono text-xs bg-slate-900 text-blue-100 outline-none resize-y leading-relaxed rounded-b-lg"
                        value={settings.template_html}
                        onChange={e => set('template_html', e.target.value)}
                        spellCheck={false}
                    />
                ) : (
                    <>
                        <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-100 text-[10px] font-black text-slate-400 uppercase tracking-wide">Aperçu du rendu final</div>
                        <iframe title="Mail Preview" srcDoc={getPreviewHtml()} className="block w-full h-[480px] sm:h-[600px] border-none rounded-b-lg" />
                    </>
                )}
            </Card>

            <div className="bg-white rounded-lg border border-slate-200 px-3 sm:px-4 py-2.5 flex items-center gap-3 flex-wrap">
                <div className="flex-1 min-w-0">{statusFrom === 'save' && statusNotice}</div>
                <Button variant="primary" icon={Save} loading={saving} onClick={handleSave}>Enregistrer la configuration</Button>
            </div>
        </div>
    );
};

export default MailSettings;
