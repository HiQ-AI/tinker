import assert from "node:assert/strict";
import test from "node:test";
import { createEditorClient, EditorClientError } from "../src/api.js";
import { fixtureEndpoints } from "./fixtureEnvironment.mjs";

function fixture(options: { status?: string; itemProcess?: string; noOp?: boolean; reject?: boolean } = {}) {
  let base: Record<string, unknown> = { id: "p", processDocId: "doc-p", dataAttribution: "ds", statusCode: options.status ?? "process01", descriptionGeneral: "old", name: "Name", middleFlowId: "flow", industrySelections: { cpc: "12" } };
  let item: Record<string, unknown> = { id: "i", core: "c", process: options.itemProcess ?? "p", val: 1, description: "old", lciElementId: "flow", unitId: "kg", upElementId: "background", isReferenceProduct: false };
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const ok = (data: unknown) => new Response(JSON.stringify({ success: true, code: "200", data }));
  const client = createEditorClient({ token: "synthetic", ...fixtureEndpoints("http://127.0.0.1:1"), fetch: async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/sso/user/info/current")) return new Response(JSON.stringify({ code: 200, data: { user: { id: "u", currentTenant: { id: "t" } } } }));
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (path.endsWith("/data/getNewDataDetails")) return ok({ [body.isShow]: body.isShow === "baseInfo" ? base : body.isShow === "processData" ? [{ id: "c", processId: "p" }] : {} });
    if (path.endsWith("/process/getProcessDataCardsByCore")) return ok({ material: { records: [item] } });
    if (path.endsWith("/addOrUp")) {
      writes.push({ path, body });
      if (options.reject) return new Response(JSON.stringify({ success: false, code: "403", message: "denied" }), { status: 403 });
      if (!options.noOp) { if (path.endsWith("/processMap/addOrUp")) base = body; else item = body; }
      return ok(null);
    }
    throw new Error(`Unexpected fixture request ${path}`);
  } });
  return { client, writes };
}

test("process update merges the full native DTO and verifies readback", async () => {
  const { client, writes } = fixture();
  const result = await client.processUpdate("p", { descriptionGeneral: "new" });
  assert.equal(result.data.updated, true);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]?.body.industrySelections, { cpc: "12" });
  assert.equal(writes[0]?.body.middleFlowId, "flow");
  assert.equal(writes[0]?.body.processDocId, "doc-p");
});

test("item update preserves core, unit, flow, upstream and reference identity", async () => {
  const { client, writes } = fixture();
  await client.processItemUpdate("p", "i", { val: 4, description: "new" });
  assert.equal(writes.length, 1);
  assert.deepEqual(Object.fromEntries(["id", "core", "process", "unitId", "lciElementId", "upElementId", "isReferenceProduct"].map((key) => [key, writes[0]?.body[key]])), { id: "i", core: "c", process: "p", unitId: "kg", lciElementId: "flow", upElementId: "background", isReferenceProduct: false });
});

test("unsupported identity fields and empty patches fail before network", async () => {
  const { client, writes } = fixture();
  for (const patch of [{}, { id: "other" }, { unitId: "g" }]) await assert.rejects(client.execute("process_item_update", { process_id: "p", item_id: "i", patch }), (error: unknown) => error instanceof EditorClientError && error.kind === "validation");
  assert.equal(writes.length, 0);
});

test("cross-process items and non-drafts are never written", async () => {
  for (const options of [{ itemProcess: "other" }, { status: "process02" }]) {
    const { client, writes } = fixture(options);
    await assert.rejects(client.processItemUpdate("p", "i", { val: 4 }));
    assert.equal(writes.length, 0);
  }
});

test("a success response with unchanged readback fails without retrying", async () => {
  const { client, writes } = fixture({ noOp: true });
  await assert.rejects(client.processItemUpdate("p", "i", { val: 4 }), (error: unknown) => error instanceof EditorClientError && error.code === "update_readback_mismatch" && error.data?.process_id === "p");
  assert.equal(writes.length, 1);
});

test("server authorization failure is propagated without retrying", async () => {
  const { client, writes } = fixture({ reject: true });
  await assert.rejects(client.processUpdate("p", { descriptionGeneral: "new" }));
  assert.equal(writes.length, 1);
});
