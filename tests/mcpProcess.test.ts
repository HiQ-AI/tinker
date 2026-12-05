import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { commandCatalog } from "../src/commands.js";
import { fixtureEnvironment } from "./fixtureEnvironment.mjs";

test("the actual stdio MCP adapter exposes the shared contracts and executes the native operation", async () => {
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
  const home = await mkdtemp(join(tmpdir(), "hiq-editor-mcp-fixture-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", fileURLToPath(new URL("../src/server.ts", import.meta.url))],
    env: fixtureEnvironment(endpoint, home),
    stderr: "pipe",
  });
  const client = new Client({ name: "editor-contract-fixture", version: "1" });
  try {
    await client.connect(transport);
    const listing = await client.listTools();
    assert.deepEqual(listing.tools.map(({ name, inputSchema, annotations }) => ({ name, inputSchema, readOnly: annotations?.readOnlyHint })),
      commandCatalog().filter(({ name }) => !["person_create", "source_create", "source_attach"].includes(name)).map(({ name, inputSchema, readOnly }) => ({ name, inputSchema, readOnly })));
    const result = await client.callTool({ name: "datasources_list", arguments: {} });
    assert.equal(result.isError, undefined);
    const data = result.structuredContent as { items: { id: string; name: string }[] };
    assert.equal(data.items[0]?.id, "synthetic-ds");
    assert.equal(data.items[0]?.name, "Fixture");
    assert.deepEqual(requests, ["/api/sso/user/info/current?productCode=hiq_square", "/api/dataset/datasourceInfo/getTenantDatasource"]);
  } finally {
    await client.close();
    await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
    await rm(home, { recursive: true, force: true });
  }
});
