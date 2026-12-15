import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";
import { startUploadFixture } from "./test/support/uploadFixture";

const dist = process.env.NODE_ENV === "test" ? ".scaffold/test-build" : ".scaffold/build";
let uploadFixture: Awaited<ReturnType<typeof startUploadFixture>> | undefined;

export default defineConfig({
  source: ["src", "addon"],
  dist,
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  // Zotero requires a nonempty update URL, even for manually distributed plugins.
  // The reserved .invalid domain intentionally provides no remote update service.
  updateURL: "https://literaturebridge.invalid/updates.json",
  xpiDownloadLink: "",

  build: {
    assets: ["addon/**/*.*"],
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
        },
        bundle: true,
        target: "firefox115",
        outfile: `${dist}/addon/content/scripts/${pkg.config.addonRef}.js`,
      },
    ],
  },

  test: {
    waitForPlugin: `() => Zotero.${pkg.config.addonInstance}.data.initialized`,
    hooks: {
      "test:init": async () => { uploadFixture = await startUploadFixture(); },
      "test:exit": () => { uploadFixture?.close(); },
    },
  },

  // If you need to see a more detailed log, uncomment the following line:
  // logLevel: "trace",
});
