/**
 * RAG 向量存储 — 基于 LanceDB
 * 存储 chunk 的 embedding 和元数据，支持向量搜索
 */

import * as lancedb from '@lancedb/lancedb';
import { connect } from '@lancedb/lancedb';
import { Chunk, SearchResult, EMBEDDING_DIM } from './types.js';
import { cosineSimilarity } from './utils.js';
import { join } from 'node:path';
import { homedir } from 'node:os';

const DEFAULT_DB_PATH = join(homedir(), '.xsbridge', 'rag', 'lancedb');

export class VectorStore {
  private dbPath: string;
  private db: lancedb.Connection | null = null;
  private table: lancedb.Table | null = null;
  private readonly tableName = 'rag_chunks';

  constructor(dbPath?: string) {
    this.dbPath = dbPath && dbPath.trim() ? dbPath : DEFAULT_DB_PATH;
  }

  /** 初始化数据库连接 */
  async init(): Promise<void> {
    if (this.db) return;
    this.db = await connect({ uri: this.dbPath });
    console.log(`[rag:store] connected to ${this.dbPath}`);

    // 检查表是否存在
    const tables = await this.db.tableNames();
    if (tables.includes(this.tableName)) {
      this.table = await this.db.openTable(this.tableName);
      console.log(`[rag:store] opened existing table: ${this.tableName}`);
    } else {
      // 创建新表（LanceDB 需要至少一条记录来推断 schema）
      this.table = await this.db.createTable(this.tableName, [{
        id: '_dummy_',
        content: '',
        source: '',
        sourceType: 'text',
        mediaType: 'text',
        embedding: new Array(EMBEDDING_DIM).fill(0),
        metadata_json: '{}',
        updatedAt: 0,
      }]);
      console.log(`[rag:store] created new table: ${this.tableName}`);
    }
  }

  /** 确保已初始化 */
  private ensureReady(): void {
    if (!this.db || !this.table) {
      throw new Error('VectorStore not initialized. Call init() first.');
    }
  }

  /** 添加或更新 chunks */
  async upsertChunks(chunks: Chunk[]): Promise<void> {
    this.ensureReady();
    if (chunks.length === 0) return;

    const records = chunks.map((c) => ({
      id: c.id,
      content: c.content,
      source: c.source,
      sourceType: c.sourceType,
      mediaType: c.mediaType,
      embedding: c.embedding,
      metadata_json: JSON.stringify(c.metadata),
      updatedAt: c.updatedAt,
    }));

    await this.table!.add(records);
    console.log(`[rag:store] upserted ${chunks.length} chunks`);
  }

  /** 根据 source 路径删除所有相关 chunks */
  async deleteBySource(source: string): Promise<void> {
    this.ensureReady();
    await this.table!.delete(`source = '${source.replace(/'/g, "\\'")}'`);
    console.log(`[rag:store] deleted chunks for source: ${source}`);
  }

  /** 向量搜索 */
  async search(queryVector: number[], topK = 5, mediaType?: string): Promise<SearchResult[]> {
    this.ensureReady();

    let query = this.table!.vectorSearch(queryVector);
    if (mediaType) {
      query = query.where(`mediaType = '${mediaType}'`);
    }

    const results = await query.limit(topK).toArray();

    return results
      .filter((r: any) => r.id !== '_dummy_')
      .map((r: any) => ({
        chunk: {
          id: r.id,
          content: r.content,
          source: r.source,
          sourceType: r.sourceType,
          mediaType: r.mediaType,
          embedding: r.embedding,
          metadata: JSON.parse(r.metadata_json ?? '{}'),
          updatedAt: r.updatedAt,
        },
        score: r._distance !== undefined ? 1 - r._distance : cosineSimilarity(queryVector, r.embedding),
      }));
  }

  /** 多模态混合搜索：分别搜索各媒体类型，融合排序 */
  async hybridSearch(
    queryVector: number[],
    topK = 5,
    mediaTypes: string[] = ['text', 'image', 'video'],
  ): Promise<SearchResult[]> {
    const allResults: SearchResult[] = [];

    for (const mt of mediaTypes) {
      const results = await this.search(queryVector, topK * 2, mt);
      allResults.push(...results);
    }

    // 去重（按 source + content）
    const seen = new Set<string>();
    const unique: SearchResult[] = [];
    for (const r of allResults) {
      const key = `${r.chunk.source}::${r.chunk.content.slice(0, 100)}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(r);
      }
    }

    // 按分数排序，取 topK
    unique.sort((a, b) => b.score - a.score);
    return unique.slice(0, topK);
  }

  /** 获取统计信息 */
  async getStats(): Promise<{ totalChunks: number; totalSources: number }> {
    this.ensureReady();
    const all = (await this.table!.query().toArray()).filter((r: any) => r.id !== '_dummy_');
    const sources = new Set(all.map((r: any) => r.source));
    return { totalChunks: all.length, totalSources: sources.size };
  }

  /** 清空所有数据 */
  async clear(): Promise<void> {
    this.ensureReady();
    await this.db!.dropTable(this.tableName);
    this.table = await this.db!.createTable(this.tableName, []);
    console.log('[rag:store] cleared all data');
  }

  /** 关闭连接 */
  async close(): Promise<void> {
    if (this.db) {
      await this.db.close();
      this.db = null;
      this.table = null;
    }
  }
}
