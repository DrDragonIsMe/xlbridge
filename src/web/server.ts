import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bridge } from '../channel.js';
import { handleApiRequest, type WebApiContext } from './api.js';

export interface WebServerOptions {
  bridge: Bridge | null;
  configPath: string;
  host?: string;
  port?: number;
  token?: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

async function findPublicDir(): Promise<string | null> {
  const base = fileURLToPath(new URL('.', import.meta.url));
  const candidates = [join(base, 'web', 'public'), join(base, 'public')];
  for (const dir of candidates) {
    try {
      await readFile(join(dir, 'index.html'), 'utf8');
      return dir;
    } catch {
      // try next
    }
  }
  return null;
}

function sendError(res: ServerResponse, status: number, message: string): void {
  const body = message;
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  publicDir: string,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';

  // Prevent directory traversal
  const safe = pathname.replace(/\.{2,}/g, '').replace(/^\/+/, '');
  if (!safe) {
    sendError(res, 400, 'Bad request');
    return true;
  }

  const filePath = join(publicDir, safe);
  try {
    const data = await readFile(filePath);
    const ext = extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'Content-Length': data.length,
    });
    res.end(data);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    sendError(res, 500, 'Internal server error');
    return true;
  }
}

export async function startWebServer(options: WebServerOptions): Promise<Server> {
  const publicDir = await findPublicDir();
  if (!publicDir) {
    throw new Error(
      'Web UI assets not found. Expected web/public/index.html relative to the entry point.',
    );
  }

  const ctx: WebApiContext = {
    bridge: options.bridge,
    configPath: options.configPath,
    token: options.token,
  };

  const server = createServer(async (req, res) => {
    try {
      // CORS headers for local development
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApiRequest(req, res, ctx);
        return;
      }

      const served = await serveStatic(req, res, publicDir);
      if (!served) {
        sendError(res, 404, 'Not found');
      }
    } catch (err) {
      console.error('[web:server] request error:', err);
      if (!res.headersSent) {
        sendError(res, 500, err instanceof Error ? err.message : String(err));
      }
    }
  });

  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 8745;

  return new Promise((resolve, reject) => {
    server.listen(port, host, () => {
      console.log(`✓ Web management UI listening on http://${host}:${port}`);
      resolve(server);
    });
    server.on('error', reject);
  });
}

export function stopWebServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}
