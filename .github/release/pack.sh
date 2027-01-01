#!/usr/bin/env bash
set -euo pipefail
[[ $GITHUB_ACTIONS == true && $PWD == "$GITHUB_WORKSPACE" && $RUNNER_ENVIRONMENT == github-hosted ]]
[[ $ARCH == amd64 || $ARCH == arm64 ]]
[[ $VERSION =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,70}$ && $VERSION != latest && $VERSION != static-* ]]
[[ $GITHUB_SHA == "$(git rev-parse HEAD)" ]]
export IMAGE="ghcr.io/${GITHUB_REPOSITORY,,}"
export BUILDX_NO_DEFAULT_ATTESTATIONS=1
out="$PWD/_qs/release"
tmp=$(mktemp -d "$RUNNER_TEMP/quillstack-release.XXXXXXXX")
prefix="quillstack-$VERSION"
native="$tmp/$prefix-linux-$ARCH"
docker="$tmp/$prefix-docker-linux-$ARCH"
stat="$tmp/$prefix-static"
mkdir -p "$out" "$native/bin" "$native/web" "$docker" "$stat/html" "$tmp/unpack"
node .github/release/config.mjs "$native" "$docker" "$stat"

# Build natively on the target architecture. Extract the exact files the containers run.
labels=(--label "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"
  --label "org.opencontainers.image.revision=$GITHUB_SHA" --label "org.opencontainers.image.version=$VERSION")
refs=()
for part in static cms; do
  ref="$IMAGE:$VERSION"
  if [[ $part == static ]]; then ref="$IMAGE:static-$VERSION"; fi
  refs+=("$ref")
  docker build "${labels[@]}" --target "$part" -t "$ref" .
  [[ $(docker image inspect "$ref" --format '{{.Os}}/{{.Architecture}}') == "linux/$ARCH" ]]
  container=$(docker create "$ref")
  case "$part" in
    cms)
      docker cp "$container:/usr/local/bin/quillstack-cms" "$native/bin/quillstack-cms"
      docker cp "$container:/opt/quillstack/template.zip" "$native/template.zip"
      docker cp "$container:/opt/quillstack/web/." "$native/web"
      docker cp "$container:/opt/quillstack/fonts" "$native/fonts"
      test -s "$native/fonts/wqy-microhei.ttc" && test -s "$native/fonts/COPYRIGHT"
      ;;
    static) docker cp "$container:/usr/share/nginx/html/." "$stat/html" ;;
  esac
  docker rm -v "$container" >/dev/null
done
install -m 755 .github/release/start.sh "$native/start.sh"
chmod 755 "$native/bin/quillstack-cms"
for folder in "$native" "$docker" "$stat"; do
  cp LICENSE "$folder/"
  cp docs/release-packages.md "$folder/README.md"
  printf '%s\n%s\n' "$VERSION" "$GITHUB_SHA" > "$folder/VERSION"
done
# Only the inputs needed to rebuild the reader and admin frontend. No local installs or content.
git archive --format=tar.gz --prefix=frontend/ -o "$native/frontend-source.tar.gz" HEAD -- \
  LICENSE package.json package-lock.json next.config.ts postcss.config.mjs tailwind.config.ts tsconfig.json \
  src cms-web scripts/build.mjs scripts/cms-output.mjs scripts/stage-release.mjs services/cms/src/document.rs
cp "$native/frontend-source.tar.gz" "$docker/"
docker image save -o "$docker/images.tar" "${refs[@]}"
archive() {
  local base
  base=$(basename "$1")
  tar -C "$tmp" -czf "$out/$base.tar.gz" "$base"
  tar -C "$tmp/unpack" -xzf "$out/$base.tar.gz"
}
archive "$native"
archive "$docker"
archive "$stat"
if [[ $ARCH == amd64 ]]; then
  cp "$docker/compose.yaml" "$out/$prefix-compose.yaml"
  cp plugins/baiqiu/baiqiu.zip "$out/$prefix-baiqiu.zip"
fi
native="$tmp/unpack/$(basename "$native")"
docker="$tmp/unpack/$(basename "$docker")"
stat="$tmp/unpack/$(basename "$stat")"
tar -C "$tmp/unpack" -xzf "$native/frontend-source.tar.gz"
(
  cd "$tmp/unpack/frontend"
  npm ci --no-audit --no-fund
  npm run build:cms
  # Compare all bundled files, including split JS chunks and both stylesheets.
  diff -qr dist/cms "$native/web"
)
# Drop the runner-only tags before loading the actual distribution archive.
docker image rm "${refs[@]}" >/dev/null
docker image load -i "$docker/images.tar"
node .github/release/smoke.mjs "$native" "$docker" "$stat"
if [[ $ARCH == arm64 ]]; then
  # The static HTML archive is platform-independent. Publish it only once.
  mv "$out/$prefix-static.tar.gz" "$tmp/"
fi
