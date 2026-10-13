import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { win32 } from 'node:path';
import { fixtureEnvironment } from './fixtureEnvironment.mjs';
import { nativeGraphInput, nativeArchiveTool } from '../scripts/native-build-paths.mjs';
import { context, transferTag, validateTransferTag, filenames, hashBytes, validateReceipt, validateRelease, validateRepository, inventory } from '../scripts/release-storage.mjs';

const env = { GITHUB_REPOSITORY: 'HiQ-AI/hiq-editor', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v0.12.0', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2' };
const info = context(env);
const receipt = { schemaVersion: 1, repository: env.GITHUB_REPOSITORY, ...info, tag: transferTag(info), files: filenames(info.version).map(file => ({ file, sha256: 'b'.repeat(64), bytes: 3 })) };
const release = { draft: true, tag_name: receipt.tag, target_commitish: info.sourceCommit, assets: [...receipt.files.map(f => ({ name: f.file, size: f.bytes, digest: `sha256:${f.sha256}` })), { name: 'transfer-receipt.json' }] };

test('actual Bun graph input preserves its Windows drive and leaves POSIX/relative inputs intact', () => {
  const graphInput = '/D:/a/hiq-editor/hiq-editor/node_modules/@fast-csv/format/package.json';
  assert.equal(win32.resolve('C:\\Users\\runneradmin\\AppData\\Local\\Temp\\build', nativeGraphInput(graphInput, 'win32')), 'D:\\a\\hiq-editor\\hiq-editor\\node_modules\\@fast-csv\\format\\package.json');
  const observed = '../../../../../../../D:/a/hiq-editor/hiq-editor/src/cli.ts';
  assert.equal(win32.resolve('C:\\Users\\runneradmin\\AppData\\Local\\Temp\\build', nativeGraphInput(observed, 'win32')), 'D:\\a\\hiq-editor\\hiq-editor\\src\\cli.ts');
  assert.equal(nativeGraphInput(observed, 'linux'), observed);
  assert.equal(nativeGraphInput('D:/a/hiq-editor/package.json', 'win32'), 'D:/a/hiq-editor/package.json');
  assert.equal(nativeGraphInput('../node_modules/pkg', 'win32'), '../node_modules/pkg');
  assert.equal(nativeGraphInput(graphInput, 'linux'), graphInput);
  assert.equal(nativeGraphInput('/Users/builder/node_modules/pkg', 'darwin'), '/Users/builder/node_modules/pkg');
});
test('Windows archive creation uses the system bsdtar while POSIX retains tar', () => {
  assert.equal(nativeArchiveTool('win32', 'C:\\Windows'), 'C:\\Windows\\System32\\tar.exe');
  assert.equal(nativeArchiveTool('linux'), 'tar');
  assert.equal(nativeArchiveTool('darwin'), 'tar');
});

test('native fixture subprocesses cannot inherit repository write credentials', () => {
  const isolated = fixtureEnvironment('http://127.0.0.1:1234', join(tmpdir(), 'fixture-private-home'), { PATH: '/fixture/path', GH_TOKEN: 'fixture-gh-write', GITHUB_TOKEN: 'fixture-github-write', NODE_AUTH_TOKEN: 'fixture-npm-secret', AWS_SECRET_ACCESS_KEY: 'fixture-aws-secret' });
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'NODE_AUTH_TOKEN', 'AWS_SECRET_ACCESS_KEY']) assert.equal(isolated[key], undefined);
  assert.equal(isolated.PATH, '/fixture/path');
});
test('candidate transfer refuses a public or foreign repository before storage writes', () => {
  validateRepository({ full_name: 'HiQ-AI/hiq-editor', private: true });
  assert.throws(() => validateRepository({ full_name: 'HiQ-AI/hiq-editor', private: false }));
  assert.throws(() => validateRepository({ full_name: 'other/private', private: true }));
});

test('storage rejects fork PRs, other repositories, branches and malformed identities', () => {
  for (const change of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REPOSITORY: 'other/fork' }, { GITHUB_REF: 'refs/heads/main' }, { GITHUB_RUN_ID: '../123' }, { GITHUB_SHA: 'main' }]) assert.throws(() => context({ ...env, ...change }));
});
test('failed-job reception may reuse its original build attempt, never another run or future attempt', () => {
  validateTransferTag('native-transfer-123-1', info);
  for (const tag of ['native-transfer-124-1', 'native-transfer-123-3', 'v0.12.0', '../native-transfer-123-1']) assert.throws(() => validateTransferTag(tag, info));
});
test('manual storage rehearsal is main-only, source/control pinned and cannot change publication mode', () => {
  const manual = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', TRANSFER_ONLY: 'true', GITHUB_WORKFLOW_SHA: env.GITHUB_SHA, GITHUB_WORKFLOW_REF: 'HiQ-AI/hiq-editor/.github/workflows/release.yml@refs/heads/main' };
  assert.equal(context(manual, '0.12.0').version, '0.12.0');
  for (const change of [{ TRANSFER_ONLY: 'false' }, { GITHUB_REF: 'refs/heads/topic' }, { GITHUB_WORKFLOW_SHA: 'c'.repeat(40) }, { GITHUB_WORKFLOW_REF: 'other/fork/.github/workflows/release.yml@refs/heads/main' }]) assert.throws(() => context({ ...manual, ...change }, '0.12.0'));
  assert.throws(() => context(env, '0.12.1'));
});
test('receipt binds exact source, version, run and complete filename inventory', () => {
  validateReceipt(receipt, info, receipt.tag);
  for (const change of [{ sourceCommit: 'c'.repeat(40) }, { version: '0.11.0' }, { runId: '124' }, { files: receipt.files.slice(1) }, { files: [...receipt.files, receipt.files[0]] }]) assert.throws(() => validateReceipt({ ...receipt, ...change }, info, receipt.tag));
});
test('published, partial, foreign-source or different-byte transfers cannot be received', () => {
  validateRelease(release, receipt);
  for (const change of [{ draft: false }, { target_commitish: 'c'.repeat(40) }, { assets: release.assets.slice(1) }, { assets: release.assets.map((a, i) => i === 0 ? { ...a, digest: 'sha256:' + 'c'.repeat(64) } : a) }]) assert.throws(() => validateRelease({ ...release, ...change }, receipt));
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'editor-transfer-contract-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const file of filenames(info.version).filter(f => f !== 'checksums.txt')) await writeFile(join(dir, file), 'fixture');
  for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']) {
    const file = `hiq-editor-${platform}.tar.gz`;
    await writeFile(join(dir, `hiq-editor-${platform}.manifest.json`), JSON.stringify({ platform, version: info.version, source: { commit: info.sourceCommit }, dependencyNotices: { complete: true, missing: [] }, archive: { file, bytes: 7, sha256: hashBytes('fixture') } }));
  }
  await writeFile(join(dir, 'latest.json'), JSON.stringify({ schemaVersion: 1, version: info.version }));
  const sums = [];
  for (const file of filenames(info.version).filter(f => f !== 'checksums.txt')) sums.push(`${hashBytes(await readFile(join(dir, file)))}  ${file}`);
  await writeFile(join(dir, 'checksums.txt'), sums.join('\n') + '\n');
  return dir;
}
test('actual physical inventory and every checksum match the complete five-platform receipt', async t => {
  const dir = await fixture(t), files = await inventory(dir, info);
  assert.equal(files.length, 15);
  assert(files.every(f => f.bytes > 0 && /^[a-f0-9]{64}$/.test(f.sha256)));
});
test('actual tampered bytes, an extra credential file and aliases are refused before upload', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir, 'latest.json'), 'tampered');
  await assert.rejects(inventory(dir, info));
  await writeFile(join(dir, 'AuthKey.p8'), 'fixture-only');
  await assert.rejects(inventory(dir, info));
  await rm(join(dir, 'AuthKey.p8'));
  await rm(join(dir, 'latest.json'));
  // File aliases are outside the transfer contract. Windows may lack symlink privilege.
  if (process.platform !== 'win32') {
    await symlink(join(dir, 'RELINK.md'), join(dir, 'latest.json'));
    await assert.rejects(inventory(dir, info));
  }
});
test('workflows never use Actions artifact storage and preserve exact release reception', async () => {
  const ci = (await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const releaseWorkflow = (await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  assert(!/actions\/(?:upload|download)-artifact@/.test(ci + releaseWorkflow));
  assert(ci.includes('target-local reception'));
  assert(!ci.includes('GH_TOKEN') && !ci.includes('contents: write'));
  assert(releaseWorkflow.includes('needs: [binaries, native-reception]'));
  assert(releaseWorkflow.includes('TRANSFER_RECEIPT_SHA256: ${{ needs.binaries.outputs.transfer_receipt_sha256 }}'));
  assert(releaseWorkflow.includes('Receive the exact cross-compiled publication artifacts'));
  assert(releaseWorkflow.includes("TRANSFER_ONLY: ${{ github.event_name == 'workflow_dispatch' }}"));
  assert(releaseWorkflow.includes("  release:\n    if: github.event_name == 'push'"));
});
