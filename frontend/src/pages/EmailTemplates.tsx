import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { FileText, Save, Plus, Trash2, Pencil, Mail, Code, ArrowLeft } from 'lucide-react';
import ReactQuill from 'react-quill-new';
import 'react-quill-new/dist/quill.snow.css';
import { API_BASE_URL } from '../config';
import { PageHeader, Card, Button, Field, inputCls, Loading, Toast } from '../components/ui';

interface Template {
  id: number;
  name: string;
  subject: string;
  content: string;
}

const API_URL = `${API_BASE_URL}/api/email-templates`;

const EmailTemplates: React.FC = () => {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [editing, setEditing] = useState<Template | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);

  const notify = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 4000); };

  useEffect(() => {
    fetchTemplates();
  }, []);

  const fetchTemplates = async () => {
    try {
      const res = await axios.get(API_URL);
      setTemplates(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      if (editing.id) {
        await axios.put(`${API_URL}/${editing.id}`, editing);
      } else {
        await axios.post(API_URL, editing);
      }
      setEditing(null);
      notify(true, 'Modèle enregistré');
      fetchTemplates();
    } catch (err) {
      notify(false, 'Erreur lors de la sauvegarde');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('Supprimer ce modèle ?')) return;
    try {
      await axios.delete(`${API_URL}/${id}`);
      notify(true, 'Modèle supprimé');
      fetchTemplates();
    } catch (err) {
      notify(false, 'Erreur lors de la suppression');
    }
  };

  if (loading) return <Loading />;

  return (
    <div className="space-y-3 sm:space-y-4 animate-in fade-in duration-300">
      <PageHeader icon={Mail} title="Modèles d'e-mails" subtitle="Gérez le contenu des notifications automatiques."
        actions={editing
          ? <Button icon={ArrowLeft} onClick={() => setEditing(null)}>Retour à la liste</Button>
          : <Button variant="primary" icon={Plus} onClick={() => setEditing({ id: 0, name: '', subject: '', content: '' })}>Nouveau modèle</Button>} />

      {editing ? (
        <Card icon={FileText} title={editing.id ? 'Modifier le modèle' : 'Nouveau modèle'}>
          <form onSubmit={handleSave} className="space-y-3">
            <p className="text-xs text-slate-500">Configurez le sujet et le contenu HTML du mail.</p>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Nom (interne)">
                <input required className={inputCls} value={editing.name}
                  onChange={e => setEditing({ ...editing, name: e.target.value })} placeholder="ex : Rappel de facture" />
              </Field>
              <Field label="Sujet de l'e-mail">
                <input required className={inputCls} value={editing.subject}
                  onChange={e => setEditing({ ...editing, subject: e.target.value })} placeholder="ex : Votre facture n°{{num}}" />
              </Field>
            </div>

            <Field label="Contenu du message">
              {/* La barre d'outils de Quill passe sur plusieurs lignes sur smartphone */}
              <div className="mt-1 rounded border border-slate-300 overflow-hidden [&_.ql-toolbar]:border-0 [&_.ql-toolbar]:border-b [&_.ql-toolbar]:border-slate-200 [&_.ql-toolbar]:flex [&_.ql-toolbar]:flex-wrap [&_.ql-container]:border-0 [&_.ql-editor]:min-h-[220px] [&_.ql-editor]:text-sm">
                <ReactQuill theme="snow" value={editing.content} onChange={val => setEditing({ ...editing, content: val })} />
              </div>
            </Field>

            <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-md">
              <p className="text-[10px] font-black text-slate-500 uppercase tracking-wide mb-1.5 flex items-center gap-1.5">
                <Code size={12} className="text-blue-600" /> Variables disponibles
              </p>
              <div className="flex flex-wrap gap-1.5">
                {['{{app_name}}', '{{username}}', '{{description}}', '{{order_id}}'].map(v => (
                  <code key={v} className="px-1.5 py-0.5 bg-white border border-slate-200 rounded text-blue-700 font-bold text-[11px]">{v}</code>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <Button variant="ghost" type="button" onClick={() => setEditing(null)}>Annuler</Button>
              <Button variant="primary" type="submit" icon={Save} loading={saving}>Enregistrer le modèle</Button>
            </div>
          </form>
        </Card>
      ) : templates.length === 0 ? (
        <div className="py-12 bg-white rounded-lg border border-dashed border-slate-300 flex flex-col items-center gap-2 text-slate-400 text-xs">
          <Mail size={28} className="opacity-40" />
          Aucun modèle configuré
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 sm:gap-3">
          {templates.map(tpl => (
            <div key={tpl.id} className="bg-white rounded-lg border border-slate-200 hover:border-blue-300 px-3 py-2.5 flex items-start gap-2.5">
              <div className="w-8 h-8 bg-blue-50 text-blue-600 rounded-md flex items-center justify-center shrink-0"><FileText size={16} /></div>
              <button className="flex-1 min-w-0 text-left" onClick={() => setEditing(tpl)}>
                <p className="text-sm font-black text-slate-900 truncate" title={tpl.name}>{tpl.name}</p>
                <p className="text-xs text-slate-500 truncate" title={tpl.subject}>{tpl.subject}</p>
              </button>
              <div className="flex gap-0.5 shrink-0">
                <button className="p-1.5 text-slate-400 hover:text-blue-700 hover:bg-blue-50 rounded" title="Modifier" onClick={() => setEditing(tpl)}><Pencil size={14} /></button>
                <button className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded" title="Supprimer" onClick={() => handleDelete(tpl.id)}><Trash2 size={14} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Toast toast={toast} />
    </div>
  );
};

export default EmailTemplates;
