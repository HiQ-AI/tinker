# Install the HiQ Editor expert

The standalone distribution is a **complete native package**, not a resource-free
single file. The current work targets the `0.12.0-dev.1` preview; check
[GitHub Releases](https://github.com/HiQ-AI/hiq-editor/releases) for publication
status and complete archives. The public CDN's existing `0.11.0` installer/package is the former
single CLI binary and does not contain this candidate's Skill or native MCP.
The CDN commands below describe the stable release contract, for use only after
the complete release and its receipts are uploaded there. Preview publication
uses npm `next` and GitHub prerelease, and leaves that stable CDN unchanged.
For a preview, download the complete archive and its receipt, verify them, then
use the extracted-package installation command below. Actual five-platform
reception is a publication gate; installation does not clear backend integration.

After a complete stable package has been published to the CDN, macOS/Linux installation uses:

```sh
curl -fsSL https://download.hiq.earth/cli/hiq-editor/install.sh | sh -s -- --agent codex
```

For Claude Code or WorkBuddy, select `--agent claude-code` or `--agent workbuddy`.
`both` selects Codex and Claude Code; `all` selects all three; `none` installs
only commands. `auto` detects host directories and otherwise selects Codex.
These are this Editor candidate's options, not claims about EPD 0.1.6.
Installers never modify your shell configuration or persistent PATH.
Add the displayed command directory to your PATH yourself if needed.

Windows PowerShell uses an explicit script file when parameters are needed:

```powershell
$installer = Join-Path ([IO.Path]::GetTempPath()) 'hiq-editor-install.ps1'
Invoke-WebRequest https://download.hiq.earth/cli/hiq-editor/install.ps1 -OutFile $installer
& $installer -Agent workbuddy
```

The installer requires native bootstrap tools: `curl`, `tar` and a JSON reader
(`python3` on Linux or system `plutil` on macOS); Windows uses PowerShell and
`tar.exe`. These tools download and verify the archive, and are not bundled
models or backend services. Each archive's version, platform, byte length and
SHA-256 must match its mandatory release receipt. No missing-checksum bypass.

For an extracted local candidate, run its own executable:

```sh
./BUNDLE/bin/hiq-editor install --directory /EXPLICIT/BIN --install-root /EXPLICIT/ROOT --agent codex
```

On Windows use `BUNDLE\bin\hiq-editor.cmd`. The .cmd entry runs the CLI from a
temporary executable image so upgrade/uninstall can release the installed
Windows executable. It does not contain a second CLI/business argument parser.
Use the .cmd entry for lifecycle operations, not the .exe directly.

The managed root defaults to `~/.local/share/hiq-editor/runtime`, with complete
version directories under `versions/` and one `current` link. The command
directory defaults to `~/.local/bin`; it contains `hiq-editor` and
`hiq-editor-mcp` (Windows .cmd entries and one private runtime junction).
Native Skills are registered as `hiq-editor` in `~/.agents/skills`,
`~/.claude/skills` or `~/.workbuddy/skills`. Open a new host session to discover
the Skill, or read its installed SKILL.md directly in the current session.

Different existing commands, custom Skill content and unknown files are
preserved and cause an explicit conflict. An existing official 0.11.0 native
single CLI requires `install --yes` to replace **only the program**, with its
old image kept under `registration-backups/`. All credentials and endpoint
configuration remain unchanged. A custom command is not replaced by `--yes`.

```sh
hiq-editor doctor --offline --json
hiq-editor upgrade --check --json
hiq-editor upgrade --target-version VERSION --yes --json
hiq-editor uninstall --yes --json
```

Supply the same `--install-root` for a custom runtime root. Install, uninstall
and installation status also accept `--directory` for a custom command directory;
upgrade retains existing registration paths. Upgrade replaces the current complete version and removes verified
obsolete owned payloads. Uninstall removes owned commands, host registrations
and complete versions; it leaves credentials, configuration, workbooks, custom
commands/Skills and legacy program backups. Changed files inside a managed
version cause a verification error and are preserved. No previous-version
ledger, credential migration, shell edits or hidden runtime fallback is used.
`install-skill --directory HOST_SKILLS` copies the same Skill into an explicit
host directory and rejects different content rather than merging it.

The package inventory is:

- `bin/hiq-editor` and `bin/hiq-editor-mcp`: Bun 1.4.2 compiled CLI and stdio MCP,
  sharing the existing nine operations. Windows additionally carries .exe/.cmd
  entries and its small native lifecycle PowerShell helper.
- `app/assets/hiq-editor/SKILL.md`: the professional host Skill.
- `app/package.json`, `app/package-lock.json`: exact package identity and
  dependency provenance, without an installed npm dependency tree.
- `LICENSE`, `NOTICE`, `licenses/**`, `LICENSES.json`: project and compiled
  dependency/runtime notices and their inventory.
- `INSTALL.md`, the OS installer, and `manifest.json`: installation guidance,
  precise file SHA-256/bytes, version, platform and build/runtime provenance.

Separate release downloads include flattened application inputs for relinking
the Bun/JavaScriptCore runtime, `RELINK.md`, archive release manifests and
checksums. Those inputs are not installed runtime dependencies.
The native package needs no system Node/Bun/npm, Java, Chromium or internal
model credential. It contains no Editor backend, SSO server, customer database,
credential or user workbook.

UPR inspection uses ExcelJS 4.4.0's ordinary Workbook through its official bare
entry. Unused streaming readers/writers and their `unzipper`, `binary` and
`buffers` dependencies are excluded from the actual native compilation graph.
The npm installation tree still includes those upstream dependencies. Native
notice assembly follows the exact compiler inputs and fails if any compiled
dependency lacks its notice; release/CDN checks also require a complete receipt.
A complete resource inventory alone is not proof of redistribution permission.

After component verification, use `hiq-editor login` and `hiq-editor doctor`.
Business calls still require the external SSO and native Editor API plus
existing account/organization/data permissions. The login yields a full SSO
login; `scope=editor` is purpose disclosure, not technical token confinement.
The backend datasource DTO and authoritative import-ID receipt deployment are
still unverified. Installation/MCP enumeration tests prove package readiness,
not real import/calculation/review permissions or success. Do not use production
writes to test this candidate. A separately authorized nonproduction environment
must establish backend version, receipt and account/organization ACL behavior
before enabling business imports. Preview installation is separate from that
integration gate. The repository's `docs/EDITOR_EXPERT_PLAN.md` contains the
engineering investigation and acceptance plan; it is not a bundled runtime file.
An isolated PostgreSQL test reproduced incorrect commit-failure and `Error`
behavior in the existing backend transaction dependency. Its backend fix and
actual UPR integration remain pending; a success DTO alone does not prove a
durable database commit.
If an import response or readback is incomplete, retain its known process ID
and investigate with `process-show`; never automatically repeat the import.
