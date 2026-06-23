# 升级完成：多模态模型配置完整支持

配置格式版本已从 v4 升级到 **v5**，`MultimodalConfig` 已拆分为 `text` / `image` / `video` 三个独立模型配置，并支持降级策略。

## 已完成改动

### 1. 配置 Schema 升级 (`src/config/schema.ts`)

- 新增 `ModelProvider`、`FallbackStrategy`、`ImageModelConfig`、`VideoModelConfig`、`TextModelConfig`
- `MultimodalConfig` 改为三层结构：`text`、`image`、`video`、`mediaDir`

### 2. 配置迁移 (`src/config/migration.ts`)

- `CONFIG_FORMAT_VERSION = '5'`
- 新增 `migrateV4ToV5()`：将旧 flat 字段（`openaiApiKey`、`imageModel`、`videoScript` 等）自动迁移为新三层结构
- 更新 `DEFAULT_MULTIMODAL` 和 `configToCommentedJson` 注释

### 3. 媒体处理核心 (`src/channel.ts`)

- `handleMediaIntent()` 重构：检测目标模型可用性 → 不可用则按 `fallback.tryModels` 尝试备用模型
- 新增 `isModelEnabled()`、`getModelUnavailableReason()`、`getFallbackModels()`、`generateViaTextModel()`
- 修复 `/` 命令意图重复统计的 bug

### 4. Claude 环境变量注入 (`src/claude.ts`)

- SYSTEM_PROMPT 已说明新的 `TEXT_API_KEY` / `IMAGE_*` / `VIDEO_*` 环境变量
- `runClaude()` 注入对应的环境变量

### 5. Web 管理面板 (`src/web/public/app.js`)

- 通用递归表单已兼容新的嵌套配置结构
- 敏感字段（`appSecret`、`image.apiKey`、`video.apiKey`、`text.apiKey`）在 Web API 中已做掩码处理

### 6. 配置示例 (`config.example.json`)

- 已更新为 v5 三层结构

### 7. README 更新 (`README.md`)

- 更新多模态配置章节、环境变量表、架构说明
- 新增降级策略说明
- 删除末尾误写入的 `# xlbridge`

### 8. 工程化修复

- 新增 `.gitignore`（忽略 `node_modules/`、`dist/`、`.xsbridge/`、临时文件等）
- 删除未清理的临时文件 `src/channel.ts.tmp.12737.ca52577928e1`
- 修复所有 TypeScript 相对导入缺少 `.js` 扩展名的问题
- 补充 `qrcode-terminal` 类型声明
- 修复 `src/cli/ps.ts` 中回调参数的隐式 `any` 类型

## 9. 代码 Bug 修复（2026-06-23）

对全项目进行了全面的代码审查，发现并修复了 8 个 bug：

### 严重 Bug（运行时错误）

- **ESM `require()` 调用**：`src/channel.ts` 和 `src/cli/init.ts` 中使用了 `require()`，在 ESM 模块中会导致运行时错误。改为顶层静态 `import`。
- **版本号字符串比较**：`src/config/migration.ts` 中 `'10' < '5'` 按字典序为 `true`，版本到 10 时所有迁移逻辑失效。改为 `Number.parseInt()` 数值比较。

### 中等 Bug

- **私有成员访问**：`src/rag/feishuSync.ts` 通过 `this.indexer['embedder']` 绕过 private 检查。给 `FileIndexer` 添加公开方法 `embedTexts()`。
- **资源泄漏**：`src/rag/indexer.ts` OCR worker 在异常时未调用 `terminate()`。添加 `try/finally`。
- **类型不匹配**：`src/web/api.ts` 中 `isComplete()` 参数类型不匹配。添加类型断言。

### 轻微 Bug

- 移除不必要的动态 import（`src/rag/feishuSync.ts`）。
- 修复 chunk offset 元数据计算不准确（`src/rag/indexer.ts`）。

## 验证

```bash
npm run build      # 应成功
npx tsc --noEmit   # 应无类型错误 ✓（零错误）
```
