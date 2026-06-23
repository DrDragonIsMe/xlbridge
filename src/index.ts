#!/usr/bin/env node
import { Command } from 'commander';
import { runInit, runInitAndStart } from './cli/init.js';
import {
  runServiceRestart,
  runServiceStart,
  runServiceStatus,
  runServiceStop,
  runServiceUnregister,
} from './cli/service.js';
import { runKillCli, runPs } from './cli/ps.js';
import { runWebCommand } from './cli/web.js';

const program = new Command();

program
  .name('xsbridge')
  .description('Bridge Feishu/Lark messenger with local Claude CLI - no lark-cli OAuth required')
  .version('0.1.0', '-v, --version');

// === process-level commands ===

program
  .command('web')
  .description('Start the web management UI')
  .option('-c, --config <path>', 'path to config file')
  .option('-p, --port <port>', 'web server port', '8745')
  .option('-h, --host <host>', 'bind host', '127.0.0.1')
  .option('-t, --token <token>', 'optional bearer token for access control')
  .option('--run', 'also run the bridge bot in the same process')
  .action(async (opts: { config?: string; port?: string; host?: string; token?: string; run?: boolean }) => {
    await runWebCommand(opts);
  });

program
  .command('init')
  .description('Initialize or re-configure the Feishu app via QR-code wizard')
  .option('-c, --config <path>', 'path to config file')
  .option('-f, --force', 'force reconfiguration even if already configured')
  .option('--run', 'init then immediately run the bridge in foreground')
  .action(async (opts: { config?: string; force?: boolean; run?: boolean }) => {
    if (opts.run) {
      await runInitAndStart({ config: opts.config, force: opts.force });
    } else {
      await runInit({ config: opts.config, force: opts.force });
    }
  });

program
  .command('ps')
  .description('List running bridge processes on this machine')
  .action(() => {
    runPs();
  });

program
  .command('kill <target>')
  .description('Kill a running bridge process by short id or list index')
  .action(async (target: string) => {
    await runKillCli(target);
  });

// === service-level commands (OS-managed daemon) ===

program
  .command('start')
  .description('Install (if needed) and start the bridge as an OS-managed daemon')
  .action(async () => {
    await runServiceStart();
  });

program
  .command('stop')
  .description('Stop the OS-managed daemon')
  .action(async () => {
    await runServiceStop();
  });

program
  .command('restart')
  .description('Restart the OS-managed daemon')
  .action(async () => {
    await runServiceRestart();
  });

program
  .command('status')
  .description('Show OS service status (pid, log paths)')
  .action(async () => {
    await runServiceStatus();
  });

program
  .command('unregister')
  .description('Remove the OS service registration')
  .action(async () => {
    await runServiceUnregister();
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
