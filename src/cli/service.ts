import { createInterface } from 'node:readline';
import { isComplete } from '../config/schema.js';
import { loadConfig, saveConfig } from '../config/store.js';
import {
  daemonStderrPath,
  daemonStdoutPath,
} from '../daemon/paths.js';
import { getServiceAdapter, type ServiceAdapter } from '../daemon/service-adapter.js';
import { runInit } from './init.js';

export interface ServiceStartOptions {
  skipCheckLarkCli?: boolean;
}

function requireAdapter(cmdName: string): ServiceAdapter {
  const adapter = getServiceAdapter();
  if (!adapter) {
    console.error(`${cmdName}: 当前系统不支持后台运行。`);
    console.error('  目前支持: Linux (systemd)');
    process.exit(1);
  }
  return adapter;
}

async function reportServiceStart(
  verb: 'started' | 'restarted',
  fn: () => import('../daemon/service-adapter.js').ServiceResultLike,
): Promise<void> {
  const r = await fn();
  if (!r.ok) {
    console.error(`✗ bot ${verb === 'started' ? '启动' : '重启'}失败:`);
    console.error(r.stderr);
    process.exit(1);
  }

  console.log(`✓ bot ${verb === 'started' ? '已启动' : '已重启'}（后台服务）`);
  console.log('  查看状态: xsbridge status');
  console.log('  查看日志:');
  console.log(`    tail -f ${daemonStdoutPath()}`);
  console.log(`    tail -f ${daemonStderrPath()}`);
}

export async function runServiceStart(_opts: ServiceStartOptions = {}): Promise<void> {
  const adapter = requireAdapter('start');

  // Check configuration — if missing, run init first
  let cfg = await loadConfig();
  if (!isComplete(cfg)) {
    console.log('未检测到飞书应用配置，先进行初始化...\n');
    await runInit();
    // After init, check again
    cfg = await loadConfig();
    if (!isComplete(cfg)) {
      console.error('✗ 初始化未完成，无法启动服务。');
      process.exit(1);
    }
  }

  // Check if already running — prompt for restart
  if (adapter.isRunning()) {
    if (process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const ask = (q: string): Promise<string> => new Promise((resolve) => rl.question(q, resolve));
      const answer = (await ask('服务正在运行，是否关闭后重新运行? [y/N]: '))
        .trim()
        .toLowerCase();
      rl.close();
      if (answer !== 'y' && answer !== 'yes') {
        console.log('已取消。');
        return;
      }
      console.log('检测到旧 bot 实例，先停掉再重启...');
      const r = await adapter.stop();
      if (!r.ok) {
        console.warn(`⚠ 停止旧实例时有警告(继续重启):\n${r.stderr}`);
      }
      const ok = await adapter.waitUntilStopped();
      if (!ok) {
        console.error('✗ 旧 bot 实例没有完全停止。请稍后重试。');
        process.exit(1);
      }
    } else {
      console.log('服务正在运行。非交互模式，跳过重启。');
      return;
    }
  }

  await adapter.install();
  await reportServiceStart('started', adapter.start);
}

export async function runServiceStop(): Promise<void> {
  const adapter = requireAdapter('stop');
  if (!adapter.fileExists()) {
    console.log('bot 还没在后台运行过，无需停止。');
    return;
  }
  if (!adapter.isRunning()) {
    console.log('bot 当前没在后台运行。');
    return;
  }

  const r = await adapter.stopAndDisableAutostart();
  if (!r.ok) {
    console.error(`✗ 停止失败:\n${r.stderr}`);
    process.exit(1);
  }
  console.log('✓ bot 已停止运行');
  console.log('  通过 `start` 可再次重启');
}

export async function runServiceRestart(): Promise<void> {
  const adapter = requireAdapter('restart');
  if (!adapter.fileExists()) {
    console.error('bot 还没在后台运行过。请先运行 `start` 启动。');
    process.exit(1);
  }
  if (adapter.isRunning()) {
    await reportServiceStart('restarted', adapter.restart);
    return;
  }
  await reportServiceStart('started', adapter.start);
}

export async function runServiceStatus(): Promise<void> {
  const adapter = requireAdapter('status');
  if (!adapter.fileExists()) {
    console.log('bot 当前没在后台运行(从未启动过)');
    console.log('  通过 `start` 启动 bot');
    return;
  }
  if (!adapter.isRunning()) {
    console.log('bot 当前没在后台运行');
    console.log('  通过 `start` 重新启动');
    return;
  }

  const { pid, lastExit } = adapter.parseStatus(adapter.describeStatus());

  console.log('✓ bot 正在后台运行');
  if (pid) console.log(`  进程 ID: ${pid}`);
  console.log('  日志:');
  console.log(`    ${daemonStdoutPath()}`);
  console.log(`    ${daemonStderrPath()}`);
  if (lastExit && lastExit !== '-1') console.log(`  上次退出码: ${lastExit}`);
}

export async function runServiceUnregister(): Promise<void> {
  const adapter = requireAdapter('unregister');
  if (!adapter.fileExists()) {
    console.log('bot 还没在后台运行过，无需清理。');
    return;
  }
  if (adapter.isRunning()) {
    const r = await adapter.stopAndDisableAutostart();
    if (!r.ok) {
      console.warn(`⚠ 停止 bot 时有警告(继续清理):\n${r.stderr}`);
    } else {
      console.log('✓ 已停止 bot');
    }
  }
  await adapter.deleteFile();
  console.log('✓ 已清除后台运行注册');
}
