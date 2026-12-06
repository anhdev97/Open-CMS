import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { resolveMcpEnabled } from '../src/mcp.module';

vi.mock('@opencloudcms/core', async () => await import('../../core/src'));

const core = (OPENCLOUDCMS_MCP: string | undefined, schemaEditable = false) => ({ schemaEditable, env: { OPENCLOUDCMS_MCP } });

describe('resolveMcpEnabled', () => {
  afterEach(() => vi.restoreAllMocks());

  it('the option wins over the env variable', () => {
    expect(resolveMcpEnabled({ enabled: false }, core('1', true))).toBe(false);
    expect(resolveMcpEnabled({ enabled: true }, core('0'))).toBe(true);
  });

  it.each(['1', 'true', 'TRUE', 'yes', 'Yes', 'on', ' ON '])('%j turns it on', (v) => {
    expect(resolveMcpEnabled({}, core(v, false))).toBe(true);
  });

  it.each(['0', 'false', 'False', 'no', 'NO', 'off', ' Off '])('%j turns it off', (v) => {
    expect(resolveMcpEnabled({}, core(v, true))).toBe(false);
  });

  it('unset or empty falls back to schemaEditable without a warning', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    expect(resolveMcpEnabled({}, core(undefined, true))).toBe(true);
    expect(resolveMcpEnabled({}, core('  ', false))).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('any other value warns and falls back to schemaEditable', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    expect(resolveMcpEnabled({}, core('enable', true))).toBe(true);
    expect(resolveMcpEnabled({}, core('2', false))).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0][0])).toContain('OPENCLOUDCMS_MCP="enable"');
  });
});
