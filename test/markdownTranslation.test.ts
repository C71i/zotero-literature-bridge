import { assert } from "chai";
import {
  prepareTranslationLines,
  protectInline,
  translateMarkdown,
  translationChunks,
} from "../src/modules/markdownTranslation";
import { RequestControl } from "../src/modules/deepseekStream";

describe("Markdown translation", () => {
  it("keeps source structure, code, formulas, links and line endings", async () => {
    const original =
      "---\ntitle: Demo\n---\n# Background\n\nA [paper](https://example.org/x) uses `task` and $p<.05$.\n\n```js\nconst x = 1;\n```\n\n| Measure | Value |\n| --- | --- |\n| speed | 42 |\n";
    const old = (globalThis as any).Zotero;
    (globalThis as any).Zotero = { Prefs: { get: () => "deepseek-flash" } };
    try {
      const output = await translateMarkdown(
        original,
        () => {},
        new RequestControl(),
        async (body: any) => {
          const rows: string[] = JSON.parse(body.messages[1].content);
          const translated = rows.map((row) =>
            row
              .replace("Background", "背景")
              .replace("A ", "一篇 ")
              .replace(" uses ", " 使用 ")
              .replace(" and ", " 和 ")
              .replace("Measure", "测量")
              .replace("Value", "数值")
              .replace("speed", "速度"),
          );
          return {
            choices: [
              {
                finish_reason: "stop",
                message: { content: JSON.stringify(translated) },
              },
            ],
          } as any;
        },
      );
      assert.include(output, "# 背景\n");
      assert.include(output, "[paper](https://example.org/x)");
      assert.include(output, "`task` 和 $p<.05$");
      assert.include(output, "```js\nconst x = 1;\n```");
      assert.include(output, "| 测量 | 数值 |");
      assert.include(output, "| --- | --- |");
      assert.include(output, "title: Demo");
    } finally {
      (globalThis as any).Zotero = old;
    }
  });

  it("rejects missing protected spans and incomplete model output", async () => {
    const protectedLine = protectInline("Read [here](https://example.org).");
    assert.throws(() => protectedLine.restore("阅读这里。"), "未保留链接");
    const old = (globalThis as any).Zotero;
    (globalThis as any).Zotero = { Prefs: { get: () => "deepseek-flash" } };
    try {
      let failed = false;
      try {
        await translateMarkdown(
          "# Heading\nBody\n",
          () => {},
          new RequestControl(),
          async () =>
            ({
              choices: [
                { finish_reason: "stop", message: { content: '["标题"]' } },
              ],
            }) as any,
        );
      } catch (error) {
        failed = /行数或内容不完整/.test(String(error));
      }
      assert.isTrue(failed);
    } finally {
      (globalThis as any).Zotero = old;
    }
  });

  it("splits long lines without dropping source characters", () => {
    const original = "# " + "Word. ".repeat(1100) + "\n";
    const lines = prepareTranslationLines(original);
    assert.equal(
      lines.map((line) => line.prefix + line.body + line.ending).join(""),
      original,
    );
    assert.isAbove(translationChunks(lines).length, 1);
  });
});
