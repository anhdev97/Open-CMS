import type { z } from 'zod';
import type { RequestApiKey, RequestUser } from '@opencloudcms/oauth2';
import type { Permission } from '@opencloudcms/schema';

/** Who is calling a tool: the key's user (permissions already narrowed to the key's) and the key itself. */
export interface AgentContext {
  user: RequestUser;
  apiKey?: RequestApiKey;
  requestId: string;
}

/** One agent tool. `input` is always a `z.object(...)` so a transport can turn it into an input shape. */
export interface AgentTool<I extends z.ZodTypeAny = z.ZodTypeAny> {
  /** snake_case */
  name: string;
  /** Written for the model: purpose first, then the input rules. */
  description: string;
  input: I;
  /** All required. */
  permissions: Permission[];
  requires?: { schemaEditable?: true; allowPublish?: true; allowDelete?: true };
  /** Writes are audited as `agent.tool_call`. */
  write: boolean;
  /** Returns a JSON-serialisable value. */
  run(input: z.infer<I>, ctx: AgentContext): Promise<unknown>;
}
