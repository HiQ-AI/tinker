/**
 * Agent-oriented Editor domain operations built from native API calls.
 *
 * Everything here is bound to ONE EditorTransport (one credential / identity):
 * `createEditorOperations(transport)` returns the operations plus the
 * validated `execute(name, input)` entry the CLI, the MCP adapter and the
 * programmatic API (`./api`) all share. The static catalog (names, schemas,
 * readOnly flags) needs no transport.
 */

import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { EditorTransport, NativeEnvelope, QueryParams, RequestOptions } from "./apiClient.js";
import { ensureDataItems, inspectDataItems } from "./dataItems.js";
import { readBytes, requireAbsolute } from "./files.js";
import { EditorClientError } from "./types.js";
import { buildDraftWorkbook, templateLocationCodes } from "./draftWorkbook.js";
import { isOlcaProcess, mapOlcaProcess } from "./olcaProcess.js";
import { issuesFromZod, processDocumentSchema, processName as documentProcessName, requiredMessage, validateProcessDocument,
  type DocumentIssue, type ProcessDocument } from "./processDocument.js";

const MIDDLE_FLOW_CATEGORY_UUID = "f4d1d8ab-e974-46a3-aa49-387029c473b";

type JsonObject = Record<string, unknown>;

interface ReferenceProduct {
  referenceProduct: string;
  referenceUnit: string;
}

export interface CommandResult {
  text: string;
  data: JsonObject;
}

export interface CommandDef {
  name: string;
  description: string;
  schema: z.ZodRawShape;
  parser: z.ZodObject;
  described: z.ZodObject;
  output: z.ZodType;
  readOnly: boolean;
  run: (input: Record<string, unknown>, options?: RequestOptions) => Promise<CommandResult>;
}

function defineCommand<T extends z.ZodRawShape>(definition: {
  name: string;
  description: string;
  schema: T;
  described?: z.ZodRawShape;
  output: z.ZodType;
  readOnly: boolean;
  run: (input: z.infer<z.ZodObject<T>>, options?: RequestOptions) => Promise<CommandResult>;
}): CommandDef {
  const parser = z.object(definition.schema).strict();
  return {
    ...definition,
    parser,
    described: definition.described ? z.object(definition.described).strict() : parser,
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
  const result = Number(value);
  return Number.isSafeInteger(result) ? result : undefined;
}

const olcaProcessShape = z.object({
  "@type": z.literal("Process"),
  name: z.string(),
  exchanges: z.array(z.record(z.string(), z.unknown())),
}).passthrough().describe("openLCA JSON-LD Process (olca-schema 2); mapped fields and the fields it cannot map are reported");

function outputSchemas() {
  const text = z.string();
  const nullableText = z.string().nullable();
  const count = z.number().int();
  const anyObject = z.record(z.string(), z.unknown());
  const datasource = z.object({ id: text, name: text });
  const processRow = z.object({
    id: text, uuid: nullableText, name: text, reference_product: nullableText, location: nullableText,
    status: nullableText, status_code: nullableText, calculated: z.boolean(), approval_status: z.unknown(),
    editor_id: nullableText, editor: nullableText, changed_at: z.unknown(),
  });
  const processShow = z.object({
    process: processRow, base_info: anyObject, management_info: z.unknown(), cores: z.array(anyObject),
    items: z.array(anyObject), counts: z.object({ cores: count, items: count }), calculated: z.boolean(), submitted: z.boolean(),
  });
  const draft = z.object({
    id: text, name: nullableText, process_id: nullableText, datasource_id: nullableText, reference_product: nullableText,
    location_id: nullableText, system_model: nullableText, editor_id: nullableText, editor: nullableText,
    snapshot_version: count.nullable(), last_operation: nullableText, saved_at: z.unknown(),
    submitted_snapshot_version: count.nullable(), last_submit_time: z.unknown(),
    can_submit_to_workspace: z.boolean().nullable(), submit_blocked_reason: nullableText,
    counts: z.object({ cores: count, items: count, items_without_data_item: count }),
  });
  const issue = z.object({ pointer: text, message: text, allowed: z.array(text).optional() });
  const dataItem = z.object({ id: nullableText, name: text, exists: z.boolean() });
  const conversion = {
    source_format: z.enum(["hiq-editor process document", "olca-schema Process"]),
    unmapped: z.array(issue).optional().describe("olca-schema fields that have no Editor counterpart"),
  };
  return {
    datasources: z.object({
      account: z.object({ user_id: text, user_name: text, tenant_id: text }),
      datasources: z.array(z.object({ id: text, name: text, description: nullableText, code: nullableText })),
    }),
    processes: z.object({
      datasource, total: count, page: count, page_size: count, total_pages: count, processes: z.array(processRow),
    }),
    processShow,
    flows: z.object({
      total: count,
      flows: z.array(z.object({
        id: text, name: text, type: text, category_id: nullableText, category: nullableText, unit_id: nullableText,
        unit: nullableText, reference_flow_property_id: nullableText, synonyms: nullableText, cas: nullableText,
      })),
    }),
    categories: z.object({ categories: z.array(z.object({ id: text, code: text, name: text, parent_id: nullableText })) }),
    processUpdate: z.object({ process_id: text, item_id: text.optional(), updated: z.literal(true), patch: anyObject, readback: processShow }),
    trialCalculate: z.object({
      process_id: text, process_name: text.optional(), calculated: z.literal(true), reused: z.literal(true).optional(), readback: processShow.optional(),
    }),
    submitReview: z.object({
      process_id: text, process_name: text.optional(), submitted: z.literal(true), reused: z.literal(true).optional(), readback: processShow.optional(),
    }),
    draftsList: z.object({
      datasource: datasource.optional(), total: count, page: count, page_size: count, total_pages: count, drafts: z.array(draft),
    }),
    draftShow: z.object({ draft, out_file: text.optional(), data: anyObject.nullable().optional() }),
    draftCreate: z.discriminatedUnion("written", [
      z.object({
        written: z.literal(false), ...conversion, process_name: text, datasource,
        reference_flow_id: nullableText, data_items: z.array(dataItem), data_items_missing: z.array(text), exchanges: count,
        document: anyObject.optional().describe("The process document mapped from an olca-schema Process"),
      }),
      z.object({
        written: z.literal(true), ...conversion, draft_id: text, snapshot_version: count.nullable(), draft, process_name: text, datasource,
        reference_flow_id: text, reference_flow_created: z.boolean(), data_items_created: z.array(text),
        readback: z.object({
          all_match: z.boolean(), matched: count, extra_rows: count,
          rows: z.array(z.object({
            index: count, data_item: text, category: text, value: z.number(), unit: text,
            draft: z.object({ data_item: nullableText, element_id: nullableText, value: z.unknown(), unit: nullableText, category_id: nullableText }).nullable(),
            matches: z.boolean(), differences: z.array(text),
          })),
        }),
      }),
    ]),
    draftSave: z.object({ draft, draft_id: text, snapshot_version: count.nullable(), saved_sections: z.array(text) }),
    draftSubmit: z.object({
      draft, draft_id: text, process_id: text, process_created: z.boolean(), snapshot_version: count.nullable(),
      submitted_snapshot_version: count.nullable(),
    }),
    draftDelete: z.object({ draft_id: text, name: nullableText, deleted: z.literal(true), workspace_process_id: nullableText }),
  };
}

const errorEnvelope = z.object({
  ok: z.literal(false),
  kind: z.enum(["config", "validation", "upstream", "transport", "unknown"]),
  code: z.string().nullable(),
  message: z.string(),
  data: z.object({
    issues: z.array(z.object({ pointer: z.string(), message: z.string(), allowed: z.array(z.string()).optional() })).optional()
      .describe("Every input problem at once; pointer is a JSON Pointer into the command input or the process document"),
  }).passthrough().optional(),
});

/** Transport + per-call request options, as seen by the operation bodies. */
interface BoundApi {
  transport: EditorTransport;
  options: RequestOptions | undefined;
  identity(): ReturnType<EditorTransport["identity"]>;
  get<T>(path: string, params?: QueryParams): Promise<NativeEnvelope<T>>;
  post<T>(path: string, body: unknown, extra?: { timeoutMs?: number }): Promise<NativeEnvelope<T>>;
  postMultipart<T>(path: string, form: FormData, params?: QueryParams): Promise<NativeEnvelope<T>>;
}

function bindApi(transport: EditorTransport, options: RequestOptions | undefined): BoundApi {
  return {
    transport,
    options,
    identity: () => transport.identity(options),
    get: (path, params) => transport.get(path, params, options),
    post: (path, body, extra) => transport.post(path, body, { ...options, ...(extra?.timeoutMs ? { timeoutMs: extra.timeoutMs } : {}) }),
    postMultipart: (path, form, params) => transport.postMultipart(path, form, params, options),
  };
}

/** The operations, bound to one transport (and, optionally, one call's signal / timeout). */
function buildOperations(api: BoundApi): CommandDef[] {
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
      throw new EditorClientError(
        matches.length === 0 ? "validation" : "upstream",
        matches.length === 0
          ? `Datasource '${value}' is not available to the current account.`
          : `Datasource '${value}' is ambiguous. Pass its id.`,
      );
    }
    const row = matches[0]!;
    return { id: string(row.id), name: string(row.name), raw: row };
  }

  async function listDatasources(): Promise<CommandResult> {
    const identity = await api.identity();
    const rows = await datasourceRows();
    const datasources = rows.map((row) => ({
      id: string(row.id),
      name: string(row.name),
      description: string(row.description) || null,
      code: string(row.code) || null,
    })).filter((row) => row.id && row.name);
    return {
      text: datasources.length
        ? datasources.map((row) => `[${row.id}] ${row.name}${row.description ? ` — ${row.description}` : ""}`).join("\n")
        : "No datasources are available to the current account.",
      data: {
        account: { user_id: identity.userId, user_name: identity.userName, tenant_id: identity.tenantId },
        datasources,
      },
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
      ...(input.keyword ? { queryKeyWord: input.keyword, processName: input.keyword } : {}),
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

  async function listProcesses(input: ProcessListInput): Promise<CommandResult> {
    const result = await processRows(input);
    const processes = result.rows.map(normalizeProcess).filter((row) => row.id && row.name);
    return {
      text: processes.length
        ? processes.map((row) => `[${String(row.id)}] ${String(row.name)} | ${String(row.status ?? "-")} | calculated=${String(row.calculated)}`).join("\n")
        : "No processes matched the query.",
      data: {
        datasource: result.datasource,
        total: result.total,
        page: result.page,
        page_size: result.pageSize,
        total_pages: result.totalPages,
        processes,
      },
    };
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

  async function showProcess(processId: string): Promise<CommandResult> {
    const [baseInfo, managerInfo, processData] = await Promise.all([
      processSection(processId, "baseInfo"),
      processSection(processId, "managerInfo"),
      processSection(processId, "processData"),
    ]);
    const base = object(baseInfo);
    if (!base || !string(base.id)) {
      throw new EditorClientError("validation", `Process '${processId}' was not found or is not visible.`);
    }
    const cores = array(processData);
    const cardResponses = await Promise.all(cores.map((core) => api.post<unknown>(
      "/process/getProcessDataCardsByCore",
      { core: string(core.id), scene: 0, page: 1, size: 500 },
    )));
    const items = cardResponses.flatMap((response) => {
      const groups = object(response.data);
      if (!groups) return [];
      return Object.entries(groups).flatMap(([group, page]) => {
        const pageObject = object(page);
        const records = array(pageObject?.records ?? pageObject?.list ?? pageObject?.data);
        return records.map((row) => ({ ...row, group }));
      });
    });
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

  async function searchFlows(input: {
    keyword?: string;
    flow_type?: "ELEMENTARY_FLOW" | "PRODUCT_FLOW" | "WASTE_FLOW";
    category_id?: string;
    unit_group_id?: string;
    limit: number;
  }): Promise<CommandResult> {
    const nativeType = input.flow_type === "ELEMENTARY_FLOW" ? "1" : input.flow_type ? "2" : undefined;
    const response = await api.post<unknown>("/basicInfo/flow/choose/list", {
      name: input.keyword ?? "",
      flowType: nativeType ?? "2",
      categoryId: input.category_id,
      unitGroupId: input.unit_group_id,
      page: 1,
      size: input.limit,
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
    return {
      text: flows.length ? flows.map((row) => `[${row.id}] ${row.name} | ${row.type} | ${row.unit ?? "-"}`).join("\n") : "No flows matched the query.",
      data: { total: integer(response.total) ?? flows.length, flows },
    };
  }

  async function productCategories(keyword: string, limit: number): Promise<CommandResult> {
    const numeric = /^\d{1,5}$/u.test(keyword);
    const response = await api.post<unknown>("/categories/getCategoryByCode", {
      uuid: MIDDLE_FLOW_CATEGORY_UUID,
      ...(numeric ? { cpcCode: keyword } : { keyword }),
      pageNo: 1,
      pageSize: limit,
    });
    const summaries = array(response.data).slice(0, limit);
    const details = await Promise.all(summaries.map((row) => api.get<unknown>(`/categories/detail/${encodeURIComponent(string(row.id))}`)));
    const categories = details.map((item) => object(item.data)).filter((row): row is JsonObject => Boolean(row)).map((row) => ({
      id: string(row.id),
      code: string(row.categoryCode ?? row.cpcCode),
      name: string(row.name),
      parent_id: string(row.parentCategoryId ?? row.pid) || null,
    })).filter((row) => /^\d{1,5}$/u.test(row.code) && row.name);
    return {
      text: categories.length ? categories.map((row) => `[${row.code}] ${row.name}`).join("\n") : "No product categories matched the query.",
      data: { categories },
    };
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
    const found = await searchFlows({
      keyword: reference.referenceProduct,
      flow_type: "PRODUCT_FLOW",
      limit: 100,
    });
    const exact = array(found.data.flows).filter((row) => string(row.name) === reference.referenceProduct);
    if (exact.length > 1) {
      throw new EditorClientError("upstream", `Multiple PRODUCT_FLOW rows have the exact name '${reference.referenceProduct}'.`);
    }
    return exact[0];
  }

  async function ensureReferenceProduct(
    reference: ReferenceProduct,
    categoryCode: string,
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
      description: "Created by hiq-editor draft-create.",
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
    categoryCode: string,
  ): Promise<{ existing?: JsonObject; category?: JsonObject; property?: JsonObject }> {
    const existing = await findReferenceProduct(reference);
    if (existing) {
      await assertCompatibleReferenceFlow(existing, reference);
      return { existing };
    }
    const categoryResult = await productCategories(categoryCode, 50);
    const categories = array(categoryResult.data.categories).filter((row) => string(row.code) === categoryCode);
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
      issues.push({ pointer, message: error.message });
      return undefined;
    }
  }

  async function knownUnits(units: readonly string[]): Promise<Set<string>> {
    const found = await Promise.all(units.map(async (unit) => {
      const response = await api.post<unknown>("/unit/getPage", { name: unit, page: 1, size: 100 });
      return array(response.data).some((row) => string(row.name) === unit) ? unit : undefined;
    }));
    return new Set(found.filter((unit): unit is string => Boolean(unit)));
  }

  async function checkDocument(input: DraftCreateInput) {
    const raw = await documentInput(input);
    const olca = isOlcaProcess(raw);
    const mapped = olca ? mapOlcaProcess(raw) : undefined;
    const candidate = mapped ? mapped.document : raw;
    const unmapped = mapped?.unmapped ?? [];
    const sourceFormat = olca ? "olca-schema Process" : "hiq-editor process document";
    const conversion = olca ? { document: candidate, unmapped } : {};
    const checked = validateProcessDocument(candidate, await templateLocationCodes());
    if (!checked.document) throw invalidDocument(checked.issues, { source_format: sourceFormat, ...conversion });
    const document: ProcessDocument = checked.document;
    const referenceUnit = document.exchanges.find((row) => row.category === "产品" && row.data_item === document.basic.reference_product)!.unit;
    const reference: ReferenceProduct = { referenceProduct: document.basic.reference_product, referenceUnit };
    const names = [...new Set(document.exchanges.map((row) => row.data_item))];
    const units = [...new Set(document.exchanges.map((row) => row.unit))];
    const issues: DocumentIssue[] = [];
    const [datasource, dataItems, referencePlan, unitsFound] = await Promise.all([
      settle(issues, "/datasource", resolveDatasource(document.datasource)),
      settle(issues, "/exchanges", inspectDataItems(api.transport, names, api.options)),
      settle(issues, "/basic/reference_product", referenceProductPlan(reference, document.product_category_code)),
      knownUnits(units),
    ]);
    document.exchanges.forEach((row, index) => {
      if (!unitsFound.has(row.unit)) issues.push({ pointer: `/exchanges/${index}/unit`, message: `Unit '${row.unit}' is not in the Editor unit table` });
    });
    if (issues.length) throw invalidDocument(issues, { source_format: sourceFormat, ...conversion });
    return { document, reference, sourceFormat, olca, unmapped, conversion, datasource: datasource!, dataItems: dataItems!, referencePlan: referencePlan! };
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
      }
      return {
        index,
        data_item: input.data_item,
        category: input.category,
        value: input.value,
        unit: input.unit,
        draft: draft ? {
          data_item: string(draft.materialName) || null,
          element_id: string(draft.elementId) || null,
          value: draft.val ?? null,
          unit: string(draft.unitName) || null,
          category_id: string(draft.categoryId) || null,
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
    const { document, reference, sourceFormat, olca, unmapped, conversion, datasource, dataItems, referencePlan } = await checkDocument(input);
    const name = documentProcessName(document.basic);
    const missing = dataItems.filter((item) => !item.exists);
    const referenceFlowId = referencePlan.existing ? string(referencePlan.existing.id) : null;
    if (input.validate_only) {
      return {
        text: [
          "Process document is valid; nothing was written.",
          `Name: ${name}`,
          `Datasource: ${datasource.name} (${datasource.id})`,
          `Reference flow: ${referenceFlowId ?? `will be created under CPC ${document.product_category_code}`}`,
          `Data items: ${dataItems.length - missing.length} existing; ${missing.length} will be created`,
          `Exchanges: ${document.exchanges.length}`,
        ].join("\n"),
        data: {
          written: false,
          source_format: sourceFormat,
          process_name: name,
          datasource: { id: datasource.id, name: datasource.name },
          reference_flow_id: referenceFlowId,
          data_items: dataItems,
          data_items_missing: missing.map((item) => item.name),
          exchanges: document.exchanges.length,
          ...conversion,
        },
      };
    }
    const workbook = await buildDraftWorkbook(document);
    const resolvedItems = await ensureDataItems(api.transport, dataItems.map((item) => item.name), api.options);
    const referenceFlow = await ensureReferenceProduct(reference, document.product_category_code);
    const written = {
      draft_id: null,
      data_items_created: resolvedItems.filter((item) => item.created).map((item) => item.name),
      reference_flow_id: referenceFlow.flowId,
      reference_flow_created: referenceFlow.created,
    };
    const form = new FormData();
    form.set("dataAttribution", datasource.id);
    form.set("file", new File([new Uint8Array(workbook)], "process.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }));
    let response: NativeEnvelope<unknown>;
    try {
      response = await api.postMultipart<unknown>("/processDraft/import", form);
    } catch (error) {
      if (error instanceof EditorClientError && error.kind === "config") throw error;
      throw new EditorClientError(error instanceof EditorClientError ? error.kind : "transport",
        `The Editor did not confirm a draft: ${error instanceof Error ? error.message : String(error)}. Run drafts-list --keyword '${document.basic.product}'; when it lists no new draft, fix the document and run draft-create again.`,
        error instanceof EditorClientError && error.code ? error.code : "draft_create_outcome_unknown", written);
    }
    const draftId = string(object(object(response.data)?.metadata)?.id);
    if (!draftId) {
      throw new EditorClientError("upstream",
        `The Editor answered without a draft id. Run drafts-list --keyword '${document.basic.product}' before creating it again.`,
        "draft_create_result_missing", written);
    }
    let record: JsonObject;
    try {
      record = await findDraft(draftId);
    } catch (error) {
      throw new EditorClientError(error instanceof EditorClientError ? error.kind : "upstream",
        `Draft '${draftId}' was created but could not be read back: ${error instanceof Error ? error.message : String(error)}. Use draft-show for this id.`,
        "draft_create_readback_pending", { ...written, draft_id: draftId });
    }
    const summary = draftSummary(record);
    const readback = readbackRows(document, object(record.data));
    const allMatch = readback.matched === document.exchanges.length && readback.extra === 0;
    return {
      text: [
        `Draft created: ${draftId}; the workspace was not changed.`,
        draftLine(summary),
        `Reference flow: ${referenceFlow.flowId}${referenceFlow.created ? " (created)" : " (reused)"}`,
        `Data items created: ${written.data_items_created.length}`,
        allMatch
          ? `Readback: all ${document.exchanges.length} exchanges match.`
          : `Readback: ${readback.matched}/${document.exchanges.length} exchanges match${readback.extra ? `, ${readback.extra} extra rows` : ""}; see data.readback.`,
      ].join("\n"),
      data: {
        written: true,
        draft_id: draftId,
        snapshot_version: summary.snapshot_version,
        draft: summary,
        source_format: sourceFormat,
        process_name: name,
        datasource: { id: datasource.id, name: datasource.name },
        reference_flow_id: referenceFlow.flowId,
        reference_flow_created: referenceFlow.created,
        data_items_created: written.data_items_created,
        readback: { all_match: allMatch, matched: readback.matched, extra_rows: readback.extra, rows: readback.rows },
        ...(olca ? { unmapped } : {}),
      },
    };
  }

  // The server owns the process lock, account ACL and finite atomic patch.
  // This read is presentation/preflight only; no prior DTO is sent back.
  async function updateProcess(processId: string, patch: JsonObject, itemId?: string): Promise<CommandResult> {
    const before = await showProcess(processId);
    const base = object(before.data.base_info)!;
    if (string(base.id) !== processId || string(base.statusCode) !== "process01") {
      throw new EditorClientError("validation", "Only an identified draft process may be edited.");
    }
    const previousItem = itemId ? array(before.data.items).find((item) => string(item.id) === itemId) : undefined;
    if (itemId && (!previousItem || string(previousItem.process) !== processId || !array(before.data.cores).some((core) => string(core.id) === string(previousItem.core)))) {
      throw new EditorClientError("validation", "The item must belong to the requested process and core.");
    }
    const known = { process_id: processId, ...(itemId ? { item_id: itemId } : {}) };
    let response: NativeEnvelope<unknown>;
    try {
      response = await api.post<unknown>(itemId ? "/processEdit/itemPatch" : "/processEdit/patch", { ...known, patch });
    } catch (error) {
      if (error instanceof EditorClientError && error.kind === "upstream" && error.code === "403") throw error;
      throw new EditorClientError(error instanceof EditorClientError ? error.kind : "upstream",
        "Update failed or its outcome is uncertain. Inspect the known process before repeating it.", "update_outcome_unknown", known);
    }
    const receipt = object(response.data);
    if (!receipt || receipt.process_id !== processId || receipt.updated !== true || receipt.calculated !== false || (itemId && receipt.item_id !== itemId)) {
      throw new EditorClientError("upstream", "Atomic update returned an invalid identity/commit receipt. Do not repeat it automatically.", "update_contract_mismatch", known);
    }
    let after: CommandResult;
    try { after = await showProcess(processId); }
    catch (error) {
      throw new EditorClientError("upstream", "Update was accepted but its readback failed. Do not repeat it automatically.", "update_readback_pending", { process_id: processId, ...(itemId ? { item_id: itemId } : {}) });
    }
    const updated = itemId ? array(after.data.items).find((item) => string(item.id) === itemId) : object(after.data.base_info);
    const matches = updated && Object.entries(patch).every(([key, value]) => key === "val"
      ? Number(updated[key]) === Number(value) : updated[key] === value);
    if (!matches || after.data.calculated !== false || (itemId && (string(updated?.process) !== processId || string(updated?.core) !== string(previousItem?.core)))) {
      throw new EditorClientError("upstream", "Update response did not confirm the requested fields and identity. Do not repeat it automatically.", "update_readback_mismatch", { process_id: processId, ...(itemId ? { item_id: itemId } : {}) });
    }
    return { text: `Updated and read back process '${processId}'${itemId ? ` item '${itemId}'` : ""}.`,
      data: { process_id: processId, ...(itemId ? { item_id: itemId } : {}), updated: true, patch, readback: after.data } };
  }

  async function trialCalculate(processId: string): Promise<CommandResult> {
    const before = await showProcess(processId);
    const process = object(before.data.process)!;
    const processName = string(process.name);
    if (before.data.calculated === true) {
      return { text: `Process '${processName}' (${processId}) is already calculated.\nStatus: isCalculated=1`, data: { process_id: processId, calculated: true, reused: true } };
    }
    if (integer(object(before.data.counts)?.items) === 0) {
      throw new EditorClientError("validation", `Process '${processName}' has no process items.`);
    }
    const body = { processId, processName };
    await api.post<unknown>("/calculation/check", body, { timeoutMs: 180_000 });
    await api.post<unknown>("/calculation/add", body, { timeoutMs: 180_000 });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const readback = await showProcess(processId);
      if (readback.data.calculated === true) {
        return {
          text: `Calculation completed successfully.\nProcess: ${processName} (${processId})\nStatus: isCalculated=1`,
          data: { process_id: processId, process_name: processName, calculated: true, readback: readback.data },
        };
      }
      await delay(1_000);
    }
    throw new EditorClientError(
      "upstream",
      `Calculation was accepted but process '${processId}' was not confirmed as calculated within the readback window.`,
      "calculation_readback_pending",
    );
  }

  async function submitReview(processId: string): Promise<CommandResult> {
    const before = await showProcess(processId);
    const process = object(before.data.process)!;
    const processName = string(process.name);
    if (before.data.submitted === true) {
      return { text: `Process '${processName}' (${processId}) is already submitted for review.`, data: { process_id: processId, submitted: true, reused: true } };
    }
    if (before.data.calculated !== true) {
      throw new EditorClientError("validation", `Process '${processName}' must be calculated before review submission.`);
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
      data: { process_id: processId, process_name: processName, submitted: true, readback: readback.data },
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
    return `[${String(summary.id)}] ${String(summary.name ?? "-")} | v${String(summary.snapshot_version ?? "-")} ${String(summary.last_operation ?? "-")} | workspace=${String(summary.process_id ?? "none")} | items=${String(counts.items ?? 0)}`;
  }

  async function queryDrafts(body: JsonObject): Promise<NativeEnvelope<unknown>> {
    return api.post<unknown>("/processDraft/query", { scope: "MY", ...body });
  }

  async function findDraft(draftId: string): Promise<JsonObject> {
    const rows = array((await queryDrafts({ draftId, pageNo: 1, pageSize: 1 })).data)
      .filter((row) => string(object(row.metadata)?.id) === draftId);
    if (rows.length !== 1) {
      throw new EditorClientError("validation", `Draft '${draftId}' was not found among the current account's drafts.`, "draft_not_found");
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
    const merged: JsonObject = { ...left };
    for (const [key, value] of Object.entries(right)) merged[key] = mergePatch(left[key], value);
    return merged;
  }

  function writeOutcomeUnknown(error: unknown, code: string, message: string, data: JsonObject): never {
    if (error instanceof EditorClientError && (error.kind === "config" || error.kind === "validation")) throw error;
    throw new EditorClientError(error instanceof EditorClientError ? error.kind : "transport",
      `${message}: ${error instanceof Error ? error.message : String(error)}`, code, data);
  }

  async function listDrafts(input: {
    datasource?: string;
    keyword?: string;
    process_id?: string;
    page: number;
    page_size: number;
  }): Promise<CommandResult> {
    const datasource = input.datasource ? await resolveDatasource(input.datasource) : undefined;
    const response = await queryDrafts({
      pageNo: input.page,
      pageSize: input.page_size,
      ...(datasource ? { dataAttribution: datasource.id } : {}),
      ...(input.keyword ? { keyword: input.keyword } : {}),
      ...(input.process_id ? { processId: input.process_id } : {}),
    });
    const drafts = array(response.data).map(draftSummary);
    return {
      text: drafts.length ? drafts.map(draftLine).join("\n") : "No drafts matched the query.",
      data: {
        ...(datasource ? { datasource: { id: datasource.id, name: datasource.name } } : {}),
        total: integer(response.total) ?? drafts.length,
        page: integer(response.page) ?? input.page,
        page_size: integer(response.size) ?? input.page_size,
        total_pages: integer(response.totalPageNum) ?? 0,
        drafts,
      },
    };
  }

  async function showDraft(draftId: string, outFile?: string): Promise<CommandResult> {
    const record = await findDraft(draftId);
    const summary = draftSummary(record);
    if (outFile) {
      requireAbsolute("out_file", outFile);
      try {
        await writeFile(outFile, `${JSON.stringify({ draft_id: draftId, snapshot_version: summary.snapshot_version, data: record.data }, null, 2)}\n`);
      } catch (error) {
        throw new EditorClientError("validation", `could not write ${outFile}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return {
      text: [draftLine(summary), ...(outFile ? [`Snapshot written to ${outFile}`] : [])].join("\n"),
      data: { draft: summary, ...(outFile ? { out_file: outFile } : { data: record.data ?? null }) },
    };
  }

  async function saveDraft(draftId: string, patch: JsonObject, requestedVersion?: number): Promise<CommandResult> {
    const current = await findDraft(draftId);
    const version = currentVersion(current, requestedVersion);
    const data = mergePatch(current.data ?? {}, patch);
    let response: NativeEnvelope<unknown>;
    try {
      response = await api.post<unknown>("/processDraft/saveOrSubmit", { draftId, snapshotVersion: version, operation: "SAVE", data });
    } catch (error) {
      writeOutcomeUnknown(error, "draft_save_outcome_unknown",
        "Draft save outcome is unknown. Read it with draft_show and compare snapshot_version before saving again", { draft_id: draftId, snapshot_version: version });
    }
    const summary = draftSummary(object(response.data) ?? {});
    if (summary.id !== draftId || summary.snapshot_version !== version + 1 || summary.last_operation !== "SAVE") {
      throw new EditorClientError("upstream", "Draft save returned an unexpected record. Read it with draft_show before saving again.",
        "draft_save_contract_mismatch", { draft_id: draftId });
    }
    return {
      text: `Saved draft '${draftId}' as snapshot_version ${String(summary.snapshot_version)}.\n${draftLine(summary)}`,
      data: { draft: summary, draft_id: draftId, snapshot_version: summary.snapshot_version, saved_sections: Object.keys(patch) },
    };
  }

  async function submitDraft(draftId: string, requestedVersion?: number): Promise<CommandResult> {
    const current = await findDraft(draftId);
    const version = currentVersion(current, requestedVersion);
    const before = draftSummary(current);
    if (current.canSubmitToWorkspace === false) {
      throw new EditorClientError("validation",
        `Draft '${draftId}' cannot be submitted now: ${String(before.submit_blocked_reason ?? "workspace dataset is locked")}.`,
        "draft_submit_blocked", { draft_id: draftId, process_id: before.process_id });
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
        draft: summary,
        draft_id: draftId,
        process_id: processId,
        process_created: !before.process_id,
        snapshot_version: summary.snapshot_version,
        submitted_snapshot_version: summary.submitted_snapshot_version,
      },
    };
  }

  async function deleteDraft(draftId: string): Promise<CommandResult> {
    const summary = draftSummary(await findDraft(draftId));
    await api.post<unknown>(`/processDraft/delete/${encodeURIComponent(draftId)}`, {});
    const remaining = array((await queryDrafts({ draftId, pageNo: 1, pageSize: 1 })).data)
      .filter((row) => string(object(row.metadata)?.id) === draftId);
    if (remaining.length) {
      throw new EditorClientError("upstream", `Draft '${draftId}' is still listed after deletion.`, "draft_delete_readback_mismatch", { draft_id: draftId });
    }
    return {
      text: `Deleted draft '${draftId}' (${String(summary.name ?? "-")}); it no longer appears in the draft box.`,
      data: { draft_id: draftId, name: summary.name, deleted: true, workspace_process_id: summary.process_id },
    };
  }

  const optionalText = z.string().trim().min(1).max(240).optional();
  const draftIdSchema = z.string().trim().min(1).max(200);
  const snapshotVersion = z.number().int().min(1).optional();
  const draftSection = z.record(z.string(), z.unknown());

  const out = outputSchemas();

  const defs: CommandDef[] = [
    defineCommand({
      name: "datasources_list",
      description: "List Editor datasources available to the authenticated account.",
      schema: {},
      output: out.datasources,
      readOnly: true,
      run: () => listDatasources(),
    }),
    defineCommand({
      name: "processes_list",
      description: "List processes through the native Editor workspace API.",
      schema: {
        datasource: z.string().trim().min(1).max(200),
        keyword: optionalText,
        process_id: optionalText,
        page: z.number().int().min(1).default(1),
        page_size: z.number().int().min(1).max(100).default(20),
        scope: z.enum(["mine", "tenant"]).default("mine"),
      },
      output: out.processes,
      readOnly: true,
      run: (input) => listProcesses(input),
    }),
    defineCommand({
      name: "process_show",
      description: "Aggregate process basics, management metadata, cores and items into one readback.",
      schema: { process_id: z.string().trim().min(1).max(200) },
      output: out.processShow,
      readOnly: true,
      run: (input) => showProcess(input.process_id),
    }),
    defineCommand({
      name: "flows_search",
      description: "Search Editor flows with stable ids, type, category and unit fields.",
      schema: {
        keyword: optionalText,
        flow_type: z.enum(["ELEMENTARY_FLOW", "PRODUCT_FLOW", "WASTE_FLOW"]),
        category_id: optionalText,
        unit_group_id: optionalText,
        limit: z.number().int().min(1).max(200).default(50),
      },
      output: out.flows,
      readOnly: true,
      run: (input) => searchFlows(input),
    }),
    defineCommand({
      name: "product_categories_search",
      description: "Search tenant CPC product categories and return verified category codes.",
      schema: {
        keyword: z.string().trim().min(1).max(120),
        limit: z.number().int().min(1).max(50).default(20),
      },
      output: out.categories,
      readOnly: true,
      run: (input) => productCategories(input.keyword, input.limit),
    }),
    defineCommand({
      name: "process_update",
      description: "Modify existing draft process descriptive fields through the server atomic patch endpoint, then verify readback. Backend ACL remains authoritative.",
      schema: { process_id: z.string().trim().min(1).max(200), patch: z.object({
        descriptionGeneral: z.string().max(100_000).optional(),
        productProcessDescription: z.string().max(100_000).optional(),
        activityDescription: z.string().max(100_000).optional(),
        descriptionTechnology: z.string().max(100_000).optional(),
        descriptionLocation: z.string().max(100_000).optional(),
      }).strict().refine((patch) => Object.keys(patch).length > 0, "Provide at least one field") },
      output: out.processUpdate,
      readOnly: false,
      run: (input) => updateProcess(input.process_id, input.patch),
    }),
    defineCommand({
      name: "process_item_update",
      description: "Modify quantity/description of an existing draft process item; preserve its flow, unit, reference product and background identity and verify readback.",
      schema: { process_id: z.string().trim().min(1).max(200), item_id: z.string().trim().min(1).max(200),
        patch: z.object({ val: z.number().finite().optional(), description: z.string().max(100_000).optional() }).strict()
          .refine((patch) => Object.keys(patch).length > 0, "Provide at least one field") },
      output: out.processUpdate,
      readOnly: false,
      run: (input) => updateProcess(input.process_id, input.patch, input.item_id),
    }),
    defineCommand({
      name: "process_trial_calculate",
      description: "Preflight, trial-calculate and confirm one Editor process.",
      schema: { process_id: z.string().trim().min(1).max(200) },
      output: out.trialCalculate,
      readOnly: false,
      run: (input) => trialCalculate(input.process_id),
    }),
    defineCommand({
      name: "process_submit_review",
      description: "Verify calculation, submit one process for review and confirm its workflow state.",
      schema: { process_id: z.string().trim().min(1).max(200) },
      output: out.submitReview,
      readOnly: false,
      run: (input) => submitReview(input.process_id),
    }),
    defineCommand({
      name: "drafts_list",
      description: "List the current account's drafts in the Editor draft box with name, version, workspace association and item counts.",
      schema: {
        datasource: z.string().trim().min(1).max(200).optional(),
        keyword: optionalText,
        process_id: optionalText,
        page: z.number().int().min(1).default(1),
        page_size: z.number().int().min(1).max(100).default(20),
      },
      output: out.draftsList,
      readOnly: true,
      run: (input) => listDrafts(input),
    }),
    defineCommand({
      name: "draft_show",
      description: "Read one draft's metadata and complete snapshot (basicInformation, modelingAndValidation, managementInformation, uprProcessData). With out_file, write {draft_id, snapshot_version, data} to that absolute path instead of returning data.",
      schema: { draft_id: draftIdSchema, out_file: z.string().trim().min(1).max(4_096).optional() },
      output: out.draftShow,
      readOnly: true,
      run: (input) => showDraft(input.draft_id, input.out_file),
    }),
    defineCommand({
      name: "draft_create",
      description: "Create one draft-box draft from a structured process document (or an openLCA JSON-LD Process mapped to it). Validates every field locally and checks the datasource, data items, reference flow, CPC code and units read-only, returning all problems at once with JSON Pointers and allowed values. With validate_only nothing is written; otherwise missing data items and the reference flow are created, the draft is saved and every exchange is read back. The workspace is not changed.",
      schema: {
        file: z.string().trim().min(1).max(4_096).optional(),
        document: z.record(z.string(), z.unknown()).optional(),
        validate_only: z.boolean().default(false),
      },
      described: {
        file: z.string().trim().min(1).max(4_096).optional()
          .describe("Absolute path of a JSON file holding the process document or an olca-schema Process; the CLI also takes --stdin"),
        document: z.union([processDocumentSchema, olcaProcessShape]).optional()
          .describe("The document itself, instead of file"),
        validate_only: z.boolean().default(false).describe("Validate and run read-only Editor checks; write nothing"),
      },
      output: out.draftCreate,
      readOnly: false,
      run: (input) => createDraft(input),
    }),
    defineCommand({
      name: "draft_save",
      description: "Merge a partial patch into the draft's latest snapshot and save it without validation. Object fields merge recursively; arrays, including uprProcessData, replace the stored value. snapshot_version, when given, must equal the current version.",
      schema: {
        draft_id: draftIdSchema,
        snapshot_version: snapshotVersion,
        patch: z.object({
          basicInformation: draftSection.optional(),
          modelingAndValidation: draftSection.optional(),
          managementInformation: draftSection.optional(),
          uprProcessData: z.array(draftSection).optional(),
        }).strict().refine((patch) => Object.keys(patch).length > 0, "Provide at least one section"),
      },
      output: out.draftSave,
      readOnly: false,
      run: (input) => saveDraft(input.draft_id, input.patch, input.snapshot_version),
    }),
    defineCommand({
      name: "draft_submit",
      description: "Validate the draft's current snapshot and write it to the workspace, creating or updating its associated process; returns process_id.",
      schema: { draft_id: draftIdSchema, snapshot_version: snapshotVersion },
      output: out.draftSubmit,
      readOnly: false,
      run: (input) => submitDraft(input.draft_id, input.snapshot_version),
    }),
    defineCommand({
      name: "draft_delete",
      description: "Delete one of the current account's drafts and confirm it no longer lists; an associated workspace process is kept.",
      schema: { draft_id: draftIdSchema },
      output: out.draftDelete,
      readOnly: false,
      run: (input) => deleteDraft(input.draft_id),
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
  postMultipart: () => { throw new EditorClientError("config", "No transport bound."); },
};

/** Static command contracts (names / schemas / readOnly); no transport needed. */
const STATIC_DEFS: readonly CommandDef[] = buildOperations(unavailable);

export interface CommandContract {
  name: string;
  description: string;
  inputSchema: JsonObject;
  outputSchema: JsonObject;
  readOnly: boolean;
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
      if (!contract) throw new EditorClientError("validation", `Unknown Editor command '${name}'.`);
      const parsed = contract.parser.safeParse(rawInput, { error: requiredMessage });
      if (!parsed.success) {
        const issues = issuesFromZod(parsed.error.issues);
        const details = issues.map((issue) => `${issue.pointer}: ${issue.message}${issue.allowed ? ` (allowed: ${issue.allowed.join(", ")})` : ""}`).join("; ");
        throw new EditorClientError("validation", `Invalid arguments for '${name}': ${details}`, "invalid_arguments", { issues });
      }
      const bound = buildOperations(bindApi(transport, options)).find((command) => command.name === name)!;
      return bound.run(parsed.data, options);
    },
  };
}
