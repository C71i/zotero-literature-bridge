export const API_TIMEOUT_MS = 60_000;
export const DEEPSEEK_TIMEOUT_MS = 10 * 60_000;
export const DOWNLOAD_TIMEOUT_MS = 2 * 60_000;

export function describeMissingHTTPResponse(label: string): string {
  return `${label}：未收到服务器的 HTTP 响应（状态 0）。这通常是连接、代理或证书问题，不能据此判断 Token 或额度无效。请检查 Zotero 的网络／代理设置后手动重试；如果已有全文 Markdown，可直接选中它进行分析。`;
}

type RequestOptions = NonNullable<Parameters<typeof Zotero.HTTP.request>[2]>;

export async function requestWithStage(
  method: string,
  url: string,
  options: RequestOptions & { timeout: number },
  label: string,
): Promise<XMLHttpRequest> {
  let response: XMLHttpRequest;
  try {
    response = await Zotero.HTTP.request(method, url, {
      ...options,
      successCodes: false,
      errorDelayMax: 0,
    });
  } catch (error) {
    if (/timed out|timeout/i.test(String(error))) {
      const seconds = Math.ceil(options.timeout / 1000);
      throw new Error(`${label}：请求超时，已等待 ${seconds} 秒。服务端可能仍在处理，请稍后再试。`);
    }
    if (typeof error === "object" && error !== null && "status" in error && error.status === 0) {
      throw new Error(describeMissingHTTPResponse(label));
    }
    throw new Error(`${label}：网络请求未完成，请检查网络或代理连接。`);
  }
  if (response.status === 0) throw new Error(describeMissingHTTPResponse(label));
  return response;
}

export async function requestJSON(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeout?: number },
  label: string,
): Promise<any> {
  const response = await requestWithStage(init.method || "GET", url, {
    headers: init.headers,
    body: init.body,
    responseType: "text",
    timeout: init.timeout ?? API_TIMEOUT_MS,
  }, label);
  const body = response.responseText || "";
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${label} (${response.status}): ${body.slice(0, 400)}`);
  }
  // JSON.parse accepts DeepSeek's leading whitespace keep-alive lines.
  try { return JSON.parse(body); }
  catch { throw new Error(`${label}: 服务返回了无法解析的 JSON。`); }
}
