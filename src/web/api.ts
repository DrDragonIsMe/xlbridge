import type { IncomingMessage, ServerResponse } from 'node:http';
import { open, readFile, stat, writeFile } from 'node:fs/promises';
import { paths } from '../config/paths.js';
import { Bridge } from '../channel.js';
import { isComplete } from '../config/schema.js';
import { loadConfig, saveConfig } from '../config/store.js';
import {
  daemonStderrPath,
  daemonStdoutPath,
} from '../daemon/paths.js';
import { getServiceAdapter } from '../daemon/service-adapter.js';
import { readAndPrune } from '../runtime/registry.js';
import { StatsCollector } from './stats.js';

const MASK = '••••••••';

export interface WebApiContext {
  bridge: Bridge | null;
  configPath: string;
  token?: string;
}

interface JsonResponse {
  ok: boolean;
  data?: unknown;
  error?: string;
}

function sendJson(res: ServerResponse, status: number, payload: JsonResponse): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { ok: false, error: message });
}

function parseUrl(req: IncomingMessage): { pathname: string; searchParams: URLSearchParams } {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  return { pathname: url.pathname, searchParams: url.searchParams };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function authorize(req: IncomingMessage, token?: string): boolean {
  if (!token) return true;
  const auth = req.headers.authorization ?? '';
  const expected = `Bearer ${token}`;
  return auth === expected;
}

function maskSecrets(cfg: Record<string, unknown>): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(cfg)) as Record<string, unknown>;
  if (typeof clone.appSecret === 'string' && clone.appSecret) {
    clone.appSecret = MASK;
  }
  if (typeof clone.multimodal === 'object' && clone.multimodal) {
    const mm = clone.multimodal as Record<string, unknown>;
    // Mask apiKey in text/image/video sub-objects
    for (const modelType of ['text', 'image', 'video']) {
      const provider = mm[modelType];
      if (provider && typeof provider === 'object') {
        const p = provider as Record<string, unknown>;
        if (typeof p.apiKey === 'string' && p.apiKey) p.apiKey = MASK;
      }
    }
  }
  return clone;
}

function mergeMasked(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged = JSON.parse(JSON.stringify(existing)) as Record<string, unknown>;

  function mergeValue(key: string, value: unknown): void {
    if (typeof value === 'string' && value === MASK) {
      // keep existing secret
      return;
    }
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      merged[key] !== null &&
      typeof merged[key] === 'object' &&
      !Array.isArray(merged[key])
    ) {
      const child = merged[key] as Record<string, unknown>;
      const childIncoming = value as Record<string, unknown>;
      for (const childKey of Object.keys(childIncoming)) {
        mergeValue.call(child, childKey, childIncoming[childKey]);
      }
      merged[key] = child;
      return;
    }
    merged[key] = value;
  }

  for (const key of Object.keys(incoming)) {
    mergeValue(key, incoming[key]);
  }

  return merged;
}

async function tailLogFile(path: string, lines: number): Promise<string> {
  try {
    const fh = await open(path, 'r');
    try {
      const { size } = await fh.stat();
      const target = Math.max(0, size - 256 * Math.max(lines, 10));
      const buf = Buffer.alloc(size - target);
      await fh.read(buf, 0, buf.length, target);
      const text = buf.toString('utf8');
      const split = text.split('\n');
      if (split.length > lines) {
        return split.slice(-lines).join('\n');
      }
      return text;
    } finally {
      await fh.close();
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

async function handleStatus(ctx: WebApiContext, res: ServerResponse): Promise<void> {
  const adapter = getServiceAdapter();
  const bridgeStatus = ctx.bridge?.getStatus();

  const serviceStatus = adapter
    ? {
        platform: adapter.platformName,
        installed: adapter.fileExists(),
        running: adapter.isRunning(),
        ...(adapter.fileExists() && adapter.isRunning()
          ? adapter.parseStatus(adapter.describeStatus())
          : {}),
      }
    : null;

  sendJson(res, 200, {
    ok: true,
    data: {
      bridge: bridgeStatus ?? { connected: false },
      service: serviceStatus,
      registry: readAndPrune(),
    },
  });
}

async function handleGetConfig(ctx: WebApiContext, res: ServerResponse): Promise<void> {
  const cfg = await loadConfig(ctx.configPath);
  if (!cfg) {
    sendError(res, 404, 'Configuration file not found');
    return;
  }
  sendJson(res, 200, { ok: true, data: maskSecrets(cfg as unknown as Record<string, unknown>) });
}

async function handlePostConfig(
  ctx: WebApiContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readBody(req);
  let incoming: Record<string, unknown>;
  try {
    incoming = JSON.parse(body) as Record<string, unknown>;
  } catch {
    sendError(res, 400, 'Invalid JSON body');
    return;
  }

  const existing = await loadConfig(ctx.configPath);
  if (!existing) {
    sendError(res, 404, 'Configuration file not found');
    return;
  }

  const merged = mergeMasked(existing as unknown as Record<string, unknown>, incoming);

  if (!isComplete(merged as Partial<import('../config/schema.js').BridgeConfig>)) {
    sendError(res, 400, 'Incomplete configuration: appId, appSecret and tenant are required');
    return;
  }

  // Backup old config
  try {
    const backupPath = `${ctx.configPath}.bak`;
    const oldText = await readFile(ctx.configPath, 'utf8');
    await writeFile(backupPath, oldText, 'utf8');
  } catch {
    // backup best-effort
  }

  await saveConfig(merged as unknown as typeof existing, ctx.configPath);
  sendJson(res, 200, { ok: true, data: { saved: true } });
}

async function handleService(
  action: string,
  res: ServerResponse,
): Promise<void> {
  const adapter = getServiceAdapter();
  if (!adapter) {
    sendError(res, 501, 'Service management is only supported on Linux with systemd');
    return;
  }

  let result: { ok: boolean; stderr: string } | null = null;
  switch (action) {
    case 'status': {
      sendJson(res, 200, {
        ok: true,
        data: {
          installed: adapter.fileExists(),
          running: adapter.isRunning(),
          ...(adapter.fileExists() && adapter.isRunning()
            ? adapter.parseStatus(adapter.describeStatus())
            : {}),
        },
      });
      return;
    }
    case 'start': {
      if (!adapter.fileExists()) {
        await adapter.install();
      }
      result = await adapter.start();
      break;
    }
    case 'stop': {
      result = await adapter.stopAndDisableAutostart();
      break;
    }
    case 'restart': {
      result = await adapter.restart();
      break;
    }
    default:
      sendError(res, 400, `Unknown service action: ${action}`);
      return;
  }

  if (!result) {
    sendError(res, 500, 'No result from service adapter');
    return;
  }

  if (result.ok) {
    sendJson(res, 200, { ok: true, data: { action, success: true } });
  } else {
    sendJson(res, 502, { ok: false, error: result.stderr || 'Service action failed' });
  }
}

async function handleLogs(
  req: IncomingMessage,
  searchParams: URLSearchParams,
  res: ServerResponse,
): Promise<void> {
  const type = searchParams.get('type') ?? 'stdout';
  if (type !== 'stdout' && type !== 'stderr') {
    sendError(res, 400, "Invalid log type, must be 'stdout' or 'stderr'");
    return;
  }
  const lines = Math.min(500, Math.max(1, Number.parseInt(searchParams.get('lines') ?? '100', 10) || 100));
  const follow = searchParams.get('follow') === 'true';
  const path = type === 'stdout' ? daemonStdoutPath() : daemonStderrPath();

  if (!follow) {
    const text = await tailLogFile(path, lines);
    sendJson(res, 200, { ok: true, data: { type, lines, text } });
    return;
  }

  // SSE streaming
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });

  let lastSize = 0;
  try {
    const st = await stat(path);
    lastSize = st.size;
  } catch {
    lastSize = 0;
  }

  const sendChunk = async () => {
    try {
      const st = await stat(path);
      if (st.size > lastSize) {
        const fh = await open(path, 'r');
        const buf = Buffer.alloc(st.size - lastSize);
        await fh.read(buf, 0, buf.length, lastSize);
        await fh.close();
        const text = buf.toString('utf8');
        lastSize = st.size;
        res.write(`data: ${JSON.stringify({ type, text })}\n\n`);
      }
    } catch {
      // ignore
    }
  };

  // send current tail first
  const initial = await tailLogFile(path, lines);
  res.write(`data: ${JSON.stringify({ type, text: initial, initial: true })}\n\n`);

  const interval = setInterval(() => {
    void sendChunk();
  }, 1000);

  req.on('close', () => {
    clearInterval(interval);
    if (!res.writableEnded) res.end();
  });
}

async function handleStats(ctx: WebApiContext, res: ServerResponse): Promise<void> {
  const bridgeStatus = ctx.bridge?.getStatus();
  sendJson(res, 200, {
    ok: true,
    data: bridgeStatus?.stats ?? ctx.bridge?.getStatsCollector().getSnapshot() ?? new StatsCollector().getSnapshot(),
  });
}

async function handleRegistry(res: ServerResponse): Promise<void> {
  sendJson(res, 200, { ok: true, data: readAndPrune() });
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: WebApiContext,
): Promise<void> {
  if (!authorize(req, ctx.token)) {
    sendError(res, 401, 'Unauthorized');
    return;
  }

  const { pathname, searchParams } = parseUrl(req);

  try {
    if (pathname === '/api/status' && req.method === 'GET') {
      await handleStatus(ctx, res);
      return;
    }
    if (pathname === '/api/config' && req.method === 'GET') {
      await handleGetConfig(ctx, res);
      return;
    }
    if (pathname === '/api/config' && req.method === 'POST') {
      await handlePostConfig(ctx, req, res);
      return;
    }
    if (pathname.startsWith('/api/service/')) {
      const action = pathname.slice('/api/service/'.length);
      if (req.method === 'GET' && action === 'status') {
        await handleService(action, res);
        return;
      }
      if (req.method === 'POST') {
        await handleService(action, res);
        return;
      }
      sendError(res, 405, 'Method not allowed');
      return;
    }
    if (pathname === '/api/logs' && req.method === 'GET') {
      await handleLogs(req, searchParams, res);
      return;
    }
    if (pathname === '/api/stats' && req.method === 'GET') {
      await handleStats(ctx, res);
      return;
    }
    if (pathname === '/api/registry' && req.method === 'GET') {
      await handleRegistry(res);
      return;
    }

    sendError(res, 404, 'Not found');
  } catch (err) {
    console.error('[web:api] error:', err);
    sendError(res, 500, err instanceof Error ? err.message : String(err));
  }
}
