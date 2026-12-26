import { useState } from 'react';
import { Bookmark, BookmarkPlus, ChevronDown, ChevronUp, ShieldAlert, Tag, Trash2 } from 'lucide-react';

interface SavedPrompt {
  id: string;
  label: string;
  prompt: string;
}

const SAVED_PROMPTS_KEY = 'comfystudio_saved_prompts_v1';

const STYLE_TAGS = [
  { label: '高畫質大師', value: 'masterpiece, best quality, ultra detailed, 8k' },
  { label: '電影光影', value: 'cinematic lighting, dramatic shadows, volumetric light' },
  { label: '寫實人像', value: 'photorealistic, 85mm lens, shallow depth of field, natural skin texture' },
  { label: '35mm 底片', value: '35mm film photography, Kodak Portra 400, subtle grain' },
  { label: '日系動漫', value: 'anime style, cel shading, vibrant colors, studio quality' },
  { label: '賽博龐克', value: 'cyberpunk, neon lights, wet asphalt reflections, rain' },
  { label: '自然柔和', value: 'soft golden hour sunlight, warm atmosphere, peaceful mood' },
  { label: '運鏡推進(影)', value: 'slow smooth camera push-in, fluid motion, stable framing' },
];

const NEGATIVE_PRESETS = [
  {
    label: '寫實防崩壞',
    value: 'low quality, blurry, watermark, text, logo, deformed, bad anatomy, extra fingers, mutated hands, ugly, out of focus',
  },
  {
    label: '動漫防崩壞',
    value: 'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, cropped, worst quality, jpeg artifacts, signature',
  },
  {
    label: '影片防閃爍',
    value: 'flickering, static, morphing, distorted face, blurry, low quality, jitter, watermark, text, deformed limbs',
  },
];

function loadSavedPrompts(): SavedPrompt[] {
  try {
    const raw = localStorage.getItem(SAVED_PROMPTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

interface PromptToolkitProps {
  currentPrompt: string;
  onAppendTag: (tag: string) => void;
  onApplyPrompt: (prompt: string) => void;
  onApplyNegative: (neg: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function PromptToolkit({
  currentPrompt,
  onAppendTag,
  onApplyPrompt,
  onApplyNegative,
  onNotify,
}: PromptToolkitProps) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<SavedPrompt[]>(() => loadSavedPrompts());

  const saveCurrent = () => {
    const trimmed = currentPrompt.trim();
    if (!trimmed) {
      onNotify('請先輸入提示詞再收藏', true);
      return;
    }
    const item: SavedPrompt = {
      id: `sp_${Date.now()}`,
      label: trimmed.slice(0, 18) + (trimmed.length > 18 ? '…' : ''),
      prompt: trimmed,
    };
    const next = [item, ...saved].slice(0, 30);
    setSaved(next);
    try {
      localStorage.setItem(SAVED_PROMPTS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    onNotify('已收藏至常用提示詞！');
  };

  const removeSaved = (id: string) => {
    const next = saved.filter((s) => s.id !== id);
    setSaved(next);
    try {
      localStorage.setItem(SAVED_PROMPTS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  return (
    <div style={{ marginTop: 8, borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ padding: '4px 8px', fontSize: '0.8rem' }}
          onClick={() => setOpen((v) => !v)}
        >
          <Tag size={13} />
          <span>快捷標籤與常用範本</span>
          {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ padding: '4px 8px', fontSize: '0.78rem' }}
          onClick={saveCurrent}
        >
          <BookmarkPlus size={13} /> 收藏目前提示詞
        </button>
      </div>

      {open && (
        <div className="composer-stack" style={{ marginTop: 10, gap: 10 }}>
          <div>
            <div className="muted" style={{ fontSize: '0.75rem', marginBottom: 5 }}>
              點選附加風格 / 光影 / 畫質標籤：
            </div>
            <div className="quick-chips" style={{ marginTop: 0 }}>
              {STYLE_TAGS.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  className="chip"
                  onClick={() => onAppendTag(t.value)}
                >
                  + {t.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="muted" style={{ fontSize: '0.75rem', marginBottom: 5, display: 'flex', alignItems: 'center', gap: 4 }}>
              <ShieldAlert size={12} /> 一鍵套用負向提示詞：
            </div>
            <div className="quick-chips" style={{ marginTop: 0 }}>
              {NEGATIVE_PRESETS.map((n) => (
                <button
                  key={n.label}
                  type="button"
                  className="chip"
                  onClick={() => {
                    onApplyNegative(n.value);
                    onNotify(`已套用「${n.label}」負向提示詞`);
                  }}
                >
                  {n.label}
                </button>
              ))}
            </div>
          </div>

          {saved.length > 0 && (
            <div>
              <div className="muted" style={{ fontSize: '0.75rem', marginBottom: 5, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Bookmark size={12} /> 我收藏的常用提示詞：
              </div>
              <div className="quick-chips" style={{ marginTop: 0 }}>
                {saved.map((item) => (
                  <span
                    key={item.id}
                    className="chip"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, paddingRight: 6 }}
                  >
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={() => onApplyPrompt(item.prompt)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') onApplyPrompt(item.prompt);
                      }}
                    >
                      {item.label}
                    </span>
                    <button
                      type="button"
                      aria-label="刪除收藏"
                      onClick={() => removeSaved(item.id)}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'inherit',
                        cursor: 'pointer',
                        padding: 0,
                        display: 'inline-flex',
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
