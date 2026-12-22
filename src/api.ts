/**
 * Programmatic API — embed tinker in a host process instead of spawning the CLI.
 *
 *   import { createEditorClient } from "@hiq-ai/tinker/api";
 *   const editor = createEditorClient({ token: delegatedSsoToken, signal: caseSignal });
 *   const checked = await editor.draftCreate({ document, validate_only: true });
 *
 * Guarantees the CLI cannot give a long-lived multi-tenant host:
 *   - reads NO environment variables and touches NO login store: the credential is the argument;
 *   - one client = one identity; SSO identity is resolved lazily once per client, never shared across clients;
 *   - every call accepts an AbortSignal and a timeout; the client-level `signal` cancels everything at once;
 *   - inputs are validated by the same zod contracts the CLI uses; results are the same `{ text, data }`;
 *   - errors are the same `EditorClientError` kinds / codes the CLI maps to exit codes
 *     (config=2, validation=3, upstream=4, transport=5) and that Cortex's editorWorkflow classifies.
 */

import {
  createEditorTransport,
  type EditorCredential,
  type EditorIdentity,
  type EditorTransport,
  type RequestOptions,
} from "./apiClient.js";
import { commandCatalog, createEditorOperations, type CommandContract, type CommandResult, type SourceClassification } from "./operations.js";
import { EditorClientError } from "./types.js";

export { EditorClientError } from "./types.js";
export { unwrapSsoToken } from "./apiClient.js";
export type { CommandContract, CommandResult, EditorCredential, EditorIdentity, RequestOptions };

export interface EditorClientOptions {
  /** SSO access token or a Cortex task-delegation JWT wrapping one (`sso_token` claim). Mutually exclusive with `apiKey`. */
  token?: string;
  /** HiQ-issued API key. Mutually exclusive with `token`. */
  apiKey?: string;
  /** Editor native API base URL (default https://x.hiqlcd.com/api/dataset). */
  apiUrl?: string;
  /** SSO user-info endpoint (default https://x.hiqlcd.com/api/sso/user/info/current). */
  ssoUserInfoUrl?: string;
  /** Per-request timeout for ordinary calls (default 60s). */
  requestTimeoutMs?: number;
  /** Cancels every in-flight and future request of this client. */
  signal?: AbortSignal;
  /** Custom fetch (tests / instrumentation). */
  fetch?: typeof fetch;
}

export interface ListInput {
  cursor?: string;
  page_size?: number;
  all?: boolean;
  fields?: string[];
  where?: Record<string, string | number | boolean | null>;
}
export interface WriteInput {
  validate_only?: boolean;
}
export interface DraftCreateInput extends WriteInput {
  file?: string;
  document?: Record<string, unknown>;
  request_id?: string;
}
export interface ProcessesListInput extends ListInput {
  keywords?: string[];
  datasource: string;
  keyword?: string;
  process_id?: string;
  scope?: "mine" | "tenant";
}
export interface FlowsSearchInput extends ListInput {
  keyword?: string;
  flow_type: "ELEMENTARY_FLOW" | "PRODUCT_FLOW" | "WASTE_FLOW";
  category_id?: string;
  unit_group_id?: string;
}
export interface DraftsListInput extends ListInput {
  datasource?: string;
  keyword?: string;
  process_id?: string;
}
export type DraftSection = Record<string, unknown>;
export interface DraftPatch {
  basicInformation?: DraftSection;
  modelingAndValidation?: DraftSection;
  managementInformation?: DraftSection;
  uprProcessData?: DraftSection[];
}
export interface ProcessPatch {
  basicInformation?: DraftSection;
  managementInformation?: DraftSection;
  modelingAndValidation?: DraftSection;
  descriptionGeneral?: string;
  productProcessDescription?: string;
  activityDescription?: string;
  descriptionTechnology?: string;
  descriptionLocation?: string;
}

export interface EditorClient {
  /** SSO identity behind the credential (resolved once per client). */
  identity(): Promise<EditorIdentity>;
  /** Static command contracts (same as `tinker list --json`). */
  catalog(): CommandContract[];
  /** Generic entry: same names / schemas as `tinker call <command>`. */
  execute(name: string, input: unknown, options?: RequestOptions): Promise<CommandResult>;

  datasourcesList(input?: ListInput, options?: RequestOptions): Promise<CommandResult>;
  backgroundLocate(input: { datasource_code: string; data_version: string; process_id: string; process_uuid: string; system_model: string }, options?: RequestOptions): Promise<CommandResult>;
  processesList(input: ProcessesListInput, options?: RequestOptions): Promise<CommandResult>;
  processShow(input: ({ process_id: string } | { process_ids: string[] }) & { full?: boolean }, options?: RequestOptions): Promise<CommandResult>;
  flowsSearch(input: FlowsSearchInput, options?: RequestOptions): Promise<CommandResult>;
  flowPropertiesList(input: { flow_id: string }, options?: RequestOptions): Promise<CommandResult>;
  dataItemsSearch(input: { keyword: string } & ListInput, options?: RequestOptions): Promise<CommandResult>;
  sourcesSearch(input: { title: string; classification?: SourceClassification } & ListInput, options?: RequestOptions): Promise<CommandResult>;
  personsSearch(input: ({ name: string; email?: string } | { name?: string; email: string }) & ListInput, options?: RequestOptions): Promise<CommandResult>;
  dictionarySearch(input: { menu: string; keyword?: string; classification_id?: string } & ListInput, options?: RequestOptions): Promise<CommandResult>;
  productCategoriesSearch(input: { keyword: string } & ListInput, options?: RequestOptions): Promise<CommandResult>;
  processUpdate(input: { process_id: string; patch: ProcessPatch } & WriteInput, options?: RequestOptions): Promise<CommandResult>;
  processItemUpdate(input: { process_id: string; item_id: string; patch: {
    val?: number; unitId?: string; description?: string; flow?: string;
    calcExcluded?: boolean; calcExcludedReason?: string;
    background?: { background_id: string; data_version?: string; system_model?: string };
  } } & WriteInput, options?: RequestOptions): Promise<CommandResult>;
  processTrialCalculate(input: { process_id: string } & WriteInput, options?: RequestOptions): Promise<CommandResult>;
  marketOptions(input: { plan_id?: string }, options?: RequestOptions): Promise<CommandResult>;
  marketExpand(input: { plan_id: string; process_ids: string[]; location_ids: string[]; system_model: string; confirm?: boolean; update_ids?: string[] } & WriteInput, options?: RequestOptions): Promise<CommandResult>;
  processSubmitReview(input: { process_id: string } & WriteInput, options?: RequestOptions): Promise<CommandResult>;
  draftsList(input?: DraftsListInput, options?: RequestOptions): Promise<CommandResult>;
  draftShow(input: ({ draft_id: string; out_file?: string } | { draft_ids: string[] }) & { fields?: string[] }, options?: RequestOptions): Promise<CommandResult>;
  draftUprConvert(input: { file: string; datasource: string; out_file: string }, options?: RequestOptions): Promise<CommandResult>;
  draftExport(input: { draft_id: string; out_file: string }, options?: RequestOptions): Promise<CommandResult>;
  processExport(input: { process_id: string; out_file: string }, options?: RequestOptions): Promise<CommandResult>;
  draftUprCheck(input: { file: string; datasource: string }, options?: RequestOptions): Promise<CommandResult>;
  draftUprImport(input: { file: string; datasource: string }, options?: RequestOptions): Promise<CommandResult>;
  draftUprReceipt(input: { request_id: string }, options?: RequestOptions): Promise<CommandResult>;
  reviewHistory(input: { process_id: string }, options?: RequestOptions): Promise<CommandResult>;
  reviewStatus(input: { application_id: string }, options?: RequestOptions): Promise<CommandResult>;
  draftCreate(input: DraftCreateInput, options?: RequestOptions): Promise<CommandResult>;
  draftSave(input: { draft_id: string; snapshot_version?: number } & ({ patch: DraftPatch } | { set: string[] }) & WriteInput, options?: RequestOptions): Promise<CommandResult>;
  draftSubmit(input: { draft_id: string; snapshot_version?: number } & WriteInput, options?: RequestOptions): Promise<CommandResult>;
  draftDelete(input: { draft_id: string } & WriteInput, options?: RequestOptions): Promise<CommandResult>;
}

function credentialFrom(options: EditorClientOptions): EditorCredential {
  const token = options.token?.trim() ?? "";
  const apiKey = options.apiKey?.trim() ?? "";
  if (token && apiKey) throw new EditorClientError("config", "token and apiKey are mutually exclusive");
  if (apiKey) return { kind: "api-key", value: apiKey };
  if (token) return { kind: "access-token", value: token };
  throw new EditorClientError("config", "No credential. Pass `token` (SSO / delegation JWT) or `apiKey`.");
}

export function createEditorClient(options: EditorClientOptions): EditorClient {
  const transport: EditorTransport = createEditorTransport({
    credential: credentialFrom(options),
    ...(options.apiUrl !== undefined ? { apiUrl: options.apiUrl } : {}),
    ...(options.ssoUserInfoUrl !== undefined ? { ssoUserInfoUrl: options.ssoUserInfoUrl } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const operations = createEditorOperations(transport);
  const run = (name: string, input: unknown, requestOptions?: RequestOptions): Promise<CommandResult> =>
    operations.execute(name, input, requestOptions);
  return {
    identity: () => transport.identity(),
    catalog: commandCatalog,
    execute: run,
    datasourcesList: (input, o) => run("datasources_list", input ?? {}, o),
    backgroundLocate: (input, o) => run("background_locate", input, o),
    processesList: (input, o) => run("processes_list", input, o),
    processShow: (input, o) => run("process_show", input, o),
    flowsSearch: (input, o) => run("flows_search", input, o),
    flowPropertiesList: (input, o) => run("flow_properties_list", input, o),
    dataItemsSearch: (input, o) => run("data_items_search", input, o),
    sourcesSearch: (input, o) => run("sources_search", input, o),
    personsSearch: (input, o) => run("persons_search", input, o),
    dictionarySearch: (input, o) => run("dictionary_search", input, o),
    productCategoriesSearch: (input, o) => run("product_categories_search", input, o),
    processUpdate: (input, o) => run("process_update", input, o),
    processItemUpdate: (input, o) => run("process_item_update", input, o),
    processTrialCalculate: (input, o) => run("process_trial_calculate", input, o),
    marketOptions: (input, o) => run("market_options", input, o),
    marketExpand: (input, o) => run("market_expand", input, o),
    processSubmitReview: (input, o) => run("process_submit_review", input, o),
    draftsList: (input, o) => run("drafts_list", input ?? {}, o),
    draftShow: (input, o) => run("draft_show", input, o),
    draftUprConvert: (input, o) => run("draft_upr_convert", input, o),
    draftExport: (input, o) => run("draft_export", input, o),
    processExport: (input, o) => run("process_export", input, o),
    draftUprCheck: (input, o) => run("draft_upr_check", input, o),
    draftUprImport: (input, o) => run("draft_upr_import", input, o),
    draftUprReceipt: (input, o) => run("draft_upr_receipt", input, o),
    reviewHistory: (input, o) => run("review_history", input, o),
    reviewStatus: (input, o) => run("review_status", input, o),
    draftCreate: (input, o) => run("draft_create", input, o),
    draftSave: (input, o) => run("draft_save", input, o),
    draftSubmit: (input, o) => run("draft_submit", input, o),
    draftDelete: (input, o) => run("draft_delete", input, o),
  };
}
