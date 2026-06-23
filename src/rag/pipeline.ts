/**
 * RAG 管道
 * query → 检索 → 组装 context → 返回结果
 */

import { SearchEngine } from './search.js';
import { RAGResult, RAGConfig, SearchResult } from './types.js';

const FALLBACK_PROMPT_AUTO = `【系统提示】未从知识库（本地文件和飞书文档）中找到相关内容。以下回答由大模型直接生成，非基于知识库内容。`;

export class RAGPipeline {
  private engine: SearchEngine;
  private cfg: RAGConfig;

  constructor(engine: SearchEngine, cfg: RAGConfig) {
    this.engine = engine;
    this.cfg = cfg;
  }

  /**
   * 执行完整 RAG 流程
   * @param query 用户查询
   */
  async run(query: string): Promise<RAGResult> {
    // 1. 搜索
    const results = await this.engine.search(query);

    // 2. 判断是否足够相关
    const hasContent = results.length > 0;
    const threshold = this.cfg.similarityThreshold ?? 0.5;
    const hasRelevantContent = results.some((r) => r.score >= threshold);

    // 3. 组装 context
    let context = '';
    if (hasRelevantContent) {
      context = this.buildRAGContext(results);
    }

    return {
      results,
      hasRelevantContent,
      context,
      query,
    };
  }

  /** 构建 RAG context 字符串 */
  private buildRAGContext(results: SearchResult[]): string {
    const lines: string[] = [];
    lines.push('<rag_context>');
    lines.push('【以下内容来自知识库检索，请基于这些信息回答问题】');
    lines.push('');

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const sourceLabel = this.formatSource(r.chunk.source, r.chunk.sourceType);
      lines.push(`[${i + 1}] ${sourceLabel}（相关度: ${(r.score * 100).toFixed(1)}%）`);
      lines.push(r.chunk.content);
      lines.push('');
    }

    lines.push('</rag_context>');
    return lines.join('\n');
  }

  /** 格式化来源标注 */
  private formatSource(source: string, sourceType: string): string {
    if (sourceType === 'feishu_doc') {
      const match = source.match(/feishu:\/\/doc\/(.*)/);
      return match ? `飞书文档: ${match[1]}` : '飞书文档';
    }
    return `来源: ${source}`;
  }

  /** 获取降级模式的系统提示 */
  getFallbackPrompt(): string {
    switch (this.cfg.fallbackMode) {
      case 'confirm':
        return '【系统提示】未从知识库中找到相关内容。如需调用大模型继续回答，请回复"继续"。';
      case 'never':
        return '【系统提示】未从知识库中找到相关内容，无法回答。';
      case 'auto':
      default:
        return FALLBACK_PROMPT_AUTO;
    }
  }
}
