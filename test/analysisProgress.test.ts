import { assert } from "chai";
import { AnalysisProgress } from "../src/modules/analysisProgress";
import { version } from "../package.json";

describe("nonmodal analysis progress", function () {
  let panel: AnalysisProgress;
  let root: HTMLElement;
  beforeEach(function () {
    panel = new AnalysisProgress(Zotero.getMainWindow());
    root = Zotero.getMainWindow().document.getElementById("literaturebridge-progress-panel") as HTMLElement;
  });
  afterEach(function () { panel.dispose(); });

  it("shows version, stage and item count without taking focus", function () {
    const doc = root.ownerDocument;
    const focus = doc.activeElement;
    panel.show();
    panel.begin("测试论文", 1, 2);
    panel.update("等待 DeepSeek 返回");
    assert.include(root.textContent!, `v${version}`);
    assert.include(root.textContent!, "1/2 篇");
    assert.include(root.textContent!, "等待 DeepSeek 返回");
    assert.equal(root.style.position, "fixed");
    assert.equal(root.style.bottom, "12px");
    assert.equal(doc.activeElement, focus);
    assert.isFalse(root.querySelector("progress")!.hasAttribute("value"));
    assert.isTrue(root.querySelector("progress")!.hidden);
  });

  it("can switch sides, collapse and hide without updates reopening it", function () {
    panel.show();
    panel.begin("测试", 1, 1);
    const buttons = root.querySelectorAll("button");
    buttons[0].click();
    assert.equal(root.style.left, "12px");
    buttons[1].click();
    assert.equal(buttons[1].getAttribute("aria-expanded"), "false");
    buttons[1].click();
    assert.equal(buttons[1].getAttribute("aria-expanded"), "true");
    buttons[2].click();
    panel.update("正在保存");
    assert.isTrue(root.hidden);
    panel.show();
    assert.isFalse(root.hidden);
    assert.include(root.textContent!, "正在保存");
  });

  it("retains completion and failure states and removes its DOM on disposal", function () {
    panel.begin("测试", 1, 1);
    panel.finish("附件已保存");
    assert.equal(root.dataset.state, "complete");
    assert.equal(root.querySelector("progress")!.value, 1);
    panel.fail("连接失败");
    assert.equal(root.dataset.state, "error");
    assert.include(root.textContent!, "连接失败");
    panel.dispose();
    assert.isFalse(root.isConnected);
  });

  it("offers an explicit stop action separate from hiding", function () {
    let stopped = false;
    panel.begin("测试", 1, 1);
    panel.setCancel(() => { stopped = true; });
    root.querySelectorAll("button")[3].click();
    assert.isTrue(stopped);
    assert.isTrue(root.querySelectorAll("button")[3].disabled);
    panel.finish("完成");
    assert.isTrue(root.querySelectorAll("button")[3].disabled);
  });
});
