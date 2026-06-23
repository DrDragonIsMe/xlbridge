/**
 * RAG 模块入口
 * 统一管理 embedding、存储、索引、检索、管道
 */

import { EmbeddingService } from './embedding.js';
import { VectorStore } from './store.js';
import { FileIndexer } from './indexer.js';
import { FileWatcher } from './watcher.js';
import { SearchEngine } from './search.js';
import { RAGPipeline } from './pipeline.js';
import { FeishuSync } from './feishuSync.js';
import type { RAGConfig, RAGResult, IndexStatus } from './types.js';

export type { RAGConfig, RAGResult, SearchResult, Chunk } from './types.js';

export class RAGService {
  private cfg: RAGConfig;
  private embedder: EmbeddingService;
  private store: VectorStore;
  private indexer: FileIndexer;
  private watcher: FileWatcher;
  private engine: SearchEngine;
  private pipeline: RAGPipeline;
  private feishuSync: FeishuSync | null = null;
  private _initialized = false;

  constructor(cfg: RAGConfig) {
    this.cfg = cfg;
    this.embedder = new EmbeddingService({
      quantized: true,
    });
    this.store = new VectorStore(cfg.dbPath);
    this.indexer = new FileIndexer(this.embedder);
    this.watcher = new FileWatcher(this.indexer, this.store);
    this.engine = new SearchEngine(this.embedder, this.store, cfg);
    this.pipeline = new RAGPipeline(this.engine, cfg);
  }

  /** 是否已初始化 */
  isInitialized(): boolean {
    return this._initialized;
  }

  /** 初始化 RAG 服务 */
  async init(appId?: string, appSecret?: string): Promise<void> {
    if (this._initialized) return;

    console.log('[rag] initializing...');

    // 1. 初始化 embedding
    await this.embedder.init();

    // 2. 初始化向量存储
    await this.store.init();

    // 3. 启动文件监控
    if (this.cfg.localDirs && this.cfg.localDirs.length > 0) {
      await this.watcher.watch(this.cfg.localDirs);
    }

    // 4. 初始化飞书同步
    if (this.cfg.feishuDocs?.enabled && appId && appSecret) {
      this.feishuSync = new FeishuSync(appId, appSecret, this.indexer, this.store);
      await this.feishuSync.sync(this.cfg.feishuDocs.folderTokens);
      // 每小时自动同步
      setInterval(() => {
        this.feishuSync?.sync(this.cfg.feishuDocs?.folderTokens).catch((err) => {
          console.error('[rag] periodic feishu sync failed:', err);
        });
      }, 60 * 60 * 1000);
    }

    const stats = await this.store.getStats();
    console.log(`[rag] initialized: ${stats.totalChunks} chunks from ${stats.totalSources} sources`);

    this._initialized = true;
  }

  /** 执行 RAG 查询 */
  async query(query: string): Promise<RAGResult> {
    if (!this._initialized) {
      console.warn('[rag] not initialized, returning empty result');
      return {
        results: [],
        hasRelevantContent: false,
        context: '',
        query,
      };
    }
    return this.pipeline.run(query);
  }

  /** 获取降级提示 */
  getFallbackPrompt(): string {
    return this.pipeline.getFallbackPrompt();
  }

  /** 手动触发飞书同步 */
  async syncFeishu(): Promise<void> {
    if (!this.feishuSync) {
      throw new Error('Feishu sync not configured');
    }
    await this.feishuSync.sync(this.cfg.feishuDocs?.folderTokens);
  }

  /** 手动重新扫描本地目录 */
  async rescanLocal(): Promise<void> {
    if (this.cfg.localDirs && this.cfg.localDirs.length > 0) {
      await this.watcher.rescan(this.cfg.localDirs);
    }
  }

  /** 获取状态 */
  async getStatus(): Promise<IndexStatus> {
    const stats = await this.store.getStats();
    return {
      totalFiles: stats.totalSources,
      totalChunks: stats.totalChunks,
      lastScanAt: Date.now(),
      isScanning: false,
    };
  }

  /** 停止服务 */
  async stop(): Promise<void> {
    await this.watcher.stop();
    await this.store.close();
    this._initialized = false;
    console.log('[rag] stopped');
  }
}
