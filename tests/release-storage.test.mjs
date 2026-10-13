import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { win32 } from 'node:path';
import { fixtureEnvironment } from './fixtureEnvironment.mjs';
import { nativeGraphInput, nativeArchiveTool } from '../scripts/native-build-paths.mjs';
import { context, transferTag, validateTransferTag, filenames, hashBytes, validateReceipt, validateRelease, validateRepository, releaseId, retainedInfo, RETAINED_TRANSFER, recoveryInfo, PUBLICATION_RECOVERY, validateRecoveryProducer, inventory, main } from '../scripts/release-storage.mjs';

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
test('numeric release IDs reject path injection and missing/unsafe producer outputs', () => {
  assert.equal(releaseId('411208880'), 411208880);
  for (const value of [undefined, '0', '../tags/anything', '411208880/../other', '9007199254740992']) assert.throws(() => releaseId(value));
});
test('retained reception is fixed to the original source/run/attempt/hash and requires main-only no-publication mode', () => {
  const selected = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', TRANSFER_ONLY: 'true', TRANSFER_RETAINED: 'true', TRANSFER_TAG: RETAINED_TRANSFER.tag, TRANSFER_RELEASE_ID: RETAINED_TRANSFER.releaseId, TRANSFER_RECEIPT_SHA256: RETAINED_TRANSFER.receiptSha256 };
  const candidate = retainedInfo(selected);
  assert.equal(candidate.sourceCommit, '3489d550eb8286a5813a69a4447ced65f481e169');
  assert.equal(candidate.runId, '38339303974');
  assert.equal(candidate.attempt, '1');
  assert.notEqual(candidate.sourceCommit, env.GITHUB_SHA, 'candidate source is distinct from the new control source');
  for (const change of [{ TRANSFER_TAG: 'native-transfer-38339303974-2' }, { TRANSFER_RELEASE_ID: '411208881' }, { TRANSFER_RECEIPT_SHA256: 'c'.repeat(64) }, { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF: 'refs/heads/topic' }, { TRANSFER_ONLY: 'false' }]) assert.throws(() => retainedInfo({ ...selected, ...change }));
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
async function fixture(t, archiveBytes = Buffer.from('fixture')) {
  const dir = await mkdtemp(join(tmpdir(), 'editor-transfer-contract-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const file of filenames(info.version).filter(f => f !== 'checksums.txt')) await writeFile(join(dir, file), 'fixture');
  for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']) {
    const file = `hiq-editor-${platform}.tar.gz`;
    await writeFile(join(dir, file), archiveBytes);
    await writeFile(join(dir, `hiq-editor-${platform}.manifest.json`), JSON.stringify({ platform, version: info.version, source: { commit: info.sourceCommit }, dependencyNotices: { complete: true, missing: [] }, archive: { file, bytes: archiveBytes.length, sha256: hashBytes(archiveBytes) } }));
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
test('actual download streams binary assets by ID when the unpublished tag endpoint returns 404, retaining all receipt guards', async t => {
  const source = await fixture(t, Buffer.from([0, 255, 13, 10, 200, 1, 128]));
  const files = await inventory(source, info);
  const buildReceipt = { ...receipt, files };
  const receiptBytes = Buffer.from(JSON.stringify(buildReceipt));
  const payloads = new Map();
  for (const [index, file] of files.entries()) payloads.set(100 + index, await readFile(join(source, file.file)));
  payloads.set(500, receiptBytes);
  const candidate = { ...release, id: 411208880, assets: [...files.map((file, index) => ({ id: 100 + index, name: file.file, size: file.bytes, digest: `sha256:${file.sha256}` })), { id: 500, name: 'transfer-receipt.json', size: receiptBytes.length, digest: `sha256:${hashBytes(receiptBytes)}` }] };
  const calls = [];
  const invoke = (args, options) => {
    calls.push(args);
    if (args[1].includes('/releases/tags/')) throw new Error('HTTP 404: unpublished draft tag');
    if (args[1] === 'repos/HiQ-AI/hiq-editor') return JSON.stringify({ full_name: 'HiQ-AI/hiq-editor', private: true });
    if (args[1] === 'repos/HiQ-AI/hiq-editor/releases/411208880') return JSON.stringify(candidate);
    const asset = /^repos\/HiQ-AI\/hiq-editor\/releases\/assets\/(\d+)$/.exec(args[1]);
    assert(asset, 'download must use the numeric API asset endpoint');
    assert(args.includes('Accept: application/octet-stream'));
    writeSync(options.stdio[1], payloads.get(Number(asset[1])));
  };
  const destination = join(source, 'receiver');
  await mkdir(destination);
  await writeFile(join(destination, 'package.json'), JSON.stringify({ version: info.version }));
  const prior = process.cwd();
  try {
    process.chdir(destination);
    await main('download', { ...env, GH_TOKEN: 'fixture-only', TRANSFER_TAG: receipt.tag, TRANSFER_RELEASE_ID: '411208880', TRANSFER_RECEIPT_SHA256: hashBytes(receiptBytes) }, invoke);
    assert.deepEqual(await inventory(join(destination, 'dist-bin'), info), files);
    assert.deepEqual(await readFile(join(destination, 'dist-bin/hiq-editor-win32-x64.tar.gz')), Buffer.from([0, 255, 13, 10, 200, 1, 128]));
    assert.equal(calls.filter(call => call[1].includes('/releases/assets/')).length, 16);
    assert(!calls.some(call => call[1].includes('/releases/tags/')));
    const altered = join(source, 'altered-receiver');
    await mkdir(altered);
    await writeFile(join(altered, 'package.json'), JSON.stringify({ version: info.version }));
    process.chdir(altered);
    await assert.rejects(main('download', { ...env, GH_TOKEN: 'fixture-only', TRANSFER_TAG: receipt.tag, TRANSFER_RELEASE_ID: '411208880', TRANSFER_RECEIPT_SHA256: hashBytes(receiptBytes) }, (args, options) => {
      if (args[1] === 'repos/HiQ-AI/hiq-editor/releases/assets/100') {
        const wrongBytes = Buffer.from(payloads.get(100));
        wrongBytes[0] ^= 1;
        writeSync(options.stdio[1], wrongBytes);
      } else return invoke(args, options);
    }));
    await assert.rejects(readFile(join(altered, 'reception-receipt.json')), { code: 'ENOENT' });
  } finally { process.chdir(prior); }
});
test('actual receiver refuses public storage before creating files or requesting candidate assets', async t => {
  const destination = await mkdtemp(join(tmpdir(), 'editor-public-transfer-refusal-'));
  t.after(() => rm(destination, { recursive: true, force: true }));
  await writeFile(join(destination, 'package.json'), JSON.stringify({ version: info.version }));
  const calls = [];
  const prior = process.cwd();
  try {
    process.chdir(destination);
    await assert.rejects(main('download', { ...env, GH_TOKEN: 'fixture-only', TRANSFER_TAG: receipt.tag, TRANSFER_RELEASE_ID: '411208880', TRANSFER_RECEIPT_SHA256: 'b'.repeat(64) }, args => {
      calls.push(args);
      assert.equal(args[1], 'repos/HiQ-AI/hiq-editor');
      return JSON.stringify({ full_name: 'HiQ-AI/hiq-editor', private: false });
    }), /verified private source repository/);
    assert.equal(calls.length, 1);
    await assert.rejects(readFile(join(destination, 'transfer-receipt.json')), { code: 'ENOENT' });
  } finally { process.chdir(prior); }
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
  assert(releaseWorkflow.includes('needs: [binaries, native-reception, retained-input, publication-recovery]'));
  assert(releaseWorkflow.includes('TRANSFER_RECEIPT_SHA256: ${{ needs.binaries.outputs.transfer_receipt_sha256 || needs.publication-recovery.outputs.transfer_receipt_sha256 }}'));
  assert(releaseWorkflow.includes('Receive the exact cross-compiled publication artifacts'));
  assert(releaseWorkflow.includes("TRANSFER_ONLY: ${{ github.event_name == 'workflow_dispatch' && !inputs.resume_release_0121 }}"));
  assert(releaseWorkflow.includes("!cancelled() && needs.native-reception.result == 'success'"));
  assert(releaseWorkflow.includes("github.event_name == 'push' && needs.binaries.result == 'success'"));
  assert(releaseWorkflow.includes("github.event_name == 'workflow_dispatch' && needs.publication-recovery.result == 'success'"));
  assert(releaseWorkflow.includes("github.ref == 'refs/heads/main' && !inputs.resume_first_transfer"));
  assert(releaseWorkflow.includes("needs.binaries.result == 'skipped' && needs.retained-input.result == 'success'"));
  assert(releaseWorkflow.includes('TRANSFER_RELEASE_ID: ${{ needs.binaries.outputs.transfer_release_id || needs.retained-input.outputs.transfer_release_id || needs.publication-recovery.outputs.transfer_release_id }}'));
});

const recoveryEnv = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_SHA: env.GITHUB_SHA, GITHUB_WORKFLOW_REF: 'HiQ-AI/hiq-editor/.github/workflows/release.yml@refs/heads/main',
  TRANSFER_ONLY: 'false', PUBLISH_RECOVERY: 'true', TRANSFER_TAG: PUBLICATION_RECOVERY.tag,
  TRANSFER_RELEASE_ID: PUBLICATION_RECOVERY.releaseId, TRANSFER_RECEIPT_SHA256: PUBLICATION_RECOVERY.receiptSha256 };
const producer = { id: Number(PUBLICATION_RECOVERY.runId), run_attempt: 1, head_sha: PUBLICATION_RECOVERY.sourceCommit,
  head_branch: PUBLICATION_RECOVERY.publicationTag, event: 'push', status: 'completed', conclusion: 'success' };
const producerJobs = ['binaries', ...['ubuntu-latest','macos-latest','macos-15-intel','windows-latest','ubuntu-24.04-arm'].map(os => `native-reception (${os})`)]
  .map(name => ({ name, status: 'completed', conclusion: 'success' }));
const publicationReference = { ref: 'refs/tags/v0.12.1', object: { type: 'commit', sha: PUBLICATION_RECOVERY.sourceCommit } };

test('publication recovery is main-only and pinned to the fixed source/receipt tuple', () => {
  assert.equal(recoveryInfo(recoveryEnv).sourceCommit, PUBLICATION_RECOVERY.sourceCommit);
  for (const change of [{ GITHUB_EVENT_NAME:'push' }, { GITHUB_REF:'refs/heads/topic' }, { GITHUB_WORKFLOW_SHA:'c'.repeat(40) },
    { TRANSFER_RECEIPT_SHA256:'c'.repeat(64) }, { TRANSFER_TAG:RETAINED_TRANSFER.tag }, { TRANSFER_RETAINED:'true' }, { PUBLISH_RECOVERY:'false' }]) {
    assert.throws(() => recoveryInfo({ ...recoveryEnv, ...change }));
  }
  assert.throws(() => context(recoveryEnv, '0.12.2'));
});

test('overall producer success never replaces each actual native gate', () => {
  validateRecoveryProducer(producer, producerJobs, publicationReference);
  for (let index=0; index<producerJobs.length; index++) {
    const failed=producerJobs.map((job,i) => i===index ? { ...job, conclusion:'skipped' } : job);
    assert.throws(() => validateRecoveryProducer(producer, failed, publicationReference));
    assert.throws(() => validateRecoveryProducer(producer, producerJobs.filter((_,i) => i!==index), publicationReference));
  }
  assert.throws(() => validateRecoveryProducer(producer, [...producerJobs, producerJobs[0]], publicationReference));
});

test('a moved tag, different attempt, commit or workflow event blocks recovery', () => {
  for (const changed of [{run_attempt:2},{head_sha:'c'.repeat(40)},{head_branch:'v0.12.2'},{event:'workflow_dispatch'},{conclusion:'failure'}]) {
    assert.throws(() => validateRecoveryProducer({ ...producer,...changed }, producerJobs, publicationReference));
  }
  assert.throws(() => validateRecoveryProducer(producer, producerJobs, { ...publicationReference, object:{type:'commit',sha:'c'.repeat(40)} }));
});

test('the recovery cannot use storage upload or an untrusted producer', async () => {
  const dir=await mkdtemp(join(tmpdir(),'publication-recovery-test-'));
  const previous=process.cwd();
  try {
    process.chdir(dir); await writeFile('package.json',JSON.stringify({version:'0.12.1'}));
    let mutations=0;
    const invoke=(args) => {
      if (args.includes('POST') || args.includes('upload')) mutations++;
      if (args[1]===`repos/${env.GITHUB_REPOSITORY}`) return JSON.stringify({full_name:env.GITHUB_REPOSITORY,private:true});
      throw new Error('unexpected command');
    };
    await assert.rejects(main('upload',{...recoveryEnv,GH_TOKEN:'synthetic'},invoke));
    assert.equal(mutations,0);
  } finally { process.chdir(previous); await rm(dir,{recursive:true,force:true}); }
});
