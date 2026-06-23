/**
 * 文件索引器
 * 按文件类型提取内容、分块、生成 embedding
 */

import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { Chunk, ChunkMetadata, MediaType } from './types.js';
import { EmbeddingService } from './embedding.js';
import { detectMediaType, splitTextIntoChunks, makeChunkId, shouldWatchPath } from './utils.js';

export class FileIndexer {
  private embedder: EmbeddingService;

  constructor(embedder: EmbeddingService) {
    this.embedder = embedder;
  }

  /** Embed an array of text strings (delegates to underlying embedding service). */
  async embedTexts(texts: string[]): Promise<number[][]> {
    return this.embedder.embedTexts(texts);
  }

  /** 索引单个文件，返回生成的 chunks */
  async indexFile(filePath: string): Promise<Chunk[]> {
    if (!shouldWatchPath(filePath)) {
      return [];
    }

    const mediaType = detectMediaType(filePath);
    if (!mediaType) {
      return []; // 不支持的文件类型
    }

    try {
      const st = await stat(filePath);
      const baseMeta: ChunkMetadata = {
        fileSize: st.size,
        mtime: st.mtimeMs,
        fileName: basename(filePath),
      };

      switch (mediaType) {
        case 'text':
          return await this.indexTextFile(filePath, baseMeta);
        case 'document':
          return await this.indexDocument(filePath, baseMeta);
        case 'image':
          return await this.indexImage(filePath, baseMeta);
        case 'video':
          return await this.indexVideo(filePath, baseMeta);
        default:
          return [];
      }
    } catch (err) {
      console.error(`[rag:indexer] failed to index ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** 索引文本文件 */
  private async indexTextFile(filePath: string, baseMeta: ChunkMetadata): Promise<Chunk[]> {
    const content = await readFile(filePath, 'utf-8');
    if (content.trim().length === 0) return [];

    const textChunks = splitTextIntoChunks(content);
    const embeddings = await this.embedder.embedTexts(textChunks);
    const now = Date.now();

    let offset = 0;
    return textChunks.map((text, i) => {
      const chunkOffset = content.indexOf(text, offset);
      if (chunkOffset !== -1) offset = chunkOffset + text.length;
      return {
        id: makeChunkId(filePath, i),
        content: text,
        source: filePath,
        sourceType: 'text' as MediaType,
        mediaType: 'text' as MediaType,
        embedding: embeddings[i],
        metadata: { ...baseMeta, offset: chunkOffset !== -1 ? chunkOffset : 0 },
        updatedAt: now,
      };
    });
  }

  /** 索引文档文件（PDF, Word, Excel） */
  private async indexDocument(filePath: string, baseMeta: ChunkMetadata): Promise<Chunk[]> {
    let text = '';
    const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();

    try {
      if (ext === '.pdf') {
        const pdfParse = await import('pdf-parse').then(m => m.default || m);
        const buffer = await readFile(filePath);
        const data = await pdfParse(buffer);
        text = data.text ?? '';
      } else if (ext === '.docx') {
        const mammoth = await import('mammoth');
        const result = await mammoth.extractRawText({ path: filePath });
        text = result.value ?? '';
      } else if (ext === '.xlsx' || ext === '.xls') {
        const xlsx = await import('xlsx');
        const workbook = xlsx.readFile(filePath);
        const sheets: string[] = [];
        for (const sheetName of workbook.SheetNames) {
          const sheet = workbook.Sheets[sheetName];
          const csv = xlsx.utils.sheet_to_csv(sheet);
          sheets.push(`Sheet: ${sheetName}\n${csv}`);
        }
        text = sheets.join('\n\n');
      }
    } catch (err) {
      console.warn(`[rag:indexer] document extraction failed for ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }

    if (text.trim().length === 0) return [];

    const textChunks = splitTextIntoChunks(text);
    const embeddings = await this.embedder.embedTexts(textChunks);
    const now = Date.now();

    return textChunks.map((chunk, i) => ({
      id: makeChunkId(filePath, i),
      content: chunk,
      source: filePath,
      sourceType: 'text' as MediaType,
      mediaType: 'text' as MediaType,
      embedding: embeddings[i],
      metadata: { ...baseMeta },
      updatedAt: now,
    }));
  }

  /** 索引图像文件（OCR + 视觉特征） */
  private async indexImage(filePath: string, baseMeta: ChunkMetadata): Promise<Chunk[]> {
    const chunks: Chunk[] = [];
    const now = Date.now();

    // 1. 尝试 OCR 提取文本
    try {
      const { createWorker } = await import('tesseract.js');
      const worker = await createWorker('chi_sim+eng');
      try {
        const result = await worker.recognize(filePath);

        if (result.data.text.trim().length > 0) {
          const ocrText = result.data.text.trim();
          const embedding = await this.embedder.embedText(ocrText);
          chunks.push({
            id: makeChunkId(filePath, 0, 'ocr'),
            content: `[图像 OCR] ${ocrText.slice(0, 500)}`,
            source: filePath,
            sourceType: 'image' as MediaType,
            mediaType: 'image' as MediaType,
            embedding,
            metadata: { ...baseMeta },
            updatedAt: now,
          });
        }
      } finally {
        await worker.terminate();
      }
    } catch (err) {
      console.warn(`[rag:indexer] OCR failed for ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
    }

    // 2. 视觉特征 embedding（如果模型可用）
    try {
      const imgEmbedding = await this.embedder.embedImage(filePath);
      chunks.push({
        id: makeChunkId(filePath, 0, 'visual'),
        content: `[图像] ${basename(filePath)}`,
        source: filePath,
        sourceType: 'image' as MediaType,
        mediaType: 'image' as MediaType,
        embedding: imgEmbedding,
        metadata: { ...baseMeta },
        updatedAt: now,
      });
    } catch (err) {
      console.warn(`[rag:indexer] visual embedding failed for ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
    }

    return chunks;
  }

  /** 索引视频文件（关键帧提取 + 转写） */
  private async indexVideo(filePath: string, baseMeta: ChunkMetadata): Promise<Chunk[]> {
    const chunks: Chunk[] = [];
    const now = Date.now();

    // 视频处理较复杂，需要 ffmpeg 提取关键帧
    // 这里先实现基础元数据索引，转写和关键帧作为增强功能
    try {
      const { execSync } = await import('node:child_process');

      // 尝试获取视频时长
      let duration = 0;
      try {
        const output = execSync(
          `ffprobe -v error -show_entries format=duration -of csv=p=0 "${filePath}"`,
          { encoding: 'utf8', timeout: 10000 },
        );
        duration = parseFloat(output.trim()) || 0;
      } catch {
        // ignore
      }

      // 提取关键帧（每秒一帧，最多 10 帧）
      const keyframeCount = Math.min(10, Math.max(1, Math.floor(duration)));
      const tmpDir = `/tmp/xsbridge/rag-keyframes/${Date.now()}`;
      const { mkdir } = await import('node:fs/promises');
      await mkdir(tmpDir, { recursive: true });

      for (let i = 0; i < keyframeCount; i++) {
        const timestamp = Math.floor((duration / keyframeCount) * i);
        const framePath = `${tmpDir}/frame_${i}.jpg`;
        try {
          execSync(
            `ffmpeg -ss ${timestamp} -i "${filePath}" -frames:v 1 -q:v 2 -y "${framePath}"`,
            { timeout: 15000, stdio: 'ignore' },
          );

          // 对关键帧做视觉 embedding
          const imgEmbedding = await this.embedder.embedImage(framePath);
          chunks.push({
            id: makeChunkId(filePath, i, 'keyframe'),
            content: `[视频关键帧] ${basename(filePath)} @ ${timestamp}s`,
            source: filePath,
            sourceType: 'video' as MediaType,
            mediaType: 'video' as MediaType,
            embedding: imgEmbedding,
            metadata: { ...baseMeta, videoDuration: duration, keyframeTimestamp: timestamp },
            updatedAt: now,
          });
        } catch {
          // skip failed frames
        }
      }

      // 清理临时文件
      try {
        const { rm } = await import('node:fs/promises');
        await rm(tmpDir, { recursive: true });
      } catch {
        // ignore
      }

      // 尝试语音转写（如果 whisper 或 ffmpeg 可用）
      try {
        const audioPath = `${tmpDir}/audio.wav`;
        await mkdir(tmpDir, { recursive: true });
        execSync(
          `ffmpeg -i "${filePath}" -vn -acodec pcm_s16le -ar 16000 -ac 1 -y "${audioPath}"`,
          { timeout: 60000, stdio: 'ignore' },
        );

        // 如果 whisper 可用，转写文本
        // 这里用简单标记表示有音频内容
        const transcriptEmbedding = await this.embedder.embedText(
          `[视频语音] ${basename(filePath)} 包含语音内容`
        );
        chunks.push({
          id: makeChunkId(filePath, 0, 'transcript'),
          content: `[视频语音] ${basename(filePath)}`,
          source: filePath,
          sourceType: 'video' as MediaType,
          mediaType: 'video' as MediaType,
          embedding: transcriptEmbedding,
          metadata: { ...baseMeta, videoDuration: duration },
          updatedAt: now,
        });
      } catch {
        // whisper / ffmpeg 不可用，忽略
      }
    } catch (err) {
      console.warn(`[rag:indexer] video processing failed for ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
    }

    // 至少返回一个元数据 chunk
    if (chunks.length === 0) {
      const metaEmbedding = await this.embedder.embedText(
        `[视频] ${basename(filePath)}`
      );
      chunks.push({
        id: makeChunkId(filePath, 0, 'meta'),
        content: `[视频] ${basename(filePath)}`,
        source: filePath,
        sourceType: 'video' as MediaType,
        mediaType: 'video' as MediaType,
        embedding: metaEmbedding,
        metadata: { ...baseMeta },
        updatedAt: now,
      });
    }

    return chunks;
  }
}
