#!/usr/bin/env node
// Usage: node scripts/release-notes.mjs <version> > notes.md — the CHANGELOG section of <version>.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changelogSection } from './lib/release-version.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
try {
  process.stdout.write(changelogSection(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), process.argv[2] ?? ''));
} catch (e) {
  console.error(`release-notes: ${e.message}`);
  process.exit(1);
}
