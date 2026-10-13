import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createEditorClient, EditorClientError } from "../src/api.js";
import { fixtureEndpoints } from "./fixtureEnvironment.mjs";

// Every isolated fixture creates its own dataset; writes cannot target another ID.
function fixture(options: { status?: string; noOp?: boolean; corrupt?: boolean; truncated?: boolean; calculated?: boolean; check?: unknown; noCalculation?: boolean; failure?: "save" | "lost" | "readback" | "calc" | "calcReadback" } = {}) {
  const id = randomUUID();
  let base: Record<string, unknown> = { id, processDocId: randomUUID(), dataAttribution: "ds", statusCode: options.status ?? "process01", description: "old", descriptionGeneral: "old", isCalculated: options.calculated ? 1 : 0, isReleased: null, name: "Name", middleFlowId: "flow", fromUuid: "column-lineage", industrySelections: { cpc: "12" } };
  const writes: Record<string, unknown>[] = [];
  const calculations: string[] = [];
  const ok = (data: unknown) => new Response(JSON.stringify({ success: true, code: "200", data }));
  const client = createEditorClient({ token: "synthetic", ...fixtureEndpoints("http://127.0.0.1:1"), fetch: async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/sso/user/info/current")) return new Response(JSON.stringify({ code: 200, data: { user: { id: "u", currentTenant: { id: "t" } } } }));
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (path.endsWith("/data/getNewDataDetails") && ((options.failure === "readback" && writes.length > 0) || (options.failure === "calcReadback" && calculations.some(p => p.endsWith("/add"))))) throw new Error("isolated readback outage");
    if (path.endsWith("/data/getNewDataDetails")) return ok({ [body.isShow]: body.isShow === "baseInfo" ? base : body.isShow === "processData" ? [{ id: "c", processId: id }] : {} });
    if (path.endsWith("/process/getProcessDataCardsByCore")) return ok({ material: { total: options.truncated ? 2 : 1, records: [{ id: "i", core: "c", process: id, val: 1, unitId: "kg", jsonbData: { preserved: true } }] } });
    if (path.endsWith("/processMap/addOrUp")) {
      assert.equal(body.id, id); writes.push(body);
      if (options.failure === "save") throw new Error("isolated save transport failure");
      if (!options.noOp) base = { ...body, description: body.descriptionGeneral, isCalculated: 0, ...(options.corrupt ? { industrySelections: {} } : {}) };
      if (options.failure === "lost") throw new Error("isolated response lost after save");
      return ok(null);
    }
    if (path.endsWith("/calculation/check") || path.endsWith("/calculation/add")) { calculations.push(path); if (path.endsWith("/add") && options.failure === "calc") throw new Error("isolated calculate failure"); if (path.endsWith("/add") && !options.noCalculation) base.isCalculated = 1; return ok(path.endsWith("/check") ? options.check ?? null : null); }
    throw new Error(`Unexpected fixture request ${path}`);
  } });
  return { id, client, writes, calculations, mutate: () => { base.name = "external edit"; } };
}
const code = (expected: string) => (error: unknown) => error instanceof EditorClientError && error.code === expected;

test("new fixture draft description save preserves full DTO and native alias", async () => {
  const f = fixture({ calculated: true }); const before = await f.client.processShow(f.id);
  const result = await f.client.processUpdate(f.id, { descriptionGeneral: "new" }, String(before.data.snapshot));
  assert.equal(result.data.readback_verified, true); assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0]?.middleFlowId, "flow"); assert.deepEqual(f.writes[0]?.industrySelections, { cpc: "12" });
  assert.equal((result.data.readback as any).base_info.description, "new");
  assert.equal((result.data.native_save_effects as any).lifecycle_projection_verified, false);
  const calc = await f.client.processTrialCalculate(f.id, { force: true });
  assert.equal(calc.data.state_transition_observed, true); assert.equal(calc.data.fresh_result_verified, false);
  assert.equal(f.calculations.length, 2);
});
test("observed changes reject before native save", async () => { const f = fixture(); const shown = await f.client.processShow(f.id); f.mutate(); await assert.rejects(f.client.processUpdate(f.id, { descriptionGeneral: "new" }, String(shown.data.snapshot)), code("edit_snapshot_changed")); assert.equal(f.writes.length, 0); });
test("incomplete cards reject before native save", async () => { const f = fixture({ truncated: true }); const shown = await f.client.processShow(f.id); await assert.rejects(f.client.processUpdate(f.id, { descriptionGeneral: "new" }, String(shown.data.snapshot)), code("edit_snapshot_incomplete")); assert.equal(f.writes.length, 0); });
test("non-draft cannot be saved", async () => { const f = fixture({ status: "process02" }); const shown = await f.client.processShow(f.id); await assert.rejects(f.client.processUpdate(f.id, { descriptionGeneral: "new" }, String(shown.data.snapshot))); assert.equal(f.writes.length, 0); });
test("unchanged or corrupted save readback fails without retry or calculation", async () => { for (const options of [{ noOp: true }, { corrupt: true }]) { const f = fixture(options); const shown = await f.client.processShow(f.id); await assert.rejects(f.client.processUpdate(f.id, { descriptionGeneral: "new" }, String(shown.data.snapshot)), code("update_readback_mismatch")); assert.equal(f.writes.length, 1); assert.equal(f.calculations.length, 0); } });
test("lossy item read contract refuses before POST", async () => { const f = fixture(); await assert.rejects(f.client.processItemUpdate(f.id, "i", { val: 2 }), code("item_edit_read_contract_incomplete")); assert.equal(f.writes.length, 0); });
test("force on previously calculated state calls native check/add but cannot claim freshness", async () => { const f = fixture({ calculated: true }); await assert.rejects(f.client.processTrialCalculate(f.id, { force: true }), code("calculation_freshness_unverified")); assert.equal(f.calculations.length, 2); });
test("native check messages block add unless warnings explicitly allowed", async () => { for (const ignored of [false, true]) { const f = fixture({ check: { message: "issue", ignored } }); await assert.rejects(f.client.processTrialCalculate(f.id, { force: true })); assert.equal(f.calculations.length, 1); } const f = fixture({ check: { message: "warning", ignored: true } }); await f.client.processTrialCalculate(f.id, { force: true, allowWarnings: true }); assert.equal(f.calculations.length, 2); });

test("native add success without state transition cannot claim calculation completion", async () => { const f = fixture({ noCalculation: true }); await assert.rejects(f.client.processTrialCalculate(f.id, { force: true })); assert.equal(f.calculations.length, 2); });

test("save failure, lost response and readback outage never retry or calculate", async () => { for (const failure of ["save", "lost", "readback"] as const) { const f = fixture({ failure }); const shown = await f.client.processShow(f.id); await assert.rejects(f.client.processUpdate(f.id, { descriptionGeneral: "new" }, String(shown.data.snapshot)), code(failure === "readback" ? "update_readback_pending" : "update_outcome_unknown")); assert.equal(f.writes.length, 1); assert.equal(f.calculations.length, 0); } });
test("calculate add failure or readback outage never reports completion or retries add", async () => { for (const failure of ["calc", "calcReadback"] as const) { const f = fixture({ failure }); await assert.rejects(f.client.processTrialCalculate(f.id, { force: true })); assert.equal(f.calculations.filter(p => p.endsWith("/add")).length, 1); } });
