import type {
  BuiltinTemplate,
  ComfyServer,
  CustomWorkflow,
  DiscoveredHost,
  HistoryItem,
  ModelCatalog,
  OutputMedia,
  QueueJobItem,
  SystemStats,
  WorkflowField,
} from '../types';
import {
  addLocalHistoryItem,
  deleteLocalHistoryItem,
  getLocalHistory,
  getLocalServerById,
  getLocalServers,
  getLocalWorkflows,
  saveLocalServers,
  saveLocalWorkflows,
  updateLocalHistoryItem,
} from './localStore.ts';
import {
  BUILTIN_TEMPLATES,
  compileBuiltinTemplate,
  compileCustomWorkflow,
  parseComfyApiWorkflow,
} from './workflowEngine.ts';

export interface RealtimeEvent {
  type:
    | 'bridge_status'
    | 'queue_status'
    | 'execution_start'
    | 'executing'
    | 'progress'
    | 'preview'
    | 'job_completed'
    | 'job_error'
    | 'job_cancelled';
  serverId: string;
  connected?: boolean;
  isDemo?: boolean;
  queueRemaining?: number;
  promptId?: string;
  nodeId?: string | null;
  nodeLabel?: string;
  value?: number;
  max?: number;
  dataUrl?: string;
  outputs?: OutputMedia[];
  historyItem?: HistoryItem | null;
  nodeType?: string;
  message?: string;
}

const DEMO_MODELS: Omit<ModelCatalog, 'online' | 'isDemo'> = {
  checkpoints: [
    'juggernautXL_v9Rdphoto2Lightning.safetensors',
    'flux1-dev-fp8.safetensors',
    'dreamshaperXL_alpha2Xl10.safetensors',
    'animagineXLV31_v31.safetensors',
  ],
  unets: [
    'wan2.1_t2v_1.3B_fp16.safetensors',
    'wan2.1_i2v_480p_14B_fp8_e4m3fn.safetensors',
    'ltx-video-2b-v0.9.5.safetensors',
    'flux1-dev-fp8.safetensors',
  ],
  loras: [
    'detail_tweaker_xl.safetensors',
    'cinematic_lighting_v2.safetensors',
    'taipei_film_look.safetensors',
    'wan21_camera_pan_lora.safetensors',
  ],
  vaes: ['sdxl_vae.safetensors', 'ae.safetensors', 'wan_2.1_vae.safetensors'],
  clips: [
    'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
    't5xxl_fp8_e4m3fn.safetensors',
    'clip_l.safetensors',
  ],
  samplers: ['euler', 'euler_ancestral', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde', 'uni_pc', 'lcm'],
  schedulers: ['normal', 'karras', 'exponential', 'sgm_uniform', 'simple', 'beta'],
  controlnets: ['controlnet-canny-sdxl-1.0.safetensors', 'controlnet-depth-sdxl-1.0.safetensors'],
  upscaleModels: ['4x-UltraSharp.pth', 'RealESRGAN_x4plus.pth'],
};

function randomHex(bytes = 4): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function normalizeBaseUrl(url: string): string {
  return String(url || '').trim().replace(/\/+$/, '');
}

function toWebSocketUrl(baseUrl: string, clientId: string): string {
  const clean = normalizeBaseUrl(baseUrl);
  // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- 家用區網的 ComfyUI 只有 http/ws；https 主機會用 wss
  const wsBase = clean.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  return `${wsBase}/ws?clientId=${encodeURIComponent(clientId)}`;
}

function buildAuthHeaders(server?: Partial<ComfyServer> | null): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!server) return headers;

  const token = (server.authToken || '').trim();
  if (server.authType === 'bearer' && token) {
    headers['Authorization'] = `Bearer ${token}`;
  } else if (server.authType === 'basic' && token) {
    const encoded = token.includes(':') ? btoa(token) : token;
    headers['Authorization'] = `Basic ${encoded}`;
  } else if (server.authType === 'custom' && token) {
    const headerName = (server.authHeaderName || 'X-API-Key').trim();
    if (headerName) headers[headerName] = token;
  }

  if (server.extraHeaders && typeof server.extraHeaders === 'object') {
    for (const [k, v] of Object.entries(server.extraHeaders)) {
      if (k && v) headers[k.trim()] = String(v).trim();
    }
  }
  return headers;
}

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 10000): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    // CapacitorHttp 的 POST 不理會 signal，所以要自己跟逾時賽跑
    const timedOut = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new DOMException('連線逾時', 'AbortError')));
    });
    return await Promise.race([fetch(url, { ...options, signal: controller.signal }), timedOut]);
  } finally {
    window.clearTimeout(timer);
  }
}

function extractComboList(objectInfo: any, nodeNames: string[], inputName: string): string[] {
  for (const nodeName of nodeNames) {
    const node = objectInfo?.[nodeName];
    const spec = node?.input?.required?.[inputName] || node?.input?.optional?.[inputName];
    if (!spec) continue;
    if (Array.isArray(spec[0])) return spec[0];
    if (spec[0] === 'COMBO' && Array.isArray(spec[1]?.options)) return spec[1].options;
  }
  return [];
}

function getFileExt(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

function extractOutputsFromComfyNodeOutput(nodeOutput: Record<string, any> = {}): OutputMedia[] {
  const results: OutputMedia[] = [];
  const buckets: { key: string; defaultType: 'image' | 'video' }[] = [
    { key: 'videos', defaultType: 'video' },
    { key: 'gifs', defaultType: 'video' },
    { key: 'images', defaultType: 'image' },
  ];

  for (const { key, defaultType } of buckets) {
    const arr = nodeOutput[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (!item?.filename) continue;
      const ext = getFileExt(item.filename);
      const isVideo = ['.mp4', '.webm', '.mov', '.mkv', '.gif'].includes(ext) || defaultType === 'video';
      const isAnimatedWebp = ext === '.webp' && defaultType === 'video';
      results.push({
        filename: item.filename,
        subfolder: item.subfolder || '',
        type: item.type || 'output',
        format: item.format || '',
        mediaType: isVideo || isAnimatedWebp ? 'video' : 'image',
        isVideoTag: ['.mp4', '.webm', '.mov'].includes(ext),
      });
    }
  }
  return results;
}

/** 把 ComfyUI /history 的單筆紀錄轉成任務結果；失敗與中斷的任務也可能帶有部分輸出 */
export function jobOutcome(entry: any): Pick<HistoryItem, 'status' | 'outputs' | 'error'> {
  const all = Object.values(entry?.outputs || {}).flatMap((out) =>
    extractOutputsFromComfyNodeOutput(out as Record<string, any>)
  );
  // PreviewImage 的 temp 檔在 ComfyUI 重啟後就消失，有正式輸出時不收
  const saved = all.filter((o) => o.type === 'output');
  const outputs = saved.length > 0 ? saved : all;
  if (entry?.status?.status_str !== 'error') return { status: 'completed', outputs };

  const messages: [string, any][] = entry.status.messages || [];
  if (messages.some(([type]) => type === 'execution_interrupted')) return { status: 'cancelled', outputs };
  const detail = messages.find(([type]) => type === 'execution_error')?.[1];
  return { status: 'error', outputs, error: detail?.exception_message || 'ComfyUI 執行時發生錯誤' };
}

// clientId 要跨 App 重啟保留，重開後 ComfyUI 才會繼續把進度送回來
function getClientId(serverId: string): string {
  const key = `comfystudio_client_id_${serverId}`;
  let id = localStorage.getItem(key);
  if (!id) {
    id = `comfystudio_${randomHex(6)}`;
    localStorage.setItem(key, id);
  }
  return id;
}

// In-memory cache of demo uploads (for previewing uploaded images in Demo mode)
const demoUploadObjectUrls = new Map<string, string>();

// Active realtime listeners & demo job timers
const realtimeListeners = new Map<string, Set<(ev: RealtimeEvent) => void>>();
const demoJobs = new Map<string, { cancelled: boolean; timers: number[] }>();

function emitRealtime(serverId: string, event: Omit<RealtimeEvent, 'serverId'>) {
  const listeners = realtimeListeners.get(serverId);
  if (!listeners) return;
  const full: RealtimeEvent = { ...event, serverId };
  for (const cb of listeners) {
    try {
      cb(full);
    } catch {
      // ignore listener errors
    }
  }
}

export function directMediaUrl(
  serverId: string,
  media: Pick<OutputMedia, 'filename' | 'subfolder' | 'type'>
): string {
  const server = getLocalServerById(serverId);
  if (server.isDemo) {
    if (media.type === 'input' && demoUploadObjectUrls.has(media.filename)) {
      return demoUploadObjectUrls.get(media.filename)!;
    }
    const safe = media.filename.split('/').pop() || 'demo_taipei.jpg';
    return `/demo-assets/${encodeURIComponent(safe)}`;
  }

  const base = normalizeBaseUrl(server.url);
  const qs = new URLSearchParams({
    filename: media.filename,
    subfolder: media.subfolder || '',
    type: media.type || 'output',
  });
  return `${base}/view?${qs.toString()}`;
}

/**
 * <img>/<video> 帶不了驗證 header，而 https 主機會因 Sec-Fetch-Site: cross-site 被 ComfyUI 回 403，
 * 這兩種主機的媒體都必須改用 fetchDirectMedia 下載。
 */
export function directMediaNeedsFetch(serverId: string): boolean {
  const server = getLocalServerById(serverId);
  if (server.isDemo) return false;
  return /^https:/i.test(server.url.trim()) || Object.keys(buildAuthHeaders(server)).length > 0;
}

export function fetchDirectMedia(
  serverId: string,
  media: Pick<OutputMedia, 'filename' | 'subfolder' | 'type'>
): Promise<Response> {
  const server = getLocalServerById(serverId);
  return fetch(directMediaUrl(serverId, media), { headers: server.isDemo ? {} : buildAuthHeaders(server) });
}

async function fetchQueue(server: ComfyServer): Promise<{ running: any[]; pending: any[] }> {
  const res = await fetchWithTimeout(
    `${normalizeBaseUrl(server.url)}/queue`,
    { headers: buildAuthHeaders(server) },
    6000
  );
  if (!res.ok) throw new Error(`無法讀取佇列 (HTTP ${res.status})`);
  const data = await res.json();
  return { running: data.queue_running || [], pending: data.queue_pending || [] };
}

const hasPrompt = (queue: any[], promptId: string) => queue.some((entry) => entry?.[1] === promptId);

const isUnfinished = (item: HistoryItem) => item.status === 'queued' || item.status === 'running';

/** 任務結束的唯一出口：WebSocket 與輪詢都可能先發現，只有第一個會更新紀錄並通知 */
function settleJob(serverId: string, promptId: string, outcome: ReturnType<typeof jobOutcome>) {
  const item = getLocalHistory().find((h) => h.promptId === promptId);
  if (!item || !isUnfinished(item)) return;
  const historyItem = updateLocalHistoryItem(promptId, outcome);
  if (outcome.status === 'completed') {
    emitRealtime(serverId, { type: 'job_completed', promptId, outputs: outcome.outputs, historyItem });
  } else if (outcome.status === 'error') {
    emitRealtime(serverId, { type: 'job_error', promptId, message: outcome.error });
  } else {
    emitRealtime(serverId, { type: 'job_cancelled', promptId });
  }
}

/** 補上斷線、App 在背景或重啟期間錯過的結果 */
export async function reconcileJobs(serverId: string): Promise<void> {
  const unfinished = getLocalHistory().filter((h) => h.serverId === serverId && isUnfinished(h));
  if (unfinished.length === 0) return;
  const gone = {
    status: 'cancelled' as const,
    outputs: [],
    error: '主機佇列與紀錄中已無此任務（已取消，或 ComfyUI 已重新啟動）',
  };

  const server = getLocalServerById(serverId);
  if (server.isDemo) {
    for (const item of unfinished) {
      if (!demoJobs.has(item.promptId)) settleJob(serverId, item.promptId, gone);
    }
    return;
  }

  const queue = await fetchQueue(server);
  for (const { promptId, status } of unfinished) {
    if (hasPrompt(queue.running, promptId)) {
      if (status !== 'running') updateLocalHistoryItem(promptId, { status: 'running' });
    } else if (!hasPrompt(queue.pending, promptId)) {
      const entry = await fetchComfyPromptHistory(server, promptId);
      settleJob(serverId, promptId, entry ? jobOutcome(entry) : gone);
    }
  }
}

async function fetchComfyPromptHistory(server: ComfyServer, promptId: string): Promise<any | null> {
  const base = normalizeBaseUrl(server.url);
  const res = await fetchWithTimeout(
    `${base}/history/${encodeURIComponent(promptId)}`,
    { headers: buildAuthHeaders(server) },
    8000
  );
  if (!res.ok) throw new Error(`無法讀取任務紀錄 (HTTP ${res.status})`);
  const data = await res.json();
  return data?.[promptId] || null;
}

function runDemoGeneration(opts: {
  serverId: string;
  promptId: string;
  mediaType: 'image' | 'video';
  prompt: string;
  steps?: number;
}) {
  const { serverId, promptId, mediaType, prompt, steps = 16 } = opts;
  const jobState = { cancelled: false, timers: [] as number[] };
  demoJobs.set(promptId, jobState);

  const isVideo = mediaType === 'video';
  const totalSteps = Math.max(8, Math.min(24, Number(steps) || 16));
  const lowerPrompt = String(prompt || '').toLowerCase();

  let chosenAsset = 'demo_taipei.jpg';
  if (isVideo) {
    chosenAsset = 'demo_taipei.webp';
  } else if (
    lowerPrompt.includes('pottery') ||
    lowerPrompt.includes('ceramic') ||
    lowerPrompt.includes('studio') ||
    lowerPrompt.includes('陶') ||
    lowerPrompt.includes('日系') ||
    lowerPrompt.includes('陽光') ||
    lowerPrompt.includes('花瓶') ||
    lowerPrompt.includes('木')
  ) {
    chosenAsset = 'demo_atelier.jpg';
  } else {
    chosenAsset = Math.random() > 0.45 ? 'demo_taipei.jpg' : 'demo_atelier.jpg';
  }

  const previewUrl = chosenAsset.startsWith('demo_atelier')
    ? '/demo-assets/demo_atelier.jpg'
    : '/demo-assets/demo_taipei.jpg';

  const schedule = (ms: number, fn: () => void) => {
    const t = window.setTimeout(() => {
      if (!jobState.cancelled) fn();
    }, ms);
    jobState.timers.push(t);
  };

  emitRealtime(serverId, { type: 'queue_status', queueRemaining: demoJobs.size });

  schedule(180, () => {
    updateLocalHistoryItem(promptId, { status: 'running' });
    emitRealtime(serverId, { type: 'execution_start', promptId });
    emitRealtime(serverId, {
      type: 'executing',
      promptId,
      nodeId: '4',
      nodeLabel: isVideo ? '載入影片模型 (UNETLoader)' : '載入主模型 (CheckpointLoader)',
    });
  });

  schedule(600, () => {
    emitRealtime(serverId, {
      type: 'executing',
      promptId,
      nodeId: '6',
      nodeLabel: '編碼提示詞 (CLIPTextEncode)',
    });
  });

  schedule(950, () => {
    emitRealtime(serverId, {
      type: 'executing',
      promptId,
      nodeId: '3',
      nodeLabel: isVideo ? '影片去噪採樣 (KSampler · Video)' : '影像採樣 (KSampler)',
    });
  });

  const stepInterval = isVideo ? 200 : 140;
  for (let s = 1; s <= totalSteps; s++) {
    schedule(1050 + s * stepInterval, () => {
      emitRealtime(serverId, {
        type: 'progress',
        promptId,
        nodeId: '3',
        value: s,
        max: totalSteps,
      });
      if (s === Math.ceil(totalSteps * 0.45) || s === Math.ceil(totalSteps * 0.8)) {
        emitRealtime(serverId, { type: 'preview', dataUrl: previewUrl });
      }
    });
  }

  const decodeAt = 1050 + (totalSteps + 1) * stepInterval;
  schedule(decodeAt, () => {
    emitRealtime(serverId, {
      type: 'executing',
      promptId,
      nodeId: '8',
      nodeLabel: isVideo ? 'VAE 影格解碼 & 封裝 (VHS_VideoCombine)' : 'VAE 高畫質解碼 (VAEDecode)',
    });
  });

  schedule(decodeAt + 500, () => {
    demoJobs.delete(promptId);
    const outputs: OutputMedia[] = [
      {
        filename: chosenAsset,
        subfolder: '',
        type: 'output',
        format: isVideo ? 'image/webp' : 'image/jpeg',
        mediaType: isVideo ? 'video' : 'image',
        isVideoTag: false,
      },
    ];
    const updated = updateLocalHistoryItem(promptId, { status: 'completed', outputs });
    emitRealtime(serverId, {
      type: 'job_completed',
      promptId,
      outputs,
      historyItem: updated,
    });
    emitRealtime(serverId, { type: 'queue_status', queueRemaining: demoJobs.size });
  });
}

function interruptDemoJobs(serverId: string) {
  for (const [promptId, job] of demoJobs.entries()) {
    job.cancelled = true;
    for (const t of job.timers) window.clearTimeout(t);
    demoJobs.delete(promptId);
    updateLocalHistoryItem(promptId, { status: 'cancelled' });
    emitRealtime(serverId, { type: 'job_cancelled', promptId });
  }
  emitRealtime(serverId, { type: 'queue_status', queueRemaining: 0 });
}

/**
 * Subscribe to real-time ComfyUI execution events directly from the Android app.
 */
export function subscribeDirectRealtime(
  serverId: string,
  onEvent: (event: RealtimeEvent) => void
): () => void {
  let set = realtimeListeners.get(serverId);
  if (!set) {
    set = new Set();
    realtimeListeners.set(serverId, set);
  }
  set.add(onEvent);

  const server = getLocalServerById(serverId);
  if (server.isDemo) {
    onEvent({ type: 'bridge_status', serverId: server.id, connected: true, isDemo: true });
    reconcileJobs(server.id);
    return () => {
      realtimeListeners.get(serverId)?.delete(onEvent);
    };
  }

  let closed = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let backoffMs = 2000;
  let lastPreviewObjectUrl: string | null = null;

  const reconcile = () => {
    reconcileJobs(serverId).catch(() => {
      // 主機暫時連不上，下一輪再試
    });
  };
  // 需要驗證 header 的主機連不上 WebSocket，也靠這個輪詢取得結果
  const reconcileTimer = window.setInterval(reconcile, 8000);

  const handleBinaryPreview = async (blobOrBuf: Blob | ArrayBuffer) => {
    try {
      const buf = blobOrBuf instanceof Blob ? await blobOrBuf.arrayBuffer() : blobOrBuf;
      if (buf.byteLength <= 8) return;
      const view = new DataView(buf);
      const eventType = view.getUint32(0, false);
      if (eventType !== 1) return; // 1 = PREVIEW_IMAGE
      const formatCode = view.getUint32(4, false);
      const mime = formatCode === 2 ? 'image/png' : 'image/jpeg';
      const imgBlob = new Blob([buf.slice(8)], { type: mime });
      if (lastPreviewObjectUrl) URL.revokeObjectURL(lastPreviewObjectUrl);
      lastPreviewObjectUrl = URL.createObjectURL(imgBlob);
      emitRealtime(server.id, { type: 'preview', dataUrl: lastPreviewObjectUrl });
    } catch {
      // ignore malformed preview frame
    }
  };

  const handleComfyJson = async (msg: any) => {
    const { type, data } = msg || {};

    if (type === 'status') {
      const queueRemaining = data?.status?.exec_info?.queue_remaining ?? 0;
      emitRealtime(server.id, { type: 'queue_status', queueRemaining });
      return;
    }

    if (type === 'execution_start') {
      const promptId = data?.prompt_id;
      if (promptId) updateLocalHistoryItem(promptId, { status: 'running' });
      emitRealtime(server.id, { type: 'execution_start', promptId });
      return;
    }

    if (type === 'executing') {
      const promptId = data?.prompt_id;
      const nodeId = data?.node;
      if (nodeId === null && promptId) {
        const entry = await fetchComfyPromptHistory(server, promptId).catch(() => null);
        if (entry) settleJob(server.id, promptId, jobOutcome(entry));
      } else {
        emitRealtime(server.id, { type: 'executing', promptId, nodeId });
      }
      return;
    }

    if (type === 'progress') {
      emitRealtime(server.id, {
        type: 'progress',
        promptId: data?.prompt_id,
        nodeId: data?.node,
        value: data?.value ?? 0,
        max: data?.max ?? 1,
      });
      return;
    }

    if (type === 'execution_error') {
      settleJob(server.id, data?.prompt_id, {
        status: 'error',
        outputs: [],
        error: data?.exception_message || 'ComfyUI 執行時發生錯誤',
      });
      return;
    }

    if (type === 'execution_interrupted') {
      settleJob(server.id, data?.prompt_id, { status: 'cancelled', outputs: [] });
    }
  };

  const connect = () => {
    if (closed) return;
    const latestServer = getLocalServerById(serverId);
    const clientId = getClientId(latestServer.id);
    const wsUrl = toWebSocketUrl(latestServer.url, clientId);

    try {
      ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      backoffMs = 2000;
      reconcile();
      emitRealtime(latestServer.id, { type: 'bridge_status', connected: true, isDemo: false });
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          handleComfyJson(JSON.parse(event.data));
        } catch {
          // ignore non-json
        }
      } else {
        handleBinaryPreview(event.data);
      }
    };

    ws.onclose = () => {
      if (closed) return;
      emitRealtime(latestServer.id, { type: 'bridge_status', connected: false, isDemo: false });
      scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose will handle reconnect
    };
  };

  const scheduleReconnect = () => {
    if (closed) return;
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    const delay = Math.min(backoffMs, 15000);
    backoffMs = Math.min(backoffMs * 1.5, 15000);
    reconnectTimer = window.setTimeout(connect, delay);
  };

  connect();

  return () => {
    closed = true;
    window.clearInterval(reconcileTimer);
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    try {
      ws?.close();
    } catch {
      // ignore
    }
    if (lastPreviewObjectUrl) URL.revokeObjectURL(lastPreviewObjectUrl);
    realtimeListeners.get(serverId)?.delete(onEvent);
  };
}

export const directApi = {
  authStatus: async () => ({ enabled: false, authenticated: true, envLocked: false }),
  login: async (_password: string) => ({ ok: true, authenticated: true }),
  logout: async () => ({ ok: true }),
  setPassword: async (_password: string) => ({ ok: true, enabled: false }),

  getServers: async () => ({ servers: getLocalServers() }),

  createServer: async (payload: Partial<ComfyServer>) => {
    const {
      name,
      url,
      authType = 'none',
      authHeaderName = '',
      authToken = '',
      extraHeaders = {},
      notes = '',
      isDefault = false,
    } = payload || {};

    if (!name?.trim() || !url?.trim()) {
      throw new Error('請填寫主機名稱與 ComfyUI 網址');
    }
    const cleanUrl = normalizeBaseUrl(url);
    if (!/^https?:\/\//i.test(cleanUrl)) {
      throw new Error('網址請以 http:// 或 https:// 開頭');
    }

    const servers = getLocalServers();
    if (isDefault) servers.forEach((s) => (s.isDefault = false));

    const newServer: ComfyServer = {
      id: `srv_${randomHex(4)}`,
      name: name.trim(),
      url: cleanUrl,
      authType,
      authHeaderName: String(authHeaderName || '').trim(),
      authToken: String(authToken || '').trim(),
      extraHeaders: typeof extraHeaders === 'object' && extraHeaders !== null ? extraHeaders : {},
      isDemo: false,
      isDefault: Boolean(isDefault),
      notes: String(notes || '').trim(),
    };

    servers.unshift(newServer);
    saveLocalServers(servers);
    return { server: newServer, servers };
  },

  updateServer: async (id: string, payload: Partial<ComfyServer>) => {
    const servers = getLocalServers();
    const idx = servers.findIndex((s) => s.id === id);
    if (idx === -1) throw new Error('找不到該主機設定');

    const existing = servers[idx];
    if (payload.isDefault) servers.forEach((s) => (s.isDefault = false));

    const nextUrl = existing.isDemo ? existing.url : normalizeBaseUrl(payload.url ?? existing.url);
    if (!existing.isDemo && !/^https?:\/\//i.test(nextUrl)) {
      throw new Error('網址請以 http:// 或 https:// 開頭');
    }

    const updated: ComfyServer = {
      ...existing,
      name: payload.name !== undefined ? String(payload.name).trim() || existing.name : existing.name,
      url: nextUrl,
      authType: payload.authType ?? existing.authType,
      authHeaderName:
        payload.authHeaderName !== undefined ? String(payload.authHeaderName).trim() : existing.authHeaderName,
      authToken:
        payload.authToken !== undefined && payload.authToken !== '••••••••'
          ? String(payload.authToken).trim()
          : existing.authToken,
      extraHeaders: payload.extraHeaders !== undefined ? payload.extraHeaders : existing.extraHeaders,
      notes: payload.notes !== undefined ? String(payload.notes).trim() : existing.notes,
      isDefault: payload.isDefault !== undefined ? Boolean(payload.isDefault) : existing.isDefault,
    };

    servers[idx] = updated;
    saveLocalServers(servers);
    return { server: updated, servers };
  },

  deleteServer: async (id: string) => {
    const servers = getLocalServers();
    const target = servers.find((s) => s.id === id);
    if (!target) throw new Error('找不到該主機');
    if (servers.length <= 1) throw new Error('至少須保留一組主機設定');

    const next = servers.filter((s) => s.id !== id);
    if (target.isDefault && next.length > 0) next[0].isDefault = true;
    saveLocalServers(next);
    return { ok: true, servers: next };
  },

  testServer: async (payload: {
    serverId?: string;
    url?: string;
    authType?: string;
    authHeaderName?: string;
    authToken?: string;
    extraHeaders?: Record<string, string>;
  }) => {
    const target: Partial<ComfyServer> = payload.url
      ? {
          url: payload.url,
          authType: (payload.authType as any) || 'none',
          authHeaderName: payload.authHeaderName,
          authToken: payload.authToken,
          extraHeaders: payload.extraHeaders,
          isDemo: false,
        }
      : getLocalServerById(payload.serverId);

    if (target.isDemo) {
      return {
        ok: true,
        latencyMs: 8,
        comfyuiVersion: '0.3.26 (Demo Simulator)',
        gpuName: 'NVIDIA GeForce RTX 4090 (模擬)',
        vramTotalGb: 24.0,
      };
    }

    const base = normalizeBaseUrl(target.url || '');
    const start = Date.now();
    try {
      const res = await fetchWithTimeout(
        `${base}/system_stats`,
        { headers: buildAuthHeaders(target) },
        6000
      );
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        return { ok: false, latencyMs, error: `HTTP ${res.status} ${res.statusText}` };
      }
      const data = await res.json();
      const device = data.devices?.[0];
      return {
        ok: true,
        latencyMs,
        comfyuiVersion: data.system?.comfyui_version || 'ComfyUI',
        gpuName: device?.name || 'GPU',
        vramTotalGb: device?.vram_total ? Number((device.vram_total / 1024 ** 3).toFixed(1)) : null,
      };
    } catch (err: any) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error:
          err?.name === 'AbortError'
            ? '連線逾時 (6秒)，請確認家裡 ComfyUI 已加 --listen 0.0.0.0 且手機與 PC 網路相通'
            : err?.message || '無法連線至 ComfyUI',
      };
    }
  },

  getStats: async (serverId: string): Promise<SystemStats> => {
    const target = getLocalServerById(serverId);
    if (target.isDemo) {
      const activeDemoJobs = demoJobs.size;
      const baseUsed = activeDemoJobs > 0 ? 15.8 : 4.2;
      const jitter = Math.sin(Date.now() / 3000) * 0.35;
      const usedGb = Number((baseUsed + jitter).toFixed(2));
      const totalGb = 24.0;
      return {
        serverId: target.id,
        serverName: target.name,
        online: true,
        isDemo: true,
        comfyuiVersion: '0.3.26 (Demo)',
        os: 'Windows 11 / Home PC (Demo)',
        pythonVersion: '3.12.7',
        ramTotalGb: 64,
        ramFreeGb: 41.2,
        devices: [
          {
            name: 'NVIDIA GeForce RTX 4090 (模擬)',
            type: 'cuda',
            vramTotalGb: totalGb,
            vramFreeGb: Number((totalGb - usedGb).toFixed(2)),
            vramUsedGb: usedGb,
            vramUsedPct: Math.round((usedGb / totalGb) * 100),
          },
        ],
        queueRunning: activeDemoJobs,
        queuePending: 0,
      };
    }

    const base = normalizeBaseUrl(target.url);
    const headers = buildAuthHeaders(target);
    try {
      const [statsRes, queueRes] = await Promise.all([
        fetchWithTimeout(`${base}/system_stats`, { headers }, 6000),
        fetchWithTimeout(`${base}/queue`, { headers }, 6000).catch(() => null),
      ]);
      if (!statsRes.ok) {
        return { serverId: target.id, serverName: target.name, online: false, error: `HTTP ${statsRes.status}` };
      }
      const stats = await statsRes.json();
      const queue = queueRes && queueRes.ok ? await queueRes.json() : { queue_running: [], queue_pending: [] };
      const devices = (stats.devices || []).map((d: any) => {
        const totalGb = d.vram_total ? d.vram_total / 1024 ** 3 : 0;
        const freeGb = d.vram_free ? d.vram_free / 1024 ** 3 : 0;
        const usedGb = Math.max(0, totalGb - freeGb);
        return {
          name: d.name || 'GPU',
          type: d.type || 'cuda',
          vramTotalGb: Number(totalGb.toFixed(1)),
          vramFreeGb: Number(freeGb.toFixed(1)),
          vramUsedGb: Number(usedGb.toFixed(1)),
          vramUsedPct: totalGb > 0 ? Math.round((usedGb / totalGb) * 100) : 0,
        };
      });

      return {
        serverId: target.id,
        serverName: target.name,
        online: true,
        isDemo: false,
        comfyuiVersion: stats.system?.comfyui_version || 'ComfyUI',
        os: stats.system?.os || '',
        pythonVersion: stats.system?.python_version || '',
        ramTotalGb: stats.system?.ram_total ? Number((stats.system.ram_total / 1024 ** 3).toFixed(1)) : null,
        ramFreeGb: stats.system?.ram_free ? Number((stats.system.ram_free / 1024 ** 3).toFixed(1)) : null,
        devices,
        queueRunning: Array.isArray(queue.queue_running) ? queue.queue_running.length : 0,
        queuePending: Array.isArray(queue.queue_pending) ? queue.queue_pending.length : 0,
      };
    } catch (err: any) {
      return {
        serverId: target.id,
        serverName: target.name,
        online: false,
        isDemo: false,
        error: err?.name === 'AbortError' ? '連線逾時' : err?.message || '無法連線',
      };
    }
  },

  getModels: async (serverId: string): Promise<ModelCatalog> => {
    const target = getLocalServerById(serverId);
    if (target.isDemo) {
      return { online: true, isDemo: true, ...DEMO_MODELS };
    }

    const base = normalizeBaseUrl(target.url);
    const headers = buildAuthHeaders(target);
    const res = await fetchWithTimeout(`${base}/object_info`, { headers }, 15000);
    if (!res.ok) {
      throw new Error(`無法讀取 ComfyUI 模型清單 (HTTP ${res.status})`);
    }
    const info = await res.json();

    return {
      online: true,
      isDemo: false,
      checkpoints: extractComboList(info, ['CheckpointLoaderSimple', 'CheckpointLoader'], 'ckpt_name'),
      unets: extractComboList(info, ['UNETLoader', 'DiffusionModelLoader'], 'unet_name'),
      loras: extractComboList(info, ['LoraLoader', 'LoraLoaderModelOnly'], 'lora_name'),
      vaes: extractComboList(info, ['VAELoader'], 'vae_name'),
      clips: extractComboList(info, ['CLIPLoader', 'DualCLIPLoader'], 'clip_name'),
      samplers: extractComboList(info, ['KSampler', 'KSamplerAdvanced'], 'sampler_name'),
      schedulers: extractComboList(info, ['KSampler', 'KSamplerAdvanced'], 'scheduler'),
      controlnets: extractComboList(info, ['ControlNetLoader'], 'control_net_name'),
      upscaleModels: extractComboList(info, ['UpscaleModelLoader'], 'model_name'),
    };
  },

  uploadMedia: async (serverId: string, file: File) => {
    const target = getLocalServerById(serverId);
    const ext = getFileExt(file.name) || '.png';
    const uniqueName = `studio_${Date.now()}_${randomHex(3)}${ext}`;

    if (target.isDemo) {
      const objUrl = URL.createObjectURL(file);
      demoUploadObjectUrls.set(uniqueName, objUrl);
      return {
        name: uniqueName,
        subfolder: '',
        type: 'input',
        previewUrl: objUrl,
      };
    }

    const base = normalizeBaseUrl(target.url);
    const headers = buildAuthHeaders(target);
    const formData = new FormData();
    formData.append('image', file, uniqueName);
    formData.append('type', 'input');
    formData.append('overwrite', 'true');

    const res = await fetchWithTimeout(
      `${base}/upload/image`,
      { method: 'POST', headers, body: formData },
      180000
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`上傳圖片至 ComfyUI 失敗 (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    const data = await res.json();
    const name = data.name || uniqueName;
    const subfolder = data.subfolder || '';
    const type = data.type || 'input';
    return {
      name,
      subfolder,
      type,
      previewUrl: directMediaNeedsFetch(target.id)
        ? URL.createObjectURL(file)
        : directMediaUrl(target.id, { filename: name, subfolder, type }),
    };
  },

  submitPrompt: async (payload: {
    serverId: string;
    mode: 'builtin' | 'custom';
    templateId?: string;
    workflowId?: string;
    params?: Record<string, any>;
    customValues?: Record<string, any>;
  }) => {
    const {
      serverId,
      mode = 'builtin',
      templateId = 'txt2img',
      workflowId,
      params = {},
      customValues = {},
    } = payload;

    const target = getLocalServerById(serverId);
    let compiled: { promptGraph: Record<string, any>; resolvedSeed: number | null; mediaType: 'image' | 'video' };
    let workflowName = '';
    let promptSummary = '';

    if (mode === 'custom') {
      const wf = getLocalWorkflows().find((w) => w.id === workflowId);
      if (!wf) throw new Error('找不到指定的自訂 Workflow');
      compiled = compileCustomWorkflow(wf, customValues);
      workflowName = wf.name;
      const posField = wf.fields?.find((f) => f.role === 'positive_prompt' || f.type === 'textarea');
      promptSummary = posField ? String(customValues[posField.id] ?? posField.defaultValue ?? '') : wf.name;
    } else {
      const tpl = BUILTIN_TEMPLATES.find((t) => t.id === templateId);
      if (!tpl) throw new Error('不支援的內建模板');
      if (!String(params.prompt || '').trim()) {
        throw new Error('請先輸入提示詞 (Prompt)');
      }
      compiled = compileBuiltinTemplate(templateId, params);
      workflowName = tpl.name;
      promptSummary = String(params.prompt || '').trim();
    }

    let promptId: string;
    if (target.isDemo) {
      promptId = `demo_${Date.now()}_${randomHex(3)}`;
    } else {
      const base = normalizeBaseUrl(target.url);
      const clientId = getClientId(target.id);
      const res = await fetchWithTimeout(
        `${base}/prompt`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildAuthHeaders(target) },
          body: JSON.stringify({ prompt: compiled.promptGraph, client_id: clientId }),
        },
        30000
      ).catch((err) => {
        if (err?.name !== 'AbortError') throw err;
        throw new Error('送出逾時，任務可能已經進入佇列；重送前請先到「主機設定」查看佇列');
      });
      const text = await res.text();
      let json: any = {};
      try {
        json = JSON.parse(text);
      } catch {
        // ignore
      }
      if (!res.ok) {
        const nodeErrs = json.node_errors ? JSON.stringify(json.node_errors).slice(0, 300) : '';
        const errMsg = json.error?.message || json.error || text.slice(0, 250) || `HTTP ${res.status}`;
        throw new Error(`ComfyUI 拒絕了工作流：${errMsg}${nodeErrs ? ` (${nodeErrs})` : ''}`);
      }
      promptId = json.prompt_id;
    }

    const historyItem: HistoryItem = {
      id: promptId,
      promptId,
      serverId: target.id,
      serverName: target.name,
      mode,
      templateId: mode === 'builtin' ? (templateId as any) : null,
      workflowId: mode === 'custom' ? workflowId || null : null,
      workflowName,
      mediaType: compiled.mediaType,
      prompt: promptSummary,
      params: mode === 'builtin' ? { ...params, seed: compiled.resolvedSeed } : null,
      customValues: mode === 'custom' ? customValues : null,
      resolvedSeed: compiled.resolvedSeed,
      status: 'queued',
      favorite: false,
      outputs: [],
      createdAt: new Date().toISOString(),
    };

    addLocalHistoryItem(historyItem);

    if (target.isDemo) {
      runDemoGeneration({
        serverId: target.id,
        promptId,
        mediaType: compiled.mediaType,
        prompt: promptSummary,
        steps: params.steps || 18,
      });
    }

    return {
      ok: true,
      promptId,
      resolvedSeed: compiled.resolvedSeed,
      historyItem,
    };
  },

  /** 只中斷指定的任務，不影響主機上其他人或其他裝置的任務 */
  interrupt: async (serverId: string, promptId: string) => {
    const target = getLocalServerById(serverId);
    if (target.isDemo) {
      interruptDemoJobs(target.id);
      return { ok: true };
    }
    const queue = await fetchQueue(target);
    if (hasPrompt(queue.pending, promptId)) return directApi.deleteQueueItem(serverId, promptId);
    if (!hasPrompt(queue.running, promptId)) {
      await reconcileJobs(target.id);
      return { ok: true };
    }
    const res = await fetchWithTimeout(
      `${normalizeBaseUrl(target.url)}/interrupt`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildAuthHeaders(target) },
        body: JSON.stringify({ prompt_id: promptId }),
      },
      6000
    );
    if (!res.ok) throw new Error(`中斷任務失敗 (HTTP ${res.status})`);
    return { ok: true };
  },

  clearQueue: async (serverId: string) => {
    const target = getLocalServerById(serverId);
    if (target.isDemo) {
      interruptDemoJobs(target.id);
      return { ok: true };
    }
    const base = normalizeBaseUrl(target.url);
    const res = await fetchWithTimeout(
      `${base}/queue`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildAuthHeaders(target) },
        body: JSON.stringify({ clear: true }),
      },
      6000
    );
    if (!res.ok) throw new Error(`清空佇列失敗 (HTTP ${res.status})`);
    await reconcileJobs(target.id);
    return { ok: true };
  },

  getWorkflows: async (): Promise<{ builtin: BuiltinTemplate[]; custom: CustomWorkflow[] }> => ({
    builtin: BUILTIN_TEMPLATES,
    custom: getLocalWorkflows(),
  }),

  parseWorkflow: async (apiJson: string | object) => {
    const parsed = typeof apiJson === 'string' ? JSON.parse(apiJson) : apiJson;
    const analysis = parseComfyApiWorkflow(parsed);
    return { ok: true, ...analysis, apiJson: parsed };
  },

  createWorkflow: async (payload: {
    name: string;
    description?: string;
    mediaType: 'image' | 'video';
    apiJson: Record<string, unknown>;
    fields: WorkflowField[];
  }) => {
    if (!payload.name?.trim()) throw new Error('請為這個工作流命名');
    const parsedJson = typeof payload.apiJson === 'string' ? JSON.parse(payload.apiJson) : payload.apiJson;
    const analysis = parseComfyApiWorkflow(parsedJson);

    const workflows = getLocalWorkflows();
    const newWf: CustomWorkflow = {
      id: `wf_${randomHex(4)}`,
      name: payload.name.trim(),
      description: String(payload.description || '').trim(),
      mediaType: payload.mediaType || analysis.mediaType,
      nodeCount: analysis.nodeCount,
      fields: Array.isArray(payload.fields) && payload.fields.length > 0 ? payload.fields : analysis.fields,
      apiJson: parsedJson,
      createdAt: new Date().toISOString(),
    };
    workflows.unshift(newWf);
    saveLocalWorkflows(workflows);
    return { workflow: newWf, custom: workflows };
  },

  deleteWorkflow: async (id: string) => {
    const next = getLocalWorkflows().filter((w) => w.id !== id);
    saveLocalWorkflows(next);
    return { ok: true, custom: next };
  },

  getHistory: async (params?: { q?: string; mediaType?: string; favorite?: boolean; serverId?: string }) => {
    let items = getLocalHistory();
    if (params?.mediaType === 'image' || params?.mediaType === 'video') {
      items = items.filter((item) => item.mediaType === params.mediaType);
    }
    if (params?.favorite) {
      items = items.filter((item) => item.favorite);
    }
    if (params?.serverId && params.serverId !== 'all') {
      items = items.filter((item) => item.serverId === params.serverId);
    }
    if (params?.q && params.q.trim()) {
      const term = params.q.trim().toLowerCase();
      items = items.filter(
        (item) =>
          (item.prompt || '').toLowerCase().includes(term) ||
          (item.workflowName || '').toLowerCase().includes(term)
      );
    }
    return { items };
  },

  toggleFavorite: async (id: string, favorite: boolean) => {
    const updated = updateLocalHistoryItem(id, { favorite: Boolean(favorite) });
    if (!updated) throw new Error('找不到該歷史紀錄');
    return { item: updated };
  },

  deleteHistory: async (id: string) => {
    const deleted = deleteLocalHistoryItem(id);
    if (!deleted) throw new Error('找不到該歷史紀錄');
    return { ok: true };
  },

  freeMemory: async (serverId: string, unloadModels = true) => {
    const target = getLocalServerById(serverId);
    if (target.isDemo) return { ok: true };
    const base = normalizeBaseUrl(target.url);
    const res = await fetchWithTimeout(
      `${base}/free`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildAuthHeaders(target) },
        body: JSON.stringify({ unload_models: unloadModels, free_memory: true }),
      },
      8000
    );
    if (!res.ok) throw new Error(`釋放顯存失敗 (HTTP ${res.status})`);
    return { ok: true };
  },

  getQueueDetails: async (serverId: string): Promise<{ running: QueueJobItem[]; pending: QueueJobItem[] }> => {
    const target = getLocalServerById(serverId);
    if (target.isDemo) {
      const running: QueueJobItem[] = Array.from(demoJobs.keys()).map((pid, idx) => ({
        promptId: pid,
        number: idx + 1,
        status: 'running',
        summary: 'Demo GPU 模擬任務',
      }));
      return { running, pending: [] };
    }
    const queue = await fetchQueue(target);

    const extractSummary = (entry: any): string => {
      const graph = entry?.[2];
      if (graph && typeof graph === 'object') {
        for (const node of Object.values(graph) as any[]) {
          if (
            node?.class_type?.includes('CLIPTextEncode') &&
            typeof node?.inputs?.text === 'string' &&
            node.inputs.text.trim()
          ) {
            return node.inputs.text.trim().slice(0, 70);
          }
        }
      }
      return 'ComfyUI 工作流任務';
    };

    const mapList = (arr: any[], status: 'running' | 'pending'): QueueJobItem[] =>
      arr.map((entry) => ({
        number: Number(entry?.[0] ?? 0),
        promptId: String(entry?.[1] ?? ''),
        status,
        summary: extractSummary(entry),
      }));

    return {
      running: mapList(queue.running, 'running'),
      pending: mapList(queue.pending, 'pending'),
    };
  },

  deleteQueueItem: async (serverId: string, promptId: string) => {
    const target = getLocalServerById(serverId);
    if (target.isDemo) {
      interruptDemoJobs(target.id);
      return { ok: true };
    }
    const base = normalizeBaseUrl(target.url);
    const res = await fetchWithTimeout(
      `${base}/queue`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildAuthHeaders(target) },
        body: JSON.stringify({ delete: [promptId] }),
      },
      6000
    );
    if (!res.ok) throw new Error(`取消排隊任務失敗 (HTTP ${res.status})`);
    await reconcileJobs(target.id);
    return { ok: true };
  },

  syncComfyHistory: async (serverId: string, maxItems = 30): Promise<{ added: number; items: HistoryItem[] }> => {
    const target = getLocalServerById(serverId);
    if (target.isDemo) {
      return { added: 0, items: getLocalHistory() };
    }
    const base = normalizeBaseUrl(target.url);
    const res = await fetchWithTimeout(
      `${base}/history?max_items=${maxItems}`,
      { headers: buildAuthHeaders(target) },
      12000
    );
    if (!res.ok) throw new Error(`無法同步家裡 ComfyUI 紀錄 (HTTP ${res.status})`);
    const raw = await res.json();
    const existing = getLocalHistory();
    const existingIds = new Set(existing.map((h) => h.promptId));
    let added = 0;

    const entries = Object.entries(raw || {}) as [string, any][];
    for (const [promptId, entry] of entries) {
      if (existingIds.has(promptId)) continue;
      const { status, outputs } = jobOutcome(entry);
      if (status !== 'completed' || outputs.length === 0) continue;

      let promptText = '';
      let resolvedSeed: number | null = null;
      const graph = entry?.prompt?.[2];
      if (graph && typeof graph === 'object') {
        for (const node of Object.values(graph) as any[]) {
          if (!promptText && node?.class_type?.includes('CLIPTextEncode') && typeof node?.inputs?.text === 'string' && node.inputs.text.trim()) {
            promptText = node.inputs.text.trim();
          }
          if (resolvedSeed === null && typeof node?.inputs?.seed === 'number') {
            resolvedSeed = node.inputs.seed;
          }
        }
      }

      const hasVideo = outputs.some((o) => o.mediaType === 'video');
      const item: HistoryItem = {
        id: promptId,
        promptId,
        serverId: target.id,
        serverName: target.name,
        mode: 'builtin',
        templateId: hasVideo ? 'txt2vid' : 'txt2img',
        workflowId: null,
        workflowName: '家裡 PC 同步作品',
        mediaType: hasVideo ? 'video' : 'image',
        prompt: promptText || '(家裡 PC 端生成)',
        params: null,
        customValues: null,
        resolvedSeed,
        status: 'completed',
        favorite: false,
        outputs,
        createdAt: new Date().toISOString(),
      };
      addLocalHistoryItem(item);
      existingIds.add(promptId);
      added++;
    }

    return { added, items: getLocalHistory() };
  },

  scanLanForComfy: async (
    subnetPrefix: string,
    port = 8188,
    onProgress?: (scanned: number, total: number, found: DiscoveredHost[]) => void
  ): Promise<DiscoveredHost[]> => {
    const cleanSubnet = subnetPrefix.trim().replace(/\.+$/, '');
    const ips = Array.from({ length: 254 }, (_, i) => `${cleanSubnet}.${i + 1}`);
    const found: DiscoveredHost[] = [];
    const batchSize = 24;
    let scanned = 0;

    for (let i = 0; i < ips.length; i += batchSize) {
      const batch = ips.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (ip) => {
          const url = `http://${ip}:${port}`;
          const start = Date.now();
          try {
            const res = await fetchWithTimeout(`${url}/system_stats`, {}, 900);
            if (res.ok) {
              const data = await res.json();
              const device = data.devices?.[0];
              found.push({
                url,
                ip,
                latencyMs: Date.now() - start,
                comfyuiVersion: data.system?.comfyui_version || 'ComfyUI',
                gpuName: device?.name || 'GPU',
                vramTotalGb: device?.vram_total ? Number((device.vram_total / 1024 ** 3).toFixed(1)) : null,
              });
            }
          } catch {
            // host unreachable or not ComfyUI
          }
        })
      );
      scanned += batch.length;
      onProgress?.(scanned, ips.length, [...found]);
    }
    return found;
  },
};
