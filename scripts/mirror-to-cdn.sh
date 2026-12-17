#!/usr/bin/env bash
# Publication only: upload verified complete releases, never incomplete candidates.
# --artifacts DIR --dry-run verifies/prints a local release without network writes.
set -euo pipefail
TAG="${1:?Usage: mirror-to-cdn.sh vVERSION [--artifacts DIR] [--dry-run]}"
shift
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9]+(\.[A-Za-z0-9]+)*)?$ ]] || { echo 'Invalid release tag' >&2; exit 1; }
artifacts=
dry_run=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --artifacts) [ "$#" -ge 2 ] && [ -n "$2" ] || { echo 'Expected artifact directory' >&2; exit 1; }; artifacts=$2; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done
BUCKET="${DOWNLOAD_S3_BUCKET:-cortex-desktop-downloads}"
DIST="${DOWNLOAD_CF_DIST_ID:-E9A45DLEU078N}"
CDN=https://download.hiq.earth
REPO=${GITHUB_REPOSITORY:-HiQ-AI/tinker}
TOOL=tinker
cd "$(dirname "$0")/.."
temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT
if [ -z "$artifacts" ]; then
  artifacts=$temporary/release
  mkdir "$artifacts"
  gh release download "$TAG" --repo "$REPO" --dir "$artifacts" \
    --pattern 'hiq-editor-*' --pattern 'latest.json' --pattern 'checksums.txt' --pattern 'RELINK.md' --pattern 'install.sh'
fi
artifacts=$(cd "$artifacts" && pwd)
# Must run before the first S3 write. A partial license inventory blocks release.
python3 - "$artifacts" "${TAG#v}" <<'PYTHON'
import hashlib, json, pathlib, re, sys
root = pathlib.Path(sys.argv[1]); version = sys.argv[2]
latest = json.loads((root / 'latest.json').read_text(encoding='utf-8'))
if latest != {'schemaVersion': 1, 'version': version}: raise ValueError('Latest pointer differs from requested release')
for platform in ('darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'):
    manifest = json.loads((root / f'hiq-editor-{platform}.manifest.json').read_text(encoding='utf-8'))
    if manifest.get('schemaVersion') != 1 or manifest.get('name') != '@hiq-ai/hiq-editor' or manifest.get('version') != version or manifest.get('platform') != platform:
        raise ValueError(f'Release identity differs: {platform}')
    notices = manifest.get('dependencyNotices')
    if not isinstance(notices, dict) or notices.get('complete') is not True or notices.get('missing') != []:
        raise ValueError(f'Public distribution blocked by incomplete dependency notices: {platform}: {notices}')
    archive = manifest['archive']; expected_file = f'hiq-editor-{platform}.tar.gz'
    sha = manifest.get('payloadSha256')
    if not isinstance(sha, str) or not re.fullmatch('[a-f0-9]{64}', sha): raise ValueError('Invalid payload SHA-256')
    expected_root = f'hiq-editor-{version}-{sha[:12]}-{platform}'
    if archive.get('file') != expected_file or archive.get('rootDirectory') != expected_root: raise ValueError('Archive identity differs')
    file = root / expected_file
    if file.stat().st_size != archive.get('bytes') or hashlib.sha256(file.read_bytes()).hexdigest() != archive.get('sha256'): raise ValueError('Archive integrity differs')
verified = set()
for line in (root / 'checksums.txt').read_text(encoding='utf-8').splitlines():
    match = re.fullmatch(r'([a-f0-9]{64})  ([A-Za-z0-9._-]+)', line)
    if not match or match[2].startswith('.env'): raise ValueError('Invalid checksum filename')
    file = root / match[2]
    if file.is_symlink() or not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != match[1]: raise ValueError('Release checksum differs')
    verified.add(match[2])
if 'install.sh' not in verified:
    if tuple(map(int, version.split('-', 1)[0].split('.'))) >= (1, 0, 16): raise ValueError('Installer missing from release checksums')
    if (root / 'install.sh').exists(): raise ValueError('Installer missing from release checksums')
    if 'hiq-editor-linux-x64.manifest.json' not in verified: raise ValueError('Installer source manifest missing from release checksums')
    manifest = json.loads((root / 'hiq-editor-linux-x64.manifest.json').read_text(encoding='utf-8'))
    source = [file['sha256'] for file in manifest['source']['files'] if file['file'] == 'scripts/install.sh']
    if source != [hashlib.sha256(pathlib.Path('scripts/install.sh').read_bytes()).hexdigest()]: raise ValueError('Installer differs from release source')
print(f'Complete release {version}: all five manifests, archive receipts and dependency notices verified')
PYTHON
if [ "$dry_run" = true ]; then
  printf 'Verified only; no upload. Target: %s/cli/%s/releases/%s and latest.\n' "$CDN" "$TOOL" "$TAG"
  exit 0
fi
# Publish immutable version payloads before replacing the mutable latest pointer.
for TOOL in tinker hiq-editor; do
for file in "$artifacts"/*; do
  name=$(basename "$file")
  aws s3 cp "$file" "s3://$BUCKET/cli/$TOOL/releases/$TAG/$name" --cache-control 'public,max-age=31536000,immutable' --only-show-errors
done
for file in "$artifacts"/*; do
  name=$(basename "$file")
  [ "$name" != latest.json ] || continue
  aws s3 cp "$file" "s3://$BUCKET/cli/$TOOL/latest/$name" --cache-control 'public,max-age=300' --only-show-errors
done
aws s3 cp "$artifacts/latest.json" "s3://$BUCKET/cli/$TOOL/latest/latest.json" --cache-control 'public,max-age=300' --only-show-errors
installer=$artifacts/install.sh
if [ ! -f "$installer" ]; then installer=scripts/install.sh; fi
aws s3 cp "$installer" "s3://$BUCKET/cli/$TOOL/install.sh" --content-type 'text/x-shellscript' --cache-control 'public,max-age=300' --only-show-errors
aws s3 cp scripts/install.ps1 "s3://$BUCKET/cli/$TOOL/install.ps1" --content-type 'text/plain' --cache-control 'public,max-age=300' --only-show-errors
aws s3 cp INSTALL.md "s3://$BUCKET/cli/$TOOL/install.md" --content-type 'text/markdown' --cache-control 'public,max-age=300' --only-show-errors
aws s3 cp assets/tinker/process-document.schema.json "s3://$BUCKET/cli/$TOOL/schemas/process-document.schema.json" --content-type application/json --only-show-errors
aws cloudfront create-invalidation --distribution-id "$DIST" --paths "/cli/$TOOL/*" --query 'Invalidation.Id' --output text
printf 'Mirrored: %s/cli/%s/install.md\n' "$CDN" "$TOOL"
done
