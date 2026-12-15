import { assert } from "chai";
import { config, version } from "../package.json";
import { customizePackage } from "../src/modules/customizePackage";
import { unzipSync } from "fflate";

describe("startup", function () {
  it("should have plugin instance defined", function () {
    assert.isNotEmpty(Zotero[config.addonInstance]);
  });

  it("installs the production XPI and initializes its menus", async function () {
    this.timeout(30000);
    const path = Services.env.get("LITERATUREBRIDGE_TEST_XPI");
    assert.isNotEmpty(path, "Set LITERATUREBRIDGE_TEST_XPI to the built XPI");
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const existing = await AddonManager.getAddonByID(config.addonID);
    await existing.uninstall();
    const installer = await AddonManager.getInstallForFile(Zotero.File.pathToFile(path));
    assert.equal(installer.error, 0, "Packaged manifest must pass Zotero validation");
    await new Promise<void>((resolve, reject) => {
      installer.addListener({
        onInstallEnded: () => resolve(),
        onInstallFailed: () => reject(new Error(`Install failed: ${installer.error}`)),
        onDownloadFailed: () => reject(new Error(`Download failed: ${installer.error}`)),
      });
      installer.install().catch(reject);
    });
    const installed = await AddonManager.getAddonByID(config.addonID);
    assert.isTrue(installed.isActive);
    assert.equal(installed.version, version);
    const deadline = Date.now() + 15000;
    while (!Zotero[config.addonInstance]?.data.initialized && Date.now() < deadline) {
      await Zotero.Promise.delay(100);
    }
    assert.isTrue(Zotero[config.addonInstance]?.data.initialized);
    const doc = Zotero.getMainWindow().document;
    const menu = doc.getElementById("zotero-literaturebridge-menu")!;
    assert.exists(menu);
    assert.equal(menu.localName, "menu");
    assert.equal(menu.querySelectorAll("menuitem").length, 17);
    for (const suffix of ["analyze", "export", "progress", "test", "log-folder", "open-logs", "customize"]) {
      assert.isTrue(menu.contains(doc.getElementById(`zotero-literaturebridge-${suffix}`)));
    }
    assert.equal(menu.parentElement!.querySelectorAll(':scope > [id^="zotero-literaturebridge-"]').length, 1);
    assert.exists(doc.getElementById("zotero-literaturebridge-analyze"));
    assert.exists(doc.getElementById("zotero-literaturebridge-export"));
    assert.exists(doc.getElementById("zotero-literaturebridge-test"));
    assert.exists(doc.getElementById("zotero-literaturebridge-customize"));
    assert.exists(doc.getElementById("zotero-literaturebridge-log-folder"));
    assert.exists(doc.getElementById("zotero-literaturebridge-open-logs"));
    assert.include(doc.getElementById("zotero-literaturebridge-progress")!.getAttribute("label")!, `v${version}`);
  });

  it("installs a renamed package with a custom PNG and unchanged identity", async function () {
    this.timeout(30000);
    const bytes = await IOUtils.read(Services.env.get("LITERATUREBRIDGE_TEST_XPI"));
    const icon = unzipSync(bytes)["content/icons/favicon.png"];
    assert.exists(icon);
    const file = Zotero.getTempDirectory().clone();
    file.append("custom-brand-test.xpi");
    const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    try {
      await IOUtils.write(file.path, customizePackage(bytes, "自定义测试助手", icon));
      const installer = await AddonManager.getInstallForFile(file);
      assert.equal(installer.error, 0);
      await new Promise<void>((resolve, reject) => {
        installer.addListener({ onInstallEnded: () => resolve(), onInstallFailed: () => reject(new Error("Custom install failed")) });
        installer.install().catch(reject);
      });
      const installed = await AddonManager.getAddonByID(config.addonID);
      assert.equal(installed.name, "自定义测试助手");
      assert.equal(installed.version, version);
      assert.isTrue(installed.isActive);
      assert.include(installed.iconURL, "custom-brand.png");
    } finally { if (file.exists()) file.remove(false); }
  });
});
