import { assert } from "chai";
import { requestJSON, DEEPSEEK_TIMEOUT_MS } from "../src/modules/apiRequest";

describe("API timeout handling", function () {
  const baseURL = Services.env.get("LITERATUREBRIDGE_UPLOAD_FIXTURE");

  it("accepts a response after 30 seconds while the old default times out", async function () {
    this.timeout(45000);
    const [oldRequest, newRequest] = await Promise.allSettled([
      Zotero.HTTP.request("GET", `${baseURL}/json/slow`, { errorDelayMax: 0 }),
      requestJSON(`${baseURL}/json/slow`, { timeout: DEEPSEEK_TIMEOUT_MS }, "DeepSeek 分析失败"),
    ]);
    assert.equal(oldRequest.status, "rejected");
    if (oldRequest.status === "rejected") assert.include(String(oldRequest.reason), "30000");
    assert.equal(newRequest.status, "fulfilled");
    if (newRequest.status === "fulfilled") assert.isTrue(newRequest.value.completed);
  });

  it("reports the failing stage and wait limit for a real transport timeout", async function () {
    try {
      await requestJSON(`${baseURL}/json/slow`, { timeout: 100 }, "查询 MinerU 解析状态失败");
      assert.fail("Expected a timeout");
    } catch (error) {
      const message = String(error);
      assert.include(message, "查询 MinerU 解析状态失败");
      assert.include(message, "超时");
      assert.include(message, "1 秒");
    }
  });

  it("preserves authentication errors instead of misreporting them as timeouts", async function () {
    try {
      await requestJSON(`${baseURL}/json/unauthorized`, { timeout: DEEPSEEK_TIMEOUT_MS }, "DeepSeek 分析失败");
      assert.fail("Expected authentication failure");
    } catch (error) {
      const message = String(error);
      assert.include(message, "DeepSeek 分析失败 (401)");
      assert.include(message, "Authentication Fails");
      assert.notInclude(message, "超时");
    }
  });
});
