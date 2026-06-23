/**
 * RAG Embedding 服务
 * 复用 @xenova/transformers，支持文本和图像 embedding
 */

import { env, pipeline } from '@xenova/transformers';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { EMBEDDING_DIM } from './types.js';

const TEXT_MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const IMAGE_MODEL = 'Xenova/clip-vit-base-patch32';

interface EmbeddingServiceOptions {
  /** 文本模型名称 */
  textModel?: string;
  /** 图像模型名称 */
  imageModel?: string;
  /** 是否使用量化模型 */
  quantized?: boolean;
  /** 模型下载镜像 */
  remoteHost?: string;
}

export class EmbeddingService {
  private opts: Required<EmbeddingServiceOptions>;
  private textExtractor: any = null;
  private imageExtractor: any = null;
  private _available = false;
  private initPromise: Promise<void> | null = null;

  constructor(opts: EmbeddingServiceOptions = {}) {
    this.opts = {
      textModel: opts.textModel ?? TEXT_MODEL,
      imageModel: opts.imageModel ?? IMAGE_MODEL,
      quantized: opts.quantized ?? true,
      remoteHost: opts.remoteHost ?? 'https://huggingface.co',
    };

    // 设置缓存目录
    const cacheDir = join(homedir(), '.xsbridge', 'models');
    env.cacheDir = cacheDir;
    env.allowRemoteModels = true;
    env.allowLocalModels = true;

    if (this.opts.remoteHost !== 'https://huggingface.co') {
      env.remoteHost = this.opts.remoteHost;
    }
  }

  /** 是否可用 */
  isAvailable(): boolean {
    return this._available;
  }

  /** 异步初始化 */
  async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInit();
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    try {
      console.log(`[rag:embedding] loading text model: ${this.opts.textModel}...`);
      this.textExtractor = await pipeline('feature-extraction', this.opts.textModel, {
        quantized: this.opts.quantized,
      });
      console.log(`[rag:embedding] text model loaded`);

      // 图像模型可选加载（用于多模态检索）
      try {
        console.log(`[rag:embedding] loading image model: ${this.opts.imageModel}...`);
        this.imageExtractor = await pipeline('image-feature-extraction', this.opts.imageModel, {
          quantized: this.opts.quantized,
        });
        console.log(`[rag:embedding] image model loaded`);
      } catch (err) {
        console.warn(`[rag:embedding] image model failed to load: ${err instanceof Error ? err.message : String(err)}`);
        console.warn(`[rag:embedding] image search will be unavailable`);
      }

      this._available = true;
    } catch (err) {
      console.error(`[rag:embedding] failed to load: ${err instanceof Error ? err.message : String(err)}`);
      this._available = false;
    }
  }

  /** 文本 embedding */
  async embedText(text: string): Promise<number[]> {
    if (!this._available || !this.textExtractor) {
      throw new Error('Embedding service not available');
    }
    const output = await this.textExtractor(text, { pooling: 'mean', normalize: true });
    const vec: number[] = Array.from(output.data);
    // 确保维度一致
    if (vec.length !== EMBEDDING_DIM) {
      console.warn(`[rag:embedding] unexpected dimension: ${vec.length}, expected ${EMBEDDING_DIM}`);
    }
    return vec;
  }

  /** 批量文本 embedding */
  async embedTexts(texts: string[]): Promise<number[][]> {
    const results: number[][] = [];
    for (const text of texts) {
      results.push(await this.embedText(text));
    }
    return results;
  }

  /** 图像 embedding（CLIP 特征） */
  async embedImage(imagePath: string): Promise<number[]> {
    if (!this.imageExtractor) {
      throw new Error('Image embedding model not available');
    }
    const output = await this.imageExtractor(imagePath);
    return Array.from(output.data);
  }

  /** 文本 + 图像融合 embedding（用于视频检索） */
  async embedMultimodal(text: string, imagePath?: string): Promise<number[]> {
    const textVec = await this.embedText(text);
    if (!imagePath || !this.imageExtractor) {
      return textVec;
    }
    const imgVec = await this.embedImage(imagePath);
    // 简单融合：平均
    const fused = new Array(textVec.length);
    for (let i = 0; i < textVec.length; i++) {
      fused[i] = (textVec[i] + imgVec[i]) / 2;
    }
    return fused;
  }
}
