// Every website path that no other route of app/(site) handles: the page published at that path in the admin
// (Pages), rendered with the blocks of src/blocks. Draft mode (website preview) shows drafts to signed-in admins.
// Until a page is published at /, the home shows a welcome page. A path without a page is a 404 (not-found.tsx).
// Pages set to Access "Requires sign-in" (e.g. /account/welcome) send signed-out visitors to the sign-in page first.
import { createCmsPage, definePageHooks } from '@opencloudcms/core/blocks/next';
import blocks from '@/blocks';

// Server hooks of published renders (after the Access check and the detail entry lookup; never in the editor or a
// draft preview): a product that is not on sale (`active: false`) has no page, even when it is published.
const pageHooks = definePageHooks({
  beforeRender: ({ page, entry }) => {
    if (page.detailApiId === 'product' && entry?.active === false) return { notFound: true };
  },
});

const cms = createCmsPage({ blocks, siteName: 'my-store', pageHooks });

// Next only reads segment config written literally in this file.
export const dynamic = 'force-dynamic';
export default cms.Page;
export const generateMetadata = cms.generateMetadata;
