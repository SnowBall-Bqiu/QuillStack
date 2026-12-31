#!/bin/sh
set -eu
umask 077
package=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
data=${QUILLSTACK_DATA:-"${XDG_DATA_HOME:-$HOME/.local/share}/quillstack"}
case "$data" in /*) ;; *) echo 'QUILLSTACK_DATA needs an absolute path' >&2; exit 1;; esac
mkdir -p "$data"
cd "$data"
export CMS_BIND="${CMS_BIND:-127.0.0.1:8787}"
export CMS_SITE_URL="${CMS_SITE_URL:-http://127.0.0.1:9100}"
export CMS_ALLOWED_ORIGINS="${CMS_ALLOWED_ORIGINS:-$CMS_SITE_URL}"
export DATABASE_URL="${DATABASE_URL:-sqlite://cms.db?mode=rwc}"
export CMS_MEDIA_DIR="${CMS_MEDIA_DIR:-$data/media}"
export CMS_TEMPLATE_FILE="${CMS_TEMPLATE_FILE:-$package/template.zip}"
export CMS_SEED_CONTENT="${CMS_SEED_CONTENT:-false}"
exec "$package/bin/quillstack-cms" "$@"
