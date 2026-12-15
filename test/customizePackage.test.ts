import { assert } from "chai";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { customizePackage } from "../src/modules/customizePackage";

describe("custom display package", function () {
  const original = { name: "Original", version: "0.1.10", applications: { zotero: { id: "same-id" } }, icons: { "48": "old.png" } };
  const bytes = zipSync({ "manifest.json": strToU8(JSON.stringify(original)), "script.js": strToU8("unchanged") });
  it("changes name without changing identity, version or code", function () {
    const files = unzipSync(customizePackage(bytes, " 我的助手 "));
    const manifest = JSON.parse(strFromU8(files["manifest.json"]));
    assert.equal(manifest.name, "我的助手");
    assert.deepEqual(manifest.applications, original.applications);
    assert.equal(manifest.version, original.version);
    assert.deepEqual(manifest.icons, original.icons);
    assert.equal(strFromU8(files["script.js"]), "unchanged");
  });
  it("rejects empty names and non-PNG icons", function () {
    assert.throws(() => customizePackage(bytes, " "));
    assert.throws(() => customizePackage(bytes, "New", strToU8("not a png")));
  });
});
