/**
 * 文件监控器
 * 使用 chokidar 监控目录变动，自动触发索引更新
 */

import chokidar from 'chokidar';
import type { FSWatcher } from 'chokidar';
import { FileIndexer } from './indexer.js';
import { VectorStore } from './store.js';
import { shouldWatchPath } from './utils.js';

export class FileWatcher {
  private indexer: FileIndexer;
  private store: VectorStore;
  private watchers: FSWatcher[] = [];
  private scanQueue = new Set<string>();
  private scanTimer: NodeJS.Timeout | null = null;
  private readonly debounceMs = 2000;

  constructor(indexer: FileIndexer, store: VectorStore) {
    this.indexer = indexer;
    this.store = store;
  }

  /** 启动对指定目录的监控 */
  async watch(dirs: string[]): Promise<void> {
    // 先停止已有的监控
    await this.stop();

    for (const dir of dirs) {
      console.log(`[rag:watcher] starting watch on: ${dir}`);

      const watcher = chokidar.watch(dir, {
        ignored: [
          /node_modules/,
          /\.git/,
          /\.DS_Store/,
          /Thumbs\.db/,
        ],
        persistent: true,
        ignoreInitial: false, // 启动时扫描已有文件
        awaitWriteFinish: {
          stabilityThreshold: 500,
          pollInterval: 100,
        },
      });

      watcher.on('add', (path) => this.onFileChange('add', path));
      watcher.on('change', (path) => this.onFileChange('change', path));
      watcher.on('unlink', (path) => this.onFileDelete(path));
      watcher.on('ready', () => {
        console.log(`[rag:watcher] ready: ${dir}`);
      });
      watcher.on('error', (err: unknown) => {
        console.error(`[rag:watcher] error: ${err instanceof Error ? err.message : String(err)}`);
      });

      this.watchers.push(watcher);
    }
  }

  /** 文件新增或修改 */
  private onFileChange(event: 'add' | 'change', path: string): void {
    if (!shouldWatchPath(path)) return;

    console.log(`[rag:watcher] ${event}: ${path}`);
    this.scanQueue.add(path);
    this.scheduleScan();
  }

  /** 文件删除 */
  private onFileDelete(path: string): void {
    if (!shouldWatchPath(path)) return;

    console.log(`[rag:watcher] delete: ${path}`);
    this.store.deleteBySource(path).catch((err: unknown) => {
      console.error(`[rag:watcher] failed to delete ${path}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /** 防抖调度扫描 */
  private scheduleScan(): void {
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
    }
    this.scanTimer = setTimeout(() => {
      void this.processQueue();
    }, this.debounceMs);
  }

  /** 处理队列中的文件 */
  private async processQueue(): Promise<void> {
    const files = Array.from(this.scanQueue);
    this.scanQueue.clear();
    if (files.length === 0) return;

    console.log(`[rag:watcher] indexing ${files.length} files...`);

    for (const file of files) {
      try {
        // 先删除旧的 chunks
        await this.store.deleteBySource(file);
        // 重新索引
        const chunks = await this.indexer.indexFile(file);
        if (chunks.length > 0) {
          await this.store.upsertChunks(chunks);
          console.log(`[rag:watcher] indexed ${chunks.length} chunks from ${file}`);
        }
      } catch (err) {
        console.error(`[rag:watcher] failed to index ${file}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** 手动触发全量扫描 */
  async rescan(dirs: string[]): Promise<void> {
    console.log(`[rag:watcher] manual rescan of ${dirs.length} directories...`);
    for (const dir of dirs) {
      const { glob } = await import('glob');
      const files = await glob('**/*', {
        cwd: dir,
        absolute: true,
        nodir: true,
        ignore: ['**/node_modules/**', '**/.git/**'],
      });
      for (const file of files) {
        this.scanQueue.add(file);
      }
    }
    await this.processQueue();
  }

  /** 停止所有监控 */
  async stop(): Promise<void> {
    for (const watcher of this.watchers) {
      await watcher.close();
    }
    this.watchers = [];
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    console.log('[rag:watcher] stopped all watches');
  }
}
