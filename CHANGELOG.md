# Changelog

## Unreleased

### Added

- `.gitignore`：忽略 `node_modules/`、`dist/`、`.xsbridge/`、临时文件等。
- `qrcode-terminal` 类型声明（`src/types/modules.d.ts`）。
- 多模态降级策略文档：README 新增“降级生成”章节，说明图片/视频模型不可用时如何降级到文本代码生成或关键帧图片。

### Changed

- **配置格式升级到 v5**（`src/config/schema.ts`、`src/config/migration.ts`）：
  - `multimodal` 从旧 flat 结构升级为三层结构：`text`、`image`、`video`。
  - 每个模型支持独立的 `apiKey`、`baseUrl`、`model`、`endpoint`、`script`、`enabled`。
  - 每个模型支持 `fallback.tryModels` 和 `fallback.allowCodeGen` 降级策略。
  - 新增 `migrateV4ToV5()` 自动迁移旧配置。
- `config.example.json` 已同步为 v5 结构。
- `src/channel.ts`：
  - `handleMediaIntent()` 重构，支持目标模型不可用时按 `fallback.tryModels` 顺序尝试备用模型。
  - 新增 `isModelEnabled()`、`getModelUnavailableReason()`、`getFallbackModels()`、`generateViaTextModel()`。
- `src/claude.ts`：SYSTEM_PROMPT 和运行时环境变量注入同步为 `TEXT_*`、`IMAGE_*`、`VIDEO_*` 三层结构。
- `src/web/api.ts`：敏感字段掩码逻辑同步为新的 `multimodal.text/image/video.apiKey`。
- `README.md`：
  - 环境变量表增加 `TEXT_*` / `IMAGE_*` / `VIDEO_*` / `MEDIA_DIR`。
  - 配置示例升级为 v5 三层结构。
  - 多模态字段说明表升级为新 schema。
  - 图片/视频自定义脚本、endpoint、环境变量说明同步更新。
  - 架构图补充降级通道说明。
  - 删除末尾误写入的 `# xlbridge`。
- `PLAN.md` 从“升级计划”重写为“升级完成说明”。

### Fixed

- 删除未清理的临时文件 `src/channel.ts.tmp.12737.ca52577928e1`。
- 修复所有 TypeScript 相对导入缺少 `.js` 扩展名的问题（`src/bot/wizard.ts`、`src/channel.ts`、`src/claude.ts`、`src/cli/ps.ts`、`src/cli/service.ts`、`src/daemon/service-adapter.ts`、`src/daemon/systemd.ts`、`src/index.ts`、`src/runtime/registry.ts`）。
- 修复 `src/cli/ps.ts` 中 `live.map((e, idx))` 的隐式 `any` 类型。
- 修复 `/` 命令意图重复统计的 bug：未知命令不再被 `recordIntent('command')` 统计两次。
- 将 `node_modules/` 和 `dist/` 从 git 暂存区移除（配合新增 `.gitignore`）。
- **修复 ESM 模块中使用 `require()` 的运行时错误**：`src/channel.ts:181`（`require('node:child_process')`）和 `src/cli/init.ts:189`（`require('../runtime/registry.js')`）改为静态 ESM import。
- **修复配置版本号字符串比较 Bug**：`src/config/migration.ts` 中使用 `'10' < '5'` 等字符串字典序比较，版本到 10 时迁移逻辑全部失效，改为 `Number.parseInt()` 数值比较。
- **修复私有成员访问**：`src/rag/feishuSync.ts:170` 通过 `this.indexer['embedder']` 绕过 TypeScript private 检查，改为给 `FileIndexer` 添加公开方法 `embedTexts()`。
- **修复 Tesseract worker 资源泄漏**：`src/rag/indexer.ts` 中 OCR worker 在 `recognize()` 抛异常时未调用 `terminate()`，改为 `try/finally` 确保 worker 始终被终止。
- **修复 Web API 类型不匹配**：`src/web/api.ts:198` 中 `isComplete()` 接收 `Partial<BridgeConfig>` 但传入 `Record<string, unknown>`，添加类型断言。
- **移除不必要的动态 import**：`src/rag/feishuSync.ts:168` 中 `await import('./utils.js')` 改为静态 import。
- **修复 chunk offset 元数据不准确**：`src/rag/indexer.ts:73` 中 `content.indexOf(text)` 对重复内容始终返回第一个匹配位置，改为累积 offset + `fromIndex` 定位。

### Known Limitations

- Web 管理面板目前使用通用递归表单兼容新的三层模型配置，尚未实现“测试连接”按钮。
