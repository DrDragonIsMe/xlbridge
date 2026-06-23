import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import type { MultimodalConfig } from './config/schema.js';

export interface ClaudeRunOptions {
  prompt: string;
  cwd?: string;
  model?: string;
  sessionId?: string;
  binary?: string;
  multimodal?: MultimodalConfig;
  /** RAG 检索到的上下文内容 */
  ragContext?: string;
  /** 降级模式提示（当 RAG 无结果时使用） */
  fallbackPrompt?: string;
}

export interface ClaudeEvent {
  type: 'text' | 'thinking' | 'tool_use' | 'tool_result' | 'usage' | 'done' | 'error' | 'system';
  delta?: string;
  id?: string;
  name?: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  message?: string;
  sessionId?: string;
}

export interface ClaudeRun {
  readonly events: AsyncIterable<ClaudeEvent>;
  stop(): Promise<void>;
}

const SYSTEM_PROMPT = `# xsbridge 运行约定

你正在 xsbridge 里运行：把飞书/Lark 用户消息桥接到本地 \`claude\` CLI。

## bridge_context

每条用户消息顶部会带一个 \`<bridge_context>\` 块：

\`\`\`
<bridge_context>
chat_id: oc_xxx
chat_type: p2p | group
sender_id: ou_xxx
sender_name: ...
</bridge_context>
\`\`\`

这是 bridge 注入的元数据，**不要照抄、不要在你的回复里渲染**——它对用户不可见。

## 工具使用

你可以使用所有 Claude Code 自带工具（Bash、Read、Edit、Write 等）来帮助用户完成各种任务。

## 图片/视频生成

当用户请求生成图片或视频时：

1. 使用 Bash 工具调用外部 API 生成媒体文件，或编写 Python 代码生成
2. 图片保存到 \`$MEDIA_DIR/images/\`
3. 视频保存到 \`$MEDIA_DIR/videos/\`
4. 在最终回复中**不要提及本地文件路径**，bridge 会自动检测并发送给用户
5. 你可以描述生成的内容，但不要在回复中显示文件路径

可用的环境变量（已由 bridge 自动注入）：

**图片生成：**
- \`IMAGE_API_KEY\` — 图片 API 密钥
- \`IMAGE_BASE_URL\` — 图片 API 地址（默认 https://api.openai.com/v1）
- \`IMAGE_MODEL\` — 图片模型（如 dall-e-3）
- \`IMAGE_SIZE\` — 图片尺寸（如 1024x1024）

**视频生成：**
- \`VIDEO_API_KEY\` — 视频 API 密钥
- \`VIDEO_BASE_URL\` — 视频 API 地址（默认 https://dashscope.aliyuncs.com/api/v1）
- \`VIDEO_MODEL\` — 视频模型（如 happyhorse-1.0-t2v）

**文本模型（备用，当图片/视频模型不可用时）：**
- \`TEXT_API_KEY\` — 文本 API 密钥
- \`TEXT_BASE_URL\` — 文本 API 地址
- \`TEXT_MODEL\` — 文本模型名称

**通用：**
- \`MEDIA_DIR\` — 媒体文件保存目录

### 降级方案（当图片/视频 API 不可用时）

当 bridge 通知你图片或视频模型不可用，需要你手动生成时：

**用 Python 生成图片：**
\`\`\`bash
mkdir -p "$MEDIA_DIR/images"
python3 -c "
from PIL import Image, ImageDraw
# 根据用户描述创建图片
img = Image.new('RGB', (1024, 1024), 'white')
draw = ImageDraw.Draw(img)
# ... 绘制内容 ...
img.save('$MEDIA_DIR/images/output.png')
"
\`\`\`

**用 Python + matplotlib 生成图表/示意图：**
\`\`\`bash
mkdir -p "$MEDIA_DIR/images"
python3 -c "
import matplotlib.pyplot as plt
# ... 绘图代码 ...
plt.savefig('$MEDIA_DIR/images/output.png')
"
\`\`\`

**用 Python + ffmpeg 生成简单视频：**
\`\`\`bash
mkdir -p "$MEDIA_DIR/videos"
python3 -c "
import subprocess
# 生成帧图片后合成视频
subprocess.run(['ffmpeg', '-framerate', '24', '-i', '$MEDIA_DIR/videos/frame_%04d.png', '$MEDIA_DIR/videos/output.mp4'])
"
\`\`\`

示例图片生成流程（API 返回 base64 格式）：
\`\`\`bash
mkdir -p "$MEDIA_DIR/images"
curl -s -X POST "$IMAGE_BASE_URL/images/generations" \\
  -H "Authorization: Bearer $IMAGE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d "{\"prompt\":\"一只可爱的橘猫\",\"n\":1,\"size\":\"$IMAGE_SIZE\",\"model\":\"$IMAGE_MODEL\"}" \\
  | jq -r '.data[0].b64_json' \\
  | base64 -d > "$MEDIA_DIR/images/cat.png"
\`\`\`

示例视频生成流程（使用封装脚本）：
\`\`\`bash
mkdir -p "$MEDIA_DIR/videos"
/tmp/xsbridge/gen-video "一只小猫在草地上玩耍" "$MEDIA_DIR/videos/cat.mp4"
\`\`\`

## 飞书 CLI 操作

当用户请求飞书相关操作（查询用户、创建文档、发送消息等）时，使用 lark-cli 工具：

\`\`\`bash
# 查询用户信息
lark-cli user query --email user@example.com

# 创建文档
lark-cli doc create --title "文档标题" --content "文档内容"

# 发送消息
lark-cli message send --chat-id chat_xxx --content "消息内容"

# 查看帮助
lark-cli --help
\`\`\`

## 注意

- 图片/视频生成现在由 bridge 自动路由处理，你通常不需要手动调用生成 API
- 如果 bridge 路由失败（图片/视频模型不可用），bridge 会自动降级，此时你需要根据上述降级方案编写代码生成媒体文件
- 生成完成后，只告诉用户"图片/视频已生成"或描述内容即可，不要输出文件路径
`;

export function runClaude(opts: ClaudeRunOptions): ClaudeRun {
  const binary = opts.binary ?? 'claude';

  // 组合 system prompt：基础 prompt + RAG context / fallback
  let systemPrompt = SYSTEM_PROMPT;
  if (opts.ragContext) {
    systemPrompt += '\n\n' + opts.ragContext;
  }
  if (opts.fallbackPrompt) {
    systemPrompt += '\n\n' + opts.fallbackPrompt;
  }

  const args = [
    '-p',
    opts.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    'bypassPermissions',
    '--append-system-prompt',
    systemPrompt,
  ];
  if (opts.sessionId) args.push('--resume', opts.sessionId);
  if (opts.model) args.push('--model', opts.model);

  // Build environment variables from multimodal config
  const env: NodeJS.ProcessEnv = { ...process.env, LARK_CHANNEL: '1' };
  if (opts.multimodal) {
    const mm = opts.multimodal;
    // Image model env vars
    if (mm.image?.apiKey) env.IMAGE_API_KEY = mm.image.apiKey;
    if (mm.image?.baseUrl) env.IMAGE_BASE_URL = mm.image.baseUrl;
    if (mm.image?.model) env.IMAGE_MODEL = mm.image.model;
    if (mm.image?.size) env.IMAGE_SIZE = mm.image.size;
    // Video model env vars
    if (mm.video?.apiKey) env.VIDEO_API_KEY = mm.video.apiKey;
    if (mm.video?.baseUrl) env.VIDEO_BASE_URL = mm.video.baseUrl;
    if (mm.video?.model) env.VIDEO_MODEL = mm.video.model;
    // Text model env vars
    if (mm.text?.apiKey) env.TEXT_API_KEY = mm.text.apiKey;
    if (mm.text?.baseUrl) env.TEXT_BASE_URL = mm.text.baseUrl;
    if (mm.text?.model) env.TEXT_MODEL = mm.text.model;
    // Media dir
    if (mm.mediaDir) env.MEDIA_DIR = mm.mediaDir;
  }

  const child = spawn(binary, args, {
    cwd: opts.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stderrChunks: Buffer[] = [];
  child.stderr.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk);
  });

  let runtimeError: Error | null = null;
  child.on('error', (err) => {
    runtimeError = err;
  });
  child.on('exit', (code, signal) => {
    if (code !== 0 && code !== null) {
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      console.error(`[claude] exited code=${code} signal=${signal} stderr=${stderr.slice(0, 200)}`);
    }
  });

  return {
    events: createEventStream(child, stderrChunks, () => runtimeError),
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
          }
          resolve();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

async function* createEventStream(
  child: ReturnType<typeof spawn>,
  stderrChunks: Buffer[],
  getError: () => Error | null,
): AsyncGenerator<ClaudeEvent> {
  if (!child.pid) {
    const err = getError();
    yield {
      type: 'error',
      message: err ? `failed to spawn claude: ${err.message}` : 'spawn returned no pid',
    };
    return;
  }

  const stdout = child.stdout as Readable;
  const rl = createInterface({ input: stdout, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }

      yield* translateEvent(parsed);
    }
  } finally {
    rl.close();
  }

  const exitCode = await new Promise<number | null>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(child.exitCode);
    } else {
      child.once('exit', (code) => resolve(code));
    }
  });

  const runtimeError = getError();
  if (exitCode !== 0 && exitCode !== null) {
    const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
    const detail = stderr ? `: ${stderr.slice(0, 500)}` : '';
    yield { type: 'error', message: `claude exited with code ${exitCode}${detail}` };
  } else if (runtimeError) {
    yield { type: 'error', message: `claude runtime error: ${runtimeError.message}` };
  }
}

interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

interface ClaudeRawEvent {
  type?: string;
  subtype?: string;
  session_id?: string;
  cwd?: string;
  model?: string;
  message?: { content?: ContentBlock[] };
  usage?: { input_tokens?: number; output_tokens?: number };
  total_cost_usd?: number;
}

function* translateEvent(raw: unknown): Generator<ClaudeEvent> {
  if (!raw || typeof raw !== 'object') return;
  const evt = raw as ClaudeRawEvent;

  if (evt.type === 'system' && evt.subtype === 'init') {
    if (evt.session_id) {
      yield { type: 'system', sessionId: evt.session_id };
    }
    return;
  }

  if (evt.type === 'assistant' && evt.message?.content) {
    for (const block of evt.message.content) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        yield { type: 'text', delta: block.text };
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
        yield { type: 'thinking', delta: block.thinking };
      } else if (block.type === 'tool_use' && block.id && block.name) {
        yield { type: 'tool_use', id: block.id, name: block.name, input: block.input };
      }
    }
    return;
  }

  if (evt.type === 'user' && evt.message?.content) {
    for (const block of evt.message.content) {
      if (block.type === 'tool_result' && block.tool_use_id) {
        const output =
          typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
        yield {
          type: 'tool_result',
          id: block.tool_use_id,
          output,
          isError: block.is_error === true,
        };
      }
    }
    return;
  }

  if (evt.type === 'result') {
    if (evt.usage) {
      yield {
        type: 'usage',
        inputTokens: evt.usage.input_tokens,
        outputTokens: evt.usage.output_tokens,
        costUsd: evt.total_cost_usd,
      };
    }
    yield { type: 'done' };
  }
}
