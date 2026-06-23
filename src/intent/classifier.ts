import { env, pipeline } from '@xenova/transformers';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

/** Intent description examples for zero-shot semantic classification */
export interface IntentExample {
  intent: 'text' | 'image' | 'video' | 'feishu';
  descriptions: string[];
}

/** Model configuration for intent classification */
export interface IntentModelConfig {
  /** Embedding model name (HuggingFace repo id). */
  name?: string;
  /** Use quantized INT8 model (smaller, faster). Default true. */
  quantized?: boolean;
  /** Remote host for model download. Override for mirrors. */
  remoteHost?: string;
  /** Auto-check remote for model updates on startup. Default true. */
  autoCheckUpdate?: boolean;
}

const DEFAULT_MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const DEFAULT_QUANTIZED = true;
const DEFAULT_REMOTE_HOST = 'https://huggingface.co';
const SCORE_THRESHOLD = 0.45;

/** Built-in intent descriptions — used for semantic matching */
const INTENT_DESCRIPTIONS: IntentExample[] = [
  {
    intent: 'text',
    descriptions: [
      '用户进行普通文字对话',
      '用户询问问题或聊天',
      '用户要求写代码或分析',
      '用户明确表示不要生成图片',
      '用户拒绝生成图片或视频',
      '用户说不需要画图',
      '用户只是闲聊',
    ],
  },
  {
    intent: 'image',
    descriptions: [
      '用户请求生成一张图片',
      '用户想要画一张图',
      '根据描述创建图像',
      '把文字转换成图片',
      '制作一张图片',
      '画一只动物或人物',
      '生成一幅画',
      '给我画个图',
      '从视频中截取一帧图片',
      '把视频内容转换成图片',
      '抓取视频中的一帧画面',
      '截图做成图片',
      '从视频里截图保存为图片',
      '用户想要一张静态图片',
    ],
  },
  {
    intent: 'video',
    descriptions: [
      '用户请求生成一段视频',
      '根据图片或描述制作视频',
      '由图片生成一段视频',
      '用图片制作视频',
      '基于图片创建视频',
      '创建动画或视频片段',
      '把内容转换成视频',
      '生成一个视频',
      '做一段视频',
      '制作视频',
      '用户想要动态视频',
      '把静态图片合成视频',
    ],
  },
  {
    intent: 'feishu',
    descriptions: [
      '用户请求查询飞书用户信息',
      '用户想要创建飞书文档',
      '在飞书系统里执行操作',
      '查询用户或发送消息',
      '创建文档或表格',
    ],
  },
];

/** Lightweight embedding-based intent classifier */
export class IntentClassifier {
  private cfg: Required<IntentModelConfig>;
  private extractor: any;
  private intentEmbeddings = new Map<string, number[][]>();
  private _available = false;
  private initPromise: Promise<void> | null = null;
  private versionFile: string;

  constructor(cfg?: IntentModelConfig) {
    this.cfg = {
      name: cfg?.name ?? DEFAULT_MODEL,
      quantized: cfg?.quantized ?? DEFAULT_QUANTIZED,
      remoteHost: cfg?.remoteHost ?? DEFAULT_REMOTE_HOST,
      autoCheckUpdate: cfg?.autoCheckUpdate ?? true,
    };

    // Set cache dir inside xsbridge data directory
    const cacheDir = join(homedir(), '.xsbridge', 'models');
    env.cacheDir = cacheDir;
    env.allowRemoteModels = true;
    env.allowLocalModels = true;

    // Use user-specified mirror if not default
    if (this.cfg.remoteHost && this.cfg.remoteHost !== DEFAULT_REMOTE_HOST) {
      env.remoteHost = this.cfg.remoteHost;
    }

    this.versionFile = join(cacheDir, '.intent-model-version');
  }

  /** Whether the classifier is ready for inference */
  isAvailable(): boolean {
    return this._available;
  }

  /** Async init — safe to call multiple times */
  async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInit();
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    try {
      console.log(`[intent:model] loading ${this.cfg.name} (quantized=${this.cfg.quantized})...`);
      console.log(`[intent:model] cacheDir=${env.cacheDir}`);
      if (env.remoteHost !== DEFAULT_REMOTE_HOST) {
        console.log(`[intent:model] using mirror: ${env.remoteHost}`);
      }

      this.extractor = await pipeline(
        'feature-extraction',
        this.cfg.name,
        { quantized: this.cfg.quantized },
      );

      // Pre-compute embeddings for all intent descriptions
      for (const { intent, descriptions } of INTENT_DESCRIPTIONS) {
        const embeddings: number[][] = [];
        for (const desc of descriptions) {
          const output = await this.extractor(desc, { pooling: 'mean', normalize: true });
          embeddings.push(Array.from(output.data));
        }
        this.intentEmbeddings.set(intent, embeddings);
      }

      this._available = true;
      await this.writeVersionFile();
      console.log(`[intent:model] loaded and ready (${INTENT_DESCRIPTIONS.length} intents, ${INTENT_DESCRIPTIONS.reduce((a, i) => a + i.descriptions.length, 0)} descriptions)`);

      // Non-blocking update check
      if (this.cfg.autoCheckUpdate) {
        this.checkForUpdate().catch(() => { /* ignore */ });
      }
    } catch (err) {
      console.error(`[intent:model] failed to load: ${err instanceof Error ? err.message : String(err)}`);
      console.error(`[intent:model] falling back to rule-based intent detection`);
      this._available = false;
    }
  }

  /** Classify a user query into one of the intents.
   *  Returns { intent, score }. If classifier is unavailable, returns { intent: 'text', score: 0 }. */
  async classify(query: string): Promise<{ intent: string; score: number }> {
    if (!this._available || !this.extractor) {
      return { intent: 'text', score: 0 };
    }

    const t0 = Date.now();
    const queryOutput = await this.extractor(query, { pooling: 'mean', normalize: true });
    const queryVec: number[] = Array.from(queryOutput.data);

    let bestIntent = 'text';
    let bestScore = 0;

    for (const [intent, embeddings] of this.intentEmbeddings) {
      const scores = embeddings.map((emb) => cosineSimilarity(queryVec, emb));
      const maxScore = Math.max(...scores);
      if (maxScore > bestScore) {
        bestScore = maxScore;
        bestIntent = intent;
      }
    }

    if (bestScore < SCORE_THRESHOLD) {
      bestIntent = 'text';
    }

    const elapsed = Date.now() - t0;
    console.log(`[intent:embedding] ${bestIntent} (score=${bestScore.toFixed(3)}, elapsed=${elapsed}ms)`);
    return { intent: bestIntent, score: bestScore };
  }

  /** Check if a newer model revision exists on the remote host.
   *  This is a best-effort check — failures are silently ignored. */
  private async checkForUpdate(): Promise<void> {
    try {
      // transformers.js does not expose revision metadata easily.
      // We use a simple heuristic: check if the model's config.json HEAD has changed.
      const configUrl = `${env.remoteHost ?? this.cfg.remoteHost}/${this.cfg.name}/resolve/main/config.json`;
      const res = await fetch(configUrl, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
      if (!res.ok) return;

      const etag = res.headers.get('etag') ?? res.headers.get('x-etag') ?? '';
      const current = await this.readVersionFile();

      if (current && current.etag && current.etag !== etag) {
        console.log(`[intent:model] update available: ${this.cfg.name}`);
        console.log(`[intent:model] run './start_xsbridge.sh update-model' to update`);
      }
    } catch {
      // Silently ignore network errors
    }
  }

  /** Force re-download by clearing the model cache */
  async forceUpdate(): Promise<boolean> {
    try {
      const modelCacheDir = join(env.cacheDir, this.cfg.name);
      await this.rmDir(modelCacheDir);
      console.log(`[intent:model] cache cleared for ${this.cfg.name}`);

      this.initPromise = null;
      this._available = false;
      this.intentEmbeddings.clear();
      await this.init();
      return this._available;
    } catch (err) {
      console.error(`[intent:model] update failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** Get model status for /help or status commands */
  getStatus(): { name: string; available: boolean; quantized: boolean; remoteHost: string } {
    return {
      name: this.cfg.name,
      available: this._available,
      quantized: this.cfg.quantized,
      remoteHost: env.remoteHost ?? this.cfg.remoteHost,
    };
  }

  /* ------------------------------------------------------------------ */
  /*  Helpers                                                            */
  /* ------------------------------------------------------------------ */

  private async writeVersionFile(): Promise<void> {
    try {
      await mkdir(dirname(this.versionFile), { recursive: true });
      await writeFile(this.versionFile, JSON.stringify({ model: this.cfg.name, ts: Date.now() }), 'utf8');
    } catch {
      // ignore
    }
  }

  private async readVersionFile(): Promise<{ model?: string; etag?: string; ts?: number } | null> {
    try {
      const text = await readFile(this.versionFile, 'utf8');
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  private async rmDir(dir: string): Promise<void> {
    const { rm } = await import('node:fs/promises');
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/** Cosine similarity between two normalized vectors */
function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return dot; // vectors are already normalized
}
