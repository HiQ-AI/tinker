import assert from "node:assert/strict";
import test from "node:test";
import { createEditorClient, EditorClientError } from "../src/api.js";
import { fixtureEndpoints } from "./fixtureEnvironment.mjs";

function client(data: unknown) {
  return createEditorClient({ ...fixtureEndpoints("http://127.0.0.1:1"), token: "synthetic-token", fetch: async (input) => new Response(JSON.stringify(
    String(input).includes("/sso/")
      ? { code: 200, data: { user: { id: "synthetic-user", currentTenant: { id: "synthetic-tenant" } } } }
      : { success: true, code: 200, data },
  )) });
}

test("DatasourceInfoVo is normalized once into the stable domain response", async () => {
  const result = await client([{ datasourceId: "ds-1", datasourceName: "User Datasource", datasourceCode: "USER",
    tenantId: "synthetic-tenant", datasourceVersionId: "version-1" }]).datasourcesList();
  assert.deepEqual(result.data.datasources, [{ id: "ds-1", name: "User Datasource", code: "USER", description: null }]);
  assert.deepEqual((await client([]).datasourcesList()).data.datasources, []);
});

test("old DTOs, partial rows and non-array responses cannot masquerade as no access", async () => {
  for (const data of [null, {}, [{ id: "ds-1", name: "Old DTO" }], [{ datasourceId: "ds-1" }],
    [{ datasourceId: "valid", datasourceName: "Valid" }, { datasourceId: "", datasourceName: "Invalid" }]]) {
    await assert.rejects(() => client(data).datasourcesList(), (error: unknown) => error instanceof EditorClientError
      && error.kind === "upstream" && error.code === "datasource_contract_mismatch");
  }
});
