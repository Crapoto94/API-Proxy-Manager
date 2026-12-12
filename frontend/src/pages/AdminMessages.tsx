import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Save, Trash2, Plus, Pencil, Search, MessageSquareText } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Button, Sheet, Field, inputCls, Loading, Toast } from '../components/ui';

interface Message {
    id: number;
    code: string;
    libelle: string;
    content: string;
}

const API_URL = `${API_BASE_URL}/api/messages`;

const AdminMessages: React.FC = () => {
    const [messages, setMessages] = useState<Message[]>([]);
    const [editing, setEditing] = useState<Message | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);

    const notify = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 4000); };

    const fetchMessages = async () => {
        setLoading(true);
        try {
            const res = await axios.get(API_URL);
            setMessages(res.data);
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { fetchMessages(); }, []);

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
            notify(true, 'Message enregistré');
            fetchMessages();
        } catch (err) {
            notify(false, 'Erreur lors de la sauvegarde');
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async (id: number) => {
        if (!confirm('Supprimer ce message ?')) return;
        try {
            await axios.delete(`${API_URL}/${id}`);
            notify(true, 'Message supprimé');
            fetchMessages();
        } catch (err) {
            notify(false, 'Erreur lors de la suppression');
        }
    };

    const q = searchTerm.toLowerCase();
    const filteredMessages = messages.filter(m =>
        m.code.toLowerCase().includes(q) ||
        m.libelle.toLowerCase().includes(q) ||
        m.content.toLowerCase().includes(q)
    );

    if (loading && messages.length === 0) return <Loading />;

    const actions = (msg: Message) => (
        <div className="flex justify-end gap-1 shrink-0">
            <button className="p-1.5 text-slate-400 hover:text-blue-700 hover:bg-blue-50 rounded" title="Modifier" onClick={() => setEditing(msg)}><Pencil size={14} /></button>
            <button className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded" title="Supprimer" onClick={() => handleDelete(msg.id)}><Trash2 size={14} /></button>
        </div>
    );

    return (
        <div className="space-y-3 sm:space-y-4 animate-in fade-in duration-300">
            <PageHeader icon={MessageSquareText} title="Messages système" subtitle="Gestion centralisée des textes de l'application."
                actions={<Button variant="primary" icon={Plus} onClick={() => setEditing({ id: 0, code: '', libelle: '', content: '' })}>Nouveau message</Button>} />

            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                <div className="p-2.5 border-b border-slate-100 flex items-center gap-2">
                    <div className="relative flex-1 sm:max-w-sm">
                        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input type="text" placeholder="Rechercher un message…" className="w-full text-xs border border-slate-300 rounded-md pl-8 pr-3 py-2 outline-none focus:border-blue-500"
                            value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
                    </div>
                    <span className="text-[11px] font-bold text-slate-400 whitespace-nowrap">{filteredMessages.length} / {messages.length}</span>
                </div>

                <table data-desktop-only className="hidden md:table w-full text-xs table-fixed">
                    <thead className="bg-slate-50/80 border-b border-slate-100">
                        <tr className="text-left text-[10px] font-black text-slate-400 uppercase tracking-wide">
                            <th className="px-3 py-2 w-52">Code</th>
                            <th className="px-3 py-2 w-64">Libellé</th>
                            <th className="px-3 py-2">Aperçu</th>
                            <th className="px-3 py-2 w-20" />
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                        {filteredMessages.map(msg => (
                            <tr key={msg.id} className="hover:bg-slate-50">
                                <td className="px-3 py-2"><code className="inline-block max-w-full truncate align-middle px-1.5 py-0.5 bg-blue-50 text-blue-700 rounded font-bold text-[11px]" title={msg.code}>{msg.code}</code></td>
                                <td className="px-3 py-2 font-bold text-slate-900 truncate" title={msg.libelle}>{msg.libelle}</td>
                                <td className="px-3 py-2 text-slate-500 truncate" title={msg.content}>{msg.content}</td>
                                <td className="px-3 py-1">{actions(msg)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>

                <div className="md:hidden divide-y divide-slate-100">
                    {filteredMessages.map(msg => (
                        <div key={msg.id} className="px-3 py-2.5 flex items-start gap-2">
                            <button className="flex-1 min-w-0 text-left" onClick={() => setEditing(msg)}>
                                <code className="inline-block max-w-full truncate px-1.5 py-0.5 bg-blue-50 text-blue-700 rounded font-bold text-[11px]">{msg.code}</code>
                                <p className="text-sm font-bold text-slate-900 mt-1 truncate">{msg.libelle}</p>
                                <p className="text-xs text-slate-500 line-clamp-2 break-words">{msg.content}</p>
                            </button>
                            {actions(msg)}
                        </div>
                    ))}
                </div>

                {filteredMessages.length === 0 && <p className="p-6 text-center text-slate-400 italic text-xs">Aucun message.</p>}
            </div>

            {editing && (
                <Sheet title={editing.id ? 'Modifier le message' : 'Nouveau message'} onClose={() => setEditing(null)} footer={<>
                    <Button variant="ghost" type="button" onClick={() => setEditing(null)}>Annuler</Button>
                    <Button variant="primary" type="submit" form="message-form" icon={Save} loading={saving}>Enregistrer</Button>
                </>}>
                    <form id="message-form" onSubmit={handleSave} className="space-y-3">
                        <p className="text-xs text-slate-500">Configurez l'identifiant technique et le contenu.</p>
                        <div className="grid sm:grid-cols-2 gap-3">
                            <Field label="Code identifiant">
                                <input required disabled={!!editing.id} className={`${inputCls} font-mono`} value={editing.code}
                                    onChange={e => setEditing({ ...editing, code: e.target.value })} />
                            </Field>
                            <Field label="Libellé admin">
                                <input required className={inputCls} value={editing.libelle}
                                    onChange={e => setEditing({ ...editing, libelle: e.target.value })} />
                            </Field>
                        </div>
                        <Field label="Contenu affiché">
                            <textarea required rows={8} className={inputCls} value={editing.content}
                                onChange={e => setEditing({ ...editing, content: e.target.value })} />
                        </Field>
                    </form>
                </Sheet>
            )}

            <Toast toast={toast} />
        </div>
    );
};

export default AdminMessages;
