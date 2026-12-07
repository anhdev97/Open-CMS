import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The published packages (dir names under packages/), in publish order: dependencies before dependents, cli last. */
export const PACKAGES = Object.freeze(['schema', 'db', 'codegen', 'client', 'oauth2', 'assets', 'core', 'mcp', 'cli']);

/** package.json of every published package, in publish order. */
export function readPackages(root) {
  return PACKAGES.map((dir) => {
    const path = join(root, 'packages', dir, 'package.json');
    return { dir, path, json: JSON.parse(readFileSync(path, 'utf8')) };
  });
}
