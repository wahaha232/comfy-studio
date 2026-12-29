import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEMO_ASSETS_DIR, UPLOADS_CACHE_DIR } from './store.js';

export function buildAuthHeaders(server) {
  const headers = {};
  if (!server) return headers;

  const token = (server.authToken || '').trim();
  if (server.authType === 'bearer' && token) {
    headers['Authorization'] = `Bearer ${token}`;
  } else if (server.authType === 'basic' && token) {
    const encoded = token.includes(':') ? Buffer.from(token).toString('base64') : token;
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

export function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export function toWebSocketUrl(baseUrl, clientId) {
  const clean = normalizeBaseUrl(baseUrl);
  // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- 家用區網的 ComfyUI 只有 http/ws；https 主機會用 wss
  const wsBase = clean.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  return `${wsBase}/ws?clientId=${encodeURIComponent(clientId)}`;
}

function extractComboList(objectInfo, nodeNames, inputName) {
  for (const nodeName of nodeNames) {
    const node = objectInfo?.[nodeName];
    const spec = node?.input?.required?.[inputName] || node?.input?.optional?.[inputName];
    if (!spec) continue;
    if (Array.isArray(spec[0])) return spec[0];
    if (spec[0] === 'COMBO' && Array.isArray(spec[1]?.options)) return spec[1].options;
  }
  return [];
}

export const DEMO_MODELS = {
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
  vaes: [
    'sdxl_vae.safetensors',
    'ae.safetensors',
    'wan_2.1_vae.safetensors',
  ],
  clips: [
    'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
    't5xxl_fp8_e4m3fn.safetensors',
    'clip_l.safetensors',
  ],
  samplers: [
    'euler',
    'euler_ancestral',
    'dpmpp_2m',
    'dpmpp_2m_sde',
    'dpmpp_3m_sde',
    'uni_pc',
    'lcm',
  ],
  schedulers: [
    'normal',
    'karras',
    'exponential',
    'sgm_uniform',
    'simple',
    'beta',
  ],
  controlnets: ['controlnet-canny-sdxl-1.0.safetensors', 'controlnet-depth-sdxl-1.0.safetensors'],
  upscaleModels: ['4x-UltraSharp.pth', 'RealESRGAN_x4plus.pth'],
};

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function testConnection(server) {
  if (server.isDemo) {
    return {
      ok: true,
      latencyMs: 12,
      comfyuiVersion: '0.3.26 (Demo Simulator)',
      gpuName: 'NVIDIA GeForce RTX 4090 (模擬)',
      vramTotalGb: 24.0,
    };
  }

  const base = normalizeBaseUrl(server.url);
  const start = Date.now();
  try {
    const res = await fetchWithTimeout(`${base}/system_stats`, {
      headers: buildAuthHeaders(server),
    }, 6000);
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
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err.name === 'AbortError' ? '連線逾時 (6秒)，請確認家裡 ComfyUI 已啟動且網路可達' : err.message,
    };
  }
}

export async function getSystemStats(server, activeDemoJobs = 0) {
  if (server.isDemo) {
    const baseUsed = activeDemoJobs > 0 ? 15.8 : 4.2;
    const jitter = (Math.sin(Date.now() / 3000) * 0.35);
    const usedGb = Number((baseUsed + jitter).toFixed(2));
    const totalGb = 24.0;
    return {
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

  const base = normalizeBaseUrl(server.url);
  const headers = buildAuthHeaders(server);
  try {
    const [statsRes, queueRes] = await Promise.all([
      fetchWithTimeout(`${base}/system_stats`, { headers }, 6000),
      fetchWithTimeout(`${base}/queue`, { headers }, 6000).catch(() => null),
    ]);

    if (!statsRes.ok) {
      return { online: false, error: `HTTP ${statsRes.status}` };
    }

    const stats = await statsRes.json();
    const queue = queueRes && queueRes.ok ? await queueRes.json() : { queue_running: [], queue_pending: [] };

    const devices = (stats.devices || []).map((d) => {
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
  } catch (err) {
    return {
      online: false,
      isDemo: false,
      error: err.name === 'AbortError' ? '連線逾時' : err.message,
    };
  }
}

export async function getModels(server) {
  if (server.isDemo) {
    return { online: true, isDemo: true, ...DEMO_MODELS };
  }

  const base = normalizeBaseUrl(server.url);
  const headers = buildAuthHeaders(server);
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
}

export async function uploadMediaToComfy(server, file) {
  const safeExt = path.extname(file.originalname || '.png') || '.png';
  const uniqueName = `studio_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${safeExt}`;

  if (server.isDemo) {
    const dest = path.join(UPLOADS_CACHE_DIR, uniqueName);
    fs.writeFileSync(dest, file.buffer);
    return {
      name: uniqueName,
      subfolder: '',
      type: 'input',
      previewUrl: `/api/comfy/view?serverId=${encodeURIComponent(server.id)}&filename=${encodeURIComponent(uniqueName)}&type=input`,
    };
  }

  const base = normalizeBaseUrl(server.url);
  const headers = buildAuthHeaders(server);
  const formData = new FormData();
  const blob = new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' });
  formData.append('image', blob, uniqueName);
  formData.append('type', 'input');
  formData.append('overwrite', 'true');

  const res = await fetchWithTimeout(`${base}/upload/image`, {
    method: 'POST',
    headers,
    body: formData,
  }, 30000);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`上傳圖片至 ComfyUI 失敗 (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }

  const data = await res.json();
  return {
    name: data.name || uniqueName,
    subfolder: data.subfolder || '',
    type: data.type || 'input',
    previewUrl: `/api/comfy/view?serverId=${encodeURIComponent(server.id)}&filename=${encodeURIComponent(data.name || uniqueName)}&subfolder=${encodeURIComponent(data.subfolder || '')}&type=${encodeURIComponent(data.type || 'input')}`,
  };
}

export async function queuePromptOnComfy(server, promptGraph, clientId) {
  const base = normalizeBaseUrl(server.url);
  const headers = {
    'Content-Type': 'application/json',
    ...buildAuthHeaders(server),
  };

  const res = await fetchWithTimeout(`${base}/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ prompt: promptGraph, client_id: clientId }),
  }, 15000);

  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    // ignore parse error
  }

  if (!res.ok) {
    const nodeErrs = json.node_errors ? JSON.stringify(json.node_errors).slice(0, 300) : '';
    const errMsg = json.error?.message || json.error || text.slice(0, 250) || `HTTP ${res.status}`;
    throw new Error(`ComfyUI 拒絕了工作流：${errMsg}${nodeErrs ? ` (${nodeErrs})` : ''}`);
  }

  return json; // { prompt_id, number, node_errors }
}

async function postComfy(server, route, body) {
  const res = await fetchWithTimeout(`${normalizeBaseUrl(server.url)}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...buildAuthHeaders(server) },
    body: JSON.stringify(body),
  }, 6000);
  if (!res.ok) throw new Error(`ComfyUI 拒絕了要求 (HTTP ${res.status})`);
}

export async function fetchQueue(server) {
  const res = await fetchWithTimeout(`${normalizeBaseUrl(server.url)}/queue`, {
    headers: buildAuthHeaders(server),
  }, 6000);
  if (!res.ok) throw new Error(`無法讀取佇列 (HTTP ${res.status})`);
  const data = await res.json();
  return { running: data.queue_running || [], pending: data.queue_pending || [] };
}

export const hasPrompt = (queue, promptId) => queue.some((entry) => entry?.[1] === promptId);

/** 只取消指定的任務，不影響主機上其他人或其他裝置的任務 */
export async function cancelComfyJob(server, promptId) {
  const queue = await fetchQueue(server);
  if (hasPrompt(queue.pending, promptId)) return postComfy(server, '/queue', { delete: [promptId] });
  if (hasPrompt(queue.running, promptId)) return postComfy(server, '/interrupt', { prompt_id: promptId });
}

export async function clearComfyQueue(server) {
  await postComfy(server, '/queue', { clear: true });
}

export async function fetchComfyPromptHistory(server, promptId) {
  if (server.isDemo) return null;
  const base = normalizeBaseUrl(server.url);
  const res = await fetchWithTimeout(`${base}/history/${encodeURIComponent(promptId)}`, {
    headers: buildAuthHeaders(server),
  }, 8000);
  if (!res.ok) throw new Error(`無法讀取任務紀錄 (HTTP ${res.status})`);
  const data = await res.json();
  return data?.[promptId] || null;
}

export function extractOutputsFromComfyNodeOutput(nodeOutput = {}) {
  const results = [];
  const buckets = [
    { key: 'videos', defaultType: 'video' },
    { key: 'gifs', defaultType: 'video' },
    { key: 'images', defaultType: 'image' },
  ];

  for (const { key, defaultType } of buckets) {
    const arr = nodeOutput[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (!item?.filename) continue;
      const ext = path.extname(item.filename).toLowerCase();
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
export function jobOutcome(entry) {
  const all = Object.values(entry?.outputs || {}).flatMap((out) => extractOutputsFromComfyNodeOutput(out));
  // PreviewImage 的 temp 檔在 ComfyUI 重啟後就消失，有正式輸出時不收
  const saved = all.filter((o) => o.type === 'output');
  const outputs = saved.length > 0 ? saved : all;
  if (entry?.status?.status_str !== 'error') return { status: 'completed', outputs };

  const messages = entry.status.messages || [];
  if (messages.some(([type]) => type === 'execution_interrupted')) return { status: 'cancelled', outputs };
  const detail = messages.find(([type]) => type === 'execution_error')?.[1];
  return { status: 'error', outputs, error: detail?.exception_message || 'ComfyUI 執行時發生錯誤' };
}

export function getDemoAssetPath(filename, type = 'output') {
  const safeName = path.basename(String(filename || ''));
  if (type === 'input') {
    const uploaded = path.join(UPLOADS_CACHE_DIR, safeName);
    if (fs.existsSync(uploaded)) return uploaded;
  }
  const demoFile = path.join(DEMO_ASSETS_DIR, safeName);
  if (fs.existsSync(demoFile)) return demoFile;
  return path.join(DEMO_ASSETS_DIR, 'demo_taipei.jpg');
}

export function guessContentType(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
  };
  return map[ext] || 'application/octet-stream';
}
