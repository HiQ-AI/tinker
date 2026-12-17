/** Editor-specific assembly using the mature LCA native bundle/notice pattern. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { nativeGraphInput, nativeArchiveTool } from './native-build-paths.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const bunVersion = '1.4.2';
const targets = {
  'darwin-arm64': 'bun-darwin-arm64', 'darwin-x64': 'bun-darwin-x64-baseline',
  'linux-x64': 'bun-linux-x64-baseline', 'linux-arm64': 'bun-linux-arm64',
  'win32-x64': 'bun-windows-x64-baseline',
};
const { values } = parseArgs({ options: { bun: { type: 'string' }, platform: { type: 'string', multiple: true }, 'output-dir': { type: 'string' }, 'bun-license': { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
if (values.help) {
  console.log('node scripts/build-native.mjs [--bun OFFICIAL_BUN_1.4.2] [--platform PLATFORM] [--output-dir NEW_DIRECTORY] [--bun-license PINNED_LICENSE]');
  process.exit(0);
}
const bun = values.bun ? path.resolve(values.bun) : 'bun';
if (execFileSync(bun, ['--version'], { encoding: 'utf8' }).trim() !== bunVersion) throw new Error(`Build requires official Bun ${bunVersion}`);
const selected = values.platform ?? Object.keys(targets);
if (new Set(selected).size !== selected.length || selected.some(platform => !targets[platform])) throw new Error('Unknown or repeated native target');
const output = path.resolve(values['output-dir'] ?? path.join(root, 'dist-bin'));
// Never recursively delete a user-selected build directory.
await mkdir(output);
execFileSync(process.execPath, [path.join(root, 'scripts/stamp-version.mjs')]);
const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/.test(metadata.version) || metadata.version !== lock.version || metadata.version !== lock.packages[''].version) throw new Error('Package/lock release version mismatch');
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const snapshot = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim() ? 'working-tree-snapshot' : 'committed';
async function sha256(file) {
  const digest = createHash('sha256'); for await (const bytes of createReadStream(file)) digest.update(bytes); return digest.digest('hex');
}
async function inventory(directory) {
  const files = [];
  async function visit(relative = '') {
    for (const item of await readdir(path.join(directory, relative), { withFileTypes: true })) {
      const file = relative ? `${relative}/${item.name}` : item.name;
      if (item.name.startsWith('.env')) throw new Error(`Environment files are outside the native payload: ${file}`);
      if (item.isDirectory()) await visit(file);
      else if (item.isFile()) files.push({ file, sha256: await sha256(path.join(directory, file)), bytes: (await stat(path.join(directory, file))).size });
      else throw new Error(`Unsupported native payload entry: ${file}`);
    }
  }
  await visit(); return files.sort((a, b) => a.file.localeCompare(b.file, 'en'));
}
function fingerprint(files) { const digest = createHash('sha256'); for (const file of files) digest.update(`${file.file}\0${file.sha256}\0${file.bytes}\n`); return digest.digest('hex'); }
const sourceFiles = [];
for (const directory of ['src', 'assets', 'scripts']) for (const item of await inventory(path.join(root, directory))) sourceFiles.push({ ...item, file: `${directory}/${item.file}` });
for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'INSTALL.md', 'LICENSE', 'NOTICE']) sourceFiles.push({ file, sha256: await sha256(path.join(root, file)), bytes: (await stat(path.join(root, file))).size });
sourceFiles.sort((a, b) => a.file.localeCompare(b.file, 'en'));
const sourceSha256 = fingerprint(sourceFiles);
const scratch = await mkdtemp(path.join(tmpdir(), 'hiq-editor-native-'));
try {
  const graphs = [], applications = [];
  for (const name of ['cli', 'server']) {
    const input = path.join(scratch, `${name}.js`), graph = path.join(scratch, `${name}.graph.json`);
    execFileSync(bun, ['build', '--target=bun', '--production', '--no-env-file', '--define=HIQ_EDITOR_STANDALONE=true', `--metafile=${graph}`, path.join(root, `src/${name}.ts`), '--outfile', input], { cwd: scratch, stdio: 'inherit' });
    graphs.push(JSON.parse(await readFile(graph, 'utf8'))); applications.push({ name, path: input });
  }
  const dependencies = new Map();
  for (const graph of graphs) for (const input of Object.keys(graph.inputs)) {
    const absolute = path.resolve(scratch, nativeGraphInput(input)).replaceAll('\\', '/');
    if (process.platform === 'win32' && (absolute.match(/[A-Za-z]:/g)?.length ?? 0) > 1)
      throw new Error(`Invalid Bun metafile input ${JSON.stringify(input)} resolved to ${absolute}`);
    const match = absolute.match(/^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))(?:\/|$)/);
    if (match) dependencies.set(match[1], match[2]);
  }
  const dependencyInfo = [], notices = path.join(scratch, 'notices');
  const supplemental = JSON.parse(await readFile(path.join(root, 'scripts/licenses/provenance.json'), 'utf8'));
  for (const [directory, name] of [...dependencies].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const info = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
    const lockPath = path.relative(root, directory).split(path.sep).join('/');
    if (!lockPath.startsWith('node_modules/') || info.version !== lock.packages[lockPath]?.version) throw new Error(`Compiled dependency differs from the exact lock: ${directory}`);
    const destination = path.join(notices, lockPath);
    let count = 0;
    for (const item of await readdir(directory, { withFileTypes: true })) if (item.isFile() && /^(license|licence|copying|notice|copyright)/i.test(item.name)) {
      await mkdir(destination, { recursive: true }); await copyFile(path.join(directory, item.name), path.join(destination, item.name)); count++;
    }
    let noticeSource;
    if (!count) {
      const record = supplemental.find(item => item.name === name && item.version === info.version);
      if (record) {
        const source = path.join(root, 'scripts/licenses', record.file);
        if (await sha256(source) !== record.sha256) throw new Error(`Pinned supplemental notice differs: ${name}@${info.version}`);
        await mkdir(destination, { recursive: true }); await copyFile(source, path.join(destination, 'LICENSE'));
        noticeSource = record.source; count++;
      }
    }
    if (!count) {
      throw new Error(`Compiled dependency has no license notice: ${name}@${info.version}`);
    }
    dependencyInfo.push({ name, version: info.version, license: info.license ?? null, lockPath, notices: `licenses/${lockPath}`, ...(noticeSource ? { noticeSource } : {}) });
  }
  const bunLicenseSource = `https://raw.githubusercontent.com/oven-sh/bun/bun-v${bunVersion}/LICENSE.md`;
  const bunLicenseHash = 'b9caf52728691b4057e371232c221a132883198be2f3d2ddf92c90404c984b1a';
  let bunLicense;
  if (values['bun-license']) bunLicense = await readFile(path.resolve(values['bun-license']));
  else { const response = await fetch(bunLicenseSource, { signal: AbortSignal.timeout(30_000) }); if (!response.ok) throw new Error(`Official Bun license returned HTTP ${response.status}`); bunLicense = new Uint8Array(await response.arrayBuffer()); }
  if (createHash('sha256').update(bunLicense).digest('hex') !== bunLicenseHash) throw new Error('Pinned Bun license SHA-256 differs');
  const bunBinary = values.bun ? bun : execFileSync('which', [bun], { encoding: 'utf8' }).trim();
  const runtime = { name: 'bun', version: bunVersion, source: `https://github.com/oven-sh/bun/releases/tag/bun-v${bunVersion}`, binarySha256: await sha256(bunBinary) };
  for (const platform of selected) {
    const win = platform === 'win32-x64', ext = win ? '.exe' : '', bundle = path.join(scratch, `payload-${platform}`);
    await mkdir(path.join(bundle, 'bin'), { recursive: true });
    for (const application of applications) {
      const name = application.name === 'cli' ? 'tinker' : 'tinker-mcp', binary = path.join(bundle, `bin/${name}${ext}`);
      // Bun's native option uses the already verified compiler runtime on the
      // same platform. Other targets use Bun's official cross-compile download.
      const runtimePath = platform === `${process.platform}-${process.arch}` ? [`--compile-executable-path=${bunBinary}`] : [];
      execFileSync(bun, ['build', '--compile', '--target', targets[platform], ...runtimePath, '--no-env-file', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', application.path, '--outfile', binary], { cwd: scratch, stdio: 'inherit' });
      await chmod(binary, 0o755);
      if (platform.startsWith('darwin-')) {
        if (process.platform === 'darwin') execFileSync('codesign', ['--force', '--sign', '-', binary]);
        else execFileSync('rcodesign', ['sign', binary], { stdio: 'inherit' });
      }
    }
    if (!win) {
      for (const [alias, command] of [['hiq-editor', 'tinker'], ['hiq-editor-mcp', 'tinker-mcp']]) {
        await writeFile(path.join(bundle, `bin/${alias}`), `#!/bin/sh
printf '%s\\n' '${alias} 已改名 ${command}' >&2
launcher=$0
if [ -L "$launcher" ]; then launcher=$(readlink "$launcher"); fi
exec "$(dirname "$launcher")/${command}" "$@"
`, { mode: 0o755 });
      }
    } else {
      await copyFile(path.join(bundle, 'bin/tinker.exe'), path.join(bundle, 'bin/hiq-editor.exe'));
      await writeFile(path.join(bundle, 'bin/hiq-editor.cmd'), '@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n(goto) 2>nul & "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0runtime-lifecycle.ps1" %*\r\n');
      await writeFile(path.join(bundle, 'bin/tinker.cmd'), '@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n(goto) 2>nul & "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0tinker.ps1" %*\r\n');
      await copyFile(path.join(bundle, 'bin/tinker-mcp.exe'), path.join(bundle, 'bin/hiq-editor-mcp.exe'));
      await writeFile(path.join(bundle, 'bin/tinker-mcp.cmd'), '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%~dp0tinker-mcp.exe" %*\r\n');
      await writeFile(path.join(bundle, 'bin/hiq-editor-mcp.cmd'), '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%~dp0hiq-editor-mcp.exe" %*\r\n');
      for (const name of ['tinker', 'runtime-lifecycle']) await copyFile(path.join(root, 'scripts/runtime-lifecycle.ps1'), path.join(bundle, `bin/${name}.ps1`));
    }
    await mkdir(path.join(bundle, 'app'), { recursive: true });
    await writeFile(path.join(bundle, 'app/package.json'), JSON.stringify({ ...metadata, name: '@hiq-ai/hiq-editor' }));
    await copyFile(path.join(root, 'package-lock.json'), path.join(bundle, 'app/package-lock.json'));
    for (const name of ['tinker', 'hiq-editor']) await cp(path.join(root, 'assets/tinker'), path.join(bundle, 'app/assets', name), { recursive: true });
    for (const file of ['LICENSE', 'NOTICE', 'INSTALL.md']) await copyFile(path.join(root, file), path.join(bundle, file));
    await copyFile(path.join(root, 'scripts', win ? 'install.ps1' : 'install.sh'), path.join(bundle, win ? 'install.ps1' : 'install.sh'));
    await cp(notices, path.join(bundle, 'licenses'), { recursive: true });
    await mkdir(path.join(bundle, 'licenses/bun'), { recursive: true }); await writeFile(path.join(bundle, 'licenses/bun/LICENSE.md'), bunLicense);
    const licenses = (await inventory(bundle)).filter(item => item.file.startsWith('licenses/') || ['LICENSE', 'NOTICE'].includes(item.file));
    const dependencyNotices = { complete: true, missing: [] };
    await writeFile(path.join(bundle, 'LICENSES.json'), `${JSON.stringify({ schemaVersion: 1, dependencyNotices, files: licenses, dependencies: dependencyInfo }, null, 2)}\n`);
    const files = await inventory(bundle), payloadSha256 = fingerprint(files), rootName = `hiq-editor-${metadata.version}-${payloadSha256.slice(0, 12)}-${platform}`;
    const manifest = { schemaVersion: 1, name: '@hiq-ai/hiq-editor', version: metadata.version, platform, payloadSha256,
      executables: { cli: { file: `bin/hiq-editor${ext}`, sha256: await sha256(path.join(bundle, `bin/hiq-editor${ext}`)) }, mcp: { file: `bin/hiq-editor-mcp${ext}`, sha256: await sha256(path.join(bundle, `bin/hiq-editor-mcp${ext}`)) } },
      runtime, skill: { file: 'app/assets/hiq-editor/SKILL.md', sha256: await sha256(path.join(bundle, 'app/assets/hiq-editor/SKILL.md')) },
      source: { commit: sourceCommit, snapshot, sha256: sourceSha256, files: sourceFiles }, dependencies: dependencyInfo, dependencyNotices, files,
      constraints: ['SSO and the Editor backend/data permissions are external prerequisites.', 'Actual reception is required per target OS.', 'Backend DTO/import receipt deployment is unverified; native installation does not prove business integration.'] };
    await writeFile(path.join(bundle, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const namedBundle = path.join(scratch, rootName); await rename(bundle, namedBundle);
    const archive = path.join(output, `hiq-editor-${platform}.tar.gz`);
    // Git Bash's GNU tar interprets D: as a remote archive host. Use Windows' native bsdtar.
    const archiveTool = nativeArchiveTool();
    execFileSync(archiveTool, ['-czf', archive, '-C', scratch, rootName], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    const receipt = { ...manifest, archive: { file: path.basename(archive), rootDirectory: rootName, sha256: await sha256(archive), bytes: (await stat(archive)).size } };
    await writeFile(path.join(output, `hiq-editor-${platform}.manifest.json`), `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(JSON.stringify({ platform, version: metadata.version, archive: receipt.archive, archiveTool, inventoryFiles: files.length, dependencyNotices }));
  }
  const inputs = [];
  for (const application of applications) {
    const name = `hiq-editor-${metadata.version}.${application.name}.application.js`;
    await copyFile(application.path, path.join(output, name)); inputs.push({ file: name, sha256: await sha256(application.path), bytes: (await stat(application.path)).size });
  }
  await writeFile(path.join(output, 'RELINK.md'), `# Bun/JavaScriptCore relinking\n\nThese flattened inputs are the exact JavaScript compiled into the CLI and MCP by Bun ${bunVersion}. They are separate release downloads, not installation dependencies. Input receipts:\n\n\`\`\`json\n${JSON.stringify(inputs, null, 2)}\n\`\`\`\n\nRead the versioned [Bun license and JavaScriptCore relink instructions](${bunLicenseSource}), obtain [the matching source](https://github.com/oven-sh/bun/tree/bun-v${bunVersion}), and build a modified Bun runtime using its native sync-webkit-source/build:local workflow. Compile each input with that runtime:\n\n\`\`\`sh\nbun build --compile --target=bun-TARGET --no-env-file --no-compile-autoload-dotenv --no-compile-autoload-bunfig INPUT.application.js --outfile EXECUTABLE\n\`\`\`\n\nRetain the bundle's physical app/Skill and license files beside bin/. A rebuilt executable changes its receipt identity: keep it in a separate local bundle rather than overwriting a verified managed version. No user credentials or customer data are in these inputs.\n`);
  await writeFile(path.join(output, 'latest.json'), `${JSON.stringify({ schemaVersion: 1, version: metadata.version })}\n`);
  await copyFile(path.join(root, 'scripts/install.sh'), path.join(output, 'install.sh'));
  const sums = [];
  for (const item of await readdir(output, { withFileTypes: true })) if (item.isFile() && item.name !== 'checksums.txt') sums.push(`${await sha256(path.join(output, item.name))}  ${item.name}`);
  await writeFile(path.join(output, 'checksums.txt'), `${sums.sort().join('\n')}\n`);
  for (const file of sourceFiles) if (await sha256(path.join(root, file.file)) !== file.sha256) throw new Error(`Source changed during assembly: ${file.file}; discard this candidate`);
} finally { await rm(scratch, { recursive: true, force: true }); }
