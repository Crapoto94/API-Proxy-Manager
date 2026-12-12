/**
 * Composants d'interface communs de la console (design actuel : compact, text-xs/sm, bordures fines,
 * mobile d'abord). À utiliser dans toutes les pages pour un rendu homogène.
 */
import React from 'react';
import { X, Loader2, Check, AlertTriangle } from 'lucide-react';

/** En-tête de page : titre avec icône, sous-titre, actions à droite (passent sous le titre sur smartphone). */
export const PageHeader: React.FC<{ icon?: React.ElementType; title: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode }> = ({ icon: Icon, title, subtitle, actions }) => (
    <div className="flex items-end justify-between gap-3 flex-wrap">
        <div className="min-w-0">
            <h2 className="text-xl sm:text-2xl font-black text-slate-900 flex items-center gap-2">{Icon && <Icon className="text-blue-600 shrink-0" />}{title}</h2>
            {subtitle && <p className="text-slate-500 text-sm font-medium">{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </div>
);

/** Carte de section avec titre, actions et corps. */
export const Card: React.FC<{ title?: React.ReactNode; icon?: React.ElementType; actions?: React.ReactNode; children: React.ReactNode; className?: string; bodyClassName?: string }> = ({ title, icon: Icon, actions, children, className = '', bodyClassName = 'p-3 sm:p-4' }) => (
    <div className={`bg-white rounded-lg border border-slate-200 ${className}`}>
        {(title || actions) && (
            <div className="px-3 sm:px-4 py-2.5 border-b border-slate-100 flex items-center gap-2 flex-wrap">
                {title && <h3 className="text-sm font-black text-slate-900 flex items-center gap-2 flex-1 min-w-0">{Icon && <Icon size={15} className="text-blue-600 shrink-0" />}{title}</h3>}
                {actions && <div className="flex items-center gap-1.5 flex-wrap">{actions}</div>}
            </div>
        )}
        <div className={bodyClassName}>{children}</div>
    </div>
);

export type Tone = 'slate' | 'blue' | 'amber' | 'emerald' | 'rose' | 'violet' | 'orange';
const TONES: Record<Tone, string> = { slate: 'bg-slate-100 text-slate-600', blue: 'bg-blue-50 text-blue-700', amber: 'bg-amber-50 text-amber-800', emerald: 'bg-emerald-50 text-emerald-700', rose: 'bg-rose-50 text-rose-700', violet: 'bg-violet-50 text-violet-700', orange: 'bg-orange-50 text-orange-800' };
export const Badge: React.FC<{ tone?: Tone; children: React.ReactNode; title?: string }> = ({ tone = 'slate', children, title }) => (
    <span title={title} className={`inline-flex items-center gap-1 text-[10px] font-black px-1.5 py-0.5 rounded whitespace-nowrap ${TONES[tone]}`}>{children}</span>
);

/** Classe d'un champ de saisie standard. */
export const inputCls = 'mt-1 w-full text-sm border border-slate-300 rounded px-3 py-2 focus:border-blue-500 outline-none bg-white disabled:bg-slate-50 disabled:text-slate-400';

/** Champ libellé : <Field label="Serveur" hint="…"><input className={inputCls} /></Field> */
export const Field: React.FC<{ label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode; className?: string }> = ({ label, hint, children, className = '' }) => (
    <div className={className}>
        <label className="text-[10px] font-black text-slate-500 uppercase tracking-wide">{label}</label>
        {children}
        {hint && <p className="text-[11px] text-slate-500 mt-1">{hint}</p>}
    </div>
);

/** Interrupteur on/off accessible. */
export const Toggle: React.FC<{ checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; disabled?: boolean }> = ({ checked, onChange, label, disabled }) => (
    <label className={`inline-flex items-center gap-2 text-sm select-none ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
        <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
            className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${checked ? 'bg-blue-600' : 'bg-slate-300'}`}>
            <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${checked ? 'translate-x-4' : ''}`} />
        </button>
        {label && <span className="font-medium text-slate-700">{label}</span>}
    </label>
);

/** Boutons standard. */
export const Button: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; loading?: boolean; icon?: React.ElementType }> = ({ variant = 'secondary', loading, icon: Icon, children, className = '', disabled, ...rest }) => {
    const v = { primary: 'text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 font-black', secondary: 'text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 font-bold', danger: 'text-rose-700 border border-rose-300 bg-white hover:bg-rose-50 font-bold', ghost: 'text-slate-600 hover:bg-slate-100 font-bold' }[variant];
    return (
        <button {...rest} disabled={disabled || loading} className={`text-xs px-3 py-2 rounded-md inline-flex items-center gap-1.5 disabled:cursor-not-allowed ${v} ${className}`}>
            {loading ? <Loader2 size={13} className="animate-spin" /> : Icon ? <Icon size={13} /> : null}{children}
        </button>
    );
};

/** Fenêtre : plein écran sur smartphone, centrée sur ordinateur. */
export const Sheet: React.FC<{ title: React.ReactNode; onClose: () => void; footer?: React.ReactNode; children: React.ReactNode; wide?: boolean }> = ({ title, onClose, footer, children, wide }) => (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-stretch sm:items-center justify-center sm:p-4" onClick={onClose}>
        <div className={`bg-white w-full ${wide ? 'sm:max-w-4xl' : 'sm:max-w-lg'} sm:rounded-lg flex flex-col max-h-full sm:max-h-[92vh] shadow-xl`} onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between shrink-0 gap-2">
                <h3 className="font-black text-slate-900 truncate">{title}</h3>
                <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-800" aria-label="Fermer"><X size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">{children}</div>
            {footer && <div className="px-4 py-3 border-t border-slate-100 flex items-center gap-2 flex-wrap justify-end bg-slate-50/60 sm:rounded-b-lg shrink-0">{footer}</div>}
        </div>
    </div>
);

/** Bandeau de message (succès / erreur / avertissement / info). */
export const Notice: React.FC<{ tone?: 'ok' | 'error' | 'warn' | 'info'; children: React.ReactNode }> = ({ tone = 'info', children }) => {
    const c = { ok: 'text-emerald-800 bg-emerald-50 border-emerald-200', error: 'text-rose-800 bg-rose-50 border-rose-200', warn: 'text-amber-900 bg-amber-50 border-amber-200', info: 'text-slate-700 bg-slate-50 border-slate-200' }[tone];
    const I = tone === 'ok' ? Check : AlertTriangle;
    return <div className={`text-xs border rounded-md px-3 py-2 flex gap-2 ${c}`}><I size={14} className="shrink-0 mt-0.5" /><div className="min-w-0">{children}</div></div>;
};

/** Message flottant temporaire : const [toast, setToast] = useState<...>(); <Toast toast={toast} /> */
export const Toast: React.FC<{ toast: { ok: boolean; msg: string } | null }> = ({ toast }) => toast ? (
    <div className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] max-w-[92vw] text-xs font-bold px-4 py-2.5 rounded-md shadow-lg flex items-center gap-2 ${toast.ok ? 'bg-slate-900 text-white' : 'bg-rose-600 text-white'}`}>
        {toast.ok ? <Check size={14} /> : <AlertTriangle size={14} />}{toast.msg}
    </div>
) : null;

/** Chargement centré. */
export const Loading: React.FC = () => <div className="flex justify-center p-16"><Loader2 className="animate-spin text-blue-600" size={28} /></div>;

/** Onglets compacts. */
export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: React.ReactNode; icon?: React.ElementType; count?: number }[] }) {
    return (
        <div className="flex border-b border-slate-200 gap-1 overflow-x-auto">
            {tabs.map(t => (
                <button key={t.id} onClick={() => onChange(t.id)} className={`px-3 py-2 text-sm font-bold flex items-center gap-1.5 border-b-2 -mb-px whitespace-nowrap ${value === t.id ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
                    {t.icon && <t.icon size={15} />}{t.label}{t.count != null && <span className="text-[10px] font-black text-slate-400">{t.count}</span>}
                </button>
            ))}
        </div>
    );
}
