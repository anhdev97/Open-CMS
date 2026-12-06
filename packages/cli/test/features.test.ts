import { describe, expect, it, vi } from 'vitest';
import { INIT_FEATURES, mcpJsonExample, resolveFeatures } from '../src/init/features';
import { createAsk, InitAborted, type LineReader } from '../src/init/prompt';

describe('resolveFeatures', () => {
  it('the flag wins and nothing is asked', async () => {
    const ask = vi.fn(async () => false);
    expect(await resolveFeatures({ mcp: true }, { interactive: true, ask })).toEqual({ mcp: true });
    expect(await resolveFeatures({ mcp: false }, { interactive: true, ask: vi.fn(async () => true) })).toEqual({ mcp: false });
    expect(ask).not.toHaveBeenCalled();
  });
  it('non-interactive uses the default without asking', async () => {
    const ask = vi.fn(async () => true);
    expect(await resolveFeatures({}, { interactive: false, ask })).toEqual({ mcp: false });
    expect(ask).not.toHaveBeenCalled();
  });
  it('interactive asks with the question and default', async () => {
    const ask = vi.fn(async () => true);
    expect(await resolveFeatures({}, { interactive: true, ask })).toEqual({ mcp: true });
    expect(ask).toHaveBeenCalledWith(INIT_FEATURES[0].question, false);
    expect(INIT_FEATURES[0].question).toBe('Enable the AI agent server (MCP) for Claude Code / Cursor?');
  });
  it('a rejected prompt propagates', async () => {
    await expect(resolveFeatures({}, { interactive: true, ask: async () => { throw new InitAborted(); } })).rejects.toBeInstanceOf(InitAborted);
  });
});

function fakeReader(answers: string[]) {
  const asked: string[] = [];
  const handlers: Record<string, () => void> = {};
  const rl: LineReader = {
    question: async (q) => {
      asked.push(q);
      const a = answers.shift();
      if (a === undefined) throw new Error('aborted');
      return a;
    },
    close: () => undefined,
    on: (e, cb) => { handlers[e] = cb; },
  };
  return { rl, asked, handlers };
}

describe('createAsk', () => {
  it.each([
    ['', false, false],
    ['', true, true],
    ['Y', false, true],
    ['yes', false, true],
    ['No', true, false],
    ['n', true, false],
  ])('%j (default %s) -> %s', async (answer, def, expected) => {
    const { rl, asked } = fakeReader([answer]);
    expect(await createAsk(rl).ask('Q?', def)).toBe(expected);
    expect(asked[0]).toBe(`Q? ${def ? '[Y/n]' : '[y/N]'} `);
  });
  it('asks again on an unrecognised answer', async () => {
    const { rl, asked } = fakeReader(['maybe', 'yes']);
    expect(await createAsk(rl).ask('Q?', false)).toBe(true);
    expect(asked).toHaveLength(2);
  });
  it('an aborted question rejects with InitAborted', async () => {
    const { rl } = fakeReader([]);
    await expect(createAsk(rl).ask('Q?', false)).rejects.toBeInstanceOf(InitAborted);
  });
});

it('mcpJsonExample points at the port and the env var', () => {
  const j = JSON.parse(mcpJsonExample(4100));
  expect(j.mcpServers.opencloudcms).toEqual({
    type: 'http',
    url: 'http://localhost:4100/api/mcp',
    headers: { Authorization: 'Bearer ${OPENCLOUDCMS_API_KEY}' },
  });
});
