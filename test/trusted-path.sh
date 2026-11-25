#!/bin/bash
# Checks setup/install.sh's trusted_path on its own (#2): the function is cut out of install.sh as is,
# so this tests the code root runs. Prints one line per case and exits 1 if any case is wrong.
set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
INSTALL=$REPO/setup/install.sh
eval "$(sed -n '/^trusted_path() {$/,/^}$/p' "$INSTALL")"
declare -F trusted_path >/dev/null || { echo "trusted_path not found in $INSTALL" >&2; exit 1; }

# /tmp is root's and sticky, so it passes; mktemp -d gives a 700 folder of ours under it.
T=$(mktemp -d -p /tmp ft-trusted-XXXXXX)
trap 'rm -rf "$T"' EXIT
fail=0
check() { # check <want> <name> <path>
  local got=REJECT
  trusted_path "$3" && got=TRUST
  [ "$got" = "$1" ] && echo "ok   $got $2" || { echo "FAIL $got $2 (want $1)"; fail=1; }
}

# Someone else's file: as root, hand it to nobody; otherwise our own files belong to "someone else"
# once SUDO_UID names another account.
mkdir -m 755 "$T/other"
install -m 644 /dev/null "$T/other/install.sh"
if [ "$(id -u)" = 0 ]; then
  chown 65534 "$T/other/install.sh"
  check REJECT "file owned by another uid" "$T/other/install.sh"
else
  SUDO_UID=$(( $(id -u) + 1 )) check REJECT "file owned by another uid" "$T/other/install.sh"
fi

# From here on the files are ours and we are the sudo caller, so only the modes decide.
export SUDO_UID=${SUDO_UID:-$(id -u)}

mkdir -m 775 "$T/groupw"
install -m 644 /dev/null "$T/groupw/install.sh"
check REJECT "group-writable folder" "$T/groupw/install.sh"

mkdir -m 1777 "$T/sticky"
install -m 644 /dev/null "$T/sticky/install.sh"
check TRUST "file of ours in a sticky world-writable folder" "$T/sticky/install.sh"

(umask 002 && git clone -q "$REPO" "$T/clone002")
check REJECT "clone made under umask 002" "$T/clone002/setup/install.sh"
(umask 022 && git clone -q "$REPO" "$T/clone022")
check TRUST "clone made under umask 022" "$T/clone022/setup/install.sh"

# The re-run line install.sh prints, run as written (only the URL and target swapped for local ones)
# from a shell whose umask is 002 like Debian 13's admin login.
line=$(grep -m1 -o '(umask 022 && git clone [^)]*)' "$INSTALL")
grep -qF "$line" "$REPO/README.md" || { echo "FAIL README.md lacks the re-run line: $line"; fail=1; }
[[ "$line" == '(umask 022 && git clone https://github.com/jinhologankim/fieldtest.git ~/fieldtest-install)' ]] \
  || { echo "FAIL unexpected re-run line: $line"; fail=1; }
guide=${line/https:\/\/github.com\/jinhologankim\/fieldtest.git/\"\$REPO\"}
guide=${guide/\~\/fieldtest-install/\"\$T/guide\"}
(umask 002 && eval "${guide/git clone/git clone -q}")
check TRUST "clone made by install.sh's re-run line under umask 002" "$T/guide/setup/install.sh"

exit $fail
