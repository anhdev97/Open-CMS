import { Module } from "@nestjs/common";
import { ConsoleOtpSender, FixedOtpGenerator, OpenCloudCmsModule } from "@opencloudcms/core";
import { blockManifest } from "@opencloudcms/core/blocks";
import config from "../opencloudcms.config";
import blocks from "./blocks";
import contentGroups from "./content-groups";
import { contentTypes } from "./generated";
import { authHooks, hooks } from "./extensions";
import { StoreModule } from "./store/store.module";
import { findProjectRoot } from "./root";
import path from "path";

const projectRoot = findProjectRoot(__dirname);
const production = process.env.NODE_ENV === "production";

@Module({
  imports: [
    OpenCloudCmsModule.forRoot({
      root: projectRoot,
      config,
      contentTypes,
      // Sidebar groups of the content types (src/content-groups.ts, managed from Settings > Content types).
      contentGroups,
      hooks,
      // Storefront customers (/account/login, /account, /api/store/orders). Development only here: with
      // NODE_ENV=production the app refuses to boot with the fake OTP below, so enable it in production once a
      // real SMS / email sender is plugged into `otp.senders` (and `otp.generator` is left to its random default).
      auth: { storefront: { enabled: !production } },
      authHooks: [authHooks],
      // Dev OTP: every code is 123456 and is printed in the server log instead of being sent.
      otp: production
        ? undefined
        : { generator: new FixedOtpGenerator("123456"), senders: { sms: new ConsoleOtpSender(), email: new ConsoleOtpSender() } },
      // Content Type Builder writes schema files + migrations: dev only.
      schemaEditable: process.env.NODE_ENV !== "production",
      // One Next app (app/) serves the admin at /admin and the website everywhere else.
      web: { dir: projectRoot },
      // Page builder: publishing a page that uses a block missing from src/blocks fails with 422 unknown_block.
      pages: { blocks: blockManifest(blocks) },
      assets: {
        provider: "local",
        local: {
          root: path.join(projectRoot, "assets"),
          publicBaseUrl: "/media",
        },
      },
    }),
    StoreModule,
  ],
})
export class AppModule {}
