import { describe, expect, it } from 'vitest';
import { grantablePermissions, keyStatus, mcpConfigSnippet, mcpEnvLine, permissionsPayload, type ApiKeyView } from '../../admin/src/lib/api-keys';

const key = (over: Partial<ApiKeyView> = {}): ApiKeyView => ({
  id: 'k1',
  name: 'n',
  prefix: 'ab12cd34',
  permissions: null,
  allowPublish: false,
  allowDelete: false,
  expiresAt: null,
  lastUsedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  revokedAt: null,
  ...over,
});

describe('mcpConfigSnippet', () => {
  it('builds the .mcp.json block with an env reference and strips a trailing slash', () => {
    expect(JSON.parse(mcpConfigSnippet('http://localhost:4000/'))).toEqual({
      mcpServers: {
        opencloudcms: {
          type: 'http',
          url: 'http://localhost:4000/api/mcp',
          headers: { Authorization: 'Bearer ${OPENCLOUDCMS_API_KEY}' },
        },
      },
    });
  });
  it('never embeds the token; the token goes into the export line', () => {
    expect(mcpConfigSnippet('http://x')).not.toContain('occ_');
    expect(mcpEnvLine('occ_x')).toBe('export OPENCLOUDCMS_API_KEY=occ_x');
  });
});

describe('grantablePermissions', () => {
  it('returns the own permissions in catalog order', () => {
    expect(grantablePermissions(['customers.read', 'content.read'])).toEqual(['content.read', 'customers.read']);
  });
});

describe('keyStatus', () => {
  const now = new Date('2026-06-01T00:00:00.000Z');
  it('revoked wins over expired', () => {
    expect(keyStatus(key({ revokedAt: '2026-05-01T00:00:00.000Z', expiresAt: '2026-05-02T00:00:00.000Z' }), now)).toBe('revoked');
  });
  it('expired when expiresAt has passed', () => {
    expect(keyStatus(key({ expiresAt: '2026-05-02T00:00:00.000Z' }), now)).toBe('expired');
  });
  it('active with no expiry or a future expiry', () => {
    expect(keyStatus(key(), now)).toBe('active');
    expect(keyStatus(key({ expiresAt: '2026-07-01T00:00:00.000Z' }), now)).toBe('active');
  });
});

describe('permissionsPayload', () => {
  it('is null when "all" is on, whatever is selected', () => {
    expect(permissionsPayload(true, ['content.read'])).toBeNull();
  });
  it('is the selected subset in catalog order when "all" is off', () => {
    expect(permissionsPayload(false, ['customers.read', 'content.read'])).toEqual(['content.read', 'customers.read']);
  });
});
