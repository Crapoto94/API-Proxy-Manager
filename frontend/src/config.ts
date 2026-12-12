const normalizeUrl = (url: string) => {
  let normalized = url.trim();
  if (normalized && !normalized.startsWith('http://') && !normalized.startsWith('https://')) {
    normalized = 'http://' + normalized;
  }
  return normalized.replace(/\/+$/, '');
};

export const isLocalPage = typeof window === 'undefined' || ['localhost', '127.0.0.1'].includes(window.location.hostname);

const getInitialApiUrl = () => {
  // Console servie par son nginx (prod) : l'API est relayée sur la même adresse (/api).
  // Pas de second nom de domaine ni de second certificat à accepter (navigateurs mobiles).
  if (!isLocalPage) return window.location.origin;

  const savedUrl = localStorage.getItem('apm_api_url');
  if (savedUrl) return normalizeUrl(savedUrl);
  
  const envUrl = import.meta.env.VITE_API_URL;
  if (envUrl) return normalizeUrl(envUrl);

  // Fallback intelligent pour Proxmox / Reverse Proxy
  if (typeof window !== 'undefined' && 
      window.location.hostname !== 'localhost' && 
      window.location.hostname !== '127.0.0.1') {
      return window.location.origin; 
  }

  return 'http://localhost:8001';
};

export let API_BASE_URL = getInitialApiUrl();

export const setApiBaseUrl = (url: string) => {
  const normalized = normalizeUrl(url);
  localStorage.setItem('apm_api_url', normalized);
  API_BASE_URL = normalized;
};
