import { assert } from "chai";
import { SSEAnswer, RequestControl, streamCompletion } from "../src/modules/deepseekStream";
import { getPref, setPref } from "../src/utils/prefs";

describe("DeepSeek streaming diagnostics", function () {
  let oldKey: string;
  const base = Services.env.get("LITERATUREBRIDGE_UPLOAD_FIXTURE");
  beforeEach(() => { oldKey = getPref("deepseekApiKey"); setPref("deepseekApiKey", "test-only"); });
  afterEach(() => setPref("deepseekApiKey", oldKey));
  it("assembles fragmented SSE, ignores keepalive and retains finish reason/usage", function () {
    const parser = new SSEAnswer();
    const stream = ': keep-alive\r\n\r\ndata: ' + JSON.stringify({ choices: [{ delta: { content: '{"tasks":["中文"]}' }, finish_reason: "stop" }], usage: { completion_tokens: 12 } }) + '\r\n\r\ndata: [DONE]\r\n';
    for (const ch of stream) parser.push(ch);
    assert.equal(parser.result().choices[0].message.content, '{"tasks":["中文"]}');
    assert.equal(parser.result().usage.completion_tokens, 12);
  });
  it("rejects malformed, empty-whitespace and unfinished streams", function () {
    assert.throws(() => new SSEAnswer().push('data: bad\n'));
    assert.throws(() => new SSEAnswer().result(), "提前断开");
    assert.throws(() => new SSEAnswer().push('data: '+JSON.stringify({choices:[{delta:{content:' '.repeat(2049)}}]})+'\n'), "空白");
  });
  it("receives a real Zotero HTTP SSE response", async function () {
    const result = await streamCompletion({}, () => {}, new RequestControl(), { first: 2000, idle: 2000, total: 4000 }, base+"/sse/ok");
    assert.equal(result.choices[0].message.content, '{"tasks":["测试"]}');
  });
  for (const [route, expected] of [["wait", "等待有效正文超时"], ["stall", "正文接收停滞"], ["broken", "提前断开"]]) {
    it(`stops ${route} safely`, async function () {
      this.timeout(5000);
      let error = "";
      const control = new RequestControl();
      try { await streamCompletion({}, () => {}, control, { first: 600, idle: 600, total: 3000 }, base+"/sse/"+route); }
      catch (e) { error = String(e); }
      assert.include(error, expected);
      const diagnostic = control.diagnostics.requests[0];
      assert.equal(diagnostic.httpStatus, 200);
      assert.equal(diagnostic.responseType, "sse");
      assert.isAtLeast(diagnostic.comments, 1);
      assert.isAbove(diagnostic.receivedChars, 0);
      assert.isNotNull(diagnostic.firstDataMs);
      if (route === "wait") assert.equal(diagnostic.contentChars, 0);
    });
  }
  it("cancels an in-flight request", async function () {
    const control = new RequestControl();
    const timer = setTimeout(() => control.cancel(), 150);
    let error = "";
    try { await streamCompletion({}, () => {}, control, { first: 2000, idle: 2000, total: 3000 }, base+"/sse/wait"); }
    catch (e) { error = String(e); }
    finally { clearTimeout(timer); }
    assert.include(error, "取消");
  });
  it("reports HTTP auth failure without leaking server bodies", async function () {
    let error = "";
    try { await streamCompletion({}, () => {}, new RequestControl(), { first: 2000, idle: 2000, total: 3000 }, base+"/json/unauthorized"); }
    catch (e) { error = String(e); }
    assert.include(error, "401");
    assert.notInclude(error, "test-only");
  });
});
