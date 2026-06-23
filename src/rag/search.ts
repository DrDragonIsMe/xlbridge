/**
 * RAG 检索引擎
 * 支持文本检索、视觉检索、混合检索
 */

import { EmbeddingService } from './embedding.js';
import { VectorStore } from './store.js';
import { SearchResult, RAGConfig } from './types.js';

export class SearchEngine {
  private embedder: EmbeddingService;
  private store: VectorStore;
  private cfg: RAGConfig;

  constructor(embedder: EmbeddingService, store: VectorStore, cfg: RAGConfig) {
    this.embedder = embedder;
    this.store = store;
    this.cfg = cfg;
  }

  /**
   * 搜索相关知识
   * @param query 用户查询
   * @param mediaTypes 要搜索的媒体类型（默认全部）
   */
  async search(query: string, mediaTypes?: string[]): Promise<SearchResult[]> {
    if (!this.embedder.isAvailable()) {
      console.warn('[rag:search] embedder not available');
      return [];
    }

    const topK = this.cfg.topK ?? 5;
    const threshold = this.cfg.similarityThreshold ?? 0.5;

    // 生成查询向量
    const queryVec = await this.embedder.embedText(query);

    // 确定搜索的媒体类型
    const typesToSearch = mediaTypes ?? this.getEnabledMediaTypes();

    let results: SearchResult[];
    if (typesToSearch.length === 1 && typesToSearch[0] === 'text') {
      // 仅文本检索
      results = await this.store.search(queryVec, topK, 'text');
    } else {
      // 混合检索
      results = await this.store.hybridSearch(queryVec, topK, typesToSearch);
    }

    // 按阈值过滤
    const filtered = results.filter((r) => r.score >= threshold);

    console.log(`[rag:search] query="${query.slice(0, 50)}...", found ${results.length} raw, ${filtered.length} above threshold=${threshold}`);

    return filtered;
  }

  /** 获取启用的媒体类型 */
  private getEnabledMediaTypes(): string[] {
    const types = ['text'];
    if (this.cfg.multimodal?.image) types.push('image');
    if (this.cfg.multimodal?.video) types.push('video');
    return types;
  }

  /** 判断检索结果是否足够相关 */
  hasRelevantContent(results: SearchResult[]): boolean {
    const threshold = this.cfg.similarityThreshold ?? 0.5;
    return results.some((r) => r.score >= threshold);
  }
}
