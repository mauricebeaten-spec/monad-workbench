#!/bin/sh
# Runs in the private mount namespace. The request channel carries only a token.
set -eu
volume=$1
image=$2
channel=$3
destination=$4
umask 077
if [ "$#" = 4 ]; then
  while IFS= read -r token < "$channel/request"; do
    case "$token" in *[!0-9a-f]*|'') continue ;; esac
    [ "${#token}" = 32 ] || continue
    # A separate shell preserves errexit inside the copy and verification.
    outcome=$(/bin/sh "$0" "$volume" "$image" "$channel" "$destination" "$token") || outcome=FAIL
    printf '%s\n' "$outcome" > "$channel/$token.tmp"
    chmod 644 "$channel/$token.tmp"
    mv "$channel/$token.tmp" "$channel/$token.done"
  done
  exit
fi
token=$5
[ -d "$destination" ] && [ "$(realpath "$destination")" = "$destination" ] || exit 1
file="$destination/$(date -u +%Y%m%dT%H%M%SZ)-$token.ext4"
[ ! -e "$file" ] && [ ! -L "$file" ] && [ ! -e "$file.partial" ] && [ ! -L "$file.partial" ] || exit 1
(set -C; : > "$file.partial")
frozen=0
cleanup() {
  if [ "$frozen" = 1 ]; then fsfreeze -u "$volume"; fi
}
trap cleanup EXIT
trap 'exit 1' INT HUP TERM
fsfreeze -f "$volume"
frozen=1
cp --sparse=always "$image" "$file.partial"
original=$(sha256sum "$image")
fsfreeze -u "$volume"
frozen=0
sync "$file.partial"
copied=$(sha256sum "$file.partial")
[ "${copied%% *}" = "${original%% *}" ] && [ "$(stat -c %s "$file.partial")" = 1610612736 ] || exit 1
mv -T "$file.partial" "$file"
sync -f "$destination"
echo "${copied%% *}"
