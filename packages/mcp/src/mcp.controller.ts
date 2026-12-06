import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Controller, Delete, Get, Inject, Logger, Optional, Post, Req, Res } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AgentToolError, AgentToolRegistry, ApiKeyAuth, type AgentContext, type RequestApiKey } from '@opencloudcms/core';
import { createMcpServer } from './server';

/** Per-key limit on tool calls. Provide `MCP_RATE_LIMIT` (e.g. from a global module) to change it. */
export const MCP_RATE_LIMIT = Symbol('MCP_RATE_LIMIT');
export interface McpRateLimit {
  limit: number;
  windowSec: number;
}
export const DEFAULT_MCP_RATE_LIMIT: Readonly<McpRateLimit> = Object.freeze({ limit: 120, windowSec: 60 });

/** Fixed-window counter per key, bounded in size (oldest windows dropped first). */
export class McpCallLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly maxKeys = 10_000) {}

  hit(key: string, limit: number, windowSec: number): { ok: boolean; retryAfterSec: number } {
    const now = Date.now();
    let w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      this.windows.delete(key);
      if (this.windows.size >= this.maxKeys) this.evict(now);
      w = { count: 0, resetAt: now + windowSec * 1000 };
      this.windows.set(key, w);
    }
    if (w.count >= limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((w.resetAt - now) / 1000)) };
    w.count++;
    return { ok: true, retryAfterSec: 0 };
  }

  /** Drops expired windows, then the oldest ones until there is room for one more. */
  private evict(now: number): void {
    for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
    for (const k of this.windows.keys()) {
      if (this.windows.size < this.maxKeys) break;
      this.windows.delete(k);
    }
  }
}

type McpRequest = IncomingMessage & { body?: unknown; user?: AgentContext['user']; apiKey?: RequestApiKey };

const jsonRpcError = (res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
};

/**
 * `POST /api/mcp`: MCP over Streamable HTTP in stateless mode (a new server and transport per request, no session id),
 * authenticated by a personal API key only. The body was parsed by core's JSON parser (1 MB limit → 413).
 */
@Controller()
@ApiKeyAuth()
export class McpController {
  private readonly logger = new Logger('Mcp');
  private readonly limiter = new McpCallLimiter();
  private readonly rateLimit: McpRateLimit;

  constructor(
    @Inject(AgentToolRegistry) private readonly registry: AgentToolRegistry,
    @Optional() @Inject(MCP_RATE_LIMIT) rateLimit?: McpRateLimit,
  ) {
    this.rateLimit = rateLimit ?? DEFAULT_MCP_RATE_LIMIT;
  }

  @Post('api/mcp')
  async post(@Req() req: McpRequest, @Res() res: ServerResponse): Promise<void> {
    const apiKey = req.apiKey;
    const ctx: AgentContext = { user: req.user!, apiKey, requestId: randomUUID() };
    const server = createMcpServer(this.registry, ctx, {
      beforeCall: () => {
        const { ok, retryAfterSec } = this.limiter.hit(apiKey?.id ?? ctx.user.id, this.rateLimit.limit, this.rateLimit.windowSec);
        return ok ? undefined : new AgentToolError('rate_limited', `Too many tool calls for this API key; retry in ${retryAfterSec} s`);
      },
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      this.logger.error(`MCP request failed (request ${ctx.requestId})`, e instanceof Error ? e.stack : String(e));
      if (!res.headersSent) jsonRpcError(res, 500, 'Internal error');
    }
  }

  @Get('api/mcp')
  get(@Res() res: ServerResponse): void {
    jsonRpcError(res, 405, 'Method not allowed: this MCP server is stateless (POST only).', { allow: 'POST' });
  }

  @Delete('api/mcp')
  delete(@Res() res: ServerResponse): void {
    jsonRpcError(res, 405, 'Method not allowed: this MCP server is stateless (POST only).', { allow: 'POST' });
  }
}
