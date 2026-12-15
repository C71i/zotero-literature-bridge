import { getPref } from "../utils/prefs";

export const DEFAULT_AI_API_URL = "https://api.deepseek.com/chat/completions";
export const DEFAULT_AI_MODEL = "deepseek-flash";

/**
 * Accept either a base URL (including /v1) or a complete chat completions URL.
 * Keeps the existing DeepSeek default endpoint unchanged.
 */
export function normalizeAiApiUrl(input: string): string {
  const raw = (input || "").trim() || DEFAULT_AI_API_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      "AI API 请求地址无效：请填写完整的 http(s):// 地址，例如 https://your-api-endpoint.com/v1。",
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("AI API 请求地址仅支持 http:// 或 https://。");
  }
  if (url.username || url.password) {
    throw new Error("AI API 请求地址不应包含用户名或密码，请将密钥填写在 API Key 栏。");
  }
  url.hash = "";
  const path = url.pathname.replace(/\/+$/, "");
  if (!/\/chat\/completions$/i.test(path)) {
    url.pathname = path
      ? `${path}/chat/completions`
      : url.hostname.toLowerCase() === "api.deepseek.com"
        ? "/chat/completions"
        : "/v1/chat/completions";
  }
  return url.toString();
}

export function isOfficialDeepSeek(endpoint: string): boolean {
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    return host === "api.deepseek.com" || host.endsWith(".deepseek.com");
  } catch {
    return false;
  }
}

export function getAiEndpoint(): string {
  return normalizeAiApiUrl(getPref("apiBaseUrl") || DEFAULT_AI_API_URL);
}

export function getAiApiKey(): string {
  return (getPref("deepseekApiKey") || "").trim();
}

export function getAiModel(): string {
  return (getPref("deepseekModel") || DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL;
}

export function getAiReasoningEffort(): string {
  const value = String(getPref("apiReasoningEffort") || "none")
    .trim()
    .toLowerCase();
  return ["none", "auto", "low", "medium", "high"].includes(value)
    ? value
    : "none";
}

/** DeepSeek needs a key; local/open compatible endpoints may be keyless. */
export function assertAiConfiguration(): string {
  const endpoint = getAiEndpoint();
  if (!getAiApiKey() && isOfficialDeepSeek(endpoint)) {
    throw new Error("请先在文献梳理助手设置中填写 AI API Key。");
  }
  return endpoint;
}

/** Never show query parameters, because some endpoints put credentials there. */
export function displayAiEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    return `${url.origin}${url.pathname}`;
  } catch {
    return endpoint;
  }
}
