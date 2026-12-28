import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executeCommand, resetIdentityCache } from "../src/commands.js";
import { fixtureEndpoints } from "./fixtureEnvironment.mjs";

test("workbook preflight sends only checkFile and never falls back to import", async () => {
  const endpoints = fixtureEndpoints("http://127.0.0.1:1");
  process.env.HIQ_EDITOR_TOKEN = "opaque-credential";
  process.env.HIQ_EDITOR_API_URL = endpoints.apiUrl;
  process.env.HIQ_EDITOR_SSO_USER_INFO_URL = endpoints.ssoUserInfoUrl;
  resetIdentityCache();
  const original = globalThis.fetch;
  const calls: string[] = [];
  let rejectPreflight = false;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === new URL(endpoints.ssoUserInfoUrl).pathname) {
      return Response.json({ code: 200, data: { user: { id: "user-1", name: "Test", currentTenant: { id: "tenant-1" } } } });
    }
    if (url.pathname.endsWith("/datasourceInfo/getTenantDatasource")) {
      return Response.json({ success: true, data: [{ datasourceId: "ds-1", datasourceName: "Test" }] });
    }
    calls.push(`${init.method} ${url.pathname}${url.search}`);
    assert.equal(url.pathname, "/api/dataset/processDraft/import");
    assert.equal(url.search, "?validateOnly=true");
    assert.ok(init.body instanceof FormData);
    assert.deepEqual([...init.body.keys()].sort(), ["checkFile", "dataAttribution"]);
    assert.equal(init.body.get("dataAttribution"), "ds-1");
    assert.ok(init.body.get("checkFile") instanceof Blob);
    if (rejectPreflight) return Response.json({ success: false, message: "Required request part file is not present" }, { status: 400 });
    return Response.json({ success: true, data: [{ pointer: "/items/1", code: "EP-01", message: "Fill flow and unit", sheet: "P-Process", row: 12 }] });
  };
  try {
    const input = { file: fileURLToPath(new URL("./fixtures/upr-structure.xlsx", import.meta.url)), datasource: "ds-1" };
    const result = await executeCommand("draft_upr_check", input);
    assert.deepEqual((result.data as { preflight: unknown }).preflight, {
      status: "blocked", issues: [{ pointer: "/items/1", code: "EP-01", message: "Fill flow and unit", sheet: "P-Process", row: 12 }],
    });
    assert.match(result.text, /P-Process/);
    rejectPreflight = true;
    await assert.rejects(() => executeCommand("draft_upr_check", input), /Required request part file/);
    assert.deepEqual(calls, Array(2).fill("POST /api/dataset/processDraft/import?validateOnly=true"));
  } finally {
    globalThis.fetch = original;
    resetIdentityCache();
  }
});
