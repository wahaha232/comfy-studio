import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';

import {
  addHistoryItem,
  deleteHistoryItem,
  getCustomWorkflows,
  getHistory,
  getServerById,
  getServers,
  sanitizeServerForClient,
  saveCustomWorkflows,
  saveServers,
  updateHistoryItem,
} from './store.js';
import {
  clearSessionCookie,
  createSessionToken,
  isAuthEnabled,
  isEnvPasswordLocked,
  isRequestAuthenticated,
  requireAuth,
  setAppPassword,
  setSessionCookie,
  verifyPassword,
} from './auth.js';
import {
  BUILTIN_TEMPLATES,
  compileBuiltinTemplate,
  compileCustomWorkflow,
  parseComfyApiWorkflow,
} from './workflowEngine.js';
import {
  buildAuthHeaders,
  clearComfyQueue,
  getDemoAssetPath,
  getModels,
  getSystemStats,
  guessContentType,
  interruptComfy,
  normalizeBaseUrl,
  queuePromptOnComfy,
  testConnection,
  uploadMediaToComfy,
} from './comfyClient.js';
import { ComfyWsBridge } from './wsBridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3001);
const CLIENT_DIST = path.resolve(__dirname, '../../client/dist');

const app = express();
const server = http.createServer(app);
const wsBridge = new ComfyWsBridge(server);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB max upload
});

app.use(cookieParser());
app.use(express.json({ limit: '15mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// ========================
// Auth endpoints
// ========================
app.get('/api/auth/status', (req, res) => {
  res.json({
    enabled: isAuthEnabled(),
    authenticated: isRequestAuthenticated(req),
    envLocked: isEnvPasswordLocked(),
  });
});

app.post('/api/auth/login', (req, res) => {
  const { password } = req.body || {};
  if (!isAuthEnabled()) {
    return res.json({ ok: true, authenticated: true });
  }
  if (!verifyPassword(password)) {
    return res.status(401).json({ error: '存取密碼不正確' });
  }
  setSessionCookie(res, createSessionToken());
  return res.json({ ok: true, authenticated: true });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.post('/api/auth/password', requireAuth, (req, res) => {
  try {
    const { password } = req.body || {};
    const result = setAppPassword(password || '');
    if (result.enabled) {
      setSessionCookie(res, createSessionToken());
    } else {
      clearSessionCookie(res);
    }
    res.json({ ok: true, enabled: result.enabled });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Everything below requires auth when password lock is enabled
app.use('/api', requireAuth);

// ========================
// Servers CRUD
// ========================
app.get('/api/servers', (_req, res) => {
  const servers = getServers().map(sanitizeServerForClient);
  res.json({ servers });
});

app.post('/api/servers', (req, res) => {
  const { name, url, authType = 'none', authHeaderName = '', authToken = '', extraHeaders = {}, notes = '', isDefault = false } = req.body || {};
  if (!name?.trim() || !url?.trim()) {
    return res.status(400).json({ error: '請填寫主機名稱與 ComfyUI 網址' });
  }
  const cleanUrl = normalizeBaseUrl(url);
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return res.status(400).json({ error: '網址請以 http:// 或 https:// 開頭' });
  }

  const servers = getServers();
  if (isDefault) {
    servers.forEach((s) => { s.isDefault = false; });
  }

  const newServer = {
    id: `srv_${crypto.randomBytes(4).toString('hex')}`,
    name: name.trim(),
    url: cleanUrl,
    authType,
    authHeaderName: String(authHeaderName || '').trim(),
    authToken: String(authToken || '').trim(),
    extraHeaders: typeof extraHeaders === 'object' && extraHeaders !== null ? extraHeaders : {},
    isDemo: false,
    isDefault: Boolean(isDefault),
    notes: String(notes || '').trim(),
    createdAt: new Date().toISOString(),
  };

  servers.unshift(newServer);
  saveServers(servers);
  res.status(201).json({ server: sanitizeServerForClient(newServer), servers: servers.map(sanitizeServerForClient) });
});

app.put('/api/servers/:id', (req, res) => {
  const servers = getServers();
  const idx = servers.findIndex((s) => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: '找不到該主機設定' });

  const existing = servers[idx];
  const { name, url, authType, authHeaderName, authToken, extraHeaders, notes, isDefault } = req.body || {};

  if (isDefault) {
    servers.forEach((s) => { s.isDefault = false; });
  }

  const nextUrl = existing.isDemo ? existing.url : normalizeBaseUrl(url ?? existing.url);
  if (!existing.isDemo && !/^https?:\/\//i.test(nextUrl)) {
    return res.status(400).json({ error: '網址請以 http:// 或 https:// 開頭' });
  }

  const updated = {
    ...existing,
    name: name !== undefined ? String(name).trim() || existing.name : existing.name,
    url: nextUrl,
    authType: authType ?? existing.authType,
    authHeaderName: authHeaderName !== undefined ? String(authHeaderName).trim() : existing.authHeaderName,
    authToken: authToken !== undefined && authToken !== '••••••••' ? String(authToken).trim() : existing.authToken,
    extraHeaders: extraHeaders !== undefined ? extraHeaders : existing.extraHeaders,
    notes: notes !== undefined ? String(notes).trim() : existing.notes,
    isDefault: isDefault !== undefined ? Boolean(isDefault) : existing.isDefault,
  };

  servers[idx] = updated;
  saveServers(servers);
  wsBridge.resetUpstream(updated.id);

  res.json({ server: sanitizeServerForClient(updated), servers: servers.map(sanitizeServerForClient) });
});

app.delete('/api/servers/:id', (req, res) => {
  const servers = getServers();
  const target = servers.find((s) => s.id === req.params.id);
  if (!target) return res.status(404).json({ error: '找不到該主機' });
  if (servers.length <= 1) {
    return res.status(400).json({ error: '至少須保留一組主機設定' });
  }

  const next = servers.filter((s) => s.id !== req.params.id);
  if (target.isDefault && next.length > 0) {
    next[0].isDefault = true;
  }
  saveServers(next);
  res.json({ ok: true, servers: next.map(sanitizeServerForClient) });
});

// ========================
// ComfyUI Proxy endpoints
// ========================
app.post('/api/comfy/test', async (req, res) => {
  const { serverId, url, authType, authHeaderName, authToken, extraHeaders } = req.body || {};
  let target;
  if (url) {
    target = { url, authType, authHeaderName, authToken, extraHeaders, isDemo: false };
  } else {
    target = getServerById(serverId);
  }
  const result = await testConnection(target);
  res.json(result);
});

app.get('/api/comfy/system_stats', async (req, res) => {
  const target = getServerById(req.query.serverId);
  const stats = await getSystemStats(target, wsBridge.getActiveDemoJobCount());
  res.json({ serverId: target.id, serverName: target.name, ...stats });
});

app.get('/api/comfy/models', async (req, res) => {
  const target = getServerById(req.query.serverId);
  try {
    const models = await getModels(target);
    res.json({ serverId: target.id, ...models });
  } catch (err) {
    res.status(502).json({ online: false, error: err.message });
  }
});

app.post('/api/comfy/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: '請選擇要上傳的圖片或影片檔案' });
    }
    const target = getServerById(req.query.serverId || req.body?.serverId);
    const uploaded = await uploadMediaToComfy(target, req.file);
    res.json(uploaded);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post('/api/comfy/prompt', async (req, res) => {
  try {
    const {
      serverId,
      mode = 'builtin', // 'builtin' | 'custom'
      templateId = 'txt2img',
      workflowId,
      params = {},
      customValues = {},
    } = req.body || {};

    const target = getServerById(serverId);
    let compiled;
    let workflowName = '';
    let promptSummary = '';

    if (mode === 'custom') {
      const workflows = getCustomWorkflows();
      const wf = workflows.find((w) => w.id === workflowId);
      if (!wf) return res.status(404).json({ error: '找不到指定的自訂 Workflow' });
      compiled = compileCustomWorkflow(wf, customValues);
      workflowName = wf.name;
      const posField = wf.fields?.find((f) => f.role === 'positive_prompt' || f.type === 'textarea');
      promptSummary = posField ? String(customValues[posField.id] ?? posField.defaultValue ?? '') : wf.name;
    } else {
      const tpl = BUILTIN_TEMPLATES.find((t) => t.id === templateId);
      if (!tpl) return res.status(400).json({ error: '不支援的內建模板' });
      if (!String(params.prompt || '').trim()) {
        return res.status(400).json({ error: '請先輸入提示詞 (Prompt)' });
      }
      compiled = compileBuiltinTemplate(templateId, params);
      workflowName = tpl.name;
      promptSummary = String(params.prompt || '').trim();
    }

    let promptId;
    if (target.isDemo) {
      promptId = `demo_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    } else {
      const clientId = wsBridge.getOrCreateClientId(target.id);
      const queued = await queuePromptOnComfy(target, compiled.promptGraph, clientId);
      promptId = queued.prompt_id;
    }

    const historyItem = {
      id: promptId,
      promptId,
      serverId: target.id,
      serverName: target.name,
      mode,
      templateId: mode === 'builtin' ? templateId : null,
      workflowId: mode === 'custom' ? workflowId : null,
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

    addHistoryItem(historyItem);

    if (target.isDemo) {
      wsBridge.runDemoGeneration({
        serverId: target.id,
        promptId,
        mediaType: compiled.mediaType,
        prompt: promptSummary,
        steps: params.steps || 18,
      });
    }

    res.json({
      ok: true,
      promptId,
      resolvedSeed: compiled.resolvedSeed,
      historyItem,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/comfy/interrupt', async (req, res) => {
  const target = getServerById(req.body?.serverId || req.query.serverId);
  if (target.isDemo) {
    wsBridge.interruptDemoJobs(target.id);
    return res.json({ ok: true });
  }
  try {
    const result = await interruptComfy(target);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post('/api/comfy/queue/clear', async (req, res) => {
  const target = getServerById(req.body?.serverId || req.query.serverId);
  if (target.isDemo) {
    wsBridge.interruptDemoJobs(target.id);
    return res.json({ ok: true });
  }
  try {
    const result = await clearComfyQueue(target);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Media proxy with Range support for smooth HTML5 video playback
app.get('/api/comfy/view', async (req, res) => {
  const { serverId, filename, subfolder = '', type = 'output', download } = req.query;
  if (!filename) return res.status(400).json({ error: '缺少 filename 參數' });

  const target = getServerById(serverId);
  const contentType = guessContentType(filename);

  if (download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(String(filename))}"`);
  }

  if (target.isDemo) {
    const filePath = getDemoAssetPath(filename, type);
    if (!fs.existsSync(filePath)) return res.status(404).end();
    const stat = fs.statSync(filePath);
    const range = req.headers.range;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');

    if (range) {
      const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
      const start = parseInt(startStr, 10) || 0;
      const end = endStr ? Math.min(parseInt(endStr, 10), stat.size - 1) : stat.size - 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Content-Length', end - start + 1);
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.setHeader('Content-Length', stat.size);
      fs.createReadStream(filePath).pipe(res);
    }
    return;
  }

  try {
    const base = normalizeBaseUrl(target.url);
    const qs = new URLSearchParams({
      filename: String(filename),
      subfolder: String(subfolder),
      type: String(type),
    });
    const headers = buildAuthHeaders(target);
    if (req.headers.range) headers['Range'] = req.headers.range;

    const upstream = await fetch(`${base}/view?${qs.toString()}`, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).send('無法從 ComfyUI 讀取檔案');
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || contentType);
    const acceptRanges = upstream.headers.get('accept-ranges');
    const contentRange = upstream.headers.get('content-range');
    const contentLength = upstream.headers.get('content-length');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (contentLength) res.setHeader('Content-Length', contentLength);
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const reader = upstream.body?.getReader();
    if (!reader) return res.end();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ error: `讀取媒體失敗: ${err.message}` });
    }
  }
});

// ========================
// Workflows (Built-in + Custom API JSON)
// ========================
app.get('/api/workflows', (_req, res) => {
  res.json({
    builtin: BUILTIN_TEMPLATES,
    custom: getCustomWorkflows(),
  });
});

app.post('/api/workflows/parse', (req, res) => {
  try {
    const { apiJson } = req.body || {};
    const parsed = typeof apiJson === 'string' ? JSON.parse(apiJson) : apiJson;
    const analysis = parseComfyApiWorkflow(parsed);
    res.json({ ok: true, ...analysis, apiJson: parsed });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workflows', (req, res) => {
  try {
    const { name, description = '', mediaType, apiJson, fields } = req.body || {};
    if (!name?.trim()) return res.status(400).json({ error: '請為這個工作流命名' });
    const parsedJson = typeof apiJson === 'string' ? JSON.parse(apiJson) : apiJson;
    const analysis = parseComfyApiWorkflow(parsedJson);

    const workflows = getCustomWorkflows();
    const newWf = {
      id: `wf_${crypto.randomBytes(4).toString('hex')}`,
      name: name.trim(),
      description: String(description || '').trim(),
      mediaType: mediaType || analysis.mediaType,
      nodeCount: analysis.nodeCount,
      fields: Array.isArray(fields) && fields.length > 0 ? fields : analysis.fields,
      apiJson: parsedJson,
      createdAt: new Date().toISOString(),
    };
    workflows.unshift(newWf);
    saveCustomWorkflows(workflows);
    res.status(201).json({ workflow: newWf, custom: workflows });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/workflows/:id', (req, res) => {
  const workflows = getCustomWorkflows();
  const idx = workflows.findIndex((w) => w.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: '找不到該工作流' });

  const { name, description, mediaType, fields } = req.body || {};
  workflows[idx] = {
    ...workflows[idx],
    name: name !== undefined ? String(name).trim() || workflows[idx].name : workflows[idx].name,
    description: description !== undefined ? String(description).trim() : workflows[idx].description,
    mediaType: mediaType || workflows[idx].mediaType,
    fields: Array.isArray(fields) ? fields : workflows[idx].fields,
    updatedAt: new Date().toISOString(),
  };
  saveCustomWorkflows(workflows);
  res.json({ workflow: workflows[idx], custom: workflows });
});

app.delete('/api/workflows/:id', (req, res) => {
  const workflows = getCustomWorkflows();
  const next = workflows.filter((w) => w.id !== req.params.id);
  saveCustomWorkflows(next);
  res.json({ ok: true, custom: next });
});

// ========================
// History & Gallery
// ========================
app.get('/api/history', (req, res) => {
  const { q = '', mediaType = 'all', favorite, serverId } = req.query;
  let items = getHistory();
  if (mediaType === 'image' || mediaType === 'video') {
    items = items.filter((item) => item.mediaType === mediaType);
  }
  if (favorite === 'true') {
    items = items.filter((item) => item.favorite);
  }
  if (serverId && serverId !== 'all') {
    items = items.filter((item) => item.serverId === serverId);
  }
  if (q && String(q).trim()) {
    const term = String(q).trim().toLowerCase();
    items = items.filter(
      (item) =>
        (item.prompt || '').toLowerCase().includes(term) ||
        (item.workflowName || '').toLowerCase().includes(term)
    );
  }
  res.json({ items });
});

app.patch('/api/history/:id', (req, res) => {
  const { favorite } = req.body || {};
  const updated = updateHistoryItem(req.params.id, { favorite: Boolean(favorite) });
  if (!updated) return res.status(404).json({ error: '找不到該歷史紀錄' });
  res.json({ item: updated });
});

app.delete('/api/history/:id', (req, res) => {
  const deleted = deleteHistoryItem(req.params.id);
  if (!deleted) return res.status(404).json({ error: '找不到該歷史紀錄' });
  res.json({ ok: true });
});

// ========================
// Serve built React SPA in production
// ========================
if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n✨ ComfyStudio server listening on http://0.0.0.0:${PORT}`);
  console.log(`   Data directory: ${process.env.DATA_DIR || path.resolve(__dirname, '../../data')}`);
});
