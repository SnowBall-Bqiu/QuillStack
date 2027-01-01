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
