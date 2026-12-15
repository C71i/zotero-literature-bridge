import { assert } from "chai";
import {
  prepareText,
  splitText,
  selectReferences,
  runConciseAnalysis,
} from "../src/modules/conciseAnalysis";
import { OutputLengthError } from "../src/modules/deepseekResponse";
import { render } from "../src/modules/analysis";
import { CONCEPT_PROMPT } from "../src/modules/conciseAnalysis";

describe("Concise evidence-based template", function () {
  it("keeps concept extraction separate from study summaries", function () {
    assert.include(CONCEPT_PROMPT, "concepts");
    assert.notInclude(CONCEPT_PROMPT, "key_findings");
    assert.notInclude(CONCEPT_PROMPT, "research_question");
    const output = render(
      { title: "论文", authors: [], zoteroURI: "test" },
      {
        concepts: [
          {
            name: "空间定向",
            definition: "确定自身方位",
            quotation: "空间定向是确定自身方位。",
          },
        ],
        paradigms: ["心理旋转范式"],
        research_question: ["不应出现在概念模式"],
        key_findings: [{ finding: "不应出现的结果" }],
      },
      "compact",
      "concepts",
    );
    assert.include(output, "## 概念与界定");
    assert.include(output, "[[心理旋转范式]]");
    assert.notInclude(output, "不应出现在概念模式");
    assert.notInclude(output, "不应出现的结果");
    assert.notInclude(output, "## 快速阅读");
  });

  it("drops concept definitions without a verbatim source excerpt", async function () {
    const result = await runConciseAnalysis(
      "## 引言\n\n空间定向是确定自身方位。",
      async () => ({
        concepts: [
          {
            name: "空间定向",
            definition: "确定自身方位",
            quotation: "空间定向是确定自身方位。",
          },
          {
            name: "想象概念",
            definition: "无依据",
            quotation: "原文根本没有这句话。",
          },
        ],
      }),
      undefined,
      { fields: ["concepts", "uncertainties"], profile: "concepts" },
    );
    assert.lengthOf(result.concepts, 1);
    assert.equal(result.concepts[0].name, "空间定向");
    assert.isNotEmpty(result.uncertainties);
  });
  it("splits without dropping any prose", function () {
    const text = "# 引言\n" + "段落证据。\n".repeat(4000) + "最后一条证据";
    const parts = splitText(text);
    assert.equal(parts.join(""), text);
    assert.isTrue(parts.every((part) => part.length <= 9000));
  });

  it("separates references but retains subsequent appendices", function () {
    const document = prepareText(
      "# 引言\n观点[2]\n# 参考文献\n[1] Smith (2020). A.\n[2] 鲍梦玲 (2014). B.\n# 附录\n附录证据",
    );
    assert.include(document.body, "附录证据");
    assert.notInclude(document.body, "Smith");
    assert.deepEqual(selectReferences("观点[2]", document.references), [
      "[2] 鲍梦玲 (2014). B.",
    ]);
    assert.lengthOf(selectReferences("鲍梦玲发现", document.references), 1);
  });

  it("recognizes alternate reference headings and numbered citation styles", function () {
    const document = prepareText(
      "# 正文\n作者提出观点（2）。\n# 参考资料\n(1) A (2020). One.\n(2) B (2021). Two.",
    );
    assert.deepEqual(
      selectReferences("作者提出观点（2）。", document.references),
      ["(2) B (2021). Two."],
    );
  });

  it("recovers a length failure by splitting, and deduplicates outputs", async function () {
    let calls = 0;
    const result = await runConciseAnalysis(
      "# 引言\n" + "证据。".repeat(1500),
      async () => {
        if (++calls === 1) throw new OutputLengthError("truncated");
        return { tasks: ["Stroop"], introduction_logic: ["简明要点"] };
      },
    );
    assert.isAbove(calls, 1);
    assert.deepEqual(result.tasks, ["Stroop"]);
    assert.deepEqual(result.introduction_logic, ["简明要点"]);
  });

  it("does not retry unrelated service failures", async function () {
    let calls = 0;
    try {
      await runConciseAnalysis("证据".repeat(3000), async () => {
        calls++;
        throw new Error("authentication");
      });
      assert.fail("Expected failure");
    } catch (error) {
      assert.include(String(error), "authentication");
    }
    assert.equal(calls, 1);
  });

  it("does one compact targeted review when methods are missed despite source cues", async function () {
    let calls = 0;
    const result = await runConciseAnalysis(
      "## 引言\n\nPinto（2020）提出相关理论。\n\n## 研究方法\n\n采用探索性因素分析编制心理旋转测验。",
      async (input) => {
        calls++;
        if (calls === 1)
          return {
            research_design: [],
            paradigms: [],
            tasks: [],
            statistical_methods: [],
          };
        assert.include(input, "定向复查");
        assert.include(input, "探索性因素分析");
        return {
          research_design: ["测验编制"],
          tasks: ["心理旋转测验"],
          statistical_methods: ["探索性因素分析"],
        };
      },
    );
    assert.equal(calls, 2);
    assert.deepEqual(result.tasks, ["心理旋转测验"]);
    assert.equal(result.coverage.requests, 2);
  });

  it("rejects unsupported citation DOI and physiology evidence", async function () {
    const result = await runConciseAnalysis(
      "# 引言\n患者有过迷路现象。",
      async () => ({
        cited_views: [
          {
            author_year: "作者",
            quotation: "患者有过迷路现象。",
            doi: "10.9999/invented",
          },
        ],
        physiology_notes: [{ name: "假设", discussion: "没有出现过的推理" }],
      }),
    );
    assert.isEmpty(result.physiology_notes);
    assert.isUndefined(result.cited_views[0].doi);
    assert.isNotEmpty(result.uncertainties);
  });

  it("renders one reference, no repeated summary, and method names only", function () {
    const text = render(
      { title: "论文", authors: [], year: "2024", zoteroURI: "test" },
      {
        cited_views: [
          {
            author_year: "作者",
            claim: "该理论解释了空间寻路中的认知过程。",
            theory: "认知地图理论",
            data: "样本中64%曾迷路",
            quotation: "原文观点",
            summary_zh: "不要重复这句",
            reference: "唯一参考文献",
            apa: "重复APA",
          },
        ],
        tasks: ["Stroop", "Stroop"],
      },
    );
    assert.include(text, "> 原文观点");
    assert.include(text, "理论：认知地图理论");
    assert.include(text, "数据：样本中64%曾迷路");
    assert.include(text, "出处：唯一参考文献");
    assert.notInclude(text, "不要重复这句");
    assert.notInclude(text, "重复APA");
    assert.notInclude(text, "APA：");
    assert.equal(text.split("[[Stroop]]").length - 1, 1);
  });

  it("does not repeat a Chinese quote as a separate claim and data", function () {
    const quote = "鲍梦玲发现64%的患者曾迷路，82%认为与导向标识有关。";
    const text = render(
      { title: "论文", authors: [], zoteroURI: "test" },
      {
        cited_views: [
          {
            author_year: "鲍梦玲，2014",
            claim: "多数患者迷路，且认为与标识有关。",
            data: "64%的患者曾迷路，82%认为与导向标识有关。",
            quotation: quote,
            reference: "鲍梦玲. (2014). 原文著录。",
          },
        ],
      },
    );
    assert.include(text, `> ${quote}`);
    assert.notInclude(text, "- 观点：");
    assert.notInclude(text, "- 数据：");
    assert.notInclude(text, "多数患者迷路");
    assert.include(text, "出处：鲍梦玲. (2014). 原文著录。");
  });

  it("keeps the quotation when optional cited data has the wrong type", async function () {
    const quote = "该研究指出空间线索有助于寻路。";
    const cached = {
      cited_views: [
        {
          author_year: "作者，2020",
          quotation: quote,
          data: { percentage: 64 },
          theory: ["认知地图"],
          doi: { value: "10.invalid/example" },
        },
      ],
    };
    const result = await runConciseAnalysis(
      `## 引言\n\n${quote}`,
      async () => {
        throw new Error("A cached result should not be resent");
      },
      undefined,
      { scope: "citations", store: { get: () => cached, put: async () => {} } },
    );
    assert.lengthOf(result.cited_views, 1);
    assert.isUndefined(result.cited_views[0].data);
    const output = render(
      { title: "论文", authors: [], zoteroURI: "test" },
      result,
      "compact",
      "concepts",
    );
    assert.include(output, `> ${quote}`);
    assert.notInclude(output, "[object Object]");
    const direct = render(
      { title: "论文", authors: [], zoteroURI: "test" },
      cached as any,
      "compact",
      "concepts",
    );
    assert.include(direct, `> ${quote}`);
    assert.notInclude(direct, "[object Object]");
  });

  it("renders a compact reading card and omits unreported sections", function () {
    const output = render(
      { title: "测验论文", authors: [] },
      {
        research_design: ["测验编制", "心理测量学验证"],
        tasks: ["心理旋转"],
        paradigms: [],
        statistical_methods: [],
        cited_views: [],
        coverage: {
          scope: "all",
          completed: 2,
          reused: 0,
          requests: 2,
          status: "complete",
        },
      },
    );
    assert.include(output, "## 快速阅读");
    assert.include(output, "测验编制");
    assert.include(output, "[[心理旋转]]");
    assert.notInclude(output, "## 关键生理内容");
    assert.notInclude(output, "## 值得回查的观点、理论与数据");
  });

  it("does not append long evidence windows in concise mode", function () {
    const output = render(
      { title: "论文", authors: [] },
      {
        cited_views: [
          {
            author_year: "Author (2020)",
            quotation: "短原文证据。",
            claim: "观点简述。",
            evidence: {
              id: "evidence-1",
              text: "很长的原文上下文",
              ambiguous: false,
            },
          },
        ],
      },
    );
    assert.include(output, "> 短原文证据。");
    assert.notInclude(output, "原文上下文");
    assert.notInclude(output, "evidence-1");
  });

  it("renders core study and findings without splitting into many sections", function () {
    const output = render(
      { title: "研究论文", authors: [], year: "2024" },
      {
        research_question: ["飞行经验是否与空间定向相关？"],
        sample_context: ["飞行学员，n=64"],
        measures: ["航线飞行能力倾向测验"],
        key_findings: [
          {
            finding: "两者呈正相关",
            statistics: "r=.42, p<.01",
            location: "结果",
          },
        ],
        limitations: ["样本范围有限。"],
        contribution: ["为航线飞行人员选拔提供工具。"],
      },
    );
    assert.include(output, "飞行学员，n=64");
    assert.include(output, "航线飞行能力倾向测验");
    assert.include(output, "r=.42, p<.01");
    assert.include(output, "作者指出的局限");
    assert.include(output, "为航线飞行人员选拔提供工具");
    assert.notInclude(output, "## 假设");
  });

  it("keeps the configured concise author-limit list", async function () {
    const output = await runConciseAnalysis(
      "## 讨论\n\n作者指出样本来自单一地区。",
      async () => ({
        limitations: ["样本来自单一地区。", "需要更多研究。"],
      }),
    );
    assert.deepEqual(output.limitations, [
      "样本来自单一地区。",
      "需要更多研究。",
    ]);
  });
});
