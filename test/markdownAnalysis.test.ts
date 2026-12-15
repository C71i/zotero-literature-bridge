import { assert } from "chai";
import { analyzeItem } from "../src/modules/analysis";
import { ANALYSIS_TITLE, GENERATED_MARKER, resolveAnalysisSource, readMarkdownSource, uniqueAnalysisTargets } from "../src/modules/analysisSource";
import { getPref, setPref } from "../src/utils/prefs";

describe("Existing Markdown analysis", function () {
  let parent: Zotero.Item;
  let source: Zotero.Item;
  let oldHTTP: typeof Zotero.HTTP.request;
  let oldDeepSeek: string;
  let oldMinerU: string;
  let requests: string[];
  const fulltext = "# 全文测试\n\n## 引言\n这是中文全文证据。\n\n## 方法\nTask A\n\n## 参考文献\nAuthor (2024). Test paper.\n";

  async function addMarkdown(name: string, title: string, content: string) {
    const file = Zotero.getTempDirectory().clone();
    file.append(`${Date.now()}-${name}`);
    await Zotero.File.putContentsAsync(file, content, "UTF-8");
    try {
      return await Zotero.Attachments.importFromFile({ file, parentItemID: parent.id, title, contentType: "text/markdown" });
    } finally {
      if (file.exists()) file.remove(false);
    }
  }

  beforeEach(async function () {
    parent = new Zotero.Item("thesis");
    parent.setField("title", "导向标识与寻路绩效测试");
    await parent.saveTx();
    source = await addMarkdown("full.md", "[AI-Butler] MinerU Markdown: full text", fulltext);
    oldDeepSeek = getPref("deepseekApiKey");
    oldMinerU = getPref("mineruToken");
    setPref("deepseekApiKey", "local-test-key");
    setPref("mineruToken", "");
    requests = [];
    oldHTTP = Zotero.HTTP.request;
    Zotero.HTTP.request = async (method, url, options) => {
      // Allow the test runner's loopback reporting, never real cloud traffic.
      if (/^http:\/\/(localhost|127\.0\.0\.1):/.test(url)) {
        return oldHTTP.call(Zotero.HTTP, method, url, options);
      }
      requests.push(url);
      assert.equal(url, "https://api.deepseek.com/chat/completions", "No MinerU calls are permitted for existing Markdown");
      assert.equal(method, "POST");
      const body = JSON.parse(String(options?.body));
      assert.equal(body.thinking.type, "disabled");
      assert.equal(body.stream, true);
      assert.equal(body.max_tokens, 4096);
      assert.include(body.messages[1].content, "这是中文全文证据。");
      assert.include(body.messages[1].content, parent.getField("title"));
      return { status: 200, responseText: `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ introduction_logic: ["测试概述"], tasks: [{ name: "Task A", context: "测试任务" }] }) }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n` } as XMLHttpRequest;
    };
  });

  afterEach(async function () {
    Zotero.HTTP.request = oldHTTP;
    setPref("deepseekApiKey", oldDeepSeek);
    setPref("mineruToken", oldMinerU);
    // Only fixtures in the isolated test library are removed.
    await parent.eraseTx();
  });

  it("uses parent Markdown without PDF or MinerU credentials and saves a separate child attachment", async function () {
    const result = await analyzeItem(parent);
    assert.equal(requests.length, 1);
    assert.equal(result.parentID, parent.id);
    assert.equal(result.getField("title"), ANALYSIS_TITLE);
    assert.notEqual(result.id, source.id);
    const markdown = String(await Zotero.File.getContentsAsync(await result.getFilePathAsync() as string, "UTF-8"));
    assert.include(markdown, "测试概述");
    assert.include(markdown, "[[Task A]]");
    assert.equal(await readMarkdownSource(await resolveAnalysisSource(source)), fulltext);
    assert.isFalse(source.deleted);
  });

  it("honors explicit selection and preserves old analysis including manual edits", async function () {
    const old = await addMarkdown("old-analysis.md", ANALYSIS_TITLE, "old output");
    old.setNote(GENERATED_MARKER);
    await old.saveTx();
    const unrelated = await addMarkdown("user-note.md", "用户笔记", "keep this note");
    const targets = uniqueAnalysisTargets([parent, source]);
    assert.deepEqual(targets.map((item) => item.id), [source.id]);
    const result = await analyzeItem(source);
    assert.equal(result.parentID, parent.id);
    assert.isFalse(old.deleted);
    assert.isFalse(source.deleted);
    assert.isFalse(unrelated.deleted);
    assert.equal((await resolveAnalysisSource(parent)).attachment.id, source.id);
  });

  it("does not guess between multiple full-text exports", async function () {
    await addMarkdown("other.md", "[AI-Butler] MinerU Markdown: another", "other full text");
    try {
      await resolveAnalysisSource(parent);
      assert.fail("Expected ambiguous Markdown selection to fail");
    } catch (error) {
      assert.include(String(error), "多个候选 Markdown");
    }
    assert.equal((await resolveAnalysisSource(source)).attachment.id, source.id);
    assert.equal(requests.length, 0);
  });

  it("does not send empty Markdown or silently reparse PDF", async function () {
    const empty = await addMarkdown("empty.md", "Empty Markdown", "  \n");
    try {
      await analyzeItem(empty);
      assert.fail("Expected empty Markdown to fail");
    } catch (error) {
      assert.include(String(error), "Markdown 文件为空");
    }
    assert.equal(requests.length, 0);
  });

  it("rejects an analysis output as input", async function () {
    const result = await addMarkdown("generated.md", ANALYSIS_TITLE, "summary");
    try {
      await analyzeItem(result);
      assert.fail("Expected generated output to be rejected");
    } catch (error) {
      assert.include(String(error), "已生成的分析笔记");
    }
    assert.equal(requests.length, 0);
  });

  it("supports linked Markdown files and preserves their contents", async function () {
    const file = Zotero.getTempDirectory().clone();
    file.append(`linked-${Date.now()}.markdown`);
    await Zotero.File.putContentsAsync(file, fulltext, "UTF-8");
    try {
      const linked = await Zotero.Attachments.linkFromFile({ file, parentItemID: parent.id });
      const result = await analyzeItem(linked);
      assert.equal(result.parentID, parent.id);
      assert.equal(String(await Zotero.File.getContentsAsync(file, "UTF-8")), fulltext);
      assert.equal(requests.length, 1);
    } finally {
      if (file.exists()) file.remove(false);
    }
  });

  it("stops on a missing Markdown file without calling any cloud service", async function () {
    const path = await source.getFilePathAsync();
    Zotero.File.pathToFile(path as string).remove(false);
    let failed = false;
    try { await analyzeItem(source); }
    catch { failed = true; }
    assert.isTrue(failed);
    assert.equal(requests.length, 0);
  });
});
