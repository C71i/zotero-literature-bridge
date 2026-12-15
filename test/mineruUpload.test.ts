import { assert } from "chai";
import { uploadMinerUPDF, describeUploadFailure } from "../src/modules/mineruUpload";

describe("MinerU signed PDF upload", function () {
  const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 0, 128, 255]);
  const baseURL = Services.env.get("LITERATUREBRIDGE_UPLOAD_FIXTURE");
  const uploadURL = `${baseURL}/upload?Signature=a%2Bb%2Fc%3D`;

  it("reproduces the old request's Content-Type signature failure", async function () {
    const response = await Zotero.HTTP.request("PUT", uploadURL, {
      body: bytes, successCodes: false, errorDelayMax: 0,
    });
    assert.equal(response.status, 403);
    assert.include(response.responseText, "SignatureDoesNotMatch");
  });

  it("sends exact binary bytes and the unchanged URL without Content-Type or credentials", async function () {
    // The subarray checks that padding outside the view is not sent to the server.
    const padded = new Uint8Array(bytes.length + 4);
    padded.set(bytes, 2);
    await uploadMinerUPDF(uploadURL, padded.subarray(2, 2 + bytes.length));
  });

  it("reports the server error code but does not expose signature material", async function () {
    let message = "";
    try {
      await uploadMinerUPDF(`${baseURL}/denied`, bytes);
      assert.fail("The denied upload must fail");
    } catch (error) {
      message = String(error);
    }
    assert.include(message, "HTTP 403");
    assert.include(message, "AccessDenied");
    assert.include(message, "fixture-123");
    assert.notInclude(message, "do-not-expose");
    assert.notInclude(message, "private-test-value");
  });

  it("handles non-XML error pages without exposing their contents", function () {
    const message = describeUploadFailure(502, "<html>private-proxy-details</html>");
    assert.include(message, "502");
    assert.notInclude(message, "private-proxy-details");
  });
});
