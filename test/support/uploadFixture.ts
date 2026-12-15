import { createServer } from "node:http";

export async function startUploadFixture() {
  const expected = Buffer.from([37, 80, 68, 70, 45, 49, 46, 55, 10, 0, 128, 255]);
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/sse/")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(": keep-alive\n\n");
      const chunk = (content: string, finish_reason: string | null = null) => `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\n`;
      if (req.url === "/sse/stall") res.write(chunk("{\"tasks\":"));
      const timer = setTimeout(() => {
        if (req.url === "/sse/ok") res.end(chunk('{"tasks":["测试"]}', "stop") + "data: [DONE]\n\n");
        else if (req.url === "/sse/broken") res.end(chunk('{"tasks":[]}', "stop"));
      }, 100);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    if (req.url === "/json/slow") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write("\n\n");
      const heartbeat = setInterval(() => res.write("\n"), 5000);
      const timer = setTimeout(() => res.end(JSON.stringify({ completed: true })), 31000);
      res.on("close", () => { clearTimeout(timer); clearInterval(heartbeat); });
      return;
    }
    if (req.url === "/json/unauthorized") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Authentication Fails" } }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const fail = (code: string) => {
        res.writeHead(403, { "Content-Type": "application/xml" });
        res.end(`<Error><Code>${code}</Code><RequestId>fixture-123</RequestId><Signature>do-not-expose</Signature><OSSAccessKeyId>private-test-value</OSSAccessKeyId></Error>`);
      };
      if (req.url === "/denied") return fail("AccessDenied");
      if (req.headers["content-type"]) return fail("SignatureDoesNotMatch");
      if (req.method !== "PUT" || req.url !== "/upload?Signature=a%2Bb%2Fc%3D" ||
          req.headers.authorization || req.headers.cookie ||
          !Buffer.concat(chunks).equals(expected)) {
        res.writeHead(400);
        res.end("Request did not preserve the URL, anonymous headers, or PDF bytes");
        return;
      }
      res.writeHead(200);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture did not bind TCP");
  process.env.LITERATUREBRIDGE_UPLOAD_FIXTURE = `http://127.0.0.1:${address.port}`;
  return server;
}
