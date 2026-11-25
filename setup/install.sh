#!/bin/bash
# One-time setup of a fieldtest server (Ubuntu 24.04 or Debian 13, arm64 or x64). Run as root:
#   sudo bash setup/install.sh base --name <install name> [--human <account>]
# CloudFormation runs it from UserData (setup/ec2.yaml). Everything after it happens in the setup
# wizard at http://127.0.0.1:4310 (fieldtest-web), opened through an SSM or SSH tunnel.
set -euo pipefail

usage() { echo "usage: sudo bash $0 base --name <install name> [--human <account>]" >&2; exit 2; }
[ "${1:-}" = base ] || usage
shift
NAME=""
HUMAN=fieldtest
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME=$2; shift 2 ;;
    --human) HUMAN=$2; shift 2 ;;
    *) usage ;;
  esac
done
[[ "$NAME" =~ ^[a-z0-9-]{1,32}$ ]] || { echo "--name은 영문 소문자·숫자·-, 32자 이하다" >&2; exit 2; }

AGENT=fieldtest-agent
ROOT=/srv/fieldtest
TOOL=$ROOT/code
DATA=$ROOT/data
RUNTIME=$ROOT/runtime
MIRROR=$ROOT/mirror.git
APPROVED=$ROOT/approved
HUMAN_HOME=/home/$HUMAN
CLONE=$HUMAN_HOME/clone
AGENT_HOME=/home/$AGENT
NODE_VERSION=24.20.0
declare -A NODE_SHA256=(
  [arm64]=5f4ddab610c1ab2016b3c227cebdbf6d9495161487e4739c7b90090595f465f7
  [x64]=2f2c0da162318f0de47665410c7c8c2ed3d36c8f3105de4bbc61176c70a7cbf2
)
CODEX_VERSION=0.162.1
PLAYWRIGHT_VERSION=1.63.0
# The Playwright inside the pinned Playwright MCP (lib/config.mjs PLAYWRIGHT_MCP) needs its own Chromium build.
MCP_PLAYWRIGHT_VERSION=1.64.0-alpha-1790635538000

step() { printf '\n== %s\n' "$*"; }

# Root runs this file, so it and every folder above it must belong to root (or the admin who called
# sudo) and be writable by no one else (#2). $TOOL is the human's after the first run: a re-run comes
# from a fresh clone. Sticky folders (/tmp) are fine: others cannot rename what they don't own there.
trusted_path() {
  local p uid mode
  p=$(realpath -e "$1") || return 1
  [ -f "$p" ] || return 1
  while :; do
    read -r uid mode < <(stat -c '%u %a' "$p")
    [ "$uid" = 0 ] || [ "$uid" = "${SUDO_UID:-0}" ] || return 1
    (( (8#$mode & 8#022) == 0 )) || { [ -d "$p" ] && (( 8#$mode & 8#1000 )); } || return 1
    [ "$p" = / ] && return 0
    p=$(dirname "$p")
  done
}
trusted_path "$0" || {
  cat >&2 <<MSG
$0 또는 그 상위 폴더를 root(또는 sudo를 부른 계정)가 아닌 계정이 바꿀 수 있다. root로 실행하지 않는다.
$TOOL은 첫 설치 뒤 사람 계정($HUMAN) 소유다. 관리자 계정에서 새로 clone해 거기서 실행한다:
  (umask 022 && git clone https://github.com/jinhologankim/fieldtest.git ~/fieldtest-install)
  sudo bash ~/fieldtest-install/setup/install.sh base --name $NAME --human $HUMAN
  rm -rf ~/fieldtest-install
MSG
  exit 1
}
# Nothing below needs the working folder, and npm and npx would read a project's .npmrc from it.
cd /
[ -d "$TOOL/.git" ] || { echo "$TOOL에 fieldtest 저장소가 없다. git clone https://github.com/jinhologankim/fieldtest $TOOL 뒤 다시 실행한다." >&2; exit 1; }

OS=$(. /etc/os-release && echo "$ID")
if [ "$OS" = debian ]; then
  # Debian's own Docker, not docker-ce: docker-ce conflicts with docker.io, which the server already has,
  # and comes from a third-party apt source. Its rootless scripts sit in contrib (see the Docker step).
  OS_PKGS=(docker.io docker-cli docker-buildx docker-compose rootlesskit slirp4netns)
  # Debian's staff (gid 50) is the group that writes /usr/local: a group of its own, so the keys (640)
  # and the data reach only the two accounts.
  GROUP=fieldtest
else
  OS_PKGS=(iptables-persistent docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin docker-ce-rootless-extras)
  GROUP=staff
fi

step "패키지 (gh, Docker, Xvfb, Python)"
install -d -m 0755 /etc/apt/keyrings
[ -f /etc/apt/sources.list.d/github-cli.list ] || {
  curl -fsSL -o /etc/apt/keyrings/githubcli-archive-keyring.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
}
[ "$OS" = debian ] || [ -f /etc/apt/sources.list.d/docker.list ] || {
  curl -fsSL -o /etc/apt/keyrings/docker.asc https://download.docker.com/linux/ubuntu/gpg
  chmod go+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
}
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -y -q git gh curl xz-utils jq rsync unzip ripgrep build-essential fonts-noto-cjk \
  python3 uidmap dbus-user-session xvfb "${OS_PKGS[@]}"
# Checks and e2e runs leave temp folders (fixtures, browser profiles); 2 days keeps the disk flat.
printf 'D /tmp 1777 root root 2d\n' > /etc/tmpfiles.d/tmp.conf

step "계정: $HUMAN(사람), $AGENT(에이전트)"
getent group "$GROUP" >/dev/null || groupadd "$GROUP"
id "$HUMAN" >/dev/null 2>&1 || useradd -m -d "$HUMAN_HOME" -s /bin/bash -g "$GROUP" "$HUMAN"
id "$AGENT" >/dev/null 2>&1 || useradd -m -d "$AGENT_HOME" -s /bin/bash -g "$GROUP" "$AGENT"
chmod 700 "$HUMAN_HOME" "$AGENT_HOME"
# Services of both run without a login session: the human's web/watch/slack, the agent's rootless Docker.
loginctl enable-linger "$HUMAN" "$AGENT"
printf '%s ALL=(%s) NOPASSWD: ALL\n' "$HUMAN" "$AGENT" > /etc/sudoers.d/fieldtest
chmod 440 /etc/sudoers.d/fieldtest
visudo -cf /etc/sudoers.d/fieldtest

step "에이전트는 인스턴스 메타데이터(IAM 자격 증명)에 접근하지 못한다"
if [ "$OS" = debian ]; then
  # This one rule at every boot, not netfilter-persistent: saving the whole table would freeze Tailscale's
  # rules into a copy that is restored before tailscaled starts.
  # No default dependencies: After=sysinit.target with Before=network-pre.target is a cycle on cloud-init images
  # (networkd -> wait-online -> cloud-init-network -> sysinit), and systemd would drop a job at boot to break it.
  cat > /etc/systemd/system/fieldtest-metadata-block.service <<UNIT
[Unit]
Description=fieldtest: $AGENT cannot reach the instance metadata
DefaultDependencies=no
After=local-fs.target
Wants=network-pre.target
Before=network-pre.target shutdown.target
Conflicts=shutdown.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'iptables -w -C OUTPUT -d 169.254.169.254 -m owner --uid-owner $AGENT -j REJECT 2>/dev/null || iptables -w -A OUTPUT -d 169.254.169.254 -m owner --uid-owner $AGENT -j REJECT'
ExecStop=-iptables -w -D OUTPUT -d 169.254.169.254 -m owner --uid-owner $AGENT -j REJECT

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now fieldtest-metadata-block.service
else
  iptables -C OUTPUT -d 169.254.169.254 -m owner --uid-owner "$AGENT" -j REJECT 2>/dev/null ||
    iptables -A OUTPUT -d 169.254.169.254 -m owner --uid-owner "$AGENT" -j REJECT
  netfilter-persistent save
fi

step "설치 설정 /etc/fieldtest/install.json"
install -d -m 0755 /etc/fieldtest
# Limits someone already set survive a rerun; a new install gets the defaults (setup/limits.sh).
. "$TOOL/setup/limits.sh"
LIMITS_JSON=$(jq -c '.limits // empty' /etc/fieldtest/install.json 2>/dev/null || true)
jq -n --arg name "$NAME" --arg human "$HUMAN" --arg agent "$AGENT" --arg code "$TOOL" --arg data "$DATA" \
  --arg runtime "$RUNTIME" --arg mirror "$MIRROR" --arg approved "$APPROVED" --arg clone "$CLONE" \
  --argjson limits "${LIMITS_JSON:-$LIMITS_DEFAULT}" \
  '{name: $name, human: $human, agent: $agent, code: $code, data: $data, runtime: $runtime, mirror: $mirror, approved: $approved, clone: $clone, webPort: 4310, limits: $limits}' \
  > /etc/fieldtest/install.json
LIMITS=$(service_limits /etc/fieldtest/install.json)

step "디렉터리: $ROOT·런타임(root), 코드·승인·미러(사람), 데이터(에이전트)"
# $ROOT first. An older install gave it to the human, who could rename anything in it; once it is root's
# the names below are fixed, so the checks after this can't be raced (#2).
chown root:root "$ROOT"
chmod 0755 "$ROOT"
for d in "$TOOL" "$DATA" "$RUNTIME" "$MIRROR" "$APPROVED"; do
  [ ! -L "$d" ] || { echo "$d가 심볼릭 링크다. 무엇인지 확인하고 지운 뒤 다시 실행한다." >&2; exit 1; }
done
# Changes inside a tree another account owns run as that account: a recursive chmod as root follows a
# file swapped for a symlink mid-walk. chown -R does not follow links.
chown -R "$HUMAN":"$GROUP" "$TOOL"
sudo -u "$HUMAN" chmod -R go-w "$TOOL"
install -d -o "$AGENT" -g "$GROUP" -m 2775 "$DATA"
chown -R "$AGENT":"$GROUP" "$DATA"
sudo -u "$AGENT" bash -c 'mkdir -p "$1"/{tickets,runs,worktrees.noindex,run,base-checks} && find "$1" -type d -exec chmod 2775 {} +' _ "$DATA"
# The approved recipe, its history, the real keys and the wizard's state: the agent reads, never
# replaces (design §7.2). Outside $DATA, which the agent owns.
install -d -o "$HUMAN" -g "$GROUP" -m 0755 "$APPROVED"
# The human's GitHub mirror (setup/start.sh fills it). Made here because the human can't write $ROOT.
install -d -o "$HUMAN" -g "$GROUP" -m 0755 "$MIRROR"
# Root runs node, npm and corepack from $RUNTIME. Anything in it not root's, or writable by others, may
# have been put there while $ROOT was the human's: download it again rather than run it.
if [ -n "$(find "$RUNTIME" \( ! -user root -o ! -group root -o \( ! -type l -perm /022 \) \) -print -quit 2>/dev/null)" ]; then
  rm -rf "$RUNTIME"
fi

step "Node $NODE_VERSION, pnpm, Codex $CODEX_VERSION → $RUNTIME/node"
ARCH=$(dpkg --print-architecture)
case "$ARCH" in arm64) NODE_ARCH=arm64 ;; amd64) NODE_ARCH=x64 ;; *) echo "지원하지 않는 CPU: $ARCH" >&2; exit 1 ;; esac
if [ "$("$RUNTIME/node/bin/node" -v 2>/dev/null)" != "v$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  curl -fsSL -o "$tmp/node.tar.xz" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$NODE_ARCH.tar.xz"
  echo "${NODE_SHA256[$NODE_ARCH]}  $tmp/node.tar.xz" | sha256sum -c -
  mkdir -p "$RUNTIME"
  rm -rf "$RUNTIME/node"
  tar -xJf "$tmp/node.tar.xz" -C "$tmp"
  mv "$tmp/node-v$NODE_VERSION-linux-$NODE_ARCH" "$RUNTIME/node"
  rm -rf "$tmp"
fi
PATH="$RUNTIME/node/bin:$PATH" corepack enable --install-directory "$RUNTIME/node/bin" pnpm
PATH="$RUNTIME/node/bin:$PATH" npm install -g --no-fund --no-audit "@openai/codex@$CODEX_VERSION"
chown -R root:root "$RUNTIME"
chmod -R go-w "$RUNTIME"

AS_AGENT=(sudo -u "$AGENT" -H env COREPACK_ENABLE_DOWNLOAD_PROMPT=0 "PATH=$RUNTIME/node/bin:$AGENT_HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
AS_HUMAN=(sudo -u "$HUMAN" -H env "PATH=$RUNTIME/node/bin:/usr/bin:/bin:/usr/sbin:/sbin")

step "브라우저: Playwright $PLAYWRIGHT_VERSION 의존 패키지, MCP용 Chromium"
PATH="$RUNTIME/node/bin:$PATH" npx -y "playwright@$PLAYWRIGHT_VERSION" install-deps chromium
"${AS_AGENT[@]}" bash -c "cd ~ && npx -y playwright@$MCP_PLAYWRIGHT_VERSION install chromium"

step "Claude Code ($AGENT)"
[ -x "$AGENT_HOME/.local/bin/claude" ] || "${AS_AGENT[@]}" bash -c 'cd "$HOME" && curl -fsSL https://claude.ai/install.sh | bash'
"${AS_AGENT[@]}" "$AGENT_HOME/.local/bin/claude" --version
# The agent runs on its prompts alone: no personal instructions in its home.
"${AS_AGENT[@]}" mkdir -p "$AGENT_HOME/.codex" "$AGENT_HOME/.claude" "$AGENT_HOME/.config/fieldtest"
"${AS_AGENT[@]}" chmod 700 "$AGENT_HOME/.config/fieldtest"

step "Docker rootless ($AGENT 전용). docker 그룹은 root와 같은 권한이라 쓰지 않는다"
systemctl disable --now docker.service docker.socket
rm -f /var/run/docker.sock
ROOTLESS_BIN=/usr/bin
if [ "$OS" = debian ]; then
  # docker.io keeps the rootless scripts in contrib, and the setup tool runs docker from the folder it
  # finds them in; the unit it writes starts dockerd-rootless.sh from there too.
  ROOTLESS_BIN=$RUNTIME/docker-rootless
  install -d -m 0755 "$ROOTLESS_BIN"
  ln -sf /usr/share/docker.io/contrib/dockerd-rootless.sh /usr/share/docker.io/contrib/dockerd-rootless-setuptool.sh /usr/bin/docker "$ROOTLESS_BIN/"
  # Rootless dockerd cannot load kernel modules and Debian does not load ip_tables at boot.
  modprobe ip_tables || [ -d /sys/module/ip_tables ]
fi
AGENT_UID=$(id -u "$AGENT")
systemctl start "user@$AGENT_UID.service"
sudo -u "$AGENT" -H env XDG_RUNTIME_DIR="/run/user/$AGENT_UID" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$AGENT_UID/bus" \
  PATH="$ROOTLESS_BIN:/usr/bin:/bin:/usr/sbin:/sbin" dockerd-rootless-setuptool.sh install
sudo -u "$AGENT" -H env XDG_RUNTIME_DIR="/run/user/$AGENT_UID" DOCKER_HOST="unix:///run/user/$AGENT_UID/docker.sock" docker info --format '{{.ServerVersion}}'

ln -sf "$TOOL/bin/fieldtest" /usr/local/bin/fieldtest

step "설치 마법사 (fieldtest-web, $HUMAN의 user unit)"
"${AS_HUMAN[@]}" bash -c "umask 022 && cd '$TOOL/web' && npm ci --no-audit --no-fund && npm run build && chmod -R go-w ."
HUMAN_UID=$(id -u "$HUMAN")
systemctl start "user@$HUMAN_UID.service"
# As the human: root writing or chown-ing in the human's home would follow a symlink put there.
"${AS_HUMAN[@]}" install -d -m 0700 "$HUMAN_HOME/.config" "$HUMAN_HOME/.config/fieldtest" "$HUMAN_HOME/.config/systemd" "$HUMAN_HOME/.config/systemd/user"
"${AS_HUMAN[@]}" tee "$HUMAN_HOME/.config/systemd/user/fieldtest-web.service" >/dev/null <<UNIT
[Unit]
Description=fieldtest dashboard and setup wizard on 127.0.0.1:4310

[Service]
WorkingDirectory=$DATA
ExecStart=/bin/bash $TOOL/setup/web-run.sh
Restart=always
RestartSec=10
$LIMITS
StandardOutput=append:$DATA/run/web.log
StandardError=append:$DATA/run/web.log

[Install]
WantedBy=default.target
UNIT
sudo -u "$HUMAN" XDG_RUNTIME_DIR="/run/user/$HUMAN_UID" systemctl --user daemon-reload
sudo -u "$HUMAN" XDG_RUNTIME_DIR="/run/user/$HUMAN_UID" systemctl --user enable --now fieldtest-web.service

echo
echo "base 완료. 터널을 열고 http://127.0.0.1:4310 에서 설치 마법사를 진행한다."
