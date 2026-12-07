import { z } from 'zod';
import type { AuditService, CustomerService, CustomerSessionsRevoker } from '@opencloudcms/oauth2';
import { AgentToolError } from '../errors';
import type { AgentTool } from '../types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new AgentToolError('not_found', 'Customer not found');

export function customerTools(d: { customers: CustomerService; revoker: CustomerSessionsRevoker; audit: AuditService }): AgentTool<any>[] {
  const { customers, revoker, audit } = d;
  const id = z.string().min(1).describe('Customer id (a UUID), from list_customers');

  const listInput = z.object({
    q: z.string().max(320).optional().describe('Search: name, or the start of an email or phone number'),
    limit: z.number().int().min(1).max(100).default(20).describe('1-100, default 20'),
    offset: z.number().int().min(0).default(0),
  });
  const getInput = z.object({ id });
  // A plain object (no refine / transform), so a transport can describe it; the rest is checked in run.
  const updateInput = z.object({
    id,
    name: z.string().max(200).nullable().optional().describe('New display name; null or "" clears it'),
    status: z.enum(['active', 'disabled']).optional().describe('"disabled" blocks sign-in and ends the customer\'s sessions'),
  });

  /** Ids that are not UUIDs can never match a row: not_found instead of a Postgres cast error. */
  const find = async (raw: string) => {
    if (!UUID_RE.test(raw)) throw notFound();
    const c = await customers.findById(raw);
    if (!c) throw notFound();
    return c;
  };

  const list: AgentTool<typeof listInput> = {
    name: 'list_customers',
    description:
      'Lists website customers ({ data: [{ id, name, status, hasPassword, identifiers }], total }). q searches names and ' +
      'the start of emails and phone numbers. limit is 1-100 (default 20); page with offset.',
    input: listInput,
    permissions: ['customers.read'],
    write: false,
    run: async (i) => {
      const { items, total } = await customers.list({ q: i.q, limit: i.limit, offset: i.offset });
      return { data: items, total };
    },
  };
  const get: AgentTool<typeof getInput> = {
    name: 'get_customer',
    description: 'Returns one customer: id, name, status, hasPassword and identifiers (emails, phone numbers).',
    input: getInput,
    permissions: ['customers.read'],
    write: false,
    run: (i) => find(i.id),
  };
  const update: AgentTool<typeof updateInput> = {
    name: 'update_customer',
    description:
      'Changes a customer\'s name and/or status. Disabling signs the customer out everywhere and blocks sign-in; ' +
      '"active" lets them sign in again. Pass at least one of name and status. Returns the customer.',
    input: updateInput,
    permissions: ['customers.manage'],
    write: true,
    run: async (i, ctx) => {
      if (i.name === undefined && i.status === undefined) {
        throw new AgentToolError('validation_failed', 'status or name is required', [{ path: [], message: 'status or name is required' }]);
      }
      const name = i.name === undefined ? undefined : i.name?.trim() || null;
      const before = await find(i.id);
      if (name !== undefined) await customers.setName(before.id, name);
      if (i.status !== undefined) {
        await customers.setStatus(before.id, i.status);
        if (i.status === 'disabled') await revoker.revokeAll(before.id);
      }
      await audit.record({
        type: 'customer.update',
        actorId: ctx.user.id,
        meta: {
          customerId: before.id,
          ...(name !== undefined ? { name: { from: before.name, to: name } } : {}),
          ...(i.status !== undefined ? { status: { from: before.status, to: i.status } } : {}),
        },
      });
      return (await customers.findById(before.id))!;
    },
  };
  return [list, get, update];
}
