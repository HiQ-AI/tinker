// Tag-release transfer only. PR CI uses target-local builds without storage credentials.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, openSync, closeSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repository = 'HiQ-AI/hiq-editor';
// Original producer outputs of the first private protocol drill, which failed
// before any reception. Resume receives these exact retained bytes, never rebuilds.
export const RETAINED_TRANSFER = Object.freeze({
  runId: '38339303974', attempt: '1',
  sourceCommit: '3489d550eb8286a5813a69a4447ced65f481e169', version: '0.12.0',
  tag: 'native-transfer-38339303974-1', releaseId: '411208880',
  receiptSha256: 'd835dcd5d88ebc5f332f75041471f55f608182900dca013a183f6e7951421725',
});
export function validateRepository(metadata) {
  assert.equal(metadata.full_name, repository);
  assert.equal(metadata.private, true, 'candidate transfer requires the verified private source repository');
}
export function releaseId(value) {
  assert.match(String(value), /^[1-9]\d*$/, 'transfer release ID must be numeric');
  const result = Number(value);
  assert(Number.isSafeInteger(result), 'transfer release ID must be safe');
  return result;
}
const platforms = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'];
export function context(env, declaredVersion) {
  assert.equal(env.GITHUB_REPOSITORY, repository, 'transfer is restricted to its source repository');
  let version;
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    assert.equal(env.TRANSFER_ONLY, 'true', 'manual transfer never publishes a product');
    assert.equal(env.GITHUB_REF, 'refs/heads/main', 'manual transfer requires trusted main');
    assert.equal(env.GITHUB_WORKFLOW_REF, `${repository}/.github/workflows/release.yml@refs/heads/main`);
    assert.equal(env.GITHUB_WORKFLOW_SHA, env.GITHUB_SHA, 'manual source and control workflow must be the same trusted commit');
    assert.match(declaredVersion ?? '', /^\d+\.\d+\.\d+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/);
    version = declaredVersion;
  } else {
    assert.equal(env.GITHUB_EVENT_NAME, 'push', 'only trusted tag releases or main transfer checks may use storage');
    assert.match(env.GITHUB_REF ?? '', /^refs\/tags\/v\d+\.\d+\.\d+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/);
    version = env.GITHUB_REF.slice('refs/tags/v'.length);
    if (declaredVersion !== undefined) assert.equal(version, declaredVersion, 'tag and checked-out package version must match before storing a build');
  }
  assert.match(env.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/);
  assert.match(env.GITHUB_RUN_ID ?? '', /^\d+$/);
  assert.match(env.GITHUB_RUN_ATTEMPT ?? '', /^[1-9]\d*$/);
  return { runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, sourceCommit: env.GITHUB_SHA, version };
}
export function transferTag(info) { return `native-transfer-${info.runId}-${info.attempt}`; }
export function retainedInfo(env) {
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.TRANSFER_ONLY, 'true');
  assert.equal(env.TRANSFER_RETAINED, 'true');
  for (const [name, expected] of [['TRANSFER_TAG', RETAINED_TRANSFER.tag], ['TRANSFER_RELEASE_ID', RETAINED_TRANSFER.releaseId], ['TRANSFER_RECEIPT_SHA256', RETAINED_TRANSFER.receiptSha256]]) assert.equal(env[name], expected, 'retained reception differs from the approved producer tuple: ' + name);
  return { runId: RETAINED_TRANSFER.runId, attempt: RETAINED_TRANSFER.attempt, sourceCommit: RETAINED_TRANSFER.sourceCommit, version: RETAINED_TRANSFER.version };
}
export function validateTransferTag(tag, info) {
  const match = /^native-transfer-(\d+)-([1-9]\d*)$/.exec(tag ?? '');
  assert(match && match[1] === info.runId && BigInt(match[2]) <= BigInt(info.attempt), 'transfer must belong to this run, including a retained earlier build attempt');
}
export function filenames(version) {
  return [...platforms.flatMap(p => [`hiq-editor-${p}.tar.gz`, `hiq-editor-${p}.manifest.json`]),
    `hiq-editor-${version}.cli.application.js`, `hiq-editor-${version}.server.application.js`, 'RELINK.md', 'latest.json', 'checksums.txt'].sort();
}
export const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex');
async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}
export function validateReceipt(receipt, info, tag) {
  validateTransferTag(tag, info);
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.repository, repository);
  assert.equal(receipt.tag, tag);
  assert.equal(receipt.runId, info.runId);
  assert.equal(receipt.sourceCommit, info.sourceCommit);
  assert.equal(receipt.version, info.version);
  assert.equal(transferTag(receipt), tag);
  assert.deepEqual(receipt.files.map(f => f.file).sort(), filenames(info.version), 'only the complete release inventory may be transferred');
  for (const file of receipt.files) {
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
    assert(Number.isSafeInteger(file.bytes) && file.bytes > 0);
  }
}
export function validateRelease(release, receipt) {
  assert.equal(release.draft, true, 'transfer must remain unpublished and push-access only');
  assert.equal(release.tag_name, receipt.tag);
  assert.equal(release.target_commitish, receipt.sourceCommit);
  assert.deepEqual(release.assets.map(a => a.name).sort(), [...receipt.files.map(f => f.file), 'transfer-receipt.json'].sort(), 'partial or extra transfer assets are rejected');
  for (const file of receipt.files) {
    const asset = release.assets.find(a => a.name === file.file);
    assert.equal(asset.size, file.bytes);
    assert.equal(asset.digest, `sha256:${file.sha256}`, 'GitHub asset digest must match the build receipt');
  }
}
export async function inventory(directory, info) {
  assert((await lstat(directory)).isDirectory(), 'artifact directory cannot be a symlink');
  assert.deepEqual((await readdir(directory)).sort(), filenames(info.version), 'unexpected files must never reach transfer storage');
  const files = [];
  for (const file of filenames(info.version)) {
    const path = join(directory, file), stat = await lstat(path);
    assert(stat.isFile() && !stat.isSymbolicLink(), 'only physical release files may be transferred');
    files.push({ file, bytes: stat.size, sha256: await hashFile(path) });
  }
  const sums = (await readFile(join(directory, 'checksums.txt'), 'utf8')).trim().split('\n').map(line => {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9._-]+)$/.exec(line);
    assert(match, 'invalid checksum entry');
    return { file: match[2], sha256: match[1] };
  });
  assert.deepEqual(sums.map(s => s.file).sort(), files.filter(f => f.file !== 'checksums.txt').map(f => f.file), 'checksums must cover every payload exactly once');
  for (const sum of sums) assert.equal(sum.sha256, files.find(f => f.file === sum.file).sha256);
  for (const platform of platforms) {
    const manifest = JSON.parse(await readFile(join(directory, `hiq-editor-${platform}.manifest.json`), 'utf8'));
    assert.equal(manifest.platform, platform);
    assert.equal(manifest.version, info.version);
    assert.equal(manifest.source.commit, info.sourceCommit);
    assert.equal(manifest.dependencyNotices.complete, true);
    assert.deepEqual(manifest.dependencyNotices.missing, []);
    const archive = files.find(f => f.file === `hiq-editor-${platform}.tar.gz`);
    assert.equal(manifest.archive.file, archive.file);
    assert.equal(manifest.archive.bytes, archive.bytes);
    assert.equal(manifest.archive.sha256, archive.sha256);
  }
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'latest.json'), 'utf8')), { schemaVersion: 1, version: info.version });
  return files;
}
function gh(args, options = {}) {
  return execFileSync('gh', args, { encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 16 * 1024 * 1024, ...options });
}
function downloadAsset(asset, destination, invoke) {
  const id = releaseId(asset.id);
  const file = openSync(destination, 'wx', 0o600);
  try {
    // Stream bytes to disk; binary archives must not pass through UTF-8/maxBuffer.
    invoke(['api', `repos/${repository}/releases/assets/${id}`, '--header', 'Accept: application/octet-stream'], { stdio: ['ignore', file, 'pipe'] });
  } finally { closeSync(file); }
}
export async function main(phase, env = process.env, invoke = gh) {
  const metadata = JSON.parse(await readFile('package.json', 'utf8'));
  const control = context(env, metadata.version), directory = resolve('dist-bin');
  if (phase === 'retained-output') {
    retainedInfo({ ...env, TRANSFER_TAG: RETAINED_TRANSFER.tag, TRANSFER_RELEASE_ID: RETAINED_TRANSFER.releaseId, TRANSFER_RECEIPT_SHA256: RETAINED_TRANSFER.receiptSha256 });
    assert(env.GITHUB_OUTPUT);
    await appendFile(env.GITHUB_OUTPUT, `tag=${RETAINED_TRANSFER.tag}\nrelease_id=${RETAINED_TRANSFER.releaseId}\nreceipt_sha256=${RETAINED_TRANSFER.receiptSha256}\n`);
    console.log(JSON.stringify({ retainedCandidate: RETAINED_TRANSFER, control }));
    return;
  }
  const info = env.TRANSFER_RETAINED === 'true' ? retainedInfo(env) : control;
  assert(env.GH_TOKEN, 'the existing repository Actions token is required');
  validateRepository(JSON.parse(invoke(['api', `repos/${repository}`])));
  if (phase === 'upload') {
    assert.notEqual(env.TRANSFER_RETAINED, 'true', 'retained candidate must never be rebuilt or uploaded');
    const tag = transferTag(info), files = await inventory(directory, info);
    const receipt = { schemaVersion: 1, repository, ...info, tag, files };
    const receiptPath = resolve('transfer-receipt.json');
    const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
    await writeFile(receiptPath, bytes, { flag: 'wx' });
    // A unique run/attempt draft is never reused, published, clobbered or deleted.
    // No new git tag is published while the Release remains a draft.
    const release = JSON.parse(invoke(['api', `repos/${repository}/releases`, '--method', 'POST', '--input', '-'], {
      input: JSON.stringify({ tag_name: tag, target_commitish: info.sourceCommit, name: tag, body: `Native transfer for run ${info.runId}, attempt ${info.attempt}; retain for exact reception and recovery. Never publish this draft.`, draft: true, make_latest: 'false' })
    }));
    assert.equal(release.draft, true);
    const id = releaseId(release.id);
    console.log(`Push-only draft transfer: ${tag}; retained on success or failure`);
    invoke(['release', 'upload', tag, '--repo', repository, receiptPath, ...files.map(f => join(directory, f.file))]);
    const stored = JSON.parse(invoke(['api', `repos/${repository}/releases/${id}`]));
    assert.equal(stored.id, id);
    validateRelease(stored, receipt);
    assert.equal(stored.assets.find(a => a.name === 'transfer-receipt.json').digest, `sha256:${hashBytes(bytes)}`);
    assert(env.GITHUB_OUTPUT, 'build output path is required');
    await appendFile(env.GITHUB_OUTPUT, `tag=${tag}\nrelease_id=${id}\nreceipt_sha256=${hashBytes(bytes)}\n`);
  } else if (phase === 'download') {
    validateTransferTag(env.TRANSFER_TAG, info);
    assert.match(env.TRANSFER_RECEIPT_SHA256 ?? '', /^[a-f0-9]{64}$/);
    const id = releaseId(env.TRANSFER_RELEASE_ID);
    await mkdir(directory); // Fail rather than merge with an earlier local build.
    // Unpublished drafts are not resolved by REST /releases/tags/<tag>.
    const release = JSON.parse(invoke(['api', `repos/${repository}/releases/${id}`]));
    assert.equal(release.id, id, 'trusted build output binds the numeric release');
    assert.equal(release.tag_name, env.TRANSFER_TAG);
    assert.equal(release.target_commitish, info.sourceCommit);
    assert.equal(release.draft, true, 'never receive from a published transfer');
    const metadata = release.assets.filter(a => a.name === 'transfer-receipt.json');
    assert.equal(metadata.length, 1);
    assert.equal(metadata[0].digest, `sha256:${env.TRANSFER_RECEIPT_SHA256}`);
    downloadAsset(metadata[0], resolve('transfer-receipt.json'), invoke);
    const bytes = await readFile('transfer-receipt.json');
    assert.equal(hashBytes(bytes), env.TRANSFER_RECEIPT_SHA256, 'trusted build output binds the transfer receipt');
    const receipt = JSON.parse(bytes);
    validateReceipt(receipt, info, env.TRANSFER_TAG);
    validateRelease(release, receipt);
    for (const file of receipt.files) downloadAsset(release.assets.find(asset => asset.name === file.file), join(directory, file.file), invoke);
    assert.deepEqual(await inventory(directory, info), receipt.files, 'received bytes differ from the original cross-compiled build');
    const reception = { schemaVersion: 1, control, candidate: info, releaseId: id, receiptSha256: env.TRANSFER_RECEIPT_SHA256, retained: env.TRANSFER_RETAINED === 'true', verifiedFiles: receipt.files.length };
    await writeFile('reception-receipt.json', JSON.stringify(reception, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ receivedExactBytes: true, ...reception }));
  } else throw new Error('expected upload, download or retained-output');
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
