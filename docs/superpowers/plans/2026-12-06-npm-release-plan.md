# npm Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npx @opencloudcms/cli init my-cms` installs the 8 `@opencloudcms/*` packages from npm and yields a working project; releases go out from GitHub Actions on a `v*` tag.

**Architecture:** Small Node ESM scripts under `scripts/` (pure helpers in `scripts/lib/`, unit-tested by vitest) do the version bump, packing/tarball checks and publishing. A new smoke test publishes the packed tarballs to a throwaway Verdaccio and runs the real `npx … init` flow against it. `release.yml` verifies, then publishes the exact tarballs the smoke test used.

**Tech Stack:** pnpm 10 workspaces, TypeScript, vitest 4, Verdaccio (dev dependency), GitHub Actions, npm CLI ≥ 11.5.1 (trusted publishing / OIDC).

**Spec:** `docs/superpowers/specs/2026-12-06-npm-release-design.md`

## Global Constraints

- All 8 packages share one version; the source of truth is `packages/cli/package.json`.
- Packages: `schema`, `db`, `oauth2`, `assets`, `codegen`, `client`, `core`, `cli`.
- Publish order: `schema` → `db`, `codegen`, `client` → `oauth2` → `assets` → `core` → `cli` (cli last).
- `engines.node: ">=22"` on every package (CI: Node 22 and 26 LTS).
- `repository.url`: `git+https://github.com/anhdev97/Open-CMS.git`, `directory: "packages/<name>"`.
- Prerelease version (has `-`) → dist-tag `next`; otherwise `latest`.
- `--provenance` only when `github.event.repository.private == false`.
- Publish only tags whose commit is an ancestor of `origin/main`; publish the tarballs `verify` tested, never rebuild.
- `init --link` and `scripts/smoke-init.mjs` behaviour unchanged; existing CI stays green.
- First release is `0.1.0`: CHANGELOG heading edited by hand in this PR; `release:version` only accepts a greater version.

## Review Focus

- Re-running a failed release where some packages already published → already-published versions are skipped, the rest publish (Task 5 test `skips versions already on the registry`).
- Tag `v0.2.0` while packages say `0.1.9` → publish fails before any `npm publish` (Task 5 test `assertTagMatches throws on mismatch`).
- A tarball whose `exports` points at a file missing from `files` (e.g. `dist/admin/styles/theme.css`) → `checkTarball` reports it (Task 3 test `reports exports targets missing from the tarball`).
- `release:version 0.1.0` when already at `0.1.0`, or `release:version banana` → refused, no file changed (Task 2 tests).
- Prerelease CLI version `0.2.0-beta.1` → `init` writes `^0.2.0-beta.1` for all four `@opencloudcms/*` deps (Task 1 test).

---

### Task 1: `init` is npm-ready (CLI version + pnpm build allowlist)

**Files:**
- Modify: `packages/cli/src/index.ts:111-112` (version), `packages/cli/src/init/templates.ts:5-26` (`packageJson`)
- Create: `packages/cli/src/version.ts`
- Test: `packages/cli/test/init.test.ts`

**Interfaces:**
- Produces: `cliVersion(): string` in `packages/cli/src/version.ts` — reads `version` from `path.join(__dirname, '..', 'package.json')` (works from `src/` under vitest and from `dist/` when installed; `rootDir: src` forbids a TS import of `../package.json`).

- [ ] **Step 1: Write the failing tests** in `init.test.ts`:

```ts
it('cliVersion() is the version in packages/cli/package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  expect(cliVersion()).toBe(pkg.version);
});
it('package.json allows the native builds pnpm 10 blocks by default', async () => {
  const dir = path.join(tmp, 'a');
  await runInit(dir, base);
  expect(JSON.parse(read(dir, 'package.json')).pnpm).toEqual({ onlyBuiltDependencies: ['@nestjs/core', 'argon2', 'esbuild', 'sharp'] });
});
it('uses the CLI version (prerelease too) for every @opencloudcms dependency', async () => {
  const dir = path.join(tmp, 'b');
  await runInit(dir, { ...base, cliVersion: '0.2.0-beta.1' });
  const pkg = JSON.parse(read(dir, 'package.json'));
  for (const n of ['@opencloudcms/core', '@opencloudcms/schema', '@opencloudcms/client']) expect(pkg.dependencies[n]).toBe('^0.2.0-beta.1');
  expect(pkg.devDependencies['@opencloudcms/cli']).toBe('^0.2.0-beta.1');
});
it('--link projects get the same pnpm allowlist', async () => { /* runInit with link: repo root, assert same pnpm field */ });
```

- [ ] **Step 2: Run** `pnpm vitest run packages/cli/test/init.test.ts` — Expected: the 3 new behaviour tests FAIL (`cliVersion` not exported / `pnpm` undefined).
- [ ] **Step 3: Implement** `cliVersion()`; use it in `program.version(cliVersion())`; add `pnpm: { onlyBuiltDependencies: [...] }` (sorted as in the test) to `packageJson()` output for both branches.
- [ ] **Step 4: Run** the same command — Expected: PASS. Then `pnpm --filter @opencloudcms/cli build && node packages/cli/bin/opencloudcms.js --version` prints `0.1.0`.
- [ ] **Step 5: Commit** `feat(cli): read version from package.json, allow native builds in init projects`

### Task 2: Package metadata and `release:version`

**Files:**
- Modify: `packages/*/package.json` (8 files), root `package.json` (script + vitest include), `vitest.config.ts`, `CHANGELOG.md`
- Create: `scripts/lib/packages.mjs`, `scripts/lib/release-version.mjs`, `scripts/release-version.mjs`, `packages/{schema,db,assets,codegen,cli}/README.md`
- Test: `scripts/test/packages.test.ts`, `scripts/test/release-version.test.ts`

**Interfaces:**
- Produces (`scripts/lib/packages.mjs`):
  - `PACKAGES: readonly string[]` — the 8 dir names **in publish order** (Global Constraints).
  - `readPackages(root: string): Array<{ dir: string; path: string; json: object }>`
- Produces (`scripts/lib/release-version.mjs`):
  - `bumpVersions(root: string, version: string): void` — throws `Error('invalid version: <v>')` for non-semver, `Error('version must be greater than <current>')` if not greater; writes only after both checks pass.
  - `rotateChangelog(text: string, version: string, date: string): string` — `## Unreleased` → `## Unreleased\n\n## <version> — <date>`; throws if no `## Unreleased`.
- `scripts/release-version.mjs <version>` calls both (date = today UTC) and prints `git commit -am "release: v<v>" && git tag v<v> && git push --follow-tags`.

- [ ] **Step 1: Write failing tests.** `packages.test.ts` (against the real repo): every package has the same `version`, `license: 'MIT'`, `publishConfig.access: 'public'`, `engines.node: '>=20.9'`, `repository` as in Global Constraints with matching `directory`, `homepage`, `bugs.url`, and a `README.md` file. `release-version.test.ts` (against a temp copy holding 8 minimal `packages/<n>/package.json` at `0.1.0`): `bumpVersions(tmp,'0.2.0')` sets all 8; `'0.1.0'` and `'0.0.9'` throw `version must be greater than 0.1.0` and change nothing; `'banana'` throws `invalid version: banana`; `'0.2.0-beta.1'` accepted; `rotateChangelog` output for a sample and the missing-heading throw.
- [ ] **Step 2: Add** `'scripts/test/**/*.test.ts'` to `vitest.config.ts` `include`. Run `pnpm vitest run scripts/test` — Expected: FAIL.
- [ ] **Step 3: Implement** the two lib modules (compare semver by hand: major.minor.patch, then a version without prerelease beats one with; no new dependency), the CLI wrapper, root script `"release:version": "node scripts/release-version.mjs"`, the metadata on 8 `package.json`, the 5 READMEs (one paragraph + link to root README).
- [ ] **Step 4: Edit `CHANGELOG.md` by hand:** `## Unreleased` → `## Unreleased\n\n## 0.1.0` (date filled when tagging).
- [ ] **Step 5: Run** `pnpm vitest run scripts/test && pnpm build` — Expected: PASS.
- [ ] **Step 6: Commit** `chore: npm metadata for all packages and release:version script`

### Task 3: Pack and tarball checks

**Files:**
- Create: `scripts/lib/pack.mjs`
- Test: `scripts/test/pack.test.ts`

**Interfaces:**
- Consumes: `PACKAGES`, `readPackages` (Task 2).
- Produces:
  - `packAll(root: string, outDir: string): Promise<string[]>` — runs `pnpm pack --pack-destination <outDir>` in each package, returns tarball paths in publish order.
  - `checkTarball(tgz: string): Promise<string[]>` — returns problems (empty = ok): any `workspace:` in the packed `package.json` (`dependencies`, `peerDependencies`, `optionalDependencies`); any path in `main`, `types`, `bin`, and every leaf string of `exports` (skip `./package.json`) that is not in the tarball. Read entries with `tar -tzf` / `tar -xzOf` via `child_process` (no new dependency).

- [ ] **Step 1: Write failing tests** using fixture tarballs built in a temp dir with `tar -czf` (layout `package/...`): clean tarball → `[]`; `dependencies: { '@opencloudcms/db': 'workspace:*' }` → one problem mentioning `workspace:`; `exports['./admin/theme.css'].style` pointing at a missing file → problem `exports target missing: ./dist/admin/styles/theme.css`; missing `bin` file → problem.
- [ ] **Step 2: Run** `pnpm vitest run scripts/test/pack.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `packAll`, `checkTarball`.
- [ ] **Step 4: Run** tests — PASS. Then `pnpm build && node -e "import('./scripts/lib/pack.mjs').then(async m=>{const t=await m.packAll('.', '/tmp/oc-pack');for(const f of t)console.log(f, await m.checkTarball(f))})"` — Expected: 8 tarballs, every problem list `[]`. Fix `files` in any package that fails.
- [ ] **Step 5: Commit** `chore: pack all packages and check tarballs`

### Task 4: `smoke-registry.mjs` — the user flow against Verdaccio

**Files:**
- Create: `scripts/smoke-registry.mjs`, `scripts/verdaccio.yaml`
- Modify: root `package.json` (devDependency `verdaccio`, pinned exact), `pnpm-lock.yaml`, `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: `packAll`, `checkTarball` (Task 3), `cliVersion` behaviour (Task 1).
- Produces: `node scripts/smoke-registry.mjs [--out <dir>]` — exit 0 = pass; with `--out`, the 8 tested tarballs remain in `<dir>`. Env: `TEST_DATABASE_URL` (admin URL, same default as `smoke-init.mjs`).

Behaviour (spec §4.4): build is assumed done; pack to `--out` (or temp) and fail on any `checkTarball` problem; start Verdaccio on a free port with storage in a temp dir (`@opencloudcms/*`: local only, publish allowed without auth; `**`: proxy `https://registry.npmjs.org/`), wait until `GET /-/ping` is 200; `npm publish <tgz> --registry <url>` each in publish order; in a temp dir outside the repo with `npm_config_registry=<url>` run `npx -y @opencloudcms/cli@<version> init app --pm pnpm --db-url <fresh db>`; in `app`: `pnpm opencloudcms migrate:up`, `pnpm build`, `pnpm start` on a free port; assert `GET /admin` 200, first Super Admin setup and login succeed over HTTP (reuse the request sequence from `smoke-init.mjs`; extracting shared helpers into `scripts/lib/smoke-http.mjs` is the builder's call), `GET /` 200; always drop the DB and kill server + Verdaccio. Running with `--pm npm` too is the builder's call.

- [ ] **Step 1: Write** `verdaccio.yaml` and `smoke-registry.mjs`.
- [ ] **Step 2: Run locally** `docker compose up -d && pnpm build && node scripts/smoke-registry.mjs` — Expected: `[smoke-registry] pass`, exit 0. Then temporarily break a package (e.g. remove `dist/admin/styles/theme.css` from core's build output after building) and confirm it fails at the tarball check; restore.
- [ ] **Step 3: Add to `ci.yml`** after the `smoke-init` step: `- run: node scripts/smoke-registry.mjs` with the same `TEST_DATABASE_URL`.
- [ ] **Step 4: Commit** `test: smoke-test npx init against packed tarballs in a local registry`

### Task 5: Publish script, `release.yml`, docs

**Files:**
- Create: `scripts/lib/publish.mjs`, `scripts/publish-tarballs.mjs`, `.github/workflows/release.yml`, `RELEASING.md`
- Modify: `README.md` (Getting started: Node ≥ 20.9, pnpm ≥ 10 or npm; link `RELEASING.md` in the monorepo section)
- Test: `scripts/test/publish.test.ts`

**Interfaces:**
- Consumes: `PACKAGES`, `readPackages` (Task 2).
- Produces (`scripts/lib/publish.mjs`):
  - `distTagFor(version: string): 'latest' | 'next'`
  - `assertTagMatches(tag: string, versions: string[]): string` — returns the version; throws `Error('tag <tag> does not match package versions <list>')`.
  - `orderTarballs(files: string[]): string[]` — sorts `opencloudcms-<name>-<version>.tgz` by `PACKAGES`; throws if any of the 8 is missing or extra.
  - `publishAll(files: string[], opts: { provenance: boolean; exec: (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }> }): Promise<{ published: string[]; skipped: string[] }>` — for each in order: `npm view <name>@<version> version` → if it prints the version, skip; else `npm publish <file> --access public --tag <distTag>` (+ `--provenance`). Non-zero publish → throw (stop; later packages, incl. cli, not published).
- `scripts/publish-tarballs.mjs <dir>`: reads `GITHUB_REF_NAME`, `PROVENANCE` (`'true'`/`'false'`), calls the above with a real `exec`.

- [ ] **Step 1: Write failing tests:** `distTagFor('0.2.0')==='latest'`, `('0.2.0-beta.1')==='next'`; `assertTagMatches('v0.2.0',['0.2.0',…×8])` returns `'0.2.0'`, `'v0.2.0'` vs one `'0.1.9'` throws; `orderTarballs` on shuffled names returns publish order, throws on 7 files; `publishAll` with a fake `exec` where `npm view` returns the version for `schema` and `db` → `skipped` = those two, `published` = the other 6 in order, every publish call has `--access public --tag latest`, `--provenance` present iff `opts.provenance`; fake publish failing on `core` → throws and `cli` never called.
- [ ] **Step 2: Run** `pnpm vitest run scripts/test/publish.test.ts` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Write `release.yml`:** trigger `push: tags: ['v*']`. Job `verify` = `ci.yml` test job steps (fetch-depth 0) preceded by `git fetch origin main && git merge-base --is-ancestor "$GITHUB_SHA" origin/main`, with the smoke step `node scripts/smoke-registry.mjs --out npm-tarballs`, then `actions/upload-artifact@v4` name `npm-tarballs`. Job `publish`: `needs: verify`, `environment: npm-publish`, `permissions: { contents: write, id-token: write }`; `actions/setup-node@v4` (node 22, `registry-url: https://registry.npmjs.org`), `npm install -g npm@^11.5.1`, checkout (for scripts + CHANGELOG), download artifact, `node scripts/publish-tarballs.mjs npm-tarballs` with env `PROVENANCE: ${{ !github.event.repository.private }}` and `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` (empty → OIDC); finally create the GitHub Release with `gh release create "$GITHUB_REF_NAME" --notes "<CHANGELOG section of that version>"` (extract with a small inline node or `awk`).
- [ ] **Step 6: Write `RELEASING.md`:** one-time setup (create npm org `opencloudcms`; GitHub environment `npm-publish`; first release with secret `NPM_TOKEN` — granular, publish-only on `@opencloudcms`, short expiry; push `v0.1.0` after filling its CHANGELOG date; then configure a trusted publisher on each of the 8 packages: repo `anhdev97/Open-CMS`, workflow `release.yml`, environment `npm-publish`; delete the secret and revoke the token); normal release (`pnpm release:version <v>` → review CHANGELOG → commit, tag, push from `main` → watch the workflow); recovering a half-finished release (re-run the workflow: published versions are skipped).
- [ ] **Step 7: Verify** `pnpm vitest run && pnpm build` PASS; `actionlint .github/workflows/*.yml` if available (else YAML parse with `node -e`).
- [ ] **Step 8: Commit** `ci: release workflow publishing tested tarballs to npm on v* tags`
