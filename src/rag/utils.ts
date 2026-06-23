/**
 * RAG 工具函数
 */

import { extname } from 'node:path';

/** 支持的文本文件扩展名 */
const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown',
  '.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs',
  '.py', '.java', '.go', '.rs', '.cpp', '.c', '.h', '.hpp',
  '.rb', '.php', '.sh', '.bash', '.zsh', '.fish',
  '.json', '.yaml', '.yml', '.toml', '.ini', '.conf', '.cfg',
  '.html', '.htm', '.css', '.scss', '.sass', '.less',
  '.sql', '.graphql', '.gql',
  '.xml', '.svg',
]);

/** 支持的文档文件扩展名 */
const DOC_EXTS = new Set(['.pdf', '.docx', '.xlsx', '.doc', '.xls']);

/** 支持的图像文件扩展名 */
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

/** 支持的视频文件扩展名 */
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm', '.flv']);

/** 判断文件类型 */
export function detectMediaType(filePath: string): 'text' | 'document' | 'image' | 'video' | null {
  const ext = extname(filePath).toLowerCase();
  if (TEXT_EXTS.has(ext)) return 'text';
  if (DOC_EXTS.has(ext)) return 'document';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  return null;
}

/** 生成基于文件路径的唯一 chunk ID */
export function makeChunkId(source: string, index: number, suffix = ''): string {
  const hash = simpleHash(`${source}:${index}:${suffix}`);
  return `chunk_${hash}`;
}

/** 简单字符串哈希（FNV-1a 变体） */
function simpleHash(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 将文本按语义分块
 * - 优先按段落（\n\n）切分
 * - 大段落按句子切分
 * - 每块目标大小 500-1000 字符，最大 1500 字符
 */
export function splitTextIntoChunks(text: string, maxChunkSize = 1000, overlap = 100): string[] {
  const chunks: string[] = [];
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim().length > 0);

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (trimmed.length <= maxChunkSize) {
      chunks.push(trimmed);
      continue;
    }

    // 大段落按句子切分
    const sentences = trimmed.match(/[^.!?。！？\n]+[.!?。！？\n]*/g) || [trimmed];
    let current = '';
    for (const sentence of sentences) {
      if (current.length + sentence.length > maxChunkSize && current.length > 0) {
        chunks.push(current.trim());
        current = current.slice(-overlap); // 保留重叠
      }
      current += sentence;
    }
    if (current.trim().length > 0) {
      chunks.push(current.trim());
    }
  }

  return chunks;
}

/** 余弦相似度计算 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** 格式化文件大小 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/** 读取文件为 Buffer（通用） */
export async function readFileBuffer(filePath: string): Promise<Buffer> {
  const { readFile } = await import('node:fs/promises');
  return readFile(filePath);
}

/** 检查路径是否应在监控范围内（排除 node_modules, .git 等） */
export function shouldWatchPath(filePath: string): boolean {
  const skipPatterns = [
    /node_modules/,
    /\.git/,
    /\.svn/,
    /\.hg/,
    /\.DS_Store/,
    /Thumbs\.db/,
    /\.cache/,
    /\.tmp/,
    /temp\//,
    /tmp\//,
  ];
  return !skipPatterns.some((p) => p.test(filePath));
}
