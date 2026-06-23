import { homedir } from 'node:os';
import { join } from 'node:path';

const appDir = join(homedir(), '.xsbridge');

export const paths = {
  appDir,
  configFile: join(appDir, 'config.json'),
  processesFile: join(appDir, 'processes.json'),
};
