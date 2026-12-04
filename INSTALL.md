# Install the HiQ Editor expert

The standalone distribution is a **complete native package**, not a resource-free
single file. The `1.0.5` stable release is available through
[HiQ Downloads](https://download.hiq.earth/cli/hiq-editor/latest/latest.json).
Install and upgrade use this public download service by default; neither
requires access to the private source repository.

macOS/Linux installation uses:

```sh
curl -fsSL https://download.hiq.earth/cli/hiq-editor/install.sh | sh -s -- --agent codex
```

For Claude Code or WorkBuddy, select `--agent claude-code` or `--agent workbuddy`.
`both` selects Codex and Claude Code; `all` selects all three; `none` installs
only commands. `auto` detects host directories and otherwise selects Codex.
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

## Exact-version downloads

Use the archive and matching platform receipt below for `1.0.5`, or pass
`--version 1.0.5` to the shell installer (`-Version 1.0.5` in PowerShell).
The [checksums](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/checksums.txt)
cover the release assets. Preserve the receipt alongside the archive and verify
its SHA-256 and byte length before extracting.

| Platform | Complete archive | Release receipt |
| --- | --- | --- |
| macOS Apple Silicon | [Download](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-darwin-arm64.tar.gz) | [Manifest](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-darwin-arm64.manifest.json) |
| macOS Intel | [Download](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-darwin-x64.tar.gz) | [Manifest](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-darwin-x64.manifest.json) |
| Linux x64 | [Download](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-linux-x64.tar.gz) | [Manifest](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-linux-x64.manifest.json) |
| Linux ARM64 | [Download](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-linux-arm64.tar.gz) | [Manifest](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-linux-arm64.manifest.json) |
| Windows x64 | [Download](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-win32-x64.tar.gz) | [Manifest](https://download.hiq.earth/cli/hiq-editor/releases/v1.0.5/hiq-editor-win32-x64.manifest.json) |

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
and complete versions; it leaves credentials, configuration, user files, custom
commands/Skills and legacy program backups. Changed files inside a managed
version cause a verification error and are preserved. No previous-version
ledger, credential migration, shell edits or hidden runtime fallback is used.
`install-skill --directory HOST_SKILLS` copies the same Skill into an explicit
host directory and rejects different content rather than merging it.

## System-managed installations

An upgrade writes to the managed root shown by `hiq-editor installation --json`.
If access to its installation lock is denied, ask the system installation
maintainer to perform the upgrade through the existing maintenance process.
An older CLI may show the underlying `EACCES` error instead of this guidance.

To use a separate copy without changing the system command or its installation,
run the installer as the same login user with separate command and runtime
directories in your home directory:

```sh
curl -fsSL https://download.hiq.earth/cli/hiq-editor/install.sh | sh -s -- \
  --directory "$HOME/.local/hiq-editor-user/bin" \
  --install-root "$HOME/.local/hiq-editor-user/runtime" --agent none
"$HOME/.local/hiq-editor-user/bin/hiq-editor" version
"$HOME/.local/hiq-editor-user/bin/hiq-editor" sources-search --title "ILCD" --classification DATA_SET_FORMATS --json
```

Replace `ILCD` with the desired title. Use the absolute command path to select
this copy regardless of PATH. It uses the same user's existing login and
configuration; environment credentials still take precedence. An older installer
may suggest running `login`; existing users can continue without signing in again.
Run this copy's `installation --json` or `upgrade --check --json` to inspect it and
`upgrade --target-version VERSION --yes --json` to upgrade it when its managed
root is writable by that user.

The package inventory is:

- `bin/hiq-editor` and `bin/hiq-editor-mcp`: Bun 1.4.2 compiled CLI and stdio MCP,
  sharing the same Editor operations. Windows additionally carries .exe/.cmd
  entries and its small native lifecycle PowerShell helper.
- `app/assets/hiq-editor/SKILL.md` and `process-document.schema.json`: the
  host Skill and the JSON Schema of the process document it teaches; host Skill
  registrations link to this directory, so `upgrade` updates both with the program.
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
credential or user file.

`draft-create` encodes the validated document with ExcelJS 4.4.0's ordinary
Workbook through its official bare entry. Unused streaming readers/writers and their `unzipper`, `binary` and
`buffers` dependencies are excluded from the actual native compilation graph. Native
notice assembly follows the exact compiler inputs and fails if any compiled
dependency lacks its notice; release/CDN checks also require a complete receipt.
A complete resource inventory alone is not proof of redistribution permission.

After component verification, use `hiq-editor doctor` to check Editor access.
Existing credentials are reused; run `hiq-editor login` only if you need to sign in.
Business calls still require the external SSO and native Editor API plus
existing account/organization/data permissions. The login yields a full SSO
login; `scope=editor` is purpose disclosure, not technical token confinement.
The server must return an authoritative `data.processId` for import readback;
a missing ID or unsupported datasource response causes an explicit upstream
contract error. End-to-end SSO/API-key authentication, account/organization ACLs
and business integration remain unverified. Installation and MCP enumeration
establish package readiness only. Verify the server contract, readback and
permissions in a separately authorized environment before enabling business
imports; do not use production writes for this validation.

If an import response or readback is incomplete, retain its known process ID
and investigate with `process-show`; never automatically repeat the import.
