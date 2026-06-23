import dns from 'node:dns';
import { createInterface } from 'node:readline';
import { Bridge } from '../channel.js';
import { paths } from '../config/paths.js';
import { isComplete } from '../config/schema.js';
import { loadConfig, saveConfig } from '../config/store.js';
import { buildDefaultConfig } from '../config/migration.js';
import { runRegistrationWizard } from '../bot/wizard.js';
import { register, sameAppOthers, unregisterSync, updateEntry } from '../runtime/registry.js';

// Prefer IPv4
dns.setDefaultResultOrder('ipv4first');

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});

export interface InitOptions {
  config?: string;
  /** If true, skip the "already configured, reconfigure?" prompt and force wizard. */
  force?: boolean;
}

/**
 * `xsbridge init` — QR-code registration wizard with smart config handling:
 *
 * 1. Try to load existing config.
 *    - If file exists → auto-migrate from old format, keep all user settings.
 *    - If file missing → will create fresh defaults after wizard.
 * 2. If already fully configured and not --force:
 *    - Prompt whether to reconfigure.
 *    - "No"  → start bridge directly.
 *    - "Yes" → run wizard, then MERGE new credentials into old config
 *              (preserves allowedUsers, multimodal, etc.).
 * 3. Save config with version stamp + human-readable comments.
 * 4. Start the bridge.
 */
export async function runInit(opts: InitOptions = {}): Promise<void> {
  const configPath = opts.config ?? paths.configFile;

  // 1. Load existing (with auto-migration)
  let existing = await loadConfig(configPath);

  // 2. If complete and not forced → ask or start directly
  if (existing && isComplete(existing) && !opts.force) {
    console.log(`检测到已有配置：App ID = ${existing.appId}，Tenant = ${existing.tenant}`);
    if (process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const ask = (q: string): Promise<string> =>
        new Promise((resolve) => rl.question(q, resolve));
      const answer = (await ask('是否重新配置（会保留原配置中的其他字段）? [y/N]: '))
        .trim()
        .toLowerCase();
      rl.close();
      if (answer !== 'y' && answer !== 'yes') {
        console.log('使用现有配置启动 bridge...');
        await startBridge(existing, configPath);
        return;
      }
    } else {
      console.log('非交互模式，使用现有配置启动 bridge...');
      await startBridge(existing, configPath);
      return;
    }
  }

  // 3. Run wizard to get new credentials
  const wizardResult = await runRegistrationWizard();

  // 4. Merge: preserve everything from old config except credentials
  let cfg: typeof existing;
  if (existing) {
    cfg = {
      ...existing,
      appId: wizardResult.appId,
      appSecret: wizardResult.appSecret,
      tenant: wizardResult.tenant,
    };
  } else {
    // No prior config → build full defaults + wizard credentials
    cfg = buildDefaultConfig(
      wizardResult.appId,
      wizardResult.appSecret,
      wizardResult.tenant,
    );
  }

  await saveConfig(cfg, configPath);
  console.log(`\n✓ 配置已保存到 ${configPath}`);
  console.log(`  App ID:  ${cfg.appId}`);
  console.log(`  Tenant:  ${cfg.tenant}`);
  console.log('');

  // Show migration notice if we upgraded an old config
  if (existing && existing.meta && existing.meta.version !== cfg.meta.version) {
    console.log(`  配置已从格式版本 ${existing.meta.version} 升级到 ${cfg.meta.version}`);
  }

  console.log('配置完成，正在启动 bridge...\n');
  await startBridge(cfg, configPath);
}

/**
 * `xsbridge init --run` — init + immediately run the bridge in foreground.
 * Kept for backward compatibility; init now auto-starts by default.
 */
export async function runInitAndStart(opts: InitOptions = {}): Promise<void> {
  await runInit(opts);
}

/* ------------------------------------------------------------------ */
/*  Bridge startup                                                     */
/* ------------------------------------------------------------------ */

async function startBridge(
  cfg: import('../config/schema.js').BridgeConfig & { meta: import('../config/migration.js').ConfigMeta },
  configPath: string,
): Promise<void> {
  // Auto-save migrated config if version changed
  const { CONFIG_FORMAT_VERSION } = await import('../config/migration.js');
  if (cfg.meta.version !== CONFIG_FORMAT_VERSION) {
    await saveConfig(cfg, configPath);
    console.log(`✓ 配置已自动从格式版本 ${cfg.meta.version} 升级到 ${CONFIG_FORMAT_VERSION}`);
  }

  // Check claude availability
  const { spawn } = await import('node:child_process');
  const claudeCheck = await new Promise<boolean>((resolve) => {
    const child = spawn(cfg.claudeBinary ?? 'claude', ['--version'], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });

  if (!claudeCheck) {
    console.error('✗ 未找到 claude CLI。请先安装 Claude Code：');
    console.error('  https://docs.anthropic.com/en/docs/claude-code/quickstart');
    process.exit(1);
  }

  // Same-app conflict detection
  const conflicts = sameAppOthers(cfg.appId);
  if (conflicts.length > 0) {
    const proceed = await resolveConflict(conflicts);
    if (!proceed) {
      console.log('已取消启动。');
      process.exit(0);
    }
  }

  // Register self
  const entry = await register({
    appId: cfg.appId,
    tenant: cfg.tenant,
    configPath,
    version: cfg.meta.lastTouchedBy,
  });

  const bridge = new Bridge(cfg);

  let stopping = false;
  const stop = async (sig: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`\n收到 ${sig}，正在关闭...`);
    try {
      await bridge.stop();
    } catch (err) {
      console.error('[disconnect-failed]', err);
    }
    unregisterSync(entry.id);
    process.exit(0);
  };

  await bridge.start();

  // Backfill bot name
  const botName = bridge.getBotName();
  if (botName) {
    await register({
      appId: cfg.appId,
      tenant: cfg.tenant,
      configPath,
      version: cfg.meta.lastTouchedBy,
    })
      .then((e) => updateEntry(e.id, { botName }))
      .catch(() => {});
  }

  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('exit', () => {
    unregisterSync(entry.id);
  });

  // keep alive
  await new Promise<void>(() => {});
}

/* ------------------------------------------------------------------ */
/*  Conflict resolution                                                */
/* ------------------------------------------------------------------ */

async function resolveConflict(
  conflicts: import('../runtime/registry.js').ProcessEntry[],
): Promise<boolean> {
  console.log(`⚠️ 检测到这个飞书应用已经有 ${conflicts.length} 个 bot 正在运行：`);
  for (const e of conflicts) {
    const ago = formatAgo(Date.now() - new Date(e.startedAt).getTime());
    const label = e.botName ? `bot ${e.botName} (${e.appId})` : `bot ${e.appId}`;
    console.log(`   - ${label}，进程 ${e.id}，${ago}启动`);
  }
  console.log('');

  if (!process.stdin.isTTY) {
    console.warn('⚠️ 当前不是交互式启动，已自动取消。');
    return false;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q: string): Promise<string> => new Promise((resolve) => rl.question(q, resolve));
  try {
    const verb = conflicts.length > 1 ? '它们' : '那个';
    const answer = (await ask(`继续启动会先关掉${verb}，是否继续? [y/N]: `))
      .trim()
      .toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      return false;
    }
    for (const e of conflicts) {
      try {
        process.kill(e.pid, 'SIGTERM');
        console.log(`✓ 已关掉 bot ${e.id}`);
      } catch (err) {
        console.warn(`✗ 关掉 bot ${e.id} 失败：${(err as Error).message}`);
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
    return true;
  } finally {
    rl.close();
  }
}

function formatAgo(ms: number): string {
  if (ms < 60_000) return `${Math.floor(ms / 1000)} 秒前`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} 分钟前`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} 小时前`;
  return `${Math.floor(ms / 86_400_000)} 天前`;
}
