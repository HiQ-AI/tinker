import { isDeepStrictEqual } from "node:util";
import { EditorClientError } from "./types.js";

type RecordValue = Record<string, unknown>;

export function snapshotField(data: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) =>
    value && typeof value === "object" && Object.hasOwn(value, key) ? (value as RecordValue)[key] : undefined, data);
}

export function snapshotChanges(before: unknown, after: unknown, path = ""): RecordValue[] {
  if (isDeepStrictEqual(before, after)) return [];
  if (before && after && typeof before === "object" && typeof after === "object" && Array.isArray(before) === Array.isArray(after)) {
    const left = before as RecordValue, right = after as RecordValue;
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap((key) => snapshotChanges(
      Object.hasOwn(left, key) ? left[key] : undefined,
      Object.hasOwn(right, key) ? right[key] : undefined,
      `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`,
    ));
  }
  return [{ path, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) }];
}

export function scalarPatch(assignments: string[]): RecordValue {
  const patch: RecordValue = {};
  for (const assignment of assignments) {
    const separator = assignment.indexOf("=");
    const path = assignment.slice(0, separator).split(".");
    if (separator < 0 || path.length < 2 || !["basicInformation", "modelingAndValidation", "managementInformation"].includes(path[0]!) ||
      path.some((key) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || ["__proto__", "constructor", "prototype"].includes(key))) {
      throw new EditorClientError("validation", "Use --set section.field=value for a scalar draft field, or --patch for arrays and objects.", "invalid_arguments");
    }
    const raw = assignment.slice(separator + 1);
    let value: unknown = raw;
    try { value = JSON.parse(raw); } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    if (value !== null && typeof value === "object") {
      throw new EditorClientError("validation", "Use --patch for arrays and objects.", "invalid_arguments");
    }
    let parent = patch;
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(parent, key)) parent[key] = {};
      if (!parent[key] || typeof parent[key] !== "object") throw new EditorClientError("validation", "Overlapping --set paths.", "invalid_arguments");
      parent = parent[key] as RecordValue;
    }
    const key = path.at(-1)!;
    if (Object.hasOwn(parent, key) && typeof parent[key] === "object" && parent[key] !== null) {
      throw new EditorClientError("validation", "Overlapping --set paths.", "invalid_arguments");
    }
    parent[key] = value;
  }
  return patch;
}
