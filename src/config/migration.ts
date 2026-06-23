/**
 * Config versioning & migration for xsbridge.
 *
 * Design inspired by openclaw:
 *   - Each config carries a `meta.version` field (config-format version, NOT package version).
 *   - When loading: detect version → migrate if needed → stamp current version.
 *   - When creating fresh: generate full default config + rich inline comments
 *     (written as a multi-line JSON5-ish comment block above the JSON body).
 */

import type { BridgeConfig, IntentMatchers, IntentModelConfig, MultimodalConfig, RAGConfig, TenantBrand } from './schema.js';

/** Current config-format version. Bump this whenever the schema changes. */
export const CONFIG_FORMAT_VERSION = '5';

/** Package version at build time (injected by bundler or read from package.json). */
let _pkgVersion = '0.1.0';

try {
  // Try reading package.json at runtime (works in dev; may be stripped in bundled dist)
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  _pkgVersion = pkg.version ?? _pkgVersion;
} catch {
  /* ignore — fall back to hard-coded default */
}
export const PACKAGE_VERSION = _pkgVersion;

/* ------------------------------------------------------------------ */
/*  Migration types                                                    */
/* ------------------------------------------------------------------ */

export interface ConfigMeta {
  /** Config-format version (e.g. "1"). */
  version: string;
  /** ISO timestamp of the last time this config was written. */
  lastTouchedAt: string;
  /** xsbridge package version that last touched the config. */
  lastTouchedBy: string;
}

/** The raw JSON we may read from disk (possibly missing `meta`). */
export interface RawConfig extends Partial<BridgeConfig> {
  meta?: ConfigMeta;
  // legacy fields that may exist in older configs
  _comment?: string;
}

/* ------------------------------------------------------------------ */
/*  Default values                                                    */
/* ------------------------------------------------------------------ */

export const DEFAULT_MULTIMODAL: MultimodalConfig = {
  text: {
    apiKey: '',
    baseUrl: '',
    model: '',
    endpoint: '',
    script: '',
    enabled: true,
    fallback: { tryModels: ['image', 'video'], allowCodeGen: true },
  },
  image: {
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'dall-e-3',
    size: '1024x1024',
    endpoint: '/images/generations',
    script: '',
    enabled: true,
    fallback: { tryModels: ['text'], allowCodeGen: true },
  },
  video: {
    apiKey: '',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    model: 'happyhorse-1.0-t2v',
    endpoint: '',
    script: '',
    enabled: true,
    fallback: { tryModels: ['text', 'image'], allowCodeGen: true },
  },
  mediaDir: '/tmp/xsbridge/media',
};

export const DEFAULTS = {
  tenant: 'feishu' as TenantBrand,
  model: 'claude-opus-4-7',
  claudeBinary: 'claude',
  requireMentionInGroup: true,
  allowedUsers: [] as string[],
  allowedChats: [] as string[],
};

export const DEFAULT_INTENT_MATCHERS: IntentMatchers = {
  image: {
    keywords: [
      '生成图片', '画一张', '画个', '画一', '画只', '画幅',
      '生成一张图', '生成一', '给我画',
    ],
    regex: '(生成|画|给我画|画个|画张|画只|画幅).{0,15}(图|图片|画)',
  },
  video: {
    keywords: [
      '生成视频', '做一段视频', '生成一段视频',
      '做个视频', '做视频', '生成个视频',
    ],
    regex: '(生成|做|制作).{0,30}(视频|短片)',
  },
  feishu: {
    keywords: [
      '查询用户', '创建文档', '发送消息',
      '查用户', '飞书文档', 'lark 文档',
    ],
  },
};

export const DEFAULT_INTENT_MODEL: Required<IntentModelConfig> = {
  name: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
  quantized: true,
  remoteHost: 'https://huggingface.co',
  autoCheckUpdate: true,
};

export const DEFAULT_RAG: Required<RAGConfig> = {
  localDirs: [],
  feishuDocs: { enabled: false, folderTokens: [] },
  fallbackMode: 'auto',
  topK: 5,
  similarityThreshold: 0.5,
  multimodal: { image: false, video: false },
  dbPath: '',
};

/* ------------------------------------------------------------------ */
/*  Migration engine                                                   */
/* ------------------------------------------------------------------ */

/**
 * Detect the stored config-format version.
 * - If `meta.version` exists → use it.
 * - Otherwise → assume "0" (pre-versioning era).
 */
export function detectVersion(raw: RawConfig): string {
  if (raw.meta?.version) return raw.meta.version;
  return '0';
}

/**
 * Migrate a raw config to the current format version.
 * Returns a NEW object; does NOT mutate the input.
 */
export function migrateConfig(raw: RawConfig): BridgeConfig & { meta: ConfigMeta } {
  const fromVersion = detectVersion(raw);
  let cfg: RawConfig = { ...raw };

  // Strip legacy / internal-only fields
  delete (cfg as Record<string, unknown>)._comment;

  const fromVer = Number.parseInt(fromVersion, 10) || 0;

  // --- version 0 → 1 ---
  if (fromVer < 1) {
    cfg = migrateV0ToV1(cfg);
  }

  // --- version 1 → 2 ---
  if (fromVer < 2) {
    cfg = migrateV1ToV2(cfg);
  }

  // --- version 2 → 3 ---
  if (fromVer < 3) {
    cfg = migrateV2ToV3(cfg);
  }

  // --- version 3 → 4 ---
  if (fromVer < 4) {
    cfg = migrateV3ToV4(cfg);
  }

  // --- version 4 → 5 ---
  if (fromVer < 5) {
    cfg = migrateV4ToV5(cfg);
  }

  // --- future: version N → N+1 ---
  // if (cfg.meta!.version === '4') cfg = migrateV4ToV5(cfg);

  // Stamp metadata
  const now = new Date().toISOString();
  cfg.meta = {
    version: CONFIG_FORMAT_VERSION,
    lastTouchedAt: now,
    lastTouchedBy: PACKAGE_VERSION,
  };

  return cfg as BridgeConfig & { meta: ConfigMeta };
}

/** Migrate v1 configs to v2. Adds intentMatchers with defaults. */
function migrateV1ToV2(raw: RawConfig): RawConfig {
  const cfg: RawConfig = { ...raw };

  cfg.intentMatchers = {
    image: {
      keywords: raw.intentMatchers?.image?.keywords ?? DEFAULT_INTENT_MATCHERS.image!.keywords,
      regex: raw.intentMatchers?.image?.regex ?? DEFAULT_INTENT_MATCHERS.image!.regex,
    },
    video: {
      keywords: raw.intentMatchers?.video?.keywords ?? DEFAULT_INTENT_MATCHERS.video!.keywords,
      regex: raw.intentMatchers?.video?.regex ?? DEFAULT_INTENT_MATCHERS.video!.regex,
    },
    feishu: {
      keywords: raw.intentMatchers?.feishu?.keywords ?? DEFAULT_INTENT_MATCHERS.feishu!.keywords,
      regex: raw.intentMatchers?.feishu?.regex ?? DEFAULT_INTENT_MATCHERS.feishu!.regex,
    },
  };

  return cfg;
}

/** Migrate v2 configs to v3. Adds intentModel with defaults. */
function migrateV2ToV3(raw: RawConfig): RawConfig {
  const cfg: RawConfig = { ...raw };

  cfg.intentModel = {
    name: raw.intentModel?.name ?? DEFAULT_INTENT_MODEL.name,
    quantized: raw.intentModel?.quantized ?? DEFAULT_INTENT_MODEL.quantized,
    remoteHost: raw.intentModel?.remoteHost ?? DEFAULT_INTENT_MODEL.remoteHost,
    autoCheckUpdate: raw.intentModel?.autoCheckUpdate ?? DEFAULT_INTENT_MODEL.autoCheckUpdate,
  };

  return cfg;
}

/** Migrate v3 configs to v4. Adds rag with defaults. */
function migrateV3ToV4(raw: RawConfig): RawConfig {
  const cfg: RawConfig = { ...raw };

  cfg.rag = {
    localDirs: raw.rag?.localDirs ?? DEFAULT_RAG.localDirs,
    feishuDocs: {
      enabled: raw.rag?.feishuDocs?.enabled ?? DEFAULT_RAG.feishuDocs.enabled,
      folderTokens: raw.rag?.feishuDocs?.folderTokens ?? DEFAULT_RAG.feishuDocs.folderTokens,
    },
    fallbackMode: raw.rag?.fallbackMode ?? DEFAULT_RAG.fallbackMode,
    topK: raw.rag?.topK ?? DEFAULT_RAG.topK,
    similarityThreshold: raw.rag?.similarityThreshold ?? DEFAULT_RAG.similarityThreshold,
    multimodal: {
      image: raw.rag?.multimodal?.image ?? DEFAULT_RAG.multimodal.image,
      video: raw.rag?.multimodal?.video ?? DEFAULT_RAG.multimodal.video,
    },
    dbPath: raw.rag?.dbPath ?? DEFAULT_RAG.dbPath,
  };

  return cfg;
}

/** Migrate pre-versioning configs to v1. Mainly adds defaults & normalises fields. */
function migrateV0ToV1(raw: RawConfig): RawConfig {
  const cfg: RawConfig = { ...raw };

  // Ensure multimodal defaults exist while preserving user values
  cfg.multimodal = {
    ...DEFAULT_MULTIMODAL,
    ...cfg.multimodal,
  };

  // Normalise booleans / strings that may have been empty
  if (cfg.requireMentionInGroup === undefined) {
    cfg.requireMentionInGroup = DEFAULTS.requireMentionInGroup;
  }
  if (!cfg.model) cfg.model = DEFAULTS.model;
  if (!cfg.claudeBinary) cfg.claudeBinary = DEFAULTS.claudeBinary;
  if (!cfg.allowedUsers) cfg.allowedUsers = [...DEFAULTS.allowedUsers];
  if (!cfg.allowedChats) cfg.allowedChats = [...DEFAULTS.allowedChats];

  return cfg;
}

/** Migrate v4 configs to v5. Flattens old multimodal fields into text/image/video sub-objects. */
function migrateV4ToV5(raw: RawConfig): RawConfig {
  const cfg: RawConfig = { ...raw };
  const old = cfg.multimodal as Record<string, unknown> | undefined;

  if (old) {
    // Build image config from old flat fields
    const imageCfg: Record<string, unknown> = {
      apiKey: old.openaiApiKey ?? '',
      baseUrl: old.openaiBaseUrl ?? 'https://api.openai.com/v1',
      model: old.imageModel ?? 'dall-e-3',
      size: old.imageSize ?? '1024x1024',
      endpoint: old.imageEndpoint ?? '/images/generations',
      script: old.imageScript ?? '',
      enabled: true,
      fallback: { tryModels: ['text'], allowCodeGen: true },
    };

    // Build video config from old flat fields
    const videoCfg: Record<string, unknown> = {
      apiKey: old.videoApiKey ?? '',
      baseUrl: old.videoBaseUrl ?? 'https://dashscope.aliyuncs.com/api/v1',
      model: old.videoModel ?? 'happyhorse-1.0-t2v',
      endpoint: '',
      script: old.videoScript ?? '',
      enabled: true,
      fallback: { tryModels: ['text', 'image'], allowCodeGen: true },
    };

    // Build text config (was not in old schema, add defaults)
    const textCfg: Record<string, unknown> = {
      apiKey: '',
      baseUrl: '',
      model: '',
      endpoint: '',
      script: '',
      enabled: true,
      fallback: { tryModels: ['image', 'video'], allowCodeGen: true },
    };

    cfg.multimodal = {
      text: textCfg,
      image: imageCfg,
      video: videoCfg,
      mediaDir: (typeof old.mediaDir === 'string' ? old.mediaDir : undefined) ?? '/tmp/xsbridge/media',
    };
  } else {
    cfg.multimodal = { ...DEFAULT_MULTIMODAL };
  }

  return cfg;
}

/* ------------------------------------------------------------------ */
/*  Fresh default config                                               */
/* ------------------------------------------------------------------ */

/**
 * Build a complete default config object.
 * Used when no config file exists yet.
 */
export function buildDefaultConfig(appId = '', appSecret = '', tenant: TenantBrand = 'feishu'): BridgeConfig & { meta: ConfigMeta } {
  const now = new Date().toISOString();
  return {
    appId,
    appSecret,
    tenant,
    model: DEFAULTS.model,
    claudeBinary: DEFAULTS.claudeBinary,
    requireMentionInGroup: DEFAULTS.requireMentionInGroup,
    allowedUsers: [...DEFAULTS.allowedUsers],
    allowedChats: [...DEFAULTS.allowedChats],
    multimodal: { ...DEFAULT_MULTIMODAL },
    intentMatchers: { ...DEFAULT_INTENT_MATCHERS },
    intentModel: { ...DEFAULT_INTENT_MODEL },
    rag: { ...DEFAULT_RAG },
    meta: {
      version: CONFIG_FORMAT_VERSION,
      lastTouchedAt: now,
      lastTouchedBy: PACKAGE_VERSION,
    },
  };
}

/* ------------------------------------------------------------------ */
/*  Commented JSON writer                                              */
/* ------------------------------------------------------------------ */

/**
 * Serialise a config object to JSON with a human-readable header comment.
 * We prepend a JS-style comment block before the JSON body so users can
 * understand each field without scrolling through inline JSON keys.
 */
export function configToCommentedJson(cfg: BridgeConfig & { meta: ConfigMeta }): string {
  const header = `/* ================================================================
   xsbridge 配置文件
   ----------------------------------------------------------------
   此文件由 xsbridge 自动生成/更新。你可以随时手动编辑，但建议
   在修改前备份，避免格式错误导致启动失败。

   配置格式版本 : ${cfg.meta.version}
   最后更新时间 : ${cfg.meta.lastTouchedAt}
   xsbridge 版本 : ${cfg.meta.lastTouchedBy}
   ----------------------------------------------------------------
   字段说明：

   appId                飞书/ Lark 自建应用的 App ID
   appSecret            对应应用的 App Secret
   tenant               租户类型："feishu" (国内) 或 "lark" (国际版)

   model                Claude 模型名称，如 claude-opus-4-7
   claudeBinary         Claude CLI 可执行文件名（默认 claude）

   requireMentionInGroup
                        群聊中是否需要 @bot 才响应。默认 true。
   allowedUsers         允许私聊的 open_id 白名单。空数组 = 允许所有人。
   allowedChats         允许响应的 chat_id 白名单。空数组 = 允许所有群。

   multimodal           图片/视频生成配置（可选）
     text               文本模型（Claude 的替代/补充）
       apiKey           API 密钥
       baseUrl          API 基础地址
       model            模型名称
       endpoint         自定义 API endpoint 路径
       script           自定义脚本路径（优先级高于 API）
       enabled          是否启用，默认 true
       fallback         降级策略
         tryModels      降级时依次尝试的模型类型：'text' | 'image' | 'video'
         allowCodeGen   是否允许用文本模型编写代码生成

     image              图片生成模型
       apiKey           API 密钥
       baseUrl          API 基础地址
       model            模型名称
       size             图片尺寸，默认 1024x1024
       endpoint         自定义 API endpoint 路径（如 /images/generations）
       script           自定义图片生成脚本路径
       enabled          是否启用
       fallback         降级策略（同上）

     video              视频生成模型
       apiKey           API 密钥
       baseUrl          API 基础地址
       model            模型名称
       endpoint         自定义 API endpoint 路径
       script           自定义视频生成脚本路径
       enabled          是否启用
       fallback         降级策略（同上）

     mediaDir           生成媒体文件的本地缓存目录

   intentMatchers       意图识别匹配规则（关键词 + 正则，作为兜底方案）
     image.keywords     图片生成触发关键词列表
     image.regex        图片生成触发正则（可选，优先级高于 keywords）
     video.keywords     视频生成触发关键词列表
     video.regex        视频生成触发正则（可选）
     feishu.keywords    飞书操作触发关键词列表
     feishu.regex       飞书操作触发正则（可选）

   intentModel          Embedding 意图识别模型配置（可选）
     name               模型名称，默认 Xenova/paraphrase-multilingual-MiniLM-L12-v2
     quantized          使用 INT8 量化模型（约 118MB，推荐 true）
     remoteHost         模型下载地址，国内可设为 https://hf-mirror.com
     autoCheckUpdate    启动时检查模型更新，默认 true

   rag                  RAG（检索增强生成）配置（可选）
     localDirs          本地监控目录列表，文件变动自动索引
     feishuDocs         飞书文档同步配置
       enabled          是否启用飞书文档同步
       folderTokens     指定同步的飞书文件夹 token 列表
     fallbackMode       知识库无结果时的降级模式
                        'auto'    = 自动调用大模型并标注来源
                        'confirm' = 询问用户是否继续调用大模型
                        'never'   = 直接回复未找到相关内容
     topK               检索返回的最大结果数，默认 5
     similarityThreshold 相似度阈值（0-1），低于此值视为无结果，默认 0.5
     multimodal         多模态检索开关
       image            是否检索图像内容（OCR + 视觉特征）
       video            是否检索视频内容（关键帧 + 语音转写）
     dbPath             LanceDB 数据库存储路径，默认 ~/.xsbridge/rag/lancedb
   ================================================================= */
`;
  const body = JSON.stringify(cfg, null, 2);
  return `${header}${body}\n`;
}
