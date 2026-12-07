import { basename } from 'node:path';
import { PACKAGES } from './packages.mjs';

/** Prereleases go to `next` so `npm install @opencloudcms/cli` keeps getting the last release. */
export function distTagFor(version) {
  return version.includes('-') ? 'next' : 'latest';
}

/** The version a `v<version>` tag releases; throws unless every package has exactly that version. */
export function assertTagMatches(tag, versions) {
  const version = tag.startsWith('v') ? tag.slice(1) : undefined;
  if (!version || versions.some((v) => v !== version))
    throw new Error(`tag ${tag} does not match package versions ${[...new Set(versions)].join(', ')}`);
  return version;
}

const TARBALL = new RegExp(`^opencloudcms-(${PACKAGES.join('|')})-(.+)\\.tgz$`);

function parseTarball(file) {
  const m = TARBALL.exec(basename(file));
  return m && { dir: m[1], name: `@opencloudcms/${m[1]}`, version: m[2], file };
}

/** Exactly the 9 `pnpm pack` tarballs, in publish order. */
export function orderTarballs(files) {
  const byDir = new Map();
  for (const f of files) {
    const t = parseTarball(f);
    if (!t) throw new Error(`unexpected tarball ${basename(f)}`);
    byDir.set(t.dir, f);
  }
  return PACKAGES.map((dir) => {
    if (!byDir.has(dir)) throw new Error(`missing tarball for ${dir}`);
    return byDir.get(dir);
  });
}

/**
 * Publishes the tarballs in order. A version already on the registry is skipped (re-running a half-finished release);
 * the first failed publish stops the run, so later packages (cli last) never point at a missing one.
 */
export async function publishAll(files, { provenance, exec }) {
  const published = [];
  const skipped = [];
  for (const file of orderTarballs(files)) {
    const { name, version } = parseTarball(file);
    const spec = `${name}@${version}`;
    const view = await exec('npm', ['view', spec, 'version']);
    if (view.code === 0 && view.stdout.trim() === version) {
      skipped.push(spec);
      continue;
    }
    const args = ['publish', file, '--access', 'public', '--tag', distTagFor(version)];
    if (provenance) args.push('--provenance');
    const r = await exec('npm', args);
    if (r.code !== 0 && /cannot publish over the previously published versions?/i.test(r.stderr ?? '')) {
      skipped.push(spec); // `npm view` answered from a stale cache: the version is already there
      continue;
    }
    if (r.code !== 0) throw new Error(`npm publish failed for ${spec}`);
    published.push(spec);
  }
  return { published, skipped };
}
