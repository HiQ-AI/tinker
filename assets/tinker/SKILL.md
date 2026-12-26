---
name: tinker
description: Import, validate, edit, calculate or submit LCA datasets in HiQ Editor. Use for workbooks, process JSON, draft exchanges, upstream references and review requests.
---

# Tinker

Use `tinker` or the `tinker-mcp` domain tools. Before a write, check `tinker whoami --json` and `tinker datasources-list --json`. Drafts require an enterprise identity. Stop if the selected tenant or datasource differs from the requested target.

Install via the [installer](https://download.hiq.earth/cli/tinker/install.md). The old `hiq-editor` command forwards to `tinker`. A person uses `tinker login`; an assistant uses `tinker login --agent`. The owner confirms the device and enterprise in the browser. After an old SSO login, sign in again. `tinker logout` revokes the grant and removes `~/.config/tinker/credentials.json` (0600). Prefer `TINKER_API_KEY` or `TINKER_TOKEN` to override the file (mutually exclusive; legacy `HIQ_EDITOR_*` variables remain as a 90-day fallback when unset, and explicit blank values refuse fallback). For UAT set `TINKER_OAUTH_URL`, `TINKER_API_URL` and `TINKER_SSO_USER_INFO_URL` together (legacy `HIQ_EDITOR_*` fallback applies when unset); the production issuer is `https://x.hiqlcd.com/oidc`.

Read the relevant reference before acting:

- [Commands and schemas](references/commands.md) for discovery, permissions and field selection.
- [Import](references/import.md) for a workbook, openLCA Process or [process document](process-document.schema.json). Check `data.issues` even when conversion succeeds.
- [Drafts](references/drafts.md) for snapshot versions, flow completion, share links and submission. A draft save preview does not validate submission.
- [Workspace edits](references/workspace.md) for process patches, quality scores and upstream changes.

Use `tinker describe COMMAND --json` for exact inputs. After an interrupted write, read back the object before retrying. Creating a draft, submitting it to the workspace and submitting a process for review are separate actions. Only submit for review when explicitly requested.
