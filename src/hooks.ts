import {
  analyzeSource,
  exportAnalysisBesidePDF,
  collectAnalysisExportTargets,
  chooseExportFolder,
  exportAnalysisToDirectory,
} from "./modules/analysis";
import {
  uniqueAnalysisTargets,
  resolveAnalysisSource,
} from "./modules/analysisSource";
import { getString, initLocale } from "./utils/locale";
import { createZToolkit } from "./utils/ztoolkit";
import { getProgressPanel, disposeProgress } from "./modules/analysisProgress";
import { version } from "../package.json";
import { scopeLabels, type AnalysisScope } from "./modules/analysisWorkflow";
import { RequestControl, testDeepSeek } from "./modules/deepseekStream";
import { customizeInstalledPackage } from "./modules/customizePackage";
import {
  DiagnosticLog,
  saveErrorLog,
  chooseLogDirectory,
  openLogDirectory,
} from "./modules/errorLog";
import {
  installLibraryChrome,
  uninstallLibraryChrome,
} from "./modules/libraryChrome";
import { chooseTranslationFolder, translateAttachment } from "./modules/markdownTranslation";
import { getPref } from "./utils/prefs";

let analysisRunning = false;
let activeControl: RequestControl | undefined;

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);
  initLocale();
  Zotero.PreferencePanes.register({
    pluginID: addon.data.config.addonID,
    src: rootURI + "content/preferences.xhtml",
    label: addon.data.config.addonName,
    image: `chrome://${addon.data.config.addonRef}/content/icons/favicon.png`,
  });
  await Promise.all(Zotero.getMainWindows().map(onMainWindowLoad));
  addon.data.initialized = true;
}

async function onMainWindowLoad(win: _ZoteroTypes.MainWindow) {
  installLibraryChrome(win);
  addon.data.ztoolkit = createZToolkit();
  const icon = `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.png`;
  ztoolkit.Menu.register("item", {
    tag: "menu",
    id: "zotero-literaturebridge-menu",
    label: "文献梳理助手",
    icon,
    children: [
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-analyze",
        label: getString("menu-analyze"),
        commandListener: () => runAnalysis(),
      },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-resume",
        label: "继续分析（复用已完成片段）",
        commandListener: () => runAnalysis(),
      },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-fresh",
        label: "重新分析全文（不复用缓存）",
        commandListener: () => runAnalysis("all", true),
      },
      {
        tag: "menu",
        id: "zotero-literaturebridge-modules",
        label: "指定模块分析",
        children: (
          [
            "concepts",
            "introduction",
            "citations",
            "methods",
            "findings",
            "physiology",
          ] as AnalysisScope[]
        ).flatMap((scope) => [
          {
            tag: "menuitem" as const,
            label: `${scopeLabels[scope]}（分析/继续）`,
            commandListener: () => runAnalysis(scope),
          },
          {
            tag: "menuitem" as const,
            label: `${scopeLabels[scope]}（重新生成）`,
            commandListener: () => runAnalysis(scope, true),
          },
        ]),
      },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-export",
        label: getString("menu-export"),
        commandListener: () => runExport(),
      },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-export-batch",
        label: "批量导出总结到文件夹",
        commandListener: () => runBatchExport(),
      },
      {
        tag: "menu",
        id: "zotero-literaturebridge-translate",
        label: "翻译全文 Markdown（DeepSeek）",
        children: [
          { tag: "menuitem", label: "译文保存到原文件夹", commandListener: () => runTranslation(false) },
          { tag: "menuitem", label: "译文保存到指定文件夹", commandListener: () => runTranslation(true) },
        ],
      },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-progress",
        label: `显示分析进度（v${version}）`,
        commandListener: () => getProgressPanel(win).show(),
      },
      { tag: "menuseparator" },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-test",
        label: "测试 DeepSeek 连接（短请求）",
        commandListener: () => runConnectionTest(),
      },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-log-folder",
        label: "设置错误日志文件夹",
        commandListener: () => chooseLogDirectory(),
      },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-open-logs",
        label: "打开错误日志文件夹",
        commandListener: () => openLogDirectory(),
      },
      { tag: "menuseparator" },
      {
        tag: "menuitem",
        id: "zotero-literaturebridge-customize",
        label: "自定义插件名称和图标（生成安装包）",
        commandListener: () => customizeInstalledPackage(),
      },
    ],
  });
}

async function runAnalysis(scope: AnalysisScope = "all", fresh = false) {
  const win = Zotero.getMainWindow();
  const progress = getProgressPanel(win);
  if (analysisRunning) {
    progress.show();
    return;
  }
  analysisRunning = true;
  try {
    const pane = ztoolkit.getGlobal("ZoteroPane") as _ZoteroTypes.ZoteroPane;
    let sources;
    try {
      const targets = uniqueAnalysisTargets(pane.getSelectedItems());
      if (!targets.length)
        return win.alert("请选择文献条目或全文 Markdown 附件。");
      sources = await Promise.all(targets.map(resolveAnalysisSource));
    } catch (error) {
      return win.alert(
        `${String(error)}\n${await saveErrorLog(new DiagnosticLog("source_selection"), error)}`,
      );
    }
    const markdownCount = sources.filter(
      (source) => source.kind === "markdown",
    ).length;
    const pdfCount = sources.length - markdownCount;
    const confirmation = [
      markdownCount
        ? `${markdownCount} 篇将直接读取已有 Markdown 并发送给 DeepSeek，不调用 MinerU。`
        : "",
      pdfCount
        ? `${pdfCount} 篇没有全文 Markdown，将把 PDF 上传到 MinerU 解析，再发送给 DeepSeek。`
        : "",
      `任务：${scopeLabels[scope]}。${fresh ? "重新请求所选模块，不复用缓存。" : "匹配原文、模板和模型时复用已完成片段。"}`,
      "断点缓存保存在本机 Zotero 数据目录 literature-bridge-cache，包含论文片段分析结果、不含 API 密钥。旧笔记保留；本次结果保存为新 Markdown 子附件。继续吗？",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!win.confirm(confirmation)) return;
    progress.show();
    activeControl = new RequestControl();
    for (const [index, source] of sources.entries()) {
      activeControl.diagnostics = new DiagnosticLog("analysis");
      const item = source.parent;
      progress.begin(String(item.getField("title")), index + 1, sources.length);
      progress.setCancel(() => {
        activeControl?.cancel();
        progress.update(
          "已请求停止；DeepSeek 连接将中止，其他阶段将在返回后停止。",
        );
      });
      try {
        const attachment = await analyzeSource(
          source,
          (message) => {
            activeControl?.diagnostics.setStage(message);
            if (message.startsWith("正在保存")) progress.setCancel();
            progress.update(message);
          },
          activeControl,
          scope,
          fresh,
        );
        progress.finish(
          getString("analysis-complete", {
            args: {
              path: attachment.getFilePath() || attachment.attachmentFilename,
            },
          }),
        );
      } catch (error) {
        const logStatus = activeControl.cancelled
          ? "已取消，不生成错误日志。"
          : await saveErrorLog(activeControl.diagnostics, error);
        progress.fail(
          `${getString("analysis-error", { args: { reason: String(error) } })}\n${logStatus}`,
        );
        break;
      }
    }
  } finally {
    analysisRunning = false;
    activeControl = undefined;
    progress.setCancel();
  }
}

async function runConnectionTest() {
  const win = Zotero.getMainWindow();
  const progress = getProgressPanel(win);
  if (analysisRunning) {
    progress.show();
    return;
  }
  if (
    !win.confirm(
      "将使用当前模型和 API Key 发送一句短测试，不发送论文；会产生少量 API 用量。继续吗？",
    )
  )
    return;
  analysisRunning = true;
  activeControl = new RequestControl();
  activeControl.diagnostics = new DiagnosticLog("connection_test");
  activeControl.diagnostics.stage = "deepseek";
  progress.show();
  progress.begin("DeepSeek 短请求测试", 1, 1);
  progress.setCancel(() => activeControl?.cancel());
  try {
    progress.finish(
      await testDeepSeek(
        (message) => progress.update(`当前片段：${message}`),
        activeControl,
      ),
    );
  } catch (error) {
    const logStatus = activeControl.cancelled
      ? "已取消，不生成错误日志。"
      : await saveErrorLog(activeControl.diagnostics, error);
    progress.fail(`${String(error)}\n${logStatus}`);
  } finally {
    analysisRunning = false;
    activeControl = undefined;
    progress.setCancel();
  }
}

async function runExport() {
  const win = Zotero.getMainWindow();
  const pane = ztoolkit.getGlobal("ZoteroPane") as _ZoteroTypes.ZoteroPane;
  const items = pane.getSelectedItems();
  if (items.length !== 1)
    return win.alert("导出时请只选择一条文献条目或分析附件。");
  try {
    const path = await exportAnalysisBesidePDF(items[0]);
    if (path) win.alert(`Markdown 已导出：\n${path}`);
  } catch (error) {
    win.alert(
      `${getString("analysis-error", { args: { reason: String(error) } })}\n${await saveErrorLog(new DiagnosticLog("export"), error)}`,
    );
  }
}

async function runBatchExport() {
  const win = Zotero.getMainWindow();
  const progress = getProgressPanel(win);
  if (analysisRunning) {
    progress.show();
    return;
  }
  const pane = ztoolkit.getGlobal("ZoteroPane") as _ZoteroTypes.ZoteroPane;
  const selected = pane.getSelectedItems();
  if (!selected.length)
    return win.alert("请先多选已经生成总结的文献条目或分析附件。");
  const { targets, missing } = collectAnalysisExportTargets(selected);
  if (!targets.length)
    return win.alert(
      "所选条目中没有找到文献梳理助手生成的总结附件。请先完成分析。",
    );
  const directory = await chooseExportFolder();
  if (!directory) return;
  const confirmation = `将按顺序导出 ${targets.length} 篇总结到：\n${directory.path}\n\n文件名前添加“AI 总结 - ”。若同名文件已存在，将自动添加编号，不覆盖已有文件。${missing.length ? `\n\n另有 ${missing.length} 个条目没有找到总结，将跳过。` : ""}\n\n继续吗？`;
  if (!win.confirm(confirmation)) return;
  analysisRunning = true;
  let completed = 0;
  let cancelled = false;
  const failures: string[] = [];
  progress.show();
  try {
    for (const [index, target] of targets.entries()) {
      if (cancelled) break;
      const title = String(target.parent.getField("title") || "未命名文献");
      progress.begin(title, index + 1, targets.length);
      progress.setCancel(() => {
        cancelled = true;
        progress.update("已请求停止；当前文件完成后停止后续导出。");
      });
      try {
        const path = await exportAnalysisToDirectory(target, directory);
        completed++;
        progress.finish(`已导出：${path}`);
      } catch (error) {
        failures.push(`${title}：${String(error)}`);
        progress.fail(`本篇导出失败，将继续下一篇：${String(error)}`);
      }
    }
    const skipped =
      missing.length +
      failures.length +
      (cancelled ? targets.length - completed - failures.length : 0);
    const summary = `批量导出结束：成功 ${completed} 篇，跳过/失败 ${skipped} 篇。${cancelled ? "（已停止）" : ""}${failures.length ? `\n失败：\n${failures.slice(0, 5).join("\n")}` : ""}`;
    progress.finish(summary);
    win.alert(summary);
  } finally {
    progress.setCancel();
    analysisRunning = false;
  }
}

async function runTranslation(chooseFolder: boolean) {
  const win = Zotero.getMainWindow();
  const progress = getProgressPanel(win);
  if (analysisRunning) { progress.show(); return; }
  const pane = ztoolkit.getGlobal("ZoteroPane") as _ZoteroTypes.ZoteroPane;
  let targets: Zotero.Item[];
  try { targets = uniqueAnalysisTargets(pane.getSelectedItems()); }
  catch (error) { win.alert(String(error)); return; }
  if (!targets.length) { win.alert("请先选择全文 Markdown 附件或其文献条目。"); return; }
  try {
    const sources = await Promise.all(targets.map(resolveAnalysisSource));
    if (sources.some((source) => source.kind !== "markdown")) {
      win.alert("所选文献中有条目没有全文 Markdown 附件。请先取得 MinerU 解析后的 Markdown，再运行翻译；本功能不会解析 PDF。");
      return;
    }
  } catch (error) { win.alert(String(error)); return; }
  const directory = chooseFolder ? await chooseTranslationFolder() : null;
  if (chooseFolder && !directory) return;
  if (!getPref("deepseekApiKey").trim()) { win.alert("请先在设置中填写 DeepSeek API Key。"); return; }
  if (!win.confirm(`将按顺序翻译 ${targets.length} 篇全文 Markdown 为简体中文，使用当前 DeepSeek 模型，可能产生较多 API 用量。${directory ? `\n译文保存到：${directory.path}\n注意：原文中的相对图片链接在新目录可能失效。` : "\n译文分别保存到原 Markdown 所在文件夹。"}\n仅在全部片段完成后写入新文件，不覆盖原文；不会调用 MinerU。继续吗？`)) return;
  analysisRunning = true;
  activeControl = new RequestControl();
  progress.show();
  let completed = 0;
  try {
    for (const [index, item] of targets.entries()) {
      activeControl.diagnostics = new DiagnosticLog("translation");
      activeControl.diagnostics.stage = "translation";
      progress.begin(String(item.getField("title") || "全文 Markdown"), index + 1, targets.length);
      progress.setCancel(() => { activeControl?.cancel(); progress.update("已请求停止翻译；不保存不完整译文。"); });
      try {
        const result = await translateAttachment(item, directory, (message) => progress.update(message), activeControl);
        completed++;
        progress.finish(`译文已保存并添加到 Zotero：${result.attachment.getField("title")}\n${result.path}`);
      } catch (error) {
        const logStatus = activeControl.cancelled ? "已取消，不生成错误日志。" : await saveErrorLog(activeControl.diagnostics, error);
        progress.fail(`翻译失败：${String(error)}\n${logStatus}`);
        break;
      }
    }
    if (completed === targets.length && targets.length > 1) progress.finish(`翻译完成：${completed}/${targets.length} 篇。译文已分别保存为新 Markdown 文件。`);
  } finally {
    progress.setCancel();
    activeControl = undefined;
    analysisRunning = false;
  }
}

function onShutdown() {
  activeControl?.cancel();
  disposeProgress();
  uninstallLibraryChrome();
  ztoolkit.unregisterAll();
  addon.data.alive = false;
  // @ts-expect-error Zotero plugin instance is dynamically registered.
  delete Zotero[addon.data.config.addonInstance];
}

function onMainWindowUnload(win: _ZoteroTypes.MainWindow) {
  disposeProgress(win);
  uninstallLibraryChrome(win);
}

export default { onStartup, onShutdown, onMainWindowLoad, onMainWindowUnload };
