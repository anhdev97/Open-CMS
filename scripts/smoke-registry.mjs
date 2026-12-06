#!/usr/bin/env node
// Smoke test of the user flow from npm (npm release spec §4.4): pack the 9 published packages (after `pnpm build`),
// check each tarball, publish them to a throwaway Verdaccio (@opencloudcms/* local only, everything else proxied to
// registry.npmjs.org), then — outside the repo, against that registry — `npx @opencloudcms/cli@<version> init`,
// migrate, build, start in production, and check the site, the admin, first Super Admin setup and the login chain
// (argon2 must work). `--pm pnpm|npm` (default pnpm) picks the installer `init` uses. With `--out <dir>` the tested
// tarballs are kept in <dir> (the release publishes them); only .tgz files in <dir> are ever deleted.
// Exit code 0 = pass, 1 = fail.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTarball, clearTarballs, packAll, parseOutArg } from './lib/pack.mjs';
import { distTagFor } from './lib/publish.mjs';
import { CookieJar, freePort, nextBuild } from './lib/smoke.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(join(repo, 'packages/cli/package.json'), 'utf8')).version;
const { Client } = createRequire(join(repo, 'packages/db/package.json'))('pg');

const keepDir = parseOutArg(process.argv, process.cwd());
const pmArg = process.argv.indexOf('--pm');
const pm = pmArg > 0 ? process.argv[pmArg + 1] : 'pnpm';
if (!['pnpm', 'npm'].includes(pm)) throw new Error(`--pm must be pnpm or npm, got ${pm}`);

const adminUrl = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres');
const dbName = `oc_registry_${randomBytes(4).toString('hex')}`;
const dbUrl = new URL(adminUrl);
dbUrl.pathname = `/${dbName}`;

let step = 0;
const log = (msg) => console.log(`[smoke-registry] ${msg}`);
const ok = (msg) => console.log(`[smoke-registry] step ${++step} ok: ${msg}`);
function assert(cond, msg) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
}
function run(cmd, args, opts = {}) {
  log(`$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with ${r.status ?? r.signal}`);
}
async function withAdminDb(fn) {
  const c = new Client({ connectionString: adminUrl.toString() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Child processes started in their own group, so the whole tree can be stopped. */
const children = [];
function startDetached(cmd, args, opts) {
  const child = spawn(cmd, args, { ...opts, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.output = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (child.output += d));
  children.push(child);
  return child;
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return;
  const exited = new Promise((r) => child.once('exit', r));
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {}
  const timer = setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  }, 5000);
  await exited;
  clearTimeout(timer);
}
async function waitFor(what, child, probe, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`${what} exited during startup:\n${child.output}`);
    try {
      if (await probe()) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`${what} not ready within ${ms / 1000} s:\n${child.output}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

let tmp;
let server;
let failed = false;

async function main() {
  tmp = mkdtempSync(join(tmpdir(), 'opencloudcms-registry-'));

  // 1. pack + check the tarballs
  const outDir = keepDir ?? join(tmp, 'tarballs');
  clearTarballs(outDir);
  const tarballs = await packAll(repo, outDir);
  for (const t of tarballs) {
    const problems = await checkTarball(t);
    assert(problems.length === 0, `${basename(t)}: ${problems.join('; ')}`);
  }
  ok(`packed and checked ${tarballs.length} tarballs (${version}) into ${outDir}`);

  // 2. throwaway registry; a user created through the registry API gives the token npm publish needs
  const regPort = await freePort();
  const registry = `http://127.0.0.1:${regPort}/`;
  const regDir = join(tmp, 'verdaccio');
  mkdirSync(regDir);
  writeFileSync(
    join(regDir, 'config.yaml'),
    [
      `storage: ${join(regDir, 'storage')}`,
      'auth:',
      `  htpasswd: { file: ${join(regDir, 'htpasswd')}, max_users: 1 }`,
      'uplinks:',
      '  npmjs: { url: https://registry.npmjs.org/, timeout: 60s }',
      'packages:',
      "  '@opencloudcms/*': { access: $all, publish: $authenticated }",
      "  '**': { access: $all, proxy: npmjs }",
      'log: { type: stdout, format: pretty, level: warn }',
      '',
    ].join('\n'),
  );
  const verdaccio = startDetached(join(repo, 'node_modules/.bin/verdaccio'), ['--config', join(regDir, 'config.yaml'), '--listen', `127.0.0.1:${regPort}`], {
    cwd: regDir,
  });
  await waitFor('verdaccio', verdaccio, async () => (await fetch(`${registry}-/ping`)).ok, 30_000);
  const user = await fetch(`${registry}-/user/org.couchdb.user:smoke`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'smoke', password: 'smoke-registry-password' }),
  });
  const userBody = await user.text();
  assert(user.status === 201, `verdaccio user -> ${user.status} ${userBody}`);
  const { token } = JSON.parse(userBody);
  assert(token, 'verdaccio user: no token');
  const npmrc = join(tmp, '.npmrc');
  writeFileSync(npmrc, `registry=${registry}\n//127.0.0.1:${regPort}/:_authToken=${token}\n`);
  // Isolated npm config and cache: npx must not reuse a cached @opencloudcms/cli from an earlier run.
  const globalrc = join(tmp, 'global-npmrc');
  writeFileSync(globalrc, '');
  const npmEnv = {
    ...process.env,
    npm_config_userconfig: npmrc,
    npm_config_globalconfig: globalrc,
    npm_config_registry: registry,
    npm_config_cache: join(tmp, 'npm-cache'),
  };
  for (const k of ['NODE_AUTH_TOKEN', 'NPM_TOKEN', 'npm_config_user_agent']) delete npmEnv[k];
  ok(`verdaccio on ${registry}`);

  for (const t of tarballs) run('npm', ['publish', t, '--registry', registry, '--access', 'public', '--tag', distTagFor(version), '--loglevel', 'warn'], { env: npmEnv, cwd: tmp });
  ok('published the tarballs to verdaccio');

  // 3. the user flow: npx init (installs with pnpm), outside the repo
  await withAdminDb((c) => c.query(`CREATE DATABASE "${dbName}"`));
  const port = await freePort();
  const app = join(tmp, 'app');
  run('npx', ['-y', `@opencloudcms/cli@${version}`, 'init', 'app', '--pm', pm, '--db-url', dbUrl.toString(), '--port', String(port), '--yes', '--mcp'], {
    cwd: tmp,
    env: npmEnv,
  });
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  assert(pkg.dependencies['@opencloudcms/core'] === `^${version}`, `init wrote @opencloudcms/core ${pkg.dependencies['@opencloudcms/core']}`);
  assert(pkg.dependencies['@opencloudcms/mcp'] === `^${version}`, `init --mcp wrote @opencloudcms/mcp ${pkg.dependencies['@opencloudcms/mcp']}`);
  ok(`npx @opencloudcms/cli@${version} init app --yes --mcp (installed with ${pm})`);

  const env = { ...npmEnv, PORT: String(port) };
  for (const k of ['NODE_ENV', 'OPENCLOUDCMS_PUBLIC_URL', 'DATABASE_URL']) delete env[k];
  const cli = join(app, 'node_modules/@opencloudcms/cli/bin/opencloudcms.js');
  run('node', [cli, 'migrate:up'], { cwd: app, env });
  run('node', [join(app, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.server.json'], { cwd: app, env });
  nextBuild(app, env, log);
  ok('migrate:up, project build (tsc + next build)');

  // 4. production server: site, admin, setup, login
  const publicUrl = `http://localhost:${port}`;
  server = startDetached('node', ['dist/src/main.js'], { cwd: app, env: { ...env, NODE_ENV: 'production', OPENCLOUDCMS_PUBLIC_URL: publicUrl } });
  await waitFor('server', server, async () => (await fetch(`${publicUrl}/api/auth/me`)).status === 409, 60_000);
  ok(`server listening on port ${port}`);

  const jar = new CookieJar();
  const send = (href, init = {}) => jar.fetch(new URL(href, publicUrl).href, init);
  const post = (path, body) => send(path, { method: 'POST', headers: { 'content-type': 'application/json', origin: publicUrl }, body: JSON.stringify(body) });
  const redirect = (res, what) => {
    assert(res.status >= 300 && res.status < 400 && res.headers.get('location'), `${what}: expected redirect, got ${res.status}`);
    return new URL(res.headers.get('location'), publicUrl);
  };

  const site = await send('/');
  assert(site.status === 200, `GET / -> ${site.status}`);
  const adminPage = await send('/admin');
  assert(adminPage.status === 200, `GET /admin -> ${adminPage.status}`);
  ok('GET / -> 200, GET /admin -> 200');

  const email = 'admin@example.com';
  const pw = 'smoke-registry-password-1';
  const setup = await post('/api/auth/setup', { email, name: 'Smoke Admin', password: pw });
  assert(setup.status === 201, `POST /api/auth/setup -> ${setup.status} ${await setup.text()}`);
  ok('POST /api/auth/setup -> 201 (password hashed with argon2)');

  const toProvider = redirect(await send('/api/auth/login'), '/api/auth/login');
  const interaction = redirect(await send(toProvider.href), toProvider.pathname);
  const uid = interaction.searchParams.get('uid');
  assert(interaction.pathname === '/admin/login' && uid, `unexpected interaction redirect ${interaction.href}`);
  const res = await post(`/oauth2/interaction/${uid}/login`, { email, password: pw });
  const body = await res.json();
  assert(res.status === 200 && body.redirectTo, `interaction login -> ${res.status} ${JSON.stringify(body)}`);
  let next = new URL(body.redirectTo, publicUrl);
  for (let hop = 0; next.pathname !== '/api/auth/callback'; hop++) {
    assert(hop < 10 && next.pathname.startsWith('/oauth2/'), `unexpected redirect ${next.href}`);
    next = redirect(await send(next.href), next.pathname);
  }
  assert((await send(next.href)).status === 302 && jar.has('oc_session'), 'callback did not set oc_session');
  const me = await send('/api/auth/me');
  assert(me.status === 200, `GET /api/auth/me after login -> ${me.status}`);
  ok('login chain complete; GET /api/auth/me -> 200');
}

let cleaning;
async function cleanup() {
  cleaning ??= (async () => {
    for (const c of children) await stop(c).catch((e) => console.error('[smoke-registry] could not stop a process:', e));
    await withAdminDb((c) => c.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)).catch((e) =>
      console.error('[smoke-registry] could not drop database:', e),
    );
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  })();
  return cleaning;
}
// Ctrl-C / CI cancel: the children run in their own process groups, so stop them and drop the DB before exiting.
for (const sig of ['SIGINT', 'SIGTERM'])
  process.once(sig, () => {
    console.error(`[smoke-registry] ${sig}: cleaning up`);
    cleanup().finally(() => process.exit(130));
  });

try {
  await main();
  log('pass');
} catch (err) {
  failed = true;
  console.error(`[smoke-registry] FAIL at step ${step + 1}: ${err instanceof Error ? err.stack : err}`);
  if (server?.output) console.error(`[smoke-registry] server output:\n${server.output}`);
} finally {
  await cleanup();
}
process.exit(failed ? 1 : 0);
