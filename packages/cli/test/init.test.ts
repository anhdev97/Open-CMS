import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ts from 'typescript';
import { isComposedIndexWired, printComposedIndex, printThemeFile } from '@opencloudcms/codegen';
import { resolveConfig, validateTheme } from '@opencloudcms/schema';
import { runInit } from '../src/init';
import { dbNameFor, packageNameFor } from '../src/init/names';
import { agentsMd, defaultTheme } from '../src/init/templates';
import { cliVersion } from '../src/version';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opencloudcms-init-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const base = { cliVersion: '0.1.0', install: false };
const read = (dir: string, f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
const envOf = (dir: string, f = '.env') =>
  Object.fromEntries(
    read(dir, f)
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );

describe('names', () => {
  it('packageNameFor', () => {
    expect(packageNameFor('/x/My Shop')).toBe('my-shop');
    expect(packageNameFor('/x/shop-2026')).toBe('shop-2026');
    expect(packageNameFor('/x/@@@')).toBe('opencloudcms-project');
    expect(packageNameFor('/x/.hidden_app')).toBe('hidden_app');
    expect(packageNameFor('/x/_x')).toBe('x');
  });
  it('dbNameFor', () => {
    expect(dbNameFor('/x/My Shop')).toBe('my_shop');
    expect(dbNameFor('/x/2026shop')).toBe('db_2026shop');
    expect(dbNameFor('/x/---')).toBe('opencloudcms');
    expect(dbNameFor('/x/' + 'a'.repeat(80))).toHaveLength(63);
  });
});

describe('runInit', () => {
  it('writes exactly the files of the spec', async () => {
    const dir = path.join(tmp, 'My Shop');
    const r = await runInit(dir, base);
    expect(r.installed).toBe(false);
    const all: string[] = [];
    const walk = (d: string) =>
      fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : all.push(path.relative(dir, path.join(d, e.name)))));
    walk(dir);
    const expected = [
      'app/(admin)/admin/AdminWithBlocks.tsx',
      'app/(admin)/admin/[[...slug]]/page.tsx',
      'app/(admin)/layout.tsx',
      'app/(site)/%5F_opencloudcms/preview/exit/route.ts',
      'app/(site)/%5F_opencloudcms/preview/route.ts',
      'app/(site)/[[...path]]/page.tsx',
      'app/(site)/layout.tsx',
      'app/(site)/messages.ts',
      'app/globals.css',
      'app/providers.tsx',
      '.env',
      '.env.example',
      '.gitignore',
      'AGENTS.md',
      'README.md',
      'docker-compose.yml',
      'migrations/_snapshot.json',
      'next-env.d.ts',
      'next.config.ts',
      'opencloudcms.config.ts',
      'package.json',
      'postcss.config.mjs',
      'src/app.module.ts',
      'src/blocks/composed.ts',
      'src/blocks/example/example.block.tsx',
      'src/blocks/index.ts',
      'src/content-groups.ts',
      'src/content-types/.gitkeep',
      'src/extensions/index.ts',
      'src/generated/client.ts',
      'src/generated/index.ts',
      'src/generated/registry.ts',
      'src/generated/tables.ts',
      'src/generated/types.ts',
      'src/generated/validators.ts',
      'src/locales.ts',
      'src/main.ts',
      'src/root.ts',
      'src/theme.ts',
      'tsconfig.json',
      'tsconfig.server.json',
    ];
    expected.sort();
    expect(all.sort()).toEqual(expected);
    expect(r.files).toEqual(expected);
  });

  it('names the package and database from the directory', async () => {
    const a = path.join(tmp, 'My Shop');
    await runInit(a, base);
    expect(JSON.parse(read(a, 'package.json')).name).toBe('my-shop');
    expect(envOf(a).DATABASE_URL).toBe('postgres://postgres:postgres@localhost:5432/my_shop');
    expect(read(a, 'docker-compose.yml')).toContain('POSTGRES_DB: my_shop');
    const b = path.join(tmp, 'shop-2026');
    await runInit(b, base);
    expect(JSON.parse(read(b, 'package.json')).name).toBe('shop-2026');
    const c = path.join(tmp, '2026shop');
    await runInit(c, base);
    expect(envOf(c).DATABASE_URL).toMatch(/\/db_2026shop$/);
  });

  it('honours --db-url and --port', async () => {
    const dir = path.join(tmp, 'p');
    await runInit(dir, { ...base, dbUrl: 'postgres://u:p@h/d', port: 4100 });
    expect(envOf(dir)).toMatchObject({ DATABASE_URL: 'postgres://u:p@h/d', PORT: '4100' });
  });

  it('generates a random 32-byte secret, and leaves .env.example empty', async () => {
    const a = path.join(tmp, 'a');
    const b = path.join(tmp, 'b');
    await runInit(a, base);
    await runInit(b, base);
    const sa = envOf(a).OPENCLOUDCMS_SECRET;
    expect(Buffer.from(sa, 'base64url')).toHaveLength(32);
    expect(sa).not.toBe(envOf(b).OPENCLOUDCMS_SECRET);
    expect(envOf(a, '.env.example').OPENCLOUDCMS_SECRET).toBe('');
    expect(read(a, '.gitignore')).toContain('.env');
    expect(read(a, '.gitignore').split('\n')).toContain('.mcp.json');
  });

  it('uses semver ranges without --link', async () => {
    const dir = path.join(tmp, 'a');
    await runInit(dir, { ...base, cliVersion: '1.2.3' });
    const pkg = JSON.parse(read(dir, 'package.json'));
    expect(pkg.dependencies['@opencloudcms/core']).toBe('^1.2.3');
    expect(pkg.dependencies['@opencloudcms/client']).toBe('^1.2.3');
    expect(pkg.dependencies['@nestjs/core']).toBe('^11.0.0');
    expect(pkg.devDependencies['@opencloudcms/cli']).toBe('^1.2.3');
    expect(pkg.devDependencies['@types/node']).toBe('^22.0.0');
    expect(read(dir, 'README.md')).toContain('Install with dev dependencies');
    expect(pkg.dependencies).toMatchObject({ next: '^16.4.6', react: '^19.3.1', 'react-dom': '^19.3.1', 'cross-env': '^10.1.0' });
    expect(pkg.devDependencies).toMatchObject({
      tailwindcss: '^4.3.3',
      '@tailwindcss/postcss': '^4.3.3',
      postcss: '^8.5.30',
      '@types/react': '^19.3.0',
      '@types/react-dom': '^19.3.0',
    });
    expect(pkg.scripts).toEqual({
      dev: 'opencloudcms migrate:up && tsx --tsconfig tsconfig.server.json src/main.ts',
      build: 'tsc -p tsconfig.server.json && next build',
      start: 'cross-env NODE_ENV=production opencloudcms migrate:up && cross-env NODE_ENV=production node dist/src/main.js',
      typecheck: 'tsc -p tsconfig.server.json --noEmit',
      'typecheck:next': 'next typegen && tsc -p tsconfig.json --noEmit',
      opencloudcms: 'opencloudcms',
    });
    const readme = read(dir, 'README.md');
    expect(readme).toContain('web: { enabled: false }');
    expect(readme).toContain('.next/cache');
  });

  it('scaffolds the Next app and the two tsconfigs', async () => {
    const dir = path.join(tmp, 'My Shop');
    await runInit(dir, base);
    const server = JSON.parse(read(dir, 'tsconfig.server.json'));
    expect(server.compilerOptions.experimentalDecorators).toBe(true);
    expect(server.include).toEqual(['src', 'opencloudcms.config.ts']);
    const next = JSON.parse(read(dir, 'tsconfig.json'));
    expect(next.compilerOptions.jsx).toBe('react-jsx');
    expect(next.compilerOptions.moduleResolution).toBe('bundler');
    expect(next.compilerOptions.plugins).toEqual([{ name: 'next' }]);
    expect(read(dir, '.gitignore')).toContain('.next/');
    expect(read(dir, 'app/(admin)/layout.tsx')).toContain("from '@opencloudcms/core/admin/layout'");
    expect(read(dir, 'app/(admin)/admin/AdminWithBlocks.tsx')).toContain("from '@opencloudcms/core/admin'");
    expect(read(dir, 'app/(site)/layout.tsx')).toContain("title: 'my-shop'");
    expect(fs.existsSync(path.join(dir, 'app/(site)/page.tsx'))).toBe(false);
    expect(read(dir, 'app/(site)/[[...path]]/page.tsx')).toContain("siteName: 'my-shop'");
    expect(read(dir, 'app/globals.css')).toContain('@opencloudcms/core/admin/theme.css');
    expect(read(dir, 'postcss.config.mjs')).toContain('@tailwindcss/postcss');
    const cfg = read(dir, 'next.config.ts');
    expect(cfg).not.toContain('turbopack');
    expect(cfg).not.toContain('outputFileTracingRoot');
  });

  it('scaffolds locales, content groups and the website messages', async () => {
    const dir = path.join(tmp, 'My Shop');
    await runInit(dir, base);
    const locales = read(dir, 'src/locales.ts');
    expect(locales).toContain("import { defineLocales } from '@opencloudcms/schema';");
    expect(locales).toContain("defaultLocale: 'en-US'");
    expect(locales).toContain("locales: ['en-US']");
    const groups = read(dir, 'src/content-groups.ts');
    expect(groups).toContain("import { defineContentGroups } from '@opencloudcms/schema';");
    expect(groups).toMatch(/export default defineContentGroups\(\[\s*\]\);/);
    const cfg = read(dir, 'opencloudcms.config.ts');
    expect(cfg).toContain("from '@opencloudcms/schema'");
    expect(cfg).toContain("import locales from './src/locales';");
    expect(cfg).toContain('...locales');
    expect(cfg).not.toContain('defaultLocale:');
    const mod = read(dir, 'src/app.module.ts');
    expect(mod).toContain("import { OpenCloudCmsModule } from '@opencloudcms/core';");
    expect(mod).toContain('OpenCloudCmsModule.forRoot({');
    expect(mod).toContain("import contentGroups from './content-groups';");
    expect(mod).toMatch(/\n\s+contentGroups,\n/);
    // @opencloudcms/core resolves to a Nest-free module under react-server; externalizing it would also
    // externalize @opencloudcms/core/admin (client components) and break the admin build.
    const next = read(dir, 'next.config.ts');
    expect(next).not.toContain('serverExternalPackages');
    expect(next).toContain('@opencloudcms/core/admin');
    const messages = read(dir, 'app/(site)/messages.ts');
    expect(messages).toContain("import { defineMessages } from '@opencloudcms/core';");
    expect(messages).toContain("'en-US': {");
    expect(messages).toContain("'vi-VN': {");
    expect(messages).not.toMatch(/tagline|openAdmin/); // the welcome page has its own strings
    expect(read(dir, 'app/(site)/layout.tsx')).toContain('lang={locales.defaultLocale}');
    // Brand theme: one palette, printed exactly as the admin Page builder > Theme writes it; ThemeStyle in the site layout.
    const theme = read(dir, 'src/theme.ts');
    expect(theme).toBe(printThemeFile(defaultTheme()));
    expect(validateTheme(defaultTheme())).toEqual([]);
    expect(Object.keys(defaultTheme().palettes)).toHaveLength(1);
    const layout = read(dir, 'app/(site)/layout.tsx');
    expect(layout).toContain("import { ThemeStyle } from '@opencloudcms/core/blocks';");
    expect(layout).toContain("import theme from '@/theme';");
    expect(layout).toMatch(/<head>\s*<ThemeStyle theme=\{theme\} \/>\s*<\/head>/);
    expect(layout).toContain('bg-(--ocms-color-surface) text-(--ocms-color-ink)');
    expect(read(dir, 'README.md')).toContain('src/theme.ts');
    for (const f of ['src/locales.ts', 'src/theme.ts', 'app/(site)/layout.tsx', 'src/content-groups.ts', 'app/(site)/messages.ts', 'opencloudcms.config.ts', 'src/app.module.ts']) {
      const out = ts.transpileModule(read(dir, f), { reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.ReactJSX } });
      expect(out.diagnostics ?? [], f).toEqual([]);
    }
  });

  it('wires the page builder: blocks, catch-all renderer, preview routes, admin blocks, server JSX, Tailwind sources', async () => {
    const dir = path.join(tmp, 'My Shop');
    await runInit(dir, base);

    const blocks = read(dir, 'src/blocks/index.ts');
    expect(blocks).toContain("import { coreBlocks, defineBlocks } from '@opencloudcms/core/blocks';");
    expect(blocks).toContain("import { composedBlocks } from './composed';");
    expect(blocks).toContain('export default defineBlocks([...coreBlocks, ...composedBlocks]);');
    expect(blocks).toContain("// import Example from './example/example.block';");
    expect(blocks).toContain('defineBlocks([...coreBlocks, ...composedBlocks, Example])');
    // The managed index is byte-identical to what the Block Builder prints for no blocks.
    expect(read(dir, 'src/blocks/composed.ts')).toBe(printComposedIndex([]));
    expect(read(dir, 'src/blocks/composed.ts')).toContain('export const composedBlocks = [];');
    // The builder's "wired" check sees the generated index.
    expect(isComposedIndexWired(resolveConfig({ database: { url: 'postgres://x' } } as any, dir))).toBe(true);
    const example = read(dir, 'src/blocks/example/example.block.tsx');
    expect(example).toContain("import { b, defineBlock } from '@opencloudcms/core/blocks';");
    expect(example).toContain('export default defineBlock({');
    expect(example).toContain("name: 'Example',");
    expect(example).toMatch(/^\/\/ /m);
    expect(example).not.toMatch(/import ['"][^'"]+\.css['"]/);

    const page = read(dir, 'app/(site)/[[...path]]/page.tsx');
    expect(page).toContain("import { createCmsPage } from '@opencloudcms/core/blocks/next';");
    expect(page).toContain("import blocks from '@/blocks';");
    expect(page).toContain("const cms = createCmsPage({ blocks, siteName: 'my-shop' });");
    expect(page).toContain("export const dynamic = 'force-dynamic';");
    expect(page).toContain('export default cms.Page;');
    expect(page).toContain('export const generateMetadata = cms.generateMetadata;');

    const preview = read(dir, 'app/(site)/%5F_opencloudcms/preview/route.ts');
    expect(preview).toContain("import { createPreviewRoute } from '@opencloudcms/core/blocks/next';");
    expect(preview).toContain("export const dynamic = 'force-dynamic';");
    expect(preview).toContain('export const { GET } = createPreviewRoute();');
    const exit = read(dir, 'app/(site)/%5F_opencloudcms/preview/exit/route.ts');
    expect(exit).toContain("import { createPreviewExitRoute } from '@opencloudcms/core/blocks/next';");
    expect(exit).toContain("export const dynamic = 'force-dynamic';");
    expect(exit).toContain('export const { GET } = createPreviewExitRoute();');

    const wrapper = read(dir, 'app/(admin)/admin/AdminWithBlocks.tsx');
    expect(wrapper.split('\n')[0]).toBe("'use client';");
    expect(wrapper).toContain("import AdminApp from '@opencloudcms/core/admin';");
    expect(wrapper).toContain("import blocks from '@/blocks';");
    expect(wrapper).toContain('return <AdminApp blocks={blocks} />;');
    const adminPage = read(dir, 'app/(admin)/admin/[[...slug]]/page.tsx');
    expect(adminPage).toContain("export { default } from '../AdminWithBlocks';");
    expect(adminPage).not.toContain('use client');

    const mod = read(dir, 'src/app.module.ts');
    expect(mod).toContain("import { blockManifest } from '@opencloudcms/core/blocks';");
    expect(mod).toContain("import blocks from './blocks';");
    expect(mod).toContain('pages: { blocks: blockManifest(blocks) },');

    const server = JSON.parse(read(dir, 'tsconfig.server.json'));
    expect(server.compilerOptions.jsx).toBe('react-jsx');
    expect(server.include).toEqual(['src', 'opencloudcms.config.ts']);

    const css = read(dir, 'app/globals.css');
    expect(css).toContain('@source "../node_modules/@opencloudcms/core/dist/admin";');
    expect(css).toContain('@source "../node_modules/@opencloudcms/core/dist/blocks";');
    expect(css).toContain('@source "../src/blocks";');

    const readme = read(dir, 'README.md');
    expect(readme).toContain('src/blocks');
    expect(readme).toContain('/admin/pages');
    expect(readme).toContain('/admin/settings/blocks');
    expect(readme).toContain('src/blocks/composed.ts');

    for (const f of [
      'src/blocks/index.ts',
      'src/blocks/composed.ts',
      'src/blocks/example/example.block.tsx',
      'app/(site)/[[...path]]/page.tsx',
      'app/(site)/%5F_opencloudcms/preview/route.ts',
      'app/(site)/%5F_opencloudcms/preview/exit/route.ts',
      'app/(admin)/admin/AdminWithBlocks.tsx',
      'app/(admin)/admin/[[...slug]]/page.tsx',
      'src/app.module.ts',
    ]) {
      const out = ts.transpileModule(read(dir, f), { fileName: f, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.ReactJSX } });
      expect(out.diagnostics ?? [], f).toEqual([]);
    }
  });

  it('wires the storefront SDK: @/ alias, providers, server tsconfig excludes the browser action files', async () => {
    const dir = path.join(tmp, 'My Shop');
    await runInit(dir, base);
    const next = JSON.parse(read(dir, 'tsconfig.json'));
    expect(next.compilerOptions.paths).toEqual({ '@/*': ['./src/*'] });
    const providers = read(dir, 'app/providers.tsx');
    expect(providers.split('\n')[0]).toBe("'use client';");
    expect(providers).toContain("import { OpenCloudCmsProvider } from '@opencloudcms/client';");
    expect(providers).toContain('<OpenCloudCmsProvider signInPath="/account/login">');
    const layout = read(dir, 'app/(site)/layout.tsx');
    expect(layout).toContain("import Providers from '../providers';");
    expect(layout).toMatch(/<body[^>]*>\s*<Providers>\{children\}<\/Providers>\s*<\/body>/);
    expect(layout).toContain("import locales from '@/locales';");
    const server = JSON.parse(read(dir, 'tsconfig.server.json'));
    expect(server.exclude).toEqual(['src/actions/*.client.ts', 'src/actions/client.ts']);
    // No Next-compiled file reaches into src/ with a relative path.
    for (const f of fs.readdirSync(path.join(dir, 'app'), { recursive: true }) as string[]) {
      if (!/\.tsx?$/.test(f)) continue;
      expect(read(dir, path.join('app', f)), f).not.toMatch(/from '(\.\.\/)+src\//);
    }
    const out = ts.transpileModule(providers, { fileName: 'providers.tsx', reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.ReactJSX } });
    expect(out.diagnostics ?? []).toEqual([]);
  });

  it('links internal packages and core-owned dependencies with --link', async () => {
    const repo = path.join(tmp, 'repo');
    const core = path.join(repo, 'packages', 'core', 'node_modules');
    const store = path.join(tmp, 'store');
    for (const n of ['@nestjs/common', '@nestjs/core', '@nestjs/platform-express', 'reflect-metadata', 'rxjs', 'kysely', 'next', 'react', 'react-dom']) {
      fs.mkdirSync(path.join(store, n), { recursive: true });
      fs.mkdirSync(path.dirname(path.join(core, n)), { recursive: true });
      fs.symlinkSync(path.join(store, n), path.join(core, n));
    }
    const dir = path.join(tmp, 'a');
    await runInit(dir, { ...base, link: repo });
    const pkg = JSON.parse(read(dir, 'package.json'));
    expect(pkg.dependencies['@opencloudcms/core']).toBe(`link:${repo}/packages/core`);
    expect(pkg.dependencies['@opencloudcms/schema']).toBe(`link:${repo}/packages/schema`);
    expect(pkg.dependencies['@opencloudcms/client']).toBe(`link:${repo}/packages/client`);
    expect(pkg.devDependencies['@opencloudcms/cli']).toBe(`link:${repo}/packages/cli`);
    expect(pkg.devDependencies['@types/node']).toBe('^22.0.0');
    expect(pkg.dependencies['@nestjs/core']).toBe(`link:${fs.realpathSync(path.join(store, '@nestjs/core'))}`);
    expect(pkg.dependencies.rxjs).toBe(`link:${fs.realpathSync(path.join(store, 'rxjs'))}`);
    for (const n of ['next', 'react', 'react-dom']) {
      expect(pkg.dependencies[n]).toBe(`link:${fs.realpathSync(path.join(store, n))}`);
    }
    const cfg = read(dir, 'next.config.ts');
    expect(cfg).toContain(`turbopack: { root: ${JSON.stringify(tmp)} }`);
    expect(cfg).toContain(`outputFileTracingRoot: ${JSON.stringify(tmp)}`);
  });

  it('falls back to ranges for core-owned deps when the link path is not a checkout', async () => {
    const dir = path.join(tmp, 'a');
    await runInit(dir, { ...base, link: '/x' });
    const pkg = JSON.parse(read(dir, 'package.json'));
    expect(pkg.dependencies['@opencloudcms/core']).toBe('link:/x/packages/core');
    expect(pkg.dependencies['@nestjs/core']).toBe('^11.0.0');
  });

  it('refuses a non-empty directory and leaves it untouched', async () => {
    const dir = path.join(tmp, 'busy');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');
    await expect(runInit(dir, base)).rejects.toThrow(`Directory ${dir} is not empty`);
    expect(fs.readdirSync(dir)).toEqual(['keep.txt']);
  });

  it('accepts an existing empty directory', async () => {
    const dir = path.join(tmp, 'empty');
    fs.mkdirSync(dir);
    await runInit(dir, base);
    expect(fs.existsSync(path.join(dir, 'package.json'))).toBe(true);
  });

  it('picks the package manager from the option, then the user agent, then pnpm', async () => {
    const calls: string[][] = [];
    const spawn = async (cmd: string, args: string[], cwd: string) => (calls.push([cmd, ...args, cwd]), 0);
    const run = (n: string, o: object) => runInit(path.join(tmp, n), { cliVersion: '0.1.0', spawn, ...o });
    expect((await run('a', { userAgent: 'npm/10 node/22' })).pm).toBe('npm');
    expect((await run('b', { userAgent: 'npm/10', pm: 'yarn' })).pm).toBe('yarn');
    expect((await run('c', { userAgent: 'bun/1' })).pm).toBe('pnpm');
    expect(calls[0]).toEqual(['npm', 'install', path.join(tmp, 'a')]);
    expect((await run('d', {})).installed).toBe(true);
  });

  it('keeps the files and throws a rerun hint when install fails', async () => {
    const dir = path.join(tmp, 'a');
    await expect(runInit(dir, { cliVersion: '0.1.0', pm: 'pnpm', spawn: async () => 1 })).rejects.toThrow(/pnpm install/);
    expect(fs.existsSync(path.join(dir, 'package.json'))).toBe(true);
  });

  it('main.ts follows the host wiring', async () => {
    const dir = path.join(tmp, 'a');
    await runInit(dir, base);
    const main = read(dir, 'src/main.ts');
    expect(main).toContain('bodyParser: false');
    expect(main).toContain('process.loadEnvFile');
    expect(main).toContain("enableShutdownHooks(['SIGINT', 'SIGTERM'], { useProcessExit: true })");
    expect(main).toContain('process.env.PORT ?? 4000');
    expect(main).toContain('OpenCloudCMS ready at');
    expect(main).toContain('Admin: ');
    expect(main).toContain('process.exit(1)');
    expect(main).not.toContain('enableCors');
    expect(read(dir, 'src/app.module.ts')).toContain('web: { dir: projectRoot }');
  });

  it('refuses a path that is an existing file', async () => {
    const f = path.join(tmp, 'file');
    fs.writeFileSync(f, 'x');
    await expect(runInit(f, base)).rejects.toThrow(/not a directory/);
  });

  it('templates locate the project root from src/ and from dist/src/', async () => {
    const dir = path.join(tmp, 'app');
    await runInit(dir, base);
    for (const f of ['src/main.ts', 'src/app.module.ts']) {
      expect(read(dir, f)).toContain("import { findProjectRoot } from './root';");
      expect(read(dir, f)).not.toContain("path.resolve(__dirname, '..')");
    }
    const js = ts.transpileModule(read(dir, 'src/root.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const mod = { exports: {} as { findProjectRoot: (d: string) => string } };
    new Function('require', 'module', 'exports', 'process', js)(require, mod, mod.exports, process);
    const real = fs.realpathSync(dir);
    fs.mkdirSync(path.join(dir, 'dist', 'src'), { recursive: true });
    expect(mod.exports.findProjectRoot(path.join(real, 'src'))).toBe(real);
    expect(mod.exports.findProjectRoot(path.join(real, 'dist', 'src'))).toBe(real);
  });
});

describe('npm-ready init', () => {
  const allowlist = { onlyBuiltDependencies: ['@nestjs/core', 'argon2', 'esbuild', 'sharp'] };
  it('cliVersion() is the version in packages/cli/package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    expect(cliVersion()).toBe(pkg.version);
  });
  it('package.json allows the native builds pnpm 10 blocks by default', async () => {
    const dir = path.join(tmp, 'a');
    await runInit(dir, base);
    expect(JSON.parse(read(dir, 'package.json')).pnpm).toEqual(allowlist);
  });
  it('uses the CLI version (prerelease too) for every @opencloudcms dependency', async () => {
    const dir = path.join(tmp, 'b');
    await runInit(dir, { ...base, cliVersion: '0.2.0-beta.1' });
    const pkg = JSON.parse(read(dir, 'package.json'));
    for (const n of ['@opencloudcms/core', '@opencloudcms/schema', '@opencloudcms/client']) expect(pkg.dependencies[n]).toBe('^0.2.0-beta.1');
    expect(pkg.devDependencies['@opencloudcms/cli']).toBe('^0.2.0-beta.1');
  });
  it('--link projects get the same pnpm allowlist', async () => {
    const dir = path.join(tmp, 'c');
    await runInit(dir, { ...base, link: path.resolve(__dirname, '../../..') });
    expect(JSON.parse(read(dir, 'package.json')).pnpm).toEqual(allowlist);
  });
});

describe('runInit features', () => {
  const parses = (code: string) => {
    const sf = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true) as unknown as { parseDiagnostics: unknown[] };
    return sf.parseDiagnostics.length;
  };

  it('agentsMd is core guide.md', () => {
    expect(agentsMd()).toBe(fs.readFileSync(path.join(__dirname, '../../core/src/agent/guide.md'), 'utf8'));
  });

  it('without mcp: no dependency, import or example, but AGENTS.md', async () => {
    const dir = path.join(tmp, 'off');
    await runInit(dir, { ...base, features: { mcp: false } });
    expect(JSON.parse(read(dir, 'package.json')).dependencies['@opencloudcms/mcp']).toBeUndefined();
    expect(read(dir, 'src/app.module.ts')).not.toContain('McpModule');
    expect(fs.existsSync(path.join(dir, '.mcp.json.example'))).toBe(false);
    expect(read(dir, 'AGENTS.md')).toBe(agentsMd());
  });

  it('with mcp: dependency, module, example and AGENTS.md', async () => {
    const dir = path.join(tmp, 'on');
    const r = await runInit(dir, { ...base, cliVersion: '1.2.3', features: { mcp: true }, port: 4100 });
    expect(JSON.parse(read(dir, 'package.json')).dependencies['@opencloudcms/mcp']).toBe('^1.2.3');
    const mod = read(dir, 'src/app.module.ts');
    expect(mod).toContain("import { McpModule } from '@opencloudcms/mcp';");
    expect(mod.indexOf('McpModule.forRoot()')).toBeGreaterThan(mod.indexOf('OpenCloudCmsModule.forRoot'));
    expect(parses(mod)).toBe(0);
    expect(read(dir, '.mcp.json.example')).toContain('http://localhost:4100/api/mcp');
    expect(fs.existsSync(path.join(dir, 'AGENTS.md'))).toBe(true);
    expect(r.featureSteps.join('\n')).toContain('API keys');
  });

  it('app.module.ts parses with and without mcp', async () => {
    const a = path.join(tmp, 'a');
    await runInit(a, base);
    expect(parses(read(a, 'src/app.module.ts'))).toBe(0);
  });

  it('with --link the mcp dependency is linked', async () => {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(repo, 'packages'), { recursive: true });
    const dir = path.join(tmp, 'linked');
    await runInit(dir, { ...base, link: repo, features: { mcp: true } });
    expect(JSON.parse(read(dir, 'package.json')).dependencies['@opencloudcms/mcp']).toBe(`link:${repo}/packages/mcp`);
  });
});
