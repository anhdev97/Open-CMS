import * as fs from 'node:fs';
import * as path from 'node:path';

/** Version of the installed CLI: read from its package.json (`<pkg>/src` under tests, `<pkg>/dist` when installed). */
export function cliVersion(): string {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
}
