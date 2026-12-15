const compact = (text: string) => text.replace(/\s+/g, "");

const superscriptDigits: Record<string, string> = {
  "⁰": "0",
  "¹": "1",
  "²": "2",
  "³": "3",
  "⁴": "4",
  "⁵": "5",
  "⁶": "6",
  "⁷": "7",
  "⁸": "8",
  "⁹": "9",
};

/** Recognize common numeric citation styles without interpreting 4-digit years as reference IDs. */
export function citationNumbers(text: string): string[] {
  const numbers = new Set<string>();
  const tokens: string[] = [];
  for (const match of text.matchAll(
    /[\u005B［【]([\d\s,，;；、–—-]+)[\u005D］】]|[（(]((?:\d{1,3})(?:\s*[,，;；、–—-]\s*\d{1,3})*)[）)]|([⁰¹²³⁴⁵⁶⁷⁸⁹]+)|\^(\d{1,3})\^/g,
  )) {
    if (match[1]) tokens.push(match[1]);
    else if (match[2]) tokens.push(match[2]);
    else if (match[3])
      tokens.push(
        [...match[3]].map((digit) => superscriptDigits[digit]).join(","),
      );
    else if (match[4]) tokens.push(match[4]);
  }
  for (const token of tokens) {
    for (const part of token.split(/[,，;；、]/)) {
      const range = part.trim().match(/^(\d+)\s*[-–—]\s*(\d+)$/);
      if (range) {
        if (+range[2] >= +range[1] && +range[2] - +range[1] < 100) {
          for (let n = +range[1]; n <= +range[2]; n++) numbers.add(String(n));
        }
      } else if (/^\s*\d+\s*$/.test(part)) numbers.add(String(+part));
    }
  }
  return [...numbers];
}

export function verifyCitation(entry: any, body: string, references: string[]) {
  const source = compact(body),
    quote = compact(entry.quotation || "");
  const position = source.indexOf(quote);
  // Discard AI-provided IDs and derived fields; reconstruct from local evidence.
  delete entry.reference_numbers;
  delete entry.numbered_references;
  delete entry.context_warning;
  if (!quote || position < 0) return;
  const tail = source.slice(position + quote.length);
  const adjacent =
    tail.match(
      /^[。.!！?？,，;；:]?(?:[\u005B［【][\d,，;；、–—-]+[\u005D］】]|[（(]\d{1,3}(?:[,，;；、–—-]\d{1,3})*[）)]|[⁰¹²³⁴⁵⁶⁷⁸⁹]+|\^\d{1,3}\^)+/,
    )?.[0] || "";
  let observed = citationNumbers(quote + adjacent);
  // Repeated identical prose can cite different sources: do not guess which occurrence.
  for (
    let next = source.indexOf(quote, position + quote.length);
    next >= 0;
    next = source.indexOf(quote, next + quote.length)
  ) {
    const otherTail =
      source
        .slice(next + quote.length)
        .match(
          /^[。.!！?？,，;；:]?(?:[\u005B［【][\d,，;；、–—-]+[\u005D］】]|[（(]\d{1,3}(?:[,，;；、–—-]\d{1,3})*[）)]|[⁰¹²³⁴⁵⁶⁷⁸⁹]+|\^\d{1,3}\^)+/,
        )?.[0] || "";
    if (citationNumbers(quote + otherTail).join(",") !== observed.join(",")) {
      observed = [];
      entry.context_warning =
        "同一摘录在原文中出现多次且编号不同，未自动指定出处；请核对位置。";
      break;
    }
  }
  const matched = observed.map((number) => {
    const candidates = references.filter((reference) => {
      const prefix = reference.match(
        /^(?:\[(\d+)\]|［(\d+)］|【(\d+)】|[（(](\d+)[）)]|(\d+)[.)、])\s*/,
      );
      return (
        prefix &&
        String(
          +(prefix[1] || prefix[2] || prefix[3] || prefix[4] || prefix[5]),
        ) === number
      );
    });
    return candidates.length === 1
      ? {
          number,
          reference: candidates[0].replace(
            /^(?:\[\d+\]|［\d+］|【\d+】|[（(]\d+[）)]|\d+[.)、])\s*/,
            "",
          ),
        }
      : null;
  });
  if (observed.length && matched.every(Boolean)) {
    entry.reference_numbers = observed;
    entry.numbered_references = matched;
    // Do not attach an unverified single-source DOI to a jointly cited statement.
    delete entry.doi;
  } else if (observed.length) {
    delete entry.reference;
    delete entry.apa;
    delete entry.doi;
    entry.context_warning =
      "原句含引用编号，但未能完整匹配文末参考文献，编号对应关系待核查。";
  }
  if (!entry.numbered_references?.length && entry.reference) {
    const strip = (value: string) =>
      compact(
        value.replace(
          /^(?:\[\d+\]|［\d+］|【\d+】|[（(]\d+[）)]|\d+[.)、])\s*/,
          "",
        ),
      );
    const candidates = references.filter(
      (reference) => strip(reference) === strip(String(entry.reference)),
    );
    if (candidates.length !== 1) {
      delete entry.reference;
      delete entry.apa;
      delete entry.doi;
      entry.context_warning ||=
        "参考文献著录未能与文末原条目唯一核对，已省略待核查。";
    } else entry.reference = candidates[0];
  }
  const clarification = entry.clarification;
  delete entry.clarification;
  if (
    clarification &&
    typeof clarification.term === "string" &&
    typeof clarification.meaning === "string" &&
    typeof clarification.evidence === "string"
  ) {
    const term = compact(clarification.term),
      meaning = compact(clarification.meaning),
      evidence = compact(clarification.evidence);
    const local = source.slice(
      Math.max(0, position - 400),
      position + quote.length + 200,
    );
    if (
      term &&
      meaning &&
      evidence &&
      term.length <= 40 &&
      meaning.length <= 100 &&
      evidence.length <= 800 &&
      quote.includes(term) &&
      local.includes(evidence) &&
      evidence.includes(meaning)
    ) {
      entry.clarification = {
        term: clarification.term,
        meaning: clarification.meaning,
        evidence: clarification.evidence,
      };
    } else
      entry.context_warning =
        "指代说明缺少可核对的邻近原文依据，已省略；请结合原文核对。";
  }
  if (
    /^(这种|这类|该现象|上述|此现象|这表明|这说明|this\b|these\b|such\b)/i.test(
      quote,
    ) &&
    !entry.clarification
  ) {
    entry.context_warning ||= "摘录开头存在指代，需结合原文上下文核对。";
  }
}
