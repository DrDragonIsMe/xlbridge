import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { paths } from './paths.js';
import type { BridgeConfig } from './schema.js';
import {
  buildDefaultConfig,
  configToCommentedJson,
  migrateConfig,
  type RawConfig,
} from './migration.js';

/**
 * Load config from disk, auto-migrating from any old format version.
 * - If file exists → parse, migrate to current format, return.
 * - If file missing → return `null` so caller can decide to create defaults.
 */
export async function loadConfig(
  path: string = paths.configFile,
): Promise<(BridgeConfig & { meta: import('./migration.js').ConfigMeta }) | null> {
  let raw: RawConfig;
  try {
    const text = await readFile(path, 'utf8');
    // Strip leading comment block so JSON.parse won't choke
    const jsonText = stripCommentHeader(text);
    raw = JSON.parse(jsonText) as RawConfig;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  return migrateConfig(raw);
}

/**
 * Atomically write config to disk with human-readable header comments
 * and auto-stamped version metadata.
 */
export async function saveConfig(
  cfg: BridgeConfig & { meta: import('./migration.js').ConfigMeta },
  path: string = paths.configFile,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  const payload = configToCommentedJson(cfg);
  await writeFile(tmp, payload, 'utf8');
  await rename(tmp, path);
}

/**
 * Create a fresh default config file on disk.
 * Returns the created config.
 */
export async function createDefaultConfig(
  path: string = paths.configFile,
): Promise<BridgeConfig & { meta: import('./migration.js').ConfigMeta }> {
  const cfg = buildDefaultConfig();
  await saveConfig(cfg, path);
  return cfg;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Remove C-style comment block that may appear at the top of the config file. */
function stripCommentHeader(text: string): string {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('/*')) {
    const end = trimmed.indexOf('*/');
    if (end !== -1) {
      return trimmed.slice(end + 2).trimStart();
    }
  }
  return text;
}
