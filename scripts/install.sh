#!/bin/sh
# Complete native package bootstrap, following LCA's mandatory release receipt.
set -eu
DEFAULT_BASE=https://download.hiq.earth/cli/tinker
source=$DEFAULT_BASE
version=
directory=
install_root=
agent=auto
yes=false
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'HELP'
HiQ Editor expert installer (macOS/Linux)
Usage: sh install.sh [--version VERSION] [--directory BIN] [--install-root ROOT]
                     [--agent auto|codex|claude-code|workbuddy|both|all|none]
                     [--source RELEASE_BASE] [--yes] [--help]
No Node/Bun/npm, shell configuration edits or credential changes.
--yes permits replacement of the former 0.11.0 native single CLI program only.
HELP
}
segment() { case "$1" in ''|*[!A-Za-z0-9._-]*) return 1 ;; [A-Za-z0-9]*) return 0 ;; *) return 1 ;; esac; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --yes) yes=true; shift ;;
    --version|--directory|--install-root|--agent|--source)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail "Expected a value after $1"
      case "$1" in --version) version=$2 ;; --directory) directory=$2 ;; --install-root) install_root=$2 ;; --agent) agent=$2 ;; --source) source=${2%/} ;; esac
      shift 2 ;;
    *) fail "Unknown argument: $1" ;;
  esac
done
case "$(uname -s)/$(uname -m)" in
  Darwin/arm64) platform=darwin-arm64 ;; Darwin/x86_64) platform=darwin-x64 ;;
  Linux/x86_64) platform=linux-x64 ;; Linux/aarch64|Linux/arm64) platform=linux-arm64 ;;
  *) fail 'No complete native package is available for this platform.' ;;
esac
case "$agent" in auto|codex|claude-code|workbuddy|both|all|none) ;; *) fail 'Unknown host agent.' ;; esac
[ -z "$version" ] || segment "$version" || fail 'Invalid release version.'
[ -n "$directory" ] || directory=${HOME:?HOME is required for default paths}/.local/bin
[ -n "$install_root" ] || install_root=${HOME:?HOME is required for default paths}/.local/share/hiq-editor/runtime
command -v curl >/dev/null 2>&1 || fail 'curl is required.'
command -v tar >/dev/null 2>&1 || fail 'tar is required.'
case "$platform" in linux-*) command -v python3 >/dev/null 2>&1 || fail 'Python 3 is required to parse mandatory release metadata.' ;; esac
temporary=$(mktemp -d "${TMPDIR:-/tmp}/hiq-editor-install.XXXXXX")
trap 'rm -rf -- "$temporary"' 0
trap 'exit 130' INT
trap 'exit 143' TERM
download() { curl --fail --silent --show-error --location --connect-timeout 30 --max-time 300 "$1" --output "$2"; }
field() {
  case "$platform" in
    darwin-*) /usr/bin/plutil -extract "$1" raw -expect "$2" -o - "$3" ;;
    *) python3 - "$1" "$2" "$3" <<'PYTHON'
import json, sys
with open(sys.argv[3], encoding='utf-8') as stream: value = json.load(stream)
for key in sys.argv[1].split('.'): value = value[key]
if (sys.argv[2] == 'string' and not isinstance(value, str)) or (sys.argv[2] == 'integer' and type(value) is not int):
    raise ValueError('Unexpected release metadata field type')
print(value)
PYTHON
    ;;
  esac
}
if [ -z "$version" ]; then
  download "$source/latest/latest.json" "$temporary/latest.json"
  [ "$(field schemaVersion integer "$temporary/latest.json")" = 1 ] || fail 'Unsupported latest release schema.'
  version=$(field version string "$temporary/latest.json")
  segment "$version" || fail 'Invalid latest release version.'
fi
location=$source/releases/v$version
manifest=$temporary/release-manifest.json
download "$location/hiq-editor-$platform.manifest.json" "$manifest"
[ "$(field schemaVersion integer "$manifest")" = 1 ] || fail 'Unsupported release schema.'
[ "$(field name string "$manifest")" = '@hiq-ai/hiq-editor' ] || fail 'Unexpected package identity.'
[ "$(field version string "$manifest")" = "$version" ] || fail 'Requested version differs from release receipt.'
[ "$(field platform string "$manifest")" = "$platform" ] || fail 'Requested platform differs from release receipt.'
payload_sha=$(field payloadSha256 string "$manifest")
archive_sha=$(field archive.sha256 string "$manifest")
for digest in "$payload_sha" "$archive_sha"; do
  [ "${#digest}" -eq 64 ] || fail 'Invalid release SHA-256.'
  case "$digest" in *[!0-9a-f]*) fail 'Invalid release SHA-256.' ;; esac
done
prefix=$(printf '%.12s' "$payload_sha")
root_name=hiq-editor-$version-$prefix-$platform
[ "$(field archive.rootDirectory string "$manifest")" = "$root_name" ] || fail 'Archive root differs from complete bundle identity.'
archive_file=hiq-editor-$platform.tar.gz
[ "$(field archive.file string "$manifest")" = "$archive_file" ] || fail 'Unexpected archive file.'
archive_bytes=$(field archive.bytes integer "$manifest")
[ "$archive_bytes" -gt 0 ] || fail 'Invalid archive size.'
installed_manifest=$install_root/current/manifest.json
if [ -x "$directory/tinker" ] && [ -x "$install_root/current/bin/tinker" ] \
  && [ -f "$installed_manifest" ] && [ ! -L "$installed_manifest" ] \
  && [ "$(field schemaVersion integer "$installed_manifest" 2>/dev/null || true)" = 1 ] \
  && [ "$(field name string "$installed_manifest" 2>/dev/null || true)" = '@hiq-ai/hiq-editor' ] \
  && [ "$(field version string "$installed_manifest" 2>/dev/null || true)" = "$version" ] \
  && [ "$(field platform string "$installed_manifest" 2>/dev/null || true)" = "$platform" ] \
  && [ "$(field payloadSha256 string "$installed_manifest" 2>/dev/null || true)" = "$payload_sha" ]; then
  printf 'HiQ Editor expert %s (%s) is already installed at %s\n' "$version" "$platform" "$directory/tinker" >&2
  exit 0
fi
archive=$temporary/$archive_file
printf 'Downloading complete HiQ Editor expert %s (%s)…\n' "$version" "$platform" >&2
download "$location/$archive_file" "$archive"
case "$platform" in
  linux-*) actual_bytes=$(stat -c %s "$archive"); actual_sha=$(sha256sum "$archive") ;;
  *) actual_bytes=$(/usr/bin/stat -f %z "$archive"); actual_sha=$(/usr/bin/shasum -a 256 "$archive") ;;
esac
[ "$actual_bytes" = "$archive_bytes" ] || fail 'Downloaded archive size differs from release receipt.'
[ "${actual_sha%% *}" = "$archive_sha" ] || fail 'Downloaded archive SHA-256 differs from release receipt.'
tar -tzf "$archive" > "$temporary/entries"
tar -tvzf "$archive" > "$temporary/types"
while IFS= read -r archive_entry; do
  case "$archive_entry" in "$root_name"|"$root_name/"|"$root_name/"*) ;; *) fail 'Archive entry is outside its bundle.' ;; esac
  case "/$archive_entry/" in */../*|*\\*) fail 'Archive entry is outside its bundle.' ;; esac
done < "$temporary/entries"
while IFS= read -r archive_entry; do case "$archive_entry" in -*|d*) ;; *) fail 'Archive links and special entries are not accepted.' ;; esac; done < "$temporary/types"
tar -xzf "$archive" -C "$temporary"
launcher=$temporary/$root_name/bin/tinker
[ -x "$launcher" ] || fail 'The complete package is missing its executable CLI.'
set -- install --directory "$directory" --install-root "$install_root" --agent "$agent" --release-receipt "$manifest" --json
if [ "$yes" = true ]; then set -- "$@" --yes; fi
"$launcher" "$@"
printf 'Complete package installed. Add %s to PATH if needed, then open a new host session.\n' "$directory"
printf 'Next: tinker doctor --offline; tinker login; tinker doctor. Backend access is a separate check.\n'
