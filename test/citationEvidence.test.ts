import { assert } from "chai";
import {
  verifyCitation,
  citationNumbers,
} from "../src/modules/citationEvidence";
import { runConciseAnalysis } from "../src/modules/conciseAnalysis";
import { render } from "../src/modules/analysis";

describe("readable and traceable quotations", function () {
  const refs = [
    "[23] Pinto (2021). Original reference.",
    "[24] Smith (2020). Other reference.",
  ];

  it("locally recovers a citation adjacent to a quote and discards invented IDs", function () {
    const entry: any = {
      quotation: "个体可能感到不适。",
      reference_numbers: ["999"],
    };
    verifyCitation(entry, "个体可能感到不适。[23]", refs);
    assert.deepEqual(entry.reference_numbers, ["23"]);
    assert.equal(
      entry.numbered_references[0].reference,
      "Pinto (2021). Original reference.",
    );
  });

  it("keeps jointly cited sources and does not attribute them to one author", function () {
    const entry: any = {
      author_year: "Pinto",
      quotation: "可能发生不适[23–24]。",
    };
    verifyCitation(entry, entry.quotation, refs);
    const output = render(
      { title: "Test", authors: [] },
      { cited_views: [entry] },
      "expanded",
    );
    assert.include(output, "### [23, 24] 联合引用");
    assert.include(output, "参考文献：[23] Pinto");
    assert.include(output, "参考文献：[24] Smith");
  });

  it("does not invent numbers for author-year citations or borrow distant markers", function () {
    const entry: any = {
      quotation: "可能发生不适。",
      reference_numbers: ["23"],
    };
    verifyCitation(
      entry,
      "Pinto (2021)认为可能发生不适。另一研究讨论别的问题[23]。",
      refs,
    );
    assert.isUndefined(entry.reference_numbers);
  });

  it("flags unmatched and ambiguously repeated citation numbers", function () {
    const entry: any = { quotation: "可能不适。" };
    verifyCitation(entry, "可能不适。[23] 其他段落：可能不适。[24]", refs);
    assert.isUndefined(entry.reference_numbers);
    assert.include(entry.context_warning, "多次");
    verifyCitation(entry, "可能不适。[99]", refs);
    assert.isUndefined(entry.reference_numbers);
    assert.include(entry.context_warning, "未能完整匹配");
  });

  it("keeps an independently labelled clarification only with nearby verbatim evidence", function () {
    const entry: any = {
      quotation: "这种现象可能引起不适。",
      clarification: {
        term: "这种现象",
        meaning: "视觉运动错觉",
        evidence: "研究讨论视觉运动错觉。",
      },
    };
    verifyCitation(entry, "研究讨论视觉运动错觉。这种现象可能引起不适。", []);
    assert.exists(entry.clarification);
    const output = render(
      { title: "Test", authors: [] },
      { cited_views: [entry] },
      "expanded",
    );
    assert.include(output, "> 这种现象可能引起不适。");
    assert.include(output, "指代说明（AI 整理）");
    assert.include(output, "未逐篇核验被引原文");
    entry.clarification.meaning = "不存在的机制";
    verifyCitation(entry, "研究讨论视觉运动错觉。这种现象可能引起不适。", []);
    assert.isUndefined(entry.clarification);
    assert.include(entry.context_warning, "缺少");
  });

  it("flags unresolved pronouns and renders every quote line as quotation", function () {
    const entry: any = { quotation: "这种现象可能引起不适。\n仍需验证。" };
    verifyCitation(entry, entry.quotation, []);
    assert.include(entry.context_warning, "指代");
    const output = render(
      { title: "Test", authors: [] },
      { cited_views: [entry] },
    );
    assert.include(output, "\n> 仍需验证。");
  });

  it("verifies numbers end to end and rejects rewritten quotations", async function () {
    const result = await runConciseAnalysis(
      "# 引言\n可能发生不适。[23]\n# 参考文献\n[23] Pinto (2021). Original reference.",
      async () => ({
        cited_views: [
          { quotation: "可能发生不适。" },
          { quotation: "必然发生不适。" },
        ],
      }),
    );
    assert.lengthOf(result.cited_views, 1);
    assert.deepEqual(result.cited_views[0].reference_numbers, ["23"]);
  });

  it("expands short ranges and rejects malformed or excessive ranges", function () {
    assert.deepEqual(citationNumbers("［23，24］[25-27]"), [
      "23",
      "24",
      "25",
      "26",
      "27",
    ]);
    assert.isEmpty(citationNumbers("[99-1][1-9999]"));
  });

  it("recognizes superscript and parenthesized numeric citation styles, not years", function () {
    assert.deepEqual(
      citationNumbers("观点¹²；另一个观点（23, 24）；年份（2021）"),
      ["1", "2", "23", "24"],
    );
    const entry: any = { quotation: "研究发现注意与绩效相关。" };
    verifyCitation(entry, "研究发现注意与绩效相关。¹", [
      "1. Author (2020). Evidence.",
    ]);
    assert.deepEqual(entry.reference_numbers, ["1"]);
    assert.equal(
      entry.numbered_references[0].reference,
      "Author (2020). Evidence.",
    );
  });
});
