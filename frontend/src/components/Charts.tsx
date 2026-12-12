import React from 'react';

/** Horodatage SQLite (UTC, « 2026-12-12 09:35:54 ») → Date. */
export const parseUtc = (ts?: string | null) => ts ? new Date(ts.replace(' ', 'T') + (ts.length <= 19 ? 'Z' : '')) : null;

export const fmtDateTime = (ts?: string | null) => {
    const d = parseUtc(ts);
    return d ? d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
};

export const fmtTime = (ts?: string | null) => {
    const d = parseUtc(ts);
    return d ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
};

/** « il y a 5 min », « il y a 3 j »… */
export const fmtAgo = (ts?: string | null) => {
    const d = parseUtc(ts);
    if (!d) return 'jamais';
    const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (s < 60) return "à l'instant";
    if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
    if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
    return `il y a ${Math.floor(s / 86400)} j`;
};

export const fmtNum = (n?: number | null) => (n ?? 0).toLocaleString('fr-FR');
export const fmtPct = (r?: number | null) => `${((r ?? 0) * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;

/** Histogramme vertical, avec option d'une seconde série (erreurs) superposée. */
export const BarChart: React.FC<{
    values: number[];
    errors?: number[];
    labels?: string[];
    height?: number;
    labelEvery?: number;
    color?: string;
}> = ({ values, errors, labels, height = 140, labelEvery = 1, color = 'bg-blue-500' }) => {
    const max = Math.max(1, ...values);
    return (
        <div>
            <div className="flex items-end gap-[2px]" style={{ height }}>
                {values.map((v, i) => (
                    <div key={i} className="flex-1 h-full flex flex-col justify-end group relative min-w-0">
                        <div className={`${color} opacity-80 group-hover:opacity-100 relative`} style={{ height: `${(v / max) * 100}%`, minHeight: v ? 1 : 0 }}>
                            {errors && errors[i] > 0 && (
                                <div className="absolute bottom-0 left-0 right-0 bg-rose-500" style={{ height: `${Math.min(100, (errors[i] / Math.max(v, 1)) * 100)}%`, minHeight: 1 }} />
                            )}
                        </div>
                        <div className="hidden group-hover:block absolute bottom-full left-1/2 -translate-x-1/2 mb-1 z-10 whitespace-nowrap bg-slate-900 text-white text-[10px] font-bold px-2 py-1 rounded">
                            {labels?.[i] ? `${labels[i]} : ` : ''}{fmtNum(v)}{errors && errors[i] ? ` (${fmtNum(errors[i])} err.)` : ''}
                        </div>
                    </div>
                ))}
            </div>
            {labels && (
                <div className="flex gap-[2px] mt-1">
                    {labels.map((l, i) => (
                        <div key={i} className="flex-1 text-center text-[9px] text-slate-400 font-bold truncate min-w-0">
                            {i % labelEvery === 0 ? l : ''}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

/** Mini-courbe (barres fines) pour les tableaux. */
export const Sparkline: React.FC<{ values: number[]; width?: number; height?: number }> = ({ values, width = 90, height = 22 }) => {
    const max = Math.max(1, ...values);
    const w = width / Math.max(1, values.length);
    return (
        <svg width={width} height={height} className="block">
            {values.map((v, i) => (
                <rect key={i} x={i * w} y={height - (v / max) * height} width={Math.max(1, w - 1)} height={(v / max) * height} className="fill-blue-500" />
            ))}
        </svg>
    );
};

/** Liste de barres horizontales (libellé, valeur, part). */
export const HBarList: React.FC<{ items: { label: string; value: number; sub?: string; errors?: number }[]; max?: number }> = ({ items, max }) => {
    const m = max ?? Math.max(1, ...items.map(i => i.value));
    return (
        <div className="space-y-2">
            {items.map((it, i) => (
                <div key={i}>
                    <div className="flex justify-between text-xs mb-0.5">
                        <span className="font-bold text-slate-700 truncate pr-2">{it.label}</span>
                        <span className="font-black text-slate-900 shrink-0">
                            {fmtNum(it.value)}
                            {it.errors ? <span className="text-rose-600 ml-1">({fmtNum(it.errors)} err.)</span> : null}
                        </span>
                    </div>
                    <div className="h-1.5 bg-slate-100 rounded-sm overflow-hidden">
                        <div className="h-full bg-blue-500" style={{ width: `${(it.value / m) * 100}%` }} />
                    </div>
                    {it.sub && <p className="text-[10px] text-slate-400 mt-0.5">{it.sub}</p>}
                </div>
            ))}
        </div>
    );
};

/** Carte KPI compacte. */
export const Kpi: React.FC<{ label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'default' | 'good' | 'warn' | 'bad'; icon?: React.ElementType }> = ({ label, value, sub, tone = 'default', icon: Icon }) => {
    const toneCls = { default: 'text-slate-900', good: 'text-emerald-600', warn: 'text-amber-600', bad: 'text-rose-600' }[tone];
    return (
        <div className="bg-white px-2.5 py-2 sm:px-4 sm:py-3 rounded-lg border border-slate-200 min-w-0">
            <div className="flex items-center justify-between gap-1">
                <p className="text-[9px] sm:text-[10px] font-black text-slate-400 uppercase tracking-wider leading-tight">{label}</p>
                {Icon && <Icon size={14} className="text-slate-300 shrink-0 hidden sm:block" />}
            </div>
            <p className={`text-lg sm:text-xl font-black mt-0.5 ${toneCls} truncate`}>{value}</p>
            {sub && <p className="text-[10px] text-slate-500 font-medium mt-0.5 truncate">{sub}</p>}
        </div>
    );
};

/** Cadre de section. */
export const Panel: React.FC<{ title: React.ReactNode; icon?: React.ElementType; actions?: React.ReactNode; children: React.ReactNode; className?: string; bodyClassName?: string }> = ({ title, icon: Icon, actions, children, className = '', bodyClassName = 'p-4' }) => (
    <div className={`bg-white rounded-lg border border-slate-200 overflow-hidden flex flex-col ${className}`}>
        <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/60 flex items-center justify-between gap-2">
            <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                {Icon && <Icon size={16} className="text-blue-600" />} {title}
            </h3>
            {actions}
        </div>
        <div className={`flex-1 min-h-0 ${bodyClassName}`}>{children}</div>
    </div>
);
