import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { SYSTEM_TABLES } from '@opencloudcms/schema';
import { OPENCLOUDCMS_DB } from './options';

@Injectable()
export class TaxonomyService {
  constructor(@Inject(OPENCLOUDCMS_DB) private readonly db: Kysely<any>) {}

  list() {
    return this.db.selectFrom(SYSTEM_TABLES.taxonomies).selectAll().orderBy('slug').execute();
  }

  async create(body: { slug?: string; name?: string }) {
    if (!body?.slug || !/^[a-z0-9-]+$/.test(body.slug) || !body.name) throw new BadRequestException('slug (kebab-case) and name are required');
    return this.db.insertInto(SYSTEM_TABLES.taxonomies).values({ slug: body.slug, name: body.name }).returningAll().executeTakeFirstOrThrow();
  }

  terms(slug: string) {
    return this.db
      .selectFrom(`${SYSTEM_TABLES.taxonomyTerms} as t`)
      .innerJoin(`${SYSTEM_TABLES.taxonomies} as x`, 'x.id', 't.taxonomy_id')
      .selectAll('t')
      .where('x.slug', '=', slug)
      .orderBy('t.sort_order')
      .execute();
  }

  async createTerm(slug: string, body: { slug?: string; name?: Record<string, string>; parentId?: string; sortOrder?: number }) {
    if (!body?.slug || !body.name) throw new BadRequestException('slug and name ({ locale: label }) are required');
    const tax = await this.db.selectFrom(SYSTEM_TABLES.taxonomies).select('id').where('slug', '=', slug).executeTakeFirst();
    if (!tax) throw new BadRequestException(`Unknown taxonomy "${slug}"`);
    return this.db
      .insertInto(SYSTEM_TABLES.taxonomyTerms)
      .values({ taxonomy_id: tax.id, slug: body.slug, name: JSON.stringify(body.name), parent_id: body.parentId ?? null, sort_order: body.sortOrder ?? 0 })
      .returningAll()
      .executeTakeFirstOrThrow();
  }
}
