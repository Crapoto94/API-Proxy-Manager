// Bascule transparente de la console entre les backends APM (haute disponibilité).
//
// - Liste des backends dans localStorage `apm_backends` = [{ id, name, base }] (base = adresse à laquelle
//   on ajoute /api/...), rafraîchie depuis GET <base>/api/cluster/endpoints au chargement puis toutes les 5 min.
// - Backend en cours dans `apm_active_backend`. Toute requête axios dont l'URL commence par la base d'un
//   backend connu est réécrite vers le backend en cours : les pages gardent leur `${API_BASE_URL}/api`.
// - Erreur réseau ou 502/503/504 : la même requête est rejouée sur le backend suivant (une fois par backend,
//   un seul tour de liste) qui devient le backend en cours ; événement window 'apm-backend-change'.
// - Sur un backend de secours, le principal est sondé toutes les 30 s : retour dès qu'il répond.
import axios, { type AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { useEffect, useState } from 'react';
import { API_BASE_URL, isLocalPage } from './config';

export interface Backend { id: string; name: string; base: string }

const LS_LIST = 'apm_backends';
const LS_ACTIVE = 'apm_active_backend';
const EVENT = 'apm-backend-change';
const REFRESH_MS = 5 * 60 * 1000;
const PROBE_MS = 30 * 1000;

const strip = (s: string) => (s || '').trim().replace(/\/+$/, '');
const origin = typeof window !== 'undefined' ? window.location.origin : '';
/** Base du backend principal : en développement local, celle de config.ts ; sinon la console elle-même. */
const primaryBase = strip(API_BASE_URL);
/** Instance sans intercepteurs (sondes et rafraîchissement de la liste). */
const raw = axios.create({ validateStatus: s => s < 500 });

const defaults = (): Backend[] => {
    const list: Backend[] = [{ id: 'node1', name: 'Principal', base: primaryBase }];
    if (!isLocalPage) list.push({ id: 'node2', name: 'Secours', base: `${origin}/node2` });
    return list;
};

const load = (): Backend[] => {
    try {
        const v = JSON.parse(localStorage.getItem(LS_LIST) || 'null');
        if (Array.isArray(v) && v.length) {
            const list = v.filter((b: any) => b && typeof b.id === 'string' && typeof b.base === 'string')
                .map((b: any) => ({ id: b.id, name: String(b.name || b.id), base: strip(b.base) }));
            // Liste mémorisée pour une autre adresse de console (ou une autre URL d'API en développement) : ignorée
            const valid = isLocalPage ? list.some(b => b.base === primaryBase) : list.every(b => b.base.startsWith(origin));
            if (list.length && valid) return list;
        }
    } catch { /* liste illisible : valeurs par défaut */ }
    return defaults();
};

let backends: Backend[] = load();
let activeId: string = (() => {
    const id = localStorage.getItem(LS_ACTIVE);
    return id && backends.some(b => b.id === id) ? id : backends[0].id;
})();

const byId = (id?: string) => (id ? backends.find(b => b.id === id) : undefined);

export const getBackends = (): Backend[] => backends.map(b => ({ ...b }));
export const getActiveBackend = (): Backend => ({ ...(byId(activeId) || backends[0]) });
export const getPrimaryBackend = (): Backend => ({ ...backends[0] });
export const isOnBackup = (): boolean => activeId !== backends[0].id;

const emit = () => {
    try { window.dispatchEvent(new CustomEvent(EVENT, { detail: { active: getActiveBackend(), backup: isOnBackup() } })); } catch { /* hors navigateur */ }
};

/** Abonnement aux changements de backend (bascule, retour, liste modifiée). Renvoie la fonction de désabonnement. */
export const onBackendChange = (cb: (active: Backend, backup: boolean) => void): (() => void) => {
    const h = () => cb(getActiveBackend(), isOnBackup());
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
};

/** Hook React : backend en cours et indicateur « secours ». */
export const useActiveBackend = () => {
    const [s, setS] = useState(() => ({ active: getActiveBackend(), backup: isOnBackup() }));
    useEffect(() => onBackendChange((active, backup) => setS({ active, backup })), []);
    return s;
};

let probeTimer: number | undefined;
const updateProbe = () => {
    if (isOnBackup()) {
        if (probeTimer === undefined) probeTimer = window.setInterval(probePrimary, PROBE_MS);
    } else if (probeTimer !== undefined) {
        window.clearInterval(probeTimer); probeTimer = undefined;
    }
};

const setActive = (id: string) => {
    if (id === activeId || !byId(id)) return;
    activeId = id;
    localStorage.setItem(LS_ACTIVE, id);
    updateProbe();
    emit();
};

const setBackends = (list: Backend[]) => {
    if (!list.length) return;
    const changed = JSON.stringify(list) !== JSON.stringify(backends);
    backends = list;
    localStorage.setItem(LS_LIST, JSON.stringify(list));
    if (!byId(activeId)) { activeId = list[0].id; localStorage.setItem(LS_ACTIVE, activeId); }
    updateProbe();
    if (changed) emit();
};

/** Sonde du principal (sur un secours) : retour automatique dès qu'il répond. */
async function probePrimary() {
    const p = backends[0];
    if (!isOnBackup()) return updateProbe();
    try {
        await raw.get(`${p.base}/api/cluster/endpoints`, { timeout: 3000 });
        setActive(p.id);
    } catch { /* toujours injoignable */ }
}

/** Relit la liste des backends (nœuds actifs, par priorité) depuis le backend en cours, à défaut un autre. */
export async function refreshBackends(): Promise<Backend[]> {
    const order = [getActiveBackend(), ...backends.filter(b => b.id !== activeId)];
    for (const b of order) {
        try {
            const r = await raw.get(`${b.base}/api/cluster/endpoints`, { timeout: 5000 });
            const nodes: any[] = Array.isArray(r.data?.nodes) ? r.data.nodes : null as any;
            if (r.status !== 200 || !nodes) return getBackends(); // backend sans grappe (ancienne version) : liste inchangée
            const self = r.data.self;
            const list: Backend[] = [];
            nodes.filter(n => n && n.id && (n.enabled === undefined || !!Number(n.enabled) || n.enabled === true))
                .sort((x, y) => (Number(x.priority) || 0) - (Number(y.priority) || 0))
                .forEach(n => {
                    let base: string | null;
                    if (isLocalPage) base = n.id === self ? b.base : (n.public_url ? strip(n.public_url) : null);
                    else base = origin + (n.console_path ? '/' + String(n.console_path).replace(/^\/+|\/+$/g, '') : '');
                    if (base && !list.some(x => x.base === base)) list.push({ id: String(n.id), name: String(n.name || n.id), base });
                });
            if (list.length) setBackends(list);
            return getBackends();
        } catch { /* essai du suivant */ }
    }
    return getBackends();
}

// ---------------------------------------------------------------------------------------------
// Intercepteurs axios
// ---------------------------------------------------------------------------------------------
type FailoverConfig = InternalAxiosRequestConfig & { _apmBackend?: string; _apmTried?: string[]; _apmFirstError?: AxiosError };

/** Backend dont la base préfixe l'URL (la plus longue d'abord : /node2 avant la racine), suivie de /api. */
const match = (url: string) => {
    const sorted = [...backends].sort((a, b) => b.base.length - a.base.length);
    for (const b of sorted) {
        if (url.startsWith(b.base)) {
            const rest = url.slice(b.base.length);
            if (rest.startsWith('/api/') || rest === '/api') return { backend: b, rest };
        }
    }
    return null;
};

const IDEMPOTENT = ['get', 'head', 'options', 'put', 'delete'];

let installed = false;
export function installFailover() {
    if (installed || typeof window === 'undefined') return;
    installed = true;

    axios.interceptors.request.use(cfg => {
        const c = cfg as FailoverConfig;
        if (!c.url) return cfg;
        const m = match(c.url);
        if (!m) return cfg;
        const target = byId(c._apmBackend) || getActiveBackend();
        c._apmBackend = target.id;
        if (!c._apmTried) c._apmTried = [target.id];
        c.url = target.base + m.rest;
        return cfg;
    });

    axios.interceptors.response.use((res: AxiosResponse) => {
        const c = res.config as FailoverConfig;
        // Réponse obtenue après bascule : ce backend devient le backend en cours
        if (c._apmBackend && c._apmTried && c._apmTried.length > 1) setActive(c._apmBackend);
        return res;
    }, async (err: AxiosError) => {
        const c = err.config as FailoverConfig | undefined;
        if (!c || !c._apmBackend || axios.isCancel(err)) throw err;
        const status = err.response?.status;
        const noResponse = !err.response;
        if (!noResponse && ![502, 503, 504].includes(status!)) throw err;

        // Requête non idempotente (POST, PATCH) : rejouée ailleurs seulement si elle n'a sans doute pas
        // atteint le serveur (échec de connexion, passerelle sans backend) — pas après un délai dépassé
        // ni un 504, où le premier backend a pu l'exécuter.
        const method = (c.method || 'get').toLowerCase();
        if (!IDEMPOTENT.includes(method)) {
            const timedOut = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT';
            if ((noResponse && timedOut) || status === 504) throw err;
        }

        if (!c._apmFirstError) c._apmFirstError = err;
        const tried = c._apmTried || [c._apmBackend];
        const idx = backends.findIndex(b => b.id === c._apmBackend);
        const next = [...backends.slice(idx + 1), ...backends.slice(0, Math.max(idx, 0))].find(b => !tried.includes(b.id));
        // Tous les backends essayés : on rend la première erreur (la plus parlante pour l'utilisateur)
        if (!next) throw c._apmFirstError || err;
        c._apmBackend = next.id;
        c._apmTried = [...tried, next.id];
        return axios.request(c);
    });

    updateProbe();
    refreshBackends();
    window.setInterval(refreshBackends, REFRESH_MS);
    // Un autre onglet a basculé : on suit
    window.addEventListener('storage', e => {
        if (e.key === LS_ACTIVE && e.newValue && byId(e.newValue) && e.newValue !== activeId) {
            activeId = e.newValue; updateProbe(); emit();
        } else if (e.key === LS_LIST) {
            backends = load(); if (!byId(activeId)) activeId = backends[0].id; updateProbe(); emit();
        }
    });
}
