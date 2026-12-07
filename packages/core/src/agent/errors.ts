import { HttpException } from '@nestjs/common';
import { AuthError } from '@opencloudcms/oauth2';

/** A tool failure the transport returns to the model as `{ code, message, issues? }`. */
export class AgentToolError extends Error {
  constructor(
    public code: string,
    message: string,
    public issues?: unknown[],
  ) {
    super(message);
    this.name = 'AgentToolError';
  }

  toJSON() {
    return { code: this.code, message: this.message, ...(this.issues ? { issues: this.issues } : {}) };
  }
}

const STATUS_CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  422: 'validation_failed',
  429: 'rate_limited',
};

/** HttpException / AuthError → AgentToolError (body `code` wins over the status code); anything else → `internal_error`. */
export function toAgentToolError(e: unknown): AgentToolError {
  if (e instanceof AgentToolError) return e;
  if (e instanceof AuthError) return new AgentToolError(e.code, e.message);
  if (e instanceof HttpException) {
    const status = e.getStatus();
    const body = e.getResponse();
    const o = (body && typeof body === 'object' ? body : {}) as { code?: unknown; message?: unknown; issues?: unknown };
    const code = typeof o.code === 'string' ? o.code : (STATUS_CODES[status] ?? (status >= 500 ? 'internal_error' : 'bad_request'));
    const message = Array.isArray(o.message) ? o.message.join('; ') : typeof o.message === 'string' ? o.message : typeof body === 'string' ? body : e.message;
    return new AgentToolError(code, message, Array.isArray(o.issues) ? o.issues : undefined);
  }
  return new AgentToolError('internal_error', 'Internal error');
}

/** Errors that `toAgentToolError` hides behind `internal_error` (the caller logs them). */
export function isUnexpectedToolError(e: unknown): boolean {
  return !(e instanceof AgentToolError || e instanceof AuthError || e instanceof HttpException);
}
