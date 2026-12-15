import { getPref } from "../utils/prefs";
import { DiagnosticLog, errorCode } from "./errorLog";

export class RequestControl {
  diagnostics = new DiagnosticLog("analysis");
  cancelled = false;
  abort?: () => void;
  cancel() { this.cancelled = true; this.abort?.(); }
  check() { if (this.cancelled) throw new Error("已取消；未保存不完整结果。服务端是否停止及计费以服务商为准。"); }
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
      if (data === "[DONE]") { this.done = true; continue; }
      if (this.done) throw new Error("流结束后出现额外数据，未保存结果。");
      let value: any;
      try { value = JSON.parse(data); } catch { throw new Error("DeepSeek 流数据格式错误，未保存结果。"); }
      if (value.error) throw new Error("DeepSeek 流返回服务错误，未保存结果。");
      const choice = value.choices?.[0];
      if (typeof choice?.delta?.reasoning_content === "string") this.reasoningChars += choice.delta.reasoning_content.length;
      if (!choice && !value.usage) this.unknownEvents++;
      if (typeof choice?.delta?.content === "string") this.content += choice.delta.content;
      if (choice?.finish_reason) this.reason = choice.finish_reason;
      if (value.usage) this.usage = value.usage;
      if (this.content.length > 500000) throw new Error("响应异常过长，已停止接收。");
      if (this.content.length > 2048 && !this.content.trim()) throw new Error("模型持续输出空白，已停止请求；请检查 JSON 提示或模型。");
    }
  }
  result() {
    this.push("\n");
    if (!this.done || !this.reason) throw new Error("DeepSeek 响应流提前断开，未保存不完整结果。");
    return { choices: [{ message: { content: this.content }, finish_reason: this.reason }], usage: this.usage };
  }
}

export async function streamCompletion(
  body: Record<string, any>, report: (message: string) => void,
  control = new RequestControl(),
  limits = { first: 180000, idle: 90000, total: 600000 },
  url = "https://api.deepseek.com/chat/completions",
) {
  control.check();
  const key = getPref("deepseekApiKey").trim();
  if (!key) throw new Error("请先填写 DeepSeek API Key。");
  const state = new SSEAnswer();
  const start = Date.now();
  const diagnostic = control.diagnostics.request();
  let lastContent = start, offset = 0, received = false;
  let xhr: XMLHttpRequest | undefined;
  let failure: Error | undefined;
  const snapshot = () => {
    diagnostic.elapsedMs = Date.now() - start;
    diagnostic.contentChars = state.content.length; diagnostic.reasoningChars = state.reasoningChars;
    diagnostic.comments = state.comments; diagnostic.dataEvents = state.dataEvents;
    diagnostic.unknownLines = state.unknownLines; diagnostic.unknownEvents = state.unknownEvents;
    diagnostic.done = state.done;
    diagnostic.finish = ["stop", "length", "content_filter", "tool_calls"].includes(state.reason || "") ? state.reason! : state.reason ? "other" : "none";
    if (state.content.trim() && diagnostic.firstContentMs === null) diagnostic.firstContentMs = Date.now() - start;
    if (xhr && xhr.readyState >= 2) {
      if (xhr.status) diagnostic.httpStatus = xhr.status;
      const type = (xhr.getResponseHeader("Content-Type") || "").split(";")[0].trim().toLowerCase();
      if (type) diagnostic.responseType = type === "text/event-stream" ? "sse" : type === "application/json" ? "json" : type === "text/html" ? "html" : "other";
    }
  };
  const stop = (error: Error) => { failure ||= error; snapshot(); diagnostic.failure = errorCode(error); xhr?.abort(); };
  const consume = () => {
    if (!xhr || xhr.status < 200 || xhr.status >= 300) return;
    const text = xhr.responseText || "";
    if (text.length > 2000000) { stop(new Error("响应流异常过长，已停止。")); return; }
    const delta = text.slice(offset); offset = text.length;
    diagnostic.receivedChars = offset;
    if (!delta) return;
    if (diagnostic.firstDataMs === null) diagnostic.firstDataMs = Date.now() - start;
    received = true;
    try {
      const before = state.content.length;
      state.push(delta);
      if (state.content.length > before && state.content.trim()) lastContent = Date.now();
      snapshot();
    } catch (error) { stop(error as Error); }
  };
  const tick = () => {
    const now = Date.now();
    const meaningful = !!state.content.trim();
    report(`${meaningful ? `正在接收正文：${state.content.length} 字符` : received ? "已收到数据/保活，尚无有效正文" : "等待首个响应（尚未收到数据）"}；请求已用 ${Math.floor((now-start)/1000)} 秒${now-start > 60000 && !meaningful ? "，等待较久" : ""}。首段上限 ${limits.first/1000} 秒，正文停滞上限 ${limits.idle/1000} 秒。`);
    if (!meaningful && now-start >= limits.first) stop(new Error(`等待有效正文超时（${limits.first/1000} 秒；${received ? "收到数据但无有效正文" : "未收到数据"}），未自动重试。`));
    else if (meaningful && now-lastContent >= limits.idle) stop(new Error("正文接收停滞，已中止请求；未保存不完整结果。"));
  };
  const timer = setInterval(tick, Math.min(1000, limits.first, limits.idle));
  control.abort = () => stop(new Error("已取消请求；未保存不完整结果。服务端是否停止及计费以服务商为准。"));
  try {
    tick();
    const response = await Zotero.HTTP.request("POST", url, {
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, stream: true }), responseType: "text",
      timeout: limits.total, successCodes: false, errorDelayMax: 0,
      requestObserver: (request: XMLHttpRequest) => {
        xhr = request;
        xhr.addEventListener("progress", consume);
      },
    });
    if (failure) throw failure;
    diagnostic.httpStatus = response.status;
    control.check();
    if (response.status < 200 || response.status >= 300) {
      const hints: Record<number, string> = { 400: "请求参数或模型不匹配", 401: "API Key 验证失败", 402: "账户余额不足", 429: "服务限流", 500: "服务端错误", 503: "服务暂不可用" };
      throw new Error(`DeepSeek HTTP ${response.status}：${hints[response.status] || "服务拒绝请求"}。`);
    }
    // Also process the tail when the server/proxy buffered the entire response.
    state.push((response.responseText || "").slice(offset));
    diagnostic.receivedChars = (response.responseText || "").length;
    if (diagnostic.receivedChars && diagnostic.firstDataMs === null) diagnostic.firstDataMs = Date.now() - start;
    return state.result();
  } catch (error) {
    diagnostic.failure = errorCode(failure || error);
    if (failure) throw failure;
    control.check();
    if (/timed out|timeout/i.test(String(error))) throw new Error(`DeepSeek 请求超过总时限 ${limits.total/1000} 秒，未自动重试。`);
    if (error instanceof Error && /DeepSeek|流|响应|模型/.test(error.message)) throw error;
    throw new Error("DeepSeek 网络请求未完成（连接、TLS 或网络中断）；请先运行短请求测试。");
  } finally {
    snapshot();
    clearInterval(timer);
    xhr?.removeEventListener("progress", consume);
    control.abort = undefined;
  }
}

export async function testDeepSeek(report: (message: string) => void, control: RequestControl) {
  const start = Date.now();
  const response = await streamCompletion({ model: getPref("deepseekModel").trim() || "deepseek-flash", thinking: { type: "disabled" }, max_tokens: 16, messages: [{ role: "user", content: "Reply only OK." }] }, report, control, { first: 30000, idle: 15000, total: 45000 });
  if (response.choices[0].finish_reason !== "stop" || response.choices[0].message.content.trim() !== "OK") throw new Error("API 已返回，但未按短测试要求完成；请检查模型设置。");
  return `短请求测试成功，用时 ${((Date.now()-start)/1000).toFixed(1)} 秒。模型：${getPref("deepseekModel")}。这仅验证短请求，不保证长文速度。`;
}
