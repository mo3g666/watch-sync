import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as vm from 'node:vm';
import * as acorn from 'acorn';

describe('build', () => {
  it('produces an ES5 IIFE bundle without import/export', () => {
    execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: process.cwd() });
    const code = readFileSync('dist/watch-sync.js', 'utf8');
    expect(() => acorn.parse(code, { ecmaVersion: 5, sourceType: 'script' })).not.toThrow();
    expect(code).not.toMatch(/^\s*(import|export)\s/m);
    expect(code).not.toContain('function jQuery');

    const sandbox: Record<string, unknown> = {};
    expect(() => vm.runInNewContext(code, sandbox)).not.toThrow();
    expect(Object.keys(sandbox)).toEqual([]);
  });
});
