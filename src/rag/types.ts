/**
 * RAG 核心类型定义
 */

/** 媒体类型 */
export type MediaType = 'text' | 'image' | 'video' | 'feishu_doc';

/** 向量维度（Xenova/paraphrase-multilingual-MiniLM-L12-v2 = 384 维） */
export const EMBEDDING_DIM = 384;

/** 单个分块 */
export interface Chunk {
  id: string;
  /** 文本内容（文本 chunk 的原始内容，或图像/视频的 OCR/描述文本） */
  content: string;
  /** 来源文件路径或飞书文档 ID */
  source: string;
  /** 来源类型 */
  sourceType: MediaType;
  /** 媒体类型 */
  mediaType: MediaType;
  /** 向量 embedding */
  embedding: number[];
  /** 附加元数据 */
  metadata: ChunkMetadata;
  /** 最后更新时间 */
  updatedAt: number;
}

/** Chunk 元数据 */
export interface ChunkMetadata {
  /** 文件大小（字节） */
  fileSize?: number;
  /** 文件修改时间 */
  mtime?: number;
  /** 在文件中的起始位置（字符偏移） */
  offset?: number;
  /** 所属文件名（不含路径） */
  fileName?: string;
  /** 飞书文档标题 */
  feishuDocTitle?: string;
  /** 图像尺寸 */
  imageSize?: { width: number; height: number };
  /** 视频时长（秒） */
  videoDuration?: number;
  /** 视频关键帧时间戳 */
  keyframeTimestamp?: number;
}

/** 检索结果 */
export interface SearchResult {
  chunk: Chunk;
  /** 相似度分数（余弦相似度，0-1） */
  score: number;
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

/** RAG 检索管道输出 */
export interface RAGResult {
  /** 检索到的相关内容 */
  results: SearchResult[];
  /** 是否有足够相关的内容 */
  hasRelevantContent: boolean;
  /** 组装好的 context 字符串（用于注入 Claude prompt） */
  context: string;
  /** 查询的原始问题 */
  query: string;
}

/** 文件索引状态 */
export interface IndexStatus {
  totalFiles: number;
  totalChunks: number;
  lastScanAt: number;
  isScanning: boolean;
}
