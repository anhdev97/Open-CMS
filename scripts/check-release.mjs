#!/usr/bin/env node
// First step of the release `verify` job: fails before the long checks (and long before anything reaches npm) when
// the tag does not equal every package version or CHANGELOG.md has no section for it.
// Usage: GITHUB_REF_NAME=v0.2.0 node scripts/check-release.mjs
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPackages } from './lib/packages.mjs';
import { assertTagMatches } from './lib/publish.mjs';
import { changelogSection } from './lib/release-version.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
try {
  const version = assertTagMatches(process.env.GITHUB_REF_NAME ?? '', readPackages(root).map((p) => p.json.version));
  changelogSection(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version);
  console.log(`release v${version}: tag, package versions and CHANGELOG section agree`);
} catch (e) {
  console.error(`check-release: ${e.message}`);
  process.exit(1);
}
