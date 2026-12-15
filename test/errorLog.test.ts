import { assert } from "chai";
import { DiagnosticLog, saveErrorLog, LOG_FOLDER, LOG_LIMIT } from "../src/modules/errorLog";
import { getPref, setPref } from "../src/utils/prefs";

describe("privacy-safe error logs", function () {
  let folder: nsIFile;
  let oldPath: string, oldEnabled: boolean, oldModel: string;
  beforeEach(function () {
    oldPath = getPref("errorLogDirectory"); oldEnabled = getPref("errorLoggingEnabled"); oldModel = getPref("deepseekModel");
    folder = Zotero.getTempDirectory().clone(); folder.append("lb-log-tests"); folder.createUnique(1, 0o700);
    setPref("errorLoggingEnabled", true); setPref("errorLogDirectory", folder.path);
  });
  afterEach(function () {
    setPref("errorLogDirectory", oldPath); setPref("errorLoggingEnabled", oldEnabled); setPref("deepseekModel", oldModel);
    folder.remove(true); // Only the isolated, uniquely created test fixture.
  });
  it("omits secrets, titles, paths and raw error data and bounds request history", function () {
    const log = new DiagnosticLog("analysis");
    setPref("deepseekModel", "sk-secret-value");
    log.setStage("正在读取 SecretPaper C:\\private\\paper.md");
    for (let i = 0; i < 100; i++) log.request();
    const bytes = log.serialize(new Error("API Key sk-secret-value Authorization: Bearer SECRET C:\\private\\paper.md SecretPaper"));
    const text = new TextDecoder().decode(bytes);
    for (const value of ["sk-secret-value", "SecretPaper", "private", "SECRET"]) assert.notInclude(text, value);
    assert.equal(JSON.parse(text).recentRequests.length, 8);
    assert.equal(JSON.parse(text).totalRequests, 100);
    assert.isBelow(bytes.length, LOG_LIMIT);
  });
  it("creates a readable log with safe counters", async function () {
    const log = new DiagnosticLog("connection_test");
    log.request().comments = 7;
    assert.include(await saveErrorLog(log, new Error("等待有效正文超时")), "已保存");
    const child = folder.clone(); child.append(LOG_FOLDER);
    const files = await IOUtils.getChildren(child.path);
    assert.lengthOf(files, 1);
    const data = JSON.parse(await Zotero.File.getContentsAsync(files[0], "UTF-8") as string);
    assert.equal(data.recentRequests[0].comments, 7);
    assert.equal(data.errorCode, "first_content_timeout");
  });
  it("keeps only 30 owned logs and preserves unrelated files", async function () {
    this.timeout(15000);
    const child = folder.clone(); child.append(LOG_FOLDER); child.create(1, 0o700);
    const unrelated = child.clone(); unrelated.append("notes.txt");
    await Zotero.File.putContentsAsync(unrelated, "user data", "UTF-8");
    for (let i = 0; i < 32; i++) assert.include(await saveErrorLog(new DiagnosticLog("analysis"), "failure"), "已保存");
    assert.lengthOf(await IOUtils.getChildren(child.path), 31);
    assert.equal(await Zotero.File.getContentsAsync(unrelated, "UTF-8"), "user data");
  });
  it("does not write when disabled or unconfigured", async function () {
    setPref("errorLoggingEnabled", false);
    assert.include(await saveErrorLog(new DiagnosticLog("analysis"), "error"), "关闭");
    setPref("errorLoggingEnabled", true); setPref("errorLogDirectory", "");
    assert.include(await saveErrorLog(new DiagnosticLog("analysis"), "error"), "先右键");
    assert.lengthOf(await IOUtils.getChildren(folder.path), 0);
  });
  it("returns a separate safe status on write failure instead of throwing", async function () {
    const blocked = folder.clone(); blocked.append(LOG_FOLDER);
    await Zotero.File.putContentsAsync(blocked, "not a directory", "UTF-8");
    assert.include(await saveErrorLog(new DiagnosticLog("analysis"), new Error("Original failure")), "日志未保存");
  });
});
