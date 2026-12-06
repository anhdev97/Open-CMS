export interface FeatureContext {
  deps: Record<string, string>;
  files: Map<string, string>;
  nextSteps: string[];
  /** Path of an OpenCloudCMS monorepo checkout (`--link`). */
  link?: string;
  version: string;
  port: number;
}

export interface InitFeature {
  key: string;
  question: string;
  default: boolean;
  /** Commander flag that enables it (`--mcp`); commander also gets the `--no-<key>` form. */
  flag: string;
  /** Adds dependencies, files and next-steps lines. `app.module.ts` is rendered from the resolved features by runInit. */
  apply(ctx: FeatureContext): void;
}

export const mcpJsonExample = (port: number): string =>
  JSON.stringify(
    {
      mcpServers: {
        opencloudcms: {
          type: 'http',
          url: `http://localhost:${port}/api/mcp`,
          headers: { Authorization: 'Bearer ${OPENCLOUDCMS_API_KEY}' },
        },
      },
    },
    null,
    2,
  ) + '\n';

export const mcpFeature: InitFeature = {
  key: 'mcp',
  question: 'Enable the AI agent server (MCP) for Claude Code / Cursor?',
  default: false,
  flag: '--mcp',
  apply(ctx) {
    ctx.deps['@opencloudcms/mcp'] = ctx.link ? `link:${ctx.link}/packages/mcp` : `^${ctx.version}`;
    ctx.files.set('.mcp.json.example', mcpJsonExample(ctx.port));
    ctx.nextSteps.push(
      'AI agent (MCP): start the app, open Account > API keys in the admin and create a key,',
      '  then export OPENCLOUDCMS_API_KEY=<key> and copy .mcp.json.example to .mcp.json (Claude Code).',
    );
  },
};

export const INIT_FEATURES: InitFeature[] = [mcpFeature];

export interface FeatureIo {
  interactive: boolean;
  ask(question: string, def: boolean): Promise<boolean>;
}

/** flag -> (interactive ? answer : default). Questions are asked in INIT_FEATURES order, before any file is written. */
export async function resolveFeatures(
  flags: Record<string, boolean | undefined>,
  io: FeatureIo,
): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  for (const f of INIT_FEATURES) {
    const flag = flags[f.key];
    if (flag !== undefined) out[f.key] = flag;
    else if (io.interactive) out[f.key] = await io.ask(f.question, f.default);
    else out[f.key] = f.default;
  }
  return out;
}
