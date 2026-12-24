import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const tscPath = require.resolve('typescript/bin/tsc');

execFileSync(process.execPath, [tscPath, '-p', 'tsconfig.json', '--outDir', 'build/es5'], {
  cwd: process.cwd(),
  stdio: 'inherit',
});

// tsc emits CommonJS while package.json declares "type": "module"; mark the
// intermediate directory as CommonJS so esbuild bundles it as CJS, not ESM.
writeFileSync('build/es5/package.json', '{"type":"commonjs"}\n');

await build({
  entryPoints: ['build/es5/index.js'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es5',
  minify: true,
  footer: { js: '/*! Watch Sync for Lampa | Copyright (C) 2026 Nikita Kudiyarov | GPL-3.0-only */' },
  outfile: 'dist/watch-sync.js',
  logLevel: 'info',
});
