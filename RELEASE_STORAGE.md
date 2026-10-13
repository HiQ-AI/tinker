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
Receivers validate the receipt against trusted build outputs, verify every GitHub
asset digest, then verify downloaded bytes and all five manifest/archive bindings.
Failed jobs may receive the retained original build attempt. Re-running the build
creates a new attempt draft; it cannot change the earlier inventory. Failed partial
uploads are retained for inspection and cannot pass reception.

After merging this workflow into main, `workflow_dispatch` provides a main-only
storage rehearsal. `TRANSFER_ONLY=true` is fixed by the event, not a caller input.
It checks that source and workflow commit match main, builds a new transfer, and
runs the five exact-byte native reception jobs. npm publication, a formal GitHub
Release and CDN mirroring are skipped. This is a new protocol test candidate,
not migration or reconstruction of an older Actions artifact.

No Actions artifacts or prior release assets are deleted. Existing artifact exports
must preserve their original bytes separately. The previously published `0.12.0`
release remains independent evidence. Local contract tests do not prove live
GitHub upload/download throughput; the main-only rehearsal must pass before this
new transfer protocol is reported as validated.
