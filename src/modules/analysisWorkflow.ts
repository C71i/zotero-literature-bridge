export type AnalysisScope =
  | "all"
  | "concepts"
  | "introduction"
  | "citations"
  | "methods"
  | "findings"
  | "physiology";
export const scopeLabels: Record<AnalysisScope, string> = {
  all: "全文分析",
  concepts: "概念与定义",
  introduction: "引言逻辑",
  citations: "引言引用核验",
  methods: "样本、设计与方法名称",
  findings: "研究问题与主要发现",
  physiology: "生理机制与结构",
};
export const scopeFields: Record<AnalysisScope, string[]> = {
  all: [
    "introduction_logic",
    "cited_views",
    "research_question",
    "research_design",
    "sample_context",
    "paradigms",
    "measures",
    "tasks",
    "statistical_methods",
    "key_findings",
    "contribution",
    "limitations",
    "physiology_notes",
    "uncertainties",
  ],
  concepts: ["concepts", "uncertainties"],
  introduction: ["introduction_logic", "uncertainties"],
  citations: ["cited_views", "uncertainties"],
  methods: [
    "research_design",
    "sample_context",
    "paradigms",
    "measures",
    "tasks",
    "statistical_methods",
    "uncertainties",
  ],
  findings: [
    "research_question",
    "key_findings",
    "contribution",
    "limitations",
    "uncertainties",
  ],
  physiology: ["physiology_notes", "uncertainties"],
};

export interface ChunkStore {
  get(input: string): Record<string, any> | undefined;
  put(input: string, result: Record<string, any>): Promise<void>;
}

/** Cache only successful parsed responses. One bounded file per source/scope. No API keys. */
export async function openChunkStore(
  identity: string,
  signature: string,
  fresh: boolean,
): Promise<ChunkStore> {
  const dir = PathUtils.join(
    Zotero.DataDirectory.dir,
    "literature-bridge-cache",
  );
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  const path = PathUtils.join(
    dir,
    Zotero.Utilities.Internal.md5(identity) + ".json",
  );
  let entries: Record<string, Record<string, any>> = {};
  if (!fresh && (await IOUtils.exists(path))) {
    try {
      const stat = await IOUtils.stat(path);
      if (typeof stat.size === "number" && stat.size <= 32 * 1024 * 1024) {
        const saved = JSON.parse(await IOUtils.readUTF8(path));
        if (
          saved.signature === signature &&
          saved.entries &&
          typeof saved.entries === "object"
        )
          entries = saved.entries;
      }
    } catch {
      /* Corrupt cache is never treated as evidence. */
    }
  }
  // Reset disk state before a fresh run, even if its very first request fails.
  await IOUtils.writeUTF8(path, JSON.stringify({ signature, entries }), {
    tmpPath: path + ".tmp",
  });
  const hash = (value: string) => Zotero.Utilities.Internal.md5(value);
  return {
    get(input) {
      const value = entries[hash(input)];
      return value ? JSON.parse(JSON.stringify(value)) : undefined;
    },
    async put(input, result) {
      entries[hash(input)] = JSON.parse(JSON.stringify(result));
      const serialized = JSON.stringify({ signature, entries });
      if (serialized.length > 16 * 1024 * 1024)
        throw new Error(
          "本篇断点缓存超过安全上限；已完成片段保留在上次检查点。",
        );
      await IOUtils.writeUTF8(path, serialized, { tmpPath: path + ".tmp" });
    },
  };
}

export function evidenceContext(
  body: string,
  quote: string,
): { text: string; ambiguous: boolean } | undefined {
  if (!quote?.trim()) return;
  const indices: number[] = [];
  let normalized = "";
  for (let i = 0; i < body.length; i++)
    if (!/\s/.test(body[i])) {
      normalized += body[i];
      indices.push(i);
    }
  const needle = quote.replace(/\s/g, "");
  const start = normalized.indexOf(needle);
  if (start < 0) return;
  const end = indices[start + needle.length - 1] + 1;
  return {
    text: body.slice(
      Math.max(0, indices[start] - 350),
      Math.min(body.length, end + 350),
    ),
    ambiguous: normalized.indexOf(needle, start + 1) >= 0,
  };
}
