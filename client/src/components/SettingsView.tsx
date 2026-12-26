import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Edit3,
  KeyRound,
  ListOrdered,
  Monitor,
  Moon,
  Plus,
  Radar,
  RefreshCw,
  Server,
  Shield,
  Sun,
  Trash2,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { api, attachDialogLightDismissFallback } from '../api';
import type { ColorSchemePref, ComfyServer, DiscoveredHost, QueueJobItem, SystemStats } from '../types';

interface SettingsViewProps {
  servers: ComfyServer[];
  activeServerId: string;
  stats: SystemStats | null;
  authStatus: { enabled: boolean; authenticated: boolean; envLocked: boolean };
  colorScheme: ColorSchemePref;
  onChangeColorScheme: (pref: ColorSchemePref) => void;
  onSelectServer: (id: string) => void;
  onServersChange: (servers: ComfyServer[]) => void;
  onRefreshStats: () => void;
  onAuthStatusRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

interface ServerFormState {
  id: string | null;
  name: string;
  url: string;
  authType: 'none' | 'bearer' | 'basic' | 'custom';
  authHeaderName: string;
  authToken: string;
  cfClientId: string;
  cfClientSecret: string;
  notes: string;
  isDefault: boolean;
}

const EMPTY_FORM: ServerFormState = {
  id: null,
  name: '',
  url: 'http://192.168.1.100:8188',
  authType: 'none',
  authHeaderName: 'X-API-Key',
  authToken: '',
  cfClientId: '',
  cfClientSecret: '',
  notes: '',
  isDefault: true,
};

export function SettingsView({
  servers,
  activeServerId,
  stats,
  authStatus,
  colorScheme,
  onChangeColorScheme,
  onSelectServer,
  onServersChange,
  onRefreshStats,
  onAuthStatusRefresh,
  onNotify,
}: SettingsViewProps) {
  const [form, setForm] = useState<ServerFormState>(EMPTY_FORM);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [saving, setSaving] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [savingPass, setSavingPass] = useState(false);

  // Free VRAM & Queue Manager state
  const [freeingVram, setFreeingVram] = useState(false);
  const [queueRunning, setQueueRunning] = useState<QueueJobItem[]>([]);
  const [queuePending, setQueuePending] = useState<QueueJobItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);

  // LAN Scanner state
  const [subnet, setSubnet] = useState('192.168.1');
  const [scanPort, setScanPort] = useState(8188);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ scanned: 0, total: 254 });
  const [discovered, setDiscovered] = useState<DiscoveredHost[]>([]);

  const editorDialogRef = useRef<HTMLDialogElement>(null);

  const loadQueueDetails = async () => {
    if (!activeServerId) return;
    setQueueLoading(true);
    try {
      const q = await api.getQueueDetails(activeServerId);
      setQueueRunning(q.running || []);
      setQueuePending(q.pending || []);
    } catch {
      // ignore
    } finally {
      setQueueLoading(false);
    }
  };

  useEffect(() => {
    loadQueueDetails();
  }, [activeServerId, stats?.queueRunning, stats?.queuePending]);

  const handleFreeVram = async () => {
    if (!activeServerId) return;
    setFreeingVram(true);
    try {
      await api.freeMemory(activeServerId, true);
      onRefreshStats();
      onNotify('已通知家裡 ComfyUI 卸載模型並釋放 VRAM！');
    } catch (err: any) {
      onNotify(err?.message || '釋放 VRAM 失敗', true);
    } finally {
      setFreeingVram(false);
    }
  };

  const handleDeleteQueueJob = async (promptId: string) => {
    if (!activeServerId) return;
    try {
      await api.deleteQueueItem(activeServerId, promptId);
      await loadQueueDetails();
      onRefreshStats();
      onNotify('已取消該排隊任務');
    } catch (err: any) {
      onNotify(err?.message || '取消任務失敗', true);
    }
  };

  const handleScanLan = async () => {
    if (scanning) return;
    setScanning(true);
    setDiscovered([]);
    setScanProgress({ scanned: 0, total: 254 });
    try {
      const found = await api.scanLanForComfy(subnet, scanPort, (scanned, total, hosts) => {
        setScanProgress({ scanned, total });
        setDiscovered(hosts);
      });
      if (found.length === 0) {
        onNotify(`掃描 ${subnet}.1-254:${scanPort} 未發現 ComfyUI，請確認已加 --listen 0.0.0.0`, true);
      } else {
        onNotify(`在區網找到 ${found.length} 台 ComfyUI 主機！`);
      }
    } catch (err: any) {
      onNotify(err?.message || '掃描失敗', true);
    } finally {
      setScanning(false);
    }
  };

  const handleAddDiscovered = async (host: DiscoveredHost) => {
    try {
      const res = await api.createServer({
        name: `區網 PC (${host.ip})`,
        url: host.url,
        authType: 'none',
        notes: `${host.gpuName}${host.vramTotalGb ? ` · ${host.vramTotalGb}GB VRAM` : ''}`,
        isDefault: true,
      });
      onServersChange(res.servers);
      onSelectServer(res.server.id);
      onNotify(`已加入並切換至 ${host.url}`);
    } catch (err: any) {
      onNotify(err?.message || '加入主機失敗', true);
    }
  };

  useEffect(() => {
    const dlg = editorDialogRef.current;
    if (!dlg) return;
    return attachDialogLightDismissFallback(dlg);
  }, []);

  const openNewServer = () => {
    setForm(EMPTY_FORM);
    editorDialogRef.current?.showModal();
  };

  const openEditServer = (srv: ComfyServer) => {
    setForm({
      id: srv.id,
      name: srv.name,
      url: srv.url,
      authType: srv.authType || 'none',
      authHeaderName: srv.authHeaderName || 'X-API-Key',
      authToken: srv.authToken || '',
      cfClientId: srv.extraHeaders?.['CF-Access-Client-Id'] || '',
      cfClientSecret: srv.extraHeaders?.['CF-Access-Client-Secret'] || '',
      notes: srv.notes || '',
      isDefault: srv.isDefault,
    });
    editorDialogRef.current?.showModal();
  };

  const handleSaveServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const extraHeaders: Record<string, string> = {};
      if (form.cfClientId.trim()) extraHeaders['CF-Access-Client-Id'] = form.cfClientId.trim();
      if (form.cfClientSecret.trim()) extraHeaders['CF-Access-Client-Secret'] = form.cfClientSecret.trim();

      const payload = {
        name: form.name,
        url: form.url,
        authType: form.authType,
        authHeaderName: form.authHeaderName,
        authToken: form.authToken,
        extraHeaders,
        notes: form.notes,
        isDefault: form.isDefault,
      };

      if (form.id) {
        const res = await api.updateServer(form.id, payload);
        onServersChange(res.servers);
        onNotify(`已更新主機「${res.server.name}」`);
      } else {
        const res = await api.createServer(payload);
        onServersChange(res.servers);
        onSelectServer(res.server.id);
        onNotify(`已新增並切換至「${res.server.name}」`);
      }
      editorDialogRef.current?.close();
    } catch (err: any) {
      onNotify(err.message || '儲存主機失敗', true);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (srv: ComfyServer) => {
    setTestingId(srv.id);
    try {
      const res = await api.testServer({ serverId: srv.id });
      if (res.ok) {
        const gpu = res.gpuName ? `${res.gpuName}${res.vramTotalGb ? ` (${res.vramTotalGb}GB)` : ''}` : '已連線';
        setTestResults((p) => ({
          ...p,
          [srv.id]: { ok: true, msg: `連線成功 · ${res.latencyMs}ms · ${gpu}` },
        }));
      } else {
        setTestResults((p) => ({
          ...p,
          [srv.id]: { ok: false, msg: res.error || '無法連線' },
        }));
      }
    } catch (err: any) {
      setTestResults((p) => ({ ...p, [srv.id]: { ok: false, msg: err.message } }));
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (srv: ComfyServer) => {
    try {
      const res = await api.deleteServer(srv.id);
      onServersChange(res.servers);
      if (activeServerId === srv.id && res.servers[0]) {
        onSelectServer(res.servers[0].id);
      }
      onNotify(`已移除主機「${srv.name}」`);
    } catch (err: any) {
      onNotify(err.message || '移除失敗', true);
    }
  };

  const handleSavePassword = async (passwordValue: string) => {
    setSavingPass(true);
    try {
      const res = await api.setPassword(passwordValue);
      setNewPassword('');
      onAuthStatusRefresh();
      onNotify(res.enabled ? '已啟用 App 存取密碼保護' : '已關閉 App 密碼保護');
    } catch (err: any) {
      onNotify(err.message || '更新密碼失敗', true);
    } finally {
      setSavingPass(false);
    }
  };

  const primaryGpu = stats?.devices?.[0];

  return (
    <div className="composer-stack" style={{ gap: 20 }}>
      <div className="split-grid">
        {/* Multi-Server Manager */}
        <section className="panel composer-stack">
          <div className="panel-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Server size={17} color="var(--accent)" /> 家裡 ComfyUI 主機管理
            </span>
            <button id="btn-add-server" type="button" className="btn btn-primary btn-sm" onClick={openNewServer}>
              <Plus size={14} /> 新增主機
            </button>
          </div>

          <div className="composer-stack">
            {servers.map((srv) => {
              const isSelected = srv.id === activeServerId;
              const test = testResults[srv.id];
              return (
                <div key={srv.id} className={`server-card ${isSelected ? 'active' : ''}`}>
                  <div className="telemetry-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span className={`status-dot ${isSelected && stats?.online ? 'online' : ''}`} />
                      <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {srv.name}
                      </strong>
                      {srv.isDemo && <span className="tag tag-accent">內建模擬</span>}
                      {isSelected && <span className="tag tag-ok">使用中</span>}
                    </div>
                  </div>

                  <div className="mono muted" style={{ fontSize: '0.8rem', wordBreak: 'break-all' }}>
                    {srv.url}
                  </div>
                  {srv.notes && <div className="muted" style={{ fontSize: '0.8rem' }}>{srv.notes}</div>}

                  {test && (
                    <div className={`tag ${test.ok ? 'tag-ok' : 'tag-danger'}`} style={{ borderRadius: 8, padding: '6px 10px' }}>
                      {test.msg}
                    </div>
                  )}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
                    {!isSelected && (
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => onSelectServer(srv.id)}>
                        <CheckCircle2 size={14} /> 切換使用
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={testingId === srv.id}
                      onClick={() => handleTest(srv)}
                    >
                      <Wifi size={14} /> {testingId === srv.id ? '測試中...' : '測試連線'}
                    </button>
                    {!srv.isDemo && (
                      <button type="button" className="btn btn-sm" onClick={() => openEditServer(srv)}>
                        <Edit3 size={14} /> 編輯
                      </button>
                    )}
                    {servers.length > 1 && (
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => handleDelete(srv)}>
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* LAN Auto-Discovery Scanner */}
          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 14, marginTop: 6 }} className="composer-stack">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: '0.88rem' }}>
                <Radar size={15} color="var(--accent)" /> 區網自動偵測 ComfyUI
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={scanning}
                onClick={handleScanLan}
              >
                <Radar size={13} /> {scanning ? `掃描中 ${Math.round((scanProgress.scanned / scanProgress.total) * 100)}%` : '開始掃描'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="input mono"
                style={{ flex: 1 }}
                value={subnet}
                onChange={(e) => setSubnet(e.target.value)}
                placeholder="192.168.1"
                aria-label="區網網段"
              />
              <span className="muted mono">.1~254 :</span>
              <input
                type="number"
                className="input mono"
                style={{ width: 82 }}
                value={scanPort}
                onChange={(e) => setScanPort(Number(e.target.value) || 8188)}
                aria-label="連接埠"
              />
            </div>
            <div className="quick-chips" style={{ marginTop: 0 }}>
              {['192.168.1', '192.168.0', '192.168.50', '192.168.31', '10.0.0'].map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`chip ${subnet === s ? 'active' : ''}`}
                  onClick={() => setSubnet(s)}
                >
                  {s}.x
                </button>
              ))}
            </div>
            {scanning && (
              <progress className="native-progress" value={scanProgress.scanned} max={scanProgress.total} />
            )}
            {discovered.length > 0 && (
              <div className="composer-stack" style={{ gap: 8 }}>
                {discovered.map((host) => (
                  <div key={host.url} className="telemetry-box" style={{ gap: 6 }}>
                    <div className="telemetry-row">
                      <strong className="mono">{host.url}</strong>
                      <span className="tag tag-ok">{host.latencyMs}ms</span>
                    </div>
                    <div className="muted" style={{ fontSize: '0.78rem' }}>
                      {host.gpuName}{host.vramTotalGb ? ` (${host.vramTotalGb}GB)` : ''} · {host.comfyuiVersion}
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleAddDiscovered(host)}
                    >
                      <Plus size={13} /> 一鍵加入並切換使用
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right Column: GPU Telemetry + Appearance + Security */}
        <div className="composer-stack" style={{ gap: 20 }}>
          {/* GPU Telemetry */}
          <section className="panel composer-stack">
            <div className="panel-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <Cpu size={17} color="var(--accent)" /> 即時硬體與佇列監控
              </span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={onRefreshStats}>
                <RefreshCw size={13} /> 重新整理
              </button>
            </div>

            {stats?.online ? (
              <div className="composer-stack">
                <div className="telemetry-row">
                  <span className="muted">目前主機</span>
                  <strong>{stats.serverName}</strong>
                </div>
                {primaryGpu && (
                  <>
                    <div className="telemetry-row">
                      <span className="muted">顯示卡 GPU</span>
                      <span className="mono" style={{ fontSize: '0.82rem' }}>{primaryGpu.name}</span>
                    </div>
                    <div className="field">
                      <label>
                        <span>VRAM 顯存使用量</span>
                        <span className="field-value-mono">
                          {primaryGpu.vramUsedGb} / {primaryGpu.vramTotalGb} GB ({primaryGpu.vramUsedPct}%)
                        </span>
                      </label>
                      <div className="vram-bar" style={{ height: 8 }}>
                        <div className="vram-fill" style={{ width: `${primaryGpu.vramUsedPct}%` }} />
                      </div>
                    </div>
                  </>
                )}
                <div className="param-grid">
                  <div className="telemetry-box">
                    <span className="muted">ComfyUI 版本</span>
                    <strong className="mono">{stats.comfyuiVersion || '-'}</strong>
                  </div>
                  <div className="telemetry-box">
                    <span className="muted">佇列狀態 (執行 / 等待)</span>
                    <strong className="mono">
                      {stats.queueRunning ?? 0} / {stats.queuePending ?? 0}
                    </strong>
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={freeingVram}
                    onClick={handleFreeVram}
                  >
                    <Zap size={14} /> {freeingVram ? '釋放中...' : '一鍵釋放 VRAM 顯存'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={queueLoading}
                    onClick={loadQueueDetails}
                  >
                    <ListOrdered size={14} /> {queueLoading ? '讀取佇列...' : '重新整理佇列'}
                  </button>
                  {(stats.queuePending ?? 0) > 0 && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={async () => {
                        await api.clearQueue(activeServerId);
                        await loadQueueDetails();
                        onRefreshStats();
                        onNotify('已清空待執行佇列');
                      }}
                    >
                      清空等待佇列
                    </button>
                  )}
                </div>

                {/* Detailed Queue List */}
                {(queueRunning.length > 0 || queuePending.length > 0) && (
                  <div className="composer-stack" style={{ gap: 8, marginTop: 4 }}>
                    <div className="muted" style={{ fontSize: '0.78rem', fontWeight: 600 }}>
                      目前佇列任務 ({queueRunning.length} 執行中 · {queuePending.length} 排隊中)
                    </div>
                    {queueRunning.map((job) => (
                      <div key={job.promptId} className="telemetry-box" style={{ gap: 4 }}>
                        <div className="telemetry-row">
                          <span className="tag tag-accent">執行中 #{job.number}</span>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            style={{ padding: '2px 8px', fontSize: '0.74rem' }}
                            onClick={async () => {
                              await api.interrupt(activeServerId);
                              await loadQueueDetails();
                              onRefreshStats();
                              onNotify('已中斷執行中的任務');
                            }}
                          >
                            中斷
                          </button>
                        </div>
                        <div className="muted" style={{ fontSize: '0.78rem' }}>{job.summary}</div>
                      </div>
                    ))}
                    {queuePending.map((job) => (
                      <div key={job.promptId} className="telemetry-box" style={{ gap: 4 }}>
                        <div className="telemetry-row">
                          <span className="tag">排隊中 #{job.number}</span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ padding: '2px 8px', fontSize: '0.74rem' }}
                            onClick={() => handleDeleteQueueJob(job.promptId)}
                          >
                            <X size={12} /> 取消
                          </button>
                        </div>
                        <div className="muted" style={{ fontSize: '0.78rem' }}>{job.summary}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="muted">
                目前選擇的主機離線或無法連線：{stats?.error || '請確認家裡 PC 的 ComfyUI 已啟動，或點選左側「編輯」更新 IP 位址。'}
              </div>
            )}
          </section>

          {/* Theme Preference (Modern Web Guidance 3-state control in Settings) */}
          <section className="panel composer-stack">
            <div className="panel-title">
              <span>外觀主題 (Color Scheme)</span>
            </div>
            <div className="quick-chips" style={{ marginTop: 0 }}>
              <button
                type="button"
                className={`btn btn-sm ${colorScheme === 'light dark' ? 'btn-primary' : ''}`}
                onClick={() => onChangeColorScheme('light dark')}
              >
                <Monitor size={14} /> 跟隨系統
              </button>
              <button
                type="button"
                className={`btn btn-sm ${colorScheme === 'dark' ? 'btn-primary' : ''}`}
                onClick={() => onChangeColorScheme('dark')}
              >
                <Moon size={14} /> 深色暗房
              </button>
              <button
                type="button"
                className={`btn btn-sm ${colorScheme === 'light' ? 'btn-primary' : ''}`}
                onClick={() => onChangeColorScheme('light')}
              >
                <Sun size={14} /> 淺色明亮
              </button>
            </div>
          </section>

          {/* Optional Password Protection */}
          <section className="panel composer-stack">
            <div className="panel-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <Shield size={17} color="var(--accent)" /> 外網安全存取密碼（選用）
              </span>
              <span className={`tag ${authStatus.enabled ? 'tag-ok' : ''}`}>
                {authStatus.enabled ? '已開啟保護' : '未設密碼'}
              </span>
            </div>
            <p className="muted" style={{ margin: 0 }}>
              如果會將本 App 透過 Cloudflare Tunnel 暴露到外網給手機遠端使用，建議設定一組存取密碼避免他人連到你的 GPU。
            </p>
            {authStatus.envLocked ? (
              <div className="tag tag-accent">目前由伺服器環境變數 APP_PASSWORD 管理密碼</div>
            ) : (
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="password"
                  className="input"
                  placeholder={authStatus.enabled ? '輸入新密碼以變更...' : '輸入要設定的存取密碼...'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!newPassword.trim() || savingPass}
                  onClick={() => handleSavePassword(newPassword)}
                >
                  <KeyRound size={14} /> 設定
                </button>
                {authStatus.enabled && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={savingPass}
                    onClick={() => handleSavePassword('')}
                  >
                    關閉密碼
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Home PC Setup Guide */}
      <section className="panel composer-stack">
        <div className="panel-title">
          <span>家裡 PC 連線設定指南（區網 / Tailscale / Cloudflare Tunnel）</span>
        </div>
        <div className="guide-list">
          <details className="guide-details" open>
            <summary>步驟 1：在家裡電腦啟動 ComfyUI 並允許區網連線</summary>
            <p className="muted" style={{ marginBottom: 4 }}>
              編輯 ComfyUI 的啟動腳本（如 <code>run_nvidia_gpu.bat</code>），在最後加上 <code>--listen 0.0.0.0</code>（無需額外設定 CORS，因為 ComfyStudio 後端會自動代理！）：
            </p>
            <pre>{`python main.py --listen 0.0.0.0 --port 8188`}</pre>
            <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
              接著在「家裡 ComfyUI 主機管理」中填入家裡 PC 的區網位址，例如 <code>http://192.168.1.100:8188</code>。
            </p>
          </details>

          <details className="guide-details">
            <summary>步驟 2（推薦）：人在外面用手機連回家 — 使用 Tailscale 零設定 VPN</summary>
            <p className="muted" style={{ marginBottom: 4 }}>
              在家裡 PC 與手機安裝免費的 <strong>Tailscale</strong> 並登入同一帳號，即可直接取得專屬內網 IP（如 <code>100.64.x.x</code>），完全不需開路由器 Port、最安全！
            </p>
            <pre>{`# 填在主機網址即可直接從 5G/外網安全連回家裡 GPU：
http://100.xx.xx.xx:8188`}</pre>
          </details>

          <details className="guide-details">
            <summary>步驟 3（進階）：綁定自有網域 — 使用 Cloudflare Tunnel + Access</summary>
            <p className="muted" style={{ marginBottom: 4 }}>
              使用 <code>cloudflared tunnel</code> 將本機 <code>localhost:8188</code> 映射到 <code>https://comfy.yourdomain.com</code>，並可在上方主機編輯視窗中填入 <strong>Cloudflare Access Service Token</strong>（<code>CF-Access-Client-Id</code> / <code>CF-Access-Client-Secret</code>）。
            </p>
            <pre>{`cloudflared tunnel --url http://127.0.0.1:8188`}</pre>
          </details>
        </div>
      </section>

      {/* Native Server Add/Edit Modal */}
      <dialog ref={editorDialogRef} {...({ closedby: 'any' } as any)} className="dialog-compact" aria-labelledby="server-dialog-title">
        <div className="dialog-header">
          <h1 id="server-dialog-title">{form.id ? '編輯 ComfyUI 主機' : '新增家裡 ComfyUI 主機'}</h1>
          <form method="dialog">
            <button type="submit" className="icon-btn" aria-label="關閉視窗">
              <X size={16} />
            </button>
          </form>
        </div>
        <form onSubmit={handleSaveServer}>
          <div className="dialog-body composer-stack">
            <div className="field">
              <label htmlFor="srv-name">主機顯示名稱</label>
              <input
                id="srv-name"
                className="input"
                required
                placeholder="例如：家裡 RTX 4090 PC"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>

            <div className="field">
              <label htmlFor="srv-url">ComfyUI 網址 (LAN / Tailscale / Tunnel)</label>
              <input
                id="srv-url"
                className="input mono"
                required
                placeholder="http://192.168.1.100:8188 或 https://comfy.example.com"
                value={form.url}
                onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
              />
            </div>

            <div className="param-grid">
              <div className="field">
                <label htmlFor="srv-auth-type">驗證方式（選填）</label>
                <select
                  id="srv-auth-type"
                  className="select"
                  value={form.authType}
                  onChange={(e) => setForm((f) => ({ ...f, authType: e.target.value as any }))}
                >
                  <option value="none">無需驗證（區網 / Tailscale）</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="basic">Basic Auth (帳號:密碼)</option>
                  <option value="custom">自訂 Header</option>
                </select>
              </div>

              {form.authType === 'custom' && (
                <div className="field">
                  <label htmlFor="srv-header-name">Header 名稱</label>
                  <input
                    id="srv-header-name"
                    className="input mono"
                    value={form.authHeaderName}
                    onChange={(e) => setForm((f) => ({ ...f, authHeaderName: e.target.value }))}
                  />
                </div>
              )}
            </div>

            {form.authType !== 'none' && (
              <div className="field">
                <label htmlFor="srv-token">
                  {form.authType === 'basic' ? '帳號:密碼 (例如 user:pass)' : 'Token / 金鑰'}
                </label>
                <input
                  id="srv-token"
                  type="password"
                  className="input mono"
                  value={form.authToken}
                  onChange={(e) => setForm((f) => ({ ...f, authToken: e.target.value }))}
                />
              </div>
            )}

            <details className="guide-details" style={{ padding: '10px 12px' }}>
              <summary style={{ fontSize: '0.84rem' }}>Cloudflare Access Service Token（選填）</summary>
              <div className="composer-stack" style={{ marginTop: 10 }}>
                <div className="field">
                  <label htmlFor="cf-id">CF-Access-Client-Id</label>
                  <input
                    id="cf-id"
                    className="input mono"
                    value={form.cfClientId}
                    onChange={(e) => setForm((f) => ({ ...f, cfClientId: e.target.value }))}
                  />
                </div>
                <div className="field">
                  <label htmlFor="cf-secret">CF-Access-Client-Secret</label>
                  <input
                    id="cf-secret"
                    type="password"
                    className="input mono"
                    value={form.cfClientSecret}
                    onChange={(e) => setForm((f) => ({ ...f, cfClientSecret: e.target.value }))}
                  />
                </div>
              </div>
            </details>

            <div className="field">
              <label htmlFor="srv-notes">備註（選填）</label>
              <input
                id="srv-notes"
                className="input"
                placeholder="例如：RTX 4090 24GB，安裝 Flux + Wan 2.1"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              />
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={form.isDefault}
                onChange={(e) => setForm((f) => ({ ...f, isDefault: e.target.checked }))}
              />
              <span>設為開啟 App 時的預設主機</span>
            </label>
          </div>
          <div className="dialog-footer">
            <button type="button" className="btn" onClick={() => editorDialogRef.current?.close()}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? '儲存中...' : '儲存主機設定'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
