import type { ConfigMeta } from './migration.js';

export type TenantBrand = 'feishu' | 'lark';

export interface IntentMatcher {
  /** Simple substring keywords. Any match triggers this intent. */
  keywords: string[];
  /** Optional regex pattern for more flexible matching. */
  regex?: string;
}

export interface IntentMatchers {
  image?: IntentMatcher;
  video?: IntentMatcher;
  feishu?: IntentMatcher;
}

export interface IntentModelConfig {
  /** Embedding model name (HuggingFace repo id).
   *  Default 'Xenova/paraphrase-multilingual-MiniLM-L12-v2' */
  name?: string;
  /** Use quantized INT8 model (smaller ~118MB, faster).
   *  Default true. */
  quantized?: boolean;
  /** Remote host for model download.
   *  Set to a mirror (e.g. 'https://hf-mirror.com') for faster download in China.
   *  Default 'https://huggingface.co'. */
  remoteHost?: string;
  /** Auto-check remote for model updates on startup.
   *  Default true. */
  autoCheckUpdate?: boolean;
}

/** 单个模型的 API 提供者配置 */
export interface ModelProvider {
  /** API 密钥 */
  apiKey?: string;
  /** API 基础地址 */
  baseUrl?: string;
  /** 模型名称 */
  model?: string;
  /** 自定义 API endpoint 路径（如 /images/generations） */
  endpoint?: string;
  /** 自定义脚本路径（优先级高于 API 直接调用） */
  script?: string;
  /** 是否启用，默认 true */
  enabled?: boolean;
}

/** 降级策略 */
export interface FallbackStrategy {
  /** 降级时依次尝试的模型类型顺序 */
  tryModels?: ('text' | 'image' | 'video')[];
  /** 是否允许用文本模型编写代码生成（Python/matplotlib/ffmpeg 等） */
  allowCodeGen?: boolean;
}

/** 图片模型专有配置 */
export interface ImageModelConfig extends ModelProvider {
  /** 图片尺寸，默认 '1024x1024' */
  size?: string;
  /** 降级策略 */
  fallback?: FallbackStrategy;
}

/** 视频模型专有配置 */
export interface VideoModelConfig extends ModelProvider {
  /** 降级策略 */
  fallback?: FallbackStrategy;
}

/** 文本模型专有配置 */
export interface TextModelConfig extends ModelProvider {
  /** 降级策略 */
  fallback?: FallbackStrategy;
}

/** RAG 配置 */
export interface RAGConfig {
  /** 本地监控目录列表 */
  localDirs?: string[];
  /** 飞书文档同步开关 */
  feishuDocs?: {
    enabled: boolean;
    /** 指定飞书文件夹 token，空则同步所有可见文档 */
    folderTokens?: string[];
  };
  /** 降级模式: 'auto'(自动降级+标注), 'confirm'(需用户确认), 'never'(不降级) */
  fallbackMode?: 'auto' | 'confirm' | 'never';
  /** 检索结果数量 */
  topK?: number;
  /** 相似度阈值，低于此值视为无结果 */
  similarityThreshold?: number;
  /** 多模态检索开关 */
  multimodal?: {
    image?: boolean;
    video?: boolean;
  };
  /** LanceDB 存储路径 */
  dbPath?: string;
}

export interface BridgeConfig {
  appId: string;
  appSecret: string;
  tenant: TenantBrand;
  /** Allowed sender open_ids for DM. Empty = allow all. */
  allowedUsers?: string[];
  /** Allowed chat_ids for group response. Empty = allow all. */
  allowedChats?: string[];
  /** Require @mention in groups. Default true. */
  requireMentionInGroup?: boolean;
  /** Claude model override. */
  model?: string;
  /** Claude binary path. Default 'claude'. */
  claudeBinary?: string;
  /** Multimodal generation config. */
  multimodal?: MultimodalConfig;
  /** Intent classification matchers. User-configurable keyword/regex rules.
   *  Used as fallback when the embedding model is unavailable. */
  intentMatchers?: IntentMatchers;
  /** Embedding-based intent model config.
   *  If omitted, the rule-based intentMatchers are used exclusively. */
  intentModel?: IntentModelConfig;
  /** RAG (Retrieval-Augmented Generation) config. */
  rag?: RAGConfig;
  /** Config-format metadata (version, timestamps). Auto-managed. */
  meta?: ConfigMeta;
}

export interface MultimodalConfig {
  /** 文本模型配置（Claude 的替代/补充模型） */
  text?: TextModelConfig;
  /** 图片生成模型配置 */
  image?: ImageModelConfig;
  /** 视频生成模型配置 */
  video?: VideoModelConfig;
  /** 媒体文件缓存目录，默认 '/tmp/xsbridge/media' */
  mediaDir?: string;
}

export function isComplete(cfg: Partial<BridgeConfig> | null | undefined): cfg is BridgeConfig {
  return Boolean(cfg && cfg.appId && cfg.appSecret && cfg.tenant);
}

export function isUserAllowed(cfg: BridgeConfig, senderId: string): boolean {
  const list = cfg.allowedUsers;
  if (!list || list.length === 0) return true;
  return list.includes(senderId);
}

export function isChatAllowed(cfg: BridgeConfig, chatId: string): boolean {
  const list = cfg.allowedChats;
  if (!list || list.length === 0) return true;
  return list.includes(chatId);
}
