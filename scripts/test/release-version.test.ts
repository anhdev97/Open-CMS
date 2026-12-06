import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs helper
import { PACKAGES } from '../lib/packages.mjs';
// @ts-expect-error untyped .mjs helper
import { bumpVersions, changelogSection, nextStepsCommand, rotateChangelog } from '../lib/release-version.mjs';

let tmp: string;
const versions = () => PACKAGES.map((n: string) => JSON.parse(fs.readFileSync(path.join(tmp, 'packages', n, 'package.json'), 'utf8')).version);
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-release-'));
  for (const n of PACKAGES) {
    fs.mkdirSync(path.join(tmp, 'packages', n), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'packages', n, 'package.json'), JSON.stringify({ name: `@opencloudcms/${n}`, version: '0.1.0' }, null, 2) + '\n');
  }
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('bumpVersions', () => {
  it('sets the version of all 8 packages', () => {
    bumpVersions(tmp, '0.2.0');
    expect(versions()).toEqual(Array(8).fill('0.2.0'));
  });
  it('changes only the version line, keeping hand formatting', () => {
    const f = path.join(tmp, 'packages', 'cli', 'package.json');
    fs.writeFileSync(f, '{\n  "name": "@opencloudcms/cli",\n  "files": ["dist", "bin"],\n  "version": "0.1.0",\n  "dependencies": { "a": "workspace:*" }\n}\n');
    bumpVersions(tmp, '0.2.0');
    expect(fs.readFileSync(f, 'utf8')).toBe('{\n  "name": "@opencloudcms/cli",\n  "files": ["dist", "bin"],\n  "version": "0.2.0",\n  "dependencies": { "a": "workspace:*" }\n}\n');
  });
  it('accepts a prerelease', () => {
    bumpVersions(tmp, '0.2.0-beta.1');
    expect(versions()).toEqual(Array(8).fill('0.2.0-beta.1'));
  });
  it.each(['0.1.0', '0.0.9', '0.1.0-rc.1'])('refuses %s (not greater than 0.1.0) and changes nothing', (v) => {
    expect(() => bumpVersions(tmp, v)).toThrow('version must be greater than 0.1.0');
    expect(versions()).toEqual(Array(8).fill('0.1.0'));
  });
  it('refuses a non-semver version and changes nothing', () => {
    expect(() => bumpVersions(tmp, 'banana')).toThrow('invalid version: banana');
    expect(() => bumpVersions(tmp, 'v0.2.0')).toThrow('invalid version: v0.2.0');
    expect(versions()).toEqual(Array(8).fill('0.1.0'));
  });
  it('a release beats its own prerelease', () => {
    bumpVersions(tmp, '0.2.0-beta.1');
    bumpVersions(tmp, '0.2.0');
    expect(versions()).toEqual(Array(8).fill('0.2.0'));
  });
});

describe('rotateChangelog', () => {
  it('turns Unreleased into the version and opens a new empty Unreleased', () => {
    expect(rotateChangelog('# Changelog\n\n## Unreleased\n\n- a\n', '0.2.0', '2026-12-06')).toBe(
      '# Changelog\n\n## Unreleased\n\n## 0.2.0 — 2026-12-06\n\n- a\n',
    );
  });
  it('throws without an Unreleased heading', () => {
    expect(() => rotateChangelog('# Changelog\n\n## 0.1.0\n', '0.2.0', '2026-12-06')).toThrow('CHANGELOG.md has no "## Unreleased" heading');
  });
});

describe('changelogSection', () => {
  const text = '# Changelog\n\n## Unreleased\n\n## 0.2.0 — 2026-12-06\n\n### Added\n\n- b\n\n## 0.1.0\n\n- a\n';
  it('returns the body of a dated or undated version section', () => {
    expect(changelogSection(text, '0.2.0')).toBe('### Added\n\n- b\n');
    expect(changelogSection(text, '0.1.0')).toBe('- a\n');
  });
  it('does not match a longer version with the same prefix', () => {
    expect(() => changelogSection('## 0.1.0-beta.1\n\n- x\n', '0.1.0')).toThrow('CHANGELOG.md has no "## 0.1.0" section');
  });
});

describe('nextStepsCommand', () => {
  it('creates an annotated tag (git push --follow-tags skips lightweight tags)', () => {
    expect(nextStepsCommand('0.2.0')).toBe('git commit -am "release: v0.2.0" && git tag -a v0.2.0 -m v0.2.0 && git push --follow-tags');
  });
});
