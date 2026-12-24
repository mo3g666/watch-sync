import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'acorn';

// Project-wide constraint: no fetch, Promise, Map, Set, WebSocket, async, await.
const FORBIDDEN_TOKEN = /\b(fetch|Promise|Map|Set|WebSocket|async|await)\b/;

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

try {
  const code = readFileSync('dist/watch-sync.js', 'utf8');
  parse(code, { ecmaVersion: 5, sourceType: 'script' });
  if (/^\s*(import|export)\s/m.test(code)) {
    throw new Error('Bundle contains import/export statements');
  }

  const files = [
    ['dist/watch-sync.js', code],
    ...listFiles('src').map((file) => [file, readFileSync(file, 'utf8')]),
  ];
  for (const [file, contents] of files) {
    const match = FORBIDDEN_TOKEN.exec(contents);
    if (match) {
      throw new Error(
        `Forbidden token "${match[1]}" found in ${file} ` +
          '(project constraint: no fetch, Promise, Map, Set, WebSocket, async, await)',
      );
    }
  }

  console.log('ES5 OK');
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
