import { assert } from "chai";
import { exportDirectory, saveExport } from "../src/modules/exportDestination";
import { getPref, setPref } from "../src/utils/prefs";

describe("remember export destination", function () {
  let folder: nsIFile;
  let saved: string;
  let enabled: boolean;
  beforeEach(function () {
    saved = getPref("lastExportDirectory");
    enabled = getPref("rememberExportDirectory");
    folder = Zotero.getTempDirectory().clone();
    folder.append(`export-test-${Date.now()}`);
    folder.createUnique(1, 0o700);
    setPref("rememberExportDirectory", true);
    setPref("lastExportDirectory", "");
  });
  afterEach(function () {
    setPref("lastExportDirectory", saved);
    setPref("rememberExportDirectory", enabled);
    // Only the unique temporary test directory, never user data.
    folder.remove(true);
  });
  it("remembers a successful save and prefers it over another PDF folder", async function () {
    const output = folder.clone(); output.append("note.md");
    await saveExport(output, "# 文献分析");
    assert.equal(await Zotero.File.getContentsAsync(output, "UTF-8"), "# 文献分析");
    assert.equal(getPref("lastExportDirectory"), folder.path);
    const pdf = Zotero.getTempDirectory().clone(); pdf.append("paper.pdf");
    assert.equal(exportDirectory(pdf.path)!.path, folder.path);
    assert.equal(exportDirectory(false)!.path, folder.path);
  });
  it("falls back for unavailable paths without replacing the saved preference", function () {
    const missing = folder.clone(); missing.append("not-mounted");
    setPref("lastExportDirectory", missing.path);
    const pdf = folder.clone(); pdf.append("paper.pdf");
    assert.equal(exportDirectory(pdf.path)!.path, folder.path);
    assert.isNull(exportDirectory(false));
    assert.equal(getPref("lastExportDirectory"), missing.path);
  });
  it("ignores the saved folder and does not change it when disabled", async function () {
    setPref("lastExportDirectory", Zotero.getTempDirectory().path);
    setPref("rememberExportDirectory", false);
    const output = folder.clone(); output.append("note.md");
    assert.equal(exportDirectory(output.path)!.path, folder.path);
    await saveExport(output, "text");
    assert.equal(getPref("lastExportDirectory"), Zotero.getTempDirectory().path);
  });
  it("does not remember a folder after a failed write", async function () {
    const blocked = folder.clone(); blocked.append("not-a-directory");
    await Zotero.File.putContentsAsync(blocked, "file blocks parent directory", "UTF-8");
    const output = blocked.clone(); output.append("note.md");
    let failed = false;
    try { await saveExport(output, "text"); } catch { failed = true; }
    assert.isTrue(failed);
    assert.equal(getPref("lastExportDirectory"), "");
  });
  it("rejects a saved path that is a file instead of a directory", async function () {
    const file = folder.clone(); file.append("note.md");
    await Zotero.File.putContentsAsync(file, "test", "UTF-8");
    setPref("lastExportDirectory", file.path);
    assert.isNull(exportDirectory());
  });
});
