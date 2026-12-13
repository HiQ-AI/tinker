// Candidate and release reception on the actual runner OS, without business services.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import spawn from 'cross-spawn';
import { tsImport } from 'tsx/esm/api';
import { fixtureEnvironment } from '../tests/fixtureEnvironment.mjs';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
const artifacts = resolve(process.argv[2] ?? 'dist-bin');
const platform = `${process.platform}-${process.arch}`;
const extension = process.platform === 'win32' ? '.exe' : '';
const receiptPath = join(artifacts, `hiq-editor-${platform}.manifest.json`);
const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
assert.equal(receipt.platform, platform, 'Reception requires the actual target OS/architecture');
assert.equal(receipt.dependencyNotices.complete, true);
assert.deepEqual(receipt.dependencyNotices.missing, []);
const archive = await readFile(join(artifacts, receipt.archive.file));
assert.equal(archive.length, receipt.archive.bytes);
assert.equal(createHash('sha256').update(archive).digest('hex'), receipt.archive.sha256);
const scratch = await mkdtemp(join(tmpdir(), 'hiq-editor-native-smoke-'));
const home = join(scratch, 'home 用户');
await mkdir(home);
const extractionEnv = fixtureEnvironment('http://127.0.0.1:1', home);
await execute('tar', ['-xzf', join(artifacts, receipt.archive.file), '-C', scratch], { env: extractionEnv });
const bundle = join(scratch, receipt.archive.rootDirectory);
const { archive: _archive, ...internal } = receipt;
assert.deepEqual(JSON.parse(await readFile(join(bundle, 'manifest.json'), 'utf8')), internal);
const cli = join(bundle, 'bin', `hiq-editor${extension}`);
const commands = join(home, 'commands with spaces');
const runtime = join(home, 'managed runtime');
const credentials = join(home, '.config/hiq-editor/credentials.json');
await mkdir(dirname(credentials), { recursive: true });
await writeFile(credentials, 'synthetic damaged login must remain');
const material = join(home, 'preserved workbook.xlsx');
await writeFile(material, 'synthetic original material');
const requests = [];
let servedReceipt = receipt, servedArchive = archive;
const server = createServer((request, response) => {
  requests.push(request.url);
  let data;
  if (request.url.endsWith('.tar.gz')) return response.end(servedArchive);
  if (request.url.endsWith('.manifest.json')) data = servedReceipt;
  else if (request.url.endsWith('latest.json')) data = { schemaVersion: 1, version: receipt.version };
  else if (request.url.includes('/sso/')) {
    assert.equal(request.headers.authorization, 'Bearer synthetic-token');
    data = { code: 200, data: { user: { id: 'synthetic-user' } } };
  } else if (request.url.includes('/getTenantDatasource')) {
    assert.equal(request.headers.authorization, 'Bearer synthetic-token');
    assert.equal(request.headers.userid, 'synthetic-user');
    data = { code: 200, success: true, data: [{ datasourceId: 'fixture', datasourceName: 'Fixture' }] };
  } else { response.statusCode = 404; return response.end('{}'); }
  response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(data));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const env = fixtureEnvironment(endpoint, home);
const run = (file, args, selectedEnv = env, timeout = 60_000) => new Promise((resolve, reject) => {
  // Reuse the SDK's mature Windows .cmd spawning dependency rather than quote
  // a command string ourselves. This also executes the actual installed shim.
  const started = Date.now();
  const child = spawn(file, args, { env: selectedEnv, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  child.once('error', reject);
  child.once('close', (code, signal) => code === 0 ? resolve({ stdout, stderr })
    : reject(Object.assign(new Error('Native reception command failed'),
      { command: file, args, code, signal, elapsedMs: Date.now() - started, stdout, stderr })));
});
const json = async (file, args, selectedEnv = env) => JSON.parse((await run(file, args, selectedEnv)).stdout);
const evidence = [];
try {
  assert.equal((await run(cli, ['version'])).stdout.trim(), receipt.version);
  const catalog = await json(cli, ['list', '--schema', '--json']);
  const { COMMAND_NAMES } = await tsImport('../src/operations.ts', import.meta.url);
  assert.deepEqual(catalog.map(({ name }) => name), COMMAND_NAMES);
  const doctor = await json(cli, ['doctor', '--offline', '--json'], { ...env, HIQ_EDITOR_API_KEY: 'synthetic-conflict' });
  assert.equal(doctor.bundle.payloadSha256, receipt.payloadSha256);
  assert.equal(requests.length, 0);
  evidence.push('actual native version, operation catalog and complete offline receipt');
  const bootstrapHome = join(scratch, 'bootstrap home 用户');
  await mkdir(bootstrapHome);
  const bootstrapEnv = fixtureEnvironment(endpoint, bootstrapHome);
  const bootstrapCommands = join(bootstrapHome, 'commands with spaces');
  const bootstrapRuntime = join(bootstrapHome, 'managed runtime');
  const scripts = dirname(fileURLToPath(import.meta.url));
  // Bootstrap includes a download with its own 300-second limit, archive
  // verification and installation; its outer deadline must cover that work.
  if (process.platform === 'win32') {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', join(scripts, 'install.ps1'),
      '-Source', endpoint, '-Version', receipt.version, '-Directory', bootstrapCommands,
      '-InstallRoot', bootstrapRuntime, '-Agent', 'all'], bootstrapEnv, 360_000);
  } else {
    await run('/bin/sh', [join(scripts, 'install.sh'), '--source', endpoint, '--version', receipt.version,
      '--directory', bootstrapCommands, '--install-root', bootstrapRuntime, '--agent', 'all'], bootstrapEnv, 360_000);
  }
  const bootstrapped = join(bootstrapCommands, process.platform === 'win32' ? 'hiq-editor.cmd' : 'hiq-editor');
  assert.equal((await json(bootstrapped, ['doctor', '--offline', '--json'], bootstrapEnv)).bundle.payloadSha256, receipt.payloadSha256);
  assert.equal((await json(bootstrapped, ['uninstall', '--directory', bootstrapCommands, '--install-root', bootstrapRuntime, '--yes', '--json'], bootstrapEnv)).uninstalled, true);
  evidence.push('actual OS bootstrap download/receipt/install/uninstall from localhost in a separate disposable HOME');
  const installArgs = ['install', '--directory', commands, '--install-root', runtime, '--agent', 'all', '--release-receipt', receiptPath, '--json'];
  assert.equal((await json(cli, installArgs)).replayed, false);
  assert.equal((await json(cli, installArgs)).replayed, true);
  const installed = join(commands, process.platform === 'win32' ? 'hiq-editor.cmd' : 'hiq-editor');
  assert.equal((await run(installed, ['version'])).stdout.trim(), receipt.version);
  let current = await realpath(join(runtime, 'current'));
  for (const host of ['.agents', '.claude', '.workbuddy']) {
    assert.equal(await realpath(join(home, host, 'skills/hiq-editor/SKILL.md')), join(current, 'app/assets/hiq-editor/SKILL.md'));
  }
  evidence.push('installed native launcher, idempotent receipt-bound installation and all three host Skill registrations');
  const transport = new StdioClientTransport({ command: join(commands, process.platform === 'win32' ? 'hiq-editor-mcp.cmd' : 'hiq-editor-mcp'), env, stderr: 'pipe' });
  const mcp = new Client({ name: 'native-reception-fixture', version: '1' });
  try {
    await mcp.connect(transport);
    const tools = await mcp.listTools();
    assert.deepEqual(tools.tools.map(({ name, inputSchema, annotations }) => ({ name, inputSchema, readOnly: annotations.readOnlyHint })),
      catalog.filter(({ name }) => !['person_create', 'source_create', 'source_attach'].includes(name)).map(({ name, inputSchema, readOnly }) => ({ name, inputSchema, readOnly })));
    const result = await mcp.callTool({ name: 'datasources_list', arguments: {} });
    assert.equal(result.structuredContent.items[0].id, 'fixture');
  } finally { await mcp.close(); }
  evidence.push('actual compiled stdio MCP contracts and read-only operation against localhost synthetic SSO/Dataset');
  const upgradeArgs = ['upgrade', '--source', endpoint, '--target-version', receipt.version, '--install-root', runtime, '--json'];
  assert.equal((await json(installed, [...upgradeArgs, '--check'])).changeAvailable, false);
  assert.equal((await json(installed, [...upgradeArgs, '--yes'])).replayed, true);
  // A different, fully receipted fixture payload exercises a real switch and
  // cleanup on each OS. Its version and native binaries are deliberately the
  // same; this is resource-upgrade reception, not another published release.
  const next = join(scratch, 'next-fixture');
  await cp(bundle, next, { recursive: true });
  await writeFile(join(next, 'app/assets/hiq-editor/SKILL.md'),
    `${await readFile(join(next, 'app/assets/hiq-editor/SKILL.md'), 'utf8')}\nSynthetic upgrade fixture resource.\n`);
  const files = [];
  async function inventory(relative = '') {
    for (const entry of await readdir(join(next, relative), { withFileTypes: true })) {
      const file = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await inventory(file);
      else if (file !== 'manifest.json') files.push({ file,
        sha256: createHash('sha256').update(await readFile(join(next, file))).digest('hex'), bytes: (await stat(join(next, file))).size });
    }
  }
  await inventory(); files.sort((a, b) => a.file.localeCompare(b.file, 'en'));
  const fingerprint = createHash('sha256');
  for (const file of files) fingerprint.update(`${file.file}\0${file.sha256}\0${file.bytes}\n`);
  const payloadSha256 = fingerprint.digest('hex');
  const rootDirectory = `hiq-editor-${receipt.version}-${payloadSha256.slice(0, 12)}-${platform}`;
  const nextDirectory = join(scratch, rootDirectory);
  await rename(next, nextDirectory);
  const nextInternal = { ...internal, files, payloadSha256,
    skill: { ...internal.skill, sha256: files.find(file => file.file === internal.skill.file).sha256 } };
  await writeFile(join(nextDirectory, 'manifest.json'), JSON.stringify(nextInternal));
  const nextArchive = join(scratch, 'next-fixture.tar.gz');
  await execute('tar', ['-czf', nextArchive, '-C', scratch, rootDirectory], { env });
  servedArchive = await readFile(nextArchive);
  servedReceipt = { ...nextInternal, archive: { ...receipt.archive, rootDirectory,
    bytes: servedArchive.length, sha256: createHash('sha256').update(servedArchive).digest('hex') } };
  assert.equal((await json(installed, [...upgradeArgs, '--check'])).changeAvailable, true);
  const previous = current;
  const switched = await json(installed, [...upgradeArgs, '--yes']);
  assert.equal(switched.upgraded, true); assert.ok(switched.removed.includes(previous));
  current = await realpath(join(runtime, 'current'));
  assert.notEqual(current, previous);
  await assert.rejects(stat(previous), { code: 'ENOENT' });
  assert.equal((await json(installed, ['doctor', '--offline', '--json'])).bundle.payloadSha256, payloadSha256);
  evidence.push('installed launcher upgrade check/replay, actual fixture payload switch and old payload cleanup using localhost');
  const changed = join(current, 'user-owned.xlsx');
  await writeFile(changed, 'preserved changed payload');
  const uninstallArgs = ['uninstall', '--directory', commands, '--install-root', runtime, '--yes', '--json'];
  await assert.rejects(run(installed, uninstallArgs), error => String(error.stderr).includes('INVALID_BUNDLE'));
  assert.equal(await readFile(changed, 'utf8'), 'preserved changed payload');
  await rm(changed);
  assert.equal((await json(installed, uninstallArgs)).uninstalled, true);
  assert.equal(await readFile(credentials, 'utf8'), 'synthetic damaged login must remain');
  assert.equal(await readFile(material, 'utf8'), 'synthetic original material');
  evidence.push('installed launcher uninstall, modified payload rejection and preservation of user configuration/material');
  console.log(JSON.stringify({ ok: true, platform, version: receipt.version, sourceCommit: receipt.source.commit,
    archiveSha256: receipt.archive.sha256, payloadSha256: receipt.payloadSha256, inventoryFiles: receipt.files.length,
    evidence, bundle, isolatedHome: home }, null, 2));
} finally {
  await new Promise(resolve => server.close(resolve));
}
