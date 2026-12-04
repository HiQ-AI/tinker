import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const workflow = (await readFile(new URL('../.github/workflows/public-install-docs.yml', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const body = workflow.match(/        run: \|\n((?:          .*\n)+)/)![1]!.replace(/^          /gm, '');
const fields = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'DOWNLOAD_S3_BUCKET', 'DOWNLOAD_CF_DIST_ID'];
// The production docs job is Linux-only; its Bash fixture runs on Unix hosts.
for (const scenario of [undefined, ...fields, 'startup-path-reset', 'missing-mock']) test(`docs-only AWS shell limits writes and fails closed (${scenario ?? 'complete'})`, { skip: process.platform === 'win32' }, async t => {
  const missing = fields.includes(scenario ?? '') ? scenario : undefined;
  const root = await mkdtemp(join(tmpdir(), 'editor-docs-refresh-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'bin'));
  await writeFile(join(root, 'INSTALL.md'), 'fixture public install guide');
  await mkdir(join(root, 'assets/hiq-editor'), { recursive: true });
  await writeFile(join(root, 'assets/hiq-editor/process-document.schema.json'), '{}');
  if (scenario !== 'missing-mock') await writeFile(join(root, 'bin/aws'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\n', { mode: 0o755 });
  const credentials = Object.fromEntries(fields.map(field => [field, field === missing ? '' : `fixture-${field}`]));
  // Host shell startup can rewrite PATH. Rebind after startup and refuse to run
  // the production body unless aws resolves to this exact synthetic recorder.
  const fixturePath = `${join(root, 'bin')}:/usr/bin:/bin`;
  const guardedBody = 'export PATH="$HIQ_DOCS_FIXTURE_PATH"\ntest "$(command -v aws)" = "$HIQ_DOCS_FIXTURE_AWS" || exit 1\n' + body;
  const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', guardedBody], { cwd: root, encoding: 'utf8', env: { PATH: scenario === 'startup-path-reset' ? '/usr/bin:/bin' : fixturePath, HIQ_DOCS_FIXTURE_PATH: fixturePath, HIQ_DOCS_FIXTURE_AWS: join(root, 'bin/aws'), CALLS: join(root, 'calls'), ...credentials } });
  assert.equal(result.status, missing || scenario === 'missing-mock' ? 1 : 0, result.stderr);
  if (missing || scenario === 'missing-mock') await assert.rejects(readFile(join(root, 'calls')), { code: 'ENOENT' });
  else {
    const calls = (await readFile(join(root, 'calls'), 'utf8')).trim().split('\n');
    assert.equal(calls.length, 3);
    assert.equal(calls[0], 's3 cp INSTALL.md s3://fixture-DOWNLOAD_S3_BUCKET/cli/hiq-editor/install.md --content-type text/markdown --cache-control public,max-age=300 --only-show-errors');
    assert.equal(calls[1], 's3 cp assets/hiq-editor/process-document.schema.json s3://fixture-DOWNLOAD_S3_BUCKET/cli/hiq-editor/schemas/process-document.schema.json --content-type application/schema+json --cache-control public,max-age=300 --only-show-errors');
    assert.equal(calls[2], 'cloudfront create-invalidation --distribution-id fixture-DOWNLOAD_CF_DIST_ID --paths /cli/hiq-editor/install.md /cli/hiq-editor/schemas/process-document.schema.json --query Invalidation.Id --output text');
  }
});
test('documentation refresh has a fixed reviewed source and no package or artifact publishing', () => {
  assert(workflow.includes("github.ref == 'refs/heads/main' && github.repository == 'HiQ-AI/hiq-editor'"));
  assert(workflow.includes('ref: ${{ github.workflow_sha }}'));
  assert(workflow.includes('persist-credentials: false'));
  assert(!/upload-artifact|download-artifact|release create|npm publish|releases\/v|--paths.*\*/.test(workflow));
});
