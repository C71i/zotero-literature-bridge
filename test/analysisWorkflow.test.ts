import { assert } from "chai";
import { runConciseAnalysis } from "../src/modules/conciseAnalysis";
import {
  evidenceContext,
  openChunkStore,
  type ChunkStore,
} from "../src/modules/analysisWorkflow";
import { render } from "../src/modules/analysis";
import { OutputLengthError } from "../src/modules/deepseekResponse";
import { verifyCitation } from "../src/modules/citationEvidence";

describe("Traceable resumable analysis", function () {
  it("remembers the split plan instead of resending an already truncated parent", async function () {
    const values = new Map<string, any>();
    const store: ChunkStore = {
      get: (key) => values.get(key),
      put: async (key, value) => {
        values.set(key, value);
      },
    };
    const text = "# 引言\n" + "连续证据。".repeat(800);
    let calls = 0;
    await runConciseAnalysis(
      text,
      async () => {
        if (++calls === 1) throw new OutputLengthError("length");
        return { tasks: ["Task"] };
      },
      undefined,
      { store },
    );
    assert.isAbove(calls, 1);
    const result = await runConciseAnalysis(
      text,
      async () => {
        throw new Error("No network calls expected");
      },
      undefined,
      { store },
    );
    assert.equal(result.coverage.requests, 0);
    assert.deepEqual(result.tasks, ["Task"]);
  });

  it("does not retain invented author-year references or an unmatched numbered reference", function () {
    const entry: any = {
      quotation: "原文观点。",
      reference: "Invented (2025).",
      doi: "10.1234/test",
    };
    verifyCitation(entry, "原文观点。", ["Actual (2024)."]);
    assert.isUndefined(entry.reference);
    assert.isUndefined(entry.doi);
    entry.reference = "Wrong reference";
    verifyCitation(entry, "原文观点。[9]", ["[1] Actual (2024)."]);
    assert.isUndefined(entry.reference);
    assert.include(entry.context_warning, "待核查");
  });

  it("resumes successful chunks after a failure without repeating requests", async function () {
    const values = new Map<string, any>();
    const store: ChunkStore = {
      get: (key) => values.get(key),
      put: async (key, value) => {
        values.set(key, value);
      },
    };
    const text = "# 引言\n" + "原文内容。\n".repeat(2600);
    let calls = 0;
    try {
      await runConciseAnalysis(
        text,
        async () => {
          if (++calls === 2) throw new Error("network");
          return { tasks: ["Task A"] };
        },
        undefined,
        { store },
      );
      assert.fail("should fail");
    } catch (e) {
      assert.include(String(e), "network");
    }
    calls = 0;
    const result = await runConciseAnalysis(
      text,
      async () => {
        calls++;
        return { tasks: ["Task B"] };
      },
      undefined,
      { store },
    );
    assert.equal(calls, 1);
    assert.equal(result.coverage.reused, 1);
    assert.equal(result.coverage.completed, 2);
    assert.deepEqual(result.tasks, ["Task A", "Task B"]);
  });

  it("rejects out-of-scope output and omits untouched modules", async function () {
    const result = await runConciseAnalysis(
      "正文",
      async () => ({ tasks: ["Stroop"], introduction_logic: ["unexpected"] }),
      undefined,
      { scope: "methods" },
    );
    assert.isUndefined(result.introduction_logic);
    const markdown = render({ title: "Test", authors: [] }, result, "expanded");
    assert.notInclude(markdown, "## 引言逻辑");
    assert.notInclude(markdown, "## 值得回查的观点、理论与数据");
    assert.include(markdown, "[[Stroop]]");
    assert.include(markdown, "分析范围：样本、设计与方法名称");
  });

  it("generates local evidence anchors and flags ambiguous matches", async function () {
    const result = await runConciseAnalysis(
      "# 引言\n前文。\n这种现象可能不适。\n后文。",
      async () => ({
        cited_views: [
          { quotation: "这种现象可能不适。", evidence: { id: "invented" } },
        ],
      }),
    );
    const markdown = render({ title: "Test", authors: [] }, result, "expanded");
    assert.include(markdown, "[查看原文上下文](#evidence-1)");
    assert.include(markdown, "### evidence-1");
    assert.include(markdown, "> 前文。");
    assert.isTrue(evidenceContext("观点。观点。", "观点。")!.ambiguous);
    assert.isUndefined(evidenceContext("原文", "虚构"));
  });

  it("persists checkpoints and invalidates changed signatures or fresh runs", async function () {
    const id = `workflow-test-${Date.now()}`;
    const store = await openChunkStore(id, "signature-a", false);
    await store.put("chunk", { tasks: ["Task"] });
    const reloaded = await openChunkStore(id, "signature-a", false);
    assert.deepEqual(reloaded.get("chunk"), { tasks: ["Task"] });
    assert.isUndefined(
      (await openChunkStore(id, "signature-b", false)).get("chunk"),
    );
    assert.isUndefined(
      (await openChunkStore(id, "signature-a", true)).get("chunk"),
    );
    assert.isUndefined(
      (await openChunkStore(id, "signature-a", false)).get("chunk"),
    );
  });
});
