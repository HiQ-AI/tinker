import { EXCHANGE_CATEGORIES, LABELS, jsonPointer, type DocumentIssue } from "./processDocument.js";

type Json = Record<string, unknown>;

const IGNORED = new Set(["@context", "@type", "@id", "version", "lastChange", "lastInternalId"]);
const DOCUMENTATION_TARGETS: Record<string, readonly ["basic" | "modeling", string]> = {
  validFrom: ["basic", "start_date"],
  validUntil: ["basic", "end_date"],
  technologyDescription: ["basic", "technology_description"],
  geographyDescription: ["basic", "geography_description"],
  intendedApplication: ["basic", "intended_application"],
  useAdvice: ["modeling", "use_advice"],
  completenessDescription: ["modeling", "cutoff_principles"],
};
const EXCHANGE_FIELDS = new Set(["@type", "internalId", "amount", "isInput", "isQuantitativeReference", "flow", "unit", "flowProperty", "description"]);

function object(value: unknown): Json | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function present(value: unknown): boolean {
  if (value === undefined || value === null || value === "" || value === false) return false;
  if (Array.isArray(value)) return value.length > 0;
  return !(typeof value === "object" && Object.keys(value as Json).length === 0);
}

export function isOlcaProcess(raw: unknown): boolean {
  return object(raw)?.["@type"] === "Process";
}

function emissionCategory(flow: Json): typeof EXCHANGE_CATEGORIES[number] | undefined {
  const path = text(flow.category).toLowerCase();
  if (/air|大气|空气/u.test(path)) return "大气排放";
  if (/water|水/u.test(path)) return "水体排放";
  if (/soil|土壤/u.test(path)) return "土壤排放";
  return undefined;
}

export function mapOlcaProcess(raw: unknown): { document: Json; unmapped: DocumentIssue[] } {
  const source = object(raw) ?? {};
  const unmapped: DocumentIssue[] = [];
  const basic: Json = {};
  const modeling: Json = {};
  const skip = (path: PropertyKey[], message: string, allowed?: readonly string[]) =>
    unmapped.push({ pointer: jsonPointer(path), message, ...(allowed ? { allowed: [...allowed] } : {}) });

  for (const [key, value] of Object.entries(source)) {
    if (IGNORED.has(key) || !present(value)) continue;
    switch (key) {
      case "name": basic.product = text(value); break;
      case "description": basic.description = text(value); break;
      case "location": {
        const location = object(value) ?? {};
        const code = text(location.code) || text(location.name);
        if (code) basic.geography = code;
        break;
      }
      case "processType":
        if (value === "LCI_RESULT") modeling.dataset_type = "LCI结果";
        else skip([key], "UNIT_PROCESS does not say single operation or black box; set /modeling/dataset_type", ["UPR-单一操作", "UPR-黑箱"]);
        break;
      case "tags": {
        const tags = Array.isArray(value) ? value.map(text) : [];
        const labels = tags.filter((tag): tag is typeof LABELS[number] => (LABELS as readonly string[]).includes(tag));
        if (labels.length) basic.labels = labels;
        tags.forEach((tag, index) => {
          if (!labels.includes(tag as typeof LABELS[number])) skip([key, index], `Tag '${tag}' is not an Editor label`, LABELS);
        });
        break;
      }
      case "processDocumentation": {
        const documentation = object(value) ?? {};
        for (const [field, fieldValue] of Object.entries(documentation)) {
          if (!present(fieldValue)) continue;
          const target = DOCUMENTATION_TARGETS[field];
          if (!target) {
            skip([key, field], "No Editor process-document field");
            continue;
          }
          const content = text(fieldValue);
          (target[0] === "basic" ? basic : modeling)[target[1]] = field.startsWith("valid") ? content.slice(0, 10) : content;
        }
        break;
      }
      case "exchanges": break;
      default: skip([key], "No Editor process-document field");
    }
  }

  const rawExchanges = Array.isArray(source.exchanges) ? source.exchanges : [];
  const exchanges = rawExchanges.map((entry, index) => {
    const exchange = object(entry) ?? {};
    const flow = object(exchange.flow) ?? {};
    const row: Json = { data_item: text(flow.name), value: exchange.amount, unit: text(object(exchange.unit)?.name) };
    if (text(exchange.description)) row.description = text(exchange.description);
    const output = exchange.isInput !== true;
    const flowType = text(flow.flowType);
    if (exchange.isQuantitativeReference === true && output) {
      row.category = "产品";
      basic.reference_product = row.data_item;
    } else if (output && flowType === "PRODUCT_FLOW") {
      row.category = exchange.isAvoidedProduct === true ? undefined : "副产品";
    } else if (!output && flowType === "ELEMENTARY_FLOW") {
      row.category = "自然资源（基本流输入）";
    } else if (output && flowType === "ELEMENTARY_FLOW") {
      row.category = emissionCategory(flow);
    }
    if (row.category === undefined) {
      delete row.category;
      skip(["exchanges", index], `${output ? "Output" : "Input"} ${flowType || "flow"} has no single Editor category; set /exchanges/${index}/category`, EXCHANGE_CATEGORIES);
    }
    for (const [field, fieldValue] of Object.entries(exchange)) {
      if (!EXCHANGE_FIELDS.has(field) && present(fieldValue)) skip(["exchanges", index, field], "No Editor exchange field");
    }
    return row;
  });
  return {
    document: { basic, modeling, exchanges },
    unmapped,
  };
}
