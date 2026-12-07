import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs helper
import { assertTagMatches, distTagFor, orderTarballs, publishAll } from '../lib/publish.mjs';

const ORDER = ['schema', 'db', 'codegen', 'client', 'oauth2', 'assets', 'core', 'mcp', 'cli'];
const files = (v = '0.2.0') => ORDER.map((n) => `/t/opencloudcms-${n}-${v}.tgz`);

describe('distTagFor', () => {
  it('latest for a release, next for a prerelease', () => {
    expect(distTagFor('0.2.0')).toBe('latest');
    expect(distTagFor('0.2.0-beta.1')).toBe('next');
  });
});

describe('assertTagMatches', () => {
  it('returns the version when the tag matches all packages', () => {
    expect(assertTagMatches('v0.2.0', Array(9).fill('0.2.0'))).toBe('0.2.0');
  });
  it('throws on mismatch', () => {
    const versions = [...Array(8).fill('0.2.0'), '0.1.9'];
    expect(() => assertTagMatches('v0.2.0', versions)).toThrow('tag v0.2.0 does not match package versions 0.2.0, 0.1.9');
    expect(() => assertTagMatches('0.2.0', Array(9).fill('0.2.0'))).toThrow('tag 0.2.0 does not match');
  });
});

describe('orderTarballs', () => {
  it('sorts into publish order', () => {
    expect(orderTarballs([...files()].reverse())).toEqual(files());
  });
  it('throws when one is missing or extra', () => {
    expect(() => orderTarballs(files().slice(1))).toThrow('missing tarball for schema');
    expect(() => orderTarballs([...files(), '/t/other-1.0.0.tgz'])).toThrow('unexpected tarball other-1.0.0.tgz');
  });
});

/** Fake npm: `view` prints the version for already-published names; `publish` fails for names in `failOn`. */
function fakeExec(published: string[], failOn: string[] = [], stderr = '') {
  const calls: string[][] = [];
  const exec = async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    if (args[0] === 'view') {
      const [name, version] = args[1].split(/@(?=[^@]*$)/);
      return published.includes(name) ? { code: 0, stdout: `${version}\n` } : { code: 1, stdout: '' };
    }
    const failed = failOn.some((n) => args[1].includes(`opencloudcms-${n}-`));
    return { code: failed ? 1 : 0, stdout: '', stderr: failed ? stderr : '' };
  };
  return { exec, calls };
}

describe('publishAll', () => {
  it('skips versions already on the registry', async () => {
    const { exec, calls } = fakeExec(['@opencloudcms/schema', '@opencloudcms/db']);
    const r = await publishAll(files(), { provenance: false, exec });
    expect(r.skipped).toEqual(['@opencloudcms/schema@0.2.0', '@opencloudcms/db@0.2.0']);
    expect(r.published).toEqual(ORDER.slice(2).map((n) => `@opencloudcms/${n}@0.2.0`));
    const publishes = calls.filter((c) => c[1] === 'publish');
    expect(publishes.map((c) => c[2])).toEqual(files().slice(2));
    for (const c of publishes) expect(c.slice(3)).toEqual(['--access', 'public', '--tag', 'latest']);
  });
  it('adds --provenance only when asked, and tags prereleases next', async () => {
    const { exec, calls } = fakeExec([]);
    await publishAll(files('0.3.0-rc.1'), { provenance: true, exec });
    for (const c of calls.filter((x) => x[1] === 'publish')) expect(c.slice(3)).toEqual(['--access', 'public', '--tag', 'next', '--provenance']);
  });
  it('stops at the first failed publish: cli is never published', async () => {
    const { exec, calls } = fakeExec([], ['core']);
    await expect(publishAll(files(), { provenance: false, exec })).rejects.toThrow('npm publish failed for @opencloudcms/core@0.2.0');
    expect(calls.some((c) => c[1] === 'publish' && c[2].includes('opencloudcms-cli-'))).toBe(false);
  });
  it('counts "cannot publish over" (stale npm view) as already published', async () => {
    const { exec } = fakeExec([], ['schema'], 'npm error 403 403 Forbidden - PUT https://registry.npmjs.org/@opencloudcms%2fschema - You cannot publish over the previously published versions: 0.2.0.');
    const r = await publishAll(files(), { provenance: false, exec });
    expect(r.skipped).toEqual(['@opencloudcms/schema@0.2.0']);
    expect(r.published).toHaveLength(8);
  });
  it('still fails on any other 403', async () => {
    const { exec } = fakeExec([], ['schema'], 'npm error 403 403 Forbidden - You do not have permission to publish "@opencloudcms/schema".');
    await expect(publishAll(files(), { provenance: false, exec })).rejects.toThrow('npm publish failed for @opencloudcms/schema@0.2.0');
  });
});
