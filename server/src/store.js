import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../../data');
export const DEMO_ASSETS_DIR = path.resolve(__dirname, '../demo-assets');
export const UPLOADS_CACHE_DIR = path.join(DATA_DIR, 'uploads');

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_CACHE_DIR, { recursive: true });
}

ensureDirs();

function readJson(filename, fallback) {
  const fullPath = path.join(DATA_DIR, filename);
  try {
    if (!fs.existsSync(fullPath)) return fallback;
    const raw = fs.readFileSync(fullPath, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error(`[store] Failed to read ${filename}:`, err.message);
    return fallback;
  }
}

function writeJson(filename, data) {
  ensureDirs();
  const fullPath = path.join(DATA_DIR, filename);
  const tmpPath = `${fullPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, fullPath);
}

function buildInitialServers() {
  const envUrl = process.env.COMFYUI_DEFAULT_URL?.trim();
  const servers = [];

  if (envUrl) {
    servers.push({
      id: 'home-pc',
      name: process.env.COMFYUI_DEFAULT_NAME || '家裡主機 ComfyUI',
      url: envUrl.replace(/\/+$/, ''),
      authType: process.env.COMFYUI_AUTH_TYPE || 'none',
      authHeaderName: process.env.COMFYUI_AUTH_HEADER_NAME || '',
      authToken: process.env.COMFYUI_AUTH_TOKEN || '',
      extraHeaders: {},
      isDemo: false,
      isDefault: true,
      notes: '透過環境變數設定的預設主機',
      createdAt: new Date().toISOString(),
    });
  } else {
    servers.push({
      id: 'home-pc',
      name: '家裡 PC (ComfyUI)',
      url: 'http://127.0.0.1:8188',
      authType: 'none',
      authHeaderName: '',
      authToken: '',
      extraHeaders: {},
      isDemo: false,
      isDefault: false,
      notes: '請在設定中修改為家裡電腦的區網 IP、Tailscale IP 或 Cloudflare Tunnel 網址',
      createdAt: new Date().toISOString(),
    });
  }

  servers.push({
    id: 'demo-simulator',
    name: '體驗模擬器 (Demo GPU)',
    url: 'demo://local-simulator',
    authType: 'none',
    authHeaderName: '',
    authToken: '',
    extraHeaders: {},
    isDemo: true,
    isDefault: !envUrl,
    notes: '無需先開 ComfyUI 即可立即體驗提示詞生成圖片/影片、即時進度與作品集功能',
    createdAt: new Date().toISOString(),
  });

  return servers;
}

export function getServers() {
  const servers = readJson('servers.json', null);
  if (!servers || !Array.isArray(servers) || servers.length === 0) {
    const initial = buildInitialServers();
    writeJson('servers.json', initial);
    return initial;
  }
  return servers;
}

export function saveServers(servers) {
  writeJson('servers.json', servers);
  return servers;
}

export function getServerById(serverId) {
  const servers = getServers();
  if (serverId) {
    const found = servers.find((s) => s.id === serverId);
    if (found) return found;
  }
  return servers.find((s) => s.isDefault) || servers[0];
}

export const SECRET_MASK = '••••••••';

export function sanitizeServerForClient(server) {
  if (!server) return null;
  return {
    ...server,
    hasAuthToken: Boolean(server.authToken),
    authToken: server.authToken ? SECRET_MASK : '',
    extraHeaders: Object.fromEntries(Object.keys(server.extraHeaders || {}).map((k) => [k, SECRET_MASK])),
    hasExtraHeaders: Boolean(server.extraHeaders && Object.keys(server.extraHeaders).length > 0),
  };
}

export function getCustomWorkflows() {
  return readJson('workflows.json', []);
}

export function saveCustomWorkflows(workflows) {
  writeJson('workflows.json', workflows);
  return workflows;
}

export function getHistory() {
  return readJson('history.json', []);
}

export function saveHistory(items) {
  writeJson('history.json', items);
  return items;
}

export function addHistoryItem(item) {
  const history = getHistory();
  history.unshift(item);
  // Keep latest 500 records to prevent unbounded growth
  const trimmed = history.slice(0, 500);
  saveHistory(trimmed);
  return item;
}

export function updateHistoryItem(promptId, patch) {
  const history = getHistory();
  const idx = history.findIndex((item) => item.promptId === promptId || item.id === promptId);
  if (idx === -1) return null;
  history[idx] = { ...history[idx], ...patch, updatedAt: new Date().toISOString() };
  saveHistory(history);
  return history[idx];
}

export function deleteHistoryItem(id) {
  const history = getHistory();
  const next = history.filter((item) => item.id !== id && item.promptId !== id);
  saveHistory(next);
  return next.length !== history.length;
}

export function getSettings() {
  const settings = readJson('settings.json', null);
  if (!settings) {
    const initial = {
      sessionSecret: crypto.randomBytes(32).toString('hex'),
      passwordHash: null,
      passwordSalt: null,
    };
    writeJson('settings.json', initial);
    return initial;
  }
  if (!settings.sessionSecret) {
    settings.sessionSecret = crypto.randomBytes(32).toString('hex');
    writeJson('settings.json', settings);
  }
  return settings;
}

export function saveSettings(patch) {
  const current = getSettings();
  const updated = { ...current, ...patch };
  writeJson('settings.json', updated);
  return updated;
}
