import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Aperture,
  Grid,
  Layers,
  Lock,
  Settings,
  Sparkles,
} from 'lucide-react';
import { api, applyColorScheme, getStoredColorScheme, isNativeApp, subscribeDirectRealtime, wsEndpoint } from './api';
import { ensureNotificationPermission, sendJobNotification } from './native/nativeFeatures';
import { StudioView } from './components/StudioView';
import { WorkflowsView } from './components/WorkflowsView';
import { GalleryView } from './components/GalleryView';
import { SettingsView } from './components/SettingsView';
import type {
  BuiltinParams,
  BuiltinTemplateId,
  ColorSchemePref,
  ComfyServer,
  CustomWorkflow,
  HistoryItem,
  LiveJobState,
  ModelCatalog,
  SystemStats,
  TabId,
} from './types';

const DEFAULT_PARAMS: BuiltinParams = {
  prompt: '',
  negativePrompt: 'low quality, blurry, watermark, distorted, deformed, bad anatomy',
  width: 1024,
  height: 1024,
  steps: 24,
  cfg: 7,
  samplerName: 'euler',
  scheduler: 'normal',
  seed: 42,
  randomizeSeed: true,
  batchSize: 1,
  denoise: 0.65,
  checkpoint: 'juggernautXL_v9Rdphoto2Lightning.safetensors',
  lora: 'none',
  loraStrength: 0.8,
  vae: 'auto',
  unet: 'wan2.1_t2v_1.3B_fp16.safetensors',
  clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  videoVae: 'wan_2.1_vae.safetensors',
  frames: 49,
  fps: 16,
  inputImage: '',
  inputImagePreviewUrl: '',
};

const EMPTY_JOB: LiveJobState = {
  active: false,
  promptId: null,
  statusText: '',
  nodeLabel: '',
  step: 0,
  maxStep: 0,
  previewDataUrl: null,
  error: null,
};

const TAB_TITLES: Record<TabId, string> = {
  studio: '創作工作室',
  workflows: 'Workflow 工作流',
  gallery: '作品集與歷史',
  settings: '家裡主機與設定',
};

export default function App() {
  const [authStatus, setAuthStatus] = useState<{ enabled: boolean; authenticated: boolean; envLocked: boolean } | null>(null);
  const [loginPass, setLoginPass] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [tab, setTab] = useState<TabId>('studio');
  const [colorScheme, setColorScheme] = useState<ColorSchemePref>(() => getStoredColorScheme());

  const [servers, setServers] = useState<ComfyServer[]>([]);
  const [activeServerId, setActiveServerId] = useState<string>('');
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [models, setModels] = useState<ModelCatalog | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [customWorkflows, setCustomWorkflows] = useState<CustomWorkflow[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);

  // Studio composer state
  const [mode, setMode] = useState<'builtin' | 'custom'>('builtin');
  const [templateId, setTemplateId] = useState<BuiltinTemplateId>('txt2img');
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>('');
  const [params, setParams] = useState<BuiltinParams>(DEFAULT_PARAMS);
  const [customValues, setCustomValues] = useState<Record<string, any>>({});

  // Live WebSocket state
  const [wsConnected, setWsConnected] = useState(false);
  const [queueRemaining, setQueueRemaining] = useState(0);
  const [liveJob, setLiveJob] = useState<LiveJobState>(EMPTY_JOB);
  const [latestResult, setLatestResult] = useState<HistoryItem | null>(null);

  // Toast
  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeServerIdRef = useRef('');
  activeServerIdRef.current = activeServerId;

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  // Keep color scheme synced across tabs
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme') {
        const next = getStoredColorScheme();
        setColorScheme(next);
        applyColorScheme(next);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const handleColorSchemeChange = (pref: ColorSchemePref) => {
    setColorScheme(pref);
    applyColorScheme(pref);
  };

  const loadAuthStatus = useCallback(async () => {
    try {
      const status = await api.authStatus();
      setAuthStatus(status);
    } catch {
      setAuthStatus({ enabled: false, authenticated: true, envLocked: false });
    }
  }, []);

  useEffect(() => {
    loadAuthStatus();
  }, [loadAuthStatus]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await api.getHistory();
      setHistory(res.items);
    } catch {
      // ignore
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const [srvRes, wfRes, histRes] = await Promise.all([
        api.getServers(),
        api.getWorkflows(),
        api.getHistory(),
      ]);
      setServers(srvRes.servers);
      setCustomWorkflows(wfRes.custom);
      setHistory(histRes.items);

      if (histRes.items.length > 0 && histRes.items[0].outputs?.length > 0) {
        setLatestResult((prev) => prev || histRes.items[0]);
      }

      const savedId = localStorage.getItem('comfystudio_active_server');
      const matched =
        srvRes.servers.find((s) => s.id === savedId) ||
        srvRes.servers.find((s) => s.isDefault) ||
        srvRes.servers[0];
      if (matched) {
        setActiveServerId(matched.id);
      }
      if (wfRes.custom.length > 0) {
        setSelectedWorkflowId((prev) => prev || wfRes.custom[0].id);
      }
    } catch (err: any) {
      if (err.code === 'AUTH_REQUIRED') {
        loadAuthStatus();
      }
    }
  }, [loadAuthStatus]);

  useEffect(() => {
    if (authStatus?.authenticated) {
      loadBootstrap();
    }
  }, [authStatus?.authenticated, loadBootstrap]);

  const refreshStats = useCallback(async () => {
    if (!activeServerId) return;
    try {
      const s = await api.getStats(activeServerId);
      if (activeServerIdRef.current === activeServerId) setStats(s);
    } catch {
      if (activeServerIdRef.current === activeServerId) setStats(null);
    }
  }, [activeServerId]);

  const refreshModels = useCallback(async () => {
    if (!activeServerId) return;
    setModelsLoading(true);
    try {
      const m = await api.getModels(activeServerId);
      if (activeServerIdRef.current !== activeServerId) return;
      setModels(m);
      setParams((prev) => ({
        ...prev,
        checkpoint: m.checkpoints?.length && !m.checkpoints.includes(prev.checkpoint) ? m.checkpoints[0] : prev.checkpoint,
        unet: m.unets?.length && !m.unets.includes(prev.unet) ? m.unets[0] : prev.unet,
        clip: m.clips?.length && !m.clips.includes(prev.clip) ? m.clips[0] : prev.clip,
        videoVae: m.vaes?.length && !m.vaes.includes(prev.videoVae) ? m.vaes[0] : prev.videoVae,
        lora: m.loras.includes(prev.lora) ? prev.lora : 'none',
        vae: m.vaes.includes(prev.vae) ? prev.vae : 'auto',
      }));
    } catch {
      if (activeServerIdRef.current === activeServerId) setModels(null);
    } finally {
      if (activeServerIdRef.current === activeServerId) setModelsLoading(false);
    }
  }, [activeServerId]);

  const activeServerUrl = servers.find((s) => s.id === activeServerId)?.url || '';

  useEffect(() => {
    if (!activeServerId || !authStatus?.authenticated) return;
    localStorage.setItem('comfystudio_active_server', activeServerId);
    refreshStats();
    refreshModels();
    const interval = window.setInterval(refreshStats, 8000);
    return () => window.clearInterval(interval);
  }, [activeServerId, activeServerUrl, authStatus?.authenticated, refreshStats, refreshModels]);

  // 開 App 時主機還沒開機的話，上線後自動補讀模型清單
  useEffect(() => {
    if (stats?.online && !models && !modelsLoading) refreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在上線狀態改變時補讀，失敗不重複重試
  }, [stats?.online]);

  // Real-time WebSocket connection (direct to ComfyUI in APK, or via WS bridge in web mode)
  useEffect(() => {
    if (!activeServerId || !authStatus?.authenticated) return;

    // 進度屬於前一台主機，切換後不能擋住新主機送任務
    setLiveJob(EMPTY_JOB);
    setQueueRemaining(0);
    setWsConnected(false);

    const handleRealtimeMsg = (msg: any) => {
      if (msg.type === 'bridge_status') {
        setWsConnected(Boolean(msg.connected));
      } else if (msg.type === 'queue_status') {
        setQueueRemaining(Number(msg.queueRemaining || 0));
      } else if (msg.type === 'execution_start') {
        setLiveJob((prev) => ({
          ...prev,
          active: true,
          promptId: msg.promptId || prev.promptId,
          statusText: '家裡 PC 開始執行工作流...',
          error: null,
        }));
      } else if (msg.type === 'executing') {
        setLiveJob((prev) => ({
          ...prev,
          active: true,
          promptId: msg.promptId || prev.promptId,
          nodeLabel: msg.nodeLabel || (msg.nodeId ? `執行節點 #${msg.nodeId}` : '處理中...'),
        }));
      } else if (msg.type === 'progress') {
        setLiveJob((prev) => ({
          ...prev,
          active: true,
          promptId: msg.promptId || prev.promptId,
          step: Number(msg.value || 0),
          maxStep: Number(msg.max || 1),
        }));
      } else if (msg.type === 'preview' && msg.dataUrl) {
        setLiveJob((prev) => ({
          ...prev,
          previewDataUrl: msg.dataUrl,
        }));
      } else if (msg.type === 'job_completed') {
        setLiveJob(EMPTY_JOB);
        const hasOutput = msg.outputs?.length > 0;
        if (hasOutput) setLatestResult(msg.historyItem);
        loadHistory();
        refreshStats();
        const doneTitle = !hasOutput
          ? '任務已完成，但沒有輸出圖片或影片'
          : msg.historyItem?.mediaType === 'video'
            ? '影片渲染完成！'
            : '圖片生成完成！';
        notify(doneTitle);
        sendJobNotification(doneTitle, msg.historyItem?.prompt || '點擊查看最新生成的作品');
      } else if (msg.type === 'job_error') {
        setLiveJob({
          ...EMPTY_JOB,
          error: msg.message || 'ComfyUI 執行發生錯誤',
        });
        loadHistory();
        notify(msg.message || '生成失敗', true);
        sendJobNotification('ComfyUI 生成失敗', msg.message || '請檢查工作流或模型設定');
      } else if (msg.type === 'job_cancelled') {
        setLiveJob(EMPTY_JOB);
        loadHistory();
        notify('已中斷生成任務');
      }
    };

    if (isNativeApp) {
      return subscribeDirectRealtime(activeServerId, handleRealtimeMsg);
    }

    let closedByCleanup = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const ws = new WebSocket(wsEndpoint(activeServerId));
      wsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          handleRealtimeMsg(JSON.parse(event.data));
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (closedByCleanup) return;
        setWsConnected(false);
        reconnectTimer = window.setTimeout(connect, 3000);
      };
    };

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [activeServerId, activeServerUrl, authStatus?.authenticated, loadHistory, refreshStats, notify]);

  const handleGenerate = async () => {
    if (!activeServerId) return;
    if (mode === 'builtin' && !params.prompt.trim()) {
      notify('請先輸入提示詞 (Prompt)', true);
      return;
    }

    ensureNotificationPermission();

    setLiveJob({
      active: true,
      promptId: null,
      statusText: '正在送出任務至家裡 PC...',
      nodeLabel: '連線與排隊中',
      step: 0,
      maxStep: 0,
      previewDataUrl: null,
      error: null,
    });

    try {
      const payloadParams = {
        ...params,
        seed: params.randomizeSeed ? -1 : params.seed,
      };
      const res = await api.submitPrompt({
        serverId: activeServerId,
        mode,
        templateId,
        workflowId: selectedWorkflowId,
        params: payloadParams,
        customValues,
      });

      setLiveJob((prev) => ({
        ...prev,
        promptId: res.promptId,
        statusText: '已進入 ComfyUI 佇列，等待運算...',
      }));
      loadHistory();
    } catch (err: any) {
      setLiveJob({ ...EMPTY_JOB, error: err.message || '送出失敗' });
      notify(err.message || '送出任務失敗', true);
    }
  };

  const handleCancel = async () => {
    if (!activeServerId) return;
    if (!liveJob.promptId) {
      notify('任務還在送出中，請稍候再中斷', true);
      return;
    }
    try {
      await api.interrupt(activeServerId, liveJob.promptId);
      setLiveJob(EMPTY_JOB);
      notify('已送出中斷指令至 ComfyUI');
    } catch (err: any) {
      notify(err.message || '中斷失敗', true);
    }
  };

  const handleRemix = (item: HistoryItem) => {
    if (item.mode === 'custom' && item.workflowId) {
      if (!customWorkflows.some((w) => w.id === item.workflowId)) {
        notify('這個作品使用的自訂工作流已被刪除，無法套用', true);
        return;
      }
      setMode('custom');
      setSelectedWorkflowId(item.workflowId);
      setCustomValues(item.customValues || {});
    } else {
      setMode('builtin');
      setTemplateId(item.templateId || 'txt2img');
      if (item.params) {
        setParams((prev) => ({
          ...prev,
          ...item.params,
          seed: item.resolvedSeed ?? prev.seed,
          randomizeSeed: false,
        }));
      } else {
        setParams((prev) => ({ ...prev, prompt: item.prompt || '' }));
      }
    }
    setTab('studio');
    notify('已還原該作品的提示詞與參數至工作室！');
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError('');
    try {
      await api.login(loginPass);
      setLoginPass('');
      await loadAuthStatus();
    } catch (err: any) {
      setLoginError(err.message || '密碼錯誤');
    } finally {
      setLoggingIn(false);
    }
  };

  if (authStatus === null) {
    return (
      <div className="lock-screen">
        <div className="muted">載入 ComfyStudio...</div>
      </div>
    );
  }

  if (authStatus.enabled && !authStatus.authenticated) {
    return (
      <main className="lock-screen">
        <form className="lock-card" onSubmit={handleLoginSubmit}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div className="brand-mark">
              <Lock size={18} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.15rem' }}>ComfyStudio 安全鎖</h1>
              <div className="muted">請輸入存取密碼以連線家裡 ComfyUI</div>
            </div>
          </div>
          <div className="field">
            <label htmlFor="login-password">存取密碼</label>
            <input
              id="login-password"
              type="password"
              className="input"
              autoFocus
              required
              value={loginPass}
              onChange={(e) => setLoginPass(e.target.value)}
            />
          </div>
          {loginError && <div className="tag tag-danger">{loginError}</div>}
          <button type="submit" className="btn btn-primary btn-lg" disabled={loggingIn}>
            {loggingIn ? '驗證中...' : '解鎖進入工作室'}
          </button>
        </form>
      </main>
    );
  }

  const activeServer = servers.find((s) => s.id === activeServerId) || null;
  const primaryGpu = stats?.devices?.[0];
  const isOnline = Boolean(stats?.online || wsConnected);

  return (
    <div className="app-shell">
      {/* Desktop Left Sidebar */}
      <aside className="sidebar" aria-label="主導覽列">
        <div className="brand">
          <div className="brand-mark">
            <Aperture size={20} />
          </div>
          <div>
            <div className="brand-title">ComfyStudio</div>
            <div className="brand-sub">家用 ComfyUI 遠端工作室</div>
          </div>
        </div>

        <nav className="nav-list">
          <button
            id="nav-studio"
            type="button"
            className={`nav-btn ${tab === 'studio' ? 'active' : ''}`}
            onClick={() => setTab('studio')}
          >
            <Sparkles size={18} />
            <span>創作工作室</span>
          </button>
          <button
            id="nav-workflows"
            type="button"
            className={`nav-btn ${tab === 'workflows' ? 'active' : ''}`}
            onClick={() => setTab('workflows')}
          >
            <Layers size={18} />
            <span>Workflow 工作流</span>
            {customWorkflows.length > 0 && <span className="nav-badge">{customWorkflows.length}</span>}
          </button>
          <button
            id="nav-gallery"
            type="button"
            className={`nav-btn ${tab === 'gallery' ? 'active' : ''}`}
            onClick={() => setTab('gallery')}
          >
            <Grid size={18} />
            <span>作品集與歷史</span>
            {history.length > 0 && <span className="nav-badge">{history.length}</span>}
          </button>
          <button
            id="nav-settings"
            type="button"
            className={`nav-btn ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            <Settings size={18} />
            <span>家裡主機與設定</span>
          </button>
        </nav>

        {/* Live GPU / VRAM Sidebar Card */}
        <div className="sidebar-footer">
          <div className="telemetry-box">
            <div className="telemetry-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
                <span className={`status-dot ${isOnline ? 'online' : 'offline'}`} />
                {isOnline ? (activeServer?.isDemo ? '模擬 GPU 連線中' : '家裡 PC 已連線') : '主機離線'}
              </span>
              {primaryGpu && <span className="mono">{primaryGpu.vramUsedPct}%</span>}
            </div>
            {primaryGpu ? (
              <>
                <div className="muted" style={{ fontSize: '0.73rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {primaryGpu.name}
                </div>
                <div className="vram-bar">
                  <div className="vram-fill" style={{ width: `${primaryGpu.vramUsedPct}%` }} />
                </div>
                <div className="telemetry-row muted" style={{ fontSize: '0.72rem' }}>
                  <span className="mono">
                    VRAM {primaryGpu.vramUsedGb}/{primaryGpu.vramTotalGb}G
                  </span>
                  <span className="mono">佇列 {queueRemaining}</span>
                </div>
              </>
            ) : (
              <div className="muted" style={{ fontSize: '0.74rem' }}>
                請在「家裡主機與設定」填寫 ComfyUI 位址
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <h1 className="page-title">{TAB_TITLES[tab]}</h1>
          </div>

          <div className="topbar-right">
            {queueRemaining > 0 && (
              <span className="queue-pill">
                <Activity size={13} /> 佇列 {queueRemaining}
              </span>
            )}
            <div className="server-select-wrap" title="快速切換 ComfyUI 伺服器">
              <span className={`status-dot ${isOnline ? 'online' : 'offline'}`} />
              <select
                id="topbar-server-select"
                className="server-select"
                aria-label="切換 ComfyUI 主機"
                value={activeServerId}
                onChange={(e) => setActiveServerId(e.target.value)}
              >
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </header>

        <main className="page-content">
          {tab === 'studio' && (
            <StudioView
              activeServer={activeServer}
              models={models}
              modelsLoading={modelsLoading}
              onRefreshModels={refreshModels}
              customWorkflows={customWorkflows}
              mode={mode}
              setMode={setMode}
              templateId={templateId}
              setTemplateId={setTemplateId}
              selectedWorkflowId={selectedWorkflowId}
              setSelectedWorkflowId={(id) => {
                // 欄位以節點編號識別，不同工作流會重複，不能把值帶過去
                setSelectedWorkflowId(id);
                setCustomValues({});
              }}
              params={params}
              setParams={setParams}
              customValues={customValues}
              setCustomValues={setCustomValues}
              liveJob={liveJob}
              latestResult={latestResult}
              onGenerate={handleGenerate}
              onCancel={handleCancel}
              onNotify={notify}
              onOpenWorkflowsTab={() => setTab('workflows')}
            />
          )}

          {tab === 'workflows' && (
            <WorkflowsView
              workflows={customWorkflows}
              onWorkflowsChange={(list) => {
                setCustomWorkflows(list);
                if (!list.some((w) => w.id === selectedWorkflowId)) {
                  setSelectedWorkflowId(list[0]?.id || '');
                  setCustomValues({});
                }
              }}
              onUseWorkflow={(wf) => {
                setMode('custom');
                setSelectedWorkflowId(wf.id);
                const defaults: Record<string, any> = {};
                wf.fields.forEach((f) => {
                  defaults[f.id] = f.defaultValue;
                });
                setCustomValues(defaults);
                setTab('studio');
              }}
              onNotify={notify}
            />
          )}

          {tab === 'gallery' && (
            <GalleryView
              activeServerId={activeServerId}
              history={history}
              onRefreshHistory={loadHistory}
              onRemix={handleRemix}
              onNotify={notify}
            />
          )}

          {tab === 'settings' && (
            <SettingsView
              servers={servers}
              activeServerId={activeServerId}
              stats={stats}
              authStatus={authStatus}
              colorScheme={colorScheme}
              onChangeColorScheme={handleColorSchemeChange}
              onSelectServer={(id) => {
                setActiveServerId(id);
                notify('已切換 ComfyUI 主機');
              }}
              onServersChange={setServers}
              onRefreshStats={refreshStats}
              onAuthStatusRefresh={loadAuthStatus}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="mobile-nav" aria-label="行動版導覽列">
        <button
          type="button"
          className={`mobile-nav-btn ${tab === 'studio' ? 'active' : ''}`}
          onClick={() => setTab('studio')}
        >
          <Sparkles size={20} />
          <span>工作室</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${tab === 'workflows' ? 'active' : ''}`}
          onClick={() => setTab('workflows')}
        >
          <Layers size={20} />
          <span>工作流</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${tab === 'gallery' ? 'active' : ''}`}
          onClick={() => setTab('gallery')}
        >
          <Grid size={20} />
          <span>作品集</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          <Settings size={20} />
          <span>主機設定</span>
        </button>
      </nav>

      {/* Subtle Toast */}
      {toast && (
        <div role="status" className={`toast ${toast.isError ? 'error' : ''}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}
