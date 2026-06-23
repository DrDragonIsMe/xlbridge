/**
 * 飞书文档同步
 * 通过飞书开放 API 获取云文档内容，索引到向量库
 */

import { FileIndexer } from './indexer.js';
import { VectorStore } from './store.js';
import { Chunk, MediaType } from './types.js';
import { makeChunkId, splitTextIntoChunks } from './utils.js';

interface FeishuDoc {
  documentId: string;
  title: string;
}

export class FeishuSync {
  private appId: string;
  private appSecret: string;
  private indexer: FileIndexer;
  private store: VectorStore;
  private accessToken: string | null = null;
  private tokenExpireAt = 0;

  constructor(
    appId: string,
    appSecret: string,
    indexer: FileIndexer,
    store: VectorStore,
  ) {
    this.appId = appId;
    this.appSecret = appSecret;
    this.indexer = indexer;
    this.store = store;
  }

  /** 获取 tenant_access_token */
  private async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpireAt - 60000) {
      return this.accessToken;
    }
    if (!this.appId || !this.appSecret) {
      throw new Error('Feishu appId/appSecret not configured');
    }

    const res = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret }),
    });

    const data = await res.json() as any;
    if (data.code !== 0) {
      throw new Error(`Feishu auth failed: ${data.msg}`);
    }

    const token = data.tenant_access_token as string | undefined;
    if (!token) {
      throw new Error('Feishu auth response missing tenant_access_token');
    }
    this.accessToken = token;
    this.tokenExpireAt = Date.now() + (data.expire as number) * 1000;
    return token;
  }

  /** 同步飞书文档到向量库 */
  async sync(folderTokens?: string[]): Promise<void> {
    console.log('[rag:feishu] starting sync...');

    try {
      const docs = await this.listDocs(folderTokens);
      console.log(`[rag:feishu] found ${docs.length} documents`);

      for (const doc of docs) {
        try {
          await this.indexDoc(doc);
        } catch (err) {
          console.error(`[rag:feishu] failed to index doc ${doc.title}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      console.log('[rag:feishu] sync complete');
    } catch (err) {
      console.error(`[rag:feishu] sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** 列出文档 */
  private async listDocs(folderTokens?: string[]): Promise<FeishuDoc[]> {
    const token = await this.getAccessToken();
    const docs: FeishuDoc[] = [];

    if (folderTokens && folderTokens.length > 0) {
      for (const folderToken of folderTokens) {
        const folderDocs = await this.listFolderDocs(folderToken, token);
        docs.push(...folderDocs);
      }
    } else {
      // 获取用户最近访问的文档
      const res = await fetch('https://open.feishu.cn/open-apis/drive/v1/files?order_by=EditedTime&direction=DESC&page_size=50', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json() as any;
      if (data.code === 0 && data.data?.files) {
        for (const file of data.data.files) {
          if (file.type === 'docx' || file.type === 'doc') {
            docs.push({ documentId: file.token, title: file.name });
          }
        }
      }
    }

    return docs;
  }

  /** 列出文件夹中的文档 */
  private async listFolderDocs(folderToken: string, token: string): Promise<FeishuDoc[]> {
    const docs: FeishuDoc[] = [];
    let pageToken: string | undefined;

    do {
      const url = new URL('https://open.feishu.cn/open-apis/drive/v1/files');
      url.searchParams.set('folder_token', folderToken);
      url.searchParams.set('page_size', '50');
      if (pageToken) url.searchParams.set('page_token', pageToken);

      const res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json() as any;

      if (data.code !== 0) break;

      for (const file of data.data?.files ?? []) {
        if (file.type === 'docx' || file.type === 'doc') {
          docs.push({ documentId: file.token, title: file.name });
        }
        // 递归子文件夹
        if (file.type === 'folder') {
          const subDocs = await this.listFolderDocs(file.token, token);
          docs.push(...subDocs);
        }
      }

      pageToken = data.data?.next_page_token;
    } while (pageToken);

    return docs;
  }

  /** 索引单个文档 */
  private async indexDoc(doc: FeishuDoc): Promise<void> {
    const token = await this.getAccessToken();

    // 获取文档内容
    const blocks = await this.fetchDocBlocks(doc.documentId, token);
    const text = this.extractTextFromBlocks(blocks);

    if (text.trim().length === 0) {
      console.log(`[rag:feishu] doc ${doc.title} is empty, skipping`);
      return;
    }

    // 删除旧数据
    const sourceId = `feishu://doc/${doc.documentId}`;
    await this.store.deleteBySource(sourceId);

    // 分块并嵌入
    const chunks = splitTextIntoChunks(text);
    const embeddings = await this.indexer.embedTexts(chunks);
    const now = Date.now();

    const docChunks: Chunk[] = chunks.map((content, i) => ({
      id: makeChunkId(sourceId, i),
      content,
      source: sourceId,
      sourceType: 'feishu_doc' as MediaType,
      mediaType: 'text' as MediaType,
      embedding: embeddings[i],
      metadata: { feishuDocTitle: doc.title },
      updatedAt: now,
    }));

    await this.store.upsertChunks(docChunks);
    console.log(`[rag:feishu] indexed ${docChunks.length} chunks from "${doc.title}"`);
  }

  /** 获取文档 blocks */
  private async fetchDocBlocks(documentId: string, token: string): Promise<any[]> {
    const blocks: any[] = [];
    let pageToken: string | undefined;

    do {
      const url = new URL(`https://open.feishu.cn/open-apis/docx/v1/documents/${documentId}/blocks`);
      url.searchParams.set('page_size', '500');
      url.searchParams.set('document_revision_id', '-1');
      if (pageToken) url.searchParams.set('page_token', pageToken);

      const res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json() as any;

      if (data.code !== 0) {
        console.warn(`[rag:feishu] failed to fetch blocks for ${documentId}: ${data.msg}`);
        break;
      }

      blocks.push(...(data.data?.items ?? []));
      pageToken = data.data?.page_token;
    } while (pageToken);

    return blocks;
  }

  /** 从 blocks 中提取纯文本 */
  private extractTextFromBlocks(blocks: any[]): string {
    const texts: string[] = [];

    for (const block of blocks) {
      const type = block.block_type;
      const textElements = block[type]?.elements ?? [];

      for (const el of textElements) {
        if (el.text_run?.content) {
          texts.push(el.text_run.content);
        }
      }

      // 处理表格（简化：提取表格中的文本）
      if (type === 4 && block[type]?.cells) {
        for (const cell of block[type].cells) {
          texts.push(this.extractTextFromBlocks([cell]));
        }
      }

      texts.push('\n');
    }

    return texts.join('');
  }
}
