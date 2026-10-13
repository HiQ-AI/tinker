# Existing process update contract

The user requests Desktop conversation-based query, editing of existing online
datasets and trial calculation. This change adds process_update and
process_item_update to the shared native CLI/API/MCP operations.

## Scope

process_update patches descriptionGeneral, productProcessDescription,
activityDescription, descriptionTechnology and descriptionLocation only.
process_item_update patches val (finite number) and description only.
Both read the process first, require explicit draft status process01, preserve
unrelated fields through a finite server patch, post once to the atomic
processEdit/patch or processEdit/itemPatch endpoint,
and read back the same process/item to confirm requested fields. Neither
creates, deletes, reassigns, changes units/flows/reference products/backgrounds
or submits review. CLI call --stdin accepts the structured patch.

## Authority and integration gate

The server owns account, tenant and editing authorization. Client checks are
not an ACL. Native atomic endpoints are owned by ProcessEditPatchController
and ProcessEditPatchService in HiQ-AI/dataset. Dataset PR #389 has merged as
a71c33ac; its dedicated current-editor guard also protects native process/item
addOrUp consumers. Production enablement requires deployed-version confirmation
and a complete authorized account/organization/test-process acceptance.

The server applies the finite patch while holding the process row lock. It does
not accept a stale full DTO from the client. It verifies the persisted tenant
and current editor, native editable/review state and LCA calculation lock, and
invalidates isCalculated in the same transaction. Backend source is dataset
PR #389, merged a71c33ac; its 18 targeted tests include real PostgreSQL/MyBatis
and native transaction concurrency/rollback gates. This is not production
HTTP/SSO proof. The new CLI requires those deployed endpoints and never falls
back to full-DTO addOrUp. An uncertain write/readback retains its known ID and
is never automatically retried.

## Evidence

TypeScript build passed. npm test: 75 tests, 73 passed, 0 failed, 2 packaging
tests skipped because no native bundle was supplied. New fixtures cover finite atomic
patch/reference preservation and calculated-item fresh trial, strict patch schemas, cross-process item rejection,
non-draft rejection, backend denial and successful HTTP/no-op readback failure.
No production credential was read or business write issued.
