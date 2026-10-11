import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ExcelJS from "exceljs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createEditorClient, EditorClientError } from "../src/api.js";

type Mode = "lost-response" | "business-error" | "missing-receipt" | "malformed-receipt" | "readback-failure" | "missing-item";
// Optional candidate reception runs these same HTTP failure fixtures against
// the actual compiled entries. It never changes the localhost service target.
const nativeBundle = process.env.HIQ_EDITOR_TEST_NATIVE_BUNDLE;
const codes: Record<Mode, string> = {
  "lost-response": "import_outcome_unknown", "missing-receipt": "import_result_missing",
  "readback-failure": "import_readback_pending", "missing-item": "data_item_readback_missing",
  "malformed-receipt": "import_contract_mismatch",
  "business-error": "import_outcome_unknown",
};

for (const mode of Object.keys(codes) as Mode[]) {
  test(`import outcome: ${mode} retains known facts through API, actual CLI and stdio MCP`, async () => {
    // Only the HTTP protocol and clients are real. This server simulates writes;
    // no database commit or production business service is exercised.
    const directory = await mkdtemp(join(tmpdir(), "editor-outcome-"));
    const file = join(directory, "upr.xlsx");
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("基本信息").addRows([["字段名", "示例"], ["产品", "PP"], ["参考产品", "PP"], ["LCI方法", "CUT_OFF"]]);
    workbook.addWorksheet("P-test").addRows([["数据项名称", "数据项分类", "单位名称"], ["PP", "产品", "kg"]]);
    await writeFile(file, Buffer.from(await workbook.xlsx.writeBuffer()));
    let imports = 0;
    const server = createServer(async (request, response) => {
      const url = new URL(request.url!, "http://fixture.invalid");
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const send = (data: unknown, status = 200) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: status, success: status === 200, data }));
      };
      if (url.pathname.endsWith("/sso/user/info/current")) return send({ user: { id: "fixture-user" } });
      if (url.pathname.endsWith("/getTenantDatasource")) return send([{ datasourceId: "ds", datasourceName: "Fixture" }]);
      if (url.pathname.endsWith("/getPageElementBykeyword")) return send([{ id: "element-PP", name: "PP" }]);
      if (url.pathname.endsWith("/flow/choose/list")) return send([{ id: "flow", name: "PP", flowType: "PRODUCT_FLOW", unitName: "kg" }]);
      if (url.pathname.endsWith("/flow/manage/attribute/list")) return send([{ id: "property", unitName: "kg", val: 1, isReferenceFlowProperty: true }]);
      if (url.pathname.includes("/excelImportUpr/")) {
        imports++;
        if (mode === "lost-response") return request.socket.destroy();
        if (mode === "business-error") {
          response.writeHead(200, { "content-type": "application/json" });
          return response.end(JSON.stringify({ code: 500, msg: "Import failed after write", data: null }));
        }
        return send(mode === "missing-receipt" ? null : { processId: "receipt-process", processName: "PP", created: mode === "malformed-receipt" ? "true" : true, hasSensitive: false, items: [] });
      }
      if (url.pathname.endsWith("/getNewDataDetails")) {
        if (mode === "readback-failure") return send(null, 503);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(body.processId, "receipt-process");
        if (body.isShow === "baseInfo") return send({ baseInfo: { id: "receipt-process", name: "PP" } });
        if (body.isShow === "managerInfo") return send({ managerInfo: {} });
        return send({ processData: [{ id: "core" }] });
      }
      if (url.pathname.endsWith("/getProcessDataCardsByCore")) return send({ products: { records: [{ id: "item", elementName: "PP" }], total: 1 } });
      send(null, 404);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const input = { file_path: file, datasource: "ds", product_category_code: "123" };
    const env = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      HIQ_EDITOR_TOKEN: "synthetic-token", HIQ_EDITOR_API_KEY: "", HIQ_EDITOR_API_URL: `${endpoint}/api/dataset`,
      HIQ_EDITOR_SSO_USER_INFO_URL: `${endpoint}/api/sso/user/info/current` };
    function check(error: { kind?: string; code?: string | null; message: string; data?: Record<string, unknown> }) {
      assert.equal(error.code, codes[mode]);
      assert.match(error.message, /Do not repeat upr_import/);
      const known = mode === "readback-failure" || mode === "missing-item" || mode === "malformed-receipt";
      assert.equal(error.data?.process_id, known ? "receipt-process" : null);
      if (known) assert.match(error.message, /receipt-process/);
      if (mode === "business-error") {
        assert.equal(error.kind, "upstream");
        assert.equal(error.data?.upstream_kind, "validation");
        assert.equal(error.data?.upstream_code, "500");
      }
    }
    try {
      const api = createEditorClient({ token: "synthetic-token", apiUrl: env.HIQ_EDITOR_API_URL, ssoUserInfoUrl: env.HIQ_EDITOR_SSO_USER_INFO_URL });
      await assert.rejects(api.uprImport(input), (error: unknown) => {
        assert.ok(error instanceof EditorClientError);
        check(error as EditorClientError & { data?: Record<string, unknown> });
        return true;
      });
      const child = spawn(nativeBundle ? join(nativeBundle, "bin/hiq-editor") : process.execPath,
        [...(nativeBundle ? [] : ["--import", "tsx", fileURLToPath(new URL("../src/cli.ts", import.meta.url))]),
        "call", "upr_import", "--args", JSON.stringify(input), "--json"], { env, stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "", stdout = "";
      child.stderr.on("data", data => { stderr += data; }); child.stdout.on("data", data => { stdout += data; });
      assert.notEqual(await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); }), 0);
      assert.equal(stdout, "");
      check(JSON.parse(stderr));
      const transport = new StdioClientTransport({ command: nativeBundle ? join(nativeBundle, "bin/hiq-editor-mcp") : process.execPath,
        args: nativeBundle ? [] : ["--import", "tsx", fileURLToPath(new URL("../src/server.ts", import.meta.url))], env, stderr: "pipe" });
      const mcp = new Client({ name: "import-outcome-fixture", version: "1" });
      try {
        await mcp.connect(transport);
        const result = await mcp.callTool({ name: "upr_import", arguments: input });
        assert.equal(result.isError, true);
        check(result.structuredContent as unknown as Parameters<typeof check>[0]);
      } finally { await mcp.close(); }
      assert.equal(imports, 3, "each explicitly requested import runs once, never automatically replayed");
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });
}
