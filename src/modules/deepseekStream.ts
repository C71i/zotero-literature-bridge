import {
  DEFAULT_AI_MODEL,
  displayAiEndpoint,
  getAiApiKey,
  getAiEndpoint,
  getAiModel,
  getAiReasoningEffort,
  isOfficialDeepSeek,
} from "./aiApi";
import { DiagnosticLog, errorCode } from "./errorLog";

export class RequestControl {
  diagnostics = new DiagnosticLog("analysis");
  cancelled = false;
  abort?: () => void;
  cancel() {
    this.cancelled = true;
    this.abort?.();
  }
  check() {
    if (this.cancelled) {
      throw new Error(
        "已取消；未保存不完整结果。服务端是否停止及计费以服务商为准。",
      );
    }
  }
}

function contentText(value: any): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) =>
        typeof part === "string"
          ? part
          : part && typeof part.text === "string"
            ? part.text
            : "",
      )
      .join("");
  }
  return "";
}

function errorText(value: any): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    for (const key of ["message", "msg", "detail", "code"]) {
      if (typeof value[key] === "string" || typeof value[key] === "number") {
        return String(value[key]);
      }
    }
  }
  return "";
}

/** Keep useful provider errors without echoing keys or huge response bodies. */
export function sanitizeApiErrorText(value: any, secret = ""): string {
  let text = errorText(value).replace(/\s+/g, " ").trim();
  if (secret) text = text.split(secret).join("[redacted]");
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-[redacted]");
  return text.slice(0, 240);
}

/** Support standard non-stream Chat Completions JSON as well as streamed deltas. */
export function normalizeCompletion(payload: any): any {
  if (!payload || typeof payload !== "object") {
    throw new Error("AI 服务返回格式无效。");
  }
  if (payload.error) {
    throw new Error(
      `AI 服务返回错误：${sanitizeApiErrorText(payload.error) || "请检查接口设置"}。`,
    );
  }
  if (!Array.isArray(payload.choices)) return payload;
  return {
    ...payload,
    choices: payload.choices.map((choice: any) => {
      const message = choice?.message;
      const content = contentText(message?.content ?? choice?.delta?.content);
      const finish =
        typeof choice?.finish_reason === "string" &&
        choice.finish_reason.trim()
          ? choice.finish_reason
          : undefined;
      return {
        ...choice,
        message: message
          ? { ...message, content }
          : choice?.delta
            ? { ...choice.delta, content }
            : undefined,
        finish_reason: finish || (content ? "stop" : choice?.finish_reason),
      };
    }),
  };
}

export class SSEAnswer {
  comments = 0;
  dataEvents = 0;
  unknownLines = 0;
  unknownEvents = 0;
  reasoningChars = 0;
  buffer = "";
  content = "";
  reason: string | null = null;
  done = false;
  usage: any;
  push(text: string) {
    this.buffer += text;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.startsWith("data:")) {
        if (line.startsWith(":")) this.comments++;
        else if (line.trim()) this.unknownLines++;
        continue;
      }
      this.dataEvents++;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") {
        this.done = true;
        continue;
      }
      if (this.done) throw new Error("AI 流结束后出现额外数据，未保存结果。");
      let value: any;
      try {
        value = JSON.parse(data);
      } catch {
        throw new Error("AI 流数据格式错误，未保存结果。");
      }
      if (value.error) {
        throw new Error(
          `AI 流返回服务错误：${sanitizeApiErrorText(value.error) || "请检查接口设置"}。`,
        );
      }
      const choice = value.choices?.[0];
      if (typeof choice?.delta?.reasoning_content === "string") {
        this.reasoningChars += choice.delta.reasoning_content.length;
      } else if (typeof choice?.delta?.reasoning === "string") {
        this.reasoningChars += choice.delta.reasoning.length;
      }
      if (!choice && !value.usage) this.unknownEvents++;
      const deltaText = contentText(choice?.delta?.content);
      if (deltaText) this.content += deltaText;
      else if (!choice?.delta && choice?.message) {
        const messageText = contentText(choice.message.content);
        if (messageText) this.content += messageText;
      }
      if (choice?.finish_reason) this.reason = choice.finish_reason;
      if (value.usage) this.usage = value.usage;
      if (this.content.length > 500000) {
        throw new Error("响应异常过长，已停止接收。");
      }
      if (this.content.length > 2048 && !this.content.trim()) {
        throw new Error(
          "模型持续输出空白，已停止请求；请检查 JSON 提示或模型。",
        );
      }
    }
  }
  result() {
    this.push("\n");
    if (!this.done && !this.reason) {
      throw new Error("AI 响应流提前断开，未保存不完整结果。");
    }
    const reason = this.reason || "stop";
    this.reason = reason;
    return {
      choices: [{ message: { content: this.content }, finish_reason: reason }],
      usage: this.usage,
    };
  }
}

export async function streamCompletion(
  body: Record<string, any>,
  report: (message: string) => void,
  control = new RequestControl(),
  limits = { first: 180000, idle: 90000, total: 600000 },
  explicitUrl?: string,
) {
  control.check();
  const endpoint = explicitUrl ?? getAiEndpoint();
  if (!/^https?:\/\//i.test(endpoint)) {
    throw new Error(
      "AI API 请求地址无效：请在设置中填写完整的 http(s):// 地址。",
    );
  }
  const key = getAiApiKey();
  if (!key && isOfficialDeepSeek(endpoint)) {
    throw new Error("请先填写 AI API Key。");
  }
  const state = new SSEAnswer();
  const start = Date.now();
  const diagnostic = control.diagnostics.request();
  let lastContent = start;
  let rawOffset = 0;
  let received = false;
  let mode: "unknown" | "sse" | "json" = "unknown";
  let xhr: XMLHttpRequest | undefined;
  let failure: Error | undefined;

  const snapshot = () => {
    diagnostic.elapsedMs = Date.now() - start;
    diagnostic.contentChars = state.content.length;
    diagnostic.reasoningChars = state.reasoningChars;
    diagnostic.comments = state.comments;
    diagnostic.dataEvents = state.dataEvents;
    diagnostic.unknownLines = state.unknownLines;
    diagnostic.unknownEvents = state.unknownEvents;
    diagnostic.done = state.done;
    diagnostic.finish = ["stop", "length", "content_filter", "tool_calls"].includes(
      state.reason || "",
    )
      ? state.reason!
      : state.reason
        ? "other"
        : "none";
    if (state.content.trim() && diagnostic.firstContentMs === null) {
      diagnostic.firstContentMs = Date.now() - start;
    }
    if (xhr && xhr.readyState >= 2) {
      if (xhr.status) diagnostic.httpStatus = xhr.status;
      const type = (xhr.getResponseHeader("Content-Type") || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (type) {
        diagnostic.responseType =
          type === "text/event-stream"
            ? "sse"
            : type === "application/json"
              ? "json"
              : type === "text/html"
                ? "html"
                : "other";
      }
    }
  };
  const stop = (error: Error) => {
    failure ||= error;
    snapshot();
    diagnostic.failure = errorCode(error);
    xhr?.abort();
  };
  const detectMode = (
    text: string,
    contentType: string,
  ): "unknown" | "sse" | "json" => {
    if (mode !== "unknown") return mode;
    const trimmed = text.trimStart();
    if (trimmed.startsWith("{")) mode = "json";
    else if (
      trimmed.startsWith("data:") ||
      trimmed.startsWith(":") ||
      contentType.includes("text/event-stream")
    )
      mode = "sse";
    else if (contentType.includes("json")) mode = "json";
    return mode;
  };
  const consume = () => {
    if (!xhr || xhr.status < 200 || xhr.status >= 300) return;
    const text = xhr.responseText || "";
    if (text.length > 2_000_000) {
      stop(new Error("响应流异常过长，已停止。"));
      return;
    }
    const delta = text.slice(rawOffset);
    rawOffset = text.length;
    diagnostic.receivedChars = rawOffset;
    if (!delta) return;
    if (diagnostic.firstDataMs === null) {
      diagnostic.firstDataMs = Date.now() - start;
    }
    received = true;
    mode = detectMode(
      text,
      (xhr.getResponseHeader("Content-Type") || "").toLowerCase(),
    );
    if (mode === "json") return;
    try {
      const before = state.content.length;
      state.push(delta);
      if (state.content.length > before && state.content.trim()) {
        lastContent = Date.now();
      }
      snapshot();
    } catch (error) {
      stop(error as Error);
    }
  };
  const tick = () => {
    const now = Date.now();
    const meaningful = !!state.content.trim();
    report(
      `${
        meaningful
          ? `正在接收正文：${state.content.length} 字符`
          : mode === "json"
            ? "等待完整 JSON 响应"
            : received
              ? "已收到数据/保活，尚无有效正文"
              : "等待首个响应（尚未收到数据）"
      }；请求已用 ${Math.floor((now - start) / 1000)} 秒${
        now - start > 60000 && !meaningful ? "，等待较久" : ""
      }。首段上限 ${limits.first / 1000} 秒，正文停滞上限 ${limits.idle / 1000} 秒。`,
    );
    if (!meaningful && now - start >= limits.first) {
      stop(
        new Error(
          `等待有效正文超时（${limits.first / 1000} 秒；${received ? "收到数据但无有效正文" : "未收到数据"}），未自动重试。`,
        ),
      );
    } else if (meaningful && now - lastContent >= limits.idle) {
      stop(
        new Error(
          "正文接收停滞，已中止请求；未保存不完整结果。",
        ),
      );
    }
  };
  const timer = setInterval(tick, Math.min(1000, limits.first, limits.idle));
  control.abort = () =>
    stop(
      new Error(
        "已取消请求；未保存不完整结果。服务端是否停止及计费以服务商为准。",
      ),
    );
  try {
    tick();
    const payload: Record<string, any> = { ...body, stream: true };
    // DeepSeek-specific fields are omitted for third-party compatible APIs.
    if (!isOfficialDeepSeek(endpoint)) {
      delete payload.thinking;
      delete payload.response_format;
      const effort = getAiReasoningEffort();
      if (effort !== "auto") payload.reasoning_effort = effort;
    }
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (key) headers.Authorization = `Bearer ${key}`;
    const response = await Zotero.HTTP.request("POST", endpoint, {
      headers,
      body: JSON.stringify(payload),
      responseType: "text",
      timeout: limits.total,
      successCodes: false,
      errorDelayMax: 0,
      requestObserver: (request: XMLHttpRequest) => {
        xhr = request;
        xhr.addEventListener("progress", consume);
      },
    });
    if (failure) throw failure;
    diagnostic.httpStatus = response.status;
    control.check();
    const responseBody = response.responseText || "";
    if (response.status === 0) {
      throw new Error(
        "AI API 请求未收到 HTTP 响应（状态 0）；请检查网络、代理或接口地址。",
      );
    }
    if (response.status < 200 || response.status >= 300) {
      let detail = "";
      try {
        const parsed = JSON.parse(responseBody);
        detail = sanitizeApiErrorText(
          parsed?.error ?? parsed?.message ?? parsed,
          key,
        );
      } catch {
        detail = sanitizeApiErrorText(responseBody, key);
      }
      const hints: Record<number, string> = {
        400: "请求参数、模型名称或接口能力不匹配",
        401: "API Key 验证失败或未提供",
        402: "账户余额不足",
        403: "无权访问该模型或接口",
        404: "接口地址不存在，请检查 API 请求地址",
        429: "服务限流",
        500: "服务端错误",
        502: "网关错误",
        503: "服务暂不可用",
      };
      throw new Error(
        `AI API HTTP ${response.status}：${hints[response.status] || "服务拒绝请求"}${detail ? `（${detail}）` : ""}。`,
      );
    }
    const contentType =
      typeof response.getResponseHeader === "function"
        ? (response.getResponseHeader("Content-Type") || "").toLowerCase()
        : "";
    mode = detectMode(responseBody, contentType);
    if (mode === "json") {
      let parsed: any;
      try {
        parsed = JSON.parse(responseBody.trim());
      } catch {
        throw new Error("AI 服务返回了无法解析的 JSON。");
      }
      const normalized = normalizeCompletion(parsed);
      const content = contentText(
        normalized?.choices?.[0]?.message?.content,
      );
      if (content) {
        state.content = content;
        diagnostic.contentChars = content.length;
        if (diagnostic.firstContentMs === null) {
          diagnostic.firstContentMs = Date.now() - start;
        }
        lastContent = Date.now();
      }
      state.reason = normalized?.choices?.[0]?.finish_reason || null;
      state.done = true;
      diagnostic.receivedChars = responseBody.length;
      if (!diagnostic.firstDataMs && responseBody.length) {
        diagnostic.firstDataMs = Date.now() - start;
      }
      snapshot();
      return normalized;
    }
    const tail = responseBody.slice(rawOffset);
    if (tail) state.push(tail);
    diagnostic.receivedChars = responseBody.length;
    if (!diagnostic.firstDataMs && responseBody.length) {
      diagnostic.firstDataMs = Date.now() - start;
    }
    const result = state.result();
    snapshot();
    return result;
  } catch (error) {
    diagnostic.failure = errorCode(failure || error);
    if (failure) throw failure;
    control.check();
    if (/timed out|timeout/i.test(String(error))) {
      throw new Error(
        `AI API 请求超过总时限 ${limits.total / 1000} 秒，未自动重试。`,
      );
    }
    if (
      error instanceof Error &&
      /AI|DeepSeek|流|响应|模型|地址|HTTP/.test(error.message)
    ) {
      throw error;
    }
    throw new Error(
      "AI API 网络请求未完成（连接、TLS 或网络中断）；请检查 API 请求地址并运行短请求测试。",
    );
  } finally {
    snapshot();
    clearInterval(timer);
    xhr?.removeEventListener("progress", consume);
    control.abort = undefined;
  }
}

export async function testAiConnection(
  report: (message: string) => void,
  control: RequestControl,
) {
  const start = Date.now();
  const model = getAiModel();
  const endpoint = getAiEndpoint();
  const response = await streamCompletion(
    {
      model,
      max_tokens: 16,
      messages: [{ role: "user", content: "Reply only OK." }],
    },
    report,
    control,
    { first: 30000, idle: 15000, total: 45000 },
  );
  const content = String(
    response?.choices?.[0]?.message?.content || "",
  ).trim();
  if (
    response?.choices?.[0]?.finish_reason !== "stop" ||
    content.replace(/[.!。！]+$/, "").toUpperCase() !== "OK"
  ) {
    throw new Error("API 已返回，但未按短测试要求完成；请检查模型名称和接口兼容性。");
  }
  return `短请求测试成功，用时 ${((Date.now() - start) / 1000).toFixed(1)} 秒。模型：${model}。接口：${displayAiEndpoint(endpoint)}。这仅验证短请求，不保证长文速度。`;
}

export const testDeepSeek = testAiConnection;
