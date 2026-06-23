import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execSync, spawn } from 'node:child_process';
import type {
  LarkChannel,
  LarkChannelOptions,
  NormalizedMessage,
} from '@larksuiteoapi/node-sdk';
import { Domain, LoggerLevel, createLarkChannel } from '@larksuiteoapi/node-sdk';
import type { BridgeConfig, IntentMatcher } from './config/schema.js';
import { isChatAllowed, isUserAllowed } from './config/schema.js';
import { runClaude } from './claude.js';
import type { ClaudeRun } from './claude.js';
import { IntentClassifier } from './intent/classifier.js';
import { RAGService } from './rag/index.js';
import { StatsCollector, type IntentType } from './web/stats.js';

const DEBOUNCE_MS = 600;
const FLUSH_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes hard limit

interface PendingMessage {
  msgs: NormalizedMessage[];
  timer: NodeJS.Timeout;
}

/** Intent classification for routing */
type Intent = 'text' | 'image' | 'video' | 'feishu' | 'command';

export class Bridge {
  private channel: LarkChannel | null = null;
  private cfg: BridgeConfig;
  private pending = new Map<string, PendingMessage>();
  private activeScopes = new Set<string>();
  /** scope → sessionId mapping for conversation continuity */
  private sessions = new Map<string, string>();
  /** scope → backlog messages, accumulated while a run is active */
  private backlog = new Map<string, NormalizedMessage[]>();
  /** scope → active ClaudeRun for /stop support */
  private activeRuns = new Map<string, ClaudeRun>();
  /** Detected lark-cli path */
  private larkCliPath: string | null = null;
  /** Embedding-based intent classifier (optional, lazy-init) */
  private classifier: IntentClassifier;
  /** RAG service (optional, lazy-init) */
  private rag: RAGService | null = null;
  /** Stats collector for the web admin UI */
  private stats: StatsCollector;

  constructor(cfg: BridgeConfig, stats?: StatsCollector) {
    this.cfg = cfg;
    this.stats = stats ?? new StatsCollector();
    this.larkCliPath = this.detectLarkCli();
    this.classifier = new IntentClassifier(cfg.intentModel);

    // 初始化 RAG 服务（如果配置了）
    if (cfg.rag) {
      this.rag = new RAGService(cfg.rag);
    }
  }

  getBotName(): string | undefined {
    return this.channel?.botIdentity?.name ?? undefined;
  }

  getStatsCollector(): StatsCollector {
    return this.stats;
  }

  getStatus() {
    return {
      botName: this.getBotName(),
      connected: Boolean(this.channel),
      activeSessions: this.sessions.size,
      activeRuns: this.activeRuns.size,
      pendingScopes: this.pending.size,
      backloggedScopes: this.backlog.size,
      stats: this.stats.getSnapshot(),
    };
  }

  async start(): Promise<void> {
    const opts: LarkChannelOptions = {
      appId: this.cfg.appId,
      appSecret: this.cfg.appSecret,
      domain: this.cfg.tenant === 'lark' ? Domain.Lark : Domain.Feishu,
      source: 'xsbridge',
      loggerLevel: LoggerLevel.warn,
      policy: {
        dmMode: 'open',
        requireMention: false,
        respondToMentionAll: false,
      },
      safety: {
        chatQueue: { enabled: false },
      },
      outbound: {
        streamThrottleMs: 400,
      },
      wsConfig: {
        pingTimeout: 30,
      },
      handshakeTimeoutMs: 15_000,  // ← 增加握手超时
    };

    this.channel = createLarkChannel(opts);

    // Lazy-init the embedding classifier in the background.
    // It will warm up on first use; if it fails, rule-based detection remains available.
    this.classifier.init().catch((err: unknown) => {
      console.error('[intent:model] background init failed:', err);
    });

    // Initialize RAG service in the background
    if (this.rag) {
      this.rag.init(this.cfg.appId, this.cfg.appSecret).catch((err: unknown) => {
        console.error('[rag] background init failed:', err);
      });
    }

    this.channel.on({
      message: async (msg) => {
        try {
          await this.handleMessage(msg);
        } catch (err) {
          console.error('[message handler error]', err);
          try {
            await this.sendText(
              msg.chatId,
              `❌ 消息处理出错: ${err instanceof Error ? err.message : String(err)}`,
              msg.messageId,
            );
          } catch (sendErr) {
            console.error('[message handler] failed to notify user of error:', sendErr);
          }
        }
      },
      reject: (evt) => {
        console.log('[rejected]', evt.reason, evt.chatId);
      },
      reconnecting: () => {
        console.log('[ws] reconnecting...');
      },
      reconnected: () => {
        console.log('[ws] reconnected');
      },
      error: (err) => {
        console.error('[ws error]', err);
      },
    });

    await this.channel.connect();
    const identity = this.channel.botIdentity;
    console.log(
      `✓ Connected as ${identity?.name ?? 'unknown'} (${identity?.openId ?? '-'})`
    );
    if (this.larkCliPath) {
      console.log(`✓ lark-cli detected: ${this.larkCliPath}`);
    }
    console.log('Listening for messages. Press Ctrl+C to exit.\n');
  }

  async stop(): Promise<void> {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
    }
    this.pending.clear();

    if (this.channel) {
      await this.channel.disconnect();
      this.channel = null;
    }

    if (this.rag) {
      await this.rag.stop();
    }
  }

  /** Detect lark-cli in PATH */
  private detectLarkCli(): string | null {
    try {
      const path = execSync('which lark-cli 2>/dev/null', { encoding: 'utf8' }).trim();
      return path || null;
    } catch {
      return null;
    }
  }

  /**
   * Classify user intent.
   * 1. Try embedding-based semantic classification (if model loaded).
   * 2. Fallback to configurable keyword/regex rules.
   */
  private async detectIntent(content: string): Promise<Intent> {
    const text = content.trim().toLowerCase();

    // Commands are always hardcoded
    if (text.startsWith('/')) return 'command';

    // --- Step 1: Embedding classification ---
    if (this.classifier.isAvailable()) {
      try {
        const { intent, score } = await this.classifier.classify(text);
        if (score >= 0.45) {
          console.log(`[intent:route] embedding → ${intent} (score=${score.toFixed(3)})`);
          return intent as Intent;
        }
        // Low confidence: fall through to rules for a second opinion
        console.log(`[intent:route] embedding low confidence (${score.toFixed(3)}), trying rules`);
      } catch (err) {
        console.error('[intent:route] embedding error:', err);
      }
    }

    // --- Step 2: Rule-based fallback ---
    const matchers = this.cfg.intentMatchers;

    const matched: Intent[] = [];
    if (this.matchIntent(text, matchers?.image)) matched.push('image');
    if (this.matchIntent(text, matchers?.video)) matched.push('video');
    if (this.larkCliPath && this.matchIntent(text, matchers?.feishu)) {
      matched.push('feishu');
    }

    // Disambiguation: if both image and video match, pick the one whose
    // target keyword appears later in the text.
    if (matched.includes('image') && matched.includes('video')) {
      const lastVideo = text.lastIndexOf('视频');
      const lastImage = Math.max(text.lastIndexOf('图片'), text.lastIndexOf('图'));
      if (lastVideo > lastImage) return 'video';
      if (lastImage > lastVideo) return 'image';
      return 'video';
    }
    if (matched.includes('video')) return 'video';
    if (matched.includes('image')) return 'image';
    if (matched.includes('feishu')) return 'feishu';

    return 'text';
  }

  /** Handle RAG sub-commands */
  private async handleRagCommand(subCmd: string, msg: NormalizedMessage): Promise<void> {
    if (!this.rag) {
      await this.sendText(msg.chatId, '❌ RAG 未配置', msg.messageId);
      return;
    }

    try {
      if (subCmd === 'sync') {
        await this.sendText(msg.chatId, '⏳ 正在同步飞书文档...', msg.messageId);
        await this.rag.syncFeishu();
        await this.sendText(msg.chatId, '✓ 飞书文档同步完成', msg.messageId);
      } else if (subCmd === 'status') {
        const status = await this.rag.getStatus();
        const text = `📚 **RAG 状态**\n` +
          `- 索引文件数: ${status.totalFiles}\n` +
          `- 总 chunk 数: ${status.totalChunks}\n` +
          `- 本地目录: ${this.cfg.rag?.localDirs?.join(', ') ?? '未配置'}\n` +
          `- 飞书文档: ${this.cfg.rag?.feishuDocs?.enabled ? '已启用' : '未启用'}\n` +
          `- 降级模式: ${this.cfg.rag?.fallbackMode ?? 'auto'}`;
        await this.sendText(msg.chatId, text, msg.messageId);
      } else if (subCmd === 'rescan') {
        await this.sendText(msg.chatId, '⏳ 正在重新扫描本地目录...', msg.messageId);
        await this.rag.rescanLocal();
        await this.sendText(msg.chatId, '✓ 本地目录扫描完成', msg.messageId);
      } else {
        await this.sendText(msg.chatId, `未知 RAG 命令: ${subCmd}\n可用: sync, status, rescan`, msg.messageId);
      }
    } catch (err) {
      console.error('[rag:cmd] error:', err);
      await this.sendText(msg.chatId, `❌ RAG 命令失败: ${err instanceof Error ? err.message : String(err)}`, msg.messageId);
    }
  }

  /** Test a single matcher against text. Regex takes precedence over keywords. */
  private matchIntent(text: string, matcher: IntentMatcher | undefined): boolean {
    if (!matcher) return false;

    if (matcher.regex) {
      try {
        const re = new RegExp(matcher.regex, 'i');
        if (re.test(text)) return true;
      } catch {
        console.warn(`[intent] invalid regex: ${matcher.regex}`);
      }
    }

    if (matcher.keywords && matcher.keywords.length > 0) {
      return matcher.keywords.some((k: string) => text.includes(k.toLowerCase()));
    }

    return false;
  }

  private async handleMessage(msg: NormalizedMessage): Promise<void> {
    const isP2p = msg.chatType === 'p2p';
    const scope = msg.threadId ? `${msg.chatId}:${msg.threadId}` : msg.chatId;
    const content = msg.content.trim();

    this.stats.recordMessage();
    console.log(`[msg] ${msg.senderName ?? msg.senderId}: ${content.slice(0, 100)}${content.length > 100 ? '...' : ''}`);

    // Access control
    if (!isP2p && !isChatAllowed(this.cfg, msg.chatId)) {
      if (msg.mentionedBot) {
        await this.sendText(msg.chatId, '👋 当前群不在响应列表中，bot 不会处理消息。', msg.messageId);
      }
      return;
    }

    if (isP2p && !isUserAllowed(this.cfg, msg.senderId)) {
      return;
    }

    // Group mention policy
    if (!isP2p && this.cfg.requireMentionInGroup !== false && !msg.mentionedBot) {
      return;
    }

    // Check for commands
    const trimmed = content;
    if (trimmed.startsWith('/')) {
      this.stats.recordIntent('command');
    }

    if (trimmed === '/new' || trimmed === '/reset') {
      const p = this.pending.get(scope);
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(scope);
      }
      this.sessions.delete(scope);
      await this.sendText(msg.chatId, '✓ 已重置会话。', msg.messageId);
      return;
    }

    if (trimmed === '/stop') {
      const p = this.pending.get(scope);
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(scope);
      }
      const run = this.activeRuns.get(scope);
      if (run) {
        await run.stop();
        await this.sendText(msg.chatId, '⏹ 已中断当前任务。', msg.messageId);
      } else if (!p) {
        await this.sendText(msg.chatId, '⏹ 没有正在运行的任务。', msg.messageId);
      } else {
        await this.sendText(msg.chatId, '⏹ 已中断。', msg.messageId);
      }
      return;
    }

    if (trimmed === '/help') {
      const modelStatus = this.classifier.getStatus();
      const modelLine = modelStatus.available
        ? `\n🧠 意图识别: ${modelStatus.name} (${modelStatus.quantized ? '量化' : '全精度'})\n`
        : '\n🧠 意图识别: 规则匹配（关键词+正则）\n';

      const ragLine = this.cfg.rag
        ? `\n📚 RAG: ${this.cfg.rag.localDirs?.length ? '本地目录' : ''}${this.cfg.rag.feishuDocs?.enabled ? ' + 飞书文档' : ''}\n`
        : '';

      await this.sendText(
        msg.chatId,
        '**xsbridge 命令**\n' +
          '- `/new` 或 `/reset` — 重置会话\n' +
          '- `/stop` — 中断当前任务\n' +
          '- `/help` — 显示帮助\n' +
          (this.cfg.rag ? '- `/rag sync` — 手动同步飞书文档\n' : '') +
          (this.cfg.rag ? '- `/rag status` — 查看 RAG 索引状态\n' : '') +
          (this.cfg.rag ? '- `/rag rescan` — 重新扫描本地目录\n' : '') +
          modelLine +
          ragLine +
          '支持功能：\n' +
          '- 直接发消息与 Claude 对话\n' +
          '- 「生成图片/画一张...」生成图片\n' +
          '- 「生成视频/做一段视频...」生成视频\n' +
          (this.larkCliPath ? '- 「查询用户/创建文档...」飞书操作\n' : '') +
          '\n图片/视频生成完成后会自动发送到对话中。',
        msg.messageId,
      );
      return;
    }

    // RAG commands
    if (trimmed.startsWith('/rag ')) {
      const subCmd = trimmed.slice(5).trim();
      await this.handleRagCommand(subCmd, msg);
      return;
    }

    // Intent routing
    const intent = await this.detectIntent(content);
    // Commands are already recorded above (all '/'-prefixed messages).
    // Avoid double-counting when an unknown command reaches this point.
    if (intent !== 'command') {
      this.stats.recordIntent(intent as IntentType);
    }
    console.log(`[intent] ${intent}`);

    if (intent === 'image' || intent === 'video') {
      // Media generation is async — do not block text pipeline
      this.handleMediaIntent(intent, msg).catch((err) => {
        console.error('[media intent error]', err);
      });
      return;
    }

    if (intent === 'feishu') {
      this.handleFeishuIntent(msg).catch((err) => {
        console.error('[feishu intent dispatch error]', err);
      });
      return;
    }

    // Debounce for text: accumulate rapid messages in the same scope
    const existing = this.pending.get(scope);
    if (existing) {
      clearTimeout(existing.timer);
      existing.msgs.push(msg);
      existing.timer = setTimeout(() => {
        (async () => {
          const p = this.pending.get(scope);
          this.pending.delete(scope);
          if (p) {
            const merged = this.mergeMessages(p.msgs);
            await this.flush(scope, merged);
          }
        })().catch((err) => {
          console.error('[debounce flush error]', err);
        });
      }, DEBOUNCE_MS);
      this.pending.set(scope, existing);
      return;
    }

    const timer = setTimeout(() => {
      (async () => {
        const p = this.pending.get(scope);
        this.pending.delete(scope);
        if (p) {
          const merged = this.mergeMessages(p.msgs);
          await this.flush(scope, merged);
        }
      })().catch((err) => {
        console.error('[debounce flush error]', err);
      });
    }, DEBOUNCE_MS);

    this.pending.set(scope, { msgs: [msg], timer });
  }

  /** Handle image/video generation with fallback support */
  private async handleMediaIntent(
    intent: 'image' | 'video',
    msg: NormalizedMessage,
  ): Promise<void> {
    const { chatId, messageId, threadId } = msg;
    const mm = this.cfg.multimodal;

    if (!mm) {
      await this.sendText(chatId, '❌ 未配置媒体生成功能', messageId);
      return;
    }

    const targetType = intent; // 'image' or 'video'
    const mediaLabel = intent === 'image' ? '图片' : '视频';
    const waitEstimate = intent === 'image' ? '10-30' : '30-180';

    // Check if target model is available
    if (this.isModelEnabled(mm, targetType)) {
      // Normal path: target model is available
      await this.sendText(chatId, `⏳ 正在生成${mediaLabel}，请稍候（约 ${waitEstimate} 秒）...`, messageId);

      let prompt = msg.content.trim();
      const keywords = intent === 'image'
        ? (this.cfg.intentMatchers?.image?.keywords ?? [])
        : (this.cfg.intentMatchers?.video?.keywords ?? []);
      for (const kw of keywords) {
        prompt = prompt.replace(kw, '');
      }
      prompt = prompt.trim().replace(/^[，,、\.\s]+/, '').trim();
      if (!prompt) prompt = intent === 'image' ? '一只可爱的猫' : '一只小猫在草地上玩耍';

      console.log(`[media] ${intent} prompt: ${prompt}`);

      try {
        if (intent === 'image') {
          const adapter = mm.image?.script ? 'custom-script' : 'openai-api';
          console.log(`[media] routing to IMAGE channel, adapter=${adapter}`);
          await this.generateImageAsync(chatId, messageId, threadId, prompt, mm);
        } else {
          const scriptPath = mm.video?.script || '/tmp/xsbridge/gen-video';
          console.log(`[media] routing to VIDEO channel, script=${scriptPath}`);
          await this.generateVideoAsync(chatId, messageId, threadId, prompt, mm);
        }
      } catch (err) {
        console.error(`[media] ${intent} generation failed:`, err);
        await this.sendText(chatId, `❌ ${mediaLabel}生成失败: ${err instanceof Error ? err.message : String(err)}`, messageId);
      }
      return;
    }

    // Target model unavailable — try fallback chain
    const reason = this.getModelUnavailableReason(mm, targetType);
    console.log(`[media:fallback] ${targetType} model unavailable: ${reason}`);

    const fallbacks = this.getFallbackModels(mm, targetType);

    if (fallbacks.length === 0) {
      await this.sendText(
        chatId,
        `❌ ${mediaLabel}模型不可用（${reason}），且没有配置可用的降级方案。\n请配置至少一个模型（文本/图片/视频）的 API Key 或自定义脚本。`,
        messageId,
      );
      return;
    }

    // Try each fallback in order
    for (const fallbackType of fallbacks) {
      console.log(`[media:fallback] trying fallback: ${targetType} → ${fallbackType}`);

      try {
        if (fallbackType === 'text') {
          // Fallback to text model (Claude generates code)
          let prompt = msg.content.trim();
          const keywords = intent === 'image'
            ? (this.cfg.intentMatchers?.image?.keywords ?? [])
            : (this.cfg.intentMatchers?.video?.keywords ?? []);
          for (const kw of keywords) {
            prompt = prompt.replace(kw, '');
          }
          prompt = prompt.trim().replace(/^[，,、\.\s]+/, '').trim();
          if (!prompt) prompt = intent === 'image' ? '一只可爱的猫' : '一只小猫在草地上玩耍';

          await this.generateViaTextModel(targetType, chatId, messageId, threadId, prompt, mm, reason);
          return;
        } else if (fallbackType === 'image') {
          // Video → Image fallback
          await this.sendText(
            chatId,
            `⚠️ 视频模型不可用（${reason}），已降级为生成关键帧图片...`,
            messageId,
          );
          let prompt = msg.content.trim();
          const keywords = this.cfg.intentMatchers?.video?.keywords ?? [];
          for (const kw of keywords) {
            prompt = prompt.replace(kw, '');
          }
          prompt = `生成一张代表以下视频内容的图片: ${prompt.trim()}`;
          await this.generateImageAsync(chatId, messageId, threadId, prompt, mm);
          return;
        } else if (fallbackType === 'video') {
          // Image → Video fallback
          await this.sendText(
            chatId,
            `⚠️ 图片模型不可用（${reason}），已降级为生成短视频...`,
            messageId,
          );
          let prompt = msg.content.trim();
          const keywords = this.cfg.intentMatchers?.image?.keywords ?? [];
          for (const kw of keywords) {
            prompt = prompt.replace(kw, '');
          }
          prompt = `生成一段简短视频，内容为: ${prompt.trim()}`;
          await this.generateVideoAsync(chatId, messageId, threadId, prompt, mm);
          return;
        }
      } catch (err) {
        console.error(`[media:fallback] ${targetType} → ${fallbackType} failed:`, err);
        // Continue to next fallback
      }
    }

    // All fallbacks exhausted
    await this.sendText(
      chatId,
      `❌ ${mediaLabel}模型不可用（${reason}），所有降级方案均失败。\n请检查模型配置或稍后重试。`,
      messageId,
    );
  }

  /** Check if a model type is configured and enabled */
  private isModelEnabled(
    mm: NonNullable<BridgeConfig['multimodal']>,
    type: 'text' | 'image' | 'video',
  ): boolean {
    // Text fallback always uses Claude CLI, so it's always available
    if (type === 'text') return true;
    const provider = mm[type];
    if (!provider) return false;
    if (provider.enabled === false) return false;
    return Boolean(provider.apiKey) || Boolean(provider.script);
  }

  /** Get the reason why a model is unavailable */
  private getModelUnavailableReason(
    mm: NonNullable<BridgeConfig['multimodal']>,
    type: 'text' | 'image' | 'video',
  ): string {
    const provider = mm[type];
    if (!provider) return '未配置';
    if (provider.enabled === false) return '已禁用';
    if (!provider.apiKey && !provider.script) return '未配置 API Key 或自定义脚本';
    return '未知原因';
  }

  /** Get ordered list of fallback model types for a given target */
  private getFallbackModels(
    mm: NonNullable<BridgeConfig['multimodal']>,
    targetType: 'image' | 'video',
  ): ('text' | 'image' | 'video')[] {
    const provider = mm[targetType];
    const configured = provider?.fallback?.tryModels ?? [];
    if (configured.length > 0) {
      return configured.filter((t: 'text' | 'image' | 'video') => t !== targetType && this.isModelEnabled(mm, t));
    }
    // Default fallback: try text first, then the other media type
    const defaults: ('text' | 'image' | 'video')[] = [];
    if (this.isModelEnabled(mm, 'text')) defaults.push('text');
    const other: 'image' | 'video' = targetType === 'image' ? 'video' : 'image';
    if (this.isModelEnabled(mm, other)) defaults.push(other);
    return defaults;
  }

  /** Execute media generation via text model fallback (Claude writes code) */
  private async generateViaTextModel(
    targetType: 'image' | 'video',
    chatId: string,
    replyTo: string,
    threadId: string | undefined,
    prompt: string,
    mm: NonNullable<BridgeConfig['multimodal']>,
    reason: string,
  ): Promise<void> {
    const mediaLabel = targetType === 'image' ? '图片' : '视频';
    const subDir = targetType === 'image' ? 'images' : 'videos';
    const mediaDir = mm.mediaDir ?? '/tmp/xsbridge/media';

    console.log(`[media:fallback] ${targetType} → text (reason: ${reason})`);

    // Send notification about fallback
    await this.sendText(
      chatId,
      `⚠️ ${mediaLabel}模型不可用：${reason}\n正在用文本模型生成代码来创建${mediaLabel}，请稍候...`,
      replyTo,
    );

    // Build fallback prompt
    const fallbackPrompt = `<fallback_generation>
目标类型: ${mediaLabel}
用户请求: ${prompt}
降级原因: ${targetType}模型${reason}

请用 Python 代码生成${mediaLabel}，保存到 ${mediaDir}/${subDir}/ 目录下。
生成完成后只需描述内容，不要输出文件路径。bridge 会自动发送生成的文件。
</fallback_generation>

${prompt}`;

    const scope = threadId ? `${chatId}:${threadId}` : chatId;
    const sessionId = this.sessions.get(scope);

    const run = runClaude({
      prompt: fallbackPrompt,
      binary: this.cfg.claudeBinary,
      model: this.cfg.model,
      sessionId,
      multimodal: mm,
    });

    let textBuffer = '';
    let timedOut = false;
    this.activeRuns.set(scope, run);

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      void run.stop();
      console.log(`[media:fallback] timeout, scope=${scope}`);
    }, FLUSH_TIMEOUT_MS);

    const sendOpts = { replyTo, ...(threadId ? { replyInThread: true } : {}) };

    try {
      await this.channel!.stream(
        chatId,
        {
          markdown: async (ctrl) => {
            const startTime = Date.now();
            let stepCount = 0;
            let lastDisplay = '';

            const heartbeatText = () => {
              const elapsed = Math.floor((Date.now() - startTime) / 1000);
              return `\n\n⏳ ${mediaLabel}生成中...（已用时 ${elapsed} 秒${stepCount > 0 ? `，已执行 ${stepCount} 步` : ''}）`;
            };

            const heartbeatTimer = setInterval(() => {
              const display = textBuffer + heartbeatText();
              if (display !== lastDisplay) {
                lastDisplay = display;
                ctrl.setContent(display).catch(() => {});
              }
            }, 10000);

            try {
              for await (const evt of run.events) {
                if (timedOut) break;
                if (evt.type === 'text' && evt.delta) {
                  textBuffer += evt.delta;
                  await ctrl.setContent(textBuffer);
                  lastDisplay = textBuffer;
                } else if (evt.type === 'tool_use') {
                  stepCount++;
                  if (!textBuffer.includes('正在处理')) {
                    textBuffer += '⏳ 正在处理...\n\n';
                    await ctrl.setContent(textBuffer);
                    lastDisplay = textBuffer;
                  }
                } else if (evt.type === 'system' && evt.sessionId) {
                  this.sessions.set(scope, evt.sessionId);
                } else if (evt.type === 'usage') {
                  if (evt.costUsd !== undefined) {
                    console.log(`[usage] cost=$${evt.costUsd.toFixed(4)}`);
                  }
                } else if (evt.type === 'done') {
                  break;
                } else if (evt.type === 'error') {
                  console.error('[claude error]', evt.message);
                  if (!textBuffer) {
                    textBuffer = `❌ ${evt.message ?? '生成失败'}`;
                    await ctrl.setContent(textBuffer);
                    lastDisplay = textBuffer;
                  }
                  break;
                }
              }

              if (timedOut && !textBuffer.includes('超时')) {
                textBuffer += '\n\n⏳ 处理超时，已中断。';
                await ctrl.setContent(textBuffer);
              } else if (!textBuffer) {
                textBuffer = '_（无输出）_';
                await ctrl.setContent(textBuffer);
              }
            } finally {
              clearInterval(heartbeatTimer);
            }
          },
        },
        sendOpts,
      );
    } finally {
      clearTimeout(timeoutTimer);
      this.activeRuns.delete(scope);
      // After text reply is done, check for generated media files
      await this.sendMediaFiles(chatId, replyTo, threadId);
    }
  }

  /** Generate image via custom script or OpenAI-compatible API (async, non-blocking) */
  private async generateImageAsync(
    chatId: string,
    replyTo: string,
    threadId: string | undefined,
    prompt: string,
    mm: NonNullable<BridgeConfig['multimodal']>,
  ): Promise<void> {
    const mediaDir = mm.mediaDir ?? '/tmp/xsbridge/media';
    const imageDir = join(mediaDir, 'images');
    await mkdir(imageDir, { recursive: true });
    const outputFile = join(imageDir, `img_${Date.now()}.png`);

    // --- Custom script path (highest priority) ---
    if (mm.image?.script) {
      console.log(`[media:image] using custom script: ${mm.image.script}, model=${mm.image.model ?? 'default'}`);
      if (!await this.fileExists(mm.image.script)) {
        throw new Error(`image script not found: ${mm.image.script}`);
      }

      const env = {
        ...process.env,
        IMAGE_API_KEY: mm.image?.apiKey ?? '',
        IMAGE_BASE_URL: mm.image?.baseUrl ?? 'https://api.openai.com/v1',
        IMAGE_MODEL: mm.image?.model ?? 'dall-e-3',
        IMAGE_SIZE: mm.image?.size ?? '1024x1024',
        MEDIA_DIR: mediaDir,
      };

      const result = await this.execShell(
        `${mm.image!.script} "${prompt.replace(/"/g, '\\"')}" "${outputFile}"`,
        env,
        200000,
      );
      console.log(`[media:image] script output: ${result.slice(0, 200)}`);

      if (!await this.fileExists(outputFile)) {
        throw new Error('Image file not generated by custom script');
      }

      const sendOpts = { replyTo, ...(threadId ? { replyInThread: true } : {}) };
      try {
        await this.channel!.send(chatId, { image: { source: outputFile } }, sendOpts);
        console.log(`[media:image] sent (custom script): ${outputFile}`);
      } finally {
        try { await unlink(outputFile); } catch { /* ignore */ }
      }
      return;
    }

    // --- OpenAI-compatible API path ---
    const apiKey = mm.image?.apiKey;
    const baseUrl = mm.image?.baseUrl ?? 'https://api.openai.com/v1';
    const model = mm.image?.model ?? 'dall-e-3';
    const size = mm.image?.size ?? '1024x1024';
    const endpoint = mm.image?.endpoint ?? '/images/generations';

    if (!apiKey) {
      throw new Error('图片 API Key 未配置（设置 image.apiKey 或 image.script）');
    }

    const url = `${baseUrl}${endpoint}`;
    console.log(`[media:image] calling API: POST ${url}, model=${model}`);

    // Build and execute curl command safely using base64 to avoid shell escaping issues
    const body = JSON.stringify({ prompt, n: 1, size, model });
    const b64Body = Buffer.from(body).toString('base64');
    const curlCmd = `echo "${b64Body}" | base64 -d | curl -s --max-time 180 --connect-timeout 10 -X POST "${url}" \\
      -H "Authorization: Bearer ${apiKey}" \\
      -H "Content-Type: application/json" \\
      -d @-`;

    const result = await this.execShell(curlCmd, undefined, 200000);
    const data = JSON.parse(result);

    if (data.error) {
      throw new Error(data.error.message ?? 'Image API error');
    }

    const b64 = data.data?.[0]?.b64_json;
    if (!b64) {
      throw new Error('No b64_json in response');
    }

    // Decode base64 to file
    await writeFile(outputFile, Buffer.from(b64, 'base64'));
    console.log(`[media:image] saved: ${outputFile}`);

    // Send to chat
    const sendOpts = { replyTo, ...(threadId ? { replyInThread: true } : {}) };
    try {
      await this.channel!.send(chatId, { image: { source: outputFile } }, sendOpts);
      console.log(`[media:image] sent (API): ${outputFile}`);
    } finally {
      try { await unlink(outputFile); } catch { /* ignore if file doesn't exist */ }
    }
  }

  /** Generate video via custom or default script (async, non-blocking) */
  private async generateVideoAsync(
    chatId: string,
    replyTo: string,
    threadId: string | undefined,
    prompt: string,
    mm: NonNullable<BridgeConfig['multimodal']>,
  ): Promise<void> {
    const mediaDir = mm.mediaDir ?? '/tmp/xsbridge/media';
    const videoDir = join(mediaDir, 'videos');
    await mkdir(videoDir, { recursive: true });
    const outputFile = join(videoDir, `vid_${Date.now()}.mp4`);

    const scriptPath = mm.video?.script || '/tmp/xsbridge/gen-video';
    console.log(`[media:video] using script: ${scriptPath}, model=${mm.video?.model ?? 'default'}`);

    if (!await this.fileExists(scriptPath)) {
      throw new Error(`video script not found: ${scriptPath}`);
    }

    // The script expects VIDEO_API_KEY, VIDEO_BASE_URL, VIDEO_MODEL env vars
    const env = {
      ...process.env,
      VIDEO_API_KEY: mm.video?.apiKey ?? '',
      VIDEO_BASE_URL: mm.video?.baseUrl ?? 'https://dashscope.aliyuncs.com/api/v1',
      VIDEO_MODEL: mm.video?.model ?? 'happyhorse-1.0-t2v',
      MEDIA_DIR: mediaDir,
    };

    const result = await this.execShell(`${scriptPath} "${prompt.replace(/"/g, '\\"')}" "${outputFile}"`, env, 300000);
    console.log(`[media:video] script output: ${result.slice(0, 200)}`);

    if (!await this.fileExists(outputFile)) {
      throw new Error('Video file not generated');
    }

    // Send to chat
    const sendOpts = { replyTo, ...(threadId ? { replyInThread: true } : {}) };
    try {
      await this.channel!.send(chatId, { video: { source: outputFile } }, sendOpts);
      console.log(`[media:video] sent: ${outputFile}`);
    } finally {
      try { await unlink(outputFile); } catch { /* ignore */ }
    }
  }

  /** Handle feishu operations via lark-cli */
  private async handleFeishuIntent(msg: NormalizedMessage): Promise<void> {
    const { chatId, messageId, threadId } = msg;

    try {
      if (!this.larkCliPath) {
        await this.sendText(chatId, '❌ lark-cli 未安装，无法执行飞书操作', messageId);
        return;
      }

      // Pass to Claude with feishu-focused system prompt
      const scope = msg.threadId ? `${msg.chatId}:${msg.threadId}` : msg.chatId;
      const prompt = this.buildPrompt(msg);
      const sessionId = this.sessions.get(scope);

      const run = runClaude({
        prompt,
        binary: this.cfg.claudeBinary,
        model: this.cfg.model,
        sessionId,
        multimodal: {
          ...this.cfg.multimodal,
          // Inject lark-cli path so Claude knows where to find it
          mediaDir: this.cfg.multimodal?.mediaDir,
        },
      });

      let textBuffer = '';
      let timedOut = false;
      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        void run.stop();
        console.log(`[flush] timeout after ${FLUSH_TIMEOUT_MS}ms, scope=${scope}`);
      }, FLUSH_TIMEOUT_MS);

      const sendOpts = { replyTo: messageId, ...(threadId ? { replyInThread: true } : {}) };

      await this.channel!.stream(
        chatId,
        {
          markdown: async (ctrl) => {
            const startTime = Date.now();
            let stepCount = 0;
            let lastDisplay = '';

            const heartbeatText = () => {
              const elapsed = Math.floor((Date.now() - startTime) / 1000);
              return `\n\n⏳ 任务运行中...（已用时 ${elapsed} 秒${stepCount > 0 ? `，已执行 ${stepCount} 步` : ''}）`;
            };

            const heartbeatTimer = setInterval(() => {
              const display = textBuffer + heartbeatText();
              if (display !== lastDisplay) {
                lastDisplay = display;
                ctrl.setContent(display).catch((err) => {
                  console.error('[heartbeat error]', err);
                });
              }
            }, 10000);

            try {
              for await (const evt of run.events) {
                if (timedOut) break;
                if (evt.type === 'text' && evt.delta) {
                  textBuffer += evt.delta;
                  await ctrl.setContent(textBuffer);
                  lastDisplay = textBuffer;
                } else if (evt.type === 'tool_use') {
                  stepCount++;
                  if (!textBuffer.includes('正在处理')) {
                    textBuffer += '⏳ 正在处理...\n\n';
                    await ctrl.setContent(textBuffer);
                    lastDisplay = textBuffer;
                  }
                } else if (evt.type === 'system' && evt.sessionId) {
                  this.sessions.set(scope, evt.sessionId);
                } else if (evt.type === 'usage') {
                  if (evt.costUsd !== undefined) {
                    console.log(`[usage] cost=$${evt.costUsd.toFixed(4)} tokens=${evt.inputTokens ?? 0}/${evt.outputTokens ?? 0}`);
                  }
                } else if (evt.type === 'done') {
                  break;
                } else if (evt.type === 'error') {
                  console.error('[claude error]', evt.message);
                  if (!textBuffer) {
                    textBuffer = `❌ ${evt.message ?? 'Unknown error'}`;
                    await ctrl.setContent(textBuffer);
                    lastDisplay = textBuffer;
                  }
                  break;
                }
              }

              if (timedOut && !textBuffer.includes('超时')) {
                textBuffer += '\n\n⏳ 处理超时（10分钟），已中断。请简化请求或稍后重试。';
                await ctrl.setContent(textBuffer);
              } else if (!textBuffer) {
                textBuffer = '_（无输出）_';
                await ctrl.setContent(textBuffer);
              }
            } finally {
              clearInterval(heartbeatTimer);
            }
          },
        },
        sendOpts,
      );

      clearTimeout(timeoutTimer);
    } catch (err) {
      console.error('[feishu intent error]', err);
      await this.sendText(
        chatId,
        `❌ 飞书操作失败: ${err instanceof Error ? err.message : String(err)}`,
        messageId,
      );
    }
  }

  private async flush(scope: string, triggerMsg: NormalizedMessage): Promise<void> {
    if (this.activeScopes.has(scope)) {
      const list = this.backlog.get(scope) ?? [];
      const wasEmpty = list.length === 0;
      list.push(triggerMsg);
      this.backlog.set(scope, list);
      if (wasEmpty) {
        await this.sendText(
          triggerMsg.chatId,
          `⏳ 当前有任务在处理中，你的消息已加入队列（当前排队 ${list.length} 条）。任务完成后会自动处理。`,
          triggerMsg.messageId,
        );
      }
      return;
    }
    this.activeScopes.add(scope);

    const chatId = triggerMsg.chatId;
    const threadId = triggerMsg.threadId;
    const replyToMessageId = triggerMsg.messageId;

    console.log(`[flush] processing text message, scope=${scope}`);

    let textBuffer = '';
    let timedOut = false;

    try {
      // --- RAG Query ---
      let ragContext: string | undefined;
      let fallbackPrompt: string | undefined;
      let skipClaude = false;

      if (this.rag?.isInitialized()) {
        try {
          const ragResult = await this.rag.query(triggerMsg.content.trim());
          if (ragResult.hasRelevantContent) {
            ragContext = ragResult.context;
            console.log(`[rag] found ${ragResult.results.length} relevant chunks for scope=${scope}`);
          } else {
            const fallbackMode = this.cfg.rag?.fallbackMode ?? 'auto';
            if (fallbackMode === 'confirm') {
              await this.sendText(
                chatId,
                '📚 未从知识库（本地文件和飞书文档）中找到相关内容。\n\n如需调用大模型继续回答，请回复"继续"。',
                replyToMessageId,
              );
              skipClaude = true;
            } else if (fallbackMode === 'never') {
              await this.sendText(
                chatId,
                '📚 未从知识库中找到相关内容，暂无法回答。',
                replyToMessageId,
              );
              skipClaude = true;
            } else {
              // auto: fallback to LLM with annotation
              fallbackPrompt = this.rag.getFallbackPrompt();
              console.log(`[rag] no relevant content, falling back to LLM with annotation`);
            }
          }
        } catch (err) {
          console.error('[rag] query failed:', err);
        }
      }

      if (skipClaude) {
        this.activeScopes.delete(scope);
        return;
      }

      const prompt = this.buildPrompt(triggerMsg);
      const sessionId = this.sessions.get(scope);

      const run = runClaude({
        prompt,
        binary: this.cfg.claudeBinary,
        model: this.cfg.model,
        sessionId,
        multimodal: this.cfg.multimodal,
        ragContext,
        fallbackPrompt,
      });
      this.activeRuns.set(scope, run);

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        void run.stop();
        console.log(`[flush] timeout after ${FLUSH_TIMEOUT_MS}ms, scope=${scope}`);
      }, FLUSH_TIMEOUT_MS);

      const sendOpts = {
        replyTo: replyToMessageId,
        ...(threadId ? { replyInThread: true } : {}),
      };

      await this.channel!.stream(
        chatId,
        {
          markdown: async (ctrl) => {
            const startTime = Date.now();
            let stepCount = 0;
            let lastDisplay = '';

            const heartbeatText = () => {
              const elapsed = Math.floor((Date.now() - startTime) / 1000);
              return `\n\n⏳ 任务运行中...（已用时 ${elapsed} 秒${stepCount > 0 ? `，已执行 ${stepCount} 步` : ''}）`;
            };

            const heartbeatTimer = setInterval(() => {
              const display = textBuffer + heartbeatText();
              if (display !== lastDisplay) {
                lastDisplay = display;
                ctrl.setContent(display).catch((err) => {
                  console.error('[heartbeat error]', err);
                });
              }
            }, 10000);

            try {
              for await (const evt of run.events) {
                if (timedOut) break;
                if (evt.type === 'text' && evt.delta) {
                  textBuffer += evt.delta;
                  await ctrl.setContent(textBuffer);
                  lastDisplay = textBuffer;
                } else if (evt.type === 'thinking' && evt.delta) {
                  // Skip thinking blocks in output
                } else if (evt.type === 'tool_use') {
                  stepCount++;
                  if (!textBuffer.includes('正在处理')) {
                    textBuffer += '⏳ 正在处理...\n\n';
                    await ctrl.setContent(textBuffer);
                    lastDisplay = textBuffer;
                  }
                } else if (evt.type === 'tool_result') {
                  // Tool results handled by claude internally
                } else if (evt.type === 'system' && evt.sessionId) {
                  this.sessions.set(scope, evt.sessionId);
                } else if (evt.type === 'usage') {
                  if (evt.costUsd !== undefined) {
                    console.log(`[usage] cost=$${evt.costUsd.toFixed(4)} tokens=${evt.inputTokens ?? 0}/${evt.outputTokens ?? 0}`);
                  }
                } else if (evt.type === 'done') {
                  break;
                } else if (evt.type === 'error') {
                  console.error('[claude error]', evt.message);
                  if (!textBuffer) {
                    textBuffer = `❌ ${evt.message ?? 'Unknown error'}`;
                    await ctrl.setContent(textBuffer);
                    lastDisplay = textBuffer;
                  }
                  break;
                }
              }

              if (timedOut && !textBuffer.includes('超时')) {
                textBuffer += '\n\n⏳ 处理超时（10分钟），已中断。请简化请求或稍后重试。';
                await ctrl.setContent(textBuffer);
              } else if (!textBuffer) {
                textBuffer = '_（无输出）_';
                await ctrl.setContent(textBuffer);
              }
            } finally {
              clearInterval(heartbeatTimer);
            }
          },
        },
        sendOpts,
      );

      clearTimeout(timeoutTimer);

      // After text reply is done, check for generated media files and send them
      await this.sendMediaFiles(chatId, replyToMessageId, threadId);
    } catch (err) {
      console.error('[flush error]', err);
      await this.sendText(chatId, `❌ 处理失败: ${err instanceof Error ? err.message : String(err)}`, replyToMessageId);
    } finally {
      this.activeRuns.delete(scope);
      this.activeScopes.delete(scope);
      const backlogged = this.backlog.get(scope);
      if (backlogged && backlogged.length > 0) {
        this.backlog.delete(scope);
        const merged = this.mergeBacklog(triggerMsg, backlogged);
        this.flush(scope, merged).catch((err) => {
          console.error('[backlog flush error]', err);
        });
      }
    }
  }

  private async sendMediaFiles(
    chatId: string,
    replyToMessageId: string,
    threadId?: string,
  ): Promise<void> {
    if (!this.channel) return;

    const mediaDir = this.cfg.multimodal?.mediaDir ?? '/tmp/xsbridge/media';
    const imageDir = join(mediaDir, 'images');
    const videoDir = join(mediaDir, 'videos');

    const sendOpts = {
      replyTo: replyToMessageId,
      ...(threadId ? { replyInThread: true } : {}),
    };

    const images = await this.scanMediaDir(imageDir, ['.png', '.jpg', '.jpeg', '.gif', '.webp']);
    for (const img of images) {
      try {
        await this.channel.send(chatId, { image: { source: img } }, sendOpts);
        console.log(`[media] sent image: ${img}`);
        await unlink(img);
      } catch (err) {
        console.error(`[media] failed to send image ${img}:`, err);
      }
    }

    const videos = await this.scanMediaDir(videoDir, ['.mp4', '.mov', '.avi', '.webm']);
    for (const vid of videos) {
      try {
        await this.channel.send(chatId, { video: { source: vid } }, sendOpts);
        console.log(`[media] sent video: ${vid}`);
        await unlink(vid);
      } catch (err) {
        console.error(`[media] failed to send video ${vid}:`, err);
      }
    }
  }

  private async scanMediaDir(dir: string, extensions: string[]): Promise<string[]> {
    try {
      const entries = await readdir(dir);
      const files: string[] = [];
      for (const entry of entries) {
        const path = join(dir, entry);
        const st = await stat(path);
        if (st.isFile()) {
          const ext = entry.slice(entry.lastIndexOf('.')).toLowerCase();
          if (extensions.includes(ext)) {
            files.push(path);
          }
        }
      }
      return files;
    } catch {
      return [];
    }
  }

  private mergeBacklog(original: NormalizedMessage, backlogged: NormalizedMessage[]): NormalizedMessage {
    if (backlogged.length === 0) return original;
    const last = backlogged[backlogged.length - 1];
    const allTexts = [original, ...backlogged].map((m) => m.content.trim()).filter(Boolean);
    return {
      ...last,
      content: allTexts.join('\n\n'),
    };
  }

  private mergeMessages(msgs: NormalizedMessage[]): NormalizedMessage {
    if (msgs.length === 0) throw new Error('mergeMessages called with empty array');
    if (msgs.length === 1) return msgs[0];
    const last = msgs[msgs.length - 1];
    const allTexts = msgs.map((m) => m.content.trim()).filter(Boolean);
    return {
      ...last,
      content: allTexts.join('\n\n'),
    };
  }

  private buildPrompt(msg: NormalizedMessage): string {
    const lines: string[] = [];
    lines.push('<bridge_context>');
    lines.push(`chat_id: ${msg.chatId}`);
    lines.push(`chat_type: ${msg.chatType}`);
    lines.push(`sender_id: ${msg.senderId}`);
    if (msg.senderName) lines.push(`sender_name: ${msg.senderName}`);
    if (msg.threadId) lines.push(`thread_id: ${msg.threadId}`);
    lines.push('</bridge_context>');
    lines.push('');
    lines.push(msg.content.trim());

    return lines.join('\n');
  }

  private async sendText(chatId: string, text: string, replyTo?: string): Promise<void> {
    if (!this.channel) return;
    const maxRetries = 3;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        await this.channel.send(chatId, { markdown: text }, replyTo ? { replyTo } : undefined);
        return;
      } catch (err) {
        lastErr = err;
        const delay = 500 * Math.pow(2, attempt); // 500ms, 1s, 2s
        console.error(`[send error] attempt ${attempt + 1}/${maxRetries}, retrying in ${delay}ms:`, err);
        if (attempt < maxRetries - 1) {
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    }
    console.error('[send error] all retries exhausted:', lastErr);
  }

  /** Execute shell command and return stdout */
  private execShell(command: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn('bash', ['-c', command], {
        env: env ? { ...process.env, ...env } : process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timer = timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
            // Force kill after 5s if still running
            setTimeout(() => {
              if (!child.killed) {
                child.kill('SIGKILL');
              }
            }, 5000);
          }, timeoutMs)
        : null;

      child.stdout.on('data', (data) => {
        stdout += data.toString();
      });

      child.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      child.on('close', (code) => {
        if (timer) clearTimeout(timer);
        if (timedOut) {
          reject(new Error(`Command timed out after ${timeoutMs}ms`));
          return;
        }
        if (code !== 0) {
          reject(new Error(stderr || `Exit code ${code}`));
        } else {
          resolve(stdout);
        }
      });

      child.on('error', (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      });
    });
  }

  /** Check if file exists */
  private async fileExists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  }
}
