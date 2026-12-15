import { assert } from "chai";
import { parseDeepSeekAnalysis } from "../src/modules/deepseekResponse";

describe("DeepSeek final response validation", function () {
  const response = (content: unknown, reason = "stop", reasoning = "") => ({
    choices: [
      {
        finish_reason: reason,
        message: { content, reasoning_content: reasoning },
      },
    ],
    usage: { completion_tokens: 8192 },
  });
  it("accepts a completed structured answer", function () {
    assert.deepEqual(
      parseDeepSeekAnalysis(response(' {"introduction_logic":["结果"]} ')),
      { introduction_logic: ["结果"] },
    );
  });
  it("identifies token exhaustion even when only reasoning was returned", function () {
    assert.throws(
      () => parseDeepSeekAnalysis(response("", "length", "internal reasoning")),
      "单次输出长度上限",
    );
  });
  it("never saves a truncated answer even if its JSON happens to be valid", function () {
    assert.throws(
      () => parseDeepSeekAnalysis(response('{"tasks":[]}', "length")),
      "未保存截断结果",
    );
  });
  it("never uses reasoning as the final answer", function () {
    assert.throws(
      () => parseDeepSeekAnalysis(response(null, "stop", '{"tasks":[]}')),
      "只返回了推理过程",
    );
  });
  it("distinguishes empty content and missing message", function () {
    assert.throws(() => parseDeepSeekAnalysis(response("  ")), "正文为空");
    assert.throws(() => parseDeepSeekAnalysis({ choices: [] }), "缺少最终消息");
  });
  it("rejects interrupted or invalid structured results", function () {
    assert.throws(
      () =>
        parseDeepSeekAnalysis(
          response('{"tasks":[]}', "insufficient_system_resource"),
        ),
      "未正常完成",
    );
    assert.throws(
      () => parseDeepSeekAnalysis(response("not json")),
      "不是有效 JSON",
    );
    assert.throws(
      () => parseDeepSeekAnalysis(response("{}")),
      "缺少文献分析字段",
    );
    assert.throws(
      () => parseDeepSeekAnalysis(response('{"tasks":42}')),
      "应为数组",
    );
  });
  it("normalizes unambiguous scalar fields without losing the answer", function () {
    assert.deepEqual(
      parseDeepSeekAnalysis(
        response(
          '{"research_question":"研究什么？","tasks":"","limitations":null}',
        ),
      ),
      { research_question: ["研究什么？"], tasks: [], limitations: [] },
    );
    assert.deepEqual(
      parseDeepSeekAnalysis(
        response('{"key_findings":{"finding":"结果","statistics":""}}'),
      ),
      { key_findings: [{ finding: "结果", statistics: "" }] },
    );
    assert.throws(
      () =>
        parseDeepSeekAnalysis(response('{"research_question":{"guess":"?"}}')),
      "应为数组",
    );
  });
});
