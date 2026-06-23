import * as systemd from './systemd.js';
import { SYSTEMD_UNIT_NAME, systemdUnitPath } from './paths.js';

export interface ServiceResult {
  ok: boolean;
  stderr: string;
}

export type ServiceResultLike = ServiceResult | Promise<ServiceResult>;

export interface ServiceAdapter {
  readonly platformName: string;
  fileExists(): boolean;
  isRunning(): boolean;
  servicePath(): string;
  install(): Promise<void>;
  start(): ServiceResultLike;
  stop(): ServiceResultLike;
  stopAndDisableAutostart(): ServiceResultLike;
  restart(): ServiceResultLike;
  waitUntilStopped(timeoutMs?: number): Promise<boolean>;
  deleteFile(): Promise<void>;
  describeStatus(): string;
  parseStatus(text: string): { pid?: string; lastExit?: string };
}

function makeSystemdAdapter(): ServiceAdapter {
  return {
    platformName: 'systemd (Linux user)',
    fileExists: systemd.unitExists,
    isRunning: systemd.isActive,
    servicePath: systemdUnitPath,
    install: async () => {
      await systemd.writeUnit();
      systemd.daemonReload();
    },
    start: systemd.enableAndStart,
    stop: systemd.stop,
    stopAndDisableAutostart: systemd.disableAndStop,
    restart: systemd.restart,
    waitUntilStopped: systemd.waitUntilInactive,
    deleteFile: async () => {
      await systemd.deleteUnit();
      systemd.daemonReload();
    },
    describeStatus: systemd.describeService,
    parseStatus: (text) => ({
      pid: text.match(/Main PID:\s*(\d+)/)?.[1],
      lastExit: text.match(/Process:\s+\d+\s+ExecStart=.*status=(\d+)/)?.[1],
    }),
  };
}

export function getServiceAdapter(): ServiceAdapter | null {
  if (process.platform === 'linux') return makeSystemdAdapter();
  return null;
}
