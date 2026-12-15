/** Upload to a presigned URL without changing the signed Content-Type. */
export function uploadMinerUPDF(url: string, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    // Zotero.HTTP.request adds application/x-www-form-urlencoded for any body.
    // Native XHR leaves Content-Type unset when sending a typed byte array.
    const XHR = (Zotero.getMainWindow() as any).XMLHttpRequest;
    const xhr = new XHR({ mozAnon: true }) as XMLHttpRequest & {
      mozBackgroundRequest: boolean;
    };
    xhr.mozBackgroundRequest = true;
    xhr.open("PUT", url, true);
    xhr.responseType = "text";
    xhr.timeout = 5 * 60 * 1000;
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(describeUploadFailure(xhr.status, xhr.responseText || "")));
      }
    };
    xhr.onerror = () => reject(new Error("PDF 上传 MinerU 时网络连接失败，请检查网络或代理设置。"));
    xhr.ontimeout = () => reject(new Error("PDF 上传 MinerU 超时（5 分钟），请检查网络后重试。"));
    xhr.onabort = () => reject(new Error("PDF 上传 MinerU 已中止。"));
    // No Content-Type, Authorization, FormData or string conversion here.
    xhr.send(bytes as XMLHttpRequestBodyInit);
  });
}

export function describeUploadFailure(status: number, body: string): string {
  // OSS errors can contain credentials and signed URLs. Expose only safe IDs.
  const code = body.match(/<Code>\s*([A-Za-z0-9_.-]{1,100})\s*<\/Code>/)?.[1];
  const requestID = body.match(/<RequestId>\s*([A-Za-z0-9-]{1,100})\s*<\/RequestId>/)?.[1];
  const hints: Record<string, string> = {
    SignatureDoesNotMatch: "上传签名不匹配。请重新发起分析；若仍失败，请检查代理是否修改了请求头。",
    RequestTimeTooSkewed: "设备时间与服务端偏差过大，请校准系统时间后重试。",
    RequestExpired: "上传地址已过期，请重新发起分析以申请新地址。",
    AccessDenied: "存储服务拒绝访问，上传地址可能已失效，请重新发起分析。",
  };
  return [
    `PDF 上传 MinerU 失败（HTTP ${status}${code ? `，${code}` : ""}）。`,
    (code && hints[code]) || "请稍后重试；若持续失败，请保留此错误信息。",
    requestID ? `请求编号：${requestID}` : "",
  ].filter(Boolean).join("\n");
}
