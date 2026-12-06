import { readFileSync, writeFileSync } from 'node:fs';
import { readPackages } from './packages.mjs';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parse(v) {
  const m = SEMVER.exec(v);
  return m && { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/** Semver precedence: < 0, 0 or > 0. */
export function compareVersions(a, b) {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length; // a release beats its prereleases
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** Sets `version` on all published packages; refuses a non-semver or not-greater version before writing anything. */
export function bumpVersions(root, version) {
  if (!parse(version)) throw new Error(`invalid version: ${version}`);
  const pkgs = readPackages(root);
  const current = pkgs.find((p) => p.dir === 'cli').json.version;
  if (compareVersions(version, current) <= 0) throw new Error(`version must be greater than ${current}`);
  // Text edit of the top-level "version" line only: the package.json files are formatted by hand.
  const edits = pkgs.map((p) => {
    const text = readFileSync(p.path, 'utf8');
    const next = text.replace(/^(  "version":\s*)"[^"]*"/m, `$1"${version}"`);
    if (next === text) throw new Error(`no top-level "version" line in ${p.path}`);
    return [p.path, next];
  });
  for (const [path, text] of edits) writeFileSync(path, text);
}

/** `## Unreleased` becomes `## <version> — <date>` under a new empty `## Unreleased`. */
export function rotateChangelog(text, version, date) {
  if (!/^## Unreleased$/m.test(text)) throw new Error('CHANGELOG.md has no "## Unreleased" heading');
  return text.replace(/^## Unreleased$/m, `## Unreleased\n\n## ${version} — ${date}`);
}

/** Body of the `## <version>` (or `## <version> — <date>`) section: the GitHub Release notes. */
export function changelogSection(text, version) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === `## ${version}` || l.startsWith(`## ${version} `));
  if (start < 0) throw new Error(`CHANGELOG.md has no "## ${version}" section`);
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim() + '\n';
}

/** What to run after release:version. Annotated tag: `git push --follow-tags` does not push lightweight tags. */
export function nextStepsCommand(version) {
  return `git commit -am "release: v${version}" && git tag -a v${version} -m v${version} && git push --follow-tags`;
}
