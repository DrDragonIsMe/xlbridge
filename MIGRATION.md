# 配置迁移指南

xsbridge 会在启动时自动加载并迁移旧格式配置，**通常无需手动操作**。本文件说明配置格式的变化，供需要手动编辑或排错时参考。

## 当前配置格式版本

- **v5**（当前）

## v4 → v5 变化

### `multimodal` 结构升级

旧版使用 flat 字段：

```json
{
  "multimodal": {
    "openaiApiKey": "sk-xxx",
    "openaiBaseUrl": "https://api.openai.com/v1",
    "imageModel": "dall-e-3",
    "imageSize": "1024x1024",
    "imageEndpoint": "/images/generations",
    "imageScript": "",
    "videoApiKey": "sk-xxx",
    "videoBaseUrl": "https://dashscope.aliyuncs.com/api/v1",
    "videoModel": "happyhorse-1.0-t2v",
    "videoScript": "",
    "mediaDir": "/tmp/xsbridge/media"
  }
}
```

新版拆分为 `text` / `image` / `video` 三个独立模型：

```json
{
  "multimodal": {
    "text": {
      "apiKey": "",
      "baseUrl": "",
      "model": "",
      "endpoint": "",
      "script": "",
      "enabled": true,
      "fallback": { "tryModels": ["image", "video"], "allowCodeGen": true }
    },
    "image": {
      "apiKey": "sk-xxx",
      "baseUrl": "https://api.openai.com/v1",
      "model": "dall-e-3",
      "size": "1024x1024",
      "endpoint": "/images/generations",
      "script": "",
      "enabled": true,
      "fallback": { "tryModels": ["text"], "allowCodeGen": true }
    },
    "video": {
      "apiKey": "sk-xxx",
      "baseUrl": "https://dashscope.aliyuncs.com/api/v1",
      "model": "happyhorse-1.0-t2v",
      "endpoint": "",
      "script": "",
      "enabled": true,
      "fallback": { "tryModels": ["text", "image"], "allowCodeGen": true }
    },
    "mediaDir": "/tmp/xsbridge/media"
  }
}
```

### 字段映射

| 旧字段（v4） | 新字段（v5） |
|-------------|-------------|
| `openaiApiKey` | `multimodal.image.apiKey` |
| `openaiBaseUrl` | `multimodal.image.baseUrl` |
| `imageModel` | `multimodal.image.model` |
| `imageSize` | `multimodal.image.size` |
| `imageEndpoint` | `multimodal.image.endpoint` |
| `imageScript` | `multimodal.image.script` |
| `videoApiKey` | `multimodal.video.apiKey` |
| `videoBaseUrl` | `multimodal.video.baseUrl` |
| `videoModel` | `multimodal.video.model` |
| `videoScript` | `multimodal.video.script` |

### 新增能力

- **文本模型 (`text`)**：可为 Claude 提供额外的文本/代码生成 API 配置，用于降级场景。
- **降级策略 (`fallback`)**：每个模型可配置 `tryModels` 和 `allowCodeGen`。
  - `tryModels`：模型不可用时依次尝试的备用模型（`text`、`image`、`video`）。
  - `allowCodeGen`：是否允许 Claude 编写代码（Python/matplotlib/ffmpeg 等）生成媒体。

## 自动迁移

`src/config/migration.ts` 中的 `migrateV4ToV5()` 会在加载旧配置时自动完成上述字段映射，并保留用户的其他设置（`allowedUsers`、`intentMatchers`、`rag` 等）。迁移后的配置会写回文件并更新 `meta.version`。

如需手动触发迁移，只需运行：

```bash
./start_xsbridge.sh init
```

或在非交互环境下：

```bash
node dist/index.js init -f
```
