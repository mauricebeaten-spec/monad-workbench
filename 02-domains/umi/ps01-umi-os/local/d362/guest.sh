#!/bin/sh
set -eu
app=$1
cache=$2
[ -d "$app/apps/api/src" ] && [ -f "$app/local/d362/cluster.py" ] || exit 70
mkdir -p "$cache"
[ "$(realpath "$cache")" = "$cache" ] && [ "$(realpath "$app")" = "$app" ] || exit 70
mount --make-rprivate /
ip link set lo up
[ "$(ls /sys/class/net)" = lo ] || [ "$(awk -F: 'NR>2{gsub(/ /,"",$1);print $1}' /proc/net/dev)" = lo ] || exit 70
umask 077
case "${3:-desktop}" in
  desktop)
    volume_dir=$app/.local-c02-workbench
    mkdir -p "$volume_dir"
    [ "$(realpath "$volume_dir")" = "$volume_dir" ] || exit 70
    image=$volume_dir/umi-d362-pg17.ext4; lock=$volume_dir/cluster.lock; label=umi-c02-d362 ;;
  qa) volume_dir=$cache; image=$cache/umi-d362-qa-pg17.ext4; lock=$cache/qa-cluster.lock; label=umi-c02-qa ;;
  *) exit 70 ;;
esac
[ ! -L "$lock" ] && { [ ! -e "$lock" ] || { [ -f "$lock" ] && [ "$(stat -c %h "$lock")" = 1 ]; }; } || exit 71
exec 9>>"$lock"
flock -n 9 || { echo C02_CLUSTER_IN_USE >&2; exit 71; }
tools=$cache/tools
if [ ! -e "$image" ]; then
  created=$(mktemp "$volume_dir/umi-d362-new.XXXXXX")
  truncate -s 1536M "$created"
  mkfs.ext4 -q -m 1 -L "$label" "$created"
  mv -n "$created" "$image"
fi
[ -f "$image" ] && [ ! -L "$image" ] && [ "$(stat -c '%h %s' "$image")" = '1 1610612736' ] || exit 71
[ "$(blkid -p -s LABEL -o value "$image")" = "$label" ] || exit 71
mount -t tmpfs -o size=720m,mode=0755 tmpfs /tmp
root=/tmp/umi-c02
install -d -m 0755 "$root"
umask 022
tar --no-same-owner -xzf "$tools/public-linux-tools.tar.gz" -C "$root"
cp "$tools/local-pnpm-runtime.tar.gz" "$root/opt/c02-modules.tgz"
chroot "$root" /usr/bin/python3.8 -I -B -c 'import tarfile,posixpath as p; t=tarfile.open("/opt/c02-modules.tgz"); ms=t.getmembers(); safe=lambda n:p.normpath(n).startswith("opt/project/node_modules/.pnpm/"); assert all(m.name.startswith("opt/project/node_modules/") and ".." not in m.name.split("/") and (m.isfile() or m.issym() and safe(p.join(p.dirname(m.name),m.linkname)) or m.islnk() and safe(m.linkname)) for m in ms); t.extractall("/",members=ms)'
install -d -m 0755 "$root/opt/node" "$root/opt/umi" "$root/opt/project/sandbox" "$root/c02" "$root/dev" "$root/proc" "$root/etc" "$root/dev/shm" "$root/run" "$root/var/tmp"
tar --strip-components=1 -xJf "$tools/node-v24.21.0-linux-x64.tar.xz" -C "$root/opt/node" 'node-v24.21.0-linux-x64/bin/node'
install -m 755 "$tools/esbuild-linux-x64-0.28.2" "$root/opt/tools/esbuild-0.28.2"
install -d -m 1777 "$root/tmp"
mount -t proc proc "$root/proc"
for n in null urandom random zero; do touch "$root/dev/$n"; mount --bind "/dev/$n" "$root/dev/$n"; done
ln -s /proc/self/fd "$root/dev/fd"; ln -s /proc/self/fd/0 "$root/dev/stdin"
mount -t tmpfs -o size=32m,mode=1777 tmpfs "$root/dev/shm"
ln -s dash "$root/bin/sh"; ln -s python3.8 "$root/usr/bin/python3"
printf '%s\n' 'root:x:0:0:root:/root:/bin/sh' 'umi:x:1000:1000:Umi:/c02:/bin/sh' > "$root/etc/passwd"
printf '%s\n' 'root:x:0:' 'umi:x:1000:' > "$root/etc/group"
printf '%s\n' '127.0.0.1 localhost' > "$root/etc/hosts"; printf 'hosts: files\n' > "$root/etc/nsswitch.conf"
chmod 644 "$root/etc/passwd" "$root/etc/group" "$root/etc/hosts" "$root/etc/nsswitch.conf"
(cd "$app" && tar --exclude='node_modules' --exclude='.env*' -cf - apps/api/src apps/worker/src packages/contracts packages/domain packages/document-parser db/migrations contracts ops/service-runtime.mjs ops/test-target.ts ops/evidence-context.mjs ops/linux/local-storage.py ops/linux/backend-build.json ops/release-v2/daily-write.cjs package.json local/d362) | (cd "$root/opt/project/sandbox" && tar --no-same-owner -xf -)
chmod -R a+rX "$root/opt" "$root/usr" "$root/bin" "$root/lib" "$root/lib64"
mount -o loop,noatime,nodev,nosuid "$image" "$root/c02"
chmod 755 "$root/c02"; chown 1000:1000 "$root/c02"
install -d -m 0700 -o 1000 -g 1000 "$root/opt/project/sandbox/.local" "$root/opt/project/sandbox/.local/logs"
channel="$root/run/c063"
install -d -m 0755 "$channel"
mkfifo -m 0600 "$channel/request"
chown 1000:1000 "$channel/request"
/bin/sh "$app/local/d362/image-snapshot.sh" "$root/c02" "$image" "$channel" "$volume_dir/legacy-snapshots" &
snapshot_pid=$!
trap 'kill "$snapshot_pid" 2>/dev/null || true' EXIT
chroot "$root" /usr/bin/python3 -I -B /opt/project/sandbox/local/d362/cluster.py "$3"
