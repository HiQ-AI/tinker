# Install Tinker

The standalone distribution is a **complete native package**, not a resource-free
single file. Stable releases are available through
[HiQ Downloads](https://download.hiq.earth/cli/tinker/latest/latest.json).
Install and upgrade use this public download service by default; neither
requires access to the private source repository.

macOS/Linux installation uses:

```sh
curl -fsSL https://download.hiq.earth/cli/tinker/install.sh | sh -s -- --agent codex
```

For Claude Code or WorkBuddy, select `--agent claude-code` or `--agent workbuddy`.
`both` selects Codex and Claude Code; `all` selects all three; `none` installs
only commands. `auto` detects host directories and otherwise selects Codex.
Installers never modify your shell configuration or persistent PATH.
Add the displayed command directory to your PATH yourself if needed.

Windows PowerShell uses an explicit script file when parameters are needed:

```powershell
$installer = Join-Path ([IO.Path]::GetTempPath()) 'tinker-install.ps1'
Invoke-WebRequest https://download.hiq.earth/cli/tinker/install.ps1 -OutFile $installer
& $installer -Agent workbuddy
```

The installer requires native bootstrap tools: `curl`, `tar` and a JSON reader
(`python3` on Linux or system `plutil` on macOS); Windows uses PowerShell and
`tar.exe`. These tools download and verify the archive, and are not bundled
models or backend services. Each archive's version, platform, byte length and
SHA-256 must match its mandatory release receipt. No missing-checksum bypass.

## Exact-version downloads

For the `1.2.1` release, use the matching archive and platform receipt below, or pass
`--version 1.2.1` to the shell installer (`-Version 1.2.1` in PowerShell).
The [checksums](https://download.hiq.earth/cli/tinker/releases/v1.2.1/checksums.txt)
cover the release assets. Preserve the receipt alongside the archive and verify
its SHA-256 and byte length before extracting.

| Platform | Complete archive | Release receipt |
| --- | --- | --- |
| macOS Apple Silicon | [Download](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-darwin-arm64.tar.gz) | [Manifest](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-darwin-arm64.manifest.json) |
| macOS Intel | [Download](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-darwin-x64.tar.gz) | [Manifest](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-darwin-x64.manifest.json) |
| Linux x64 | [Download](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-linux-x64.tar.gz) | [Manifest](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-linux-x64.manifest.json) |
| Linux ARM64 | [Download](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-linux-arm64.tar.gz) | [Manifest](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-linux-arm64.manifest.json) |
| Windows x64 | [Download](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-win32-x64.tar.gz) | [Manifest](https://download.hiq.earth/cli/tinker/releases/v1.2.1/hiq-editor-win32-x64.manifest.json) |

For an extracted local candidate, run its own executable:

```sh
./BUNDLE/bin/tinker install --directory /EXPLICIT/BIN --install-root /EXPLICIT/ROOT --agent codex
```

On Windows use `BUNDLE\bin\tinker.cmd`. The .cmd entry runs the CLI from a
temporary executable image so upgrade/uninstall can release the installed
Windows executable. It does not contain a second CLI/business argument parser.
Use the .cmd entry for lifecycle operations, not the .exe directly.

The managed root defaults to `~/.local/share/hiq-editor/runtime`, with complete
version directories under `versions/` and one `current` link. The command
directory defaults to `~/.local/bin`; it contains `tinker` and
`tinker-mcp`, with `hiq-editor` and `hiq-editor-mcp` aliases (Windows .cmd entries and one private runtime junction).
Native Skills are registered as `tinker` in `~/.agents/skills`,
`~/.claude/skills` or `~/.workbuddy/skills`. Open a new host session to discover
the Skill, or read its installed SKILL.md directly in the current session.

Different existing commands, custom Skill content and unknown files are
preserved and cause an explicit conflict. An existing official 0.11.0 native
single CLI requires `install --yes` to replace **only the program**, with its
old image kept under `registration-backups/`. All credentials and endpoint
configuration remain unchanged. A custom command is not replaced by `--yes`.

```sh
tinker doctor --offline --json
tinker upgrade --check --json
tinker upgrade --target-version VERSION --yes --json
tinker uninstall --yes --json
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

The package inventory is:

- `bin/tinker` and `bin/tinker-mcp`: Bun 1.4.2 compiled CLI and stdio MCP,
  sharing the same Editor operations. Windows additionally carries .exe/.cmd
  entries and its small native lifecycle PowerShell helper.
- `app/assets/tinker/SKILL.md` and `process-document.schema.json`: the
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

`draft-upr-check` reads the workbook with `read-excel-file`. Native
notice assembly follows the exact compiler inputs and fails if any compiled
dependency lacks its notice; release/CDN checks also require a complete receipt.
A complete resource inventory alone is not proof of redistribution permission.

## Sign in

`hiq-editor` now forwards to `tinker`. Run `tinker login` again after upgrading an old SSO session. For an assistant, use `tinker login --agent` and have the account owner confirm offline access. Select the enterprise identity for drafts. Check `tinker whoami --json` and `tinker datasources-list --json` before writing.

The CLI stores device credentials in `~/.config/tinker/credentials.json` (0600). `tinker logout` revokes the device grant and removes that file. Existing personal API keys work via `HIQ_EDITOR_API_KEY`. Host credentials take priority: unset both `HIQ_EDITOR_TOKEN` and `HIQ_EDITOR_API_KEY` to use device login.

The default issuer is `https://x.hiqlcd.com/oidc`. Set `HIQ_EDITOR_OAUTH_URL`, `HIQ_EDITOR_API_URL` and `HIQ_EDITOR_SSO_USER_INFO_URL` together when switching environments.
