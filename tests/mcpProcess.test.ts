import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { commandCatalog } from "../src/commands.js";

test("the actual stdio MCP adapter exposes the shared nine contracts and executes the native operation", async () => {
  const requests: string[] = [];
  const fixture = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(request.url?.includes("/sso/")
      ? { code: 200, data: { user: { id: "synthetic-user" } } }
      : { success: true, code: 200, data: [{ datasourceId: "synthetic-ds", datasourceName: "Fixture", datasourceCode: "FIX" }] }));
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const address = fixture.address();
  assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}`;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", fileURLToPath(new URL("../src/server.ts", import.meta.url))],
    env: { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      HIQ_EDITOR_TOKEN: "synthetic-token", HIQ_EDITOR_API_KEY: "",
      HIQ_EDITOR_API_URL: `${endpoint}/api/dataset`, HIQ_EDITOR_SSO_USER_INFO_URL: `${endpoint}/api/sso/user/info/current` },
    stderr: "pipe",
  });
  const client = new Client({ name: "editor-contract-fixture", version: "1" });
  try {
    await client.connect(transport);
    const listing = await client.listTools();
    assert.deepEqual(listing.tools.map(({ name, inputSchema, annotations }) => ({ name, inputSchema, readOnly: annotations?.readOnlyHint })),
      commandCatalog().map(({ name, inputSchema, readOnly }) => ({ name, inputSchema, readOnly })));
    const result = await client.callTool({ name: "datasources_list", arguments: {} });
    assert.equal(result.isError, undefined);
    const data = result.structuredContent as { datasources: { id: string; name: string }[] };
    assert.equal(data.datasources[0]?.id, "synthetic-ds");
    assert.equal(data.datasources[0]?.name, "Fixture");
    assert.deepEqual(requests, ["/api/sso/user/info/current?productCode=hiq_square", "/api/dataset/datasourceInfo/getTenantDatasource"]);
  } finally {
    await client.close();
    await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
  }
});
