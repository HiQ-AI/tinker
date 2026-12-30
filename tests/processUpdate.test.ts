import assert from "node:assert/strict";
import test from "node:test";
import { createEditorClient, EditorClientError } from "../src/api.js";
import { fixtureEndpoints } from "./fixtureEnvironment.mjs";

function fixture(options: { status?: string; itemProcess?: string; noOp?: boolean; reject?: boolean; calculated?: boolean; legacyReceipt?: boolean } = {}) {
  let base: Record<string, unknown> = { id: "p", processDocId: "doc-p", dataAttribution: "ds", statusCode: options.status ?? "process01", descriptionGeneral: "old", isCalculated: options.calculated ? 1 : 0, name: "Name", middleFlowId: "flow", industrySelections: { cpc: "12" } };
  let item: Record<string, unknown> = { id: "i", core: "c", process: options.itemProcess ?? "p", val: 1, description: "old", lciElementId: "flow", unitId: "kg", upElementId: "background", isReferenceProduct: false };
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const calculations: string[] = [];
  const ok = (data: unknown) => new Response(JSON.stringify({ success: true, code: "200", data }));
  const client = createEditorClient({ token: "synthetic", ...fixtureEndpoints("http://127.0.0.1:1"), fetch: async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/sso/user/info/current")) return new Response(JSON.stringify({ code: 200, data: { user: { id: "u", currentTenant: { id: "t" } } } }));
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (path.endsWith("/data/getNewDataDetails")) return ok({ [body.isShow]: body.isShow === "baseInfo" ? base : body.isShow === "processData" ? [{ id: "c", processId: "p" }] : {} });
    if (path.endsWith("/process/getProcessDataCardsByCore")) return ok({ material: { records: [item] } });
    if (path.endsWith("/processEdit/patch") || path.endsWith("/processEdit/itemPatch")) {
      writes.push({ path, body });
      if (options.reject) return new Response(JSON.stringify({ success: false, code: "403", message: "denied" }), { status: 403 });
      const receipt = { process_id: body.process_id, ...(body.item_id ? { item_id: body.item_id } : {}), updated: !body.validate_only };
      if (options.legacyReceipt) return ok({ ...receipt, calculated: false });
      if (body.item_id && (body.validate_only || Object.entries(body.patch).every(([key, value]) => item[key] === value))) {
        return ok({ ...receipt, written: false, calculated: base.isCalculated === 1 });
      }
      if (!options.noOp) {
        if (body.item_id) item = { ...item, ...body.patch };
        else base = { ...base, ...body.patch };
        base.statusCode = "process01";
        base.isCalculated = 0;
      }
      return ok({ ...receipt, ...(body.item_id ? { written: true } : {}), calculated: false });
    }
    if (path.endsWith("/calculation/check") || path.endsWith("/calculation/add")) { calculations.push(path); if (path.endsWith("/add")) base.isCalculated = 1; return ok(null); }
    throw new Error(`Unexpected fixture request ${path}`);
  } });
  return { client, writes, calculations };
}

test("process update sends only the finite patch and verifies readback", async () => {
  const { client, writes } = fixture();
  const result = await client.processUpdate({ process_id: "p", patch: { descriptionGeneral: "new" } });
  assert.equal(result.data.written, true);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]?.body, { process_id: "p", patch: { descriptionGeneral: "new" } });
  assert.equal((result.data.readback as {base_info: {middleFlowId: string}}).base_info.middleFlowId, "flow");
});

test("item update preserves core, unit, flow, upstream and reference identity", async () => {
  const { client, writes } = fixture();
  await client.processItemUpdate({ process_id: "p", item_id: "i", patch: { val: 4, description: "new" } });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]?.body, { process_id: "p", item_id: "i", require_written: true, patch: { val: 4, description: "new" } });
  const shown = await client.processShow({ process_id: "p" });
  assert.equal((shown.data.items as {unitId: string}[])[0]?.unitId, "kg");
});

test("unsupported identity fields and empty patches fail before network", async () => {
  const { client, writes } = fixture();
  for (const patch of [{}, { id: "other" }, { unitId: "g" }]) await assert.rejects(client.execute("process_item_update", { process_id: "p", item_id: "i", patch }), (error: unknown) => error instanceof EditorClientError && error.kind === "validation");
  assert.equal(writes.length, 0);
});

test("an approved item can be previewed, saved unchanged and then edited", async () => {
  const { client } = fixture({ status: "process05", calculated: true });
  const input = { process_id: "p", item_id: "i", patch: { description: "new" } };
  const preview = await client.processItemUpdate({ ...input, validate_only: true });
  assert.equal(preview.data.written, false);
  const same = await client.processItemUpdate({ ...input, patch: { description: "old" } });
  assert.equal(same.data.written, false);
  assert.equal((same.data.readback as { calculated: boolean }).calculated, true);
  const edited = await client.processItemUpdate(input);
  assert.equal(edited.data.written, true);
  assert.equal((edited.data.readback as { submitted: boolean }).submitted, false);
});

test("item previews and saves require a write receipt and never retry without it", async () => {
  for (const validate_only of [true, false]) {
    const { client, writes } = fixture({ status: "process05", legacyReceipt: true });
    await assert.rejects(client.processItemUpdate({ process_id: "p", item_id: "i", patch: { description: "old" }, validate_only }),
      { code: validate_only ? "validation_contract_mismatch" : "update_contract_mismatch" });
    assert.deepEqual(writes.map(({ body }) => body.require_written), [true]);
  }
});

test("cross-process items and processes under review are never written", async () => {
  for (const options of [{ itemProcess: "other" }, { status: "process02" }]) {
    const { client, writes } = fixture(options);
    await assert.rejects(client.processItemUpdate({ process_id: "p", item_id: "i", patch: { val: 4 } }));
    assert.equal(writes.length, 0);
  }
});

test("a success response with unchanged readback fails without retrying", async () => {
  const { client, writes } = fixture({ noOp: true });
  await assert.rejects(client.processItemUpdate({ process_id: "p", item_id: "i", patch: { val: 4 } }), (error: unknown) => error instanceof EditorClientError && error.code === "update_readback_mismatch" && error.data?.process_id === "p");
  assert.equal(writes.length, 1);
});

test("server authorization failure is propagated without retrying", async () => {
  const { client, writes } = fixture({ reject: true });
  await assert.rejects(client.processUpdate({ process_id: "p", patch: { descriptionGeneral: "new" } }));
  assert.equal(writes.length, 1);
});


test("editing a calculated item invalidates its result and trial performs a fresh calculation", async () => {
 const { client, writes, calculations } = fixture({ calculated: true });
 await client.processItemUpdate({ process_id: "p", item_id: "i", patch: { val: 7 } });
 const result = await client.processTrialCalculate({ process_id: "p" });
 assert.equal(writes.length, 1);
 assert.equal(result.data.calculated, true);
 assert.equal(result.data.reused, undefined);
 assert.equal(calculations.length, 2);
});
