import type { ParamIssue } from './params';

/**
 * Thrown by an action's `run` to refuse with a reason the browser may show: answered as
 * `422 { error: { code, message, issues? } }`. Issues with `path: ['input', '<field>']` are shown next to that form
 * field. Any other throw answers `500 action_failed` and its message is never sent.
 */
export class ActionError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly issues?: ParamIssue[],
  ) {
    super(message);
    this.name = 'ActionError';
  }
}
