import { useState } from 'react';
import { Check, Code2, Film, Image as ImageIcon, Play, Plus, Trash2, Upload } from 'lucide-react';
import { api } from '../api';
import type { CustomWorkflow, WorkflowField } from '../types';

interface WorkflowsViewProps {
  workflows: CustomWorkflow[];
  onWorkflowsChange: (list: CustomWorkflow[]) => void;
  onUseWorkflow: (workflow: CustomWorkflow) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

const SAMPLE_FLUX_API_JSON = {
  '6': {
    class_type: 'CLIPTextEncode',
    _meta: { title: 'Flux 正向提示詞' },
    inputs: {
      text: 'A cinematic portrait under warm golden hour sunlight, shallow depth of field, Kodak Portra 400',
      clip: ['11', 0],
    },
  },
  '10': {
    class_type: 'VAELoader',
    _meta: { title: 'Flux VAE' },
    inputs: { vae_name: 'ae.safetensors' },
  },
  '11': {
    class_type: 'DualCLIPLoader',
    _meta: { title: 'Dual CLIP' },
    inputs: { clip_name1: 't5xxl_fp8_e4m3fn.safetensors', clip_name2: 'clip_l.safetensors', type: 'flux' },
  },
  '12': {
    class_type: 'UNETLoader',
    _meta: { title: 'Flux UNET 模型' },
    inputs: { unet_name: 'flux1-dev-fp8.safetensors', weight_dtype: 'fp8_e4m3fn' },
  },
  '27': {
    class_type: 'EmptySD3LatentImage',
    _meta: { title: '畫布尺寸' },
    inputs: { width: 1024, height: 1024, batch_size: 1 },
  },
  '31': {
    class_type: 'KSampler',
    _meta: { title: '採樣器' },
    inputs: {
      seed: -1,
      steps: 20,
      cfg: 1.0,
      sampler_name: 'euler',
      scheduler: 'simple',
      denoise: 1.0,
      model: ['12', 0],
      positive: ['6', 0],
      negative: ['6', 0],
      latent_image: ['27', 0],
    },
  },
  '8': {
    class_type: 'VAEDecode',
    _meta: { title: 'VAE 解碼' },
    inputs: { samples: ['31', 0], vae: ['10', 0] },
  },
  '9': {
    class_type: 'SaveImage',
    _meta: { title: '儲存成果' },
    inputs: { filename_prefix: 'ComfyStudio_Flux', images: ['8', 0] },
  },
};

export function WorkflowsView({ workflows, onWorkflowsChange, onUseWorkflow, onNotify }: WorkflowsViewProps) {
  const [rawJson, setRawJson] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [parsed, setParsed] = useState<{
    nodeCount: number;
    mediaType: 'image' | 'video';
    fields: WorkflowField[];
    apiJson: Record<string, unknown>;
  } | null>(null);
  const [wfName, setWfName] = useState('');
  const [wfDesc, setWfDesc] = useState('');
  const [wfMediaType, setWfMediaType] = useState<'image' | 'video'>('image');

  const runParse = async (text: string, defaultName?: string) => {
    setParsing(true);
    try {
      const res = await api.parseWorkflow(text);
      setParsed({
        nodeCount: res.nodeCount,
        mediaType: res.mediaType,
        fields: res.fields,
        apiJson: res.apiJson,
      });
      setWfMediaType(res.mediaType);
      if (defaultName) {
        setWfName(defaultName);
      } else if (!wfName) {
        setWfName(res.mediaType === 'video' ? '我的影片工作流' : '我的生圖工作流');
      }
      onNotify(`成功解析 ${res.nodeCount} 個節點，偵測到 ${res.fields.length} 個可調參數！`);
    } catch (err: any) {
      setParsed(null);
      onNotify(err.message || 'JSON 解析失敗', true);
    } finally {
      setParsing(false);
    }
  };

  const handleFileLoad = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setRawJson(content);
      runParse(content, file.name.replace(/\.json$/i, ''));
    };
    reader.readAsText(file);
  };

  const toggleField = (id: string) => {
    if (!parsed) return;
    setParsed({
      ...parsed,
      fields: parsed.fields.map((f) => (f.id === id ? { ...f, exposed: !f.exposed } : f)),
    });
  };

  const renameField = (id: string, label: string) => {
    if (!parsed) return;
    setParsed({
      ...parsed,
      fields: parsed.fields.map((f) => (f.id === id ? { ...f, label } : f)),
    });
  };

  const handleSave = async () => {
    if (!parsed || !wfName.trim()) {
      onNotify('請先解析 JSON 並填寫工作流名稱', true);
      return;
    }
    setSaving(true);
    try {
      const res = await api.createWorkflow({
        name: wfName.trim(),
        description: wfDesc.trim(),
        mediaType: wfMediaType,
        apiJson: parsed.apiJson,
        fields: parsed.fields,
      });
      onWorkflowsChange(res.custom);
      setParsed(null);
      setRawJson('');
      setWfName('');
      setWfDesc('');
      onNotify(`已儲存工作流「${res.workflow.name}」，現在可在工作室直接使用！`);
    } catch (err: any) {
      onNotify(err.message || '儲存失敗', true);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (wf: CustomWorkflow) => {
    if (!window.confirm(`確定要刪除工作流「${wf.name}」？`)) return;
    try {
      const res = await api.deleteWorkflow(wf.id);
      onWorkflowsChange(res.custom);
      onNotify(`已刪除工作流「${wf.name}」`);
    } catch (err: any) {
      onNotify(err.message || '刪除失敗', true);
    }
  };

  return (
    <div className="split-grid">
      {/* Importer Panel */}
      <section className="panel composer-stack">
        <div className="panel-title">
          <span>匯入 ComfyUI API Workflow (JSON)</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              const sampleStr = JSON.stringify(SAMPLE_FLUX_API_JSON, null, 2);
              setRawJson(sampleStr);
              setWfDesc('範例 Flux API 工作流，展示自動偵測 Prompt、模型、尺寸與採樣參數');
              runParse(sampleStr, 'Flux.1 Dev 高畫質人像');
            }}
          >
            <Code2 size={14} /> 載入範例 JSON
          </button>
        </div>

        <p className="muted" style={{ margin: 0 }}>
          在 ComfyUI 右上角開啟 <strong>Dev Mode（開發者模式）</strong> 後，點擊 <strong>Save (API Format)</strong> 匯出 JSON。
          系統會自動辨識提示詞、參考圖片、模型下拉選單、尺寸與種子碼，轉換為手機易用的操作介面。
        </p>

        <label className="upload-zone" style={{ display: 'block' }}>
          <input
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFileLoad(f);
              e.target.value = '';
            }}
          />
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
            <Upload size={20} color="var(--accent)" />
            <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>選擇或拖曳 ComfyUI API JSON 檔案</div>
          </div>
        </label>

        <div className="field">
          <label htmlFor="wf-json-input">或直接貼上 API Format JSON</label>
          <textarea
            id="wf-json-input"
            className="textarea mono"
            style={{ minHeight: 130, fontSize: '0.8rem' }}
            placeholder='{"3": {"class_type": "KSampler", "inputs": {...}}, ...}'
            value={rawJson}
            onChange={(e) => setRawJson(e.target.value)}
          />
        </div>

        <button
          id="btn-parse-workflow"
          type="button"
          className="btn"
          disabled={!rawJson.trim() || parsing}
          onClick={() => runParse(rawJson)}
        >
          {parsing ? '解析節點中...' : '自動解析可調參數'}
        </button>

        {parsed && (
          <div className="composer-stack" style={{ paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
            <div className="param-grid">
              <div className="field">
                <label htmlFor="wf-name">工作流名稱</label>
                <input
                  id="wf-name"
                  className="input"
                  value={wfName}
                  onChange={(e) => setWfName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="wf-type">輸出媒體類型</label>
                <select
                  id="wf-type"
                  className="select"
                  value={wfMediaType}
                  onChange={(e) => setWfMediaType(e.target.value as 'image' | 'video')}
                >
                  <option value="image">圖片 (Image)</option>
                  <option value="video">影片 (Video)</option>
                </select>
              </div>
              <div className="field param-full">
                <label htmlFor="wf-desc">備註說明（選填）</label>
                <input
                  id="wf-desc"
                  className="input"
                  placeholder="例如：需安裝 Wan2.1 + VideoHelperSuite 節點"
                  value={wfDesc}
                  onChange={(e) => setWfDesc(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label>
                <span>勾選要顯示在手機操作表單的參數（共 {parsed.fields.filter((f) => f.exposed).length} 項）</span>
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
                {parsed.fields.map((field) => (
                  <div key={field.id} className="wf-field-row">
                    <input
                      type="checkbox"
                      checked={field.exposed}
                      onChange={() => toggleField(field.id)}
                      aria-label={`顯示 ${field.label}`}
                    />
                    <input
                      className="input"
                      style={{ padding: '5px 9px', fontSize: '0.84rem' }}
                      value={field.label}
                      onChange={(e) => renameField(field.id, e.target.value)}
                    />
                    <span className="tag mono">
                      #{field.nodeId} · {field.type}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <button
              id="btn-save-workflow"
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={handleSave}
            >
              <Plus size={16} /> {saving ? '儲存中...' : '儲存到我的工作流庫'}
            </button>
          </div>
        )}
      </section>

      {/* Saved Custom Workflows Library */}
      <section className="panel composer-stack">
        <div className="panel-title">
          <span>已儲存的自訂工作流</span>
          <span className="tag mono">{workflows.length} 組</span>
        </div>

        {workflows.length === 0 ? (
          <div style={{ padding: '36px 12px', textAlign: 'center' }} className="muted">
            還沒有儲存任何自訂工作流。可在左側點選「載入範例 JSON」體驗，或上傳你家裡 ComfyUI 的 API JSON！
          </div>
        ) : (
          <div className="composer-stack">
            {workflows.map((wf) => (
              <div key={wf.id} className="server-card">
                <div className="telemetry-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {wf.mediaType === 'video' ? (
                      <Film size={17} color="var(--accent)" />
                    ) : (
                      <ImageIcon size={17} color="var(--accent)" />
                    )}
                    <strong>{wf.name}</strong>
                  </div>
                  <span className="tag mono">
                    {wf.nodeCount} 節點 · {wf.fields.filter((f) => f.exposed).length} 欄位
                  </span>
                </div>
                {wf.description && <div className="muted">{wf.description}</div>}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {wf.fields
                    .filter((f) => f.exposed)
                    .slice(0, 6)
                    .map((f) => (
                      <span key={f.id} className="tag">
                        <Check size={11} /> {f.label}
                      </span>
                    ))}
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => onUseWorkflow(wf)}>
                    <Play size={14} /> 在工作室開啟使用
                  </button>
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => handleDelete(wf)}>
                    <Trash2 size={14} /> 刪除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
