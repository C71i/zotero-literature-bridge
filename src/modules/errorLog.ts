import { getPref, setPref } from "../utils/prefs";
import { version } from "../../package.json";

export const LOG_FOLDER = "literaturebridge-error-logs";
export const LOG_LIMIT = 100 * 1024;
const FILE = /^lb-error-\d+-[a-f0-9-]+\.json$/;
export type RequestDiagnostic = {
  started: string; elapsedMs: number; firstDataMs: number | null; firstContentMs: number | null;
  httpStatus: number; responseType: "sse" | "json" | "html" | "other" | "unknown";
  receivedChars: number; contentChars: number; reasoningChars: number;
  comments: number; dataEvents: number; unknownLines: number; unknownEvents: number;
  done: boolean; finish: string; failure: string;
};

export function errorCode(error: unknown): string {
  const text = String(error);
  if (/取消/.test(text)) return "cancelled";
  if (/等待有效正文超时/.test(text)) return "first_content_timeout";
  if (/停滞/.test(text)) return "content_idle_timeout";
  if (/超时|时限|timeout/i.test(text)) return "timeout";
  if (/状态 0|网络请求未完成/.test(text)) return "network_error";
  if (/翻译.*(?:行数|内容|JSON|占位符|标记|表格列|结构校验)/.test(text)) return "translation_format";
  if (/HTTP \d{3}/.test(text)) return text.match(/HTTP \d{3}/)![0].replace(" ", "_");
  if (/空白/.test(text)) return "whitespace_output";
  if (/提前断开/.test(text)) return "incomplete_stream";
  if (/JSON|格式/.test(text)) return "invalid_format";
  if (/网络|连接|TLS/.test(text)) return "network_error";
  if (/Key|Token/.test(text)) return "credentials_configuration";
  if (/长度上限/.test(text)) return "output_length";
  return "operation_failed";
}

export class DiagnosticLog {
  started = new Date().toISOString();
  stage = "prepare";
  requests: RequestDiagnostic[] = [];
  totalRequests = 0;
  constructor(public operation: "analysis" | "translation" | "connection_test" | "export" | "source_selection") {}
  setStage(message: string) {
    // Never store a UI message: it can contain paper titles, paths or quotations.
    if (/保存/.test(message)) this.stage = "save_attachment";
    else if (/MinerU/.test(message)) this.stage = "mineru";
    else if (/DeepSeek|AI|当前片段|正文块/.test(message)) this.stage = "deepseek";
    else if (/读取/.test(message)) this.stage = "read_markdown";
    else if (/合并|核对/.test(message)) this.stage = "merge_verify";
  }
  request(): RequestDiagnostic {
    const value: RequestDiagnostic = { started: new Date().toISOString(), elapsedMs: 0, firstDataMs: null, firstContentMs: null, httpStatus: 0, responseType: "unknown", receivedChars: 0, contentChars: 0, reasoningChars: 0, comments: 0, dataEvents: 0, unknownLines: 0, unknownEvents: 0, done: false, finish: "none", failure: "none" };
    this.requests.push(value); this.totalRequests++;
    if (this.requests.length > 8) this.requests.shift();
    return value;
  }
  serialize(error: unknown) {
    const model = getPref("deepseekModel");
    const data = {
      format: "literaturebridge-error-v1", pluginVersion: version, zoteroVersion: String(Zotero.version).replace(/[^0-9A-Za-z.+_-]/g, "").slice(0, 40),
      started: this.started, ended: new Date().toISOString(), operation: this.operation, stage: this.stage,
      model: ["deepseek-flash", "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"].includes(model) ? model : "custom_model_redacted",
      errorCode: errorCode(error), totalRequests: this.totalRequests, recentRequests: this.requests,
      privacy: "No raw error, stack, headers, response body, API key, paper text/title, or local path stored. Counters are characters, not tokens or bytes.",
    };
    const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2));
    if (bytes.length > LOG_LIMIT) throw new Error("Log exceeds size limit");
    return bytes;
  }
}

let queue = Promise.resolve();
export async function saveErrorLog(log: DiagnosticLog, error: unknown): Promise<string> {
  let result = "";
  const work = queue.then(async () => {
    if (!getPref("errorLoggingEnabled")) { result = "错误日志已关闭。"; return; }
    const directory = getPref("errorLogDirectory").trim();
    if (!directory) { result = "日志未保存：请先右键选择“设置错误日志文件夹”。"; return; }
    try {
      const parent = Zotero.File.pathToFile(directory);
      if (!parent.exists() || !parent.isDirectory()) throw new Error("Invalid directory");
      const folder = parent.clone(); folder.append(LOG_FOLDER);
      if (!folder.exists()) folder.create(1, 0o700);
      if (!folder.isDirectory() || folder.isSymlink()) throw new Error("Invalid log folder");
      const file = folder.clone();
      const id = String(Services.uuid.generateUUID()).replace(/[{}]/g, "");
      file.append(`lb-error-${Date.now()}-${id}.json`);
      await IOUtils.write(file.path, log.serialize(error), { mode: "create" });
      // Only prune regular, marked log files in this plugin's dedicated child folder.
      const owned: Array<{ path: string; time: number }> = [];
      for (const path of await IOUtils.getChildren(folder.path)) {
        const candidate = Zotero.File.pathToFile(path);
        if (!FILE.test(candidate.leafName) || candidate.isSymlink() || !candidate.isFile() || candidate.fileSize > LOG_LIMIT) continue;
        try {
          const parsed = JSON.parse(await Zotero.File.getContentsAsync(candidate, "UTF-8") as string);
          if (parsed.format === "literaturebridge-error-v1") owned.push({ path, time: candidate.lastModifiedTime });
        } catch { /* Unrecognized files belong to the user. */ }
      }
      owned.sort((a, b) => b.time - a.time || b.path.localeCompare(a.path));
      let cleanupFailed = false;
      for (const old of owned.slice(30)) {
        try { await IOUtils.remove(old.path); } catch { cleanupFailed = true; }
      }
      result = `错误日志已保存：${file.path}${cleanupFailed ? "（旧日志清理失败，数量可能暂超上限）" : ""}`;
    } catch { result = "日志未保存：目录不可写、不可用或写入失败。原始错误不受影响。"; }
  });
  queue = work.catch(() => {});
  await work;
  return result;
}

export async function chooseLogDirectory() {
  const win = Zotero.getMainWindow();
  try {
    const picker = (Components.classes as any)["@mozilla.org/filepicker;1"].createInstance(Components.interfaces.nsIFilePicker) as nsIFilePicker;
    picker.init((win as any).browsingContext, "选择错误日志文件夹", 2 as nsIFilePicker.Mode);
    const selected = await new Promise<nsIFile | null>((resolve) => picker.open({ done: (code: number) => resolve(code === picker.returnOK ? picker.file : null) }));
    if (!selected) return;
    setPref("errorLogDirectory", selected.path);
    setPref("errorLoggingEnabled", true);
    win.alert(`已开启错误日志。日志将存入所选目录下的 ${LOG_FOLDER} 子文件夹；最多保留最近 30 份，旧日志会自动删除。若目录参与云同步，日志也可能同步。`);
  } catch { win.alert("无法选择日志目录，请在插件设置中填写路径。"); }
}

export function openLogDirectory() {
  try {
    const folder = Zotero.File.pathToFile(getPref("errorLogDirectory")); folder.append(LOG_FOLDER);
    if (!folder.exists() || !folder.isDirectory()) throw new Error("Missing");
    folder.launch();
  } catch { Zotero.getMainWindow().alert("日志文件夹尚不存在；请先设置目录，发生错误后会自动创建。"); }
}
