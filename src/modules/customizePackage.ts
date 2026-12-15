import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";

/** Change only display metadata; identity, preferences and analysis logic stay intact. */
export function customizePackage(bytes: Uint8Array, name: string, icon?: Uint8Array) {
  name = name.trim();
  if (!name || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)) throw new Error("名称须为 1–60 个字符，不能包含控制字符。");
  const files = unzipSync(bytes);
  if (!files["manifest.json"]) throw new Error("安装包缺少 manifest.json。");
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  manifest.name = name;
  if (icon) {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (icon.length > 2 * 1024 * 1024 || icon.length < 24 || signature.some((v, i) => icon[i] !== v)) throw new Error("请选择有效的 PNG 图片，大小不超过 2 MB。");
    files["content/icons/custom-brand.png"] = new Uint8Array(icon);
    manifest.icons = { "48": "content/icons/custom-brand.png", "96": "content/icons/custom-brand.png" };
  }
  files["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  return zipSync(files);
}

async function pickFile(save: boolean): Promise<nsIFile | null> {
  const picker = (Components.classes as any)["@mozilla.org/filepicker;1"].createInstance(Components.interfaces.nsIFilePicker) as nsIFilePicker;
  picker.init((Zotero.getMainWindow() as any).browsingContext, save ? "保存定制安装包（不会自动安装）" : "选择 PNG 图标", (save ? 1 : 0) as nsIFilePicker.Mode);
  picker.appendFilter(save ? "Zotero 插件" : "PNG 图片", save ? "*.xpi" : "*.png");
  if (save) { picker.defaultString = "文献助手-自定义.xpi"; picker.defaultExtension = "xpi"; }
  return new Promise((resolve) => picker.open({ done: (result: number) => resolve(result === picker.returnOK || result === picker.returnReplace ? picker.file : null) }));
}

export async function customizeInstalledPackage() {
  const win = Zotero.getMainWindow();
  try {
    if (!rootURI.startsWith("jar:")) throw new Error("此功能需要已安装的 XPI 版本，不支持开发目录加载。");
    const jar = Services.io.newURI(rootURI).QueryInterface!(Components.interfaces.nsIJARURI);
    const source = jar.JARFile.QueryInterface!(Components.interfaces.nsIFileURL).file;
    const bytes = await IOUtils.read(source.path);
    const current = JSON.parse(strFromU8(unzipSync(bytes)["manifest.json"]));
    const name = win.prompt("自定义插件管理器中显示的名称（不改变分析附件标题或插件内部界面名称）：", current.name);
    if (name === null) return;
    let icon: Uint8Array | undefined;
    if (win.confirm("是否更换插件管理器图标？\n确定：选择 PNG（建议正方形，96×96 或更大，≤2 MB）。\n取消：保留当前图标，继续修改名称。")) {
      const file = await pickFile(false);
      if (!file) return;
      if (file.fileSize > 2 * 1024 * 1024) throw new Error("图标不能超过 2 MB。");
      icon = await IOUtils.read(file.path);
    }
    const outputBytes = customizePackage(bytes, name, icon);
    const output = await pickFile(true);
    if (!output) return;
    if (output.equals(source)) throw new Error("不能覆盖正在使用的安装包，请另存到下载目录。");
    await IOUtils.write(output.path, outputBytes);
    win.alert(`定制安装包已保存：\n${output.path}\n\n请在 Zotero 的“工具 → 插件”中从此文件安装并重启。插件 ID 未改变，仍作为原插件更新。今后安装标准新版会恢复标准名称和图标，可再次定制。`);
  } catch (error) { win.alert(`定制失败：${String(error)}`); }
}
