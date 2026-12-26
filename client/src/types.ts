export type TabId = 'studio' | 'workflows' | 'gallery' | 'settings';
export type BuiltinTemplateId = 'txt2img' | 'img2img' | 'txt2vid' | 'img2vid';
export type ColorSchemePref = 'light dark' | 'dark' | 'light';

export interface ComfyServer {
  id: string;
  name: string;
  url: string;
  authType: 'none' | 'bearer' | 'basic' | 'custom';
  authHeaderName: string;
  authToken: string;
  hasAuthToken?: boolean;
  extraHeaders?: Record<string, string>;
  hasExtraHeaders?: boolean;
  isDemo: boolean;
  isDefault: boolean;
  notes?: string;
}

export interface GpuDevice {
  name: string;
  type: string;
  vramTotalGb: number;
  vramFreeGb: number;
  vramUsedGb: number;
  vramUsedPct: number;
}

export interface SystemStats {
  serverId: string;
  serverName: string;
  online: boolean;
  isDemo?: boolean;
  comfyuiVersion?: string;
  os?: string;
  pythonVersion?: string;
  ramTotalGb?: number | null;
  ramFreeGb?: number | null;
  devices?: GpuDevice[];
  queueRunning?: number;
  queuePending?: number;
  error?: string;
}

export interface ModelCatalog {
  online: boolean;
  isDemo?: boolean;
  checkpoints: string[];
  unets: string[];
  loras: string[];
  vaes: string[];
  clips: string[];
  samplers: string[];
  schedulers: string[];
  controlnets: string[];
  upscaleModels: string[];
}

export interface BuiltinTemplate {
  id: BuiltinTemplateId;
  name: string;
  subtitle: string;
  mediaType: 'image' | 'video';
  requiresImage: boolean;
  description: string;
}

export interface WorkflowField {
  id: string;
  nodeId: string;
  nodeTitle: string;
  classType: string;
  inputKey: string;
  type: 'textarea' | 'image' | 'model' | 'seed' | 'number' | 'boolean' | 'text';
  role?: 'positive_prompt' | 'negative_prompt';
  modelCategory?: keyof Omit<ModelCatalog, 'online' | 'isDemo'>;
  label: string;
  defaultValue: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  exposed: boolean;
  priority: number;
}

export interface CustomWorkflow {
  id: string;
  name: string;
  description: string;
  mediaType: 'image' | 'video';
  nodeCount: number;
  fields: WorkflowField[];
  apiJson: Record<string, unknown>;
  createdAt: string;
}

export interface OutputMedia {
  filename: string;
  subfolder: string;
  type: string;
  format?: string;
  mediaType: 'image' | 'video';
  isVideoTag?: boolean;
}

export interface HistoryItem {
  id: string;
  promptId: string;
  serverId: string;
  serverName: string;
  mode: 'builtin' | 'custom';
  templateId: BuiltinTemplateId | null;
  workflowId: string | null;
  workflowName: string;
  mediaType: 'image' | 'video';
  prompt: string;
  params: Record<string, any> | null;
  customValues: Record<string, any> | null;
  resolvedSeed: number | null;
  status: 'queued' | 'running' | 'completed' | 'error' | 'cancelled';
  error?: string;
  favorite: boolean;
  outputs: OutputMedia[];
  createdAt: string;
}

export interface LiveJobState {
  active: boolean;
  promptId: string | null;
  statusText: string;
  nodeLabel: string;
  step: number;
  maxStep: number;
  previewDataUrl: string | null;
  error: string | null;
}

export interface BuiltinParams {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  samplerName: string;
  scheduler: string;
  seed: number;
  randomizeSeed: boolean;
  batchSize: number;
  denoise: number;
  checkpoint: string;
  lora: string;
  loraStrength: number;
  vae: string;
  unet: string;
  clip: string;
  videoVae: string;
  frames: number;
  fps: number;
  inputImage: string;
  inputImagePreviewUrl: string;
}

export interface QueueJobItem {
  promptId: string;
  number: number;
  status: 'running' | 'pending';
  summary: string;
}

export interface DiscoveredHost {
  url: string;
  ip: string;
  latencyMs: number;
  comfyuiVersion: string;
  gpuName: string;
  vramTotalGb: number | null;
}
