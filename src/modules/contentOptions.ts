import { scopeFields, type AnalysisScope } from "./analysisWorkflow";

export interface ContentOptions {
  profile: "concepts" | "combined";
  definitions: boolean;
  introduction: boolean;
  citations: boolean;
  methodNames: boolean;
  physiology: boolean;
  limitations: boolean;
  citationLimit: number | null;
}

/** A dedicated context-menu scope always runs; switches customize only full analysis. */
export function fieldsForAnalysis(
  scope: AnalysisScope,
  options: ContentOptions,
): string[] {
  if (scope !== "all") return scopeFields[scope];
  if (options.profile === "concepts") {
    const fields = [
      ...(options.definitions ? ["concepts"] : []),
      ...(options.citations ? ["cited_views"] : []),
      ...(options.methodNames
        ? ["paradigms", "measures", "tasks", "statistical_methods"]
        : []),
      ...(options.physiology ? ["physiology_notes"] : []),
      "uncertainties",
    ];
    return fields;
  }
  const omitted = new Set<string>();
  if (!options.introduction) omitted.add("introduction_logic");
  if (!options.citations) omitted.add("cited_views");
  if (!options.methodNames)
    ["paradigms", "measures", "tasks", "statistical_methods"].forEach((key) =>
      omitted.add(key),
    );
  if (!options.physiology) omitted.add("physiology_notes");
  if (!options.limitations) omitted.add("limitations");
  return scopeFields.all.filter((field) => !omitted.has(field));
}

export function normalizedCitationLimit(
  preset: unknown,
  custom: unknown = "",
): number | null {
  if (preset === "unlimited") return null;
  if (preset !== "custom")
    return [3, 5, 8].includes(Number(preset)) ? Number(preset) : 5;
  const limit = Number(custom);
  return Number.isSafeInteger(limit) && limit >= 1 && limit <= 9999 ? limit : 5;
}
