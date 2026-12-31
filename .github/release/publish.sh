#!/usr/bin/env bash
set -euo pipefail
[[ $GITHUB_ACTIONS == true && $GITHUB_EVENT_NAME == release && $GITHUB_REF == "refs/tags/$VERSION" ]]
[[ $VERSION =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,70}$ && $RELEASE_ID =~ ^[0-9]+$ ]]
[[ $GITHUB_SHA == "$(git rev-parse HEAD)" ]]
cd packages
sha256sum --check SHA256SUMS
repo="repos/$GITHUB_REPOSITORY"
release=$(gh api "$repo/releases/$RELEASE_ID")
jq -e --arg version "$VERSION" '.tag_name==$version and .draft==false' <<<"$release" >/dev/null
[[ $(gh api "$repo/commits/$VERSION" --jq '.sha') == "$GITHUB_SHA" ]]

# Safe for a retry after a partial upload. Never replace a maintainer's attachment.
for asset in quillstack-* SHA256SUMS; do
  hash="sha256:$(sha256sum "$asset" | cut -d ' ' -f1)"
  old=$(jq -r --arg name "$asset" '.assets[]|select(.name==$name)|.digest' <<<"$release")
  if [[ -n $old ]]; then
    [[ $old == "$hash" ]] || { echo "Refusing to replace $asset"; exit 1; }
  else
    gh release upload "$VERSION" "$asset" --repo "$GITHUB_REPOSITORY"
  fi
done
uploaded=$(gh api "$repo/releases/$RELEASE_ID")
for asset in quillstack-* SHA256SUMS; do
  hash="sha256:$(sha256sum "$asset" | cut -d ' ' -f1)"
  jq -e --arg name "$asset" --arg hash "$hash" \
    'any(.assets[]; .name==$name and .state=="uploaded" and .digest==$hash)' <<<"$uploaded" >/dev/null
done
echo "Verified all attached files for $VERSION." >> "$GITHUB_STEP_SUMMARY"

image="ghcr.io/${GITHUB_REPOSITORY,,}"
export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d "$RUNNER_TEMP/qs-docker.XXXXXXXX")
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
for arch in amd64 arm64; do
  base="quillstack-$VERSION-docker-linux-$arch"
  tar -xOzf "$base.tar.gz" "$base/images.tar" | docker image load
  for role in static web template api; do
    ref="$image:$role-$VERSION"
    [[ $(docker image inspect "$ref" --format '{{.Architecture}}') == "$arch" ]]
    [[ $(docker image inspect "$ref" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}') == "$GITHUB_SHA" ]]
    docker tag "$ref" "$ref-$arch"
    docker push "$ref-$arch"
  done
done
for role in static web template api; do
  ref="$image:$role-$VERSION"
  docker buildx imagetools create -t "$ref" "$ref-amd64" "$ref-arm64"
  docker buildx imagetools inspect "$ref" --raw | jq -e \
    '[.manifests[].platform|select(.os=="linux")|.architecture]|sort|unique==["amd64","arm64"]'
  echo "- $ref (linux/amd64, linux/arm64)" >> "$GITHUB_STEP_SUMMARY"
done
