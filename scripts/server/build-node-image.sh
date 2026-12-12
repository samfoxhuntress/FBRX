#!/usr/bin/env bash
# Builds the FBRX Server Node image (2.8.0): Debian 13's own cloud image (genericcloud, with cloud-init) with FBRX
# Server installed in the node role. FBRX Virtual makes each AI Node from it (a layer over it), and the node's first
# start sets it up for its agent (fbrx-server-node-setup, run by cloud-init). No SSH server, no local accounts: people
# sign in with their accounts in the server's directory. Published beside the server bundle with its checksum.
#
# Needs root, qemu-utils, libguestfs-tools (virt-customize), gpgv and debian-archive-keyring, the internet, and the
# bundle from bundle.sh --with-node. The image itself never reaches the network while it is built.
#
#   sudo scripts/server/build-node-image.sh                  → dist/fbrx-server-node-<version>-amd64.qcow2 (+ .sha256)
#   sudo scripts/server/build-node-image.sh --base debian-13-genericcloud-amd64.qcow2
#                                                            starts from a cloud image already here (checked or not)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE=""
BUNDLE=""
OUT=""
MIRROR="https://cloud.debian.org/images/cloud/trixie/latest"
NAME="debian-13-genericcloud-amd64.qcow2"
DEBIAN="https://deb.debian.org/debian"
KEYRING=/usr/share/keyrings/debian-archive-keyring.gpg
# What the node role installs that Debian's cloud image does not have (the built-in AI runtime's OpenMP).
PACKAGES="libgomp1"

while [ $# -gt 0 ]; do
  case "$1" in
    --base) BASE="$2"; shift 2 ;;
    --bundle) BUNDLE="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) echo "Unknown option $1" >&2; exit 1 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "Run this as root (virt-customize reads the kernel to build the image)" >&2; exit 1; }
for t in qemu-img virt-customize virt-resize gpgv xz; do command -v "$t" >/dev/null || { echo "$t is needed (apt install qemu-utils libguestfs-tools)" >&2; exit 1; }; done

VERSION="$(node -p "require('$ROOT/apps/virtual/package.json').version")"
[ -n "$BUNDLE" ] || BUNDLE="$ROOT/dist/fbrx-server-$VERSION"
[ -f "$BUNDLE/fbrx-virtual/server.mjs" ] || { echo "No bundle at $BUNDLE: run scripts/server/bundle.sh --with-node first" >&2; exit 1; }
[ -f "$BUNDLE/fbrx-server-node-setup.mjs" ] || { echo "The bundle at $BUNDLE has no fbrx-server-node-setup.mjs: bundle it again" >&2; exit 1; }
ls "$BUNDLE"/node-v22.*-linux-x64.tar.xz >/dev/null 2>&1 || { echo "The bundle has no Node.js: run scripts/server/bundle.sh --with-node" >&2; exit 1; }
[ -n "$OUT" ] || OUT="$ROOT/dist/fbrx-server-node-$VERSION-amd64.qcow2"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export LIBGUESTFS_BACKEND=direct

if [ -z "$BASE" ]; then
  echo "Getting Debian 13's cloud image"
  curl -fsSL "$MIRROR/SHA512SUMS" -o "$WORK/SHA512SUMS"
  grep -q " $NAME\$" "$WORK/SHA512SUMS" || { echo "No $NAME listed at $MIRROR" >&2; exit 1; }
  BASE="$ROOT/dist/$NAME"
  if [ ! -f "$BASE" ]; then
    curl -fL --progress-bar "$MIRROR/$NAME" -o "$BASE.part"
    mv "$BASE.part" "$BASE"
  fi
  (cd "$(dirname "$BASE")" && grep " $NAME\$" "$WORK/SHA512SUMS" | sha512sum -c --quiet) || { echo "$NAME does not match Debian's checksum" >&2; rm -f "$BASE"; exit 1; }
fi
[ -f "$BASE" ] || { echo "No cloud image at $BASE" >&2; exit 1; }

# Room for FBRX on the image's own disk (a node's system disk grows to its full size at its first start).
qemu-img create -q -f qcow2 "$WORK/node.qcow2" 6G
virt-resize --quiet --expand /dev/sda1 "$BASE" "$WORK/node.qcow2"

# cloud-init: only the node's server tells it anything (NoCloud, from the address in its serial number), and no
# account of any kind is made.
cat >"$WORK/90-fbrx-server-node.cfg" <<'EOF'
# The FBRX Server Node: its server is its only source of settings, and nobody signs in with a local account.
datasource_list: [ NoCloud, None ]
users: []
disable_root: true
ssh_pwauth: false
growpart:
  mode: auto
  devices: [ "/" ]
EOF

# The Debian packages the node role needs, fetched here and checked from Debian's signing key down: the signed
# release file, the package list it names, and each package the list names.
[ -f "$KEYRING" ] || { echo "Debian's archive keyring is needed ($KEYRING: apt install debian-archive-keyring)" >&2; exit 1; }
echo "Getting $PACKAGES from Debian 13"
mkdir -p "$WORK/debs"
curl -fsSL "$DEBIAN/dists/trixie/InRelease" -o "$WORK/InRelease"
gpgv --keyring "$KEYRING" "$WORK/InRelease" 2>/dev/null || { echo "Debian's release file is not signed by Debian's archive key" >&2; exit 1; }
LIST="main/binary-amd64/Packages.xz"
LIST_SUM="$(awk -v f="$LIST" '/^SHA256:/ { s = 1; next } /^[A-Za-z]/ { s = 0 } s && $3 == f { print $1 }' "$WORK/InRelease")"
[ -n "$LIST_SUM" ] || { echo "Debian's release file does not list $LIST" >&2; exit 1; }
curl -fsSL "$DEBIAN/dists/trixie/$LIST" -o "$WORK/Packages.xz"
echo "$LIST_SUM  $WORK/Packages.xz" | sha256sum -c --quiet || { echo "Debian's package list does not match its release file" >&2; exit 1; }
xz -dc "$WORK/Packages.xz" >"$WORK/Packages"
for pkg in $PACKAGES; do
  read -r FILE SUM < <(awk -v p="$pkg" '/^Package: / { on = ($2 == p) } on && /^Filename: / { f = $2 } on && /^SHA256: / { s = $2 } /^$/ { if (on && f) { print f, s; done = 1; exit } on = 0 } END { if (!done && on && f) print f, s }' "$WORK/Packages")
  [ -n "${FILE:-}" ] && [ -n "${SUM:-}" ] || { echo "Debian 13 has no $pkg" >&2; exit 1; }
  curl -fsSL "$DEBIAN/$FILE" -o "$WORK/debs/$(basename "$FILE")"
  echo "$SUM  $WORK/debs/$(basename "$FILE")" | sha256sum -c --quiet || { echo "$(basename "$FILE") does not match Debian's package list" >&2; exit 1; }
done

# The install, run once inside the image, offline: Debian's packages first, then FBRX Server in the node role.
{
  printf '%s\n' '#!/bin/sh' 'set -e'
  printf '%s\n' 'dpkg -i /root/debs/*.deb'
  printf '%s\n' "cd /root/$(basename "$BUNDLE")" './install.sh --roles node --yes --no-start' 'apt-get clean'
} >"$WORK/install-node.sh"

echo "Installing FBRX Server $VERSION in the node role"
virt-customize -a "$WORK/node.qcow2" \
  --copy-in "$BUNDLE:/root" \
  --copy-in "$WORK/debs:/root" \
  --upload "$WORK/install-node.sh:/root/install-node.sh" \
  --run-command 'sh /root/install-node.sh' \
  --run-command "rm -rf /root/$(basename "$BUNDLE") /root/debs /root/install-node.sh" \
  --uninstall openssh-server \
  --upload "$WORK/90-fbrx-server-node.cfg:/etc/cloud/cloud.cfg.d/90-fbrx-server-node.cfg" \
  --hostname fbrx-server-node \
  --run-command 'passwd -l root' \
  --run-command 'cloud-init clean --logs --machine-id' \
  --run-command 'truncate -s 0 /etc/machine-id'

echo "Checking what the image holds"
virt-cat -a "$WORK/node.qcow2" /etc/fbrx-server-release | grep -q 'ROLES="node,ai"' || { echo "The image is not an FBRX Server Node (ROLES is not node,ai)" >&2; exit 1; }
virt-ls -a "$WORK/node.qcow2" /usr/local/sbin | grep -qx fbrx-server-node-setup || { echo "The image has no fbrx-server-node-setup" >&2; exit 1; }
if virt-ls -a "$WORK/node.qcow2" /usr/sbin | grep -qx sshd; then echo "The image still has an SSH server" >&2; exit 1; fi

echo "Compressing"
mkdir -p "$(dirname "$OUT")"
qemu-img convert -q -c -O qcow2 "$WORK/node.qcow2" "$OUT"
(cd "$(dirname "$OUT")" && sha256sum "$(basename "$OUT")" >"$(basename "$OUT").sha256")
echo "Built $OUT ($(du -h "$OUT" | cut -f1)), checksum in $(basename "$OUT").sha256"
