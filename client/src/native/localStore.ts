import type { ComfyServer, CustomWorkflow, HistoryItem } from '../types';

const SERVERS_KEY = 'comfystudio_native_servers_v1';
const WORKFLOWS_KEY = 'comfystudio_native_workflows_v1';
const HISTORY_KEY = 'comfystudio_native_history_v1';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, data: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // ignore quota errors
  }
}

function buildInitialServers(): ComfyServer[] {
  return [
    {
      id: 'home-pc',
      name: '家裡 PC (ComfyUI)',
      url: 'http://192.168.1.100:8188',
      authType: 'none',
      authHeaderName: '',
      authToken: '',
      extraHeaders: {},
      isDemo: false,
      isDefault: true,
      notes: '請點擊「編輯」填入家裡電腦的區網 IP、Tailscale IP (100.x.x.x:8188) 或 Cloudflare Tunnel 網址',
    },
    {
      id: 'demo-simulator',
      name: '體驗模擬器 (Demo GPU)',
      url: 'demo://local-simulator',
      authType: 'none',
      authHeaderName: '',
      authToken: '',
      extraHeaders: {},
      isDemo: true,
      isDefault: false,
      notes: '無需先開 ComfyUI 即可立即體驗提示詞生成圖片/影片、即時進度與作品集功能',
    },
  ];
}

export function getLocalServers(): ComfyServer[] {
  const servers = readJson<ComfyServer[] | null>(SERVERS_KEY, null);
  if (!servers || !Array.isArray(servers) || servers.length === 0) {
    const initial = buildInitialServers();
    writeJson(SERVERS_KEY, initial);
    return initial;
  }
  return servers;
}

export function saveLocalServers(servers: ComfyServer[]): ComfyServer[] {
  writeJson(SERVERS_KEY, servers);
  return servers;
}

export function getLocalServerById(serverId?: string): ComfyServer {
  const servers = getLocalServers();
  if (serverId) {
    const found = servers.find((s) => s.id === serverId);
    if (found) return found;
  }
  return servers.find((s) => s.isDefault) || servers[0];
}

export function getLocalWorkflows(): CustomWorkflow[] {
  return readJson<CustomWorkflow[]>(WORKFLOWS_KEY, []);
}

export function saveLocalWorkflows(workflows: CustomWorkflow[]): CustomWorkflow[] {
  writeJson(WORKFLOWS_KEY, workflows);
  return workflows;
}

export function getLocalHistory(): HistoryItem[] {
  return readJson<HistoryItem[]>(HISTORY_KEY, []);
}

export function saveLocalHistory(items: HistoryItem[]): HistoryItem[] {
  writeJson(HISTORY_KEY, items);
  return items;
}

export function addLocalHistoryItem(item: HistoryItem): HistoryItem {
  const history = getLocalHistory();
  history.unshift(item);
  saveLocalHistory(history.slice(0, 500));
  return item;
}

export function updateLocalHistoryItem(promptId: string, patch: Partial<HistoryItem>): HistoryItem | null {
  const history = getLocalHistory();
  const idx = history.findIndex((item) => item.promptId === promptId || item.id === promptId);
  if (idx === -1) return null;
  history[idx] = { ...history[idx], ...patch };
  saveLocalHistory(history);
  return history[idx];
}

export function deleteLocalHistoryItem(id: string): boolean {
  const history = getLocalHistory();
  const next = history.filter((item) => item.id !== id && item.promptId !== id);
  saveLocalHistory(next);
  return next.length !== history.length;
}
