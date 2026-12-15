import { unzipSync, strFromU8 } from "fflate";
import { getPref } from "../utils/prefs";
import { streamCompletion, RequestControl } from "./deepseekStream";
import { assertAiConfiguration, getAiModel } from "./aiApi";
import { exportDirectory, saveExport } from "./exportDestination";
import { getString } from "../utils/locale";
import { uploadMinerUPDF } from "./mineruUpload";
import {
  requestJSON,
  requestWithStage,
  DOWNLOAD_TIMEOUT_MS,
} from "./apiRequest";
import {
  ANALYSIS_TITLE,
  GENERATED_MARKER,
  hasGeneratedMarker,
  isAnalysisOutput,
  getParentItem,
  resolveAnalysisSource,
  readMarkdownSource,
  type AnalysisSource,
} from "./analysisSource";
import { parseDeepSeekAnalysis } from "./deepseekResponse";
import {
  CONCISE_PROMPT,
  CONCEPT_PROMPT,
  runConciseAnalysis,
} from "./conciseAnalysis";
import {
  fieldsForAnalysis,
  normalizedCitationLimit,
  type ContentOptions,
} from "./contentOptions";
import {
  openChunkStore,
  scopeLabels,
  type AnalysisScope,
} from "./analysisWorkflow";

const MINERU_URL = "https://mineru.net/api/v4";

function contentOptions(): ContentOptions {
  return {
    profile:
      getPref("analysisProfile") === "combined" ? "combined" : "concepts",
    definitions: getPref("includeDefinitions"),
    introduction: getPref("includeIntroduction"),
    citations: getPref("includeCitations"),
    methodNames: getPref("includeMethodNames"),
    physiology: getPref("includePhysiology"),
    limitations: getPref("includeLimitations"),
    citationLimit: normalizedCitationLimit(
      getPref("citationLimit"),
      getPref("citationCustomLimit"),
    ),
  };
}

type Analysis = {
  coverage?: {
    scope: AnalysisScope;
    completed: number;
    reused: number;
    requests: number;
    status: string;
  };
  introduction_logic?: string[];
  concepts?: Array<{
    name: string;
    definition: string;
    quotation: string;
    location?: string;
    evidence?: { id: string; text: string; ambiguous: boolean };
  }>;
  research_question?: string[];
  cited_views?: Array<{
    author_year?: string;
    claim_type?: string;
    quotation?: string;
    claim?: string;
    theory?: string;
    data?: string;
    reference?: string;
    doi?: string | null;
    apa?: string;
    location?: string;
    reference_numbers?: string[];
    numbered_references?: Array<{ number: string; reference: string }>;
    clarification?: { term: string; meaning: string; evidence: string };
    context_warning?: string;
  }>;
  research_design?: string[];
  sample_context?: string[];
  measures?: string[];
  paradigms?: string[];
  key_findings?: Array<{
    finding?: string;
    statistics?: string;
    location?: string;
  }>;
  contribution?: string[];
  limitations?: string[];
  physiology_notes?: Array<{
    name?: string;
    discussion?: string;
    location?: string;
  }>;
  tasks?: string[];
  statistical_methods?: string[];
  uncertainties?: string[];
};

type ReportStage = (message: string) => void;

async function parseWithMinerU(
  path: string,
  filename: string,
  report: ReportStage,
): Promise<string> {
  const token = getPref("mineruToken").trim();
  const pdfFile = Zotero.File.pathToFile(path);
  if (pdfFile.fileSize > 200 * 1024 * 1024)
    throw new Error("MinerU 云端 API 当前限制 PDF 不超过 200 MB。");
  const bytes = await IOUtils.read(path);
  const dataID = `zotero-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  report("正在申请 MinerU 上传地址……");
  const submitted = await requestJSON(
    `${MINERU_URL}/file-urls/batch`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        files: [
          { name: filename, data_id: dataID, is_ocr: getPref("mineruOCR") },
        ],
        model_version: "pipeline",
        enable_table: true,
        enable_formula: true,
      }),
    },
    "申请 MinerU 上传地址失败",
  );
  if (submitted.code !== 0)
    throw new Error(`MinerU：${submitted.msg || "提交失败"}`);
  const batchID = submitted.data?.batch_id;
  const uploadURL = submitted.data?.file_urls?.[0];
  if (!batchID || !uploadURL)
    throw new Error("MinerU 没有返回有效的任务或上传地址。");
  report("正在上传 PDF 到 MinerU……");
  await uploadMinerUPDF(uploadURL, bytes);

  report("正在等待 MinerU 解析 PDF……");
  const deadline = Date.now() + 10 * 60 * 1000;
  let result: any;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const status = await requestJSON(
      `${MINERU_URL}/extract-results/batch/${encodeURIComponent(batchID)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
      "查询 MinerU 解析状态失败",
    );
    if (status.code !== 0)
      throw new Error(`MinerU：${status.msg || "查询任务失败"}`);
    const rows = status.data?.extract_result;
    result = Array.isArray(rows)
      ? rows.find((row: any) => row.data_id === dataID) || rows[0]
      : rows;
    if (result?.state === "done") break;
    if (result?.state === "failed")
      throw new Error(`MinerU 解析失败：${result.err_msg || "未知错误"}`);
  }
  if (result?.state !== "done" || !result.full_zip_url)
    throw new Error("MinerU 解析超时；任务可能仍在云端处理中。");
  report("正在下载 MinerU 解析结果……");
  const zipResponse = await requestWithStage(
    "GET",
    result.full_zip_url,
    { responseType: "arraybuffer", timeout: DOWNLOAD_TIMEOUT_MS },
    "下载 MinerU 结果失败",
  );
  if (zipResponse.status < 200 || zipResponse.status >= 300)
    throw new Error(`下载 MinerU 结果失败 (${zipResponse.status})。`);
  const files = unzipSync(new Uint8Array(zipResponse.response as ArrayBuffer));
  const md = Object.keys(files).find((name) =>
    name.toLowerCase().endsWith("full.md"),
  );
  if (!md) throw new Error("MinerU 结果中未找到 full.md。");
  return strFromU8(files[md]);
}

async function analyzeWithDeepSeek(
  item: Zotero.Item,
  fullText: string,
  report: ReportStage,
  control: RequestControl,
  source: AnalysisSource,
  scope: AnalysisScope,
  fresh: boolean,
) {
  const creators = item.getCreators();
  const authorAPA = creators.map((creator) => {
    if (creator.fieldMode === 1) return creator.lastName;
    const initials = (creator.firstName || "")
      .split(/[\s-]+/)
      .filter(Boolean)
      .map((name) => `${name[0]}.`)
      .join(" ");
    return `${creator.lastName || ""}${initials ? `, ${initials}` : ""}`;
  });
  const formattedAuthors =
    authorAPA.length < 2
      ? authorAPA.join("")
      : `${authorAPA.slice(0, -1).join(", ")}, & ${authorAPA.at(-1)}`;
  const metadata = {
    title: item.getField("title"),
    year: item.getField("date"),
    doi: item.getField("DOI"),
    journal: item.getField("publicationTitle"),
    volume: item.getField("volume"),
    issue: item.getField("issue"),
    pages: item.getField("pages"),
    authorAPA: formattedAuthors,
    authors: creators.map((c) =>
      c.fieldMode === 1
        ? c.lastName
        : [c.firstName, c.lastName].filter(Boolean).join(" "),
    ),
    zoteroURI: `zotero://select/library/items/${item.key}`,
  };
  let chunkLabel = "";
  const model = getAiModel();
  const endpoint = assertAiConfiguration();
  const options = contentOptions();
  const profile =
    scope === "all"
      ? options.profile
      : scope === "concepts"
        ? "concepts"
        : "combined";
  const fields = fieldsForAnalysis(scope, options);
  if (fields.every((field) => field === "uncertainties"))
    throw new Error(
      "未启用任何概念素材栏目，请在文献梳理助手设置中至少开启一项。不会发送空分析请求。",
    );
  const citationRule =
    options.citationLimit === null || options.citationLimit > 8
      ? "每片段可提取多条有独立查阅价值的被引观点，不设固定条数；仍需避免重复和无关摘录"
      : "精简模式每片段最多1条、扩展模式最多2条";
  const basePrompt =
    profile === "concepts"
      ? CONCEPT_PROMPT
      : CONCISE_PROMPT.replace(
          "精简模式每片段最多1条、扩展模式最多2条",
          citationRule,
        );
  const prompt =
    basePrompt +
    (profile === "concepts"
      ? ""
      : getPref("analysisDetailMode") === "expanded"
        ? "\n详略模式：扩展。关键发现最多5条，其他仍遵循短句、证据可核验及不推断原则。"
        : "\n详略模式：精简。关键发现最多3条；其余栏目遵守模板中的数量限制。") +
    `\n本次仅输出这些字段：${fields.join(",")}。其他字段不生成。${fields.includes("cited_views") ? (options.citationLimit === null ? "cited_views 不设全篇数量上限，但只选有独立查阅价值且可核验的引用。" : `cited_views 全篇最多精选 ${options.citationLimit} 条。`) : ""}不要为关闭的栏目额外生成内容。`;
  const signature = Zotero.Utilities.Internal.md5(
    JSON.stringify([
      "workflow-2.11.0",
      fullText,
      metadata,
      model,
      prompt,
      3072,
      0.1,
      endpoint,
    ]),
  );
  const store = await openChunkStore(
    `${item.libraryID}:${item.key}:${source.attachment.key}:${scope}`,
    signature,
    fresh,
  );
  const analysis = await runConciseAnalysis(
    fullText,
    async (input) => {
      control.check();
      const response = await streamCompletion(
        {
          model,
          messages: [
            { role: "system", content: prompt },
            { role: "user", content: `论文标题：${metadata.title}\n${input}` },
          ],
          response_format: { type: "json_object" },
          thinking: { type: "disabled" },
          max_tokens: 3072,
          temperature: 0.1,
        },
        (message) => report(`当前片段：${chunkLabel}\n${message}`),
        control,
      );
      return parseDeepSeekAnalysis(response);
    },
    (message) => {
      control.check();
      if (message.startsWith("发送正文块"))
        chunkLabel = message.replace(/，等待 AI 返回……$/, "");
      report(message);
    },
    {
      scope,
      profile,
      store,
      detailMode:
        getPref("analysisDetailMode") === "expanded" ? "expanded" : "compact",
      fields,
      citationLimit: options.citationLimit,
    },
  );
  return { metadata, analysis: analysis as Analysis, profile };
}

export function render(
  metadata: any,
  analysis: Analysis,
  detailMode: "compact" | "expanded" = "compact",
  profile: "concepts" | "combined" = "combined",
) {
  const showEvidenceContexts = detailMode === "expanded";
  const evidence: Array<{ id: string; text: string; ambiguous: boolean }> = [];
  for (const entry of [
    ...(analysis.concepts || []),
    ...(analysis.cited_views || []),
    ...(analysis.physiology_notes || []),
  ] as any[]) {
    if (entry.evidence) evidence.push(entry.evidence);
  }
  const evidenceLink = (entry: any) =>
    showEvidenceContexts && entry.evidence
      ? `[查看原文上下文](#${entry.evidence.id})${entry.evidence.ambiguous ? "（同句多处出现，显示首处，需核对）" : ""}`
      : "";
  const authors = metadata.authors.join(", ") || "未知";
  const doi = metadata.doi
    ? String(metadata.doi).replace(/^https?:\/\/doi\.org\//i, "")
    : "";
  const cite = analysis.cited_views?.length
    ? analysis.cited_views
        .map((e) => {
          const onlyText = (value: unknown) =>
            typeof value === "string" ? value.trim() : "";
          const quote = onlyText(e.quotation);
          const data = onlyText(e.data);
          const claim = onlyText(e.claim);
          const theory = onlyText(e.theory);
          const doi = onlyText(e.doi);
          const reference = onlyText(e.reference) || onlyText(e.apa);
          const referenceNumbers = Array.isArray(e.reference_numbers)
            ? e.reference_numbers
            : [];
          const numberedReferences = Array.isArray(e.numbered_references)
            ? e.numbered_references
            : [];
          const quoteNumbers = new Set(quote.match(/\d+(?:\.\d+)?%?/g) || []);
          const dataNumbers = data.match(/\d+(?:\.\d+)?%?/g) || [];
          const extraData =
            data &&
            (!quote ||
              (dataNumbers.length
                ? dataNumbers.some((number) => !quoteNumbers.has(number))
                : !quote.includes(data)));
          const summary = quote
            ? /[\u3400-\u9fff]/u.test(quote)
              ? ""
              : claim
            : data || claim;
          const main = [
            summary ? `- ${summary}` : "",
            theory && !quote.includes(theory) ? `- 理论：${theory}` : "",
            quote && extraData ? `- 数据：${data}` : "",
            e.clarification
              ? `- 指代说明（AI 整理）：${e.clarification.term}指${e.clarification.meaning}${showEvidenceContexts ? `；原文依据：${e.clarification.evidence}` : ""}`
              : "",
            quote
              ? quote
                  .split(/\r?\n/)
                  .map((line) => `> ${line}`)
                  .join("\n")
              : "",
          ]
            .filter(Boolean)
            .join("\n\n");
          const source = [
            e.context_warning ? `待核查：${e.context_warning}` : "",
            numberedReferences.length
              ? numberedReferences
                  .map((r) => `出处：[${r.number}] ${r.reference}`)
                  .join("  \n")
              : reference
                ? `出处：${reference}`
                : "",
            doi
              ? `DOI：[${doi}](https://doi.org/${doi.replace(/^https?:\/\/doi\.org\//i, "")})`
              : "",
            e.location ? `位置：${e.location}` : "",
            evidenceLink(e),
          ]
            .filter(Boolean)
            .join("  \n");
          return [
            `### ${referenceNumbers.length ? `[${referenceNumbers.join(", ")}] ` : ""}${referenceNumbers.length > 1 ? "联合引用（不单独归因）" : onlyText(e.author_year) || "作者年份待核查"}`,
            main,
            source,
          ]
            .filter(Boolean)
            .join("\n\n");
        })
        .join("\n\n")
    : "";
  const methods = [
    ...(analysis.research_design || []).slice(0, 1),
    ...(analysis.paradigms || []).slice(0, 3).map((value) => `[[${value}]]`),
    ...(analysis.measures || []).slice(0, 3).map((value) => `[[${value}]]`),
    ...(analysis.tasks || []).slice(0, 3).map((value) => `[[${value}]]`),
    ...(analysis.statistical_methods || [])
      .slice(0, 3)
      .map((value) => `[[${value}]]`),
  ];
  const core = [
    analysis.research_question?.length
      ? `- 研究问题：${analysis.research_question[0]}`
      : "",
    analysis.sample_context?.length
      ? `- 对象/样本：${analysis.sample_context[0]}`
      : "",
    methods.length
      ? `- 设计/测量/方法：${[...new Set(methods)].join("；")}`
      : "",
    analysis.key_findings?.length
      ? `- 主要发现：${analysis.key_findings
          .slice(0, detailMode === "expanded" ? 5 : 3)
          .map(
            (e) =>
              `${e.finding || ""}${e.statistics ? `（${e.statistics}）` : ""}`,
          )
          .filter(Boolean)
          .join("；")}`
      : "",
    analysis.contribution?.length
      ? `- 贡献/用途：${analysis.contribution[0]}`
      : "",
    analysis.limitations?.length
      ? `- 作者指出的局限：${analysis.limitations.slice(0, 2).join("；")}`
      : "",
  ].filter(Boolean);
  const physiology = (analysis.physiology_notes || [])
    .slice(0, profile === "concepts" ? 8 : 2)
    .map(
      (e) =>
        `- ${e.name ? `[[${e.name}]]：` : ""}${e.discussion || ""}${e.location ? `（${e.location}）` : ""}`,
    );
  const conceptCards = (analysis.concepts || []).map((entry) => {
    const definition = entry.definition?.trim() || "";
    const quote = entry.quotation?.trim() || "";
    const sameText = definition.replace(/\s/g, "") === quote.replace(/\s/g, "");
    return [
      `### [[${entry.name}]]`,
      definition ? `文中界定：${definition}` : "",
      quote && !sameText
        ? quote
            .split(/\r?\n/)
            .map((line) => `> ${line}`)
            .join("\n")
        : "",
      entry.location ? `位置：${entry.location}` : "",
      evidenceLink(entry),
    ]
      .filter(Boolean)
      .join("\n\n");
  });
  const methodIndex = [
    ["范式", analysis.paradigms],
    ["测量工具", analysis.measures],
    ["任务", analysis.tasks],
    ["统计方法", analysis.statistical_methods],
  ]
    .filter(([, values]) => (values as string[] | undefined)?.length)
    .map(
      ([label, values]) =>
        `- ${label}：${(values as string[]).map((value) => `[[${value}]]`).join("；")}`,
    );
  const sections =
    profile === "concepts"
      ? [
          !conceptCards.length &&
          !cite &&
          !methodIndex.length &&
          !physiology.length
            ? "## 检出情况\n\n未提取到可核验的概念素材；这不等于原文没有相关内容。请检查全文 Markdown，必要时单独复查模块。"
            : "",
          conceptCards.length
            ? `## 概念与界定\n\n${conceptCards.join("\n\n")}`
            : "",
          cite
            ? `## 被引理论、观点与数据\n\n> 按本文转述；未核被引原文。\n\n${cite}`
            : "",
          methodIndex.length
            ? `## 范式与方法名称\n\n${methodIndex.join("\n")}`
            : "",
          physiology.length
            ? `## 生理结构与机制的原文讨论\n\n${physiology.join("\n")}`
            : "",
          analysis.uncertainties?.length
            ? `## 回查提示\n\n${analysis.uncertainties
                .slice(0, 2)
                .map((line) => `- ${line}`)
                .join("\n")}`
            : "",
        ].filter(Boolean)
      : [
          core.length ? `## 快速阅读\n\n${core.join("\n")}` : "",
          analysis.introduction_logic?.length
            ? `## 引言逻辑\n\n${analysis.introduction_logic
                .slice(0, 4)
                .map((line) => `- ${line}`)
                .join("\n")}`
            : "",
          cite
            ? `## 值得回查的观点、理论与数据\n\n> 被引观点按本文转述；未核被引原文。\n\n${cite}`
            : "",
          physiology.length
            ? `## 关键生理内容\n\n${physiology.join("\n")}`
            : "",
          analysis.uncertainties?.length
            ? `## 回查提示\n\n${analysis.uncertainties
                .slice(0, 2)
                .map((line) => `- ${line}`)
                .join("\n")}`
            : "",
        ].filter(Boolean);
  let output = [
    "---",
    `title: ${JSON.stringify(metadata.title || "Untitled")}`,
    `authors: ${JSON.stringify(authors)}`,
    `year: ${JSON.stringify(String(metadata.year || "").slice(0, 4))}`,
    `doi: ${JSON.stringify(doi)}`,
    `zotero: ${JSON.stringify(metadata.zoteroURI)}`,
    "tags:",
    profile === "concepts" ? "  - concept-material" : "  - paper-analysis",
    "---",
    "",
    `# ${metadata.title || "未命名论文"}`,
    "",
    `- 作者：${authors}`,
    `- 年份：${String(metadata.year || "").slice(0, 4) || "未注明"}`,
    `- DOI：${doi ? `[${doi}](https://doi.org/${doi})` : "未提供"}`,
    `- Zotero：${metadata.zoteroURI}`,
    "",
    ...sections.flatMap((section) => [section, ""]),
    profile === "concepts"
      ? "> 概念素材来自本文；被引观点未经被引原文核验。"
      : "> AI 快速阅读卡片；引用为本文转述，重要结论请按出处回查。",
  ].join("\n");
  if (analysis.coverage) {
    const c = analysis.coverage;
    output += `\n\n*分析范围：${scopeLabels[c.scope]}；正文片段 ${c.completed}，缓存复用 ${c.reused}，本次请求 ${c.requests}。*\n`;
  }
  if (showEvidenceContexts && evidence.length)
    output +=
      "\n## 原文上下文\n\n" +
      evidence
        .map(
          (e) =>
            `### ${e.id}\n\n${e.ambiguous ? "同一摘录有多处匹配，以下为首处，请人工核对。\n\n" : ""}原文窗口（边界可能截断句子）：\n\n${e.text
              .split(/\r?\n/)
              .map((line) => "> " + line)
              .join("\n")}`,
        )
        .join("\n\n");
  return output;
}

async function importAttachment(
  parent: Zotero.Item,
  markdown: string,
  title = ANALYSIS_TITLE,
) {
  if (!parent.id) throw new Error("文献条目尚未保存到 Zotero 数据库。");
  const tempFile = Zotero.getTempDirectory().clone();
  tempFile.append(`literature-bridge-${parent.key}-${Date.now()}.md`);
  tempFile.create(tempFile.NORMAL_FILE_TYPE ?? 0, 0o600);
  try {
    await Zotero.File.putContentsAsync(tempFile, markdown, "UTF-8");
    const attachment = await Zotero.Attachments.importFromFile({
      file: tempFile,
      parentItemID: parent.id,
      title,
      contentType: "text/markdown",
      charset: "utf-8",
    });
    attachment.setNote(GENERATED_MARKER);
    await attachment.saveTx();
    // Never delete old output: it may contain the user's manual edits.
    return attachment;
  } finally {
    try {
      tempFile.remove(false);
    } catch {
      /* Zotero may move the source during import. */
    }
  }
}

export async function analyzeItem(
  item: Zotero.Item,
  report: ReportStage = () => {},
) {
  return analyzeSource(await resolveAnalysisSource(item), report);
}

export async function analyzeSource(
  source: AnalysisSource,
  report: ReportStage = () => {},
  control = new RequestControl(),
  scope: AnalysisScope = "all",
  fresh = false,
) {
  control.check();
  assertAiConfiguration();
  const item = source.parent;
  let text: string;
  if (source.kind === "markdown") {
    report(
      `正在读取已有全文 Markdown：${source.attachment.getField("title")}……`,
    );
    text = await readMarkdownSource(source);
  } else {
    if (!getPref("mineruToken").trim())
      throw new Error(
        "该条目没有全文 Markdown。请添加 Markdown 附件，或填写 MinerU Token 以解析 PDF。",
      );
    const path = await source.attachment.getFilePathAsync();
    if (!path) throw new Error("PDF 尚未下载到本机，或文件链接当前不可用。");
    text = await parseWithMinerU(
      path,
      source.attachment.attachmentFilename || `${item.key}.pdf`,
      report,
    );
  }
  if (!text.trim()) throw new Error("MinerU 返回了空的 Markdown。");
  control.check();
  report("准备发送 AI 请求，单次首段有效正文等待上限 180 秒……");
  const { metadata, analysis, profile } = await analyzeWithDeepSeek(
    item,
    text,
    report,
    control,
    source,
    scope,
    fresh,
  );
  control.check();
  control.abort = undefined;
  report("正在保存 Markdown 附件……");
  return importAttachment(
    item,
    render(
      metadata,
      analysis,
      getPref("analysisDetailMode") === "expanded" ? "expanded" : "compact",
      profile,
    ),
    scope === "all"
      ? ANALYSIS_TITLE
      : `${ANALYSIS_TITLE} · ${scopeLabels[scope]}`,
  );
}

function safeName(value: string) {
  return (
    value
      // Windows paths cannot contain these control characters.
      // eslint-disable-next-line no-control-regex
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 150) || "paper"
  );
}

function chooseExportPath(
  defaultName: string,
  directory: nsIFile | null,
): Promise<nsIFile | null> {
  return new Promise((resolve) => {
    const picker = (Components.classes as any)[
      "@mozilla.org/filepicker;1"
    ].createInstance(Components.interfaces.nsIFilePicker) as nsIFilePicker;
    picker.init(
      (Zotero.getMainWindow() as any).browsingContext,
      "导出文献分析 Markdown",
      1 as nsIFilePicker.Mode,
    );
    if (directory) picker.displayDirectory = directory;
    picker.defaultString = defaultName;
    picker.defaultExtension = "md";
    picker.appendFilter("Markdown", "*.md");
    picker.open({
      done: (result: number) =>
        resolve(
          result === picker.returnOK || result === picker.returnReplace
            ? picker.file
            : null,
        ),
    });
  });
}

export async function exportAnalysisBesidePDF(item: Zotero.Item) {
  const selected = hasGeneratedMarker(item) ? item : undefined;
  if (selected?.parentID) item = Zotero.Items.get(selected.parentID);
  if (!item.isRegularItem())
    throw new Error("请选择文献条目或插件生成的分析附件。");
  const analysis =
    selected ||
    item
      .getAttachments()
      .map((id) => Zotero.Items.get(id))
      .filter(
        (child) =>
          !child.deleted && child?.getField("title") === ANALYSIS_TITLE,
      )
      .sort((a, b) => b.id - a.id)[0];
  if (!analysis) throw new Error(getString("export-no-analysis"));
  const analysisPath = await analysis.getFilePathAsync();
  const pdf = (await item.getBestAttachments()).find(
    (candidate) => candidate.attachmentContentType === "application/pdf",
  );
  const pdfPath = pdf ? await pdf.getFilePathAsync() : false;
  if (!analysisPath)
    throw new Error("无法定位 Markdown 分析附件，请先下载附件或修复文件链接。");
  const output = await chooseExportPath(
    `${safeName(item.getField("title"))} - ${safeName(String(analysis.getField("title")))}.md`,
    exportDirectory(pdfPath),
  );
  if (!output) return false;
  const markdown = await Zotero.File.getContentsAsync(analysisPath, "UTF-8");
  await saveExport(output, String(markdown));
  return output.path;
}

export type AnalysisExportTarget = {
  parent: Zotero.Item;
  attachment: Zotero.Item;
};

/** Resolve one latest analysis per selected parent, preferring an explicitly selected analysis attachment. */
export function collectAnalysisExportTargets(items: Zotero.Item[]) {
  const targets = new Map<number, AnalysisExportTarget>();
  const missing: string[] = [];
  for (const selected of items) {
    let parent: Zotero.Item;
    try {
      parent = getParentItem(selected);
    } catch {
      missing.push(String(selected.getField("title") || "未命名条目"));
      continue;
    }
    if (isAnalysisOutput(selected)) {
      targets.set(parent.id, { parent, attachment: selected });
      continue;
    }
    if (targets.has(parent.id)) continue;
    const attachment = parent
      .getAttachments()
      .map((id) => Zotero.Items.get(id))
      .filter((child): child is Zotero.Item =>
        Boolean(child && !child.deleted && isAnalysisOutput(child)),
      )
      .sort((a, b) => b.id - a.id)[0];
    if (attachment) targets.set(parent.id, { parent, attachment });
    else missing.push(String(parent.getField("title") || "未命名文献"));
  }
  return { targets: [...targets.values()], missing };
}

export function chooseExportFolder(): Promise<nsIFile | null> {
  return new Promise((resolve) => {
    const picker = (Components.classes as any)[
      "@mozilla.org/filepicker;1"
    ].createInstance(Components.interfaces.nsIFilePicker) as nsIFilePicker;
    picker.init(
      (Zotero.getMainWindow() as any).browsingContext,
      "选择批量导出文件夹",
      2 as nsIFilePicker.Mode,
    );
    const remembered = exportDirectory();
    if (remembered) picker.displayDirectory = remembered;
    picker.open({
      done: (result: number) =>
        resolve(result === picker.returnOK ? picker.file : null),
    });
  });
}

export async function exportAnalysisToDirectory(
  target: AnalysisExportTarget,
  directory: nsIFile,
) {
  const sourcePath = await target.attachment.getFilePathAsync();
  if (!sourcePath) throw new Error("分析 Markdown 附件尚未下载到本机。");
  const body = String(await Zotero.File.getContentsAsync(sourcePath, "UTF-8"));
  const paperTitle = safeName(
    String(target.parent.getField("title") || "未命名文献"),
  );
  const analysisTitle = String(target.attachment.getField("title") || "");
  const detail =
    analysisTitle && analysisTitle !== ANALYSIS_TITLE
      ? ` - ${safeName(analysisTitle.replace(/^文献梳理助手分析\s*[·-]?\s*/, ""))}`
      : "";
  const base = `AI 总结 - ${paperTitle}${detail}`;
  let outputName = `${base}.md`;
  let suffix = 2;
  let output = directory.clone();
  output.append(outputName);
  while (output.exists()) {
    outputName = `${base} (${suffix++}).md`;
    output = directory.clone();
    output.append(outputName);
  }
  await saveExport(output, body);
  return output.path;
}
