#!/usr/bin/env bash
# 构建 6 个平台的 runner 单二进制 + manifest.json（供管理台接入引导下载）。
#
#   ./scripts/build-dist.sh            # 产物写入 runner/dist/
#   OUT_DIR=/tmp/fleet-dist ./scripts/build-dist.sh
#
# 产物部署：复制 dist/ 下的文件到 nginx html 根目录的 downloads/runner/。
set -euo pipefail

cd "$(dirname "$0")/.."

out="${OUT_DIR:-dist}"
mkdir -p "$out"

version="${RUNNER_VERSION:-$(git describe --tags --always --dirty 2>/dev/null || echo dev)}"
commit="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

filesize() {
  if stat -f%z "$1" >/dev/null 2>&1; then
    stat -f%z "$1"
  else
    stat -c%s "$1"
  fi
}

# os arch file-name
targets=(
  "linux amd64 agentgateway-runner-linux-amd64"
  "linux arm64 agentgateway-runner-linux-arm64"
  "darwin amd64 agentgateway-runner-darwin-amd64"
  "darwin arm64 agentgateway-runner-darwin-arm64"
  "windows amd64 agentgateway-runner-windows-amd64.exe"
  "windows arm64 agentgateway-runner-windows-arm64.exe"
)

entries=()
for target in "${targets[@]}"; do
  read -r os arch file <<<"$target"
  printf 'building %-7s %-5s -> %s\n' "$os" "$arch" "$out/$file"
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags "-s -w" -o "$out/$file" .
  chmod 0755 "$out/$file"
  entries+=("{\"os\":\"$os\",\"arch\":\"$arch\",\"file\":\"$file\",\"size\":$(filesize "$out/$file"),\"sha256\":\"$(sha256 "$out/$file")\"}")
done

platforms=$(IFS=,; echo "${entries[*]}")
cat >"$out/manifest.json" <<EOF
{
  "version": "$version",
  "commit": "$commit",
  "builtAt": "$built_at",
  "platforms": [$platforms]
}
EOF

cp scripts/install-windows-service.ps1 "$out/"

echo "wrote $out/manifest.json (version $version)"
echo "copied install-windows-service.ps1"
