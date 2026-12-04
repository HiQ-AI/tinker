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
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { EditorTransport, NativeEnvelope, QueryParams, RequestOptions } from "./apiClient.js";
import { ensureDataItems, inspectDataItems } from "./dataItems.js";
import { readBytes, requireAbsolute } from "./files.js";
import { EditorClientError } from "./types.js";
import { inspectUprWorkbook, type UprWorkbookIdentity } from "./workbook.js";

const MIDDLE_FLOW_CATEGORY_UUID = "f4d1d8ab-e974-46a3-aa49-387029c473b";

type JsonObject = Record<string, unknown>;

export interface CommandResult {
  text: string;
  data: JsonObject;
}

export interface CommandDef {
  name: string;
  description: string;
  schema: z.ZodRawShape;
  parser: z.ZodObject;
  readOnly: boolean;
  run: (input: Record<string, unknown>, options?: RequestOptions) => Promise<CommandResult>;
}

function defineCommand<T extends z.ZodRawShape>(definition: {
  name: string;
  description: string;
  schema: T;
  readOnly: boolean;
  run: (input: z.infer<z.ZodObject<T>>, options?: RequestOptions) => Promise<CommandResult>;
}): CommandDef {
  const parser = z.object(definition.schema).strict();
  return {
    ...definition,
    parser,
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
    workbook: UprWorkbookIdentity,
  ): Promise<void> {
    if (string(flow.type) !== "PRODUCT_FLOW") {
      throw new EditorClientError(
        "validation",
        `Existing flow '${workbook.referenceProduct}' has type '${string(flow.type)}', not PRODUCT_FLOW.`,
      );
    }
    if (string(flow.unit) !== workbook.referenceUnit) {
      throw new EditorClientError(
        "validation",
        `Existing reference flow '${workbook.referenceProduct}' uses unit '${string(flow.unit)}', workbook uses '${workbook.referenceUnit}'.`,
      );
    }
    const response = await api.get<unknown>("/basicInfo/flow/manage/attribute/list", {
      flowId: string(flow.id),
    });
    const references = array(response.data).filter((row) => row.isReferenceFlowProperty === true);
    if (references.length !== 1) {
      throw new EditorClientError(
        "validation",
        `Existing reference flow '${workbook.referenceProduct}' does not have exactly one reference flow property.`,
      );
    }
    const reference = references[0]!;
    if (string(reference.unitName) !== workbook.referenceUnit || Number(reference.val) !== 1) {
      throw new EditorClientError(
        "validation",
        `Existing reference flow '${workbook.referenceProduct}' has an incompatible reference property.`,
      );
    }
  }

  async function findReferenceProduct(workbook: UprWorkbookIdentity): Promise<JsonObject | undefined> {
    const found = await searchFlows({
      keyword: workbook.referenceProduct,
      flow_type: "PRODUCT_FLOW",
      limit: 100,
    });
    const exact = array(found.data.flows).filter((row) => string(row.name) === workbook.referenceProduct);
    if (exact.length > 1) {
      throw new EditorClientError("upstream", `Multiple PRODUCT_FLOW rows have the exact name '${workbook.referenceProduct}'.`);
    }
    return exact[0];
  }

  async function ensureReferenceProduct(
    workbook: UprWorkbookIdentity,
    categoryCode: string,
  ): Promise<{ flowId: string; created: boolean }> {
    const plan = await referenceProductPlan(workbook, categoryCode);
    if (plan.existing) return { flowId: string(plan.existing.id), created: false };
    const category = plan.category!;
    const property = plan.property!;
    const body = {
      name: workbook.referenceProduct,
      variableName: "",
      category: string(category.id),
      middleCategoryId: "",
      middleRuleId: "",
      cas: "",
      unitId: string(property.unitId),
      synonyms: "",
      description: "Created by hiq-editor UPR import.",
      flowType: "2",
      attributeInfos: [{
        flowName: string(property.name ?? property.flowName),
        flowId: "",
        id: string(property.id),
        val: 1,
        variable: "",
        flowUnit: string(property.unitId),
        unitName: workbook.referenceUnit,
        description: "",
        isReferenceFlowProperty: true,
      }],
    };
    try {
      await api.post<unknown>("/basicInfo/flow/manage/add", body);
    } catch (error) {
      const winner = await findReferenceProduct(workbook);
      if (!winner) throw error;
      await assertCompatibleReferenceFlow(winner, workbook);
      return { flowId: string(winner.id), created: false };
    }
    const created = await findReferenceProduct(workbook);
    if (!created) {
      throw new EditorClientError("upstream", `Reference flow '${workbook.referenceProduct}' was not confirmed after creation.`);
    }
    await assertCompatibleReferenceFlow(created, workbook);
    if (string(created.category_id) !== string(category.id)) {
      throw new EditorClientError("upstream", `Reference flow '${workbook.referenceProduct}' was created with the wrong CPC category.`);
    }
    return { flowId: string(created.id), created: true };
  }

  async function referenceProductPlan(
    workbook: UprWorkbookIdentity,
    categoryCode: string,
  ): Promise<{ existing?: JsonObject; category?: JsonObject; property?: JsonObject }> {
    const existing = await findReferenceProduct(workbook);
    if (existing) {
      await assertCompatibleReferenceFlow(existing, workbook);
      return { existing };
    }
    const categoryResult = await productCategories(categoryCode, 50);
    const categories = array(categoryResult.data.categories).filter((row) => string(row.code) === categoryCode);
    if (categories.length !== 1) {
      throw new EditorClientError("validation", `CPC category code '${categoryCode}' did not resolve uniquely.`);
    }
    const propertiesResponse = await api.get<unknown>("/basicInfo/flow/manage/properties/list", {
      name: `Flow property for ${workbook.referenceUnit}`,
      page: 1,
      size: 100,
    });
    const properties = array(propertiesResponse.data).filter((row) =>
      string(row.unitName) === workbook.referenceUnit
        && string(row.name ?? row.flowName) === `Flow property for ${workbook.referenceUnit}`,
    );
    if (properties.length !== 1) {
      throw new EditorClientError(
        "validation",
        `Reference flow property for unit '${workbook.referenceUnit}' did not resolve uniquely.`,
      );
    }
    return { category: categories[0]!, property: properties[0]! };
  }

  interface UprPreflightInput {
    file_path: string;
    datasource: string;
    product_category_code: string;
  }

  async function prepareUprImport(input: UprPreflightInput): Promise<{
    bytes: Buffer;
    workbook: UprWorkbookIdentity;
    datasource: { id: string; name: string; raw: JsonObject };
    dataItems: Awaited<ReturnType<typeof ensureDataItems>>;
    referenceFlow: { flowId: string; created: boolean };
  }> {
    const bytes = await readBytes(input.file_path);
    const workbook = await inspectUprWorkbook(bytes);
    const datasource = await resolveDatasource(input.datasource);
    const dataItems = await ensureDataItems(api.transport, workbook.dataItemNames, api.options);
    const referenceFlow = await ensureReferenceProduct(workbook, input.product_category_code);
    return { bytes, workbook, datasource, dataItems, referenceFlow };
  }

  async function preflightUpr(input: UprPreflightInput): Promise<CommandResult> {
    const bytes = await readBytes(input.file_path);
    const workbook = await inspectUprWorkbook(bytes);
    const [datasource, dataItems, referencePlan] = await Promise.all([
      resolveDatasource(input.datasource),
      inspectDataItems(api.transport, workbook.dataItemNames, api.options),
      referenceProductPlan(workbook, input.product_category_code),
    ]);
    const missingDataItems = dataItems.filter((item) => !item.exists).length;
    const referenceFlowId = referencePlan.existing ? string(referencePlan.existing.id) : null;
    return {
      text: [
        "UPR read-only preflight passed; no Editor resource was created.",
        `Name: ${workbook.processName}`,
        `Datasource: ${datasource.name} (${datasource.id})`,
        `Reference flow: ${referenceFlowId ?? "will be created by upr_import"}`,
        `Data items: ${dataItems.length - missingDataItems} existing; ${missingDataItems} will be created by upr_import`,
      ].join("\n"),
      data: {
        process_created: false,
        external_writes: false,
        workbook: {
          process_name: workbook.processName,
          reference_product: workbook.referenceProduct,
          reference_unit: workbook.referenceUnit,
          data_item_names: workbook.dataItemNames,
        },
        datasource: { id: datasource.id, name: datasource.name },
        reference_flow_id: referenceFlowId,
        reference_flow_exists: referenceFlowId !== null,
        data_items: dataItems,
        data_items_missing: missingDataItems,
      },
    };
  }

  async function importUpr(input: {
    file_path: string;
    datasource: string;
    product_category_code: string;
    need_desensitize: boolean;
  }): Promise<CommandResult> {
    const { bytes, workbook, datasource, dataItems, referenceFlow } = await prepareUprImport(input);
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], basename(input.file_path), {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }));
    let response: NativeEnvelope<Record<string, unknown>>;
    try {
      response = await api.postMultipart<Record<string, unknown>>(
        `/process/excelImportUpr/${encodeURIComponent(datasource.id)}/0`,
        form,
        { needDesensitize: input.need_desensitize },
      );
    } catch (error) {
      if (error instanceof EditorClientError && error.kind === "config") throw error;
      // A business error envelope may follow writes or an unconfirmed rollback.
      // Its HTTP 200 status makes the transport classify it as validation; that
      // classification is not proof that the import did not save a process.
      const kind = error instanceof EditorClientError
        ? error.kind === "validation" ? "upstream" : error.kind
        : "transport";
      throw new EditorClientError(kind,
        `UPR import outcome is unknown: ${error instanceof Error ? error.message : String(error)}. The server may have saved a process. Do not repeat upr_import; verify the backend outcome before another write.`,
        "import_outcome_unknown", { process_id: null,
          ...(error instanceof EditorClientError ? { upstream_kind: error.kind, ...(error.code ? { upstream_code: error.code } : {}) } : {}) });
    }
    const importResult = object(response.data);
    const processId = typeof importResult?.processId === "string" ? importResult.processId.trim() : "";
    if (!processId) {
      throw new EditorClientError(
        "upstream",
        "UPR import returned success without returning data.processId as a valid string; its outcome cannot be verified. Do not repeat upr_import; verify the backend outcome before another write.",
        "import_result_missing",
        { process_id: null },
      );
    }
    // This is Dataset's UprImportResult, not a best-effort collection of aliases
    // or defaults that can turn unknown metadata into created=false/no sensitivity.
    const receipt = z.object({
      processId: z.string().trim().min(1), processName: z.string().trim().min(1),
      created: z.boolean(), hasSensitive: z.boolean(),
      items: z.array(z.object({ fieldName: z.string(), original: z.string(), desensitized: z.string(), strategy: z.string() })),
    }).safeParse(importResult);
    if (!receipt.success) {
      throw new EditorClientError("upstream",
        `UPR import returned processId '${processId}' with an invalid UprImportResult. Do not repeat upr_import; use process_show for this ID and verify the deployed backend contract.`,
        "import_contract_mismatch", { process_id: processId });
    }
    let detail: CommandResult;
    try { detail = await showProcess(processId); }
    catch (error) {
      throw new EditorClientError(error instanceof EditorClientError ? error.kind : "upstream",
        `UPR import returned processId '${processId}', but readback failed: ${error instanceof Error ? error.message : String(error)}. Do not repeat upr_import; use process_show for this ID to verify its current state.`,
        "import_readback_pending", { process_id: processId });
    }
    const readbackItems = array(detail.data.items);
    const unresolved = workbook.dataItemNames.filter((name) => !readbackItems.some((item) =>
      string(item.elementName ?? item.name) === name && string(item.elementId),
    ));
    if (unresolved.length) {
      throw new EditorClientError(
        "upstream",
        `UPR import readback is missing data-item identity for process '${processId}': ${unresolved.join(", ")}. Do not repeat upr_import; use process_show for this ID to investigate.`,
        "data_item_readback_missing",
        { process_id: processId },
      );
    }
    const dataItemsCreated = dataItems.filter((item) => item.created).length;
    return {
      text: [
        "UPR import completed and read back.",
        `ID: ${processId}`,
        `Name: ${workbook.processName}`,
        `Datasource: ${datasource.name} (${datasource.id})`,
        `Reference flow: ${referenceFlow.flowId}${referenceFlow.created ? " (created)" : " (reused)"}`,
        `Data items: ${dataItems.length} resolved (${dataItemsCreated} created)`,
        `Cores: ${String(object(detail.data.counts)?.cores ?? 0)}`,
        `Items: ${String(object(detail.data.counts)?.items ?? 0)}`,
      ].join("\n"),
      data: {
        process_id: processId,
        process_name: receipt.data.processName,
        created: receipt.data.created,
        has_sensitive: receipt.data.hasSensitive,
        sensitive_items: receipt.data.items,
        datasource: { id: datasource.id, name: datasource.name },
        reference_product: workbook.referenceProduct,
        reference_flow_id: referenceFlow.flowId,
        reference_flow_created: referenceFlow.created,
        data_items: dataItems,
        data_items_created: dataItemsCreated,
        readback: detail.data,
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

  async function importDraftUpr(input: UprPreflightInput): Promise<CommandResult> {
    const { bytes, workbook, datasource, dataItems, referenceFlow } = await prepareUprImport(input);
    const form = new FormData();
    form.set("dataAttribution", datasource.id);
    form.set("file", new File([new Uint8Array(bytes)], basename(input.file_path), {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }));
    let response: NativeEnvelope<unknown>;
    try {
      response = await api.postMultipart<unknown>("/processDraft/import", form);
    } catch (error) {
      writeOutcomeUnknown(error, "draft_import_outcome_unknown",
        "Draft import outcome is unknown. Check drafts_list before importing again", { draft_id: null });
    }
    const record = object(response.data);
    const summary = record ? draftSummary(record) : undefined;
    if (!record || !summary?.id || summary.last_operation !== "SAVE") {
      throw new EditorClientError("upstream",
        "Draft import returned success without a saved draft record. Check drafts_list before importing again.",
        "draft_import_result_missing", { draft_id: summary?.id || null });
    }
    const dataItemsCreated = dataItems.filter((item) => item.created).length;
    return {
      text: [
        "UPR workbook imported into the draft box; the workspace was not changed.",
        draftLine(summary),
        `Datasource: ${datasource.name} (${datasource.id})`,
        `Reference flow: ${referenceFlow.flowId}${referenceFlow.created ? " (created)" : " (reused)"}`,
        `Data items: ${dataItems.length} resolved (${dataItemsCreated} created)`,
      ].join("\n"),
      data: {
        draft: summary,
        draft_id: summary.id,
        snapshot_version: summary.snapshot_version,
        workbook_process_name: workbook.processName,
        datasource: { id: datasource.id, name: datasource.name },
        reference_flow_id: referenceFlow.flowId,
        reference_flow_created: referenceFlow.created,
        data_items: dataItems,
        data_items_created: dataItemsCreated,
      },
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

  const defs: CommandDef[] = [
    defineCommand({
      name: "datasources_list",
      description: "List Editor datasources available to the authenticated account.",
      schema: {},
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
      readOnly: true,
      run: (input) => listProcesses(input),
    }),
    defineCommand({
      name: "process_show",
      description: "Aggregate process basics, management metadata, cores and items into one readback.",
      schema: { process_id: z.string().trim().min(1).max(200) },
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
      readOnly: true,
      run: (input) => productCategories(input.keyword, input.limit),
    }),
    defineCommand({
      name: "upr_preflight",
      description: "Inspect one UPR workbook and resolve its datasource, data items and reference flow without creating a dataset process.",
      schema: {
        file_path: z.string().trim().min(1).max(4_096),
        datasource: z.string().trim().min(1).max(200),
        product_category_code: z.string().regex(/^\d{1,5}$/u),
      },
      readOnly: true,
      run: (input) => preflightUpr(input),
    }),
    defineCommand({
      name: "upr_import",
      description: "Inspect, preflight, import and read back one official UPR workbook.",
      schema: {
        file_path: z.string().trim().min(1).max(4_096),
        datasource: z.string().trim().min(1).max(200),
        product_category_code: z.string().regex(/^\d{1,5}$/u),
        need_desensitize: z.boolean().default(false),
      },
      readOnly: false,
      run: (input) => importUpr(input),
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
      readOnly: false,
      run: (input) => updateProcess(input.process_id, input.patch),
    }),
    defineCommand({
      name: "process_item_update",
      description: "Modify quantity/description of an existing draft process item; preserve its flow, unit, reference product and background identity and verify readback.",
      schema: { process_id: z.string().trim().min(1).max(200), item_id: z.string().trim().min(1).max(200),
        patch: z.object({ val: z.number().finite().optional(), description: z.string().max(100_000).optional() }).strict()
          .refine((patch) => Object.keys(patch).length > 0, "Provide at least one field") },
      readOnly: false,
      run: (input) => updateProcess(input.process_id, input.patch, input.item_id),
    }),
    defineCommand({
      name: "process_trial_calculate",
      description: "Preflight, trial-calculate and confirm one Editor process.",
      schema: { process_id: z.string().trim().min(1).max(200) },
      readOnly: false,
      run: (input) => trialCalculate(input.process_id),
    }),
    defineCommand({
      name: "process_submit_review",
      description: "Verify calculation, submit one process for review and confirm its workflow state.",
      schema: { process_id: z.string().trim().min(1).max(200) },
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
      readOnly: true,
      run: (input) => listDrafts(input),
    }),
    defineCommand({
      name: "draft_show",
      description: "Read one draft's metadata and complete snapshot (basicInformation, modelingAndValidation, managementInformation, uprProcessData). With out_file, write {draft_id, snapshot_version, data} to that absolute path instead of returning data.",
      schema: { draft_id: draftIdSchema, out_file: z.string().trim().min(1).max(4_096).optional() },
      readOnly: true,
      run: (input) => showDraft(input.draft_id, input.out_file),
    }),
    defineCommand({
      name: "draft_import_upr",
      description: "Resolve data items and the reference flow like upr_import, then parse one UPR workbook into a new draft without writing the workspace.",
      schema: {
        file_path: z.string().trim().min(1).max(4_096),
        datasource: z.string().trim().min(1).max(200),
        product_category_code: z.string().regex(/^\d{1,5}$/u),
      },
      readOnly: false,
      run: (input) => importDraftUpr(input),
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
      readOnly: false,
      run: (input) => saveDraft(input.draft_id, input.patch, input.snapshot_version),
    }),
    defineCommand({
      name: "draft_submit",
      description: "Validate the draft's current snapshot and write it to the workspace, creating or updating its associated process; returns process_id.",
      schema: { draft_id: draftIdSchema, snapshot_version: snapshotVersion },
      readOnly: false,
      run: (input) => submitDraft(input.draft_id, input.snapshot_version),
    }),
    defineCommand({
      name: "draft_delete",
      description: "Delete one of the current account's drafts and confirm it no longer lists; an associated workspace process is kept.",
      schema: { draft_id: draftIdSchema },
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
  readOnly: boolean;
}

export function commandCatalog(): CommandContract[] {
  return STATIC_DEFS.map((command) => ({
    name: command.name,
    description: command.description,
    inputSchema: z.toJSONSchema(command.parser, { target: "draft-7", io: "input" }) as JsonObject,
    readOnly: command.readOnly,
  }));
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
      const parsed = contract.parser.safeParse(rawInput, {
        error: (issue) => issue.input === undefined ? "Required" : undefined,
      });
      if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ");
        throw new EditorClientError("validation", `Invalid arguments for '${name}': ${details}`);
      }
      const bound = buildOperations(bindApi(transport, options)).find((command) => command.name === name)!;
      return bound.run(parsed.data, options);
    },
  };
}
