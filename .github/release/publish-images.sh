#!/usr/bin/env bash
# Publish the exact two images tested offline on each native runner.
set -euo pipefail
[[ $GITHUB_ACTIONS == true && $RUNNER_ENVIRONMENT == github-hosted && $PWD == "$GITHUB_WORKSPACE" ]]
[[ $VERSION =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,70}$ && $VERSION != latest && $VERSION != static-* ]]
[[ $GITHUB_SHA == "$(git rev-parse HEAD)" ]]
repo="repos/$GITHUB_REPOSITORY"
image="ghcr.io/${GITHUB_REPOSITORY,,}"
if [[ $GITHUB_EVENT_NAME == workflow_dispatch ]]; then
  [[ $GITHUB_REF == refs/heads/main && $GITHUB_SHA == "$(gh api "$repo/commits/main" --jq .sha)" ]]
else
  [[ $GITHUB_EVENT_NAME == release && $GITHUB_REF == "refs/tags/$VERSION" ]]
  [[ $GITHUB_SHA == "$(gh api "$repo/commits/$VERSION" --jq .sha)" ]]
fi
release=$(gh api "$repo/releases/tags/$VERSION")
jq -e --arg version "$VERSION" '.tag_name==$version and .draft==false' <<<"$release" >/dev/null

tmp=$(mktemp -d "$RUNNER_TEMP/quillstack-images.XXXXXXXX")
export REGISTRY_AUTH_FILE="$tmp/auth.json"
trap 'skopeo logout ghcr.io >/dev/null 2>&1 || true' EXIT
printf '%s' "$GH_TOKEN" | skopeo login --username "$GITHUB_ACTOR" --password-stdin ghcr.io
if [[ ${PROMOTE_ONLY:-false} != true ]]; then
  (cd packages && sha256sum --check SHA256SUMS)
  for arch in amd64 arm64; do
    base="quillstack-$VERSION-docker-linux-$arch"
    tar -xOzf "packages/$base.tar.gz" "$base/images.tar" > "$tmp/$arch.tar"
  done
  for tag in "static-$VERSION" "$VERSION"; do
    bash .github/release/image-index.sh "$image:$tag" "$GITHUB_SHA" "$tmp/amd64.tar" "$tmp/arm64.tar" "$tmp/$tag"
  done
  for tag in "static-$VERSION" "$VERSION"; do
    skopeo copy --all --preserve-digests --retry-times 3 "oci:$tmp/$tag:release" "docker://$image:$tag"
    skopeo inspect --raw "docker://$image:$tag" | cmp - "$tmp/$tag/multi.json"
    echo "- $image:$tag (linux/amd64, linux/arm64)" >> "$GITHUB_STEP_SUMMARY"
  done
elif ! skopeo inspect --raw "docker://$image:$VERSION" > "$tmp/candidate.json" 2>"$tmp/error"; then
  # A new stable release can emit 'released' before 'published' has finished building.
  if grep -qi 'manifest unknown' "$tmp/error"; then
    echo 'The published job will promote the verified version once it is built.'
    exit 0
  fi
  cat "$tmp/error" >&2
  exit 1
fi

# Never roll latest back on a rebuild of an older release or a prerelease.
if [[ $(jq -r '.prerelease' <<<"$release") == false ]]; then
  latest_id=$(gh api "$repo/releases/latest" --jq .id)
  if [[ $latest_id == "$(jq -r '.id' <<<"$release")" ]]; then
    skopeo inspect --raw "docker://$image:$VERSION" > "$tmp/stable.json"
    jq -e '[.manifests[].platform | select(.os=="linux") | .architecture] | sort == ["amd64","arm64"]' "$tmp/stable.json" >/dev/null
    digest="sha256:$(sha256sum "$tmp/stable.json" | cut -d ' ' -f1)"
    skopeo copy --all --preserve-digests --retry-times 3 "docker://$image@$digest" "docker://$image:latest"
    skopeo inspect --raw "docker://$image:latest" | cmp - "$tmp/stable.json"
    echo "- $image:latest = $image:$VERSION ($digest)" >> "$GITHUB_STEP_SUMMARY"
  fi
fi
