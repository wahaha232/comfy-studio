import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import {
  DEMO_ASSETS_DIR,
  getHistory,
  getServerById,
  updateHistoryItem,
} from './store.js';
import {
  buildAuthHeaders,
  fetchComfyPromptHistory,
  fetchQueue,
  hasPrompt,
  jobOutcome,
  toWebSocketUrl,
} from './comfyClient.js';
import { isRequestAuthenticated } from './auth.js';

const isUnfinished = (item) => item.status === 'queued' || item.status === 'running';

export class ComfyWsBridge {
  constructor(httpServer) {
    this.wss = new WebSocketServer({ noServer: true });
    this.clients = new Set(); // { ws, serverId }
    this.upstreams = new Map(); // serverId -> { ws, clientId, reconnectTimer, connected, url }
    this.demoJobs = new Map(); // promptId -> { cancelled, timer }

    // 補上 WebSocket 斷線或後端重啟期間錯過的結果
    setInterval(() => this.reconcileJobs(), 8000).unref();

    httpServer.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/ws/comfy') {
        socket.destroy();
        return;
      }
      if (!isRequestAuthenticated(req)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        const serverId = url.searchParams.get('serverId') || '';
        this.handleClientConnection(ws, serverId);
      });
    });
  }

  getActiveDemoJobCount() {
    return this.demoJobs.size;
  }

  getOrCreateClientId(serverId) {
    const existing = this.upstreams.get(serverId);
    if (existing?.clientId) return existing.clientId;
    const clientId = `comfystudio_${crypto.randomBytes(6).toString('hex')}`;
    this.ensureUpstream(serverId, clientId);
    return clientId;
  }

  handleClientConnection(ws, initialServerId) {
    const server = getServerById(initialServerId);
    const client = { ws, serverId: server.id };
    this.clients.add(client);

    this.ensureUpstream(server.id);
    this.sendToClient(ws, {
      type: 'bridge_status',
      serverId: server.id,
      connected: server.isDemo ? true : Boolean(this.upstreams.get(server.id)?.connected),
      isDemo: Boolean(server.isDemo),
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'switch_server' && msg.serverId) {
          const nextServer = getServerById(msg.serverId);
          client.serverId = nextServer.id;
          this.ensureUpstream(nextServer.id);
          this.sendToClient(ws, {
            type: 'bridge_status',
            serverId: nextServer.id,
            connected: nextServer.isDemo ? true : Boolean(this.upstreams.get(nextServer.id)?.connected),
            isDemo: Boolean(nextServer.isDemo),
          });
        }
      } catch {
        // Ignore malformed messages
      }
    });

    ws.on('close', () => {
      this.clients.delete(client);
    });
  }

  sendToClient(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  broadcast(serverId, payload) {
    const serialized = JSON.stringify({ ...payload, serverId });
    for (const client of this.clients) {
      if (client.serverId === serverId && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(serialized);
      }
    }
  }

  resetUpstream(serverId) {
    const entry = this.upstreams.get(serverId);
    if (entry) {
      if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
      try {
        entry.ws?.terminate();
      } catch {
        // ignore
      }
      this.upstreams.delete(serverId);
    }
    this.ensureUpstream(serverId);
  }

  ensureUpstream(serverId, forcedClientId = null) {
    const server = getServerById(serverId);
    if (!server || server.isDemo) return;

    const existing = this.upstreams.get(server.id);
    if (existing && (existing.ws?.readyState === WebSocket.OPEN || existing.ws?.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const clientId = forcedClientId || existing?.clientId || `comfystudio_${crypto.randomBytes(6).toString('hex')}`;
    const wsUrl = toWebSocketUrl(server.url, clientId);
    const entry = {
      ws: null,
      clientId,
      reconnectTimer: null,
      connected: false,
      url: wsUrl,
      backoffMs: existing?.backoffMs || 2000,
    };
    this.upstreams.set(server.id, entry);

    let upstream;
    try {
      upstream = new WebSocket(wsUrl, {
        headers: buildAuthHeaders(server),
        handshakeTimeout: 6000,
      });
    } catch (err) {
      this.scheduleReconnect(server.id, entry);
      return;
    }

    entry.ws = upstream;

    upstream.on('open', () => {
      entry.connected = true;
      entry.backoffMs = 2000;
      this.broadcast(server.id, { type: 'bridge_status', connected: true, isDemo: false });
    });

    upstream.on('message', (data, isBinary) => {
      if (isBinary) {
        this.handleBinaryPreview(server.id, data);
        return;
      }
      try {
        const msg = JSON.parse(data.toString());
        this.handleComfyEvent(server, msg);
      } catch {
        // ignore non-json
      }
    });

    upstream.on('close', () => {
      if (this.upstreams.get(server.id) !== entry) return; // 已被 resetUpstream 換掉
      entry.connected = false;
      this.broadcast(server.id, { type: 'bridge_status', connected: false, isDemo: false });
      this.scheduleReconnect(server.id, entry);
    });

    upstream.on('error', () => {
      entry.connected = false;
    });
  }

  scheduleReconnect(serverId, entry) {
    const hasWatchers = Array.from(this.clients).some((c) => c.serverId === serverId);
    if (!hasWatchers) {
      this.upstreams.delete(serverId);
      return;
    }
    if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
    const delay = Math.min(entry.backoffMs, 15000);
    entry.backoffMs = Math.min(entry.backoffMs * 1.5, 15000);
    entry.reconnectTimer = setTimeout(() => {
      this.ensureUpstream(serverId, entry.clientId);
    }, delay);
  }

  handleBinaryPreview(serverId, buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length <= 8) return;
    const eventType = buffer.readUInt32BE(0);
    if (eventType !== 1) return; // 1 = PREVIEW_IMAGE
    const formatCode = buffer.readUInt32BE(4);
    const mime = formatCode === 2 ? 'image/png' : 'image/jpeg';
    const imageBytes = buffer.subarray(8);
    const dataUrl = `data:${mime};base64,${imageBytes.toString('base64')}`;
    this.broadcast(serverId, { type: 'preview', dataUrl });
  }

  /** 任務結束的唯一出口：WebSocket 與輪詢都可能先發現，只有第一個會更新紀錄並通知 */
  settleJob(serverId, promptId, outcome) {
    const item = getHistory().find((h) => h.promptId === promptId);
    if (!item || !isUnfinished(item)) return;
    const historyItem = updateHistoryItem(promptId, outcome);
    if (outcome.status === 'completed') {
      this.broadcast(serverId, { type: 'job_completed', promptId, outputs: outcome.outputs, historyItem });
    } else if (outcome.status === 'error') {
      this.broadcast(serverId, { type: 'job_error', promptId, message: outcome.error });
    } else {
      this.broadcast(serverId, { type: 'job_cancelled', promptId });
    }
  }

  async reconcileJobs() {
    const unfinished = getHistory().filter(isUnfinished);
    const gone = {
      status: 'cancelled',
      outputs: [],
      error: '主機佇列與紀錄中已無此任務（已取消，或 ComfyUI 已重新啟動）',
    };
    for (const serverId of new Set(unfinished.map((h) => h.serverId))) {
      const server = getServerById(serverId);
      try {
        const queue = server.isDemo ? null : await fetchQueue(server);
        for (const { promptId, status } of unfinished.filter((h) => h.serverId === serverId)) {
          if (server.isDemo) {
            if (!this.demoJobs.has(promptId)) this.settleJob(serverId, promptId, gone);
          } else if (hasPrompt(queue.running, promptId)) {
            if (status !== 'running') updateHistoryItem(promptId, { status: 'running' });
          } else if (!hasPrompt(queue.pending, promptId)) {
            const entry = await fetchComfyPromptHistory(server, promptId);
            this.settleJob(serverId, promptId, entry ? jobOutcome(entry) : gone);
          }
        }
      } catch {
        // 主機暫時連不上，下一輪再試
      }
    }
  }

  async handleComfyEvent(server, msg) {
    const { type, data } = msg || {};

    if (type === 'status') {
      const queueRemaining = data?.status?.exec_info?.queue_remaining ?? 0;
      this.broadcast(server.id, { type: 'queue_status', queueRemaining });
      return;
    }

    if (type === 'execution_start') {
      const promptId = data?.prompt_id;
      if (promptId) {
        updateHistoryItem(promptId, { status: 'running' });
      }
      this.broadcast(server.id, { type: 'execution_start', promptId });
      return;
    }

    if (type === 'executing') {
      const promptId = data?.prompt_id;
      const nodeId = data?.node;
      if (nodeId === null && promptId) {
        const entry = await fetchComfyPromptHistory(server, promptId).catch(() => null);
        if (entry) this.settleJob(server.id, promptId, jobOutcome(entry));
      } else {
        this.broadcast(server.id, { type: 'executing', promptId, nodeId });
      }
      return;
    }

    if (type === 'progress') {
      this.broadcast(server.id, {
        type: 'progress',
        promptId: data?.prompt_id,
        nodeId: data?.node,
        value: data?.value ?? 0,
        max: data?.max ?? 1,
      });
      return;
    }

    if (type === 'execution_error') {
      this.settleJob(server.id, data?.prompt_id, {
        status: 'error',
        outputs: [],
        error: data?.exception_message || 'ComfyUI 執行時發生錯誤',
      });
      return;
    }

    if (type === 'execution_interrupted') {
      this.settleJob(server.id, data?.prompt_id, { status: 'cancelled', outputs: [] });
    }
  }

  /**
   * Simulate a realistic ComfyUI generation on the built-in Demo GPU server.
   */
  runDemoGeneration({ serverId, promptId, mediaType, prompt, steps = 20 }) {
    const jobState = { cancelled: false, timers: [] };
    this.demoJobs.set(promptId, jobState);

    const isVideo = mediaType === 'video';
    const totalSteps = Math.max(8, Math.min(24, Number(steps) || 16));
    const lowerPrompt = String(prompt || '').toLowerCase();

    // Pick matching realistic asset
    let chosenAsset = 'demo_taipei.jpg';
    if (isVideo) {
      const hasDemoMp4 = fs.existsSync(path.join(DEMO_ASSETS_DIR, 'demo_taipei.mp4'));
      const hasDemoWebp = fs.existsSync(path.join(DEMO_ASSETS_DIR, 'demo_taipei.webp'));
      const hasDemoGif = fs.existsSync(path.join(DEMO_ASSETS_DIR, 'demo_taipei.gif'));
      if (hasDemoMp4) chosenAsset = 'demo_taipei.mp4';
      else if (hasDemoWebp) chosenAsset = 'demo_taipei.webp';
      else if (hasDemoGif) chosenAsset = 'demo_taipei.gif';
      else chosenAsset = 'demo_taipei.jpg';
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

    const previewImgFile = chosenAsset.startsWith('demo_atelier') ? 'demo_atelier.jpg' : 'demo_taipei.jpg';
    let previewDataUrl = null;
    try {
      const buf = fs.readFileSync(path.join(DEMO_ASSETS_DIR, previewImgFile));
      previewDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
    } catch {
      // ignore
    }

    const schedule = (ms, fn) => {
      const t = setTimeout(() => {
        if (!jobState.cancelled) fn();
      }, ms);
      jobState.timers.push(t);
    };

    this.broadcast(serverId, { type: 'queue_status', queueRemaining: this.demoJobs.size });
    schedule(180, () => {
      updateHistoryItem(promptId, { status: 'running' });
      this.broadcast(serverId, { type: 'execution_start', promptId });
      this.broadcast(serverId, {
        type: 'executing',
        promptId,
        nodeId: '4',
        nodeLabel: isVideo ? '載入影片模型 (UNETLoader)' : '載入主模型 (CheckpointLoader)',
      });
    });

    schedule(600, () => {
      this.broadcast(serverId, {
        type: 'executing',
        promptId,
        nodeId: '6',
        nodeLabel: '編碼提示詞 (CLIPTextEncode)',
      });
    });

    schedule(950, () => {
      this.broadcast(serverId, {
        type: 'executing',
        promptId,
        nodeId: '3',
        nodeLabel: isVideo ? '影片去噪採樣 (KSampler · Video)' : '影像採樣 (KSampler)',
      });
    });

    const stepInterval = isVideo ? 210 : 150;
    for (let s = 1; s <= totalSteps; s++) {
      schedule(1050 + s * stepInterval, () => {
        this.broadcast(serverId, {
          type: 'progress',
          promptId,
          nodeId: '3',
          value: s,
          max: totalSteps,
        });
        if (previewDataUrl && (s === Math.ceil(totalSteps * 0.45) || s === Math.ceil(totalSteps * 0.8))) {
          this.broadcast(serverId, { type: 'preview', dataUrl: previewDataUrl });
        }
      });
    }

    const decodeAt = 1050 + (totalSteps + 1) * stepInterval;
    schedule(decodeAt, () => {
      this.broadcast(serverId, {
        type: 'executing',
        promptId,
        nodeId: '8',
        nodeLabel: isVideo ? 'VAE 影格解碼 & MP4 封裝 (VHS_VideoCombine)' : 'VAE 高畫質解碼 (VAEDecode)',
      });
    });

    schedule(decodeAt + 550, () => {
      this.demoJobs.delete(promptId);
      const ext = path.extname(chosenAsset).toLowerCase();
      const outputs = [
        {
          filename: chosenAsset,
          subfolder: '',
          type: 'output',
          format: isVideo ? 'video/mp4' : 'image/jpeg',
          mediaType: isVideo ? 'video' : 'image',
          isVideoTag: ['.mp4', '.webm', '.mov'].includes(ext),
        },
      ];
      const updated = updateHistoryItem(promptId, { status: 'completed', outputs });
      this.broadcast(serverId, {
        type: 'job_completed',
        promptId,
        outputs,
        historyItem: updated,
      });
      this.broadcast(serverId, { type: 'queue_status', queueRemaining: this.demoJobs.size });
    });
  }

  interruptDemoJobs(serverId) {
    for (const [promptId, job] of this.demoJobs.entries()) {
      job.cancelled = true;
      for (const t of job.timers) clearTimeout(t);
      this.demoJobs.delete(promptId);
      updateHistoryItem(promptId, { status: 'cancelled' });
      this.broadcast(serverId, { type: 'job_cancelled', promptId });
    }
    this.broadcast(serverId, { type: 'queue_status', queueRemaining: 0 });
  }
}
