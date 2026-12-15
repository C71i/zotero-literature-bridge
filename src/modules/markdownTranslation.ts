import { getPref } from "../utils/prefs";
import { resolveAnalysisSource, readMarkdownSource } from "./analysisSource";
import { RequestControl, streamCompletion } from "./deepseekStream";

const CHUNK_CHARS = 3200;
const CHUNK_LINES = 70;

type Line = {
  prefix: string;
  body: string;
  ending: string;
  translate: boolean;
};

/** Keep Markdown control characters and non-prose blocks out of the model input. */
export function prepareTranslationLines(markdown: string): Line[] {
  const lines: Line[] = [];
  let fence = "";
  let math = false;
  let frontmatter = false;
  let htmlComment = false;
  for (const [index, raw] of markdown.split(/(?<=\n)/).entries()) {
    if (!raw && index) continue;
    const ending = raw.endsWith("\r\n")
      ? "\r\n"
      : raw.endsWith("\n")
        ? "\n"
        : "";
    const content = ending ? raw.slice(0, -ending.length) : raw;
    const trimmed = content.trim();
    if (index === 0 && trimmed === "---") frontmatter = true;
    else if (frontmatter && (trimmed === "---" || trimmed === "..."))
      frontmatter = false;
    const fenceMatch = content.match(/^ {0,3}(`{3,}|~{3,})/);
    const isFence = Boolean(fenceMatch);
    const wasFence = Boolean(fence);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length
      )
        fence = "";
    }
    const wasMath = math;
    if (trimmed === "$$") math = !math;
    const wasComment = htmlComment;
    if (content.includes("<!--")) htmlComment = true;
    if (content.includes("-->")) htmlComment = false;
    const protectedLine =
      frontmatter ||
      isFence ||
      wasFence ||
      math ||
      wasMath ||
      htmlComment ||
      wasComment ||
      /^(?: {4}|\t)/.test(content) ||
      !trimmed ||
      /^\s*(?:[-*_]\s*){3,}$/.test(content) ||
      /^\s*\|?[\s:|-]+\|[\s:|-]+\|?\s*$/.test(content) ||
      /^\s*<[/!?A-Za-z]/.test(content) ||
      /^\s*\[[^\]]+\]:\s*\S+/.test(content);
    const prefix = protectedLine
      ? ""
      : content.match(
          /^(?:\s{0,3}(?:>\s*)*)?(?:(?:#{1,6}|[-*+]|\d+[.)])\s+)?/,
        )?.[0] || "";
    const body = content.slice(prefix.length);
    if (
      !protectedLine &&
      body.length > 1800 &&
      protectInline(body).safe.length > 1800
    ) {
      let remaining = body;
      let first = true;
      while (remaining.length > 1800) {
        const spans = [...remaining.matchAll(protectedSpan)].map((match) => ({
          start: match.index,
          end: match.index + match[0].length,
        }));
        const safe = (position: number) =>
          spans.every((span) => position <= span.start || position >= span.end);
        let size = 1800;
        for (let position = 1800; position >= 900; position--) {
          if (safe(position) && /[。.;；\s]/.test(remaining[position - 1])) {
            size = position;
            break;
          }
        }
        if (!safe(size)) {
          while (size > 0 && !safe(size)) size--;
          if (!size)
            size =
              spans.find((span) => span.start < 1800 && span.end > 1800)?.end ||
              1800;
        }
        lines.push({
          prefix: first ? prefix : "",
          body: remaining.slice(0, size),
          ending: "",
          translate: true,
        });
        remaining = remaining.slice(size);
        first = false;
      }
      lines.push({
        prefix: first ? prefix : "",
        body: remaining,
        ending,
        translate: Boolean(remaining.trim()),
      });
    } else
      lines.push({
        prefix,
        body,
        ending,
        translate: !protectedLine && Boolean(body.trim()),
      });
  }
  return lines;
}

export function translationChunks(lines: Line[]): number[][] {
  const chunks: number[][] = [];
  let current: number[] = [];
  let chars = 0;
  for (const [index, line] of lines.entries()) {
    if (!line.translate) continue;
    if (
      current.length &&
      (chars + line.body.length > CHUNK_CHARS || current.length >= CHUNK_LINES)
    ) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(index);
    chars += line.body.length;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

const protectedSpan =
  /!\[[^\]]*\]\([^\n)]*\)|\[[^\]]+\]\([^\n)]*\)|`+[^`\n]+`+|\$[^$\n]+\$|https?:\/\/[^\s<>]+/g;

export function protectInline(text: string) {
  const spans: string[] = [];
  const safe = text.replace(protectedSpan, (value) => {
    const marker = `⟦LB${spans.length}⟧`;
    spans.push(value);
    return marker;
  });
  return {
    safe,
    restore(output: string) {
      if (!spans.every((_, index) => output.split(`⟦LB${index}⟧`).length === 2))
        throw new Error("翻译未保留链接、公式或代码标记；未保存不完整文件。");
      if (
        [...output.matchAll(/⟦LB(\d+)⟧/g)].some(
          (match) => Number(match[1]) >= spans.length,
        )
      )
        throw new Error("翻译出现未知标记；未保存文件。");
      return output.replace(/⟦LB(\d+)⟧/g, (_, index) => spans[Number(index)]);
    },
  };
}

export async function translateMarkdown(
  markdown: string,
  report: (message: string) => void,
  control: RequestControl,
  complete: typeof streamCompletion = streamCompletion,
) {
  const lines = prepareTranslationLines(markdown);
  const chunks = translationChunks(lines);
  if (!chunks.length) throw new Error("Markdown 没有可翻译的正文。");
  const model = getPref("deepseekModel").trim() || "deepseek-flash";

  async function translateChunk(chunk: number[], index: number, depth = 0): Promise<void> {
    control.check();
    const protectedLines = chunk.map((line) => protectInline(lines[line].body));
    const label = `第 ${index + 1}/${chunks.length} 段${depth ? `（拆分重试 ${depth}）` : ""}`;
    report(`正在翻译${label}……`);
    const response = await complete(
      {
        model,
        thinking: { type: "disabled" },
        max_tokens: 4096,
        messages: [
          {
            role: "system",
            content:
              "将用户提供的 Markdown 文本逐行翻译成简体中文。只返回 JSON 字符串数组，与输入数组逐项对应。不要添加解释；保留 ⟦LB数字⟧ 占位符、引用编号、作者姓名、数字和 Markdown 表格竖线。不得删减或推断原文。",
          },
          {
            role: "user",
            content: JSON.stringify(protectedLines.map((line) => line.safe)),
          },
        ],
      },
      (message) => report(`${label}：${message}`),
      control,
    );
    if (response.choices?.[0]?.finish_reason !== "stop")
      throw new Error("翻译输出未正常结束；未保存不完整文件。");
    let translated: unknown;
    try {
      let content = String(response.choices[0].message.content).trim();
      content = content
        .replace(/^```(?:json)?\s*\n?/, "")
        .replace(/\n?```$/, "")
        .trim();
      translated = JSON.parse(content);
    } catch {
      translated = null;
    }
    const valid = Array.isArray(translated) &&
      translated.length === chunk.length &&
      translated.every((value) => typeof value === "string" && value.trim());
    if (!valid) {
      if (chunk.length > 1 && depth < 6) {
        const middle = Math.ceil(chunk.length / 2);
        report(`${label}格式不完整，自动拆分后重试……`);
        await translateChunk(chunk.slice(0, middle), index, depth + 1);
        await translateChunk(chunk.slice(middle), index, depth + 1);
        return;
      }
      throw new Error("翻译行数或内容不完整；已缩小重试，仍无法校验，未保存文件。");
    }
    const translatedRows = translated as string[];
    try {
      for (const [position, lineIndex] of chunk.entries()) {
        const value = protectedLines[position].restore(translatedRows[position].replace(/[\r\n]+/g, " ").trim());
        const originalPipes = (lines[lineIndex].body.match(/(?<!\\)\|/g) || []).length;
        if (originalPipes && (value.match(/(?<!\\)\|/g) || []).length !== originalPipes)
          throw new Error("翻译改变了表格列结构；未保存文件。");
        lines[lineIndex].body = value;
      }
    } catch (error) {
      if (chunk.length > 1 && depth < 6) {
        const middle = Math.ceil(chunk.length / 2);
        report(`${label}未通过结构校验，自动拆分后重试……`);
        await translateChunk(chunk.slice(0, middle), index, depth + 1);
        await translateChunk(chunk.slice(middle), index, depth + 1);
        return;
      }
      throw error;
    }
  }

  for (const [index, chunk] of chunks.entries()) {
    await translateChunk(chunk, index);
  }
  control.check();
  return lines.map((line) => line.prefix + line.body + line.ending).join("");
}

function translatedName(filename: string, index: number) {
  const stem = filename.replace(/\.(md|markdown)$/i, "");
  return `${stem} - 中文翻译${index ? ` (${index + 1})` : ""}.md`;
}

/** Save a new file only after every chunk has passed validation. Never overwrite the source. */
export async function translateAttachment(
  item: Zotero.Item,
  directory: nsIFile | null,
  report: (message: string) => void,
  control: RequestControl,
) {
  const source = await resolveAnalysisSource(item);
  if (source.kind !== "markdown")
    throw new Error("该文献没有全文 Markdown 附件；翻译不会自动调用 MinerU。");
  const sourcePath = await source.attachment.getFilePathAsync();
  if (!sourcePath) throw new Error("全文 Markdown 附件尚未下载到本机。");
  const sourceFile = Zotero.File.pathToFile(sourcePath);
  const targetDirectory = directory || sourceFile.parent;
  if (!targetDirectory.exists() || !targetDirectory.isDirectory())
    throw new Error("翻译目标文件夹不可用。");
  const original = await readMarkdownSource(source);
  const translated = await translateMarkdown(original, report, control);
  control.check();
  report("正在保存译文……");
  for (let index = 0; index < 1000; index++) {
    const file = targetDirectory.clone();
    file.append(translatedName(sourceFile.leafName, index));
    if (file.path === sourcePath || file.exists()) continue;
    await IOUtils.write(file.path, new TextEncoder().encode(translated), {
      mode: "create",
    });
    report("正在将译文添加到 Zotero 文献条目……");
    const importFile = Zotero.getTempDirectory().clone();
    importFile.append(`literature-bridge-translation-${source.parent.key}-${Date.now()}.md`);
    try {
      await IOUtils.write(importFile.path, new TextEncoder().encode(translated), { mode: "create" });
      const attachment = await Zotero.Attachments.importFromFile({
        file: importFile,
        parentItemID: source.parent.id,
        title: file.leafName.replace(/\.(md|markdown)$/i, ""),
        contentType: "text/markdown",
        charset: "utf-8",
      });
      await attachment.saveTx();
      return { path: file.path, attachment };
    } catch (error) {
      throw new Error(`译文文件已保存到 ${file.path}，但添加为 Zotero 子附件失败：${String(error)}`);
    } finally {
      try { if (importFile.exists()) await IOUtils.remove(importFile.path); } catch { /* Zotero may move the temporary import file. */ }
    }
  }
  throw new Error("目标目录中已有过多同名译文，未写入新文件。");
}

export function chooseTranslationFolder(): Promise<nsIFile | null> {
  return new Promise((resolve) => {
    const picker = (Components.classes as any)[
      "@mozilla.org/filepicker;1"
    ].createInstance(Components.interfaces.nsIFilePicker) as nsIFilePicker;
    picker.init(
      (Zotero.getMainWindow() as any).browsingContext,
      "选择译文文件夹",
      2 as nsIFilePicker.Mode,
    );
    picker.open({
      done: (result: number) =>
        resolve(result === picker.returnOK ? picker.file : null),
    });
  });
}
