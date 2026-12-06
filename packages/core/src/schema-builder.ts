/**
 * Content Type Builder API (dev only). The UI sends a definition; this writes
 * the *.schema.ts file and runs the same pipeline as `opencloudcms migrate:create`
 * followed by `opencloudcms migrate:up`. The generated files are what you commit.
 */
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ConflictException,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
} from '@nestjs/common';
import type { Kysely } from 'kysely';
import { RequirePermission } from '@opencloudcms/oauth2';
import { captureProjectFiles, createMigration, definitionsWith, DiffError, loadComposedBlocks, previewChange, restoreProjectFiles, writeSchemaChange } from '@opencloudcms/codegen';
import { migrateUp } from '@opencloudcms/db';
import type { ContentTypeDefinition } from '@opencloudcms/schema';
import { FIELD_KINDS, SchemaValidationError, isCoreApiId, isReservedApiId, newId } from '@opencloudcms/schema';
import { OPENCLOUDCMS_DB, OPENCLOUDCMS_OPTIONS, type ResolvedOpenCloudCmsOptions } from './options';
import { composedBlockProblems } from './block-builder/blocks-checks';
import { ContentRegistry } from './registry.service';
import { SchemaWriteQueue } from './schema-write-queue';

function toHttp(e: unknown): never {
  if (e instanceof SchemaValidationError || e instanceof DiffError) {
    throw new BadRequestException({ message: e.name === 'DiffError' ? 'Unsupported schema change' : 'Invalid schema', issues: e.issues });
  }
  throw e;
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => stableJson(x ?? null)).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** sha256 hex of a key-sorted JSON of `{ change, summary }`. Never includes the migration stamp, so equal changes hash equally over time. */
export function planHashOf(change: { upsert?: ContentTypeDefinition; removeId?: string }, summary: string[]): string {
  return createHash('sha256').update(stableJson({ change, summary })).digest('hex');
}

@Injectable()
export class SchemaBuilderService {
  constructor(
    @Inject(OPENCLOUDCMS_OPTIONS) private readonly options: ResolvedOpenCloudCmsOptions,
    @Inject(OPENCLOUDCMS_DB) private readonly db: Kysely<any>,
    @Inject(ContentRegistry) private readonly registry: ContentRegistry,
    @Inject(SchemaWriteQueue) private readonly queue: SchemaWriteQueue,
  ) {}

  assertEditable() {
    if (!this.options.schemaEditable) {
      throw new ForbiddenException('Schema editing is disabled (production mode). Change schema files in git and deploy migrations.');
    }
  }

  /**
   * Core-owned types (the page type) cannot be created, changed or removed through the Builder, and reserved apiIds
   * (`assets`) cannot be used.
   */
  private assertNotCore(change: { upsert?: ContentTypeDefinition; removeId?: string }) {
    const up0 = change.upsert;
    if (up0 && !isCoreApiId(up0.apiId) && isReservedApiId(up0.apiId)) {
      throw new ConflictException({ code: 'core_type', message: `apiId "${up0.apiId}" is reserved by OpenCloudCMS` });
    }
    const coreIds = this.registry.all().filter((d) => this.registry.isCore(d.apiId)).map((d) => d.id);
    const up = change.upsert;
    const hit = (up && (isCoreApiId(up.apiId) || coreIds.includes(up.id))) || (change.removeId && coreIds.includes(change.removeId));
    if (hit) {
      throw new ConflictException({ code: 'core_type', message: 'This content type is owned by OpenCloudCMS and cannot be changed in the Builder' });
    }
  }

  /**
   * Warnings (never errors) for composed blocks that the project types `after` would break: problems that they
   * do not have with the current types (a removed / renamed / no longer indexed field, a removed type).
   */
  private async blockWarnings(after: ContentTypeDefinition[]): Promise<string[]> {
    let specs;
    try {
      specs = (await loadComposedBlocks(this.options.config)).specs.map((s) => s.spec);
    } catch {
      return [];
    }
    if (!specs.length) return [];
    const core = this.registry.all().filter((d) => this.registry.isCore(d.apiId));
    const before = composedBlockProblems(specs, this.registry.all());
    const now = composedBlockProblems(specs, [...core, ...after]);
    return specs.flatMap((s) => (now[s.name] ?? []).filter((p) => !(before[s.name] ?? []).includes(p)).map((p) => `Block "${s.name}": ${p}`));
  }

  async preview(change: { upsert?: ContentTypeDefinition; removeId?: string }) {
    this.assertNotCore(change);
    try {
      const r = await previewChange(this.options.config, change);
      const { definitions } = await definitionsWith(this.options.config, change);
      const blocks = await this.blockWarnings(definitions);
      const archives = r.diff.operations.some((o) => o.op === 'dropType' || o.op === 'dropField');
      return {
        changed: r.diff.changed,
        summary: r.plan.summary,
        warnings: [...r.plan.warnings, ...blocks],
        sql: r.sql,
        archives,
        planHash: planHashOf(change, r.plan.summary),
      };
    } catch (e) {
      toHttp(e);
    }
  }

  apply(change: { upsert?: ContentTypeDefinition; removeId?: string }) {
    this.assertEditable();
    this.assertNotCore(change);
    return this.queue.run(() => this.applyNow(change));
  }

  /**
   * Apply only if the change still plans to `planHash`, and refuse archiving unless `allowArchive`. Preview and apply
   * run in one queue turn, so no other schema write can land between the check and the write (D6, D9).
   */
  applyPlanned(change: { upsert?: ContentTypeDefinition; removeId?: string }, opts: { planHash: string; allowArchive: boolean }) {
    this.assertEditable();
    this.assertNotCore(change);
    return this.queue.run(async () => {
      const now = await this.preview(change);
      if (!now || now.planHash !== opts.planHash) {
        throw new ConflictException({ code: 'plan_stale', message: 'The plan no longer matches this change; plan it again and review it' });
      }
      if (now.archives && !opts.allowArchive) {
        throw new ForbiddenException({ code: 'archive_not_allowed', message: 'This change archives a field or a content type, which needs an API key that allows deletes' });
      }
      return this.applyNow(change);
    });
  }

  /** Callers hold the schema write queue (it is not re-entrant). */
  private async applyNow(change: { upsert?: ContentTypeDefinition; removeId?: string }) {
    const config = this.options.config;
    const before = captureProjectFiles(config);
    try {
      const written = await writeSchemaChange(config, change);
      const result = await createMigration(config, { definitions: written.definitions });
      let runs;
      try {
        runs = await migrateUp(this.db, config.migrationsDir);
      } catch (e) {
        throw new BadRequestException({
          message: 'Migration failed and was rolled back; no files were changed',
          issues: [(e as Error).message],
        });
      }
      const blocks = await this.blockWarnings(written.definitions);
      this.registry.reload(written.definitions);
      const rel = (p: string) => path.relative(config.root, p);
      return {
        status: result.status,
        schemaFile: written.file ? rel(written.file) : null,
        migrationFile: result.status === 'created' ? rel(result.file) : null,
        generated: result.generated.map(rel),
        applied: runs.map((r) => r.name),
        summary: result.status === 'up-to-date' ? [] : result.plan.plan.summary,
        warnings: [...(result.status === 'up-to-date' ? [] : result.plan.plan.warnings), ...blocks],
        sql: result.status === 'up-to-date' ? [] : result.plan.sql,
      };
    } catch (e) {
      // Each migration runs in a transaction, so the DB is unchanged: undo the files too.
      restoreProjectFiles(config, before);
      toHttp(e);
    }
  }
}

@Controller('api/admin')
export class SchemaController {
  constructor(
    @Inject(SchemaBuilderService) private readonly builder: SchemaBuilderService,
    @Inject(ContentRegistry) private readonly registry: ContentRegistry,
    @Inject(OPENCLOUDCMS_OPTIONS) private readonly options: ResolvedOpenCloudCmsOptions,
  ) {}

  /** Read by every admin page (nav, locales, groups): a session is enough, no permission. */
  @Get('meta')
  meta() {
    return {
      schemaEditable: this.options.schemaEditable,
      defaultLocale: this.options.config.defaultLocale,
      locales: this.options.config.locales,
      groups: this.registry.groups(),
      fieldKinds: FIELD_KINDS,
      newIds: { contentType: newId('ct'), fields: Array.from({ length: 20 }, () => newId('fld')) },
    };
  }

  /** Definitions drive the entry forms of every role, so reads need a session only; changes need settings.content-types. */
  @Get('content-types')
  list() {
    return { data: this.registry.list() };
  }

  @Get('content-types/:apiId')
  get(@Param('apiId') apiId: string) {
    return { data: this.registry.get(apiId) };
  }

  /** Dry run: what migration would this definition produce? */
  @RequirePermission('settings.content-types')
  @Post('content-types/plan')
  @HttpCode(200)
  plan(@Body() body: { definition?: ContentTypeDefinition; removeId?: string }) {
    return this.builder.preview({ upsert: body.definition, removeId: body.removeId });
  }

  @RequirePermission('settings.content-types')
  @Post('content-types')
  @HttpCode(200)
  save(@Body() body: { definition: ContentTypeDefinition }) {
    if (!body?.definition) throw new BadRequestException('Body must be { definition }');
    return this.builder.apply({ upsert: body.definition });
  }

  @RequirePermission('settings.content-types')
  @Delete('content-types/:id')
  remove(@Param('id') id: string) {
    return this.builder.apply({ removeId: id });
  }
}
