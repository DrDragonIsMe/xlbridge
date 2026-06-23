import { Bridge } from '../channel.js';
import { isComplete } from '../config/schema.js';
import { paths } from '../config/paths.js';
import { loadConfig } from '../config/store.js';
import { startWebServer, stopWebServer } from '../web/server.js';
import { setStatsCollector } from '../web/stats.js';
import { register, unregister } from '../runtime/registry.js';
import { PACKAGE_VERSION } from '../config/migration.js';

export interface WebCommandOptions {
  config?: string;
  port?: string;
  host?: string;
  token?: string;
  run?: boolean;
}

export async function runWebCommand(options: WebCommandOptions): Promise<void> {
  console.log('[web] starting management UI...');
  const configPath = options.config ?? paths.configFile;
  const port = options.port ? Number.parseInt(options.port, 10) : undefined;
  const host = options.host;
  const token = options.token ?? process.env.XSBRIDGE_WEB_TOKEN;

  let bridge: Bridge | null = null;
  let regEntry: Awaited<ReturnType<typeof register>> | null = null;

  if (options.run) {
    const cfg = await loadConfig(configPath);
    if (!isComplete(cfg)) {
      console.error('✗ 配置文件不完整，无法启动 bridge。请先运行 `xsbridge init`');
      process.exit(1);
    }

    bridge = new Bridge(cfg);
    setStatsCollector(bridge.getStatsCollector());

    await bridge.start();

    regEntry = await register({
      appId: cfg.appId,
      tenant: cfg.tenant,
      configPath,
      version: PACKAGE_VERSION,
    });

    if (regEntry.id) {
      await import('../runtime/registry.js').then((m) =>
        m.updateEntry(regEntry!.id, { botName: bridge?.getBotName() }),
      );
    }
  }

  console.log('[web] starting HTTP server...');
  const server = await startWebServer({
    bridge,
    configPath,
    port,
    host,
    token,
  });

  const shutdown = async (signal: string) => {
    console.log(`\n[web] received ${signal}, shutting down...`);
    try {
      if (bridge) {
        await bridge.stop();
      }
      await stopWebServer(server);
      if (regEntry) {
        await unregister(regEntry.id);
      }
    } catch (err) {
      console.error('[web] shutdown error:', err);
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  // Keep the process alive
  await new Promise(() => {
    // intentional noop; shutdown handlers exit the process
  });
}
