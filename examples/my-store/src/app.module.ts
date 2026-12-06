import { Module } from "@nestjs/common";
import { OpenCloudCmsModule } from "@opencloudcms/core";
import { blockManifest } from "@opencloudcms/core/blocks";
import { McpModule } from "@opencloudcms/mcp";
import config from "../opencloudcms.config";
import blocks from "./blocks";
import contentGroups from "./content-groups";
import { contentTypes } from "./generated";
import { authHooks, hooks } from "./extensions";
import { StoreModule } from "./store/store.module";
import { actions } from "./actions";
import { devStorefront } from "./dev-otp";
import { findProjectRoot } from "./root";
import path from "path";

const projectRoot = findProjectRoot(__dirname);
// Storefront customers: only with OPENCLOUDCMS_DEV_OTP=1 (set by `pnpm dev`), never in production (src/dev-otp.ts).
const storefront = devStorefront(process.env);

@Module({
  imports: [
    OpenCloudCmsModule.forRoot({
      root: projectRoot,
      config,
      contentTypes,
      // Sidebar groups of the content types (src/content-groups.ts, managed from Settings > Content types).
      contentGroups,
      hooks,
      // Storefront customers (/account/login, /account, /api/store/orders). Off unless OPENCLOUDCMS_DEV_OTP=1
      // (the dev script sets it): then every code is 123456 and is printed in the server log instead of being sent.
      // Never with NODE_ENV=production; enable it there once a real SMS / email sender is plugged into `otp.senders`.
      auth: storefront.auth,
      authHooks: [authHooks],
      otp: storefront.otp,
      // Content Type Builder writes schema files + migrations: dev only.
      schemaEditable: process.env.NODE_ENV !== "production",
      // One Next app (app/) serves the admin at /admin and the website everywhere else.
      web: { dir: projectRoot },
      // Page builder: publishing a page that uses a block missing from src/blocks fails with 422 unknown_block.
      pages: { blocks: blockManifest(blocks) },
      // Page actions (src/actions/*.action.ts): POST /api/actions/:name, attached to buttons and forms in the builder.
      actions,
      assets: {
        provider: "local",
        local: {
          root: path.join(projectRoot, "assets"),
          publicBaseUrl: "/media",
        },
      },
    }),
    McpModule.forRoot(),
    StoreModule,
  ],
})
export class AppModule {}
