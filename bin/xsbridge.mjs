#!/usr/bin/env node
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Try to load the built dist first, fallback to tsx for dev
async function main() {
  const distPath = join(__dirname, '..', 'dist', 'index.js');
  try {
    await import(distPath);
  } catch {
    // Fallback: try tsx
    const { spawn } = await import('node:child_process');
    const tsx = spawn('npx', ['tsx', join(__dirname, '..', 'src', 'index.ts')], {
      stdio: 'inherit',
      env: process.env,
    });
    tsx.on('exit', (code) => process.exit(code ?? 0));
  }
}

main();
