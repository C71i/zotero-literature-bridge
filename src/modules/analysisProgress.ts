import { version } from "../../package.json";

const panels = new Map<Window, AnalysisProgress>();
const PANEL_ID = "literaturebridge-progress-panel";

/** A small in-window status panel: never opens a modal or takes keyboard focus. */
export class AnalysisProgress {
  private root: HTMLDivElement;
  private details: HTMLDivElement;
  private title: HTMLDivElement;
  private stage: HTMLDivElement;
  private clock: HTMLDivElement;
  private meter: HTMLProgressElement;
  private timer?: number;
  private started = 0;
  private stageStarted = 0;
  private minimized = false;
  private left = false;
  private cancelButton: HTMLButtonElement;
  private cancelAction?: () => void;

  constructor(private win: Window) {
    const doc = win.document;
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K) => doc.createElementNS("http://www.w3.org/1999/xhtml", tag) as HTMLElementTagNameMap[K];
    doc.getElementById(PANEL_ID)?.remove();
    this.root = el("div");
    this.root.id = PANEL_ID;
    this.root.setAttribute("role", "region");
    this.root.setAttribute("aria-label", `文献梳理助手 v${version} 分析进度`);
    this.root.style.cssText = "position:fixed;right:12px;bottom:12px;width:330px;max-width:calc(100vw - 24px);z-index:2147483000;background:var(--material-background,#fff);color:var(--fill-primary,#202124);border:1px solid #999;border-radius:8px;box-shadow:0 2px 12px #0003;font:12px/1.5 sans-serif;overflow:hidden;box-sizing:border-box;";
    const header = el("div");
    header.style.cssText = "display:flex;align-items:center;gap:6px;padding:7px 9px;";
    const name = el("strong");
    name.textContent = `文献梳理助手 v${version}`;
    name.style.cssText = "flex:1;white-space:nowrap;";
    header.append(name);
    const button = (label: string, tooltip: string, action: () => void) => {
      const control = el("button");
      control.type = "button";
      control.textContent = label;
      control.title = tooltip;
      control.setAttribute("aria-label", tooltip);
      control.style.cssText = "font:inherit;min-width:24px;padding:1px 5px;cursor:pointer;";
      control.addEventListener("click", action);
      header.append(control);
      return control;
    };
    button("↔", "切换到另一侧，避开正在阅读的内容", () => {
      this.left = !this.left;
      this.root.style.left = this.left ? "12px" : "auto";
      this.root.style.right = this.left ? "auto" : "12px";
    });
    const minimize = button("−", "折叠或展开进度详情", () => {
      this.minimized = !this.minimized;
      this.details.hidden = this.minimized;
      minimize.textContent = this.minimized ? "+" : "−";
      minimize.setAttribute("aria-expanded", String(!this.minimized));
    });
    minimize.setAttribute("aria-expanded", "true");
    button("×", "隐藏进度窗口（分析继续，可从右键菜单重新打开）", () => this.hide());
    this.cancelButton = button("停止", "停止当前批次（服务端可能仍计费；MinerU 阶段将在返回后停止）", () => {
      this.cancelAction?.();
      this.cancelButton.disabled = true;
    });
    this.cancelButton.disabled = true;
    this.details = el("div");
    this.details.style.cssText = "padding:0 10px 10px;max-height:220px;overflow:auto;";
    this.title = el("div");
    this.title.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-bottom:5px;";
    this.stage = el("div");
    this.stage.setAttribute("role", "status");
    this.stage.setAttribute("aria-live", "polite");
    this.stage.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;";
    this.stage.textContent = "当前没有运行中的分析任务。";
    this.meter = el("progress");
    this.meter.max = 1;
    this.meter.value = 0;
    this.meter.style.cssText = "width:100%;height:6px;margin-top:8px;";
    this.meter.setAttribute("aria-label", "当前任务进度（等待服务返回时不估算百分比）");
    this.clock = el("div");
    this.clock.style.cssText = "font-size:11px;opacity:.75;margin-top:4px;";
    this.details.append(this.title, this.stage, this.meter, this.clock);
    this.root.append(header, this.details);
    this.root.hidden = true;
    doc.documentElement!.append(this.root);
  }

  show() { this.root.hidden = false; }
  hide() { this.root.hidden = true; }
  setCancel(action?: () => void) { this.cancelAction = action; this.cancelButton.disabled = !action; }

  begin(title: string, index: number, total: number) {
    this.stopTimer();
    this.title.textContent = `${index}/${total} 篇 · ${title}`;
    this.title.title = title;
    this.started = this.stageStarted = Date.now();
    this.root.dataset.state = "running";
    this.meter.removeAttribute("value");
    this.meter.hidden = true;
    this.update("正在准备分析……");
    this.timer = this.win.setInterval(() => this.tick(), 1000);
    this.tick();
  }

  update(message: string) {
    this.stage.textContent = message;
    // Streaming status contains counters: do not reset the stage clock every second.
    if (!message.startsWith("当前片段：")) this.stageStarted = Date.now();
    this.tick();
  }

  finish(message: string) {
    this.update(message);
    this.root.dataset.state = "complete";
    this.meter.value = 1;
    this.meter.hidden = false;
    this.setCancel();
    this.stopTimer();
  }

  fail(message: string) {
    this.update(message);
    this.root.dataset.state = "error";
    this.meter.value = 0;
    this.meter.hidden = false;
    this.setCancel();
    this.stopTimer();
  }

  private tick() {
    if (!this.started) return;
    const elapsed = Math.floor((Date.now() - this.started) / 1000);
    const stageElapsed = Math.floor((Date.now() - this.stageStarted) / 1000);
    this.clock.textContent = `本篇已用时 ${Math.floor(elapsed / 60)} 分 ${elapsed % 60} 秒 · 当前阶段 ${stageElapsed} 秒`;
  }

  private stopTimer() {
    if (this.timer !== undefined) this.win.clearInterval(this.timer);
    this.timer = undefined;
  }

  dispose() { this.stopTimer(); this.root.remove(); }
}

export function getProgressPanel(win: Window): AnalysisProgress {
  let panel = panels.get(win);
  if (!panel) { panel = new AnalysisProgress(win); panels.set(win, panel); }
  return panel;
}

export function disposeProgress(win?: Window) {
  for (const [owner, panel] of panels) {
    if (!win || owner === win) { panel.dispose(); panels.delete(owner); }
  }
}
