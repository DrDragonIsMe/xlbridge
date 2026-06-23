# xsbridge

飞书/Lark ↔ Claude CLI 桥接器 —— 无需 lark-cli OAuth 登录。

支持**意图路由**：文字对话、图片生成、视频生成、飞书 CLI 操作自动分流，互不阻塞。

## 与 feishu-bridge 的区别

| 特性 | feishu-bridge | xsbridge |
|------|---------------|----------|
| lark-cli 依赖 | 需要（用于 OAuth 和工具调用） | **不需要** |
| 配置方式 | 扫码创建应用 | **扫码创建应用** |
| 功能丰富度 | 完整（卡片、命令系统、session 管理等） | 精简（核心对话 + 意图路由 + 媒体生成） |
| 后台服务 | 支持（launchd/systemd/schtasks） | 支持（systemd） |
| Claude 启动要求 | 需要 claude 正常安装 | 需要 claude 正常安装 |
| 多模态 | Claude Bash 调用 | **意图路由 + 异步生成** |
| 模型匹配 | 单一模型 | **文字/图片/视频分流** |

## 快速开始

### 1. 安装 Claude Code

确保已安装 Claude Code CLI 并能正常运行：

```bash
claude --version
```

### 2. 安装 xsbridge

```bash
cd xsbridge
./start_xsbridge.sh --install-env
```

### 3. 初始化配置（二维码）

```bash
./start_xsbridge.sh init
```

终端显示二维码 → 用**飞书 App 扫描** → 按提示完成应用创建 → 自动保存配置。

```
未检测到飞书应用配置，进入扫码创建向导。

请用飞书 App 扫描以下二维码完成应用创建：

▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
█ ▄▄▄▄▄ ██▄▄ ▀ ▄█▀▄██▀ ▄▄█ ▄███ ▄▄▄▄▄ █
...（二维码）...
█▄▄▄▄▄▄▄█▄▄████▄█▄█▄█▄████▄██▄▄▄██▄██▄█

二维码有效期：约 60 分钟
也可以直接在浏览器打开：https://open.feishu.cn/page/launcher?...

✓ 应用创建成功
  App ID:  cli_xxxxxxxxxxxx
  Tenant:  feishu
```

已有配置时，`init` 会提示是否重新配置：
```bash
./start_xsbridge.sh init        # 提示确认后重新配置
./start_xsbridge.sh init -f     # 强制重新配置，不提示
```

### 4. 启动服务

```bash
./start_xsbridge.sh start
```

- **未配置时**：自动调用 `init` 流程，配置完成后启动
- **服务未运行时**：直接启动后台服务
- **服务正在运行时**：提示「是否关闭后重新运行？」→ `[y/N]`

### 5. 管理命令

```bash
./start_xsbridge.sh status      # 查看服务状态
./start_xsbridge.sh stop        # 停止服务
./start_xsbridge.sh restart     # 重启服务
./start_xsbridge.sh ps          # 列出运行中的进程
./start_xsbridge.sh kill <id>   # 关闭指定进程
```

### 6. 添加机器人到群聊

1. 在飞书搜索框搜索机器人名称
2. 进入机器人对话，点击右上角「...」→「添加到群聊」
3. 选择需要使用的群
4. 在群里 `@机器人` 即可开始对话

## CLI 命令详解

### `init` — 初始化/重新配置

通过飞书二维码向导创建或重新配置应用。**任何时候调用都会激活二维码流程**。

```bash
# 首次配置：直接进入二维码向导
./start_xsbridge.sh init

# 重新配置（已有配置时会提示确认）
./start_xsbridge.sh init
# → 检测到已有配置：App ID = cli_xxx，Tenant = feishu
# → 是否重新配置（会覆盖原配置）? [y/N]:

# 强制重新配置（跳过确认提示）
./start_xsbridge.sh init -f

# 配置完成后立即前台运行
./start_xsbridge.sh init --run
```

| 参数 | 说明 |
|------|------|
| `-c, --config <path>` | 指定配置文件路径（默认 `~/.xsbridge/config.json`） |
| `-f, --force` | 强制重新配置，已有配置时不提示确认 |
| `--run` | 配置完成后立即前台运行 bridge |

---

### `start` — 启动后台服务

启动 systemd 后台服务。根据当前状态自动处理：

```bash
./start_xsbridge.sh start
```

| 场景 | 行为 |
|------|------|
| **未配置**（无 appId/appSecret） | 自动调用 `init` 流程 → 配置完成后启动服务 |
| **已配置 + 服务未运行** | 直接安装并启动 systemd 服务 |
| **已配置 + 服务正在运行** | 提示「是否关闭后重新运行？」→ `[y/N]` |

---

### `stop` — 停止后台服务

停止正在运行的 systemd 服务：

```bash
./start_xsbridge.sh stop
```

- 服务未运行过 → 提示「无需停止」
- 服务已停止 → 提示「当前没在运行」
- 服务运行中 → 停止并提示成功

---

### `restart` — 重启后台服务

快速重启 systemd 服务（不停掉再手动启动）：

```bash
./start_xsbridge.sh restart
```

- 服务从未启动过 → 报错，提示先运行 `start`
- 服务运行中 → 原地重启

---

### `status` — 查看服务状态

查看 systemd 服务状态（pid、日志路径等）：

```bash
./start_xsbridge.sh status
```

输出示例：
```
✓ bot 小龙哥的教学助理 (cli_xxx) 正在后台运行
  进程 ID: 12345
  日志:
    ~/.xsbridge/logs/daemon-stdout.log
    ~/.xsbridge/logs/daemon-stderr.log
```

---

### `ps` — 列出前台进程

列出当前机器上所有运行中的 xsbridge 前台进程（`init --run` 或 `./start_xsbridge.sh run` 启动的）：

```bash
./start_xsbridge.sh ps
```

输出示例：
```
# 当前共 2 个 bot 在运行

#  ID    PID    Bot                      启动
1  a3f2  12345  bot 助手 (cli_xxx)       5m 前
2  b7e1  12346  bot 测试 (cli_yyy)       1h 前
```

---

### `kill <target>` — 关闭前台进程

关闭指定的前台进程（`ps` 列出的进程）：

```bash
# 通过短 ID 关闭
./start_xsbridge.sh kill a3f2

# 通过序号关闭
./start_xsbridge.sh kill 1
```

先 SIGTERM（优雅退出），2 秒内未退出则 SIGKILL（强制关闭）。

---

### `unregister` — 清除服务注册

停止服务并清除 systemd 注册（保留配置和日志）：

```bash
./start_xsbridge.sh unregister
```

适用于：更换机器、彻底卸载 bot、systemd 配置损坏后重建。

---

### 完整命令速查表

| 命令 | 用途 | 说明 |
|------|------|------|
| `init` | 配置/重新配置 | 二维码向导，**总是**激活 |
| `init -f` | 强制重新配置 | 跳过确认提示 |
| `init --run` | 配置并前台运行 | 配置完立即启动 |
| `start` | 启动后台服务 | 无配置自动 init；运行中提示重启 |
| `stop` | 停止后台服务 | |
| `restart` | 重启后台服务 | |
| `status` | 查看服务状态 | pid、日志路径 |
| `ps` | 列出前台进程 | |
| `kill <id>` | 关闭前台进程 | SIGTERM → SIGKILL |
| `unregister` | 清除 systemd 注册 | 保留配置 |

## 意图路由架构

xsbridge 采用**意图路由**架构，根据用户消息自动匹配处理方式：

```
飞书用户消息
      ↓
  意图识别（文字/图片/视频/飞书/命令）
      ↓
   ┌──┴───┬────────┬─────────┬─────────┐
   ↓      ↓        ↓         ↓         ↓
 文字   图片     视频      飞书      命令
   ↓      ↓        ↓         ↓         ↓
 Claude  直接API  异步任务  lark-cli  内置处理
   ↓      ↓        ↓         ↓         ↓
 stream  自动     后台      stream    即时
 回复    发送     推送      回复      回复
```

### 意图匹配规则

xsbridge 采用**两级意图识别**：

```
用户消息
  ↓
Embedding 语义分类（首选）
  ├─ 模型已加载 + 置信度 ≥ 0.45 → 返回意图
  └─ 模型未就绪 或 置信度低 → 继续
        ↓
规则匹配兜底（关键词 + 正则）
        ↓
      返回意图
```

#### 第一级：Embedding 语义分类（默认启用）

使用 `Xenova/paraphrase-multilingual-MiniLM-L12-v2` 预训练模型，通过**语义相似度**判断意图：

- **零训练**：为每个意图预置 5-8 句自然语言描述，自动匹配同义词和句式变体
- **中文优化**：支持"画一张猫"、"给我来张图"、"出一张图"等任意表达
- **否定句免疫**："不要生成图片" → 语义不匹配 → text ✅
- **长距离理解**："帮我把刚才聊天里提到的那只小蓝猫画出来" → image ✅
- **多意图消歧**：同时含"图片"和"视频"时，比较两者最后出现位置，**更靠后的为目标意图**

#### 第二级：规则兜底（关键词 + 正则）

当 embedding 模型未加载或置信度低时，自动回退到配置化的关键词/正则规则：

| 意图 | 默认触发方式 | 处理方式 |
|------|-------------|---------|
| **文字** | 兜底匹配 | Claude 流式对话 |
| **图片** | 关键词 + 正则 `(生成\|画...).{0,15}(图\|图片\|画)` | API 或自定义脚本 |
| **视频** | 关键词 + 正则 `(生成\|做...).{0,30}(视频\|短片)` | 异步脚本执行 |
| **飞书** | 关键词（需 lark-cli） | Claude + lark-cli |
| **命令** | `/new`、`/reset`、`/stop`、`/help` | 内置处理 |

#### 默认意图触发方式

| 意图 | 默认触发方式 | 处理方式 | 阻塞对话 |
|------|-------------|---------|---------|
| **文字** | 兜底匹配 | Claude 流式对话 | 否 |
| **图片** | Embedding + 关键词正则 | API 或自定义脚本 | **否（异步）** |
| **视频** | Embedding + 关键词正则 | 异步脚本执行 | **否（异步）** |
| **飞书** | 关键词（需 lark-cli） | Claude + lark-cli | 否 |
| **命令** | `/new`、`/reset`、`/stop`、`/help` | 内置处理 | 否 |

你可以在配置文件中自定义匹配规则（见[配置文件](#配置文件)）。

### 异步媒体生成

图片和视频生成**不阻塞**文字对话：

1. 用户发送图片/视频请求
2. bot 立即回复「⏳ 正在生成...，请稍候」
3. **后台异步执行**生成任务
4. 用户可以继续发送文字消息，正常对话
5. 生成完成后，bot **主动推送**媒体文件到对话

---

## 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `XSBRIDGE_APP_ID` | 飞书应用 App ID | init 自动生成 |
| `XSBRIDGE_APP_SECRET` | 飞书应用 App Secret | init 自动生成 |
| `XSBRIDGE_TENANT` | 租户类型：`feishu` 或 `lark` | `feishu` |
| `XSBRIDGE_MODEL` | Claude 模型覆盖 | 不设置 |
| `XSBRIDGE_CLAUDE_BINARY` | Claude 可执行文件路径 | `claude` |
| `XSBRIDGE_ALLOWED_USERS` | 允许的私聊用户 open_id，逗号分隔 | 空=允许所有 |
| `XSBRIDGE_ALLOWED_CHATS` | 允许的群聊 chat_id，逗号分隔 | 空=允许所有 |
| `XSBRIDGE_REQUIRE_MENTION` | 群里是否需要 @bot | `true` |
| `XSBRIDGE_CONFIG` | 配置文件路径 | `~/.xsbridge/config.json` |
| `TEXT_API_KEY` / `TEXT_BASE_URL` / `TEXT_MODEL` | 文本/代码生成模型（降级时注入 Claude） | 不设置 |
| `IMAGE_API_KEY` / `IMAGE_BASE_URL` / `IMAGE_MODEL` / `IMAGE_SIZE` | 图片生成模型 | 不设置 |
| `VIDEO_API_KEY` / `VIDEO_BASE_URL` / `VIDEO_MODEL` | 视频生成模型 | 不设置 |
| `MEDIA_DIR` | 媒体文件保存目录 | `/tmp/xsbridge/media` |

---

## 配置文件

编辑 `~/.xsbridge/config.json`：

```json
{
  "appId": "cli_xxxxxxxxxxxx",
  "appSecret": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "tenant": "feishu",
  "model": "claude-opus-4-7",
  "requireMentionInGroup": true,
  "multimodal": {
    "text": {
      "apiKey": "",
      "baseUrl": "",
      "model": "",
      "endpoint": "",
      "script": "",
      "enabled": true,
      "fallback": {
        "tryModels": ["image", "video"],
        "allowCodeGen": true
      }
    },
    "image": {
      "apiKey": "sk-xxxx",
      "baseUrl": "https://api.openai.com/v1",
      "model": "dall-e-3",
      "size": "1024x1024",
      "endpoint": "/images/generations",
      "script": "",
      "enabled": true,
      "fallback": {
        "tryModels": ["text"],
        "allowCodeGen": true
      }
    },
    "video": {
      "apiKey": "sk-xxxx",
      "baseUrl": "https://dashscope.aliyuncs.com/api/v1",
      "model": "happyhorse-1.0-t2v",
      "endpoint": "",
      "script": "",
      "enabled": true,
      "fallback": {
        "tryModels": ["text", "image"],
        "allowCodeGen": true
      }
    },
    "mediaDir": "/tmp/xsbridge/media"
  },
  "intentMatchers": {
    "image": {
      "keywords": ["生成图片", "画一张", "画个", "画一", "画只", "画幅", "生成一张图", "生成一", "给我画"],
      "regex": "(生成|画|给我画|画个|画张|画只|画幅).{0,15}(图|图片|画)"
    },
    "video": {
      "keywords": ["生成视频", "做一段视频", "生成一段视频", "做个视频", "做视频", "生成个视频"],
      "regex": "(生成|做|制作).{0,30}(视频|短片)"
    },
    "feishu": {
      "keywords": ["查询用户", "创建文档", "发送消息", "查用户", "飞书文档", "lark 文档"]
    }
  }
}
```

### 配置项说明

#### 基础配置

| 字段 | 说明 | 默认值 |
|------|------|--------|
| `appId` / `appSecret` | 飞书应用凭证 | init 生成 |
| `model` | Claude 对话模型 | `claude-opus-4-7` |
| `claudeBinary` | Claude CLI 可执行文件名 | `claude` |
| `requireMentionInGroup` | 群里是否需要 @bot | `true` |
| `allowedUsers` | 允许私聊的 open_id 白名单 | `[]`（空=允许所有） |
| `allowedChats` | 允许响应的群聊 chat_id 白名单 | `[]`（空=允许所有） |

#### 媒体生成 (`multimodal`)

`multimodal` 现在分为 **text / image / video** 三个独立模型配置，每个模型都可以设置 API 或自定义脚本，并配置降级策略。

| 字段 | 说明 | 默认值 |
|------|------|--------|
| `text.apiKey` | 文本/代码生成 API Key（降级时注入 Claude） | - |
| `text.baseUrl` | 文本 API 基础地址 | - |
| `text.model` | 文本模型名称 | - |
| `text.endpoint` | 自定义 API endpoint | - |
| `text.script` | 自定义脚本路径（优先级高于 API） | - |
| `text.enabled` | 是否启用 | `true` |
| `text.fallback.tryModels` | 文本不可用时的降级顺序 | `['image', 'video']` |
| `text.fallback.allowCodeGen` | 是否允许用文本模型写代码生成 | `true` |
| `image.apiKey` | 图片生成 API Key | - |
| `image.baseUrl` | 图片 API 基础地址 | `https://api.openai.com/v1` |
| `image.model` | 图片模型 | `dall-e-3` |
| `image.size` | 图片尺寸 | `1024x1024` |
| `image.endpoint` | 图片 API 端点路径 | `/images/generations` |
| `image.script` | **自定义图片生成脚本路径**（设置后覆盖 API） | - |
| `image.enabled` | 是否启用 | `true` |
| `image.fallback.tryModels` | 图片不可用时的降级顺序 | `['text']` |
| `image.fallback.allowCodeGen` | 是否允许降级为代码生成 | `true` |
| `video.apiKey` | 视频生成 API Key | - |
| `video.baseUrl` | 视频 API 地址 | `https://dashscope.aliyuncs.com/api/v1` |
| `video.model` | 视频模型 | `happyhorse-1.0-t2v` |
| `video.endpoint` | 自定义 API endpoint | - |
| `video.script` | **自定义视频生成脚本路径** | - |
| `video.enabled` | 是否启用 | `true` |
| `video.fallback.tryModels` | 视频不可用时的降级顺序 | `['text', 'image']` |
| `video.fallback.allowCodeGen` | 是否允许降级为代码生成 | `true` |
| `mediaDir` | 媒体文件目录 | `/tmp/xsbridge/media` |

**降级策略说明**：当目标模型未配置 API Key/脚本，或生成失败时，bridge 会按 `fallback.tryModels` 顺序尝试其他模型。例如图片模型不可用时，可降级为调用 Claude 编写 Python 代码生成图片；视频模型不可用时，可降级为生成关键帧图片。`allowCodeGen` 控制是否允许 Claude 写代码（Python/matplotlib/ffmpeg 等）来生成媒体。

#### 意图匹配 (`intentMatchers`)

| 字段 | 说明 | 默认值 |
|------|------|--------|
| `image.keywords` | 图片意图触发关键词 | 见上例 |
| `image.regex` | 图片意图触发正则（**优先级高于 keywords**） | 见上例 |
| `video.keywords` | 视频意图触发关键词 | 见上例 |
| `video.regex` | 视频意图触发正则（**优先级高于 keywords**） | 见上例 |
| `feishu.keywords` | 飞书操作触发关键词 | 见上例 |
| `feishu.regex` | 飞书操作触发正则（可选） | - |

#### Embedding 意图模型 (`intentModel`)

| 字段 | 说明 | 默认值 |
|------|------|--------|
| `name` | Embedding 模型名称（HuggingFace repo id） | `Xenova/paraphrase-multilingual-MiniLM-L12-v2` |
| `quantized` | 使用 INT8 量化模型（~118MB） | `true` |
| `remoteHost` | 模型下载地址，国内推荐 `https://hf-mirror.com` | `https://huggingface.co` |
| `autoCheckUpdate` | 启动时检查模型更新 | `true` |

> 💡 `intentModel` 和 `intentMatchers` **同时存在**时，优先使用 embedding 语义分类；embedding 模型未就绪或置信度低时，自动 fallback 到 `intentMatchers` 规则兜底。

---

## 使用示例

### 文字对话

```
hi
今天天气怎么样
帮我写一段 Python 代码
```

→ 路由到 **文字意图** → Claude 流式回复

### 图片生成

```
帮我画一只橘猫
生成一张太空猫的图片
生成一个小蓝猫图片
```

→ 路由到 **图片意图** → 异步调用图片 API → 完成后自动发送

> 💡 支持模糊匹配："生成一个小蓝猫图片"、"给我画张风景图" 都能正确识别

### 视频生成

```
帮我做一段小猫玩耍的视频
生成一段风景视频
```

→ 路由到 **视频意图** → 异步调用视频脚本 → 完成后自动发送

> ⏱️ 视频生成约需 30-180 秒，期间可继续文字对话

### 飞书操作（需安装 lark-cli）

```
查询用户 user@example.com
创建文档"项目计划"
```

→ 路由到 **飞书意图** → Claude 调用 `lark-cli` 执行

---

## 多模态 / 媒体生成

### 图片生成

图片生成支持两种模式：

#### 模式一：OpenAI-compatible API（默认）

bridge **直接调用 API**，不经过 Claude Bash 工具，更快速可靠。

```
用户消息
  ↓
bridge 提取 prompt
  ↓
POST ${multimodal.image.baseUrl}${multimodal.image.endpoint}  (默认 /images/generations)
  ↓
base64 解码保存到 mediaDir/images/
  ↓
bridge 自动发送到飞书
  ↓
文件发送后自动删除
```

#### 模式二：自定义脚本（`image.script`）

当配置了 `multimodal.image.script` 时，bridge 会调用你的脚本而非直接调 API。适合接入非 OpenAI 格式的图片服务（如通义万相、Stable Diffusion 等）。

**脚本接口**：
```bash
your-script "<prompt>" "<outputFile>"
```

**注入的环境变量**：
| 变量 | 说明 |
|------|------|
| `IMAGE_API_KEY` | `multimodal.image.apiKey` |
| `IMAGE_BASE_URL` | `multimodal.image.baseUrl` |
| `IMAGE_MODEL` | `multimodal.image.model` |
| `IMAGE_SIZE` | `multimodal.image.size` |
| `MEDIA_DIR` | `multimodal.mediaDir` |

**示例脚本**（调用兼容 OpenAI 格式的第三方服务）：
```bash
#!/bin/bash
# /usr/local/bin/my-image-gen
PROMPT="$1"
OUTPUT="$2"

curl -s -X POST "$IMAGE_BASE_URL/images/generations" \
  -H "Authorization: Bearer $IMAGE_API_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"prompt\":\"$PROMPT\",\"n\":1,\"size\":\"$IMAGE_SIZE\",\"model\":\"$IMAGE_MODEL\"}" \
  | jq -r '.data[0].b64_json' \
  | base64 -d > "$OUTPUT"
```

配置：
```json
{
  "multimodal": {
    "image": {
      "script": "/usr/local/bin/my-image-gen",
      "apiKey": "sk-xxx",
      "baseUrl": "https://your-service.com/v1",
      "model": "your-model"
    }
  }
}
```

#### 自定义 endpoint（`image.endpoint`）

如果你的图片服务兼容 OpenAI API 格式但端点路径不同，只需修改 `image.endpoint`：

```json
{
  "multimodal": {
    "image": {
      "baseUrl": "https://api.yourservice.com/v1",
      "endpoint": "/v1/images/generations"
    }
  }
}
```

### 视频生成

视频生成通过脚本异步执行，支持自定义脚本路径。

#### 默认脚本

```bash
/tmp/xsbridge/gen-video "prompt" "/tmp/xsbridge/media/videos/output.mp4"
```

脚本自动处理 DashScope 异步 API：
1. 提交任务 → 获取 `task_id`
2. 轮询等待（每 5 秒检查，最多 3 分钟）
3. 任务完成后下载视频
4. bridge 自动发送到飞书

#### 自定义脚本（`video.script`）

```json
{
  "multimodal": {
    "video": {
      "script": "/usr/local/bin/my-video-gen"
    }
  }
}
```

**注入的环境变量**：
| 变量 | 说明 |
|------|------|
| `VIDEO_API_KEY` | `multimodal.video.apiKey` |
| `VIDEO_BASE_URL` | `multimodal.video.baseUrl` |
| `VIDEO_MODEL` | `multimodal.video.model` |
| `MEDIA_DIR` | `multimodal.mediaDir` |

### 支持的媒体类型

| 类型 | 扩展名 | 保存目录 |
|------|--------|---------|
| 图片 | `.png` `.jpg` `.jpeg` `.gif` `.webp` | `mediaDir/images/` |
| 视频 | `.mp4` `.mov` `.avi` `.webm` | `mediaDir/videos/` |

> 生成的媒体文件发送后会**自动删除**，不会占用磁盘空间。

### 降级生成

当某个模型未配置、禁用或生成失败时，xsbridge 会按该模型的 `fallback.tryModels` 顺序尝试其他可用模型，而不是直接报错：

```
用户请求图片
  ↓
image 模型未配置/失败
  ↓
fallback.tryModels = ["text"]
  ↓
调用 Claude 编写 Python 代码生成图片
  ↓
自动检测并发送生成的媒体文件
```

默认降级策略：
- **图片缺失** → 尝试 `text`（Claude 写 Python 绘图/合成）
- **视频缺失** → 依次尝试 `text`、`image`（先生成关键帧图片）
- **文本缺失** → 依次尝试 `image`、`video`

如果所有降级方案都失败，bot 会回复失败原因。你可以在配置中关闭 `allowCodeGen` 来禁止 Claude 写代码生成媒体。

---

## 日志与调试

### 查看通道路由

启动 xsbridge 后，控制台会输出每条消息的意图识别结果：

```
[msg] 用户A: 生成一个小蓝猫图片
[intent] image
[media] routing to IMAGE channel, adapter=openai-api, endpoint=/images/generations
[media:image] calling API: POST https://api.openai.com/v1/images/generations, model=dall-e-3
```

关键日志标记：
| 日志 | 含义 |
|------|------|
| `[intent] image` | 正确识别为图片意图 ✅ |
| `[intent] text` | 未识别为媒体意图，Claude 会自己处理 ⚠️ |
| `[media:image] using custom script: ...` | 使用自定义脚本生成 |
| `[media:image] calling API: POST ...` | 使用 OpenAI-compatible API |
| `[media:video] using script: ...` | 使用视频脚本 |

### 自定义意图匹配调试

如果某些 query 没有被正确路由，可以在配置中调整 `intentMatchers`：

```json
{
  "intentMatchers": {
    "image": {
      "keywords": ["生成图片", "画一张"],
      "regex": "(生成|画).{0,20}(图|图片)"
    }
  }
}
```

- `regex` 优先级高于 `keywords`
- 修改后重启服务生效
- 正则语法为 JavaScript RegExp

### 常见问题

**Q: "生成一个小蓝猫图片" 走了 text 通道，Claude 用 Python 生成了图片**

A: 检查日志 `[intent]` 输出。如果是 `text`，说明 `intentMatchers.image` 没有匹配到。解决方法：
1. 在配置中放宽正则：`"regex": "(生成|画).{0,25}(图|图片)"`
2. 或添加更具体的关键词

**Q: 配置了自定义图片模型但没有生效**

A: 确认配置方式：
- 如果是 **OpenAI-compatible API** → 配置 `multimodal.image.baseUrl` + `multimodal.image.endpoint` + `multimodal.image.apiKey`
- 如果是 **非兼容 API** → 配置 `multimodal.image.script` 自定义脚本
- 检查日志 `[media:image]` 确认实际使用的 adapter

---

## 飞书命令

在飞书对话中可使用以下命令：

- `/new` 或 `/reset` — 重置会话
- `/stop` — 中断当前任务
- `/help` — 显示帮助（含功能列表、当前配置的状态）

`/help` 输出示例：
```
**xsbridge 命令**
- /new 或 /reset — 重置会话
- /stop — 中断当前任务
- /help — 显示帮助

🧠 意图识别: Xenova/paraphrase-multilingual-MiniLM-L12-v2 (量化)

支持功能：
- 直接发消息与 Claude 对话
- 「生成图片/画一张...」生成图片
- 「生成视频/做一段视频...」生成视频
- 「查询用户/创建文档...」飞书操作（需 lark-cli）

图片/视频生成完成后会自动发送到对话中。
```

---

## Web 管理界面

xsbridge 内置轻量 Web 管理面板，无需额外前端构建，基于原生 HTML/JS + Node `http` 实现。

### 启动

```bash
# 仅启动 Web 管理后台（可管理配置/服务/日志，不运行 bridge）
xsbridge web

# 同时启动 bridge bot 和 Web 管理后台
xsbridge web --run
```

也可以修改 `start_xsbridge.sh` 使用：

```bash
./start_xsbridge.sh web --run
```

默认监听 `http://127.0.0.1:8745`。

### 常用选项

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `-p, --port <port>` | Web 端口 | `8745` |
| `-h, --host <host>` | 绑定地址 | `127.0.0.1` |
| `-t, --token <token>` | 访问令牌（Authorization: Bearer） | 无 |
| `--run` | 同时在前台运行 bridge | 否 |
| `-c, --config <path>` | 指定配置文件 | `~/.xsbridge/config.json` |

环境变量 `XSBRIDGE_WEB_TOKEN` 也可用于设置访问令牌。

### 功能

- **概览**：Bridge 状态、消息统计、意图分布、活跃会话/任务
- **配置**：可视化编辑 `config.json`，保存前自动备份到 `config.json.bak`
- **服务**：查看 systemd 服务状态，执行 start / stop / restart
- **日志**：查看 daemon stdout/stderr，支持 SSE 实时推送
- **进程**：查看当前运行的所有前台 bridge 进程

### 安全建议

- 默认只绑定 `127.0.0.1`，如需外网访问请通过 Nginx/Caddy 等反向代理并启用 HTTPS。
- 使用 `--token` 启用简单的 Bearer Token 认证。
- 配置页面返回的敏感字段（`appSecret`、`multimodal.image.apiKey`、`multimodal.video.apiKey`、`multimodal.text.apiKey`）已做掩码处理，保存时保持原值不变。

### 实现架构

```
xsbridge web [--run]
        │
        ├─ src/cli/web.ts          # 命令入口：解析参数、可选启动 Bridge
        ├─ src/web/server.ts       # Node 原生 HTTP 服务器，静态资源 + API 路由
        ├─ src/web/api.ts          # REST API 业务逻辑
        ├─ src/web/public/         # 原生 HTML/CSS/JS 管理面板
        └─ src/web/stats.ts        # 统计收集器（Bridge 运行时上报）
```

### API 端点

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/status` | 当前实例、系统服务、前台进程状态 |
| GET | `/api/config` | 读取配置（敏感字段已掩码） |
| POST | `/api/config` | 保存配置，自动备份到 `config.json.bak` |
| GET | `/api/service/status` | systemd 服务状态 |
| POST | `/api/service/start` | 启动后台服务 |
| POST | `/api/service/stop` | 停止后台服务 |
| POST | `/api/service/restart` | 重启后台服务 |
| GET | `/api/logs?type=stdout\|stderr&lines=N&follow=false` | 读取日志 |
| GET | `/api/logs?type=stdout\|stderr&lines=N&follow=true` | SSE 实时推送日志 |
| GET | `/api/stats` | 消息统计、意图分布、活跃会话/任务 |
| GET | `/api/registry` | 运行中的前台进程列表 |

### 相关源码

| 文件 | 说明 |
|------|------|
| `src/web/stats.ts` | 统计收集器，供 Bridge 上报消息/意图/会话事件 |
| `src/web/server.ts` | 基于 Node 原生 `http` 的轻量服务器 |
| `src/web/api.ts` | REST API 路由与业务逻辑 |
| `src/web/public/index.html` | 管理面板页面 |
| `src/web/public/app.js` | 原生 JS 前端逻辑 |
| `src/web/public/style.css` | 管理面板样式 |
| `src/cli/web.ts` | `xsbridge web` 命令实现 |
| `src/index.ts` | 注册 `web` 子命令 |
| `src/channel.ts` | 集成统计钩子 |
| `build.js` | 构建时复制 `src/web/public` 到 `dist/web/public` |

### 验证

- `npm run build` 成功，`dist/web/public/` 已生成静态资源
- Web 服务器可正常启动并响应请求
- 配置读取/保存、服务状态/控制、日志读取、统计接口均测试通过
- 保存配置时会自动备份原文件到 `config.json.bak`

## 开发

```bash
cd xsbridge
npm install
npm run build   # 打包到 dist/
```

---

## 架构

```
飞书用户消息 → @larksuiteoapi/node-sdk (WebSocket)
                    ↓
              xsbridge/src/channel.ts
                    ↓
         意图识别（可配置：关键词 + 正则）
                    ↓
    ┌──────┬───────┬────────┬─────────┬─────────┐
    ↓      ↓       ↓        ↓         ↓         ↓
  命令   文字    图片      视频      飞书      其他
    ↓      ↓       ↓        ↓         ↓         ↓
  内置   Claude   API      脚本    lark-cli   Claude
  处理   对话   ┌─┴─┐    ┌─┴─┐              兜底
    ↓      ↓    ↓   ↓    ↓   ↓                ↓
         stream 默认 自定义 默认 自定义         stream
         回复   API  脚本 脚本  脚本           回复
              ↓    ↓    ↓    ↓
         飞书消息 ←── 媒体文件 ──→ 飞书消息
```

**图片通道两种模式**：
- **API 模式**（默认）：直接调用 OpenAI-compatible API（`multimodal.image.baseUrl` + `multimodal.image.endpoint`）
- **脚本模式**（`multimodal.image.script` 配置后）：调用用户自定义脚本，适合接入非兼容 API 的图片服务

**视频通道**：
- **默认脚本**：`/tmp/xsbridge/gen-video`（DashScope 异步轮询）
- **自定义脚本**（`multimodal.video.script` 配置后）：调用用户脚本

**降级通道**：
- 当目标模型不可用时，bridge 按 `fallback.tryModels` 顺序尝试备用模型（如图片 → 文本代码生成、视频 → 关键帧图片）

xsbridge 的核心设计理念是**最小可用 + 意图路由 + 可配置**：
- 意图识别规则完全可配置（`intentMatchers`）
- 媒体生成支持自定义脚本或 API endpoint
- 文字、图片、视频、飞书操作各走各路，互不阻塞

---

## 相关文档

- [`MIGRATION.md`](./MIGRATION.md) — 配置格式迁移说明（v4 → v5）
- [`CHANGELOG.md`](./CHANGELOG.md) — 变更日志
- [`PLAN.md`](./PLAN.md) — 多模态配置升级完成说明
