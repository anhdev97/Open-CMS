import { z } from 'zod';
import type { PagesService } from '../../pages/pages.service';
import type { AgentTool } from '../types';

export function pageTools(pages: PagesService): AgentTool<any>[] {
  const byPathInput = z.object({
    path: z.string().min(1).describe('Site path starting with "/", e.g. "/" or "/about"'),
    locale: z.string().min(1).optional().describe('Locale code; default: the default locale. Matches that locale only'),
  });
  const noInput = z.object({});

  const byPath: AgentTool<typeof byPathInput> = {
    name: 'get_page_by_path',
    description:
      'Returns the page draft served at a path ({ data }). When no page has that path but it matches a content type detail ' +
      'pattern, returns that type\'s template with the entry ({ data, routeEntry, detail }). not_found when nothing matches. ' +
      'Pages are "opencloudcmsPage" entries: change them with update_entry.',
    input: byPathInput,
    permissions: ['content.read'],
    write: false,
    run: (i) => pages.byPath('draft', i.path, i.locale),
  };
  const bases: AgentTool<typeof noInput> = {
    name: 'list_base_pages',
    description: 'Lists the base page drafts ({ data }), the default first. A base page frames other pages (header, footer). It takes no input.',
    input: noInput,
    permissions: ['content.read'],
    write: false,
    run: () => pages.bases('draft'),
  };
  const blocksCheck: AgentTool<typeof noInput> = {
    name: 'check_page_blocks',
    description:
      'Lists pages (drafts and published, per locale) that use blocks the website does not provide: ' +
      '{ data: [{ documentId, locale, title, unknown: block names }], manifest }. Empty data with manifest null means the ' +
      'website has not reported its blocks yet. Run it after changing blocks or page content. It takes no input.',
    input: noInput,
    permissions: ['content.read'],
    write: false,
    run: () => pages.blocksCheck(),
  };
  return [byPath, bases, blocksCheck];
}
