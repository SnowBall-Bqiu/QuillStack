#!/bin/sh
set -eu
umask 077

fail() {
  echo "CMS 无法使用 $1。请检查 ./data 是否以读写方式挂载、宿主机目录权限及文件类型。请勿删除已有数据库。" >&2
  exit 1
}

as_cms() {
  setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs -- "$@"
}

# Only repair known paths that the service cannot already use. Never follow
# links or change an entire host directory tree.
repair() {
  [ ! -L "$1" ] || fail "$1"
  if [ "$2" = dir ]; then
    [ -d "$1" ] || fail "$1"
    if as_cms sh -c 'test -r "$1" && test -w "$1" && test -x "$1"' sh "$1"; then return; fi
    access=u+rwx
  else
    [ -f "$1" ] && [ "$(stat -c %h "$1")" = 1 ] || fail "$1"
    if as_cms sh -c 'test -r "$1" && test -w "$1"' sh "$1"; then return; fi
    access=u+rw
  fi
  if [ "$(stat -c %u "$1")" != "$uid" ]; then
    chown -h "$uid:$gid" "$1" || fail "$1"
  fi
  as_cms chmod "$access" "$1" || fail "$1"
}

if [ "$(id -u)" = 0 ]; then
  # A missing bind mount is created by Docker as root. For existing installs
  # prefer the host owner's numeric ID, including when the image has no such user.
  uid=$(stat -c %u /data)
  gid=$(stat -c %g /data)
  if [ "$uid" = 0 ]; then uid=10001; gid=10001; fi
  if [ "$gid" = 0 ]; then gid=10001; fi
  repair /data dir

  if [ "${CMS_MEDIA_DIR:-/data/media}" = /data/media ] && { [ -e /data/media ] || [ -L /data/media ]; }; then
    repair /data/media dir
    # A backup restored as root may include private uploads. Ignore other files.
    (
      cd -P /data/media
      [ "$PWD" = /data/media ] || fail /data/media
      find . -maxdepth 1 -regextype posix-extended -type f -links 1 \
        -regex './[[:xdigit:]]{32}\.[[:alnum:]]+' ! -uid "$uid" ! -perm -004 \
        -exec chown -h "$uid:$gid" -- {} +
    ) || fail /data/media
  fi

  # Only handle SQLite files directly under /data. Leave custom paths to SQLx.
  db=${DATABASE_URL:-sqlite:///data/cms.db}
  case "$db" in
    *mode=ro*|*mode=memory*|*immutable=1*|*immutable=true*) db='' ;;
    sqlite:///data/*) db=${db#sqlite:///data/} ;;
    sqlite://*) db=${db#sqlite://} ;;
    sqlite:*) db=${db#sqlite:} ;;
    *) db='' ;;
  esac
  db=${db%%\?*}
  case "$db" in
    */*|*%*) ;;
    *.db|*.sqlite|*.sqlite3)
      for file in "/data/$db" "/data/$db-wal" "/data/$db-shm" "/data/$db-journal"; do
        if [ -e "$file" ] || [ -L "$file" ]; then repair "$file" file; fi
      done ;;
  esac
  exec setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs -- /usr/local/bin/quillstack-cms "$@"
fi

cd /data || fail /data
[ -w . ] && [ -x . ] || fail /data
exec /opt/quillstack/bin/quillstack-cms "$@"
