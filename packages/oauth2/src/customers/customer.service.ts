import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely, type Transaction } from 'kysely';
import { getCountryCallingCode, type CountryCode } from 'libphonenumber-js';
import type { OAuth2Config } from '../config/schema';
import { OAUTH2_CONFIG, OAUTH2_DB } from '../constants';
import type { AuthTables } from '../db/types';
import { AuthError } from '../errors';
import { normalizeIdentifier, type IdentifierKind } from './identifier';

export interface Customer {
  id: string;
  name: string | null;
  status: 'active' | 'disabled';
  hasPassword: boolean;
  identifiers: { id: string; kind: IdentifierKind; value: string; verified: boolean }[];
}

type Db = Kysely<AuthTables> | Transaction<AuthTables>;
type CustomerRow = { id: string; name: string | null; status: string; password_hash: string | null };

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === '23505';

@Injectable()
export class CustomerService {
  constructor(
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(OAUTH2_CONFIG) private readonly cfg: Pick<OAuth2Config, 'storefront'>,
  ) {}

  private async hydrate(db: Db, rows: CustomerRow[]): Promise<(Customer & { passwordHash: string | null })[]> {
    if (!rows.length) return [];
    const ids = await db
      .selectFrom('auth_customer_identifiers')
      .select(['id', 'customer_id', 'kind', 'value', 'verified_at'])
      .where('customer_id', 'in', rows.map((r) => r.id))
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status as Customer['status'],
      hasPassword: r.password_hash !== null,
      passwordHash: r.password_hash,
      identifiers: ids
        .filter((i) => i.customer_id === r.id)
        .map((i) => ({ id: i.id, kind: i.kind, value: i.value, verified: i.verified_at !== null })),
    }));
  }

  private strip({ passwordHash: _p, ...c }: Customer & { passwordHash: string | null }): Customer {
    return c;
  }

  async findById(id: string, trx?: Db): Promise<Customer | undefined> {
    const db = trx ?? this.db;
    const row = await db
      .selectFrom('auth_customers')
      .select(['id', 'name', 'status', 'password_hash'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) return undefined;
    return this.strip((await this.hydrate(db, [row]))[0]!);
  }

  async findByIdentifier(kind: IdentifierKind, value: string, trx?: Db): Promise<(Customer & { passwordHash: string | null }) | undefined> {
    const db = trx ?? this.db;
    const row = await db
      .selectFrom('auth_customer_identifiers as i')
      .innerJoin('auth_customers as c', 'c.id', 'i.customer_id')
      .select(['c.id', 'c.name', 'c.status', 'c.password_hash'])
      .where('i.kind', '=', kind)
      .where('i.value', '=', value)
      .executeTakeFirst();
    if (!row) return undefined;
    return (await this.hydrate(db, [row]))[0];
  }

  async createWithIdentifier(
    input: { kind: IdentifierKind; value: string; name?: string | null },
    verified: boolean,
    trx?: Transaction<AuthTables>,
  ): Promise<Customer> {
    const run = async (t: Transaction<AuthTables>) => {
      const c = await t
        .insertInto('auth_customers')
        .values({ name: input.name ?? null } as never)
        .returning('id')
        .executeTakeFirstOrThrow();
      try {
        await t
          .insertInto('auth_customer_identifiers')
          .values({ customer_id: c.id, kind: input.kind, value: input.value, verified_at: verified ? sql`now()` : null } as never)
          .execute();
      } catch (e) {
        if (isUniqueViolation(e)) throw new AuthError('identifier_taken', 409, 'Identifier already in use');
        throw e;
      }
      return (await this.findById(c.id, t))!;
    };
    return trx ? run(trx) : this.db.transaction().execute(run);
  }

  async markVerified(identifierId: string): Promise<void> {
    await this.db
      .updateTable('auth_customer_identifiers')
      .set({ verified_at: sql`coalesce(verified_at, now())` } as never)
      .where('id', '=', identifierId)
      .execute();
  }

  /** `verified: true` stores it verified in the same insert (self-service add after a `verify` code). */
  async addIdentifier(customerId: string, kind: IdentifierKind, value: string, verified = false): Promise<Customer> {
    try {
      await this.db
        .insertInto('auth_customer_identifiers')
        .values({ customer_id: customerId, kind, value, verified_at: verified ? sql`now()` : null } as never)
        .execute();
    } catch (e) {
      if (isUniqueViolation(e)) throw new AuthError('identifier_taken', 409, 'Identifier already in use');
      if ((e as { code?: string })?.code === '23503') throw new AuthError('not_found', 404, 'Customer not found');
      throw e;
    }
    return (await this.findById(customerId))!;
  }

  /** Refuses to remove the customer's last verified identifier (409 `last_identifier`). */
  async removeIdentifier(customerId: string, identifierId: string): Promise<Customer> {
    await this.db.transaction().execute(async (t) => {
      // Serialize concurrent removals for this customer.
      await t.selectFrom('auth_customers').select('id').where('id', '=', customerId).forUpdate().executeTakeFirst();
      const ids = await t
        .selectFrom('auth_customer_identifiers')
        .select(['id', 'verified_at'])
        .where('customer_id', '=', customerId)
        .execute();
      const target = ids.find((i) => i.id === identifierId);
      if (!target) throw new AuthError('not_found', 404, 'Identifier not found');
      if (target.verified_at !== null && !ids.some((i) => i.id !== identifierId && i.verified_at !== null)) {
        throw new AuthError('last_identifier', 409, 'Cannot remove the last verified identifier');
      }
      await t.deleteFrom('auth_customer_identifiers').where('id', '=', identifierId).execute();
    });
    return (await this.findById(customerId))!;
  }

  /** The stored password hash (null: none set); undefined when the customer does not exist. */
  async passwordHashOf(id: string): Promise<string | null | undefined> {
    const row = await this.db.selectFrom('auth_customers').select('password_hash').where('id', '=', id).executeTakeFirst();
    return row ? row.password_hash : undefined;
  }

  async setPassword(customerId: string, hash: string | null): Promise<void> {
    await this.db
      .updateTable('auth_customers')
      .set({ password_hash: hash, updated_at: sql`now()` } as never)
      .where('id', '=', customerId)
      .execute();
  }

  async setStatus(id: string, status: 'active' | 'disabled'): Promise<void> {
    await this.db.updateTable('auth_customers').set({ status, updated_at: sql`now()` } as never).where('id', '=', id).execute();
  }

  async setName(id: string, name: string | null): Promise<void> {
    await this.db.updateTable('auth_customers').set({ name, updated_at: sql`now()` } as never).where('id', '=', id).execute();
  }

  async touchLogin(id: string): Promise<void> {
    await this.db.updateTable('auth_customers').set({ last_login_at: sql`now()` } as never).where('id', '=', id).execute();
  }

  async list(opts: { q?: string; limit: number; offset: number }): Promise<{ items: Customer[]; total: number }> {
    const q = opts.q?.trim();
    const esc = (v: string) => v.replace(/[\\%_]/g, (m) => `\\${m}`);
    // Identifier matching: raw prefix (e.g. `+8491`, `zed@`), the normalized form's prefix (`0912 345 678` -> `+84912345678`),
    // and, for phone-like input, a prefix of the national number in `storefront.phoneRegion` (`0912` -> `+84912%`)
    // or of the international number typed without `+` (`8491` -> `+8491%`).
    const region = this.cfg.storefront.phoneRegion;
    const prefixes: string[] = [];
    const phonePrefixes: string[] = [];
    if (q) {
      prefixes.push(`${esc(q.toLowerCase())}%`);
      const n = normalizeIdentifier(q, region);
      if (n) prefixes.push(`${esc(n.value.toLowerCase())}%`);
      if (/^[\d\s().+-]+$/.test(q)) {
        const digits = q.replace(/\D/g, '');
        const national = digits.replace(/^0+/, '');
        let cc: string | undefined;
        try {
          cc = getCountryCallingCode(region as CountryCode);
        } catch {
          cc = undefined;
        }
        if (national && cc) phonePrefixes.push(`+${cc}${national}%`);
        if (digits && !q.trim().startsWith('0')) phonePrefixes.push(`+${digits}%`);
      }
    }
    const nameLike = q ? `%${esc(q.toLowerCase())}%` : undefined;
    const filter = <T extends { where: (...a: never[]) => T }>(qb: T): T =>
      q
        ? (qb as any).where((eb: any) =>
            eb.or([
              eb(sql`lower(coalesce(c.name, ''))`, 'like', nameLike),
              eb.exists(
                eb
                  .selectFrom('auth_customer_identifiers as i')
                  .select(sql`1`.as('one'))
                  .whereRef('i.customer_id', '=', 'c.id')
                  .where((ib: any) =>
                    ib.or([
                      ...prefixes.map((p) => ib(sql`lower(i.value)`, 'like', p)),
                      ...phonePrefixes.map((p) => ib.and([ib('i.kind', '=', 'phone'), ib('i.value', 'like', p)])),
                    ]),
                  ),
              ),
            ]),
          )
        : qb;
    const total = await filter(this.db.selectFrom('auth_customers as c') as any)
      .select((eb: any) => eb.fn.countAll().as('n'))
      .executeTakeFirstOrThrow();
    const rows = await filter(this.db.selectFrom('auth_customers as c') as any)
      .select(['c.id', 'c.name', 'c.status', 'c.password_hash'])
      .orderBy('c.created_at', 'desc')
      .orderBy('c.id')
      .limit(opts.limit)
      .offset(opts.offset)
      .execute();
    return { items: (await this.hydrate(this.db, rows)).map((c) => this.strip(c)), total: Number((total as { n: string }).n) };
  }
}
