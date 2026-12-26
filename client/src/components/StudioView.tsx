import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Copy,
  Dices,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Maximize2,
  Play,
  RefreshCw,
  Send,
  Share2,
  Sparkles,
  Square,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { api, attachDialogLightDismissFallback, isNativeApp, mediaUrl } from '../api';
import { capturePhotoAsFile, saveMediaToDevice, shareMediaFile } from '../native/nativeFeatures';
import { PromptToolkit } from './PromptToolkit';
import type {
  BuiltinParams,
  BuiltinTemplateId,
  ComfyServer,
  CustomWorkflow,
  HistoryItem,
  LiveJobState,
  ModelCatalog,
  OutputMedia,
} from '../types';

interface StudioViewProps {
  activeServer: ComfyServer | null;
  models: ModelCatalog | null;
  modelsLoading: boolean;
  onRefreshModels: () => void;
  customWorkflows: CustomWorkflow[];
  mode: 'builtin' | 'custom';
  setMode: (m: 'builtin' | 'custom') => void;
  templateId: BuiltinTemplateId;
  setTemplateId: (id: BuiltinTemplateId) => void;
  selectedWorkflowId: string;
  setSelectedWorkflowId: (id: string) => void;
  params: BuiltinParams;
  setParams: React.Dispatch<React.SetStateAction<BuiltinParams>>;
  customValues: Record<string, any>;
  setCustomValues: React.Dispatch<React.SetStateAction<Record<string, any>>>;
  liveJob: LiveJobState;
  latestResult: HistoryItem | null;
  onGenerate: () => void;
  onCancel: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onOpenWorkflowsTab: () => void;
}

const IMAGE_RATIOS = [
  { label: '1:1 方形', w: 1024, h: 1024 },
  { label: '16:9 橫式', w: 1280, h: 720 },
  { label: '9:16 直式', w: 720, h: 1280 },
  { label: '4:3 經典', w: 1152, h: 896 },
  { label: '3:4 人像', w: 896, h: 1152 },
];

const VIDEO_RATIOS = [
  { label: '16:9 橫式', w: 832, h: 480 },
  { label: '9:16 短影音', w: 480, h: 832 },
  { label: '1:1 方形', w: 640, h: 640 },
];

const PROMPT_SUGGESTIONS: Record<'image' | 'video', string[]> = {
  image: [
    '台北雨夜巷弄，暖橘色燈籠倒映在濕潤石板路，35mm 電影感底片質感，高細節',
    '清晨陽光灑進日系木造陶藝工作室，手工陶器陳列於原木桌，柔和自然光影',
    '賽博龐克未來城市高空俯瞰，雨霧中的霓虹招牌，超廣角電影鏡頭，極致寫實',
  ],
  video: [
    '鏡頭緩慢向前推進，台北雨夜街頭燈籠隨微風輕晃，雨水在地面泛起漣漪，電影運鏡',
    '清晨微風吹動白色亞麻窗簾，陽光在原木桌面緩慢移動，療癒慢動作，4K 電影質感',
    '海浪輕柔拍打黑沙灘，金色夕陽餘暉灑落海面，低空無人機緩慢平移鏡頭',
  ],
};

export function StudioView({
  activeServer,
  models,
  modelsLoading,
  onRefreshModels,
  customWorkflows,
  mode,
  setMode,
  templateId,
  setTemplateId,
  selectedWorkflowId,
  setSelectedWorkflowId,
  params,
  setParams,
  customValues,
  setCustomValues,
  liveJob,
  latestResult,
  onGenerate,
  onCancel,
  onNotify,
  onOpenWorkflowsTab,
}: StudioViewProps) {
  const [showAdvanced, setShowAdvanced] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [savingMedia, setSavingMedia] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [selectedOutputIdx, setSelectedOutputIdx] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const lightboxRef = useRef<HTMLDialogElement>(null);

  const isVideoMode =
    mode === 'builtin'
      ? templateId === 'txt2vid' || templateId === 'img2vid'
      : customWorkflows.find((w) => w.id === selectedWorkflowId)?.mediaType === 'video';

  const requiresImage = mode === 'builtin' && (templateId === 'img2img' || templateId === 'img2vid');
  const activeCustomWf = customWorkflows.find((w) => w.id === selectedWorkflowId) || customWorkflows[0] || null;

  useEffect(() => {
    setSelectedOutputIdx(0);
  }, [latestResult?.id]);

  useEffect(() => {
    const dlg = lightboxRef.current;
    if (!dlg) return;
    return attachDialogLightDismissFallback(dlg);
  }, []);

  const handleModeSwitch = (nextMode: 'builtin' | 'custom', nextTpl?: BuiltinTemplateId) => {
    setMode(nextMode);
    if (nextMode === 'builtin' && nextTpl) {
      setTemplateId(nextTpl);
      const willBeVideo = nextTpl === 'txt2vid' || nextTpl === 'img2vid';
      setParams((prev) => ({
        ...prev,
        width: willBeVideo ? (prev.width > 960 ? 832 : prev.width) : prev.width < 700 ? 1024 : prev.width,
        height: willBeVideo ? (prev.height > 960 ? 480 : prev.height) : prev.height < 700 ? 1024 : prev.height,
        steps: willBeVideo ? Math.min(prev.steps, 24) : prev.steps,
      }));
    } else if (nextMode === 'custom' && !selectedWorkflowId && customWorkflows.length > 0) {
      setSelectedWorkflowId(customWorkflows[0].id);
    }
  };

  const handleFileUpload = async (file: File, customFieldId?: string) => {
    if (!activeServer) return;
    setUploading(true);
    try {
      const res = await api.uploadMedia(activeServer.id, file);
      if (customFieldId) {
        setCustomValues((prev) => ({
          ...prev,
          [customFieldId]: res.name,
          [`__preview_${customFieldId}`]: res.previewUrl,
        }));
      } else {
        setParams((prev) => ({
          ...prev,
          inputImage: res.name,
          inputImagePreviewUrl: res.previewUrl,
        }));
      }
      onNotify(`已上傳圖片至 ${activeServer.name}`);
    } catch (err: any) {
      onNotify(err.message || '圖片上傳失敗', true);
    } finally {
      setUploading(false);
    }
  };

  const handleCameraCapture = async (customFieldId?: string) => {
    if (!isNativeApp) {
      cameraInputRef.current?.click();
      return;
    }
    try {
      const file = await capturePhotoAsFile();
      if (file) {
        await handleFileUpload(file, customFieldId);
      }
    } catch (err: any) {
      if (!String(err?.message || '').toLowerCase().includes('cancel')) {
        onNotify(err?.message || '開啟相機失敗', true);
      }
    }
  };

  const handleSaveMedia = async (url: string, filename: string) => {
    setSavingMedia(true);
    try {
      const savedPath = await saveMediaToDevice(url, filename);
      onNotify(`已儲存至手機：${savedPath}`);
    } catch (err: any) {
      onNotify(err?.message || '儲存失敗', true);
    } finally {
      setSavingMedia(false);
    }
  };

  const handleShareMedia = async (url: string, filename: string, prompt?: string) => {
    setSavingMedia(true);
    try {
      await shareMediaFile(url, filename, prompt);
    } catch (err: any) {
      if (!String(err?.message || '').toLowerCase().includes('cancel')) {
        onNotify(err?.message || '分享失敗', true);
      }
    } finally {
      setSavingMedia(false);
    }
  };

  const sendOutputToMode = async (output: OutputMedia, targetTemplate: 'img2img' | 'img2vid') => {
    if (!activeServer || !latestResult) return;
    try {
      setUploading(true);
      const url = mediaUrl(latestResult.serverId, output);
      const resp = await fetch(url);
      const blob = await resp.blob();
      const file = new File([blob], output.filename, { type: blob.type || 'image/png' });
      const uploaded = await api.uploadMedia(activeServer.id, file);
      setMode('builtin');
      setTemplateId(targetTemplate);
      setParams((prev) => ({
        ...prev,
        inputImage: uploaded.name,
        inputImagePreviewUrl: uploaded.previewUrl,
        width: targetTemplate === 'img2vid' ? 832 : prev.width,
        height: targetTemplate === 'img2vid' ? 480 : prev.height,
      }));
      onNotify(targetTemplate === 'img2vid' ? '已載入至「圖生影片」，輸入動態描述即可開始製作影片！' : '已載入至「圖生圖」作為參考圖！');
    } catch (err: any) {
      onNotify(`無法載入圖片：${err.message}`, true);
    } finally {
      setUploading(false);
    }
  };

  const activeOutputs = latestResult?.outputs || [];
  const currentMedia: OutputMedia | null = activeOutputs[selectedOutputIdx] || activeOutputs[0] || null;
  const currentMediaUrl = currentMedia && latestResult ? mediaUrl(latestResult.serverId, currentMedia) : null;
  const progressPct = liveJob.maxStep > 0 ? Math.min(100, Math.round((liveJob.step / liveJob.maxStep) * 100)) : 0;

  const ratios = isVideoMode ? VIDEO_RATIOS : IMAGE_RATIOS;

  return (
    <div>
      {/* Mode Switcher */}
      <div className="mode-bar" role="tablist" aria-label="生成模式選擇">
        <button
          id="mode-txt2img"
          type="button"
          role="tab"
          aria-selected={mode === 'builtin' && templateId === 'txt2img'}
          className={`mode-tab ${mode === 'builtin' && templateId === 'txt2img' ? 'active' : ''}`}
          onClick={() => handleModeSwitch('builtin', 'txt2img')}
        >
          <ImageIcon size={16} /> 文生圖
        </button>
        <button
          id="mode-img2img"
          type="button"
          role="tab"
          aria-selected={mode === 'builtin' && templateId === 'img2img'}
          className={`mode-tab ${mode === 'builtin' && templateId === 'img2img' ? 'active' : ''}`}
          onClick={() => handleModeSwitch('builtin', 'img2img')}
        >
          <Wand2 size={16} /> 圖生圖
        </button>
        <button
          id="mode-txt2vid"
          type="button"
          role="tab"
          aria-selected={mode === 'builtin' && templateId === 'txt2vid'}
          className={`mode-tab ${mode === 'builtin' && templateId === 'txt2vid' ? 'active' : ''}`}
          onClick={() => handleModeSwitch('builtin', 'txt2vid')}
        >
          <Film size={16} /> 文生影片
        </button>
        <button
          id="mode-img2vid"
          type="button"
          role="tab"
          aria-selected={mode === 'builtin' && templateId === 'img2vid'}
          className={`mode-tab ${mode === 'builtin' && templateId === 'img2vid' ? 'active' : ''}`}
          onClick={() => handleModeSwitch('builtin', 'img2vid')}
        >
          <Play size={16} /> 圖生影片
        </button>
        <button
          id="mode-custom"
          type="button"
          role="tab"
          aria-selected={mode === 'custom'}
          className={`mode-tab ${mode === 'custom' ? 'active' : ''}`}
          onClick={() => handleModeSwitch('custom')}
        >
          <Layers size={16} /> 自訂工作流
          {customWorkflows.length > 0 && <span className="tag">{customWorkflows.length}</span>}
        </button>
      </div>

      <div className="studio-grid">
        {/* Left Composer Column */}
        <div className="composer-stack">
          {mode === 'builtin' ? (
            <>
              {/* Prompt Card */}
              <section className="panel">
                <div className="composer-stack">
                  {requiresImage && (
                    <div className="field">
                      <label htmlFor="ref-image-upload">
                        <span>{templateId === 'img2vid' ? '首幀參考圖片 (Start Frame)' : '參考圖片 (Input Image)'}</span>
                        <span style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={uploading}
                            onClick={() => handleCameraCapture()}
                          >
                            <Camera size={13} /> 相機直拍
                          </button>
                          {params.inputImage && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => setParams((p) => ({ ...p, inputImage: '', inputImagePreviewUrl: '' }))}
                            >
                              <X size={13} /> 清除
                            </button>
                          )}
                        </span>
                      </label>
                      <input
                        ref={cameraInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        hidden
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleFileUpload(f);
                          e.target.value = '';
                        }}
                      />
                      <div
                        className={`upload-zone ${dragOver ? 'drag-over' : ''}`}
                        onClick={() => fileInputRef.current?.click()}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragOver(true);
                        }}
                        onDragLeave={() => setDragOver(false)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setDragOver(false);
                          const f = e.dataTransfer.files?.[0];
                          if (f) handleFileUpload(f);
                        }}
                      >
                        <input
                          ref={fileInputRef}
                          id="ref-image-upload"
                          type="file"
                          accept="image/*"
                          hidden
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleFileUpload(f);
                            e.target.value = '';
                          }}
                        />
                        {params.inputImagePreviewUrl ? (
                          <div className="upload-preview">
                            <img src={params.inputImagePreviewUrl} alt="已上傳的參考圖" />
                            <div>
                              <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{params.inputImage}</div>
                              <div className="muted">點擊或拖曳新圖片即可替換</div>
                            </div>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                            <Upload size={22} color="var(--accent)" />
                            <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                              {uploading ? '正在上傳至家裡 ComfyUI...' : '點擊選擇或拖曳圖片至此'}
                            </div>
                            <div className="muted">支援 PNG / JPG / WebP，將直接傳送至 ComfyUI input 目錄</div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="field">
                    <label htmlFor="studio-prompt">
                      <span>{isVideoMode ? '影片場景與運鏡提示詞 (Prompt)' : '畫面描述提示詞 (Prompt)'}</span>
                      <span className="muted" style={{ fontSize: '0.75rem' }}>Ctrl + Enter 立即生成</span>
                    </label>
                    <textarea
                      id="studio-prompt"
                      className="textarea prompt-textarea"
                      placeholder={
                        isVideoMode
                          ? '例如：鏡頭緩慢往前推進，台北雨夜巷弄暖色燈籠輕輕晃動，電影級光影，流暢自然...'
                          : '例如：台北雨夜霓虹巷弄，暖橘色燈籠倒映在濕潤石板路，35mm 底片攝影，高解析度細節...'
                      }
                      value={params.prompt}
                      onChange={(e) => setParams((p) => ({ ...p, prompt: e.target.value }))}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !liveJob.active) {
                          e.preventDefault();
                          onGenerate();
                        }
                      }}
                    />
                    <div className="quick-chips">
                      {PROMPT_SUGGESTIONS[isVideoMode ? 'video' : 'image'].map((text, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="chip"
                          onClick={() => setParams((p) => ({ ...p, prompt: text }))}
                        >
                          <Sparkles size={11} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                          靈感 {idx + 1}
                        </button>
                      ))}
                    </div>
                    <PromptToolkit
                      currentPrompt={params.prompt}
                      onAppendTag={(tag) =>
                        setParams((p) => ({
                          ...p,
                          prompt: p.prompt.trim() ? `${p.prompt.trim()}, ${tag}` : tag,
                        }))
                      }
                      onApplyPrompt={(text) => setParams((p) => ({ ...p, prompt: text }))}
                      onApplyNegative={(neg) => setParams((p) => ({ ...p, negativePrompt: neg }))}
                      onNotify={onNotify}
                    />
                  </div>

                  {/* Primary Action CTA */}
                  <div className="cta-bar">
                    <button
                      id="btn-generate"
                      type="button"
                      className="btn btn-primary btn-lg"
                      disabled={liveJob.active || uploading}
                      onClick={onGenerate}
                    >
                      <Send size={17} />
                      {liveJob.active
                        ? `家裡 PC 運算中 (${progressPct}%)`
                        : isVideoMode
                          ? '送出至家裡 PC 製作影片'
                          : '送出至家裡 PC 生成圖片'}
                    </button>
                    {liveJob.active && (
                      <button
                        id="btn-cancel-job"
                        type="button"
                        className="btn btn-danger btn-lg"
                        onClick={onCancel}
                      >
                        <Square size={15} /> 中斷
                      </button>
                    )}
                  </div>
                </div>
              </section>

              {/* Parameters Panel */}
              <section className="panel">
                <button
                  type="button"
                  className="collapsible-header"
                  aria-expanded={showAdvanced}
                  onClick={() => setShowAdvanced((v) => !v)}
                >
                  <span>模型與生成參數</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span className="tag mono">
                      {params.width}×{params.height}
                      {isVideoMode ? ` · ${params.frames}f` : ''}
                    </span>
                    {showAdvanced ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
                  </span>
                </button>

                {showAdvanced && (
                  <div className="composer-stack" style={{ marginTop: 16 }}>
                    {/* Aspect Ratio Pills */}
                    <div className="field">
                      <label>畫布比例預設</label>
                      <div className="quick-chips" style={{ marginTop: 0 }}>
                        {ratios.map((r) => {
                          const isSelected = params.width === r.w && params.height === r.h;
                          return (
                            <button
                              key={r.label}
                              type="button"
                              className={`chip ${isSelected ? 'active' : ''}`}
                              onClick={() => setParams((p) => ({ ...p, width: r.w, height: r.h }))}
                            >
                              {r.label} ({r.w}×{r.h})
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Models Auto-fetched from ComfyUI */}
                    <div className="param-grid">
                      {!isVideoMode ? (
                        <div className="field param-full">
                          <label htmlFor="sel-checkpoint">
                            <span>主模型 Checkpoint</span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={modelsLoading}
                              onClick={onRefreshModels}
                              title="從家裡 ComfyUI 重新讀取已安裝模型"
                            >
                              <RefreshCw size={12} /> {modelsLoading ? '讀取中...' : '同步模型清單'}
                            </button>
                          </label>
                          <select
                            id="sel-checkpoint"
                            className="select"
                            value={params.checkpoint}
                            onChange={(e) => setParams((p) => ({ ...p, checkpoint: e.target.value }))}
                          >
                            {(models?.checkpoints?.length ? models.checkpoints : [params.checkpoint]).map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <>
                          <div className="field param-full">
                            <label htmlFor="sel-unet">
                              <span>影片模型 (UNET / Diffusion)</span>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                disabled={modelsLoading}
                                onClick={onRefreshModels}
                              >
                                <RefreshCw size={12} /> 同步模型
                              </button>
                            </label>
                            <select
                              id="sel-unet"
                              className="select"
                              value={params.unet}
                              onChange={(e) => setParams((p) => ({ ...p, unet: e.target.value }))}
                            >
                              {(models?.unets?.length ? models.unets : [params.unet]).map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label htmlFor="sel-clip">文字編碼器 (CLIP)</label>
                            <select
                              id="sel-clip"
                              className="select"
                              value={params.clip}
                              onChange={(e) => setParams((p) => ({ ...p, clip: e.target.value }))}
                            >
                              {(models?.clips?.length ? models.clips : [params.clip]).map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label htmlFor="sel-video-vae">影片 VAE</label>
                            <select
                              id="sel-video-vae"
                              className="select"
                              value={params.videoVae}
                              onChange={(e) => setParams((p) => ({ ...p, videoVae: e.target.value }))}
                            >
                              {(models?.vaes?.length ? models.vaes : [params.videoVae]).map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          </div>
                        </>
                      )}

                      <div className="field">
                        <label htmlFor="sel-lora">LoRA 風格微調</label>
                        <select
                          id="sel-lora"
                          className="select"
                          value={params.lora}
                          onChange={(e) => setParams((p) => ({ ...p, lora: e.target.value }))}
                        >
                          <option value="none">不使用 LoRA</option>
                          {(models?.loras || []).map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>

                      {params.lora !== 'none' ? (
                        <div className="field">
                          <label htmlFor="rng-lora">
                            <span>LoRA 權重</span>
                            <span className="field-value-mono">{params.loraStrength.toFixed(2)}</span>
                          </label>
                          <input
                            id="rng-lora"
                            type="range"
                            min={0}
                            max={1.5}
                            step={0.05}
                            value={params.loraStrength}
                            onChange={(e) => setParams((p) => ({ ...p, loraStrength: Number(e.target.value) }))}
                          />
                        </div>
                      ) : !isVideoMode ? (
                        <div className="field">
                          <label htmlFor="sel-vae">VAE 解碼器</label>
                          <select
                            id="sel-vae"
                            className="select"
                            value={params.vae}
                            onChange={(e) => setParams((p) => ({ ...p, vae: e.target.value }))}
                          >
                            <option value="auto">跟隨主模型內建 VAE</option>
                            {(models?.vaes || []).map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <div className="field">
                          <label>預估片長</label>
                          <div className="input mono" style={{ opacity: 0.85 }}>
                            ≈ {(params.frames / Math.max(1, params.fps)).toFixed(1)} 秒
                          </div>
                        </div>
                      )}

                      {isVideoMode && (
                        <>
                          <div className="field">
                            <label htmlFor="rng-frames">
                              <span>影片影格數 (Frames)</span>
                              <span className="field-value-mono">{params.frames}</span>
                            </label>
                            <input
                              id="rng-frames"
                              type="range"
                              min={17}
                              max={121}
                              step={4}
                              value={params.frames}
                              onChange={(e) => setParams((p) => ({ ...p, frames: Number(e.target.value) }))}
                            />
                          </div>
                          <div className="field">
                            <label htmlFor="rng-fps">
                              <span>影格率 (FPS)</span>
                              <span className="field-value-mono">{params.fps} fps</span>
                            </label>
                            <input
                              id="rng-fps"
                              type="range"
                              min={8}
                              max={30}
                              step={1}
                              value={params.fps}
                              onChange={(e) => setParams((p) => ({ ...p, fps: Number(e.target.value) }))}
                            />
                          </div>
                        </>
                      )}

                      <div className="field">
                        <label htmlFor="rng-steps">
                          <span>採樣步數 (Steps)</span>
                          <span className="field-value-mono">{params.steps}</span>
                        </label>
                        <input
                          id="rng-steps"
                          type="range"
                          min={4}
                          max={60}
                          step={1}
                          value={params.steps}
                          onChange={(e) => setParams((p) => ({ ...p, steps: Number(e.target.value) }))}
                        />
                      </div>

                      <div className="field">
                        <label htmlFor="rng-cfg">
                          <span>引導強度 (CFG)</span>
                          <span className="field-value-mono">{params.cfg}</span>
                        </label>
                        <input
                          id="rng-cfg"
                          type="range"
                          min={1}
                          max={15}
                          step={0.5}
                          value={params.cfg}
                          onChange={(e) => setParams((p) => ({ ...p, cfg: Number(e.target.value) }))}
                        />
                      </div>

                      {templateId === 'img2img' && (
                        <div className="field param-full">
                          <label htmlFor="rng-denoise">
                            <span>重繪幅度 (Denoise — 越低越貼近原圖)</span>
                            <span className="field-value-mono">{params.denoise.toFixed(2)}</span>
                          </label>
                          <input
                            id="rng-denoise"
                            type="range"
                            min={0.1}
                            max={1}
                            step={0.05}
                            value={params.denoise}
                            onChange={(e) => setParams((p) => ({ ...p, denoise: Number(e.target.value) }))}
                          />
                        </div>
                      )}

                      <div className="field">
                        <label htmlFor="sel-sampler">採樣器 (Sampler)</label>
                        <select
                          id="sel-sampler"
                          className="select"
                          value={params.samplerName}
                          onChange={(e) => setParams((p) => ({ ...p, samplerName: e.target.value }))}
                        >
                          {(models?.samplers?.length ? models.samplers : ['euler', 'dpmpp_2m', 'uni_pc']).map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="field">
                        <label htmlFor="sel-scheduler">排程器 (Scheduler)</label>
                        <select
                          id="sel-scheduler"
                          className="select"
                          value={params.scheduler}
                          onChange={(e) => setParams((p) => ({ ...p, scheduler: e.target.value }))}
                        >
                          {(models?.schedulers?.length ? models.schedulers : ['normal', 'karras', 'simple']).map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="field param-full">
                        <label htmlFor="inp-seed">
                          <span>隨機種子 (Seed)</span>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={params.randomizeSeed}
                              onChange={(e) => setParams((p) => ({ ...p, randomizeSeed: e.target.checked }))}
                            />
                            <span>每次隨機</span>
                          </label>
                        </label>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <input
                            id="inp-seed"
                            type="number"
                            className="input mono"
                            disabled={params.randomizeSeed}
                            placeholder="隨機產生"
                            value={params.randomizeSeed ? '' : params.seed}
                            onChange={(e) => setParams((p) => ({ ...p, seed: Number(e.target.value) || 0 }))}
                          />
                          <button
                            type="button"
                            className="btn"
                            title="產生新種子碼"
                            onClick={() =>
                              setParams((p) => ({
                                ...p,
                                randomizeSeed: false,
                                seed: Math.floor(Math.random() * 999_999_999_999),
                              }))
                            }
                          >
                            <Dices size={16} />
                          </button>
                        </div>
                      </div>

                      <div className="field param-full">
                        <label htmlFor="inp-neg">負向提示詞 (Negative Prompt)</label>
                        <textarea
                          id="inp-neg"
                          className="textarea"
                          style={{ minHeight: 68 }}
                          value={params.negativePrompt}
                          onChange={(e) => setParams((p) => ({ ...p, negativePrompt: e.target.value }))}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </>
          ) : (
            /* Custom Imported ComfyUI API JSON Workflow Form */
            <section className="panel">
              {customWorkflows.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '28px 12px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                  <Layers size={30} color="var(--accent)" />
                  <div style={{ fontWeight: 600 }}>尚未匯入自訂 ComfyUI API Workflow</div>
                  <p className="muted" style={{ margin: 0, maxWidth: 340 }}>
                    你可以把家裡 ComfyUI 慣用的 Flux / Wan2.1 / ControlNet 工作流匯出成 API JSON，系統會自動產生手機專用的操作表單。
                  </p>
                  <button type="button" className="btn btn-primary" onClick={onOpenWorkflowsTab}>
                    前往匯入 Workflow JSON
                  </button>
                </div>
              ) : (
                <div className="composer-stack">
                  <div className="field">
                    <label htmlFor="sel-custom-wf">選擇已儲存的自訂工作流</label>
                    <select
                      id="sel-custom-wf"
                      className="select"
                      value={activeCustomWf?.id || ''}
                      onChange={(e) => setSelectedWorkflowId(e.target.value)}
                    >
                      {customWorkflows.map((wf) => (
                        <option key={wf.id} value={wf.id}>
                          {wf.name} ({wf.mediaType === 'video' ? '影片' : '圖片'} · {wf.nodeCount} 節點)
                        </option>
                      ))}
                    </select>
                  </div>

                  {activeCustomWf &&
                    activeCustomWf.fields
                      .filter((f) => f.exposed)
                      .map((field) => {
                        const val = customValues[field.id] !== undefined ? customValues[field.id] : field.defaultValue;
                        if (field.type === 'textarea') {
                          return (
                            <div key={field.id} className="field">
                              <label htmlFor={`cf-${field.id}`}>{field.label}</label>
                              <textarea
                                id={`cf-${field.id}`}
                                className="textarea"
                                value={String(val ?? '')}
                                onChange={(e) => setCustomValues((p) => ({ ...p, [field.id]: e.target.value }))}
                              />
                            </div>
                          );
                        }
                        if (field.type === 'image') {
                          const preview = customValues[`__preview_${field.id}`];
                          return (
                            <div key={field.id} className="field">
                              <label>{field.label}</label>
                              <label className="upload-zone" style={{ display: 'block' }}>
                                <input
                                  type="file"
                                  accept="image/*,video/*"
                                  hidden
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) handleFileUpload(f, field.id);
                                  }}
                                />
                                {preview ? (
                                  <div className="upload-preview">
                                    <img src={preview} alt="已上傳輸入媒體" />
                                    <div>
                                      <div style={{ fontWeight: 600 }}>{String(val)}</div>
                                      <div className="muted">點擊更換圖片</div>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="muted">點擊上傳檔案（目前檔名：{String(val || '尚未選擇')}）</div>
                                )}
                              </label>
                            </div>
                          );
                        }
                        if (field.type === 'model' && field.modelCategory) {
                          const options = models?.[field.modelCategory] || [];
                          const merged = options.includes(String(val)) ? options : [String(val), ...options];
                          return (
                            <div key={field.id} className="field">
                              <label htmlFor={`cf-${field.id}`}>{field.label}</label>
                              <select
                                id={`cf-${field.id}`}
                                className="select"
                                value={String(val ?? '')}
                                onChange={(e) => setCustomValues((p) => ({ ...p, [field.id]: e.target.value }))}
                              >
                                {merged.filter(Boolean).map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            </div>
                          );
                        }
                        if (field.type === 'seed') {
                          return (
                            <div key={field.id} className="field">
                              <label htmlFor={`cf-${field.id}`}>{field.label}（填 -1 代表隨機）</label>
                              <div style={{ display: 'flex', gap: 8 }}>
                                <input
                                  id={`cf-${field.id}`}
                                  type="number"
                                  className="input mono"
                                  value={Number(val ?? -1)}
                                  onChange={(e) => setCustomValues((p) => ({ ...p, [field.id]: Number(e.target.value) }))}
                                />
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => setCustomValues((p) => ({ ...p, [field.id]: -1 }))}
                                >
                                  <Dices size={16} /> 隨機
                                </button>
                              </div>
                            </div>
                          );
                        }
                        if (field.type === 'boolean') {
                          return (
                            <label key={field.id} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={Boolean(val)}
                                onChange={(e) => setCustomValues((p) => ({ ...p, [field.id]: e.target.checked }))}
                              />
                              <span>{field.label}</span>
                            </label>
                          );
                        }
                        return (
                          <div key={field.id} className="field">
                            <label htmlFor={`cf-${field.id}`}>{field.label}</label>
                            <input
                              id={`cf-${field.id}`}
                              type={field.type === 'number' ? 'number' : 'text'}
                              step={field.step || 'any'}
                              className="input"
                              value={val ?? ''}
                              onChange={(e) =>
                                setCustomValues((p) => ({
                                  ...p,
                                  [field.id]: field.type === 'number' ? Number(e.target.value) : e.target.value,
                                }))
                              }
                            />
                          </div>
                        );
                      })}

                  <div className="cta-bar">
                    <button
                      type="button"
                      className="btn btn-primary btn-lg"
                      disabled={liveJob.active || uploading}
                      onClick={onGenerate}
                    >
                      <Send size={17} />
                      {liveJob.active ? `家裡 PC 執行中 (${progressPct}%)` : '執行此自訂工作流'}
                    </button>
                    {liveJob.active && (
                      <button type="button" className="btn btn-danger btn-lg" onClick={onCancel}>
                        <Square size={15} /> 中斷
                      </button>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>

        {/* Right Live Output Stage */}
        <section className="panel stage-panel" aria-label="即時生成預覽區">
          <div className="panel-title">
            <span>即時預覽與成果</span>
            {latestResult?.resolvedSeed && !liveJob.active && (
              <span className="tag mono">Seed {latestResult.resolvedSeed}</span>
            )}
          </div>

          <div className="stage-viewport">
            {liveJob.active && liveJob.previewDataUrl ? (
              <img className="stage-media" src={liveJob.previewDataUrl} alt="即時潛空間預覽圖" />
            ) : currentMedia && currentMediaUrl ? (
              currentMedia.isVideoTag ? (
                <video
                  key={currentMediaUrl}
                  className="stage-media"
                  src={currentMediaUrl}
                  controls
                  autoPlay
                  loop
                  muted
                  playsInline
                />
              ) : (
                <img
                  key={currentMediaUrl}
                  className="stage-media"
                  src={currentMediaUrl}
                  alt={latestResult?.prompt || '生成的 AI 作品'}
                />
              )
            ) : (
              <div className="stage-empty">
                <div className="brand-mark" style={{ width: 52, height: 52, borderRadius: 14 }}>
                  {isVideoMode ? <Film size={24} /> : <ImageIcon size={24} />}
                </div>
                <div style={{ fontWeight: 600, fontSize: '0.98rem' }}>
                  輸入提示詞，家裡 PC 立即開始渲染
                </div>
                <p className="muted" style={{ margin: 0 }}>
                  目前連線目標：<strong>{activeServer?.name || '尚未選擇'}</strong>。
                  生成時會透過 WebSocket 即時顯示節點進度與潛空間預覽畫面。
                </p>
              </div>
            )}

            {/* Live Progress Overlay */}
            {liveJob.active && (
              <div className="stage-progress-overlay" aria-live="polite">
                <div className="telemetry-row">
                  <span style={{ fontWeight: 600, fontSize: '0.86rem' }}>
                    {liveJob.nodeLabel || liveJob.statusText}
                  </span>
                  <span className="mono" style={{ fontSize: '0.8rem', color: 'var(--accent)' }}>
                    {liveJob.maxStep > 0 ? `${liveJob.step} / ${liveJob.maxStep} (${progressPct}%)` : '準備中...'}
                  </span>
                </div>
                <progress
                  className="native-progress"
                  value={liveJob.maxStep > 0 ? liveJob.step : undefined}
                  max={liveJob.maxStep > 0 ? liveJob.maxStep : 100}
                />
              </div>
            )}
          </div>

          {liveJob.error && (
            <div className="tag tag-danger" style={{ padding: '10px 14px', borderRadius: 10 }}>
              執行失敗：{liveJob.error}
            </div>
          )}

          {/* Multi-output thumbnail strip */}
          {activeOutputs.length > 1 && (
            <div className="thumbs-strip">
              {activeOutputs.map((out, idx) => (
                <button
                  key={`${out.filename}-${idx}`}
                  type="button"
                  className={`thumb-btn ${idx === selectedOutputIdx ? 'active' : ''}`}
                  onClick={() => setSelectedOutputIdx(idx)}
                >
                  <img src={mediaUrl(latestResult!.serverId, out)} alt={`成果 ${idx + 1}`} />
                </button>
              ))}
            </div>
          )}

          {/* Post-generation Quick Actions */}
          {currentMedia && latestResult && currentMediaUrl && (
            <div className="stage-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={savingMedia}
                onClick={() => handleSaveMedia(currentMediaUrl, currentMedia.filename)}
              >
                <Download size={14} /> {savingMedia ? '處理中...' : '存到手機'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={savingMedia}
                onClick={() => handleShareMedia(currentMediaUrl, currentMedia.filename, latestResult.prompt)}
              >
                <Share2 size={14} /> 分享
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => lightboxRef.current?.showModal()}
              >
                <Maximize2 size={14} /> 全螢幕檢視
              </button>
              {currentMedia.mediaType === 'image' && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={uploading}
                    onClick={() => sendOutputToMode(currentMedia, 'img2img')}
                  >
                    <Wand2 size={14} /> 送去圖生圖
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={uploading}
                    onClick={() => sendOutputToMode(currentMedia, 'img2vid')}
                  >
                    <Film size={14} /> 轉成圖生影片
                  </button>
                </>
              )}
              {latestResult.resolvedSeed && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(String(latestResult.resolvedSeed));
                    onNotify('已複製 Seed 種子碼');
                  }}
                >
                  <Copy size={13} /> 複製 Seed
                </button>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Native Lightbox Dialog */}
      <dialog ref={lightboxRef} {...({ closedby: 'any' } as any)} aria-labelledby="studio-lightbox-title">
        <div className="dialog-header">
          <h1 id="studio-lightbox-title">作品預覽</h1>
          <form method="dialog">
            <button type="submit" className="icon-btn" aria-label="關閉預覽">
              <X size={16} />
            </button>
          </form>
        </div>
        <div className="dialog-body" style={{ display: 'grid', placeItems: 'center', background: 'var(--bg-stage)' }}>
          {currentMedia && currentMediaUrl &&
            (currentMedia.isVideoTag ? (
              <video src={currentMediaUrl} controls autoPlay loop style={{ maxWidth: '100%', maxHeight: '75dvh' }} />
            ) : (
              <img src={currentMediaUrl} alt={latestResult?.prompt || '預覽圖'} style={{ maxWidth: '100%', maxHeight: '75dvh' }} />
            ))}
        </div>
      </dialog>
    </div>
  );
}
