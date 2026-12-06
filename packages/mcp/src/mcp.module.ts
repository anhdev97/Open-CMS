import {
  Inject, Injectable, Logger, Module, NotFoundException, RequestMethod,
  type DynamicModule, type MiddlewareConsumer, type NestMiddleware, type NestModule, type OnApplicationBootstrap,
} from '@nestjs/common';
import { OPENCLOUDCMS_OPTIONS } from '@opencloudcms/core';
import { McpController } from './mcp.controller';

export interface McpModuleOptions {
  /** Default: env `OPENCLOUDCMS_MCP` (`1` / `0`), else on exactly when core's `schemaEditable` is. */
  enabled?: boolean;
}

/** Whether `/api/mcp` answers, resolved at startup (see `McpModuleOptions.enabled`). */
export const MCP_ENABLED = Symbol('MCP_ENABLED');

interface CoreOptions {
  schemaEditable: boolean;
  env?: NodeJS.ProcessEnv;
}

const envOf = (o: CoreOptions): NodeJS.ProcessEnv => o.env ?? process.env;

/** option → `OPENCLOUDCMS_MCP` (`'1'` / `'0'`) → `schemaEditable`. */
export function resolveMcpEnabled(opts: McpModuleOptions, core: CoreOptions): boolean {
  if (opts.enabled !== undefined) return opts.enabled;
  const flag = envOf(core).OPENCLOUDCMS_MCP?.trim();
  if (flag === '1') return true;
  if (flag === '0') return false;
  return core.schemaEditable;
}

/** Runs before the API key guard, so a disabled server is a plain 404 whether or not a key was sent. */
@Injectable()
class McpEnabledMiddleware implements NestMiddleware {
  constructor(@Inject(MCP_ENABLED) private readonly enabled: boolean) {}
  use(_req: unknown, _res: unknown, next: (err?: unknown) => void): void {
    if (this.enabled) return next();
    throw new NotFoundException();
  }
}

@Module({})
class McpHttpModule implements NestModule, OnApplicationBootstrap {
  constructor(
    @Inject(MCP_ENABLED) private readonly enabled: boolean,
    @Inject(OPENCLOUDCMS_OPTIONS) private readonly core: CoreOptions,
  ) {}

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(McpEnabledMiddleware).forRoutes({ path: 'api/mcp', method: RequestMethod.ALL });
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    const env = envOf(this.core);
    const publicUrl = (env.OPENCLOUDCMS_PUBLIC_URL?.trim() || `http://localhost:${Number(env.PORT) || 4000}`).replace(/\/+$/, '');
    new Logger('Mcp').log(`MCP server at ${publicUrl}/api/mcp (API key required)`);
  }
}

/**
 * The MCP server at `POST /api/mcp` over core's agent tools. Import it next to `OpenCloudCmsModule.forRoot()`.
 * Enabled: `enabled` option → env `OPENCLOUDCMS_MCP=1|0` → core's `schemaEditable`. Disabled: `/api/mcp` is 404.
 */
@Module({})
export class McpModule {
  static forRoot(opts: McpModuleOptions = {}): DynamicModule {
    if (opts.enabled === false) return { module: McpModule };
    return {
      module: McpModule,
      imports: [
        {
          module: McpHttpModule,
          controllers: [McpController],
          providers: [{ provide: MCP_ENABLED, inject: [OPENCLOUDCMS_OPTIONS], useFactory: (core: CoreOptions) => resolveMcpEnabled(opts, core) }],
        },
      ],
    };
  }
}
