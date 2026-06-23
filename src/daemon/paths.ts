import { homedir } from 'node:os';
import { join } from 'node:path';

export const SERVICE_NAME = 'xsbridge.bot';

export const SYSTEMD_UNIT_NAME = `${SERVICE_NAME}.service`;

export function systemdUnitPath(): string {
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  return join(base, 'systemd', 'user', SYSTEMD_UNIT_NAME);
}

export function daemonLogDir(): string {
  return join(homedir(), '.xsbridge', 'logs');
}

export function daemonStdoutPath(): string {
  return join(daemonLogDir(), 'daemon-stdout.log');
}

export function daemonStderrPath(): string {
  return join(daemonLogDir(), 'daemon-stderr.log');
}
