/**
 * Agent-oriented Editor domain operations built from native API calls.
 *
 * Everything here is bound to ONE EditorTransport (one credential / identity):
 * `createEditorOperations(transport)` returns the operations plus the
 * validated `execute(name, input)` entry the CLI, the MCP adapter and the
 * programmatic API (`./api`) all share. The static catalog (names, schemas,
 * readOnly flags) needs no transport.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import readXlsxFile from "read-excel-file/node";
import { z } from "zod";
import type { EditorTransport, NativeEnvelope, QueryParams, RequestOptions } from "./apiClient.js";
import { convertWorkbook } from "./uprDocument.js";
import { exportDocument } from "./exportDocument.js";
import { ensureDataItems } from "./dataItems.js";
import { readBytes, requireAbsolute } from "./files.js";
import { EditorClientError } from "./types.js";
import { allowedApproach, containsPatch, draftSections, scalarSections, workspacePatch } from "./authorSections.js";
import { isOlcaProcess, mapOlcaProcess } from "./olcaProcess.js";
import { scalarPatch, snapshotChanges, snapshotField } from "./snapshot.js";
import { issuesFromZod, processDocumentSchema, sourceIdSchema, processName as documentProcessName, requiredMessage, validateProcessDocument,
  type DocumentIssue, type ProcessDocument } from "./processDocument.js";

const MIDDLE_FLOW_CATEGORY_UUID = "f4d1d8ab-e974-46a3-aa49-387029c473b";

const sourceClassification = z.enum([
  "PUBLICATIONS_AND_COMMUNICATIONS", "COMPLIANCE_SYSTEMS", "DATA_SET_FORMATS", "DATABASES",
  "IMAGES", "REFERENCE_CITATION", "OTHER_SOURCE_TYPE",
]);
export type SourceClassification = z.infer<typeof sourceClassification>;

type JsonObject = Record<string, unknown>;

interface ReferenceProduct {
  referenceProduct: string;
  referenceUnit: string;
}

export interface CommandResult {
  text: string;
  data: JsonObject;
}

async function batchRead(ids: string[], read: (id: string) => Promise<CommandResult>): Promise<CommandResult> {
  const results: (CommandResult | { id: string; error: JsonObject })[] = [];
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, async () => {
    while (index < ids.length) {
      const position = index++;
      const id = ids[position]!;
      try { results[position] = await read(id); }
      catch (error) {
        if (!(error instanceof EditorClientError) || error.kind === "config" || error.kind === "transport" || error.httpStatus === 401) throw error;
        results[position] = { id, error: { kind: error.kind, code: error.code ?? null, message: error.message } };
      }
    }
  }));
  return {
    text: results.map((result) => "error" in result ? `[${result.id}] ${String(result.error.message)}` : result.text).join("\n\n"),
    data: { results: results.map((result) => "error" in result ? result : result.data) },
  };
}

function checkReadIds(id: string | undefined, ids: string[] | undefined, flag: string): void {
  if (id ? ids !== undefined : !ids?.length) {
    throw new EditorClientError("validation", `Use --${flag}-id or --${flag}-ids.`, "invalid_arguments");
  }
}

export interface CommandDef {
  name: string;
  description: string;
  schema: z.ZodRawShape;
  parser: z.ZodObject;
  described: z.ZodObject;
  output: z.ZodType;
  readOnly: boolean;
  example: JsonObject;
  verify?: (input: Record<string, unknown>) => string;
  run: (input: Record<string, unknown>, options?: RequestOptions) => Promise<CommandResult>;
}

function defineCommand<T extends z.ZodRawShape>(definition: {
  name: string;
  description: string;
  schema: T;
  described?: z.ZodRawShape;
  output: z.ZodType;
  readOnly: boolean;
  example: JsonObject;
  verify?: (input: z.infer<z.ZodObject<T>>) => string;
  run: (input: z.infer<z.ZodObject<T>>, options?: RequestOptions) => Promise<CommandResult>;
}): CommandDef {
  const parser = z.object(definition.schema).strict();
  const { verify } = definition;
  return {
    ...definition,
    parser,
    described: definition.described ? z.object(definition.described).strict() : parser,
    verify: verify ? (input) => verify(input as z.infer<z.ZodObject<T>>) : undefined,
    run: (input, options) => definition.run(input as z.infer<z.ZodObject<T>>, options),
  };
}

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : undefined;
}

function array(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map(object).filter((item): item is JsonObject => Boolean(item)) : [];
}

function string(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

function integer(value: unknown): number | undefined {
  if (value == null) return undefined;
  const result = Number(value);
  return Number.isSafeInteger(result) ? result : undefined;
}

const olcaProcessShape = z.object({
  "@type": z.literal("Process"),
  name: z.string(),
  exchanges: z.array(z.record(z.string(), z.unknown())),
}).passthrough().describe("openLCA JSON-LD Process (olca-schema 2); mapped fields and the fields it cannot map are reported");

const documentIssue = z.object({ pointer: z.string(), code: z.string().optional(), message: z.string(), allowed: z.array(z.string()).optional() });

function outputSchemas() {
  const text = z.string();
  const nullableText = z.string().nullable();
  const count = z.number().int();
  const anyObject = z.record(z.string(), z.unknown());
  const datasource = z.object({ id: text, name: text });
  const page = (item: z.ZodObject, context: z.ZodRawShape = {}) => z.object({
    ...context,
    total: count.nullable().describe("Items the Editor reports for the query, before where"),
    next_cursor: nullableText.describe("Pass as cursor to read the next page; null on the last page"),
    items: z.array(item.partial()).describe("Only the requested fields when fields is given"),
  });
  const processRow = z.object({
    id: text, uuid: nullableText, name: text, reference_product: nullableText, location: nullableText,
    status: nullableText, status_code: nullableText, calculated: z.boolean(), approval_status: z.unknown(),
    editor_id: nullableText, editor: nullableText, changed_at: z.unknown(),
  });
  const scoreOptions = z.record(text, z.array(z.number().int()));
  const quality = z.object({ method_id: text, dataQuality: scoreOptions, backgroundDataQuality: scoreOptions });
  const processShow = z.object({
    process: processRow, base_info: anyObject, management_info: z.unknown(), modelingAndValidation: anyObject.optional(), cores: z.array(anyObject),
    items: z.array(anyObject), counts: z.object({ cores: count, items: count }), calculated: z.boolean(), submitted: z.boolean(),
  });
  const processSummary = z.object({ process: processRow.pick({ id: true, name: true, status: true, location: true, reference_product: true }),
    counts: z.object({ cores: count, items: count }), exchanges: z.array(z.object({
      id: text, group: text, amount: z.union([z.number(), text]).nullable(), unit: nullableText, flow: nullableText,
      upstream_name: nullableText, upstream_id: nullableText,
    })) });
  const draft = z.object({
    id: text, name: nullableText, process_id: nullableText, datasource_id: nullableText, reference_product: nullableText,
    location_id: nullableText, system_model: nullableText, editor_id: nullableText, editor: nullableText,
    snapshot_version: count.nullable(), last_operation: nullableText, saved_at: z.unknown(),
    submitted_snapshot_version: count.nullable(), last_submit_time: z.unknown(),
    workspace_process_status: nullableText.describe("Workspace process status ID from the draft query; null when unavailable"),
    active_approval_status: nullableText.describe("Current PENDING or REVIEWING approval from the draft query; null when absent or unavailable"),
    can_submit_to_workspace: z.boolean().nullable(), submit_blocked_reason: nullableText,
    counts: z.object({ cores: count, items: count, items_without_data_item: count }),
  });
  const preflight = z.object({ status: z.enum(["ready", "blocked", "unavailable"]), issues: z.array(documentIssue.extend({ next: text.optional() })), error: text.optional() });
  const draftChange = z.object({ path: text, before: z.unknown().optional(), after: z.unknown().optional() });
  const readBatch = (item: z.ZodType) => z.object({ results: z.array(z.union([item, z.object({ id: text, error: anyObject })])) });
  const draftShow = z.object({ draft, out_file: text.optional(), data: anyObject.nullable().optional(), missing_fields: z.array(text).optional() });
  const conversion = {
    source_format: z.enum(["hiq-editor process document", "olca-schema Process"]),
    unmapped: z.array(documentIssue).optional().describe("olca-schema fields that have no Editor counterpart"),
  };
  const written = <A extends z.ZodRawShape, B extends z.ZodRawShape>(dry: A, wet: B) => z.discriminatedUnion("written", [
    z.object({ written: z.literal(false), ...dry }).describe("validate_only: nothing was written"),
    z.object({ written: z.literal(true), ...wet }),
  ]);
  const change = z.object({ field: text, from: z.unknown(), to: z.unknown() });
  return {
    datasources: page(z.object({ id: text, name: text, description: nullableText, code: nullableText }),
      { account: z.object({ user_id: text, user_name: text, tenant_id: text }) }),
    processes: page(processRow, { datasource }),
    processShow,
    processRead: z.union([quality, processSummary, processShow, readBatch(z.union([processSummary, processShow]))]),
    dataItems: page(z.object({ id: text.describe("Data item ID, not a flow or process ID"), name: text })),
    flows: page(z.object({
      id: text, name: text, type: text, category_id: nullableText, category: nullableText, unit_id: nullableText,
      unit: nullableText, reference_flow_property_id: nullableText, synonyms: nullableText, cas: nullableText,
    })),
    flowProperties: z.object({
      flow_id: text,
      items: z.array(z.object({
        id: text, name: text, unit_group_id: nullableText, associated_unit_group_id: nullableText,
        unit_id: nullableText, unit: nullableText,
        is_reference: z.boolean(), conversion_factor: z.number().nullable(),
      })),
    }),
    categories: page(z.object({ id: text, code: text, name: text, parent_id: nullableText })),
    dictionary: page(z.object({
      id: text, code: nullableText, name: text, status: z.union([z.number(), text]).nullable(),
      lon: z.number().nullable().describe("Location longitude"), lat: z.number().nullable().describe("Location latitude"),
    }), { menu: text }),
    sources: page(z.object({ id: text, title: text, classification: nullableText, first_author: nullableText, publication_type: nullableText })),
    sourceCreate: written({}, { id: text, title: text }),
    sourceShow: z.object({ source: anyObject }),
    sourceAttach: written({}, { attachment: anyObject }),
    persons: page(z.object({
      id: text, name: text, type: z.literal("person"), company_name: nullableText,
      address: nullableText, telephone: nullableText, telefax: nullableText, email: nullableText,
    })),
    personCreate: z.object({
      written: z.boolean(),
      candidates: page(z.object({
        id: text, name: text, type: z.literal("person"), company_name: nullableText,
        address: nullableText, telephone: nullableText, telefax: nullableText, email: nullableText,
      })).nullable(),
      search_error: text.optional(),
    }),
    processUpdate: written(
      { process_id: text, item_id: text.optional(), changes: z.array(change) },
      { process_id: text, item_id: text.optional(), patch: anyObject, readback: processShow },
    ),
    trialCalculate: written(
      { process_id: text, process_name: text, calculated: z.boolean(), items: count, check_warning: text.optional() },
      { process_id: text, process_name: text.optional(), calculated: z.literal(true), reused: z.literal(true).optional(), readback: processShow.optional(), check_warning: text.optional() },
    ),
    submitReview: written(
      { process_id: text, process_name: text, calculated: z.boolean(), submitted: z.boolean() },
      { process_id: text, process_name: text.optional(), submitted: z.literal(true), reused: z.literal(true).optional(), readback: processShow.optional() },
    ),
    draftsList: page(draft, { datasource: datasource.optional() }),
    draftShow: z.union([quality, draftShow, readBatch(draftShow)]),
    uprCheck: z.object({ account: z.object({ user_id: text, user_name: text, tenant_id: text }), datasource,
      sheets: z.array(text), basic_information: text, modeling_and_validation: nullableText, processes: z.array(text), unchecked: z.array(text),
      preflight: z.object({ status: z.enum(["ready", "blocked"]), issues: z.array(z.object({ pointer: text.nullable().optional(), code: text.nullable().optional(), message: text, allowed: z.array(text).nullable().optional(), sheet: text.nullable().optional(), row: count.nullable().optional() })) }) }),
    uprImport: z.object({ request_id: text, draft_id: text, draft, data: anyObject }),
    uprReceipt: z.object({ request_id: text, receipt: z.object({
      draft_id: text, status: text, last_submit_time: nullableText,
    }).nullable() }),
    reviewHistory: z.object({ items: z.array(z.object({
      application_id: text, approval_status: nullableText, approval_submitted_at: nullableText,
    })) }),
    reviewStatus: z.object({
      application_id: text, approval_status: text, current_round: count,
      submitted_by_me: z.boolean().nullable(), required_responsibilities: count, completed_responsibilities: count,
    }),
    draftCreate: written(
      {
        ...conversion, process_name: text, datasource_id: nullableText, reference_flow_id: nullableText,
        data_items_missing: z.array(text).describe("Data items that draft-create will create"), exchanges: count,
        request_id: text.describe("Idempotency key the write will use"),
        document: anyObject.optional().describe("The process document mapped from an olca-schema Process"),
      },
      {
        ...conversion, replayed: z.boolean().describe("true when request_id already created this draft; nothing new was written"),
        draft_id: text, request_id: text, snapshot_version: count.nullable(), draft, process_name: text, datasource_id: nullableText,
        reference_flow_id: text, reference_flow_created: z.boolean(), data_items_created: z.array(text),
        readback: z.object({
          all_match: z.boolean(), matched: count, extra_rows: count,
          source_infos: z.object({ expected: z.array(text), actual: z.array(text), matches: z.boolean() }),
          rows: z.array(z.object({
            index: count, data_item: text, category: text, value: z.number(), unit: text, source_id: nullableText,
            draft: z.object({ data_item: nullableText, element_id: nullableText, value: z.unknown(), unit: nullableText, category_id: nullableText, source_id: nullableText }).nullable(),
            matches: z.boolean(), differences: z.array(text),
          })),
        }),
      },
    ),
    draftSave: written(
      { draft_id: text, snapshot_version: count, next_snapshot_version: count, sections: z.array(text), changes: z.array(draftChange), data: anyObject },
      { draft, draft_id: text, snapshot_version: count.nullable(), saved_sections: z.array(text), changes: z.array(draftChange), preflight },
    ),
    draftSubmit: written(
      { draft_id: text, snapshot_version: count, process_id: nullableText.describe("Workspace process the submit would update; null creates one"), preflight },
      {
        draft, draft_id: text, process_id: text, process_created: z.boolean(), snapshot_version: count.nullable(),
        submitted_snapshot_version: count.nullable(),
      },
    ),
    draftDelete: written(
      { draft_id: text, name: nullableText, workspace_process_id: nullableText },
      { draft_id: text, name: nullableText, deleted: z.literal(true), workspace_process_id: nullableText },
    ),
  };
}

const errorEnvelope = z.object({
  ok: z.literal(false),
  kind: z.enum(["config", "validation", "upstream", "transport", "unknown"]),
  code: z.string().nullable(),
  message: z.string(),
  data: z.object({
    issues: z.array(z.object({ pointer: z.string(), code: z.string().optional(), message: z.string(), allowed: z.array(z.string()).optional() })).optional()
      .describe("Every input problem at once; pointer is a JSON Pointer into the command input or the process document"),
    next: z.array(z.string()).optional().describe("Commands to run next: how to fix the input, or the read-only command that shows what a write actually did"),
  }).passthrough().optional(),
});

/** Transport + per-call request options, as seen by the operation bodies. */
interface BoundApi {
  transport: EditorTransport;
  options: RequestOptions | undefined;
  identity(): ReturnType<EditorTransport["identity"]>;
  get<T>(path: string, params?: QueryParams): Promise<NativeEnvelope<T>>;
  post<T>(path: string, body: unknown, extra?: { timeoutMs?: number }): Promise<NativeEnvelope<T>>;
}

function bindApi(transport: EditorTransport, options: RequestOptions | undefined): BoundApi {
  return {
    transport,
    options,
    identity: () => transport.identity(options),
    get: (path, params) => transport.get(path, params, options),
    post: (path, body, extra) => transport.post(path, body, { ...options, ...(extra?.timeoutMs ? { timeoutMs: extra.timeoutMs } : {}) }),
  };
}

/** The operations, bound to one transport (and, optionally, one call's signal / timeout). */
function buildOperations(api: BoundApi): CommandDef[] {
  const out = outputSchemas();

  async function datasourceRows(): Promise<JsonObject[]> {
    const response = await api.get<unknown>("/datasourceInfo/getTenantDatasource");
    // Dataset's DatasourceInfoVo is the native wire contract. Do not treat an
    // old/different DTO or malformed row as an account with no access.
    const parsed = z.array(z.object({
      datasourceId: z.string().trim().min(1),
      datasourceName: z.string().trim().min(1),
      datasourceCode: z.string().nullable().optional(),
    })).safeParse(response.data);
    if (!parsed.success) {
      throw new EditorClientError("upstream", "Editor datasource response does not match DatasourceInfoVo (datasourceId/datasourceName/datasourceCode). Verify the deployed backend contract.", "datasource_contract_mismatch");
    }
    return parsed.data.map((row) => ({ id: row.datasourceId, name: row.datasourceName, code: row.datasourceCode ?? null }));
  }

  async function resolveDatasource(value: string): Promise<{ id: string; name: string; raw: JsonObject }> {
    const rows = await datasourceRows();
    const idMatches = rows.filter((row) => string(row.id) === value);
    if (idMatches.length === 1) {
      const row = idMatches[0]!;
      return { id: string(row.id), name: string(row.name), raw: row };
    }
    if (idMatches.length > 1) {
      throw new EditorClientError("upstream", `Datasource id '${value}' is duplicated by the Editor API.`);
    }
    const matches = rows.filter((row) => string(row.name) === value);
    if (matches.length !== 1) {
      const message = matches.length === 0
        ? `Datasource '${value}' is not available to the current account.`
        : `Datasource '${value}' is ambiguous. Pass its id.`;
      throw new EditorClientError("validation", message, matches.length === 0 ? "datasource_not_found" : "datasource_ambiguous", {
        issues: [{ pointer: "/datasource", message, allowed: (matches.length ? matches : rows).map((row) => string(matches.length ? row.id : row.name)) }],
        next: ["tinker datasources-list --json"],
      });
    }
    const row = matches[0]!;
    return { id: string(row.id), name: string(row.name), raw: row };
  }

  async function listDatasources(input: ListInput): Promise<CommandResult> {
    const identity = await api.identity();
    const rows = await datasourceRows();
    const datasources = rows.map((row) => ({
      id: string(row.id),
      name: string(row.name),
      description: string(row.description) || null,
      code: string(row.code) || null,
    })).filter((row) => row.id && row.name);
    return paged(input, out.datasources, async (page, size) => ({ items: datasources.slice((page - 1) * size, page * size), total: datasources.length }),
      (row) => `[${String(row.id)}] ${String(row.name)}${row.description ? ` — ${String(row.description)}` : ""}`,
      { account: { user_id: identity.userId, user_name: identity.userName, tenant_id: identity.tenantId } });
  }

  interface ListInput {
    cursor?: string;
    page_size: number;
    all: boolean;
    fields?: string[];
    where?: Record<string, unknown>;
  }

  async function paged(input: ListInput, output: z.ZodObject, fetch: (page: number, size: number) => Promise<{ items: JsonObject[]; total?: number }>,
    line: (item: JsonObject) => string, context: JsonObject = {}): Promise<CommandResult> {
    const keys = Object.keys(((output.shape.items as z.ZodArray).element as z.ZodObject).shape);
    const unknown = [
      ...(input.fields ?? []).filter((key) => !keys.includes(key)).map((key) => ({ key, pointer: "/fields" })),
      ...Object.keys(input.where ?? {}).filter((key) => !keys.includes(key)).map((key) => ({ key, pointer: `/where/${key}` })),
    ];
    if (unknown.length) {
      throw new EditorClientError("validation", `Unknown item field(s): ${unknown.map((item) => item.key).join(", ")}`, "invalid_arguments",
        { issues: unknown.map((item) => ({ pointer: item.pointer, message: `No item field '${item.key}'`, allowed: keys })) });
    }
    let page = input.cursor ? Number(input.cursor) : 1;
    const items: JsonObject[] = [];
    let total: number | undefined;
    let next: string | null = null;
    for (;;) {
      const result = await fetch(page, input.page_size);
      items.push(...result.items);
      total = result.total;
      const more = total !== undefined ? page * input.page_size < total : result.items.length === input.page_size;
      if (!more) break;
      if (!input.all) {
        next = String(page + 1);
        break;
      }
      page += 1;
    }
    const kept = items.filter((row) => Object.entries(input.where ?? {}).every(([key, value]) => (row[key] ?? null) === value));
    const shown = input.fields ? kept.map((row) => Object.fromEntries(input.fields!.map((key) => [key, row[key] ?? null]))) : kept;
    return {
      text: [...(shown.length ? shown.map(input.fields ? (row) => JSON.stringify(row) : line) : ["Nothing matched on this page."]), ...(next ? [`More: --cursor ${next}`] : [])].join("\n"),
      data: { ...context, total: total ?? null, next_cursor: next, items: shown },
    };
  }

  interface ProcessListInput {
    datasource: string;
    keyword?: string;
    process_id?: string;
    page: number;
    page_size: number;
    scope: "mine" | "tenant";
  }

  async function processRows(input: ProcessListInput): Promise<{
    datasource: { id: string; name: string };
    rows: JsonObject[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }> {
    const datasource = await resolveDatasource(input.datasource);
    const endpoint = input.scope === "tenant"
      ? "/dataWorkspace/getAdminWorkspacePage"
      : "/dataWorkspace/getWorkspacePage";
    const response = await api.post<unknown>(endpoint, {
      dataAttribution: datasource.id,
      pageNo: input.page,
      pageSize: input.page_size,
      ...(input.keyword ? { queryKeyWord: input.keyword } : {}),
      ...(input.process_id ? { processId: input.process_id, uuid: input.process_id } : {}),
      scene: 0,
    });
    return {
      datasource: { id: datasource.id, name: datasource.name },
      rows: array(response.data),
      total: integer(response.total) ?? 0,
      page: integer(response.page) ?? input.page,
      pageSize: integer(response.size) ?? input.page_size,
      totalPages: integer(response.totalPageNum) ?? 0,
    };
  }

  function normalizeProcess(row: JsonObject): JsonObject {
    return {
      id: string(row.id),
      uuid: string(row.uuid ?? row.processUuid) || null,
      name: string(row.name),
      reference_product: string(row.referenceProduct ?? row.middleFlowName) || null,
      location: string(row.locationName) || null,
      status: string(row.status) || null,
      status_code: string(row.statusCode) || null,
      calculated: Number(row.isCalculated) === 1,
      approval_status: row.approvalStatus ?? null,
      editor_id: string(row.editorId) || null,
      editor: string(row.editor) || null,
      changed_at: row.lastChangeTime ?? null,
    };
  }

  async function listProcesses(input: Omit<ProcessListInput, "page"> & ListInput & { keywords?: string[] }): Promise<CommandResult> {
    const datasource = await resolveDatasource(input.datasource);
    const keywords = [...new Set([...(input.keyword ? [input.keyword] : []), ...(input.keywords ?? [])])];
    const fetch = (keyword: string | undefined, page: number, size: number) =>
      processRows({ ...input, keyword, datasource: datasource.id, page, page_size: size });
    let matches: JsonObject[] | undefined;
    if (keywords.length > 1) {
      const byId = new Map<string, JsonObject>();
      for (const keyword of keywords) {
        for (let page = 1; ; page++) {
          const result = await fetch(keyword, page, 100);
          for (const row of result.rows) byId.set(string(row.id), row);
          if (page * result.pageSize >= result.total || !result.rows.length) break;
        }
      }
      matches = [...byId.values()];
    }
    const result = await paged(input, out.processes, async (page, size) => {
      const result = matches ? { rows: matches.slice((page - 1) * size, page * size), total: matches.length }
        : await fetch(keywords[0], page, size);
      return { items: result.rows.map(normalizeProcess).filter((row) => row.id && row.name), total: result.total };
    }, (row) => `[${String(row.id)}] ${String(row.name)} | ${String(row.status ?? "-")} | ${String(row.location ?? "-")}`,
    { datasource: { id: datasource.id, name: datasource.name } });
    if (!input.fields) {
      result.data.items = array(result.data.items).map(({ id, name, status, location }) => ({ id, name, status, location }));
    }
    if (input.all && array(result.data.items).length === 0) result.text = "Nothing matched.";
    return result;
  }

  async function processSection(processId: string, isShow: string): Promise<unknown> {
    const response = await api.post<unknown>("/data/getNewDataDetails", {
      processId,
      scene: 0,
      isShow,
    });
    const data = object(response.data);
    return data?.[isShow];
  }

  async function processCards(core: string): Promise<JsonObject[]> {
    const response = await api.post<unknown>("/process/getProcessDataCardsByCore", { core, scene: 0, page: 1, size: 500 });
    return (await Promise.all(Object.entries(object(response.data) ?? {}).map(async ([group, page]) => {
      const card = object(page);
      const rows = array(card?.records ?? card?.list ?? card?.data);
      const total = integer(card?.total) ?? rows.length;
      const size = integer(card?.size) ?? rows.length;
      for (let current = 2; size > 0 && (current - 1) * size < total; current++) {
        const { data } = await api.post<unknown>("/process/getProcessDataAndFlowsByCore2", { core, scene: 0, groupKey: group, page: current, size });
        const next = array(object(data)?.records);
        if (!next.length) throw new EditorClientError("upstream", `Exchange page ${current} is missing for ${core}/${group}.`, "process_card_page_missing");
        rows.push(...next);
      }
      return rows.map((row) => ({ ...row, group }));
    }))).flat();
  }

  async function showProcess(processId: string, full = true): Promise<CommandResult> {
    let baseInfo: unknown;
    try { baseInfo = await processSection(processId, "baseInfo"); }
    catch (error) {
      if (error instanceof EditorClientError && (error.httpStatus === 403 || error.code === "403" || error.code === "80003")) {
        throw new EditorClientError("validation", `Permission denied for process '${processId}'.`, "process_forbidden");
      }
      throw error;
    }
    const base = object(baseInfo);
    if (!base || !string(base.id)) {
      throw new EditorClientError("validation", `Process '${processId}' was not found or is not visible.`, "process_not_found_or_not_visible");
    }
    const [managerInfo, processData] = await Promise.all([
      full ? processSection(processId, "managerInfo") : null,
      processSection(processId, "processData"),
    ]);
    const cores = array(processData);
    const items = (await Promise.all(cores.map((core) => processCards(string(core.id))))).flat();
    if (!full) {
      const { id, name, status, location, reference_product } = normalizeProcess(base);
      const exchanges = items.map((row) => ({
        id: string(row.id), group: string(row.group),
        amount: typeof row.val === "number" || typeof row.val === "string" ? row.val : null,
        unit: string(row.unitName) || null, flow: string(row.flowName ?? row.elementName) || null,
        upstream_name: string(row.upElementName) || null,
        upstream_id: string(row.upElementId) || null,
      }));
      return {
        text: [`[${String(id)}] ${String(name)} | ${String(status ?? "-")} | ${String(location ?? "-")} | ${exchanges.length} exchanges`,
          "Amount\tUnit\tFlow\tUpstream",
          ...exchanges.map((item) => [item.amount, item.unit, item.flow, item.upstream_name ?? item.upstream_id]
            .map((value) => String(value ?? "-").replace(/[\t\r\n]+/g, " ")).join("\t"))].join("\n"),
        data: { process: { id, name, status, location, reference_product }, counts: { cores: cores.length, items: items.length }, exchanges },
      };
    }
    const status = string(base.status);
    const statusCode = string(base.statusCode);
    const calculated = Number(base.isCalculated) === 1;
    const submitted = /submit|review|approv|reject|审核|退回/i.test(`${status} ${statusCode}`)
      || !["", "process01"].includes(statusCode);
    const data = {
      process: normalizeProcess(base),
      base_info: base,
      management_info: object(managerInfo) ?? managerInfo ?? null,
      cores,
      items,
      counts: { cores: cores.length, items: items.length },
      calculated,
      submitted,
    };
    return {
      text: [
        `ID: ${string(base.id)}`,
        `Name: ${string(base.name)}`,
        `Status: ${status || statusCode || "-"}`,
        `Calculated: ${calculated ? "Calculated" : "Not calculated"}`,
        `Review: ${submitted ? "Submitted" : "Draft"}`,
        `Cores: ${cores.length}`,
        `Items: ${items.length}`,
      ].join("\n"),
      data,
    };
  }

  interface FlowQuery {
    keyword?: string;
    flow_type?: "ELEMENTARY_FLOW" | "PRODUCT_FLOW" | "WASTE_FLOW";
    category_id?: string;
    unit_group_id?: string;
  }

  async function searchFlows(input: FlowQuery & ListInput): Promise<CommandResult> {
    return paged(input, out.flows, (page, size) => flowPage(input, page, size),
      (row) => `[${String(row.id)}] ${String(row.name)} | ${String(row.type)} | ${String(row.unit ?? "-")}`);
  }

  async function flowPage(input: FlowQuery, page: number, size: number): Promise<{ items: JsonObject[]; total?: number }> {
    const nativeType = input.flow_type === "ELEMENTARY_FLOW" ? "1" : input.flow_type ? "2" : undefined;
    const response = await api.post<unknown>("/basicInfo/flow/choose/list", {
      name: input.keyword ?? "",
      flowType: nativeType ?? "2",
      categoryId: input.category_id,
      unitGroupId: input.unit_group_id,
      page,
      size,
    });
    const flows = array(response.data)
      .filter((row) => !input.flow_type || string(row.flowType) === input.flow_type)
      .map((row) => ({
        id: string(row.id),
        name: string(row.name),
        type: string(row.flowType),
        category_id: string(row.categoryId) || null,
        category: string(row.categoryName) || null,
        unit_id: string(row.unitId) || null,
        unit: string(row.unitName) || null,
        reference_flow_property_id: string(row.referenceFlowPropertyId) || null,
        synonyms: string(row.synonyms) || null,
        cas: string(row.cas) || null,
      }));
    return { items: flows, total: integer(response.total) };
  }

  async function flowProperties(flowId: string): Promise<CommandResult> {
    const response = await api.get<unknown>("/basicInfo/flow/manage/attribute/list", { flowId });
    const items = array(response.data).map((row) => ({
      id: string(row.id),
      name: string(row.name),
      unit_group_id: string(row.unitGroupId) || null,
      associated_unit_group_id: string(row.associatedUnitGroupId) || null,
      unit_id: string(row.unitId) || null,
      unit: string(row.unitName) || null,
      is_reference: row.isReferenceFlowProperty === true,
      conversion_factor: row.val ?? null,
    }));
    return {
      text: items.map((row) => `[${row.id}] ${row.name} | ${row.unit ?? "-"} | associated unit group: ${row.associated_unit_group_id ?? "-"}${row.is_reference ? " | reference" : ""}`).join("\n"),
      data: { flow_id: flowId, items },
    };
  }

  async function dictionary(input: { menu: string; keyword?: string; classification_id?: string } & ListInput): Promise<CommandResult> {
    const fetch = async (page: number, size: number) => {
      let response: NativeEnvelope<unknown>;
      switch (input.menu) {
        case "location":
          response = await api.post("/locations/getLocationPage", { page, size, name: input.keyword });
          break;
        case "industry":
          if (!input.classification_id) throw new EditorClientError("validation", "Select an industry classification ID first.", "classification_required",
            { next: ["tinker dictionary-search --menu industry-classification --json"] });
          response = await api.post("/industry-categories/page", { classificationId: input.classification_id, pageNo: page, pageSize: size, keyword: input.keyword });
          break;
        case "industry-classification":
          response = await api.post("/industry-classification/list", { keyword: input.keyword });
          break;
        default:
          response = await api.get("/dictionary/getMenuList", { menuCode: input.menu });
      }
      const rows = array(response.data).map((row) => {
        const localized = object(object(row.i18nData ?? row.i18n)?.name);
        return { id: string(row.id), code: string(row.code) || null, name: string(row.name ?? localized?.zh_CN ?? localized?.en_US),
          status: typeof row.status === "number" || typeof row.status === "string" ? row.status : null,
          ...(input.menu === "location" ? { lon: row.lon ?? null, lat: row.lat ?? null } : {}) };
      });
      if (input.menu === "location" || input.menu === "industry") return { items: rows, total: integer(response.total) };
      const keyword = input.keyword?.toLowerCase();
      const matches = keyword ? rows.filter((row) => [row.name, row.code, row.id].some((value) => value?.toLowerCase().includes(keyword))) : rows;
      return { items: matches.slice((page - 1) * size, page * size), total: matches.length };
    };
    return paged(input, out.dictionary, fetch, (row) => {
      const label = `${row.id}\t${row.code ?? "-"}\t${row.name}`;
      return input.menu === "location" ? `${label}\tlon=${row.lon ?? "-"}\tlat=${row.lat ?? "-"}` : label;
    }, { menu: input.menu });
  }

  async function productCategories(input: { keyword: string } & ListInput): Promise<CommandResult> {
    return paged(input, out.categories, (page, size) => categoryPage(input.keyword, page, size),
      (row) => `[${String(row.code)}] ${String(row.name)}`);
  }

  async function categoryPage(keyword: string, page: number, size: number): Promise<{ items: JsonObject[]; total?: number }> {
    const numeric = /^\d{1,5}$/u.test(keyword);
    const response = await api.post<unknown>("/categories/getCategoryByCode", {
      uuid: MIDDLE_FLOW_CATEGORY_UUID,
      ...(numeric ? { cpcCode: keyword } : { keyword }),
      pageNo: page,
      pageSize: size,
    });
    const summaries = array(response.data).slice(0, size);
    const details = await Promise.all(summaries.map((row) => api.get<unknown>(`/categories/detail/${encodeURIComponent(string(row.id))}`)));
    const categories = details.map((item) => object(item.data)).filter((row): row is JsonObject => Boolean(row)).map((row) => ({
      id: string(row.id),
      code: string(row.categoryCode ?? row.cpcCode),
      name: string(row.name),
      parent_id: string(row.parentCategoryId ?? row.pid) || null,
    })).filter((row) => /^\d{1,5}$/u.test(row.code) && row.name);
    return { items: categories, total: integer(response.total) };
  }

  async function assertCompatibleReferenceFlow(
    flow: JsonObject,
    reference: ReferenceProduct,
  ): Promise<void> {
    if (string(flow.type) !== "PRODUCT_FLOW") {
      throw new EditorClientError(
        "validation",
        `Existing flow '${reference.referenceProduct}' has type '${string(flow.type)}', not PRODUCT_FLOW.`,
      );
    }
    if (string(flow.unit) !== reference.referenceUnit) {
      throw new EditorClientError(
        "validation",
        `Existing reference flow '${reference.referenceProduct}' uses unit '${string(flow.unit)}', the document uses '${reference.referenceUnit}'.`,
      );
    }
    const response = await api.get<unknown>("/basicInfo/flow/manage/attribute/list", {
      flowId: string(flow.id),
    });
    const references = array(response.data).filter((row) => row.isReferenceFlowProperty === true);
    if (references.length !== 1) {
      throw new EditorClientError(
        "validation",
        `Existing reference flow '${reference.referenceProduct}' does not have exactly one reference flow property.`,
      );
    }
    const property = references[0]!;
    if (string(property.unitName) !== reference.referenceUnit || Number(property.val) !== 1) {
      throw new EditorClientError(
        "validation",
        `Existing reference flow '${reference.referenceProduct}' has an incompatible reference property.`,
      );
    }
  }

  async function findReferenceProduct(reference: ReferenceProduct): Promise<JsonObject | undefined> {
    const found = await flowPage({ keyword: reference.referenceProduct, flow_type: "PRODUCT_FLOW" }, 1, 100);
    const exact = found.items.filter((row) => string(row.name) === reference.referenceProduct);
    if (exact.length > 1) {
      throw new EditorClientError("upstream", `Multiple PRODUCT_FLOW rows have the exact name '${reference.referenceProduct}'.`);
    }
    return exact[0];
  }

  async function ensureReferenceProduct(
    reference: ReferenceProduct,
    categoryCode: string | undefined,
  ): Promise<{ flowId: string; created: boolean }> {
    const plan = await referenceProductPlan(reference, categoryCode);
    if (plan.existing) return { flowId: string(plan.existing.id), created: false };
    const category = plan.category!;
    const property = plan.property!;
    const body = {
      name: reference.referenceProduct,
      variableName: "",
      category: string(category.id),
      middleCategoryId: "",
      middleRuleId: "",
      cas: "",
      unitId: string(property.unitId),
      synonyms: "",
      description: "Created by tinker draft-create.",
      flowType: "2",
      attributeInfos: [{
        flowName: string(property.name ?? property.flowName),
        flowId: "",
        id: string(property.id),
        val: 1,
        variable: "",
        flowUnit: string(property.unitId),
        unitName: reference.referenceUnit,
        description: "",
        isReferenceFlowProperty: true,
      }],
    };
    try {
      await api.post<unknown>("/basicInfo/flow/manage/add", body);
    } catch (error) {
      const winner = await findReferenceProduct(reference);
      if (!winner) throw error;
      await assertCompatibleReferenceFlow(winner, reference);
      return { flowId: string(winner.id), created: false };
    }
    const created = await findReferenceProduct(reference);
    if (!created) {
      throw new EditorClientError("upstream", `Reference flow '${reference.referenceProduct}' was not confirmed after creation.`);
    }
    await assertCompatibleReferenceFlow(created, reference);
    if (string(created.category_id) !== string(category.id)) {
      throw new EditorClientError("upstream", `Reference flow '${reference.referenceProduct}' was created with the wrong CPC category.`);
    }
    return { flowId: string(created.id), created: true };
  }

  async function referenceProductPlan(
    reference: ReferenceProduct,
    categoryCode: string | undefined,
  ): Promise<{ existing?: JsonObject; category?: JsonObject; property?: JsonObject }> {
    const existing = await findReferenceProduct(reference);
    if (existing) {
      await assertCompatibleReferenceFlow(existing, reference);
      return { existing };
    }
    if (!categoryCode) {
      throw new EditorClientError("validation",
        `Required: the Editor has no reference flow '${reference.referenceProduct}' yet; give its CPC code to create it (product-categories-search).`,
        "required", { pointer: "/product_category_code" });
    }
    const categories = (await categoryPage(categoryCode, 1, 50)).items.filter((row) => string(row.code) === categoryCode);
    if (categories.length !== 1) {
      throw new EditorClientError("validation", `CPC category code '${categoryCode}' did not resolve uniquely.`);
    }
    const propertiesResponse = await api.get<unknown>("/basicInfo/flow/manage/properties/list", {
      name: `Flow property for ${reference.referenceUnit}`,
      page: 1,
      size: 100,
    });
    const properties = array(propertiesResponse.data).filter((row) =>
      string(row.unitName) === reference.referenceUnit
        && string(row.name ?? row.flowName) === `Flow property for ${reference.referenceUnit}`,
    );
    if (properties.length !== 1) {
      throw new EditorClientError(
        "validation",
        `Reference flow property for unit '${reference.referenceUnit}' did not resolve uniquely.`,
      );
    }
    return { category: categories[0]!, property: properties[0]! };
  }

  interface DraftCreateInput {
    file?: string;
    document?: JsonObject;
    validate_only: boolean;
    request_id?: string;
  }

  function invalidDocument(issues: DocumentIssue[], extra: JsonObject): EditorClientError {
    const lines = issues.map((issue) => `${issue.pointer}: ${issue.message}${issue.allowed ? ` (allowed: ${issue.allowed.join(", ")})` : ""}`);
    return new EditorClientError("validation", `Process document has ${issues.length} problem(s):\n${lines.join("\n")}`,
      "document_invalid", { issues, ...extra });
  }

  async function documentInput(input: DraftCreateInput): Promise<unknown> {
    if (!input.file) return input.document;
    const bytes = await readBytes(input.file);
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch (error) {
      throw invalidDocument([{ pointer: "/", message: `Not valid JSON: ${error instanceof Error ? error.message : String(error)}` }], {});
    }
  }

  async function settle<T>(issues: DocumentIssue[], pointer: string, work: Promise<T>): Promise<T | undefined> {
    try {
      return await work;
    } catch (error) {
      if (!(error instanceof EditorClientError) || error.kind === "config" || error.kind === "transport") throw error;
      issues.push({ pointer: typeof error.data?.pointer === "string" ? error.data.pointer : pointer, message: error.message });
      return undefined;
    }
  }

  const serverIssue = z.object({
    pointer: z.string().nullable().optional(),
    code: z.string().nullable().optional(),
    message: z.string(),
    allowed: z.array(z.string()).nullable().optional(),
  });
  const serverCreateResult = z.object({
    written: z.boolean(),
    replayed: z.boolean(),
    datasourceId: z.string().nullable().optional(),
    issues: z.array(serverIssue),
    draft: z.record(z.string(), z.unknown()).nullable().optional(),
  });

  async function serverCreate(document: ProcessDocument, validateOnly: boolean, requestId?: string) {
    const response = await api.post<unknown>("/processDraft/create", {
      datasource: document.datasource,
      validateOnly,
      ...(requestId ? { requestId } : {}),
      document: { basic: document.basic, modeling: document.modeling, exchanges: document.exchanges },
    }, { timeoutMs: 180_000 });
    const parsed = serverCreateResult.safeParse(response.data);
    if (!parsed.success) {
      throw new EditorClientError("upstream", "The Editor's /processDraft/create answer does not match its contract. Verify the deployed dataset service version.",
        "draft_create_contract_mismatch");
    }
    return {
      ...parsed.data,
      issues: parsed.data.issues.map((issue): DocumentIssue => ({
        pointer: issue.pointer ?? "",
        ...(issue.code ? { code: issue.code } : {}),
        message: issue.message,
        ...(issue.allowed?.length ? { allowed: issue.allowed } : {}),
      })),
    };
  }

  function documentRequestId(document: ProcessDocument): string {
    return createHash("sha256").update(JSON.stringify(document)).digest("hex").slice(0, 32);
  }

  async function resolveBackgrounds(document: ProcessDocument) {
    const refs = [...new Set(document.exchanges.flatMap(row => row.datasetRef ? [row.datasetRef] : []))];
    if (!refs.length) return;
    const lookupRow = z.object({
      datasetRef: z.string(), found: z.literal(true), id: z.string().min(1),
      source: z.object({ version: z.string().min(1) }), systemModel: z.object({ code: z.string().min(1) }),
    });
    const resolved = new Map<string, { background_id: string; data_version: string; system_model: string }>();
    for (let start = 0; start < refs.length; start += 200) {
      const batch = refs.slice(start, start + 200);
      let stdout: string;
      try {
        ({ stdout } = await promisify(execFile)("environmental-data", ["lookup", batch.join(","), "--json"], { maxBuffer: 16 * 1024 * 1024 }));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        throw new EditorClientError("config", code === "ENOENT" ? "Install environmental-data on PATH or supply explicit background coordinates."
          : `environmental-data lookup failed (${code}). Check access with environmental-data lookup <datasetRef> --json.`, "background_lookup_failed");
      }
      const rows = JSON.parse(stdout)?.data?.data;
      if (!Array.isArray(rows)) throw new EditorClientError("upstream", "Expected environmental-data lookup data.data rows", "background_lookup_invalid");
      for (const value of rows) {
        if (value.found === false) continue;
        const row = lookupRow.parse(value);
        resolved.set(row.datasetRef, { background_id: row.id, data_version: row.source.version, system_model: row.systemModel.code });
      }
    }
    const issues: DocumentIssue[] = [];
    document.exchanges.forEach((row, index) => {
      if (!row.datasetRef) return;
      const background = resolved.get(row.datasetRef);
      if (!background) issues.push({ pointer: `/exchanges/${index}/datasetRef`, code: "background_lookup_missing",
        message: "Choose a datasetRef whose lookup returns id, source.version and systemModel.code" });
      else {
        delete row.datasetRef;
        Object.assign(row, background);
      }
    });
    if (issues.length) throw invalidDocument(issues, {});
  }

  async function checkDocument(input: DraftCreateInput) {
    const raw = await documentInput(input);
    const olca = isOlcaProcess(raw);
    const mapped = olca ? mapOlcaProcess(raw) : undefined;
    const candidate = mapped ? mapped.document : raw;
    const unmapped = mapped?.unmapped ?? [];
    const sourceFormat = olca ? "olca-schema Process" : "hiq-editor process document";
    const conversion = olca ? { document: candidate, unmapped } : {};
    const checked = validateProcessDocument(candidate, true);
    if (!checked.document) throw invalidDocument(checked.issues, { source_format: sourceFormat, ...conversion });
    const document: ProcessDocument = checked.document;
    await resolveBackgrounds(document);
    const referenceUnit = document.exchanges.find((row) => row.category === "产品" && row.data_item === document.basic.reference_product)!.unit;
    const reference: ReferenceProduct = { referenceProduct: document.basic.reference_product, referenceUnit };
    const issues: DocumentIssue[] = [];
    const [referencePlan, server] = await Promise.all([
      settle(issues, "/basic/reference_product", referenceProductPlan(reference, document.product_category_code)),
      serverCreate(document, true),
    ]);
    const missing = [...new Set(server.issues.filter((issue) => issue.code === "data_item_not_found")
      .map((issue) => document.exchanges[Number(issue.pointer.split("/")[2])]!.data_item))];
    issues.push(...server.issues.filter((issue) => issue.code !== "data_item_not_found"
      && !(issue.code === "reference_product_not_found" && referencePlan && !referencePlan.existing)));
    document.exchanges.forEach((row, index) => {
      const pointer = `/exchanges/${index}/background_id`;
      if (row.background_id && !row.data_version && !issues.some(issue => issue.pointer === pointer)) {
        issues.push({ pointer, code: "background_reference_incomplete", message: "Replace the ID with datasetRef, or add data_version and system_model" });
      }
    });
    if (issues.length) throw invalidDocument(issues, { source_format: sourceFormat, ...conversion });
    return { document, reference, sourceFormat, olca, unmapped, conversion, datasourceId: server.datasourceId ?? null,
      missing, referencePlan: referencePlan! };
  }

  function readbackRows(document: ProcessDocument, data: JsonObject | undefined): { rows: JsonObject[]; matched: number; extra: number } {
    const items = draftItems(data);
    const rows = document.exchanges.map((input, index) => {
      const draft = items[index];
      const differences: string[] = [];
      if (!draft) differences.push("row is missing in the draft");
      else {
        if (string(draft.materialName) !== input.data_item) differences.push(`data_item reads back as '${string(draft.materialName)}'`);
        if (!string(draft.elementId)) differences.push("data item is not linked");
        if (Number(draft.val) !== input.value) differences.push(`value reads back as '${String(draft.val ?? "")}'`);
        if (string(draft.unitName) !== input.unit || !string(draft.unitId)) differences.push(`unit reads back as '${string(draft.unitName)}'`);
        if (!string(draft.categoryId)) differences.push("category was not recognized");
        if (input.background_id || draft.upElementId) {
          for (const [key, field] of [["background_id", "upElementId"], ["data_version", "dataVersion"], ["system_model", "upElementSystemModel"]] as const) {
            const actual = string(draft[field]);
            if (actual !== (input[key] ?? "")) differences.push(`${key}: expected '${input[key] ?? ""}', read back '${actual}'`);
          }
        }
        if (input.source_id !== undefined && (draft.sourceId ?? "") !== input.source_id) differences.push(`source_id reads back as '${draft.sourceId ?? ""}'`);
      }
      return {
        index,
        data_item: input.data_item,
        category: input.category,
        value: input.value,
        unit: input.unit,
        source_id: input.source_id ?? null,
        draft: draft ? {
          data_item: string(draft.materialName) || null,
          element_id: string(draft.elementId) || null,
          value: draft.val ?? null,
          unit: string(draft.unitName) || null,
          category_id: string(draft.categoryId) || null,
          source_id: typeof draft.sourceId === "string" ? draft.sourceId : null,
        } : null,
        matches: differences.length === 0,
        differences,
      };
    });
    return { rows, matched: rows.filter((row) => row.matches).length, extra: Math.max(0, items.length - document.exchanges.length) };
  }

  async function createDraft(input: DraftCreateInput): Promise<CommandResult> {
    if (Boolean(input.file) === Boolean(input.document)) {
      throw invalidDocument([{ pointer: "/file", message: "Pass exactly one of file and document" }], {});
    }
    const { document, reference, sourceFormat, olca, unmapped, conversion, datasourceId, missing, referencePlan } = await checkDocument(input);
    const name = documentProcessName(document.basic);
    const referenceFlowId = referencePlan.existing ? string(referencePlan.existing.id) : null;
    const requestId = input.request_id ?? documentRequestId(document);
    if (input.validate_only) {
      return {
        text: [
          "Process document is valid; nothing was written.",
          `Name: ${name}`,
          `Datasource: ${datasourceId}`,
          `Reference flow: ${referenceFlowId ?? `will be created under CPC ${document.product_category_code}`}`,
          `Data items to create: ${missing.length ? missing.join(", ") : "none"}`,
          `Exchanges: ${document.exchanges.length}`,
        ].join("\n"),
        data: {
          written: false,
          source_format: sourceFormat,
          process_name: name,
          datasource_id: datasourceId,
          reference_flow_id: referenceFlowId,
          data_items_missing: missing,
          exchanges: document.exchanges.length,
          request_id: requestId,
          ...conversion,
        },
      };
    }
    const created = missing.length ? await ensureDataItems(api.transport, missing, api.options) : [];
    const referenceFlow = await ensureReferenceProduct(reference, document.product_category_code);
    const written = {
      draft_id: null,
      request_id: requestId,
      data_items_created: created.filter((item) => item.created).map((item) => item.name),
      reference_flow_id: referenceFlow.flowId,
      reference_flow_created: referenceFlow.created,
    };
    let server: Awaited<ReturnType<typeof serverCreate>>;
    try {
      server = await serverCreate(document, false, requestId);
    } catch (error) {
      if (error instanceof EditorClientError && error.kind === "config") throw error;
      if (error instanceof EditorClientError && error.kind === "validation") {
        throw new EditorClientError("validation", error.message, error.code, { ...error.data, ...written,
          next: [`tinker drafts-list --keyword ${JSON.stringify(name)} --json`, "tinker draft-create --file <same file> --request-id <new id> --json"] });
      }
      throw new EditorClientError(error instanceof EditorClientError ? error.kind : "transport",
        `The Editor did not confirm a draft: ${error instanceof Error ? error.message : String(error)}. Run the same draft-create again: request_id ${requestId} returns the draft if it was saved, or saves it once.`,
        error instanceof EditorClientError && error.code ? error.code : "draft_create_outcome_unknown",
        { ...written, next: [`tinker draft-create --file <same file> --request-id ${requestId} --json`] });
    }
    if (server.issues.length) throw invalidDocument(server.issues, { source_format: sourceFormat, ...written });
    const draftId = string(object(server.draft?.metadata)?.id);
    if (!draftId) {
      throw new EditorClientError("upstream",
        `The Editor answered without a draft id. Run the same draft-create again with request_id ${requestId}; it returns the saved draft instead of creating another.`,
        "draft_create_result_missing", written);
    }
    let record: JsonObject;
    try {
      record = await findDraft(draftId);
    } catch (error) {
      throw new EditorClientError(error instanceof EditorClientError ? error.kind : "upstream",
        `Draft '${draftId}' was created but could not be read back: ${error instanceof Error ? error.message : String(error)}.`,
        "draft_create_readback_pending", { ...written, draft_id: draftId, next: [`tinker draft-show --draft-id ${draftId} --json`] });
    }
    const summary = draftSummary(record);
    const readback = readbackRows(document, object(record.data));
    const expectedSources = [...new Set(document.exchanges.flatMap((row) => (row.source_id ?? "").split(",").map((id) => id.trim()).filter(Boolean)))].sort();
    const actualSources = array(object(object(record.data)?.modelingAndValidation)?.sourceInfos).map((item) => string(item.id)).sort();
    const sourcesMatch = JSON.stringify(expectedSources) === JSON.stringify(actualSources);
    const allMatch = readback.matched === document.exchanges.length && readback.extra === 0 && sourcesMatch;
    return {
      text: [
        `Draft ${server.replayed ? "already existed for this request_id" : "created"}: ${draftId}; the workspace was not changed.`,
        draftLine(summary),
        `Reference flow: ${referenceFlow.flowId}${referenceFlow.created ? " (created)" : " (reused)"}`,
        `Data items created: ${written.data_items_created.length}`,
        allMatch
          ? `Readback: all ${document.exchanges.length} exchanges match.`
          : `Readback: ${readback.matched}/${document.exchanges.length} exchanges match${readback.extra ? `, ${readback.extra} extra rows` : ""}${sourcesMatch ? "" : ", process sources differ"}; see data.readback.`,
      ].join("\n"),
      data: {
        written: true,
        replayed: server.replayed,
        draft_id: draftId,
        request_id: requestId,
        snapshot_version: summary.snapshot_version,
        draft: summary,
        source_format: sourceFormat,
        process_name: name,
        datasource_id: server.datasourceId ?? datasourceId,
        reference_flow_id: referenceFlow.flowId,
        reference_flow_created: referenceFlow.created,
        data_items_created: written.data_items_created,
        readback: { all_match: allMatch, matched: readback.matched, extra_rows: readback.extra,
          source_infos: { expected: expectedSources, actual: actualSources, matches: sourcesMatch }, rows: readback.rows },
        ...(olca ? { unmapped } : {}),
      },
    };
  }

  // The server owns the process lock, account ACL and finite atomic patch.
  // This read is presentation/preflight only; no prior DTO is sent back.
  const qualityFlag = z.boolean().optional().describe("Show only indicator codes and selectable scores for a single record's current quality method");

  async function qualityOptions(id: unknown): Promise<CommandResult> {
    const methodId = string(id);
    if (!methodId) throw new EditorClientError("validation", "Select a quality method in basic information first.");
    const response = await api.get<unknown>("/dataQuality/getMethodById", { methodId });
    const method = object(object(response.data)?.jsonbData);
    if (!method) throw new EditorClientError("upstream", "The current quality method is unavailable.");
    function options(group: JsonObject | undefined) {
      const levels = array(group?.scores);
      return Object.fromEntries(array(group?.indicators).map(indicator => {
        const codes = new Set(array(indicator.indicatorScores).map(option => option.scoreCode));
        return [string(indicator.code), levels.filter(level => codes.has(level.code)).map(level => level.value)];
      }));
    }
    const data = { method_id: methodId, dataQuality: options(object(method.dataQualityIndicators)),
      backgroundDataQuality: options(object(method.backgroundDataQualityIndicators)) };
    return { data, text: JSON.stringify(data, null, 2) };
  }

  const qualityKeys = ["dataQuality", "backgroundDataQuality"];

  function itemValue(item: JsonObject, key: string): unknown {
    if (!qualityKeys.includes(key)) return item[key];
    const group = object(object(item.jsonbData)?.[key]);
    if (!group) return null;
    return Object.fromEntries(array(object(group.score)?.indicatorScores).map(row => [string(row.indicatorCode), row.value]));
  }

  function matchesItem(item: JsonObject, fields: JsonObject): boolean {
    return Object.entries(fields).every(([key, expected]) => {
      const actual = itemValue(item, key);
      if ((key === "dataVersion" || key === "calcExcludedReason") && expected === null) return actual == null;
      if (key === "val") return actual != null && Number(actual) === Number(expected);
      const scores = object(expected);
      if (!scores || !qualityKeys.includes(key)) return actual === expected;
      const saved = object(actual);
      return !!saved && Object.keys(saved).length === Object.keys(scores).length &&
        Object.entries(scores).every(([code, value]) => saved[code] === value);
    });
  }

  function itemFields(patch: JsonObject): JsonObject {
    const { group_index, item_index, background, ...fields } = patch;
    if (fields.calcExcluded === false) fields.calcExcludedReason = null;
    const selection = object(background);
    if (!selection) return fields;
    if (fields.flow !== undefined) fields.lciElementId = fields.flow;
    if (selection.data_version === undefined) return { ...fields, upElementId: selection.background_id, dataVersion: null };
    return { ...fields, upElementId: selection.background_id, dataVersion: selection.data_version, upElementSystemModel: selection.system_model };
  }

  async function readModel(processId: string): Promise<JsonObject> {
    const response = await api.get<unknown>("/dataHouse/model/check/info", { processId, scene: 0 });
    const info = object(response.data);
    if (!info) throw new EditorClientError("upstream", "Missing modeling and validation details.");
    const { model, method, dataSetId, lciMethodPrinciple, coverageRatio, check, reviewRecord, ...fields } = info;
    const row = object(model);
    return { ...fields, integrity: row?.integrity,
      lciMethod: { dataSetId, lciMethodId: object(method)?.id, lciMethodPrinciple, lciMethodDeviate: row?.dataOtherEvaluation },
      dataSource: { dataCompleteness: row?.dataCompleteness, dataSelection: row?.dataSelection, dataTreatment: row?.dataTreatment,
        coverageRatio: coverageRatio ?? row?.coverageRatio, samplingProcedure: row?.samplingProcedure, dataCollectionPeriod: row?.dataCollectionPeriod } };
  }

  async function updateProcess(processId: string, patch: JsonObject, itemId: string | undefined, validateOnly: boolean): Promise<CommandResult> {
    const before = await showProcess(processId);
    const base = object(before.data.base_info)!;
    const section = Object.keys(draftSections).find(key => Object.hasOwn(patch, key));
    const resetsCalculation = !section || section === "basicInformation";
    const statusCode = string(base.statusCode);
    if (string(base.id) !== processId || (!section && statusCode !== "process01" && !(itemId && statusCode === "process05"))) {
      throw new EditorClientError("validation", "The process identity or status does not allow this edit.");
    }
    const previousItem = itemId ? array(before.data.items).find((item) => string(item.id) === itemId) : undefined;
    if (itemId && (!previousItem || string(previousItem.process) !== processId || !array(before.data.cores).some((core) => string(core.id) === string(previousItem.core)))) {
      throw new EditorClientError("validation", "The item must belong to the requested process and core.");
    }
    const known = { process_id: processId, ...(itemId ? { item_id: itemId } : {}) };
    const expected = itemId ? itemFields(patch) : section ? object(patch[section])! : patch;
    const resolveFlow = !!itemId && !!patch.background && patch.flow === undefined;
    // Older editors reject the extra key before an item preview can affect approval.
    const request = { ...known, ...(itemId ? { require_written: true } : {}), patch: resolveFlow ? { ...patch, resolve_flow: true } : patch };
    function includeSelection(receipt: JsonObject) {
      if (!resolveFlow) return;
      if (typeof receipt.lciElementId !== "string" || !receipt.lciElementId.trim() ||
          (receipt.flow != null && receipt.flow !== receipt.lciElementId)) {
        throw new EditorClientError("upstream", "Missing or inconsistent upstream flow receipt. Inspect the item before retrying.", "update_contract_mismatch", known);
      }
      expected.lciElementId = receipt.lciElementId;
      if (receipt.flow != null) expected.flow = receipt.flow;
    }
    if (validateOnly) {
      if (itemId) {
        const response = await api.post<unknown>("/processEdit/itemPatch", { ...request, validate_only: true });
        const receipt = object(response.data);
        if (receipt?.process_id !== processId || receipt.item_id !== itemId || receipt.updated !== false ||
            receipt.written !== false || receipt.calculated !== before.data.calculated) {
          throw new EditorClientError("upstream", "Editor did not confirm item validation without writing.", "validation_contract_mismatch");
        }
        includeSelection(receipt);
      }
      const current = section === "managementInformation" ? object(before.data.management_info) ?? {} :
        section === "modelingAndValidation" ? await readModel(processId) : previousItem ?? base;
      const changes = Object.entries(expected).map(([field, to]) => ({ field, from: itemValue(current, field) ?? null, to }));
      return { text: [`Would update process '${processId}'${itemId ? ` item '${itemId}'` : ""}; nothing was written.`,
        ...changes.map((row) => `${row.field}: ${JSON.stringify(row.from)} -> ${JSON.stringify(row.to)}`)].join("\n"),
      data: { written: false, ...known, changes } };
    }
    const lookup = `tinker process-show --process-id ${/^[\w-]+$/.test(processId) ? processId : "'<process_id>'"} --full --json`;
    const inspect = { ...known, next: [itemId && /^[\w-]+$/.test(itemId)
      ? `${lookup} | jq '.data.items[] | select(.id == "${itemId}")'` : lookup] };
    let response: NativeEnvelope<unknown>;
    try {
      response = await api.post<unknown>(itemId ? "/processEdit/itemPatch" : "/processEdit/patch", request);
    } catch (error) {
      if (error instanceof EditorClientError) {
        const status = error.httpStatus;
        if (status === 404) {
          throw new EditorClientError("validation", "Editor update endpoint or resource not found (HTTP 404).", "404", inspect, status);
        }
        if (error.kind === "config" || (status === 200 && error.kind === "validation") ||
            (status !== undefined && status >= 400 && status < 500 && status !== 408)) {
          throw new EditorClientError(error.kind, error.message, error.code ?? (status && status >= 400 ? String(status) : "update_rejected"), known, status);
        }
      }
      throw new EditorClientError(error instanceof EditorClientError ? error.kind : "upstream",
        "Update outcome is uncertain. Do not retry. Inspect the saved fields using the read-only command below.", "update_outcome_unknown", inspect);
    }
    const receipt = object(response.data);
    const unchanged = !!itemId && receipt?.written === false;
    const expectedCalculated = unchanged ? before.data.calculated : false;
    if (!receipt || receipt.process_id !== processId || receipt.updated !== true ||
        (itemId && (receipt.item_id !== itemId || typeof receipt.written !== "boolean")) ||
        (resetsCalculation && receipt.calculated !== expectedCalculated)) {
      throw new EditorClientError("upstream", "Atomic update returned an invalid identity/commit receipt. Do not repeat it automatically.", "update_contract_mismatch", inspect);
    }
    includeSelection(receipt);
    let after: CommandResult;
    try {
      after = await showProcess(processId);
      if (section === "modelingAndValidation") after.data.modelingAndValidation = await readModel(processId);
    }
    catch (error) {
      throw new EditorClientError("upstream", "Update was accepted but its readback failed. Do not repeat it automatically.", "update_readback_pending", inspect);
    }
    const updated = itemId ? array(after.data.items).find((item) => string(item.id) === itemId) :
      object(section === "managementInformation" ? after.data.management_info : section === "modelingAndValidation" ? after.data.modelingAndValidation : after.data.base_info);
    const matches = updated && (itemId ? matchesItem(updated, expected) : containsPatch(updated, expected));
    const itemMismatch = itemId && (string(updated?.process) !== processId || string(updated?.core) !== string(previousItem?.core) ||
      string(object(after.data.base_info)?.statusCode) !== (unchanged ? statusCode : "process01"));
    if (!matches || itemMismatch || (resetsCalculation && after.data.calculated !== expectedCalculated)) {
      throw new EditorClientError("upstream", "Update response did not confirm the requested fields and identity. Do not repeat it automatically.", "update_readback_mismatch", inspect);
    }
    if (unchanged) {
      return { text: `Process '${processId}' item '${itemId}' already matches; nothing was written.`,
        data: { written: false, ...known, patch, readback: after.data } };
    }
    return { text: `Updated and read back process '${processId}'${itemId ? ` item '${itemId}'` : ""}.`,
      data: { written: true, ...known, patch, readback: after.data } };
  }

  async function trialCalculate(processId: string, validateOnly: boolean): Promise<CommandResult> {
    const before = await showProcess(processId);
    const process = object(before.data.process)!;
    const processName = string(process.name);
    const items = integer(object(before.data.counts)?.items) ?? 0;
    const body = { processId, processName };
    const { data: check } = await api.post<{ ignored: boolean; message: string }>("/calculation/check", body, { timeoutMs: 180_000 });
    if (check != null && check.ignored !== true) {
      throw new EditorClientError("validation", check.message || "Calculation check failed", "calculation_blocked");
    }
    const warning = check?.message;
    const warningText = warning ? `\n${warning}` : "";
    if (validateOnly) {
      return { text: `Process '${processName}' (${processId}) ${before.data.calculated ? "is already calculated" : `can be calculated (${items} items)`}; nothing was written.${warningText}`,
        data: { written: false, process_id: processId, process_name: processName, calculated: before.data.calculated === true, items, check_warning: warning } };
    }
    if (before.data.calculated === true) {
      return { text: `Process '${processName}' (${processId}) is already calculated.\nStatus: isCalculated=1${warningText}`, data: { written: true, process_id: processId, calculated: true, reused: true, check_warning: warning } };
    }
    await api.post<unknown>("/calculation/add", body, { timeoutMs: 180_000 });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const readback = await showProcess(processId);
      if (readback.data.calculated === true) {
        return {
          text: `Calculation completed successfully.\nProcess: ${processName} (${processId})\nStatus: isCalculated=1${warningText}`,
          data: { written: true, process_id: processId, process_name: processName, calculated: true, readback: readback.data, check_warning: warning },
        };
      }
      await delay(1_000);
    }
    throw new EditorClientError(
      "upstream",
      `Calculation was accepted but process '${processId}' was not confirmed as calculated within the readback window.${warningText}`,
      "calculation_readback_pending", { check_warning: warning },
    );
  }

  async function marketOptions(planId?: string) {
    const response = planId
      ? await api.get<unknown>("/datasetExpansion/getExpansionPlanLocationList", { planId })
      : await api.post<unknown>("/datasetExpansion/getEnabledExpansionPlan", { name: "" });
    return array(response.data).map(row => ({ id: string(row.id), name: string(row.name) }));
  }

  async function submitReview(processId: string, validateOnly: boolean): Promise<CommandResult> {
    const before = await showProcess(processId);
    const process = object(before.data.process)!;
    const processName = string(process.name);
    if (before.data.submitted !== true && before.data.calculated !== true) {
      throw new EditorClientError("validation", `Process '${processName}' must be calculated before review submission.`, "process_not_calculated",
        { next: [`tinker process-trial-calculate --process-id ${processId} --json`] });
    }
    if (validateOnly) {
      return { text: `Process '${processName}' (${processId}) ${before.data.submitted ? "is already submitted" : "can be submitted for review"}; nothing was written.`,
        data: { written: false, process_id: processId, process_name: processName, calculated: before.data.calculated === true, submitted: before.data.submitted === true } };
    }
    if (before.data.submitted === true) {
      return { text: `Process '${processName}' (${processId}) is already submitted for review.`, data: { written: true, process_id: processId, submitted: true, reused: true } };
    }
    await api.post<unknown>("/approval/submit", { processId });
    const readback = await showProcess(processId);
    if (readback.data.submitted !== true) {
      throw new EditorClientError(
        "upstream",
        `Review submission returned success but process '${processId}' still reads as draft.`,
        "review_readback_pending",
      );
    }
    return {
      text: `Process '${processName}' (${processId}) submitted for review.`,
      data: { written: true, process_id: processId, process_name: processName, submitted: true, readback: readback.data },
    };
  }

  function draftItems(data: JsonObject | undefined): JsonObject[] {
    return array(data?.uprProcessData).flatMap((group) => array(group.processDataList));
  }

  function draftSummary(record: JsonObject): JsonObject {
    const meta = object(record.metadata) ?? {};
    const data = object(record.data);
    const items = draftItems(data);
    return {
      id: string(meta.id),
      name: string(meta.name) || string(object(data?.basicInformation)?.name) || null,
      process_id: string(meta.processId) || null,
      datasource_id: string(meta.dataAttribution) || null,
      reference_product: string(meta.referenceProduct) || null,
      location_id: string(meta.locationId) || null,
      system_model: string(meta.systemModel) || null,
      editor_id: string(meta.editorId) || null,
      editor: string(record.editorName) || null,
      snapshot_version: integer(meta.snapshotVersion) ?? null,
      last_operation: string(meta.lastOperation) || null,
      saved_at: meta.updateTime ?? null,
      submitted_snapshot_version: integer(meta.submittedSnapshotVersion) ?? null,
      last_submit_time: meta.lastSubmitTime ?? null,
      workspace_process_status: record.workspaceProcessStatus ?? null,
      active_approval_status: record.activeApprovalStatus ?? null,
      can_submit_to_workspace: record.canSubmitToWorkspace ?? null,
      submit_blocked_reason: string(record.submitBlockedReasonCode) || null,
      counts: {
        cores: array(data?.uprProcessData).length,
        items: items.length,
        items_without_data_item: items.filter((item) => !string(item.elementId)).length,
      },
    };
  }

  function draftLine(summary: JsonObject): string {
    const counts = object(summary.counts) ?? {};
    return `[${String(summary.id)}] ${String(summary.name ?? "-")} | v${String(summary.snapshot_version ?? "-")} ${String(summary.last_operation ?? "-")} | workspace=${String(summary.process_id ?? "none")} | workspace_status=${String(summary.workspace_process_status)} | active_approval_status=${String(summary.active_approval_status)} | items=${String(counts.items ?? 0)}`;
  }

  async function queryDrafts(body: JsonObject): Promise<NativeEnvelope<unknown>> {
    return api.post<unknown>("/processDraft/query", { scope: "MY", ...body });
  }

  async function findDraft(draftId: string): Promise<JsonObject> {
    const rows = array((await queryDrafts({ draftId, pageNo: 1, pageSize: 1 })).data)
      .filter((row) => string(object(row.metadata)?.id) === draftId);
    if (rows.length !== 1) {
      throw new EditorClientError("validation", `Draft '${draftId}' was not found among the current account's drafts.`, "draft_not_found",
        { next: ["tinker drafts-list --all --fields id,name,snapshot_version --json"] });
    }
    return rows[0]!;
  }

  function currentVersion(record: JsonObject, requested: number | undefined): number {
    const meta = object(record.metadata) ?? {};
    const version = integer(meta.snapshotVersion);
    if (version === undefined) {
      throw new EditorClientError("upstream", `Draft '${string(meta.id)}' has no snapshotVersion.`, "draft_contract_mismatch");
    }
    if (requested !== undefined && requested !== version) {
      throw new EditorClientError("validation",
        `Draft '${string(meta.id)}' is at snapshot_version ${version}, not ${requested}. Read it again with draft_show and reapply the change.`,
        "snapshot_conflict", { draft_id: string(meta.id), snapshot_version: version });
    }
    return version;
  }

  function mergePatch(base: unknown, patch: unknown): unknown {
    const left = object(base);
    const right = object(patch);
    if (!left || !right) return patch;
    return { ...left, ...Object.fromEntries(Object.entries(right).map(([key, value]) =>
      [key, mergePatch(Object.hasOwn(left, key) ? left[key] : undefined, value)])) };
  }

  function writeOutcomeUnknown(error: unknown, code: string, message: string, data: JsonObject): never {
    if (error instanceof EditorClientError && (error.kind === "config" || error.kind === "validation")) throw error;
    throw new EditorClientError(error instanceof EditorClientError ? error.kind : "transport",
      `${message}: ${error instanceof Error ? error.message : String(error)}`, code, data);
  }

  async function listDrafts(input: { datasource?: string; keyword?: string; process_id?: string } & ListInput): Promise<CommandResult> {
    const datasource = input.datasource ? await resolveDatasource(input.datasource) : undefined;
    return paged(input, out.draftsList, async (page, size) => {
      const response = await queryDrafts({
        pageNo: page,
        pageSize: size,
        ...(datasource ? { dataAttribution: datasource.id } : {}),
        ...(input.keyword ? { keyword: input.keyword } : {}),
        ...(input.process_id ? { processId: input.process_id } : {}),
      });
      return { items: array(response.data).map(draftSummary), total: integer(response.total) };
    }, draftLine, datasource ? { datasource: { id: datasource.id, name: datasource.name } } : {});
  }

  async function outputDocument(outFile: string, result: Awaited<ReturnType<typeof convertWorkbook>> | ReturnType<typeof exportDocument>) {
    requireAbsolute("out_file", outFile);
    const { candidate, unmapped } = result;
    const checked = validateProcessDocument(candidate);
    const issues = checked.issues.map(issue => {
      if (!("locations" in result)) return issue;
      const path = issue.pointer.split("/").slice(0, issue.pointer.startsWith("/exchanges/") ? 4 : 3).join("/");
      return { ...issue, ...result.locations.get(path) };
    });
    const document = checked.document ?? candidate;
    await writeFile(outFile, `${JSON.stringify(document, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    const next = `tinker draft-create --file '${outFile.replaceAll("'", "'\\''")}' --validate-only --json`;
    return {
      text: `${document.exchanges.length} exchanges written to ${outFile}. Fix ${issues.length} issues and review ${unmapped.length} unmapped fields before validation: ${next}`,
      data: { out_file: outFile, exchanges: document.exchanges.length, issues, unmapped, next },
    };
  }

  async function checkUpr(file: string, datasource: string): Promise<CommandResult> {
    const bytes = await readBytes(file);
    let sheets: string[];
    try {
      sheets = (await readXlsxFile(bytes)).map((sheet) => sheet.sheet);
    } catch (error) {
      throw new EditorClientError("validation", `Cannot read XLSX '${file}': ${error instanceof Error ? error.message : String(error)}`, "invalid_xlsx");
    }
    const basic = sheets.find((name) => ["基本信息", "basic information"].includes(name.trim().toLowerCase()));
    if (!basic) {
      throw new EditorClientError("validation", `XLSX '${file}' is missing sheet '基本信息' / 'Basic Information'.`, "missing_basic_information",
        { issues: [{ pointer: "/file", message: "Missing sheet 基本信息 / Basic Information" }] });
    }
    const modeling = sheets.find((name) => ["建模与验证", "modeling and verification"].includes(name.trim().toLowerCase())) ?? null;
    const processes = sheets.filter((name) => name.toLowerCase().startsWith("p-"));
    const identity = await api.identity();
    const resolved = await resolveDatasource(datasource);
    const form = new FormData();
    form.append("dataAttribution", resolved.id);
    form.append("checkFile", new Blob([new Uint8Array(bytes)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), basename(file));
    const response = await api.post<unknown>("/processDraft/import?validateOnly=true", form);
    const parsed = z.array(serverIssue.extend({ sheet: z.string().nullable().optional(), row: z.number().int().positive().nullable().optional() })).safeParse(response.data);
    if (!parsed.success) {
      throw new EditorClientError("upstream", "The Editor's workbook preflight answer does not match its contract.", "upr_check_contract_mismatch");
    }
    const preflight = { status: parsed.data.length ? "blocked" as const : "ready" as const, issues: parsed.data };
    const unchecked = ["Datasource authorization beyond the returned datasource list"];
    return {
      text: [`XLSX structure: basic information '${basic}', modeling ${modeling ?? "not present"}, ${processes.length} P- sheets. Account: ${identity.userId}; datasource: ${resolved.id}.`,
        `Submit preflight: ${preflight.status}`, ...preflight.issues.map((issue) => JSON.stringify(issue)), `Not checked: ${unchecked.join("; ")}. Nothing was written.`].join("\n"),
      data: { account: { user_id: identity.userId, user_name: identity.userName, tenant_id: identity.tenantId },
        datasource: { id: resolved.id, name: resolved.name }, sheets, basic_information: basic, modeling_and_validation: modeling, processes, unchecked, preflight },
    };
  }

  async function importUpr(file: string, datasource: string): Promise<CommandResult> {
    const bytes = await readBytes(file);
    const resolved = await resolveDatasource(datasource);
    const form = new FormData();
    const requestId = randomUUID();
    const receiptCommand = `tinker draft-upr-receipt --request-id ${requestId} --json`;
    const lookup = { request_id: requestId, next: [receiptCommand] };
    form.append("dataAttribution", resolved.id);
    form.append("requestId", requestId);
    form.append("file", new Blob([new Uint8Array(bytes)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), basename(file));
    let response: NativeEnvelope<unknown>;
    try {
      response = await api.post<unknown>("/processDraft/import", form);
    } catch (error) {
      if (error instanceof EditorClientError && error.code && (error.kind === "upstream" || (error.kind === "validation" && error.code === "500"))) {
        throw new EditorClientError("upstream", `Import outcome unknown; do not retry automatically: ${error.message}`,
          "draft_import_outcome_unknown", { ...lookup, server_code: error.code });
      }
      writeOutcomeUnknown(error, "draft_import_outcome_unknown", "Import outcome unknown; do not retry automatically", lookup);
    }
    const record = object(response.data);
    const id = string(object(record?.metadata)?.id);
    if (!id || !record || !object(record.data)) {
      throw new EditorClientError("upstream", "Import outcome unknown: Editor returned no draft identifier or snapshot. Do not retry automatically.", "draft_import_outcome_unknown", lookup);
    }
    return { text: `Imported draft '${id}'. Read it with tinker draft-show --draft-id ${id} --json.`,
      data: { request_id: requestId, draft_id: id, draft: draftSummary(record), data: record.data } };
  }

  async function showDraft(draftId: string, outFile?: string, fields?: string[]): Promise<CommandResult> {
    const record = await findDraft(draftId);
    const summary = draftSummary(record);
    const selected = fields?.map((field) => [field, snapshotField(record.data, field)] as const);
    const data = selected ? Object.fromEntries(selected.filter(([, value]) => value !== undefined)) : (record.data ?? null);
    const missing = selected?.filter(([, value]) => value === undefined).map(([field]) => field);
    if (outFile) {
      requireAbsolute("out_file", outFile);
      try {
        await writeFile(outFile, `${JSON.stringify({ draft_id: draftId, snapshot_version: summary.snapshot_version, data, ...(missing?.length ? { missing_fields: missing } : {}) }, null, 2)}\n`);
      } catch (error) {
        throw new EditorClientError("validation", `could not write ${outFile}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return {
      text: [draftLine(summary), ...(outFile ? [`Snapshot written to ${outFile}`] : selected ? [JSON.stringify(data)] : []),
        ...(missing?.length ? [`Missing fields: ${missing.join(", ")}`] : [])].join("\n"),
      data: { draft: summary, ...(outFile ? { out_file: outFile } : { data }), ...(missing?.length ? { missing_fields: missing } : {}) },
    };
  }

  async function saveDraft(draftId: string, patch: JsonObject, requestedVersion: number | undefined, validateOnly: boolean): Promise<CommandResult> {
    const current = await findDraft(draftId);
    const version = currentVersion(current, requestedVersion);
    const selection = object(patch.item_background);
    const target = (snapshot: unknown) => {
      const groups = object(snapshot)?.uprProcessData;
      const items = Array.isArray(groups) && groups[Number(selection?.group_index)]?.processDataList;
      return Array.isArray(items) ? object(items[Number(selection?.item_index)]) : undefined;
    };
    let data = mergePatch(current.data ?? {}, patch);
    const manager = object(object(data)?.managementInformation);
    if (patch.managementInformation && Array.isArray(manager?.convertedOriginalDataSetFromSourceId) && manager.convertedOriginalDataSetFromSourceId.length &&
        Array.isArray(manager.unchangedRePublicationSourceId) && manager.unchangedRePublicationSourceId.length) {
      throw new EditorClientError("validation", "Choose converted originals or unchanged republication sources, not both.");
    }
    const model = object(object(data)?.modelingAndValidation);
    const modelPatch = object(patch.modelingAndValidation);
    if (model && modelPatch) {
      const principle = object(model.lciMethod)?.lciMethodPrinciple;
      const approach = modelPatch.lciMethodApproaches;
      if (typeof approach === "string" && approach && !allowedApproach(principle, approach)) {
        throw new EditorClientError("validation", "Choose an LCI approach compatible with the principle.");
      }
      if (approach === undefined && principle !== snapshotField(current.data, "modelingAndValidation.lciMethod.lciMethodPrinciple")) {
        model.lciMethodApproaches = "";
      }
    }
    if (selection) {
      if (requestedVersion === undefined) throw new EditorClientError("validation", "Pass --snapshot-version from draft-show for an indexed item.");
      data = structuredClone(current.data);
      const item = target(data);
      if (!item) throw new EditorClientError("validation", "No item at the specified zero-based group_index and item_index.");
      for (const [key, value] of Object.entries(itemFields(selection))) {
        if (!qualityKeys.includes(key)) item[key] = value;
        else {
          const json = object(item.jsonbData) ?? {};
          const scores = object(value);
          if (!scores) delete json[key];
          else json[key] = { score: { indicatorScores: Object.entries(scores).map(([indicatorCode, value]) => ({ indicatorCode, value })) } };
          item.jsonbData = json;
        }
      }
    }
    if (validateOnly) {
      return { text: `Would save draft '${draftId}' as snapshot_version ${version + 1} (sections: ${Object.keys(patch).join(", ")}); nothing was written.`,
        data: { written: false, draft_id: draftId, snapshot_version: version, next_snapshot_version: version + 1, sections: Object.keys(patch), changes: snapshotChanges(current.data, data), data } };
    }
    let response: NativeEnvelope<unknown>;
    try {
      response = await api.post<unknown>("/processDraft/saveOrSubmit", { draftId, snapshotVersion: version, operation: "SAVE",
        ...(selection ? { itemBackground: selection } : { data }) });
    } catch (error) {
      writeOutcomeUnknown(error, "draft_save_outcome_unknown",
        "Draft save outcome is unknown. Read it with draft_show and compare snapshot_version before saving again", { draft_id: draftId, snapshot_version: version });
    }
    const saved = object(response.data);
    const summary = draftSummary(saved ?? {});
    if (!object(saved?.data) || summary.id !== draftId || summary.snapshot_version !== version + 1 || summary.last_operation !== "SAVE") {
      throw new EditorClientError("upstream", "Draft save returned an unexpected record. Read it with draft_show before saving again.",
        "draft_save_contract_mismatch", { draft_id: draftId });
    }
    if (selection) {
      const reopened = await findDraft(draftId);
      const item = target(reopened.data);
      if (currentVersion(reopened, undefined) !== version + 1 || !item ||
          !matchesItem(item, itemFields(selection))) {
        throw new EditorClientError("upstream", "Saved item not confirmed. Read draft-show before retrying.", "draft_background_mismatch");
      }
    }
    const changes = snapshotChanges(current.data, saved!.data);
    let preflight: Awaited<ReturnType<typeof draftPreflight>> | { status: "unavailable"; issues: []; error: string };
    try { preflight = await draftPreflight(draftId, summary); }
    catch (error) {
      if (!(error instanceof EditorClientError)) throw error;
      preflight = { status: "unavailable", issues: [], error: error.message };
    }
    return {
      text: `Saved draft '${draftId}' as snapshot_version ${String(summary.snapshot_version)}.\n${draftLine(summary)}\n${changes.map((change) => JSON.stringify(change)).join("\n")}\n${preflightText(preflight)}`,
      data: { written: true, draft: summary, draft_id: draftId, snapshot_version: summary.snapshot_version, saved_sections: Object.keys(patch), changes, preflight },
    };
  }

  async function submitIssues(draftId: string): Promise<DocumentIssue[]> {
    const response = await api.post<unknown>(`/processDraft/validate/${encodeURIComponent(draftId)}`, {});
    const parsed = z.array(serverIssue).safeParse(response.data);
    if (!parsed.success) {
      throw new EditorClientError("upstream", "The Editor's /processDraft/validate answer does not match its contract. Verify the deployed dataset service version.",
        "draft_validate_contract_mismatch");
    }
    return parsed.data.map((issue) => ({ pointer: issue.pointer ?? "", ...(issue.code ? { code: issue.code } : {}), message: issue.message,
      ...(issue.allowed?.length ? { allowed: issue.allowed } : {}) }));
  }

  async function draftPreflight(draftId: string, draft: JsonObject) {
    const lookups: Record<string, string> = {
      "/basicInformation/locationId": "dictionary-search --menu location",
      "/basicInformation/technicalLevel": "dictionary-search --menu technical_level",
      "/basicInformation/industryIds": "dictionary-search --menu industry-classification",
      "/basicInformation/boundaryId": "dictionary-search --menu boundary",
      "/basicInformation/datasetCategory": "dictionary-search --menu data_classification",
      "/basicInformation/specialType": "dictionary-search --menu special_type",
      "/basicInformation/macroValue": "dictionary-search --menu macro_value",
      "/basicInformation/dataAttribution": "datasources-list",
      "/modelingAndValidation/lciMethod/lciMethodId": "dictionary-search --menu lci_method",
      "/modelingAndValidation/lciMethod/dataSetId": "dictionary-search --menu data_type",
      "/managementInformation/dataSetGeneratorId": "persons-search --name <name>",
      "/managementInformation/dataSetDocumentorId": "persons-search --name <name>",
    };
    const issues = (await submitIssues(draftId)).map((issue) => ({ ...issue,
      ...(Object.hasOwn(lookups, issue.pointer) ? { next: `tinker ${lookups[issue.pointer]} --json` } : {}),
    }));
    if (draft.can_submit_to_workspace === false) {
      issues.push({ pointer: "", code: "draft_submit_blocked", message: string(draft.submit_blocked_reason) || "Workspace dataset is locked" });
    }
    return { status: issues.length ? "blocked" as const : "ready" as const, issues };
  }

  function preflightText(result: { status: string; issues: (DocumentIssue & { next?: string })[]; error?: string }): string {
    return [`Submit preflight: ${result.status}${result.error ? ` (${result.error})` : ""}`,
      ...result.issues.map((issue) => `${issue.pointer}: ${issue.message}${issue.allowed?.length ? ` (${issue.allowed.join(", ")})` : ""}${issue.next ? `; ${issue.next}` : ""}`)].join("\n");
  }

  async function submitDraft(draftId: string, requestedVersion: number | undefined, validateOnly: boolean): Promise<CommandResult> {
    const current = await findDraft(draftId);
    const version = currentVersion(current, requestedVersion);
    const before = draftSummary(current);
    const preflight = await draftPreflight(draftId, before);
    if (validateOnly) {
      return { text: preflightText(preflight), data: { written: false, draft_id: draftId, snapshot_version: version, process_id: before.process_id, preflight } };
    }
    if (preflight.status === "blocked") {
      throw new EditorClientError("validation", preflightText(preflight), "draft_invalid", { draft_id: draftId, issues: preflight.issues });
    }
    let response: NativeEnvelope<unknown>;
    try {
      response = await api.post<unknown>("/processDraft/saveOrSubmit",
        { draftId, snapshotVersion: version, operation: "SUBMIT", data: current.data }, { timeoutMs: 180_000 });
    } catch (error) {
      writeOutcomeUnknown(error, "draft_submit_outcome_unknown",
        "Draft submission outcome is unknown. Read it with draft_show and check process_id and last_operation before submitting again", { draft_id: draftId, snapshot_version: version });
    }
    const summary = draftSummary(object(response.data) ?? {});
    const processId = string(summary.process_id);
    if (summary.id !== draftId || !processId || summary.last_operation !== "SUBMIT") {
      throw new EditorClientError("upstream", "Draft submission returned no workspace process_id. Read it with draft_show before submitting again.",
        "draft_submit_result_missing", { draft_id: draftId });
    }
    return {
      text: `Submitted draft '${draftId}' to the workspace.\nProcess: ${processId}${before.process_id ? " (updated)" : " (created)"}\nSnapshot version: ${String(summary.snapshot_version)}`,
      data: {
        written: true,
        draft: summary,
        draft_id: draftId,
        process_id: processId,
        process_created: !before.process_id,
        snapshot_version: summary.snapshot_version,
        submitted_snapshot_version: summary.submitted_snapshot_version,
      },
    };
  }

  async function deleteDraft(draftId: string, validateOnly: boolean): Promise<CommandResult> {
    const summary = draftSummary(await findDraft(draftId));
    if (validateOnly) {
      return { text: `Would delete draft '${draftId}' (${String(summary.name ?? "-")}); nothing was written.`,
        data: { written: false, draft_id: draftId, name: summary.name, workspace_process_id: summary.process_id } };
    }
    await api.post<unknown>(`/processDraft/delete/${encodeURIComponent(draftId)}`, {});
    const remaining = array((await queryDrafts({ draftId, pageNo: 1, pageSize: 1 })).data)
      .filter((row) => string(object(row.metadata)?.id) === draftId);
    if (remaining.length) {
      throw new EditorClientError("upstream", `Draft '${draftId}' is still listed after deletion.`, "draft_delete_readback_mismatch", { draft_id: draftId });
    }
    return {
      text: `Deleted draft '${draftId}' (${String(summary.name ?? "-")}); it no longer appears in the draft box.`,
      data: { written: true, draft_id: draftId, name: summary.name, deleted: true, workspace_process_id: summary.process_id },
    };
  }

  const optionalText = z.string().trim().min(1).max(240).optional();
  const processIdSchema = z.string().trim().min(1).max(200);
  const versionHint = "Use dataVersion from the reference or source.version from environmental-data lookup of its original datasetRef. Do not infer a version from the record ID.";
  const marketRow = z.object({
    process_id: z.string(), location_id: z.string(), existing_ids: z.array(z.string()),
    status: z.enum(["create", "update", "excluded", "ambiguous", "failed", "unknown", "calculated", "calculation_failed", "pending"]),
    market_id: z.string().optional(), message: z.string().optional(),
  });
  const draftIdSchema = z.string().trim().min(1).max(200);
  const snapshotVersion = z.number().int().min(1).optional()
    .describe("Expected current snapshot_version; the write is refused when the draft has moved on");
  const draftSection = z.record(z.string(), z.unknown());
  const scoreGroup = z.record(z.string().min(1), z.number().int()).refine(v => Object.keys(v).length > 0, "Pass all indicator scores or null to clear").nullable().optional();
  const itemPatch = { val: z.number().finite().optional(), unitId: processIdSchema.optional(), dataQuality: scoreGroup, backgroundDataQuality: scoreGroup };
  const background = z.union([
    z.object({ background_id: processIdSchema }).strict(),
    z.object({ background_id: processIdSchema, data_version: processIdSchema, system_model: processIdSchema }).strict(),
  ]).describe("Use background_id alone for the same workspace datasource. For published data also pass data_version and system_model.");
  const validateOnly = z.boolean().default(false).describe("Check everything and report what would change; write nothing");
  const documentFile = z.string().trim().min(1).describe("New absolute path for process-document JSON");
  const cell = { sheet: z.string().optional(), row: z.number().optional(), column: z.number().optional() };
  const documentOutput = z.object({
    out_file: z.string(), exchanges: z.number(), issues: z.array(documentIssue.extend(cell)),
    unmapped: z.array(z.object({ pointer: z.string().optional(), ...cell, reason: z.string() })), next: z.string(),
  });
  const datasourceRef = z.string().trim().min(1).max(200).describe("Datasource id or name");
  const listShape = {
    cursor: z.string().regex(/^[1-9]\d*$/u).optional().describe("next_cursor from the previous page"),
    page_size: z.number().int().min(1).max(100).default(20),
    all: z.boolean().default(false).describe("Follow next_cursor until the last page"),
    fields: z.array(z.string().min(1)).min(1).optional().describe("Return only these item fields"),
    where: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional()
      .describe("Keep items whose fields equal these values"),
  };

  async function searchPersons(input: { name?: string; email?: string } & ListInput): Promise<CommandResult> {
    return paged(input, out.persons, async (page, size) => {
      const response = await api.post<Array<{
        id: string; name: string; companyName?: string | null; address?: string | null;
        telephone?: string | null; telefax?: string | null; email?: string | null;
      }>>("/actors/getPage", { name: input.name, email: input.email, page, size });
      return {
        items: response.data!.map((row) => ({
          id: row.id, name: row.name, type: "person", company_name: row.companyName ?? null,
          address: row.address ?? null, telephone: row.telephone ?? null, telefax: row.telefax ?? null, email: row.email ?? null,
        })),
        total: response.total,
      };
    }, (row) => `[${String(row.id)}] ${String(row.name)} | person | ${String(row.company_name ?? "-")} | ${String(row.address ?? "-")} | ${String(row.telephone ?? "-")} | ${String(row.telefax ?? "-")} | ${String(row.email ?? "-")}`);
  }

  const defs: CommandDef[] = [
    defineCommand({
      name: "data_items_search",
      description: "Search data items: string id and name, total and next_cursor; pass --cursor for the next page.",
      schema: {
        keyword: z.string().trim().min(1).describe("Data item name to search"),
        ...listShape,
        page_size: listShape.page_size.describe("Items per page (default 20, maximum 100)"),
      },
      output: out.dataItems,
      readOnly: true,
      example: { keyword: "Example", page_size: 20 },
      run: (input, options) => paged(input, out.dataItems, async (page, size) => {
        const response = await api.post<unknown>("/mElement/getPageElementBykeyword", {
          keyword: input.keyword, page, size,
        }, options);
        const parsed = z.object({
          data: z.array(z.object({ id: z.string(), name: z.string() })),
          total: z.number().int().nonnegative(),
        }).safeParse(response);
        if (!parsed.success) {
          throw new EditorClientError("upstream", "Editor data item response does not match the data item list contract.", "data_item_contract_mismatch");
        }
        return { items: parsed.data.data, total: parsed.data.total };
      }, (row) => `[${String(row.id)}] ${String(row.name)}`),
    }),
    ...["sources_search", "source_search"].map((name) => defineCommand({
      name,
      description: "Search visible sources by title and optional classification without modifying a draft.",
      schema: {
        title: z.string().trim().min(1),
        classification: sourceClassification.optional(),
        ...listShape,
      },
      output: out.sources,
      readOnly: true,
      example: { title: "ILCD", classification: "DATA_SET_FORMATS" },
      run: (input) => paged(input, out.sources, async (page, size) => {
        const response = await api.get<unknown>("/basicInfo/source/manage/list", {
          title: input.title, classification: input.classification, page, size,
        });
        const parsed = z.object({
          data: z.array(z.object({
            id: z.string().min(1), title: z.string(), classification: z.string().nullable().optional(),
            firstAuthor: z.string().nullable().optional(), publicationType: z.string().nullable().optional(),
          })),
          total: z.number().int().nonnegative(),
        }).safeParse(response);
        if (!parsed.success) {
          throw new EditorClientError("upstream", "Editor source response does not match the source list contract.", "source_contract_mismatch");
        }
        return {
          items: parsed.data.data.map((row) => ({
            id: row.id, title: row.title, classification: row.classification ?? null,
            first_author: row.firstAuthor ?? null, publication_type: row.publicationType ?? null,
          })),
          total: parsed.data.total,
        };
      }, (row) => `[${String(row.id)}] ${String(row.title)} | ${String(row.classification ?? "-")} | ${String(row.first_author ?? "-")} | ${String(row.publication_type ?? "-")}`),
    })),
    defineCommand({
      name: "source_create",
      description: "Create a source only with explicit confirmation.",
      schema: {
        title: z.string().trim().min(1),
        classification: sourceClassification,
        first_author: z.string().trim().min(1).describe("Source reference"),
        publication_type: z.enum(["UNDEFINED", "ARTICLE_IN_PERIODICAL", "CHAPTER_IN_ANTHOLOGY", "MONOGRAPH", "DIRECT_MEASUREMENT", "ORAL_COMMUNICATION", "PERSONAL_WRITTEN_COMMUNICATION", "QUESTIONNAIRE", "SOFTWARE_OR_DATABASE", "OTHER_UNPUBLISHED_AND_GREY_LITERATURE"]),
        reference_to_digital_file: z.string().optional(),
        details: z.string().optional(),
        confirm: z.boolean().default(false).describe("Explicitly confirm creating a new source"),
        validate_only: validateOnly,
      },
      output: out.sourceCreate,
      readOnly: false,
      example: { title: "Example", classification: "REFERENCE_CITATION", first_author: "Example reference", publication_type: "MONOGRAPH", validate_only: true },
      run: async (input) => {
        if (input.validate_only) return { text: "Input valid; no source was created.", data: { written: false } };
        if (!input.confirm) throw new EditorClientError("validation", "Creating a source requires --confirm.", "confirmation_required");
        const response = await api.post<unknown>("/basicInfo/source/manage/add", {
          title: input.title, classification: input.classification, firstAuthor: input.first_author,
          publicationType: input.publication_type, referenceToDigitalFile: input.reference_to_digital_file, details: input.details,
        });
        const source = z.object({ id: z.string().min(1), title: z.string() }).parse(response.data);
        return { text: `Source created: [${source.id}] ${source.title}`, data: { written: true, id: source.id, title: source.title } };
      },
    }),
    defineCommand({
      name: "source_show",
      description: "Show a source and its attachment.",
      schema: { source_id: sourceIdSchema },
      output: out.sourceShow,
      readOnly: true,
      example: { source_id: "00000000-0000-4000-8000-000000000001" },
      run: async (input) => {
        const response = await api.post<unknown>(`/basicInfo/source/manage/detail/${encodeURIComponent(input.source_id)}`, {});
        if (response.data == null) throw new EditorClientError("validation", `Source '${input.source_id}' was not found.`, "source_not_found");
        const source = z.record(z.string(), z.unknown()).parse(response.data);
        return { text: JSON.stringify(source, null, 2), data: { source } };
      },
    }),
    defineCommand({
      name: "source_attach",
      description: "Upload a local evidence file to a source only with explicit confirmation.",
      schema: {
        source_id: sourceIdSchema,
        file: z.string().min(1).describe("Absolute path of the evidence file"),
        confirm: z.boolean().default(false),
        validate_only: validateOnly,
      },
      output: out.sourceAttach,
      readOnly: false,
      example: { source_id: "00000000-0000-4000-8000-000000000001", file: "/path/evidence.pdf", validate_only: true },
      run: async (input) => {
        const bytes = await readBytes(input.file);
        if (input.validate_only) return { text: "File read; no attachment was uploaded.", data: { written: false } };
        if (!input.confirm) throw new EditorClientError("validation", "Uploading an attachment requires --confirm.", "confirmation_required");
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(bytes)]), basename(input.file));
        const response = await api.post<unknown>(`/basicInfo/source/manage/${encodeURIComponent(input.source_id)}/attachment/upload`, form);
        const attachment = z.object({ id: z.string().min(1) }).passthrough().parse(response.data);
        return { text: `Attachment uploaded to source ${input.source_id}.`, data: { written: true, attachment } };
      },
    }),
    defineCommand({
      name: "persons_search",
      description: "Search person contacts by name, exact email, or both.",
      schema: { name: optionalText, email: optionalText, ...listShape },
      output: out.persons,
      readOnly: true,
      example: { name: "Example" },
      run: (input) => {
        if (!input.name && !input.email) throw new EditorClientError("validation", "Provide a name or email.", "invalid_arguments");
        return searchPersons(input);
      },
    }),
    defineCommand({
      name: "person_create",
      description: "Create a person contact only with explicit confirmation; then list unselected candidates.",
      schema: {
        name: z.string().trim().min(1).max(50),
        company_name: z.string().trim().min(1).max(50),
        address: z.string().max(255).optional(),
        telephone: z.string().max(11).optional(),
        telefax: z.string().max(811).optional(),
        email: z.string().max(40).optional(),
        confirm: z.boolean().default(false).describe("Explicitly confirm creating a new contact"),
        validate_only: validateOnly,
      },
      output: out.personCreate,
      readOnly: false,
      example: { name: "Example", company_name: "Example company", validate_only: true },
      run: async (input) => {
        if (input.validate_only) return { text: "Input valid; no contact was created.", data: { written: false, candidates: null } };
        if (!input.confirm) throw new EditorClientError("validation", "Creating a contact requires --confirm.", "confirmation_required");
        try {
          const response = await api.post<unknown>("/actors/addOrUp", {
            name: input.name, companyName: input.company_name, address: input.address,
            telephone: input.telephone, telefax: input.telefax, email: input.email,
          });
          if (response.success !== true || (response.code !== "200" && response.code !== 200)) {
            throw new EditorClientError("upstream", "Editor did not provide a confirmed creation receipt.");
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new EditorClientError(error instanceof EditorClientError ? error.kind : "upstream",
            `${message} Creation result is not confirmed. Do not retry; first check persons-search.`,
            error instanceof EditorClientError ? error.code : undefined,
            { ...(error instanceof EditorClientError ? error.data : {}), next: ["tinker persons-search --name <name> --json"] });
        }
        const prefix = "Editor reported creation success without a contact ID. Verify candidates yourself; no contact was selected.";
        try {
          const candidates = await searchPersons({ name: input.name, page_size: 20, all: false });
          return { text: `${prefix}\n${candidates.text}`, data: { written: true, candidates: candidates.data } };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { text: `${prefix}\nCandidate search failed: ${message}. Run persons-search before taking further action.`,
            data: { written: true, candidates: null, search_error: message } };
        }
      },
    }),
    defineCommand({
      name: "datasources_list",
      description: "List workspace datasources, not licensed background versions.",
      schema: { ...listShape },
      output: out.datasources,
      readOnly: true,
      example: { fields: ["id", "name"] },
      run: (input) => listDatasources(input),
    }),
    defineCommand({
      name: "processes_list",
      description: "List workspace processes of one datasource.",
      schema: {
        datasource: datasourceRef,
        keyword: optionalText,
        keywords: z.array(z.string().trim().min(1).max(240)).min(1).optional().describe("Match any keyword in name or reference product"),
        process_id: optionalText,
        scope: z.enum(["mine", "tenant"]).default("mine"),
        ...listShape,
      },
      output: out.processes,
      readOnly: true,
      example: { datasource: "HiQLCD", keyword: "玻璃", where: { calculated: false }, fields: ["id", "name", "status"] },
      run: (input) => listProcesses(input),
    }),
    defineCommand({
      name: "background_locate",
      description: "Verify a background reference without exchanges; if found=false, inspect reason instead of using a candidate.",
      schema: {
        datasource_code: optionalText.unwrap().describe("Editor dataSource or published source.code, not the display name"),
        data_version: z.string({ error: versionHint }).trim().min(1, versionHint).max(240).describe(versionHint),
        process_id: processIdSchema.describe("Original background record ID (upElementId)"),
        process_uuid: processIdSchema.describe("Activity UUID (upElementUuid), not the record ID"),
        system_model: optionalText.unwrap().describe("Original system model code"),
      },
      output: z.discriminatedUnion("found", [
        z.object({ found: z.literal(false), reason: z.string().describe("No verified unique match") }),
        z.object({ found: z.literal(true), datasource_code: z.string(), data_version: z.string(),
          process_id: z.string().describe("Background record ID"), process_uuid: z.string().describe("Activity UUID"),
          system_model: z.string(), reference_flow_id: z.string(), reference_flow_name: z.string().nullable(), reference_unit: z.string() }),
      ]),
      readOnly: true,
      example: { datasource_code: "hiqlcd", data_version: "1.5.0", process_id: "record-id", process_uuid: "activity-uuid", system_model: "CUT_OFF" },
      run: async ({ datasource_code, data_version, process_id, process_uuid, system_model }) => {
        if (/^(null|undefined)$/i.test(data_version)) {
          throw new EditorClientError("validation", `Missing --data-version. ${versionHint}`, "missing_background_version");
        }
        const miss = (reason: string) => ({ text: `No verified background match: ${reason}`, data: { found: false, reason } });
        const locate = async (datasourceCode: string) => object((await api.get<unknown>("/backgroundDbBrowse/upstream/locate", {
          datasourceCode, version: data_version, processId: process_id, processUuid: process_uuid, systemModel: system_model,
        })).data);
        let row = await locate(datasource_code);
        if (row?.found === false && row.reason === "DATASOURCE_NOT_FOUND") {
          const response = await api.get<unknown>("/backgroundDbBrowse/databases", { keyword: datasource_code, page: 1, size: 100 });
          const page = object(response.data);
          const entries = array(page?.records);
          if (integer(page?.total) !== entries.length) return miss("SOURCE_LIST_INCOMPLETE");
          const sources = entries.filter(entry => typeof entry.code === "string" && entry.code.toLowerCase() === datasource_code.toLowerCase());
          if (sources.length > 1) return miss("AMBIGUOUS_DATASOURCE");
          if (!sources.length || sources[0].code === datasource_code) return miss("DATASOURCE_NOT_FOUND");
          datasource_code = string(sources[0].code);
          row = await locate(datasource_code);
        }
        if (row?.found === false && typeof row.reason === "string" && /^[A-Z_]+$/.test(row.reason)) return miss(row.reason);
        if (row?.found !== true || row.datasourceCode !== datasource_code || row.version !== data_version || row.processId !== process_id
            || typeof row.processUuid !== "string" || row.processUuid.toLowerCase() !== process_uuid.toLowerCase()
            || typeof row.systemModel !== "string" || row.systemModel.toUpperCase() !== system_model.toUpperCase()) return miss("REFERENCE_MISMATCH");
        if (typeof row.referenceFlowId !== "string" || !row.referenceFlowId.trim()
            || typeof row.referenceUnit !== "string" || !row.referenceUnit.trim()) return miss("REFERENCE_INCOMPLETE");
        const reference_flow_name = typeof row.referenceFlowName === "string" ? row.referenceFlowName : null;
        return { text: [
            `${datasource_code} ${data_version} ${row.systemModel}`,
            `Record ID: ${process_id}`,
            `Activity UUID: ${row.processUuid}`,
            `Reference flow ID: ${row.referenceFlowId}${reference_flow_name ? ` (${reference_flow_name})` : ""}`,
            `Reference unit: ${row.referenceUnit}`,
          ].join("\n"),
          data: { found: true, datasource_code, data_version, process_id, process_uuid: row.processUuid, system_model: row.systemModel,
            reference_flow_id: row.referenceFlowId, reference_flow_name, reference_unit: row.referenceUnit } };
      },
    }),
    defineCommand({
      name: "process_show",
      description: "Read one or more workspace processes and their exchange tables.",
      schema: { process_id: processIdSchema.optional(), process_ids: z.array(processIdSchema).min(1).optional(),
        quality_options: qualityFlag, full: z.boolean().optional().describe("Return raw basic, management, core and exchange fields") },
      output: out.processRead,
      readOnly: true,
      example: { process_id: "1868123456789012345" },
      run: async ({ process_id, process_ids, full, quality_options }) => {
        checkReadIds(process_id, process_ids, "process");
        if (quality_options) {
          if (!process_id || full) throw new EditorClientError("validation", "Use --quality-options with one --process-id and without --full.");
          return qualityOptions(object(await processSection(process_id, "baseInfo"))?.dataQualityMethodId);
        }
        return process_id ? showProcess(process_id, full ?? true) : batchRead(process_ids!, (id) => showProcess(id, full ?? false));
      },
    }),
    defineCommand({
      name: "flows_search",
      description: "Search flows by name with id, type, category and unit.",
      schema: {
        keyword: optionalText,
        flow_type: z.enum(["ELEMENTARY_FLOW", "PRODUCT_FLOW", "WASTE_FLOW"]),
        category_id: optionalText,
        unit_group_id: optionalText,
        ...listShape,
      },
      output: out.flows,
      readOnly: true,
      example: { keyword: "电力", flow_type: "PRODUCT_FLOW", fields: ["id", "name", "unit"] },
      run: (input) => searchFlows(input),
    }),
    defineCommand({
      name: "flow_properties_list",
      description: "Read a flow's properties, reference property and associated unit group IDs; requires BASIC_FLOW view permission.",
      schema: { flow_id: z.string().trim().min(1).max(200) },
      output: out.flowProperties,
      readOnly: true,
      example: { flow_id: "flow-id" },
      run: (input) => flowProperties(input.flow_id),
    }),
    defineCommand({
      name: "dictionary_search",
      description: "Look up Editor dictionary IDs, locations and industry categories. For location, match a draft's location_id with where.id and all=true. Directory lon/lat do not imply a point site.",
      schema: {
        menu: z.string().regex(/^[a-z][a-z0-9_-]*$/).describe("Dictionary menu code, location, industry-classification or industry"),
        keyword: optionalText,
        classification_id: optionalText.describe("Industry classification ID; required with menu industry"),
        ...listShape,
      },
      output: out.dictionary,
      readOnly: true,
      example: { menu: "technical_level" },
      run: dictionary,
    }),
    defineCommand({
      name: "product_categories_search",
      description: "Search CPC product categories by name or code.",
      schema: { keyword: z.string().trim().min(1).max(120), ...listShape },
      output: out.categories,
      readOnly: true,
      example: { keyword: "玻璃" },
      run: (input) => productCategories(input),
    }),
    defineCommand({
      name: "process_update",
      description: "Patch one writable workspace section (basicInformation, managementInformation or modelingAndValidation) and read back.",
      schema: {
        process_id: processIdSchema,
        patch: workspacePatch,
        validate_only: validateOnly,
      },
      output: out.processUpdate,
      readOnly: false,
      example: { process_id: "1868123456789012345", patch: { descriptionTechnology: "浮法工艺，天然气熔窑" }, validate_only: true },
      verify: (input) => `tinker process-show --process-id ${input.process_id} --json`,
      run: (input) => updateProcess(input.process_id, input.patch, undefined, input.validate_only),
    }),
    defineCommand({
      name: "process_item_update",
      description: "Change one workspace item's val, unitId (requires val), description, flow (requires background), background, dataQuality or backgroundDataQuality (indicator code to score, null clears the group) and read back. Only an actual change returns an approved process to editing; it does not resubmit for review. Set calcExcluded to true with a nonblank calcExcludedReason for a non-product item, or false to clear the reason. Changing upstream selects its reference flow unless you specify a matching flow, including a workspace by-product. No automatic unit conversion.",
      schema: {
        process_id: processIdSchema,
        item_id: z.string().trim().min(1).max(200),
        patch: z.object({ ...itemPatch, description: z.string().max(100_000).optional(), flow: processIdSchema.optional(), background: background.optional(),
          calcExcluded: z.boolean().optional(), calcExcludedReason: z.string().trim().optional() }).strict()
          .refine(p => !p.flow || p.background, "Pass background with flow")
          .refine(p => !p.unitId || p.val !== undefined, "Pass val with unitId")
          .refine((patch) => Object.keys(patch).length > 0, "Provide at least one field"),
        validate_only: validateOnly,
      },
      output: z.union([out.processUpdate, z.object({
        written: z.literal(false), process_id: z.string(), item_id: z.string(), patch: z.record(z.string(), z.unknown()), readback: out.processShow,
      }).describe("Already matched; nothing was written")]),
      readOnly: false,
      example: { process_id: "1868123456789012345", item_id: "1868123456789012399", patch: { calcExcluded: true, calcExcludedReason: "Outside the system boundary" }, validate_only: true },
      verify: (input) => `tinker process-show --process-id ${input.process_id} --json`,
      run: (input) => updateProcess(input.process_id, input.patch, input.item_id, input.validate_only),
    }),
    defineCommand({
      name: "market_options",
      description: "List enabled market plans or, with a plan ID, its locations.",
      schema: { plan_id: processIdSchema.optional() },
      output: z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })) }),
      readOnly: true,
      example: {},
      run: async input => {
        const items = await marketOptions(input.plan_id);
        return { text: items.map(row => `${row.id} ${row.name}`).join("\n"), data: { items } };
      },
    }),
    defineCommand({
      name: "market_expand",
      description: "Preview market expansion. Confirm to save and trial-calculate each successful target. Never repeat expansion to retry calculation.",
      schema: {
        plan_id: processIdSchema, system_model: processIdSchema.describe("Source system model code, e.g. CUT_OFF"),
        process_ids: z.array(processIdSchema).min(1), location_ids: z.array(processIdSchema).min(1),
        confirm: z.boolean().default(false).describe("Save the previewed selection"),
        update_ids: z.array(processIdSchema).default([]).describe("Existing market IDs explicitly approved for overwrite"),
        validate_only: validateOnly,
      },
      output: z.object({ written: z.boolean(), log_id: z.string().optional(), results: z.array(marketRow) }),
      readOnly: false,
      example: { plan_id: "123", system_model: "CUT_OFF", process_ids: ["456"], location_ids: ["789"] },
      run: async input => {
        const planId = input.plan_id;
        if (!(await marketOptions()).some(plan => plan.id === planId)) {
          throw new EditorClientError("validation", "Select an enabled plan from market-options.");
        }
        const locations = await marketOptions(planId);
        const locationIds = [...new Set(input.location_ids)];
        const processIds = [...new Set(input.process_ids)];
        const invalid = locationIds.filter(id => !locations.some(loc => loc.id === id));
        if (invalid.length) throw new EditorClientError("validation", `Locations outside this plan: ${invalid.join(", ")}`);
        const body = { planId, systemModel: input.system_model, locationIds, processIds };
        const preview = array((await api.post<unknown>("/datasetExpansion/getExpansionProcessList", body)).data);
        const results: z.infer<typeof marketRow>[] = [];
        const eligible: string[] = [];
        for (const process_id of processIds) {
          const source = preview.find(p => p.id === process_id);
          const existing = object(source?.existingMarketIds);
          if (source && !existing) throw new EditorClientError("upstream", "Editor did not return market update information. Nothing was saved.");
          if (existing) eligible.push(process_id);
          for (const location_id of locationIds) {
            const ids = z.array(z.string()).parse(existing?.[location_id] ?? []);
            const pair = { process_id, location_id, existing_ids: ids };
            if (!existing) results.push({ ...pair, status: "excluded", message: "Not in preview for this plan and model" });
            else if (ids.length > 1) results.push({ ...pair, status: "ambiguous", message: "Multiple existing markets" });
            else results.push({ ...pair, status: ids.length ? "update" : "create" });
          }
        }
        const render = () => results.map(r => [r.process_id, r.location_id, r.status, r.market_id ?? r.existing_ids.join(","), r.message].join(" ").trim()).join("\n");
        if (!input.confirm || input.validate_only || !eligible.length) return { text: `Preview only\n${render()}`, data: { written: false, results } };
        const confirmedMarketIds = results.filter(r => r.status === "update").flatMap(r => r.existing_ids);
        if (confirmedMarketIds.some(id => !input.update_ids.includes(id)) || input.update_ids.some(id => !confirmedMarketIds.includes(id))) {
          throw new EditorClientError("validation", "Preview again and specify the exact existing market IDs to overwrite with --update-ids.");
        }
        const receipt = await api.post<JsonObject>("/datasetExpansion/saveExpansion", { ...body, processIds: eligible, confirmedMarketIds }, { timeoutMs: 180_000 });
        const details = array(receipt.data?.details);
        for (const row of results) {
          if (row.status !== "create" && row.status !== "update") continue;
          const matches = details.filter(d => d.processId === row.process_id && d.locationId === row.location_id);
          const detail = matches[0];
          if (matches.length === 1 && detail.isSuccess === false) {
            row.status = "failed";
            row.message = string(detail.message) || "Expansion failed";
            continue;
          }
          const target = string(detail?.subProcessId);
          if (matches.length !== 1 || detail.isSuccess !== true || !target || details.filter(d => d.subProcessId === target).length !== 1) {
            row.status = "unknown";
            row.message = "No unique successful receipt; inspect the expansion log before retrying";
            continue;
          }
          row.market_id = target;
          try {
            const calculation = await trialCalculate(target, false);
            row.status = "calculated";
            row.message = string(calculation.data.check_warning) || undefined;
          } catch (error) {
            row.status = error instanceof EditorClientError && error.code === "calculation_readback_pending" ? "pending" : "calculation_failed";
            row.message = error instanceof Error ? error.message : String(error);
          }
        }
        return { text: render(), data: { written: true, log_id: string(receipt.data?.id), results } };
      },
    }),
    defineCommand({
      name: "process_trial_calculate",
      description: "Check before trial calculation, validation or reuse. Blocking issues stop calculation; warnings appear in check_warning.",
      schema: { process_id: processIdSchema, validate_only: validateOnly },
      output: out.trialCalculate,
      readOnly: false,
      example: { process_id: "1868123456789012345" },
      verify: (input) => `tinker process-show --process-id ${input.process_id} --json`,
      run: (input) => trialCalculate(input.process_id, input.validate_only),
    }),
    defineCommand({
      name: "process_submit_review",
      description: "Submit one calculated workspace process for review and confirm its state.",
      schema: { process_id: processIdSchema, validate_only: validateOnly },
      output: out.submitReview,
      readOnly: false,
      example: { process_id: "1868123456789012345" },
      verify: (input) => `tinker process-show --process-id ${input.process_id} --json`,
      run: (input) => submitReview(input.process_id, input.validate_only),
    }),
    defineCommand({
      name: "drafts_list",
      description: "List the signed-in account's drafts with version, workspace link and item counts.",
      schema: {
        datasource: datasourceRef.optional(),
        keyword: optionalText,
        process_id: optionalText,
        ...listShape,
      },
      output: out.draftsList,
      readOnly: true,
      example: { keyword: "测试", fields: ["id", "name", "snapshot_version", "process_id"] },
      run: (input) => listDrafts(input),
    }),
    defineCommand({
      name: "draft_show",
      description: "Read one or more drafts, with optional snapshot field selection.",
      schema: { draft_id: draftIdSchema.optional(), draft_ids: z.array(draftIdSchema).min(1).optional(),
        quality_options: qualityFlag, fields: z.array(z.string().trim().min(1)).min(1).optional().describe("Dotted snapshot paths; numeric segments select array elements"),
        out_file: z.string().trim().min(1).max(4_096).optional().describe("Absolute output path for a single draft") },
      output: out.draftShow,
      readOnly: true,
      example: { draft_id: "3f2c8a1e-5b7d-4c11-9e0a-2d4b6f8a1c3e" },
      run: async ({ draft_id, draft_ids, out_file, fields, quality_options }) => {
        checkReadIds(draft_id, draft_ids, "draft");
        if (quality_options) {
          if (!draft_id || out_file || fields) throw new EditorClientError("validation", "Use --quality-options with one --draft-id and without --out-file or --fields.");
          const draft = await findDraft(draft_id);
          return qualityOptions(object(object(draft.data)?.basicInformation)?.dataQualityMethodId);
        }
        if (draft_id) return showDraft(draft_id, out_file, fields);
        if (out_file) throw new EditorClientError("validation", "Use --out-file with a single --draft-id.", "invalid_arguments");
        return batchRead(draft_ids!, (id) => showDraft(id, undefined, fields));
      },
    }),
    defineCommand({
      name: "draft_upr_convert",
      description: "Convert a UPR workbook offline to process-document JSON. Review unmapped cells before validation.",
      schema: { file: z.string().trim().min(1), datasource: datasourceRef, out_file: documentFile },
      output: documentOutput,
      readOnly: false,
      example: { file: "/abs/path/upr.xlsx", datasource: "HiQLCD", out_file: "/abs/path/process.json" },
      run: async ({ file, datasource, out_file }) => outputDocument(out_file, await convertWorkbook(await readBytes(file), datasource)),
    }),
    defineCommand({
      name: "draft_export",
      description: "Export a draft to process-document JSON and list unrepresented snapshot fields.",
      schema: { draft_id: draftIdSchema, out_file: documentFile },
      output: documentOutput,
      readOnly: false,
      example: { draft_id: "1868123456789012345", out_file: "/abs/path/process.json" },
      run: async ({ draft_id, out_file }) => {
        const record = await findDraft(draft_id);
        const data = object(record.data);
        return outputDocument(out_file, exportDocument(object(record.metadata) ?? {}, object(data?.basicInformation) ?? {},
          object(data?.modelingAndValidation) ?? {}, object(data?.managementInformation) ?? {},
          array(data?.uprProcessData).map(group => object(group.processCore) ?? {}), draftItems(data)));
      },
    }),
    defineCommand({
      name: "process_export",
      description: "Export a workspace process to process-document JSON and list unrepresented fields.",
      schema: { process_id: processIdSchema, out_file: documentFile },
      output: documentOutput,
      readOnly: false,
      example: { process_id: "1868123456789012345", out_file: "/abs/path/process.json" },
      run: async ({ process_id, out_file }) => {
        const { data } = await showProcess(process_id);
        const result = exportDocument({}, object(data.base_info) ?? {}, {}, object(data.management_info) ?? {}, array(data.cores), array(data.items));
        result.unmapped.push({ pointer: "/modeling", reason: "Workspace details do not return modeling and validation" });
        return outputDocument(out_file, result);
      },
    }),
    defineCommand({
      name: "draft_upr_check",
      description: "Check XLSX structure and Editor submit rules without writing.",
      schema: { file: z.string().trim().min(1).max(4096).describe("Absolute path to XLSX"), datasource: datasourceRef },
      output: out.uprCheck,
      readOnly: true,
      example: { file: "/abs/path/upr.xlsx", datasource: "HiQLCD" },
      run: (input) => checkUpr(input.file, input.datasource),
    }),
    defineCommand({
      name: "draft_upr_import",
      description: "Import an XLSX as a new personal draft. This writes a draft and may create related resources.",
      schema: { file: z.string().trim().min(1).max(4096).describe("Absolute path to XLSX"), datasource: datasourceRef },
      output: out.uprImport,
      readOnly: false,
      example: { file: "/abs/path/upr.xlsx", datasource: "HiQLCD" },
      run: (input) => importUpr(input.file, input.datasource),
    }),
    defineCommand({
      name: "draft_upr_receipt",
      description: "Read the current editor's workbook import receipt by request ID without retrying the import.",
      schema: { request_id: z.uuid() },
      output: out.uprReceipt,
      readOnly: true,
      example: { request_id: "3f2c8a1e-5b7d-4c11-9e0a-2d4b6f8a1c3e" },
      run: async ({ request_id }) => {
        const { data } = await api.get<unknown>("/processDraft/receipt", { requestId: request_id });
        const parsed = z.object({ draftId: z.string(), status: z.string(), lastSubmitTime: z.string().nullish() }).nullish().safeParse(data);
        if (!parsed.success) throw new EditorClientError("upstream", "Editor returned an invalid import receipt.", "draft_receipt_contract_mismatch");
        const row = parsed.data;
        const receipt = row ? { draft_id: row.draftId, status: row.status, last_submit_time: row.lastSubmitTime ?? null } : null;
        return { text: receipt ? `${receipt.draft_id} ${receipt.status}` : "No draft is currently visible for this request.",
          data: { request_id, receipt } };
      },
    }),
    defineCommand({
      name: "review_history",
      description: "Read visible approval status and submission time by workspace process ID.",
      schema: { process_id: draftIdSchema },
      output: out.reviewHistory,
      readOnly: true,
      example: { process_id: "1868123456789012345" },
      run: async ({ process_id }) => {
        const { data } = await api.post<unknown>("/approval/reviewHistory", { processId: process_id });
        const parsed = z.array(z.object({ id: z.string(), approvalStatus: z.string().nullable(), startTime: z.string().nullable() })).safeParse(data);
        if (!parsed.success) throw new EditorClientError("upstream", "Editor returned invalid approval history.", "review_history_contract_mismatch");
        const items = parsed.data.map((row) => ({ application_id: row.id, approval_status: row.approvalStatus,
          approval_submitted_at: row.startTime }));
        return { text: items.map((item) => JSON.stringify(item)).join("\n") || "No visible applications.", data: { items } };
      },
    }),
    defineCommand({
      name: "review_status",
      description: "Read approval status, current round, my formal submission this round (null if unassigned), and completed/required responsibilities by application ID from review-history.",
      schema: { application_id: draftIdSchema },
      output: out.reviewStatus,
      readOnly: true,
      example: { application_id: "1868123456789012345" },
      run: async ({ application_id }) => {
        const { data } = await api.get<unknown>("/approval/reviewStatus", { applicationId: application_id });
        const parsed = z.object({
          applicationId: z.literal(application_id), approvalStatus: z.string().trim().min(1), currentRound: z.number().int().positive(),
          submittedByMe: z.boolean().nullable(), requiredResponsibilities: z.number().int().nonnegative(),
          completedResponsibilities: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative()),
        }).safeParse(data);
        if (!parsed.success) throw new EditorClientError("upstream", "Editor returned invalid approval status.", "review_status_contract_mismatch");
        const row = parsed.data;
        const status = { application_id, approval_status: row.approvalStatus, current_round: row.currentRound,
          submitted_by_me: row.submittedByMe, required_responsibilities: row.requiredResponsibilities,
          completed_responsibilities: row.completedResponsibilities };
        return { text: JSON.stringify(status), data: status };
      },
    }),
    defineCommand({
      name: "draft_create",
      description: "Create one draft from a process document or an olca-schema Process. Upload evidence with source-attach and set source_id on each exchange. The Editor resolves datasource, location, unit, data item and dictionary names and reports every problem at once; missing data items and the reference flow are created, the draft is saved and each exchange is read back. The workspace is not changed.",
      schema: {
        file: z.string().trim().min(1).max(4_096).optional(),
        document: z.record(z.string(), z.unknown()).optional(),
        request_id: z.string().trim().min(1).max(128).optional(),
        validate_only: validateOnly,
      },
      described: {
        file: z.string().trim().min(1).max(4_096).optional()
          .describe("Absolute path of a JSON file holding the process document or an olca-schema Process"),
        document: z.union([processDocumentSchema, olcaProcessShape]).optional()
          .describe("The document itself, instead of file; the CLI also reads it from --stdin"),
        request_id: z.string().trim().min(1).max(128).optional()
          .describe("Idempotency key; defaults to a hash of the document. Repeating it returns the draft it created"),
        validate_only: validateOnly,
      },
      output: out.draftCreate,
      readOnly: false,
      example: { file: "/abs/path/process.json", validate_only: true },
      verify: (input) => input.request_id
        ? `tinker draft-create --file <same file> --request-id ${input.request_id} --json`
        : "tinker drafts-list --keyword <process name> --json",
      run: (input) => createDraft(input),
    }),
    defineCommand({
      name: "draft_save",
      description: "Save a draft patch. For item_background pass snapshot_version, zero-based group_index and item_index, and val, unitId (requires val), background, dataQuality or backgroundDataQuality (indicator code to score, null clears the group).",
      schema: {
        draft_id: draftIdSchema,
        snapshot_version: snapshotVersion,
        patch: z.object({
          ...draftSections,
          uprProcessData: z.array(draftSection).optional(),
          item_background: z.object({ group_index: z.number().int().nonnegative(), item_index: z.number().int().nonnegative(), ...itemPatch, background: background.optional() }).strict()
            .refine(p => !p.unitId || p.val !== undefined, "Pass val with unitId")
            .refine(p => Object.keys(p).length > 2, "Pass val, background or quality scores").optional(),
        }).strict().refine(p => !p.item_background || Object.keys(p).length === 1, "Send item_background separately")
          .refine((patch) => Object.keys(patch).length > 0, "Provide at least one section").optional(),
        set: z.array(z.string().min(1)).min(1).optional().describe("Repeat section.field=value for scalar fields, instead of patch"),
        validate_only: validateOnly,
      },
      output: out.draftSave,
      readOnly: false,
      example: { draft_id: "3f2c8a1e-5b7d-4c11-9e0a-2d4b6f8a1c3e", snapshot_version: 1, patch: { basicInformation: { descriptionGeneral: "更新说明" } } },
      verify: (input) => `tinker draft-show --draft-id ${input.draft_id} --json`,
      run: ({ draft_id, patch, set, snapshot_version, validate_only }) => {
        if (Boolean(patch) === Boolean(set)) throw new EditorClientError("validation", "Provide --patch or --set.", "invalid_arguments");
        return saveDraft(draft_id, patch ?? scalarSections(scalarPatch(set!)), snapshot_version, validate_only);
      },
    }),
    defineCommand({
      name: "draft_submit",
      description: "Run the Editor's submit validation on the draft, then write it to the workspace, creating or updating its process; returns process_id.",
      schema: { draft_id: draftIdSchema, snapshot_version: snapshotVersion, validate_only: validateOnly },
      output: out.draftSubmit,
      readOnly: false,
      example: { draft_id: "3f2c8a1e-5b7d-4c11-9e0a-2d4b6f8a1c3e", validate_only: true },
      verify: (input) => `tinker draft-show --draft-id ${input.draft_id} --json`,
      run: (input) => submitDraft(input.draft_id, input.snapshot_version, input.validate_only),
    }),
    defineCommand({
      name: "draft_delete",
      description: "Delete one of the signed-in account's drafts and confirm it is gone; a linked workspace process is kept.",
      schema: { draft_id: draftIdSchema, validate_only: validateOnly },
      output: out.draftDelete,
      readOnly: false,
      example: { draft_id: "3f2c8a1e-5b7d-4c11-9e0a-2d4b6f8a1c3e" },
      verify: (input) => `tinker draft-show --draft-id ${input.draft_id} --json`,
      run: (input) => deleteDraft(input.draft_id, input.validate_only),
    }),
  ];
  return defs;
}

const unavailable: BoundApi = {
  transport: undefined as unknown as EditorTransport,
  options: undefined,
  identity: () => { throw new EditorClientError("config", "No transport bound."); },
  get: () => { throw new EditorClientError("config", "No transport bound."); },
  post: () => { throw new EditorClientError("config", "No transport bound."); },
};

/** Static command contracts (names / schemas / readOnly); no transport needed. */
const STATIC_DEFS: readonly CommandDef[] = buildOperations(unavailable);

export interface CommandContract {
  name: string;
  description: string;
  inputSchema: JsonObject;
  outputSchema: JsonObject;
  readOnly: boolean;
  example: JsonObject;
}

function jsonSchema(schema: z.ZodType, io: "input" | "output"): JsonObject {
  return z.toJSONSchema(schema, { target: "draft-7", io, unrepresentable: "any" }) as JsonObject;
}

export function commandCatalog(): CommandContract[] {
  return STATIC_DEFS.map((command) => ({
    name: command.name,
    description: command.description,
    inputSchema: jsonSchema(command.described, "input"),
    outputSchema: jsonSchema(z.object({ ok: z.literal(true), command: z.literal(command.name), text: z.string(), data: command.output }), "output"),
    readOnly: command.readOnly,
    example: command.example,
  }));
}

export function errorSchema(): JsonObject {
  return jsonSchema(errorEnvelope, "output");
}

export const COMMAND_NAMES: readonly string[] = STATIC_DEFS.map((command) => command.name);

export interface EditorOperations {
  /** Validate `input` against the command's schema and run it on this transport. */
  execute(name: string, rawInput: unknown, options?: RequestOptions): Promise<CommandResult>;
  catalog(): CommandContract[];
}

export function createEditorOperations(transport: EditorTransport): EditorOperations {
  return {
    catalog: commandCatalog,
    async execute(name, rawInput, options) {
      const contract = STATIC_DEFS.find((command) => command.name === name);
      if (!contract) {
        throw new EditorClientError("validation", `Unknown Editor command '${name}'.`, "unknown_command",
          { issues: [{ pointer: "", message: `No command '${name}'`, allowed: [...COMMAND_NAMES] }], next: ["tinker list --json"] });
      }
      const describe = `tinker describe ${name.replace(/_/g, "-")} --json`;
      const parsed = contract.parser.safeParse(rawInput, { error: requiredMessage });
      if (!parsed.success) {
        const issues = issuesFromZod(parsed.error.issues);
        const details = issues.map((issue) => `${issue.pointer}: ${issue.message}${issue.allowed ? ` (allowed: ${issue.allowed.join(", ")})` : ""}`).join("; ");
        throw new EditorClientError("validation", `Invalid arguments for '${name}': ${details}`, "invalid_arguments", { issues, next: [describe] });
      }
      const bound = buildOperations(bindApi(transport, options)).find((command) => command.name === name)!;
      try {
        return await bound.run(parsed.data, options);
      } catch (error) {
        if (!(error instanceof EditorClientError)) throw error;
        const next = error.data?.next ?? (error.kind === "config" ? ["tinker doctor --json", "tinker login"]
          : error.kind === "validation" ? [describe]
            : bound.verify ? [bound.verify(parsed.data)] : []);
        throw new EditorClientError(error.kind, error.message, error.code ?? `${error.kind}_error`, { ...error.data, next }, error.httpStatus);
      }
    },
  };
}
