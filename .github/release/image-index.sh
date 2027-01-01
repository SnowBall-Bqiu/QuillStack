#!/usr/bin/env bash
# Combine the two tested Docker archives into an OCI index. Only the final
# multi-architecture reference needs a tag in the registry.
set -euo pipefail
[[ $# == 5 ]] || { echo 'Expected image, revision, two archives and output directory' >&2; exit 2; }
ref=$1 revision=$2 layout=$5
[[ $revision =~ ^[0-9a-f]{40}$ ]]
mkdir "$layout"
for arch in amd64 arm64; do
  archive=$3
  if [[ $arch == arm64 ]]; then archive=$4; fi
  skopeo copy --format oci "docker-archive:$archive:$ref" "oci:$layout:$arch"
  jq -ce --arg arch "$arch" '
    .manifests[] | select(.annotations["org.opencontainers.image.ref.name"]==$arch)
    | del(.annotations) | .platform={os:"linux",architecture:$arch}
  ' "$layout/index.json" > "$layout/$arch.json"
  manifest=$(jq -er '.digest' "$layout/$arch.json")
  config=$(jq -er '.config.digest' "$layout/blobs/sha256/${manifest#sha256:}")
  jq -e --arg arch "$arch" --arg revision "$revision" '
    .os=="linux" and .architecture==$arch and
    .config.Labels["org.opencontainers.image.revision"]==$revision
  ' "$layout/blobs/sha256/${config#sha256:}" >/dev/null
done

type=application/vnd.oci.image.index.v1+json
jq -cs --arg type "$type" '{schemaVersion:2,mediaType:$type,manifests:.}' \
  "$layout/amd64.json" "$layout/arm64.json" > "$layout/multi.json"
digest=$(sha256sum "$layout/multi.json" | cut -d ' ' -f1)
cp "$layout/multi.json" "$layout/blobs/sha256/$digest"
jq -cn --arg type "$type" --arg hash "sha256:$digest" --argjson size "$(wc -c < "$layout/multi.json")" '
  {schemaVersion:2, mediaType:$type, manifests:[{
    mediaType:$type, digest:$hash, size:$size,
    annotations:{"org.opencontainers.image.ref.name":"release"}
  }]}
' > "$layout/index.json"
skopeo inspect --raw "oci:$layout:release" | cmp - "$layout/multi.json"
