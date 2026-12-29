import type { BuiltinTemplate, CustomWorkflow, WorkflowField } from '../types';

export function resolveSeed(seed: unknown): number {
  const parsed = Number(seed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    const arr = new Uint32Array(2);
    crypto.getRandomValues(arr);
    // 14-digit positive integer safe in JS & ComfyUI
    const combined = (arr[0] % 99_999) * 1_000_000_000 + (arr[1] % 1_000_000_000);
    return Math.max(1, combined);
  }
  return Math.floor(parsed);
}

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    id: 'txt2img',
    name: '文生圖',
    subtitle: '輸入提示詞直接生成高畫質圖片',
    mediaType: 'image',
    requiresImage: false,
    description: '支援 SDXL / SD1.5 / Pony / Flux Checkpoint，可選掛載 LoRA 與調整構圖比例。',
  },
  {
    id: 'img2img',
    name: '圖生圖',
    subtitle: '上傳參考圖進行重繪、風格轉換或細節增強',
    mediaType: 'image',
    requiresImage: true,
    description: '透過重繪幅度 (Denoise) 控制保留原圖構圖的程度，適合修圖與風格轉繪。',
  },
  {
    id: 'txt2vid',
    name: '文生影片',
    subtitle: '輸入動態描述詞讓家裡 PC 渲染短影片',
    mediaType: 'video',
    requiresImage: false,
    description: '針對 Wan 2.1 設計的影片生成工作流（搭配 VHS_VideoCombine 輸出 MP4）。',
  },
  {
    id: 'img2vid',
    name: '圖生影片',
    subtitle: '讓靜態圖片動起來，生成流暢運鏡影片',
    mediaType: 'video',
    requiresImage: true,
    description: '上傳首幀圖片並描述鏡頭運動與主體動作，交給家裡 GPU 渲染 MP4 影片。',
  },
];

export function compileBuiltinTemplate(
  templateId: string,
  params: Record<string, any> = {}
): { promptGraph: Record<string, any>; resolvedSeed: number; mediaType: 'image' | 'video' } {
  const seed = resolveSeed(params.seed);
  const prompt = String(params.prompt || '').trim();
  const negativePrompt = String(
    params.negativePrompt ?? 'low quality, blurry, watermark, distorted, deformed, bad anatomy'
  ).trim();

  const width = Math.max(256, Math.min(2048, Number(params.width) || (templateId.includes('vid') ? 832 : 1024)));
  const height = Math.max(256, Math.min(2048, Number(params.height) || (templateId.includes('vid') ? 480 : 1024)));
  const steps = Math.max(1, Math.min(100, Number(params.steps) || (templateId.includes('vid') ? 24 : 28)));
  const cfg = Math.max(1, Math.min(20, Number(params.cfg) || (templateId.includes('vid') ? 6 : 7)));
  const samplerName = params.samplerName || 'euler';
  const scheduler = params.scheduler || 'normal';
  const batchSize = Math.max(1, Math.min(4, Number(params.batchSize) || 1));
  // 文生圖從空白 latent 開始，denoise 必須是 1；介面會一律帶上圖生圖用的 0.65
  const denoise = templateId === 'img2img' ? Math.max(0.05, Math.min(1, Number(params.denoise) || 0.65)) : 1;
  const checkpoint = params.checkpoint || 'juggernautXL_v9Rdphoto2Lightning.safetensors';
  const lora = params.lora && params.lora !== 'none' ? params.lora : null;
  const loraStrength = Number(params.loraStrength ?? 0.8);
  const vae = params.vae && params.vae !== 'auto' ? params.vae : null;
  const inputImage = params.inputImage || '';
  const frames = Math.max(9, Math.min(161, Number(params.frames) || 49));
  const fps = Math.max(8, Math.min(30, Number(params.fps) || 16));
  const unet = params.unet || 'wan2.1_t2v_1.3B_fp16.safetensors';
  const clip = params.clip || 'umt5_xxl_fp8_e4m3fn_scaled.safetensors';
  const videoVae = params.videoVae || 'wan_2.1_vae.safetensors';
  const filenamePrefix = `ComfyStudio_${templateId}`;

  if (templateId === 'txt2img' || templateId === 'img2img') {
    const graph: Record<string, any> = {
      '4': {
        class_type: 'CheckpointLoaderSimple',
        _meta: { title: '載入主模型 Checkpoint' },
        inputs: { ckpt_name: checkpoint },
      },
      '6': {
        class_type: 'CLIPTextEncode',
        _meta: { title: '正向提示詞 Positive Prompt' },
        inputs: { text: prompt, clip: ['4', 1] },
      },
      '7': {
        class_type: 'CLIPTextEncode',
        _meta: { title: '負向提示詞 Negative Prompt' },
        inputs: { text: negativePrompt, clip: ['4', 1] },
      },
      '3': {
        class_type: 'KSampler',
        _meta: { title: '採樣器 KSampler' },
        inputs: {
          seed,
          steps,
          cfg,
          sampler_name: samplerName,
          scheduler,
          denoise,
          model: ['4', 0],
          positive: ['6', 0],
          negative: ['7', 0],
          latent_image: ['5', 0],
        },
      },
      '8': {
        class_type: 'VAEDecode',
        _meta: { title: 'VAE 解碼' },
        inputs: { samples: ['3', 0], vae: ['4', 2] },
      },
      '9': {
        class_type: 'SaveImage',
        _meta: { title: '儲存圖片' },
        inputs: { filename_prefix: filenamePrefix, images: ['8', 0] },
      },
    };

    if (templateId === 'txt2img') {
      graph['5'] = {
        class_type: 'EmptyLatentImage',
        _meta: { title: '畫布尺寸' },
        inputs: { width, height, batch_size: batchSize },
      };
    } else {
      if (!inputImage) {
        throw new Error('圖生圖模式請先上傳一張參考圖片。');
      }
      graph['10'] = {
        class_type: 'LoadImage',
        _meta: { title: '載入參考圖片' },
        inputs: { image: inputImage },
      };
      graph['5'] = {
        class_type: 'VAEEncode',
        _meta: { title: '圖片編碼為 Latent' },
        inputs: { pixels: ['10', 0], vae: ['4', 2] },
      };
    }

    if (lora) {
      graph['12'] = {
        class_type: 'LoraLoader',
        _meta: { title: '載入 LoRA' },
        inputs: {
          lora_name: lora,
          strength_model: loraStrength,
          strength_clip: loraStrength,
          model: ['4', 0],
          clip: ['4', 1],
        },
      };
      graph['3'].inputs.model = ['12', 0];
      graph['6'].inputs.clip = ['12', 1];
      graph['7'].inputs.clip = ['12', 1];
    }

    if (vae) {
      graph['13'] = {
        class_type: 'VAELoader',
        _meta: { title: '外部 VAE' },
        inputs: { vae_name: vae },
      };
      graph['8'].inputs.vae = ['13', 0];
      if (templateId === 'img2img') {
        graph['5'].inputs.vae = ['13', 0];
      }
    }

    return { promptGraph: graph, resolvedSeed: seed, mediaType: 'image' };
  }

  if (templateId === 'txt2vid') {
    const graph: Record<string, any> = {
      '1': {
        class_type: 'UNETLoader',
        _meta: { title: '載入影片模型 UNET' },
        inputs: { unet_name: unet, weight_dtype: 'default' },
      },
      '2': {
        class_type: 'CLIPLoader',
        _meta: { title: '載入文字編碼器 CLIP' },
        inputs: { clip_name: clip, type: 'wan' },
      },
      '3': {
        class_type: 'VAELoader',
        _meta: { title: '載入影片 VAE' },
        inputs: { vae_name: videoVae },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        _meta: { title: '影片正向提示詞' },
        inputs: { text: prompt, clip: ['2', 0] },
      },
      '5': {
        class_type: 'CLIPTextEncode',
        _meta: { title: '影片負向提示詞' },
        inputs: { text: negativePrompt, clip: ['2', 0] },
      },
      '6': {
        class_type: 'EmptyHunyuanLatentVideo',
        _meta: { title: '影片畫布與影格數' },
        inputs: { width, height, length: frames, batch_size: 1 },
      },
      '7': {
        class_type: 'KSampler',
        _meta: { title: '影片採樣器 KSampler' },
        inputs: {
          seed,
          steps,
          cfg,
          sampler_name: samplerName,
          scheduler,
          denoise: 1.0,
          model: ['1', 0],
          positive: ['4', 0],
          negative: ['5', 0],
          latent_image: ['6', 0],
        },
      },
      '8': {
        class_type: 'VAEDecode',
        _meta: { title: '影片影格解碼' },
        inputs: { samples: ['7', 0], vae: ['3', 0] },
      },
      '9': {
        class_type: 'VHS_VideoCombine',
        _meta: { title: '合併輸出 MP4 影片' },
        inputs: {
          images: ['8', 0],
          frame_rate: fps,
          loop_count: 0,
          filename_prefix: filenamePrefix,
          format: 'video/h264-mp4',
          pix_fmt: 'yuv420p',
          crf: 19,
          save_metadata: true,
          pingpong: false,
          save_output: true,
        },
      },
    };

    if (lora) {
      graph['12'] = {
        class_type: 'LoraLoaderModelOnly',
        _meta: { title: '影片 LoRA' },
        inputs: { lora_name: lora, strength_model: loraStrength, model: ['1', 0] },
      };
      graph['7'].inputs.model = ['12', 0];
    }

    return { promptGraph: graph, resolvedSeed: seed, mediaType: 'video' };
  }

  if (templateId === 'img2vid') {
    if (!inputImage) {
      throw new Error('圖生影片模式請先上傳一張首幀圖片。');
    }
    const graph: Record<string, any> = {
      '1': {
        class_type: 'UNETLoader',
        _meta: { title: '載入圖生影片模型 UNET' },
        inputs: { unet_name: unet, weight_dtype: 'default' },
      },
      '2': {
        class_type: 'CLIPLoader',
        _meta: { title: '載入文字編碼器 CLIP' },
        inputs: { clip_name: clip, type: 'wan' },
      },
      '3': {
        class_type: 'VAELoader',
        _meta: { title: '載入影片 VAE' },
        inputs: { vae_name: videoVae },
      },
      '10': {
        class_type: 'LoadImage',
        _meta: { title: '載入首幀圖片' },
        inputs: { image: inputImage },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        _meta: { title: '動態正向提示詞' },
        inputs: { text: prompt, clip: ['2', 0] },
      },
      '5': {
        class_type: 'CLIPTextEncode',
        _meta: { title: '動態負向提示詞' },
        inputs: { text: negativePrompt, clip: ['2', 0] },
      },
      '6': {
        class_type: 'WanImageToVideo',
        _meta: { title: '圖生影片條件設定' },
        inputs: {
          positive: ['4', 0],
          negative: ['5', 0],
          vae: ['3', 0],
          start_image: ['10', 0],
          width,
          height,
          length: frames,
          batch_size: 1,
        },
      },
      '7': {
        class_type: 'KSampler',
        _meta: { title: '影片採樣器 KSampler' },
        inputs: {
          seed,
          steps,
          cfg,
          sampler_name: samplerName,
          scheduler,
          denoise: 1.0,
          model: ['1', 0],
          positive: ['6', 0],
          negative: ['6', 1],
          latent_image: ['6', 2],
        },
      },
      '8': {
        class_type: 'VAEDecode',
        _meta: { title: '影片影格解碼' },
        inputs: { samples: ['7', 0], vae: ['3', 0] },
      },
      '9': {
        class_type: 'VHS_VideoCombine',
        _meta: { title: '合併輸出 MP4 影片' },
        inputs: {
          images: ['8', 0],
          frame_rate: fps,
          loop_count: 0,
          filename_prefix: filenamePrefix,
          format: 'video/h264-mp4',
          pix_fmt: 'yuv420p',
          crf: 19,
          save_metadata: true,
          pingpong: false,
          save_output: true,
        },
      },
    };

    if (lora) {
      graph['12'] = {
        class_type: 'LoraLoaderModelOnly',
        _meta: { title: '影片 LoRA' },
        inputs: { lora_name: lora, strength_model: loraStrength, model: ['1', 0] },
      };
      graph['7'].inputs.model = ['12', 0];
    }

    return { promptGraph: graph, resolvedSeed: seed, mediaType: 'video' };
  }

  throw new Error(`未知的內建模板：${templateId}`);
}

const MODEL_INPUT_MAP: Record<string, { category: WorkflowField['modelCategory']; label: string }> = {
  ckpt_name: { category: 'checkpoints', label: '主模型 (Checkpoint)' },
  unet_name: { category: 'unets', label: '擴散模型 (UNET)' },
  lora_name: { category: 'loras', label: '風格微調 (LoRA)' },
  vae_name: { category: 'vaes', label: '解碼器 (VAE)' },
  clip_name: { category: 'clips', label: '文字編碼器 (CLIP)' },
  sampler_name: { category: 'samplers', label: '採樣器 (Sampler)' },
  scheduler: { category: 'schedulers', label: '排程器 (Scheduler)' },
  control_net_name: { category: 'controlnets', label: 'ControlNet 模型' },
  model_name: { category: 'upscaleModels', label: '放大模型 (Upscale)' },
};

const PRIORITY_NUMERIC_META: Record<
  string,
  { type: 'seed' | 'number'; label: string; min?: number; max?: number; step?: number; priority: number }
> = {
  seed: { type: 'seed', label: '隨機種子 (Seed)', priority: 40 },
  noise_seed: { type: 'seed', label: '隨機種子 (Noise Seed)', priority: 40 },
  steps: { type: 'number', label: '採樣步數 (Steps)', min: 1, max: 150, step: 1, priority: 35 },
  cfg: { type: 'number', label: '引導強度 (CFG)', min: 1, max: 30, step: 0.5, priority: 36 },
  guidance: { type: 'number', label: 'Guidance', min: 1, max: 20, step: 0.5, priority: 36 },
  denoise: { type: 'number', label: '重繪幅度 (Denoise)', min: 0.05, max: 1, step: 0.05, priority: 37 },
  width: { type: 'number', label: '寬度 (Width)', min: 128, max: 4096, step: 16, priority: 30 },
  height: { type: 'number', label: '高度 (Height)', min: 128, max: 4096, step: 16, priority: 31 },
  length: { type: 'number', label: '影片影格數 (Frames)', min: 9, max: 241, step: 4, priority: 32 },
  frame_rate: { type: 'number', label: '影格率 (FPS)', min: 4, max: 60, step: 1, priority: 33 },
  fps: { type: 'number', label: '影格率 (FPS)', min: 4, max: 60, step: 1, priority: 33 },
  batch_size: { type: 'number', label: '批次數量 (Batch)', min: 1, max: 8, step: 1, priority: 38 },
  strength_model: { type: 'number', label: 'LoRA 模型權重', min: -2, max: 2, step: 0.05, priority: 45 },
};

export function parseComfyApiWorkflow(rawJson: any): {
  nodeCount: number;
  mediaType: 'image' | 'video';
  fields: WorkflowField[];
} {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    throw new Error('JSON 格式不正確，請提供 ComfyUI API 格式的物件 JSON。');
  }

  if (Array.isArray(rawJson.nodes) && Array.isArray(rawJson.links)) {
    throw new Error(
      '偵測到 ComfyUI「編輯器 UI 格式」JSON。請在 ComfyUI 設定中開啟「Enable Dev mode Options（開發者模式）」，再點選「Save (API Format)」匯出後重新匯入！'
    );
  }

  const nodeEntries = Object.entries(rawJson).filter(
    ([, node]: [string, any]) => node && typeof node === 'object' && typeof node.class_type === 'string'
  ) as [string, any][];

  if (nodeEntries.length === 0) {
    throw new Error('找不到有效的 ComfyUI 節點（需要包含 class_type 與 inputs 欄位）。');
  }

  const roleHints = new Map<string, { pos: boolean; neg: boolean }>();
  for (const [, node] of nodeEntries) {
    const inputs = node.inputs || {};
    for (const [key, val] of Object.entries(inputs)) {
      if (Array.isArray(val) && val.length >= 1) {
        const srcId = String(val[0]);
        const entry = roleHints.get(srcId) || { pos: false, neg: false };
        if (key.toLowerCase().includes('negative')) entry.neg = true;
        if (key.toLowerCase().includes('positive')) entry.pos = true;
        roleHints.set(srcId, entry);
      }
    }
  }

  const fields: WorkflowField[] = [];
  let mediaType: 'image' | 'video' = 'image';

  for (const [nodeId, node] of nodeEntries) {
    const classType: string = node.class_type;
    const nodeTitle: string = node._meta?.title || classType;
    const inputs = node.inputs || {};

    if (
      classType.includes('Video') ||
      classType.includes('AnimateDiff') ||
      classType.includes('VHS_VideoCombine') ||
      classType.includes('SaveAnimatedWEBP') ||
      classType.includes('SaveWEBM')
    ) {
      mediaType = 'video';
    }

    for (const [inputKey, value] of Object.entries(inputs)) {
      if (Array.isArray(value) || (value !== null && typeof value === 'object')) {
        continue;
      }

      const id = `${nodeId}.${inputKey}`;

      if (
        typeof value === 'string' &&
        (classType.includes('CLIPTextEncode') ||
          classType.includes('Prompt') ||
          classType.includes('Text') ||
          inputKey === 'text' ||
          inputKey === 'prompt' ||
          inputKey === 'positive' ||
          inputKey === 'negative')
      ) {
        const lowerTitle = nodeTitle.toLowerCase();
        const hint = roleHints.get(nodeId);
        const explicitlyPositive = lowerTitle.includes('pos') || lowerTitle.includes('正');
        const explicitlyNegative =
          lowerTitle.includes('neg') ||
          lowerTitle.includes('負') ||
          inputKey.toLowerCase().includes('neg');
        const isNeg = explicitlyNegative || (!explicitlyPositive && Boolean(hint?.neg && !hint?.pos));

        fields.push({
          id,
          nodeId,
          nodeTitle,
          classType,
          inputKey,
          type: 'textarea',
          role: isNeg ? 'negative_prompt' : 'positive_prompt',
          label: isNeg ? `負向提示詞 (${nodeTitle})` : `正向提示詞 (${nodeTitle})`,
          defaultValue: value,
          exposed: true,
          priority: isNeg ? 12 : 10,
        });
        continue;
      }

      if (
        typeof value === 'string' &&
        ((classType === 'LoadImage' && inputKey === 'image') ||
          (classType === 'LoadImageMask' && inputKey === 'image') ||
          (classType.includes('VHS_LoadVideo') && inputKey === 'video'))
      ) {
        fields.push({
          id,
          nodeId,
          nodeTitle,
          classType,
          inputKey,
          type: 'image',
          label: `輸入圖片 / 媒體 (${nodeTitle})`,
          defaultValue: value,
          exposed: true,
          priority: 15,
        });
        continue;
      }

      if (typeof value === 'string' && MODEL_INPUT_MAP[inputKey]) {
        const meta = MODEL_INPUT_MAP[inputKey];
        fields.push({
          id,
          nodeId,
          nodeTitle,
          classType,
          inputKey,
          type: 'model',
          modelCategory: meta.category,
          label: meta.label,
          defaultValue: value,
          exposed: true,
          priority: 22,
        });
        continue;
      }

      if (typeof value === 'number' && PRIORITY_NUMERIC_META[inputKey]) {
        const meta = PRIORITY_NUMERIC_META[inputKey];
        fields.push({
          id,
          nodeId,
          nodeTitle,
          classType,
          inputKey,
          type: meta.type,
          label: meta.label,
          min: meta.min,
          max: meta.max,
          step: meta.step,
          defaultValue: value,
          exposed: true,
          priority: meta.priority,
        });
        continue;
      }

      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        const skipKeys = new Set(['filename_prefix', 'save_metadata', 'save_output', 'upload']);
        fields.push({
          id,
          nodeId,
          nodeTitle,
          classType,
          inputKey,
          type: typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'text',
          label: `${nodeTitle} · ${inputKey}`,
          defaultValue: value,
          exposed: !skipKeys.has(inputKey) && fields.length < 12 && typeof value !== 'boolean',
          priority: 80,
        });
      }
    }
  }

  fields.sort((a, b) => a.priority - b.priority);

  return {
    nodeCount: nodeEntries.length,
    mediaType,
    fields,
  };
}

export function compileCustomWorkflow(
  workflow: CustomWorkflow,
  values: Record<string, any> = {}
): { promptGraph: Record<string, any>; resolvedSeed: number | null; mediaType: 'image' | 'video' } {
  const graph = JSON.parse(JSON.stringify(workflow.apiJson));
  let resolvedSeed: number | null = null;

  for (const field of workflow.fields || []) {
    if (!field.exposed) continue;
    const node = graph[field.nodeId];
    if (!node || !node.inputs) continue;

    let val = values[field.id] !== undefined ? values[field.id] : field.defaultValue;
    if (field.type === 'seed') {
      val = resolveSeed(val);
      resolvedSeed = val;
    } else if (field.type === 'number') {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) val = parsed;
    } else if (field.type === 'boolean') {
      val = Boolean(val);
    }

    node.inputs[field.inputKey] = val;
  }

  return {
    promptGraph: graph,
    resolvedSeed,
    mediaType: workflow.mediaType || 'image',
  };
}
