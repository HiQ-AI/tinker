import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createEditorTransport, unwrapSsoToken } from "../src/apiClient.js";
import { commandCatalog, executeCommand, resetIdentityCache } from "../src/commands.js";
import { loadConfig } from "../src/config.js";
import { ensureDataItems } from "../src/dataItems.js";
import { fixtureEndpoints } from "./fixtureEnvironment.mjs";

type FetchHandler = (url: URL, init: RequestInit) => Response | Promise<Response>;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function ok(data: unknown = null, extra: Record<string, unknown> = {}): Response {
  return json({ success: true, code: "200", message: "成功", data, ...extra });
}

function installFetch(handler: FetchHandler): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => handler(new URL(String(input)), init);
  return () => { globalThis.fetch = original; };
}

function sso(): Response {
  return json({
    code: 200,
    data: {
      user: {
        id: "user-1",
        name: "Test User",
        currentTenant: { id: "tenant-1", name: "Test Tenant" },
      },
    },
  });
}

function testCredential(kind: "access-token" | "api-key" = "access-token"): void {
  const endpoints = fixtureEndpoints("http://127.0.0.1:1");
  process.env.HIQ_EDITOR_TOKEN = kind === "access-token" ? "opaque-credential" : "";
  process.env.HIQ_EDITOR_API_KEY = kind === "api-key" ? "opaque-credential" : "";
  process.env.HIQ_EDITOR_API_URL = endpoints.apiUrl;
  process.env.HIQ_EDITOR_SSO_USER_INFO_URL = endpoints.ssoUserInfoUrl;
  resetIdentityCache();
}

/** dataItems 现在按 transport 调;测试用与 CLI 同配置的一份。 */
function testTransport() {
  const config = loadConfig();
  return createEditorTransport({ apiUrl: config.apiUrl, ssoUserInfoUrl: config.ssoUserInfoUrl, credential: { kind: "access-token", value: "opaque-credential" } });
}

function compatibleReferenceProperty(): Response {
  return ok([{
    id: "property-1",
    name: "Flow property for kg",
    unitId: "unit-1",
    unitName: "kg",
    val: 1,
    isReferenceFlowProperty: true,
  }]);
}

function existingDataItem(url: URL, init: RequestInit): Response | undefined {
  if (url.pathname !== "/api/dataset/mElement/getPageElementBykeyword") return undefined;
  const body = JSON.parse(String(init.body)) as { keyword: string };
  return ok([{ id: `element-${body.keyword}`, name: body.keyword }], { total: 1 });
}

test("command catalog is explicit and agent-oriented", () => {
  const commands = commandCatalog();
  assert.deepEqual(commands.map((command) => command.name), [
    "data_items_search",
    "sources_search",
    "persons_search",
    "person_create",
    "datasources_list",
    "processes_list",
    "process_show",
    "flows_search",
    "product_categories_search",
    "process_update",
    "process_item_update",
    "process_trial_calculate",
    "process_submit_review",
    "drafts_list",
    "draft_show",
    "draft_create",
    "draft_save",
    "draft_submit",
    "draft_delete",
  ]);
  assert.equal(commands.find((command) => command.name === "draft_create")?.readOnly, false);
});

test("Cortex delegation JWT unwraps only its sso_token claim", () => {
  const payload = Buffer.from(JSON.stringify({ sso_token: "real-token", sub: "user-1" })).toString("base64url");
  assert.equal(unwrapSsoToken(`eyJ.${payload}.sig`), "real-token");
  assert.equal(unwrapSsoToken("opaque"), "opaque");
});

test("datasources_list resolves SSO once and calls the native API with userId", async () => {
  testCredential("api-key");
  const calls: Array<{ url: string; headers: Headers }> = [];
  const restore = installFetch((url, init) => {
    calls.push({ url: url.href, headers: new Headers(init.headers) });
    if (url.pathname === "/api/sso/user/info/current") return sso();
    if (url.pathname === "/api/dataset/datasourceInfo/getTenantDatasource") {
      return ok([{ datasourceId: "ds-1", datasourceName: "HiQ", datasourceCode: "HIQ" }]);
    }
    throw new Error(`unexpected ${url}`);
  });
  try {
    const result = await executeCommand("datasources_list", {});
    assert.deepEqual(result.data.items, [{ id: "ds-1", name: "HiQ", description: null, code: "HIQ" }]);
    assert.equal(calls[1]!.headers.get("userId"), "user-1");
    assert.equal(calls[1]!.headers.get("Authorization"), "opaque-credential");
    assert.equal(calls[1]!.headers.get("X-API-Key"), "opaque-credential");
    assert.equal(calls[0]!.headers.get("Cookie"), "accessToken=opaque-credential; satoken=opaque-credential");
    assert.equal(calls[1]!.headers.get("Cookie"), "satoken=opaque-credential; userId=user-1; accessToken=opaque-credential");
  } finally {
    restore();
  }
});

test("datasource id remains unambiguous when the account has duplicate display names", async () => {
  testCredential();
  const restore = installFetch(async (url) => {
    if (url.pathname === "/api/sso/user/info/current") return sso();
    if (url.pathname === "/api/dataset/datasourceInfo/getTenantDatasource") {
      return ok([{ datasourceId: "ds-1", datasourceName: "HiQ" }, { datasourceId: "ds-2", datasourceName: "HiQ" }]);
    }
    if (url.pathname === "/api/dataset/dataWorkspace/getWorkspacePage") {
      return ok([], { total: 0, page: 1, size: 20, totalPageNum: 0 });
    }
    throw new Error(`unexpected ${url}`);
  });
  try {
    const result = await executeCommand("processes_list", {
      datasource: "ds-2", page_size: 20, scope: "mine",
    });
    assert.deepEqual(result.data.datasource, { id: "ds-2", name: "HiQ" });
    await assert.rejects(() => executeCommand("processes_list", {
      datasource: "HiQ", page_size: 20, scope: "mine",
    }), /ambiguous/);
  } finally {
    restore();
  }
});

test("process_show aggregates three detail sections and all core cards", async () => {
  testCredential();
  const restore = installFetch(async (url, init) => {
    if (url.pathname === "/api/sso/user/info/current") return sso();
    if (url.pathname === "/api/dataset/data/getNewDataDetails") {
      const body = JSON.parse(String(init.body)) as { isShow: string };
      if (body.isShow === "baseInfo") return ok({ baseInfo: { id: "p-1", name: "PP", statusCode: "process01", isCalculated: 0 } });
      if (body.isShow === "managerInfo") return ok({ managerInfo: { licenseType: "FREE_ALL" } });
      return ok({ processData: [{ id: "core-1", name: "Production" }] });
    }
    if (url.pathname === "/api/dataset/process/getProcessDataCardsByCore") {
      return ok({ products: { records: [{ id: "item-1", elementName: "PP" }], total: 1 } });
    }
    throw new Error(`unexpected ${url}`);
  });
  try {
    const result = await executeCommand("process_show", { process_id: "p-1" });
    assert.deepEqual(result.data.counts, { cores: 1, items: 1 });
    assert.equal(result.data.calculated, false);
    assert.equal(result.data.submitted, false);
  } finally {
    restore();
  }
});

test("data-item preflight reuses existing rows and creates each missing normalized name once", async () => {
  testCredential();
  const persisted = new Map([["已有物料", "element-existing"]]);
  const creates: string[] = [];
  const restore = installFetch(async (url, init) => {
    if (url.pathname === "/api/sso/user/info/current") return sso();
    if (url.pathname === "/api/dataset/mElement/getPageElementBykeyword") {
      const body = JSON.parse(String(init.body)) as { keyword: string };
      const id = persisted.get(body.keyword);
      return ok(id ? [{ id, name: body.keyword }] : [], { total: id ? 1 : 0 });
    }
    if (url.pathname === "/api/dataset/dataHouse/addRemoteDataItem") {
      const body = JSON.parse(String(init.body)) as { name: string };
      creates.push(body.name);
      persisted.set(body.name, `element-${body.name}`);
      return ok();
    }
    throw new Error(`unexpected ${url}`);
  });
  try {
    const result = await ensureDataItems(testTransport(), [" 新物料 ", "已有物料", "新物料"]);
    assert.deepEqual(new Set(result.map((item) => item.name)), new Set(["已有物料", "新物料"]));
    assert.deepEqual(creates, ["新物料"]);
    assert.equal(result.find((item) => item.name === "已有物料")?.created, false);
    assert.equal(result.find((item) => item.name === "新物料")?.created, true);
  } finally {
    restore();
  }
});

test("data-item preflight accepts a concurrent creator only after exact readback", async () => {
  testCredential();
  let persisted = false;
  const restore = installFetch(async (url, init) => {
    if (url.pathname === "/api/sso/user/info/current") return sso();
    if (url.pathname === "/api/dataset/mElement/getPageElementBykeyword") {
      return ok(persisted ? [{ id: "element-winner", name: "并发物料" }] : [], { total: persisted ? 1 : 0 });
    }
    if (url.pathname === "/api/dataset/dataHouse/addRemoteDataItem") {
      persisted = true;
      return json({ success: false, code: "409", message: "already exists" }, 409);
    }
    throw new Error(`unexpected ${url} ${String(init.body)}`);
  });
  try {
    assert.deepEqual(await ensureDataItems(testTransport(), ["并发物料"]), [{ id: "element-winner", name: "并发物料", created: false }]);
  } finally {
    restore();
  }
});

test("data-item preflight fails closed on duplicate exact identities", async () => {
  testCredential();
  const restore = installFetch(async (url) => {
    if (url.pathname === "/api/sso/user/info/current") return sso();
    if (url.pathname === "/api/dataset/mElement/getPageElementBykeyword") {
      return ok([{ id: "a", name: "重复物料" }, { id: "b", name: "重复物料" }], { total: 2 });
    }
    throw new Error(`unexpected ${url}`);
  });
  try {
    await assert.rejects(() => ensureDataItems(testTransport(), ["重复物料"]), /is not unique/);
  } finally {
    restore();
  }
});

test("trial calculation and review submission are confirmed by native readback", async () => {
  testCredential();
  let calculated = false;
  let submitted = false;
  const restore = installFetch(async (url, init) => {
    if (url.pathname === "/api/sso/user/info/current") return sso();
    if (url.pathname === "/api/dataset/data/getNewDataDetails") {
      const body = JSON.parse(String(init.body)) as { isShow: string };
      if (body.isShow === "baseInfo") return ok({ baseInfo: {
        id: "p-1", name: "PP", statusCode: submitted ? "process02" : "process01", isCalculated: calculated ? 1 : 0,
      } });
      if (body.isShow === "managerInfo") return ok({ managerInfo: {} });
      return ok({ processData: [{ id: "core-1" }] });
    }
    if (url.pathname === "/api/dataset/process/getProcessDataCardsByCore") return ok({ products: { records: [{ id: "item-1" }] } });
    if (url.pathname === "/api/dataset/calculation/check") return ok();
    if (url.pathname === "/api/dataset/calculation/add") { calculated = true; return ok(); }
    if (url.pathname === "/api/dataset/approval/submit") { submitted = true; return ok(); }
    throw new Error(`unexpected ${url}`);
  });
  try {
    const calculation = await executeCommand("process_trial_calculate", { process_id: "p-1" });
    assert.equal(calculation.data.calculated, true);
    const review = await executeCommand("process_submit_review", { process_id: "p-1" });
    assert.equal(review.data.submitted, true);
  } finally {
    restore();
  }
});

test("unknown and extra arguments fail closed", async () => {
  await assert.rejects(() => executeCommand("missing", {}), /Unknown Editor command/);
  await assert.rejects(
    () => executeCommand("process_show", { process_id: "p-1", sql: "select 1" }),
    /Unrecognized key/,
  );
  await assert.rejects(
    () => executeCommand("flows_search", { keyword: "water" }),
    /flow_type: Required/,
  );
});

test("native success=false envelopes fail closed even with code 200", async () => {
  testCredential();
  const restore = installFetch((url) => {
    if (url.pathname === "/api/sso/user/info/current") return sso();
    if (url.pathname === "/api/dataset/datasourceInfo/getTenantDatasource") {
      return json({ success: false, code: "200", message: "permission denied" });
    }
    throw new Error(`unexpected ${url}`);
  });
  try {
    await assert.rejects(() => executeCommand("datasources_list", {}), /permission denied/);
  } finally {
    restore();
  }
});
