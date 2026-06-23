import { build } from 'esbuild';
import { cp } from 'node:fs/promises';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outdir: 'dist',
  external: [
    '@larksuiteoapi/node-sdk',
    'commander',
    'qrcode-terminal',
    '@xenova/transformers',
    'onnxruntime-node',
    'sharp',
    '@lancedb/lancedb',
    'glob',
    'chokidar',
    'pdf-parse',
    'mammoth',
    'xlsx',
    'tesseract.js',
  ],
});

// Copy web UI static assets into dist so the bundled server can serve them
await cp('src/web/public', 'dist/web/public', { recursive: true, force: true });
console.log('✓ copied web assets to dist/web/public');
