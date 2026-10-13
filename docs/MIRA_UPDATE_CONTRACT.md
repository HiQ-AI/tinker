# Existing process update contract

The user requests Desktop conversation-based query, editing of existing online
datasets and trial calculation. This change adds process_update and
process_item_update to the shared native CLI/API/MCP operations.

## Scope

process_update patches descriptionGeneral, productProcessDescription,
activityDescription, descriptionTechnology and descriptionLocation only.
process_item_update patches val (finite number) and description only.
Both read the process first, require explicit draft status process01, preserve
its native DTO, post once to the Web client's current native addOrUp endpoint,
and read back the same process/item to confirm requested fields. Neither
creates, deletes, reassigns, changes units/flows/reference products/backgrounds
or submits review. CLI call --stdin accepts the structured patch.

## Authority and integration gate

Native server source is HiQ-AI/dataset main 643d970d: ProcessController
/processMap/addOrUp with ProcessesDto, ProcessDataController
/processData/addOrUp with ProcessDataVo. AssembleNewService returns the full
ProcessesDto; Web BaseInfo.vue merges it for saving. ProcessDataDto returned by
item cards carries item, process, core, unit, flow and upstream identities.

The server owns account, tenant and editing authorization. Client checks are
not an ACL. Latest server binds document identity, item/process identity and
transactional editable state, but item updates still require the existing
current-editor/tenant authorization boundary. Production enablement requires
that backend fix, deployed-version confirmation and real test-database ACL
negative cases; localhost fixtures do not clear this gate.

The native endpoints accept full DTO replacements and do not expose optimistic
version comparison. Concurrent modifications between read and write can be
overwritten like the existing Web save; this change does not claim atomic
patch or exactly-once behavior. An uncertain write/readback retains its known
process/item ID and is never automatically retried.

## Evidence

TypeScript build passed. npm test: 74 tests, 72 passed, 0 failed, 2 packaging
tests skipped because no native bundle was supplied. New fixtures cover full
DTO/reference preservation, strict patch schemas, cross-process item rejection,
non-draft rejection, backend denial and successful HTTP/no-op readback failure.
No production credential was read or business write issued.
