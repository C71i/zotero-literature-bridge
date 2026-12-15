export class OutputLengthError extends Error {}

/** Parse only the final answer. Never substitute reasoning_content for it. */
export function parseDeepSeekAnalysis(response: any): Record<string, any> {
  const choice = response?.choices?.[0];
  const reason =
    typeof choice?.finish_reason === "string" ? choice.finish_reason : "未提供";
  const tokens = response?.usage?.completion_tokens;
  const details = `结束原因：${reason}${typeof tokens === "number" ? `；本次输出 token：${tokens}` : ""}`;
  if (!choice?.message)
    throw new Error(
      `DeepSeek 响应缺少最终消息（${details}）。请检查模型名称或稍后重试。`,
    );
  if (reason === "length") {
    throw new OutputLengthError(
      `DeepSeek 达到单次输出长度上限，分析未完成（${details}）。这不是账户余额不足；未保存截断结果。`,
    );
  }
  if (reason !== "stop" && reason !== "未提供") {
    throw new Error(
      `DeepSeek 未正常完成分析（${details}）。未保存不完整结果，请稍后重试。`,
    );
  }
  const content = choice.message.content;
  if (typeof content !== "string" || !content.trim()) {
    const reasoningOnly =
      typeof choice.message.reasoning_content === "string" &&
      choice.message.reasoning_content.trim();
    throw new Error(
      reasoningOnly
        ? `DeepSeek 只返回了推理过程，没有最终分析正文（${details}）。请使用支持非思考模式的模型，例如 deepseek-flash。`
        : `DeepSeek 返回的最终分析正文为空（${details}）。请稍后重试或检查模型名称。`,
    );
  }
  let analysis: any;
  try {
    analysis = JSON.parse(content);
  } catch {
    throw new Error(
      `DeepSeek 最终正文不是有效 JSON（${details}）。未保存结果，请重试。`,
    );
  }
  if (!analysis || typeof analysis !== "object" || Array.isArray(analysis)) {
    throw new Error("DeepSeek 分析应为 JSON 对象，实际返回格式不符。");
  }
  const fields = [
    "introduction_logic",
    "concepts",
    "cited_views",
    "research_question",
    "research_design",
    "sample_context",
    "measures",
    "paradigms",
    "tasks",
    "statistical_methods",
    "key_findings",
    "contribution",
    "limitations",
    "physiology_notes",
    "uncertainties",
  ];
  if (!fields.some((key) => Object.hasOwn(analysis, key))) {
    throw new Error("DeepSeek 返回的 JSON 缺少文献分析字段，未保存空白分析。");
  }
  const textFields = new Set([
    "introduction_logic",
    "research_question",
    "research_design",
    "sample_context",
    "measures",
    "paradigms",
    "tasks",
    "statistical_methods",
    "contribution",
    "limitations",
    "uncertainties",
  ]);
  for (const key of fields) {
    const value = analysis[key];
    if (value === undefined) continue;
    if (value === null) analysis[key] = [];
    else if (Array.isArray(value)) continue;
    else if (textFields.has(key) && typeof value === "string")
      analysis[key] = value.trim() ? [value.trim()] : [];
    else if (
      !textFields.has(key) &&
      typeof value === "object" &&
      !Array.isArray(value)
    )
      analysis[key] = [value];
    else throw new Error(`DeepSeek 分析字段 ${key} 格式错误，应为数组。`);
  }
  return analysis;
}
