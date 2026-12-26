import { Capacitor } from '@capacitor/core';
import type {
  BuiltinTemplate,
  ColorSchemePref,
  ComfyServer,
  CustomWorkflow,
  HistoryItem,
  ModelCatalog,
  OutputMedia,
  SystemStats,
  WorkflowField,
} from './types';
import { directApi, directMediaUrl, subscribeDirectRealtime } from './native/directComfy';

export const isNativeApp = Capacitor.isNativePlatform();
export { subscribeDirectRealtime };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`) as Error & { code?: string; status?: number };
    err.code = data.code;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export function mediaUrl(serverId: string, media: Pick<OutputMedia, 'filename' | 'subfolder' | 'type'>, download = false) {
  if (isNativeApp) {
    return directMediaUrl(serverId, media);
  }
  const qs = new URLSearchParams({
    serverId,
    filename: media.filename,
    subfolder: media.subfolder || '',
    type: media.type || 'output',
  });
  if (download) qs.set('download', '1');
  return `/api/comfy/view?${qs.toString()}`;
}

export function wsEndpoint(serverId: string) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/comfy?serverId=${encodeURIComponent(serverId)}`;
}

const webApi = {
  authStatus: () => request<{ enabled: boolean; authenticated: boolean; envLocked: boolean }>('/api/auth/status'),
  login: (password: string) =>
    request<{ ok: boolean; authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  setPassword: (password: string) =>
    request<{ ok: boolean; enabled: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  getServers: () => request<{ servers: ComfyServer[] }>('/api/servers'),
  createServer: (payload: Partial<ComfyServer>) =>
    request<{ server: ComfyServer; servers: ComfyServer[] }>('/api/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateServer: (id: string, payload: Partial<ComfyServer>) =>
    request<{ server: ComfyServer; servers: ComfyServer[] }>(`/api/servers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteServer: (id: string) =>
    request<{ ok: boolean; servers: ComfyServer[] }>(`/api/servers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testServer: (payload: { serverId?: string; url?: string; authType?: string; authHeaderName?: string; authToken?: string; extraHeaders?: Record<string, string> }) =>
    request<{ ok: boolean; latencyMs: number; comfyuiVersion?: string; gpuName?: string; vramTotalGb?: number | null; error?: string }>('/api/comfy/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getStats: (serverId: string) => request<SystemStats>(`/api/comfy/system_stats?serverId=${encodeURIComponent(serverId)}`),
  getModels: (serverId: string) => request<ModelCatalog>(`/api/comfy/models?serverId=${encodeURIComponent(serverId)}`),

  uploadMedia: (serverId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ name: string; subfolder: string; type: string; previewUrl: string }>(
      `/api/comfy/upload?serverId=${encodeURIComponent(serverId)}`,
      { method: 'POST', body: fd }
    );
  },

  submitPrompt: (payload: {
    serverId: string;
    mode: 'builtin' | 'custom';
    templateId?: string;
    workflowId?: string;
    params?: Record<string, any>;
    customValues?: Record<string, any>;
  }) =>
    request<{ ok: boolean; promptId: string; resolvedSeed: number | null; historyItem: HistoryItem }>(
      '/api/comfy/prompt',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  interrupt: (serverId: string) =>
    request<{ ok: boolean }>('/api/comfy/interrupt', {
      method: 'POST',
      body: JSON.stringify({ serverId }),
    }),
  clearQueue: (serverId: string) =>
    request<{ ok: boolean }>('/api/comfy/queue/clear', {
      method: 'POST',
      body: JSON.stringify({ serverId }),
    }),

  getWorkflows: () => request<{ builtin: BuiltinTemplate[]; custom: CustomWorkflow[] }>('/api/workflows'),
  parseWorkflow: (apiJson: string | object) =>
    request<{ ok: boolean; nodeCount: number; mediaType: 'image' | 'video'; fields: WorkflowField[]; apiJson: Record<string, unknown> }>(
      '/api/workflows/parse',
      { method: 'POST', body: JSON.stringify({ apiJson }) }
    ),
  createWorkflow: (payload: {
    name: string;
    description?: string;
    mediaType: 'image' | 'video';
    apiJson: Record<string, unknown>;
    fields: WorkflowField[];
  }) =>
    request<{ workflow: CustomWorkflow; custom: CustomWorkflow[] }>('/api/workflows', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteWorkflow: (id: string) =>
    request<{ ok: boolean; custom: CustomWorkflow[] }>(`/api/workflows/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getHistory: (params?: { q?: string; mediaType?: string; favorite?: boolean; serverId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.mediaType && params.mediaType !== 'all') qs.set('mediaType', params.mediaType);
    if (params?.favorite) qs.set('favorite', 'true');
    if (params?.serverId && params.serverId !== 'all') qs.set('serverId', params.serverId);
    return request<{ items: HistoryItem[] }>(`/api/history?${qs.toString()}`);
  },
  toggleFavorite: (id: string, favorite: boolean) =>
    request<{ item: HistoryItem }>(`/api/history/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ favorite }),
    }),
  deleteHistory: (id: string) =>
    request<{ ok: boolean }>(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  freeMemory: async (_serverId: string, _unloadModels = true) => ({ ok: true }),
  getQueueDetails: async (_serverId: string) => ({ running: [], pending: [] }),
  deleteQueueItem: async (_serverId: string, _promptId: string) => ({ ok: true }),
  syncComfyHistory: async (_serverId: string, _maxItems = 30) => ({ added: 0, items: [] }),
  scanLanForComfy: async (
    subnetPrefix: string,
    port = 8188,
    onProgress?: (scanned: number, total: number, found: any[]) => void
  ) => directApi.scanLanForComfy(subnetPrefix, port, onProgress),
};

export const api = isNativeApp ? directApi : webApi;

export function getStoredColorScheme(): ColorSchemePref {
  try {
    const val = localStorage.getItem('color-scheme');
    if (val === 'dark' || val === 'light') return val;
  } catch {
    // ignore
  }
  return 'light dark';
}

export function applyColorScheme(pref: ColorSchemePref) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', pref);
  try {
    if (pref === 'light dark') {
      localStorage.removeItem('color-scheme');
    } else {
      localStorage.setItem('color-scheme', pref);
    }
  } catch {
    // ignore
  }
}

/**
 * Safari fallback for <dialog closedby="any"> light-dismiss per Modern Web Guidance.
 */
export function attachDialogLightDismissFallback(dialog: HTMLDialogElement) {
  if ('closedBy' in HTMLDialogElement.prototype) return () => {};
  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  const onDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e);
  };
  const onUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) dialog.close();
  };
  dialog.addEventListener('pointerdown', onDown);
  dialog.addEventListener('pointerup', onUp);
  return () => {
    dialog.removeEventListener('pointerdown', onDown);
    dialog.removeEventListener('pointerup', onUp);
  };
}
