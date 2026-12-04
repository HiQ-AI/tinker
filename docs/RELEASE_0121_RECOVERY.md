# v0.12.1 skipped-publication incident

The original tag is immutable: v0.12.1 points to
b61cc08a9cf7719421e3e4d59571b298e2afee93. Official push run 38420010279
(attempt 1) built one five-platform transfer and all five native reception jobs
succeeded, but the release, mirror and install jobs were skipped. An overall
successful run therefore did not publish the package.

The publication jobs inherited implicit success() despite a skipped retained
input ancestor. Permanent guards now use !cancelled() and explicitly require
the relevant producer/reception/release results to be success. No failed or
skipped native gate permits publication. Ordinary main storage dispatch still
never publishes.

## Fixed recovery

The temporary resume_release_0121 flag in the official release workflow is
main-only and accepts no arbitrary source or artifact input. The reviewed tuple
is original run 38420010279/attempt1, tag v0.12.1, source b61cc08a,
transfer native-transfer-38420010279-1, private draft release 411814997, receipt
419dad0e36ceec4212e9f659a0a61f9afe78dfd8b73a2ca583ef5bc20a45d852.
Recovery checks the original push event/tag/source/attempt and each binaries
and native gate, verifies the live git tag has not moved, then downloads and
re-receives the exact receipt-bound bytes on all five platforms. It never
rebuilds the retained artifacts or changes the original tag.

The trusted main control script remains separate from publication source.
The publisher checks out the original tag, requires exact HEAD and package
version, verifies the retained bytes before npm, and uses the same official
OIDC publish, GitHub Release, CDN mirror and four-platform CDN installation
steps. Installation asserts the expected published version and both new
update contracts, rather than accepting an older cached version.

## Mandatory removal

Immediately after the official recovery run succeeds and actual npm/CDN
versions plus all four expected-version installation jobs are verified, remove
the resume_release_0121 input, publication-recovery job, fixed tuple/functions
and recovery-only branches/control copy. Keep the permanent explicit status
and source/version/installation guards. This is a single incident repair,
not a lasting alternative publishing system. No backend deployment or
production dataset/notification operation belongs to this recovery.
