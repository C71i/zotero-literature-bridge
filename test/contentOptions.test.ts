import { assert } from "chai";
import {
  fieldsForAnalysis,
  normalizedCitationLimit,
  type ContentOptions,
} from "../src/modules/contentOptions";
import { runConciseAnalysis } from "../src/modules/conciseAnalysis";

describe("Content preferences", function () {
  const options: ContentOptions = {
    profile: "combined",
    definitions: true,
    introduction: false,
    citations: false,
    methodNames: false,
    physiology: false,
    limitations: false,
    citationLimit: 3,
  };

  it("removes disabled fields only from full analysis", function () {
    const fields = fieldsForAnalysis("all", options);
    assert.include(fields, "research_question");
    assert.include(fields, "key_findings");
    for (const disabled of [
      "introduction_logic",
      "cited_views",
      "measures",
      "tasks",
      "statistical_methods",
      "physiology_notes",
      "limitations",
    ])
      assert.notInclude(fields, disabled);
    assert.include(fieldsForAnalysis("citations", options), "cited_views");
  });

  it("defaults to reusable material fields without whole-paper summary", function () {
    const fields = fieldsForAnalysis("all", {
      ...options,
      profile: "concepts",
      citations: true,
      methodNames: true,
      physiology: true,
    });
    assert.includeMembers(fields, [
      "concepts",
      "cited_views",
      "paradigms",
      "physiology_notes",
    ]);
    assert.notInclude(fields, "research_question");
    assert.notInclude(fields, "key_findings");
    assert.notInclude(fields, "introduction_logic");
    assert.deepEqual(fieldsForAnalysis("concepts", options), [
      "concepts",
      "uncertainties",
    ]);
  });

  it("bounds citation limit and ignores unwanted response fields", async function () {
    assert.equal(normalizedCitationLimit("8"), 8);
    assert.equal(normalizedCitationLimit("500"), 5);
    assert.equal(normalizedCitationLimit("custom", "12"), 12);
    assert.equal(normalizedCitationLimit("custom", "0"), 5);
    assert.isNull(normalizedCitationLimit("unlimited"));
    const result = await runConciseAnalysis(
      "# 引言\n\n有研究问题。",
      async () => ({
        research_question: ["有研究问题。"],
        cited_views: [{ author_year: "Fake", quotation: "有研究问题。" }],
      }),
      undefined,
      { fields: ["research_question"], citationLimit: 3 },
    );
    assert.deepEqual(result.research_question, ["有研究问题。"]);
    assert.isEmpty(result.cited_views || []);
  });

  it("does not truncate citations when the user removes the plugin cap", async function () {
    const citations = Array.from({ length: 9 }, (_, index) => ({
      author_year: `Author ${index + 1}`,
      quotation: `证据${index + 1}。`,
    }));
    const source =
      "## 引言\n\n" + citations.map((entry) => entry.quotation).join("\n");
    const result = await runConciseAnalysis(
      source,
      async () => ({ cited_views: citations }),
      undefined,
      { scope: "citations", citationLimit: null },
    );
    assert.lengthOf(result.cited_views, 9);
  });
});
