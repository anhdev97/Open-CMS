import * as readline from 'node:readline/promises';

/** Thrown when the user aborts a prompt (Ctrl+C or closed input): the command exits 130 before writing anything. */
export class InitAborted extends Error {
  constructor() {
    super('Aborted');
    this.name = 'InitAborted';
  }
}

export interface LineReader {
  question(query: string, opts?: { signal?: AbortSignal }): Promise<string>;
  close(): void;
  on(event: 'SIGINT' | 'close', cb: () => void): unknown;
}

/** 'y' | 'yes' -> true, 'n' | 'no' -> false (case-insensitive), '' -> def, anything else -> undefined. */
export function parseYesNo(answer: string, def: boolean): boolean | undefined {
  const a = answer.trim().toLowerCase();
  if (a === '') return def;
  if (a === 'y' || a === 'yes') return true;
  if (a === 'n' || a === 'no') return false;
  return undefined;
}

export function createAsk(rl?: LineReader): { ask(question: string, def: boolean): Promise<boolean>; close(): void } {
  const reader: LineReader =
    rl ?? (readline.createInterface({ input: process.stdin, output: process.stdout }) as unknown as LineReader);
  const ac = new AbortController();
  const abort = () => ac.abort();
  reader.on('SIGINT', abort);
  reader.on('close', abort);
  return {
    async ask(question, def) {
      for (;;) {
        let answer: string;
        try {
          answer = await reader.question(`${question} ${def ? '[Y/n]' : '[y/N]'} `, { signal: ac.signal });
        } catch {
          throw new InitAborted();
        }
        const v = parseYesNo(answer, def);
        if (v !== undefined) return v;
      }
    },
    close: () => reader.close(),
  };
}
