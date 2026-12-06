// Server halves of the page actions (`defineAction`), passed as OpenCloudCmsModule.forRoot({ actions }) in
// src/app.module.ts (and scripts/seed-pages.ts, so that publishing pages that use them passes the action check).
// Admins attach them to buttons and forms in the page builder; GET /api/actions/manifest describes them.
// Browser halves (`defineActionClient`) are the *.client.ts files, collected in ./client.ts: never import those here.
import contactSubmit from './contact-submit.action';
import placeOrder from './place-order.action';

export const actions = [placeOrder, contactSubmit];
