import { getPref, setPref } from "../utils/prefs";

/** Ignore stale/unmounted paths without deleting the user's saved preference. */
export function existingDirectory(path: string): nsIFile | null {
  if (!path) return null;
  try {
    const file = Zotero.File.pathToFile(path);
    return file.exists() && file.isDirectory() ? file : null;
  } catch { return null; }
}

export function exportDirectory(pdfPath?: string | false): nsIFile | null {
  if (getPref("rememberExportDirectory")) {
    const saved = existingDirectory(getPref("lastExportDirectory"));
    if (saved) return saved;
  }
  if (pdfPath) {
    try { return existingDirectory(Zotero.File.pathToFile(pdfPath).parent.path); }
    catch { /* Let the save dialog use its normal fallback. */ }
  }
  return null;
}

export async function saveExport(output: nsIFile, markdown: string) {
  await Zotero.File.putContentsAsync(output, markdown, "UTF-8");
  // Only a successful save changes the remembered folder, never cancellation.
  if (getPref("rememberExportDirectory")) setPref("lastExportDirectory", output.parent.path);
}
