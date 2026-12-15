import { assert } from "chai";
import { describeMissingHTTPResponse, requestWithStage } from "../src/modules/apiRequest";
import { errorCode } from "../src/modules/errorLog";

describe("missing HTTP response", () => {
  it("does not present status 0 as a MinerU server or quota error", () => {
    const message = describeMissingHTTPResponse("申请 MinerU 上传地址失败");
    assert.include(message, "状态 0");
    assert.include(message, "不能据此判断 Token 或额度无效");
    assert.include(message, "手动重试");
    assert.equal(errorCode(new Error(message)), "network_error");
  });

  it("rejects a completed request with status 0 before parsing the response", async () => {
    const previous = (globalThis as any).Zotero;
    (globalThis as any).Zotero = { HTTP: { request: async () => ({ status: 0 }) } };
    try {
      await requestWithStage("POST", "https://mineru.net/api/v4/file-urls/batch", { timeout: 60_000 }, "申请 MinerU 上传地址失败");
      assert.fail("Expected a missing-response error");
    } catch (error) {
      assert.include(String(error), "未收到服务器的 HTTP 响应（状态 0）");
    } finally {
      (globalThis as any).Zotero = previous;
    }
  });
});
