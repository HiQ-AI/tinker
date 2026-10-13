# Native release transfer without Actions artifacts

PR CI uses no persistent transfer storage and keeps `contents: read`, including
forks. It cross-compiles all five targets on the Mac builder, then independently
builds and receives each actual target on its matrix runner. These matrix checks
are **target-local reception**, not reception of the Mac builder's exact bytes.

The release workflow retains the stronger publication gate: one Mac build creates
all five packages; all five actual platforms download and receive the **same**
archives before npm or the public Release can be published. Transfer uses a unique
`native-transfer-RUN_ID-ATTEMPT` draft in the existing `HiQ-AI/hiq-editor` repository.
The source repository is private. Every upload/download first verifies that the
API still identifies this exact repository as private; a visibility change fails
closed before transfer. Draft ACL requires push access even in a private repository,
per the [GitHub release API](https://docs.github.com/en/rest/releases/releases).
Trusted tag/main-only receiver jobs therefore retain `contents: write`; their
checkout does not persist credentials, and `GH_TOKEN` is injected only into the
transfer step. Native fixture processes receive an explicit environment whitelist
that drops GitHub authentication. PR CI remains read-only and cannot use storage.
No new account, external credential, S3 permission or public CDN prefix is used.

The transfer is never published, marked latest, overwritten or deleted. It contains
only the fifteen complete build files plus `transfer-receipt.json`. The receipt
binds the repository, run, build attempt, source SHA, version, file SHA256 and sizes.
Receivers use the numeric release ID from trusted build outputs, validate the
receipt SHA and identity, stream each asset by its API ID, verify every GitHub
asset digest, then verify downloaded bytes and all five manifest/archive bindings.
The unpublished draft has no resolvable REST `releases/tags/<tag>` entry; using
that endpoint caused all five receivers of the first live drill to fail with 404.
Failed jobs may receive the retained original build attempt. Re-running the build
creates a new attempt draft; it cannot change the earlier inventory. Failed partial
uploads are retained for inspection and cannot pass reception.

After merging this workflow into main, `workflow_dispatch` provides a main-only
storage rehearsal. `TRANSFER_ONLY=true` is fixed by the event, not a caller input.
It checks that source and workflow commit match main, builds a new transfer, and
runs the five exact-byte native reception jobs. npm publication, a formal GitHub
Release and CDN mirroring are skipped. This is a new protocol test candidate,
not migration or reconstruction of an older Actions artifact.

`resume_first_transfer=true` selects one fixed, reviewed retained candidate. It
skips the producer build/upload and receives its original bytes on all five OSes:
source `3489d550eb8286a5813a69a4447ced65f481e169`, producer run `38339303974`,
attempt `1`, draft ID `411208880`, receipt SHA256
`d835dcd5d88ebc5f332f75041471f55f608182900dca013a183f6e7951421725`.
Only this boolean is caller-selectable; source/run/ID/hash cannot be supplied or
changed by dispatch. `reception-receipt.json` separately records the new control
commit/run and the original candidate commit/run. A successful resume would clear
reception of this retained candidate; it does not make the earlier failed run a
success or claim that reconstruction preserved its bytes.

No Actions artifacts or prior release assets are deleted. Existing artifact exports
must preserve their original bytes separately. The previously published `0.12.0`
release remains independent evidence. Local contract tests do not prove live
GitHub upload/download throughput; the main-only rehearsal must pass before this
new transfer protocol is reported as validated.
