/** Minimal system APIs so taxonomy fields are usable in v0. Asset routes live in @opencloudcms/assets. */
import { Body, Controller, Get, Inject, Param, Post } from '@nestjs/common';
import { RequirePermission } from '@opencloudcms/oauth2';
import { TaxonomyService } from './taxonomy.service';

@Controller('api/admin')
export class SystemController {
  constructor(@Inject(TaxonomyService) private readonly taxonomies_: TaxonomyService) {}

  @RequirePermission('content.read')
  @Get('taxonomies')
  async taxonomies() {
    return { data: await this.taxonomies_.list() };
  }

  @RequirePermission('settings.content-types')
  @Post('taxonomies')
  async createTaxonomy(@Body() body: { slug?: string; name?: string }) {
    return { data: await this.taxonomies_.create(body) };
  }

  @RequirePermission('content.read')
  @Get('taxonomies/:slug/terms')
  async terms(@Param('slug') slug: string) {
    return { data: await this.taxonomies_.terms(slug) };
  }

  @RequirePermission('content.update')
  @Post('taxonomies/:slug/terms')
  async createTerm(@Param('slug') slug: string, @Body() body: { slug?: string; name?: Record<string, string>; parentId?: string; sortOrder?: number }) {
    return { data: await this.taxonomies_.createTerm(slug, body) };
  }
}
