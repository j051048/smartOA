#!/usr/bin/env bash
# Ubuntu 24.04 dedicated host. Preview is read-only. Never run downloaded setup scripts.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG NODE_OPTIONS NODE_PATH APT_CONFIG
die(){ printf '%s\n' "$1" >&2; exit 2; }
usage(){ printf '%s\n' 'bash scripts/linux-host-bootstrap.sh --school CODE [--offline] [--apply --confirm CODE]'; }
school= confirm= offline=0 apply=0
while (($#)); do
  case "$1" in
    --school) [[ $# -ge 2 && -z "$school" && -n "$2" ]] || die 'invalid school'; school=$2; shift 2;;
    --confirm) [[ $# -ge 2 && -z "$confirm" && -n "$2" ]] || die 'invalid confirmation'; confirm=$2; shift 2;;
    --offline) ((offline==0)) || die 'duplicate --offline'; offline=1; shift;;
    --apply) ((apply==0)) || die 'duplicate --apply'; apply=1; shift;;
    --help) usage; exit 0;;
    *) usage; exit 2;;
  esac
done
[[ $school =~ ^[a-z][a-z0-9_]{2,31}$ && $school != office && $school != pilot && $school != campus_pilot ]] || die 'invalid school'
if ((apply)); then
  [[ $confirm == "$school" && $EUID -eq 0 ]] || die 'write requires root and --confirm CODE'
else
  [[ -z $confirm ]] || die '--confirm requires --apply'
fi
[[ $(uname -s) == Linux && $(uname -m) == x86_64 && -r /etc/os-release ]] || die 'requires Ubuntu Linux x86-64'
# shellcheck disable=SC1091
. /etc/os-release
[[ $ID == ubuntu ]] || die 'requires Ubuntu'
if [[ $VERSION_ID != 24.04 ]]; then
  [[ $VERSION_ID == 22.04 && $apply == 0 && $offline == 1 ]] || die 'requires Ubuntu 24.04'
  printf '%s\n' 'Ubuntu 22.04: inspection only, use Ubuntu 24.04 for deployment'
fi
node_ok(){ command -v node >/dev/null && node -p 'process.versions.node' 2>/dev/null | grep -Eq '^(22|24)\.'; }
compose_ok(){ docker compose version --short 2>/dev/null | grep -Eq '^v?([2-9]|[1-9][0-9]+)\.'; }
docker_ok(){
  local endpoint
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null) || return 1
  [[ $endpoint == unix:///var/run/docker.sock || $endpoint == unix:///run/docker.sock ]] || return 1
  [[ $(docker --host "$endpoint" version --format '{{.Server.Os}}/{{.Server.Arch}}' 2>/dev/null) == linux/amd64 ]]
}
inventory(){
  missing=()
  for tool in openssl nginx certbot tar; do
    command -v "$tool" >/dev/null || missing+=("$tool")
  done
  [[ -r /etc/ssl/certs/ca-certificates.crt ]] || missing+=(ca-certificates)
  if ! command -v docker >/dev/null; then missing+=(docker.io docker-compose-v2)
  elif ! compose_ok; then missing+=(docker-compose-v2); fi
  node_ok || missing+=(nodejs)
}
inventory
if ((${#missing[@]})); then printf 'Missing or incompatible packages: %s\n' "${missing[*]}"; fi
if ((!apply)); then
  if ! docker_ok; then printf '%s\n' 'Local Docker Engine not ready'; exit 1; fi
  ((${#missing[@]}==0)) || exit 1
  printf 'Ready for offline bundle checks: %s\n' "$school"
  exit 0
fi
[[ -d /run/systemd/system ]] || die 'requires an active systemd host'
if ((${#missing[@]})); then
  ((offline==0)) || die 'offline mode requires all packages pre-installed'
  if command -v docker >/dev/null && ! compose_ok && ! dpkg-query -W -f='${Status}' docker.io 2>/dev/null | grep -q 'install ok installed'; then
    die 'existing Docker distribution detected; install its matching Compose plugin before continuing'
  fi
  export DEBIAN_FRONTEND=noninteractive
  apt_safe(){ apt-get -o Acquire::AllowInsecureRepositories=false -o APT::Get::AllowUnauthenticated=false -o APT::Update::Error-Mode=any "$@"; }
  apt_safe update
  if ! node_ok; then
    apt_safe install --no-remove --no-install-recommends -y ca-certificates curl gnupg
    key=/etc/apt/keyrings/smartoa-nodesource.gpg
    source_list=/etc/apt/sources.list.d/smartoa-nodesource.sources
    tmp=$(mktemp -d)
    trap 'rm -f -- "$tmp/key.asc" "$tmp/key.gpg" "$tmp/nodesource.sources"; rmdir -- "$tmp"' EXIT
    [[ ! -L $source_list && ! -L $key ]] || die 'unsafe NodeSource path'
    curl --proto '=https' --proto-redir '=https' --max-time 60 --fail --silent --show-error --location \
      https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o "$tmp/key.asc"
    gpg --batch --dearmor -o "$tmp/key.gpg" "$tmp/key.asc"
    printf '%s\n' 'Types: deb' 'URIs: https://deb.nodesource.com/node_24.x' 'Suites: nodistro' \
      'Components: main' 'Architectures: amd64' "Signed-By: $key" > "$tmp/nodesource.sources"
    if [[ -e $key ]]; then cmp -s "$key" "$tmp/key.gpg" || die 'NodeSource key changed; review required'; fi
    if [[ -e $source_list ]]; then cmp -s "$source_list" "$tmp/nodesource.sources" || die 'NodeSource source changed; review required'; fi
    [[ -d /etc/apt/keyrings ]] || install -d -m 0755 /etc/apt/keyrings
    install -m 0644 "$tmp/key.gpg" "$key"
    install -m 0644 "$tmp/nodesource.sources" "$source_list"
    apt_safe update
  fi
  apt_safe install --no-remove --no-install-recommends -y "${missing[@]}"
  inventory
  ((${#missing[@]}==0)) || die 'dependency verification failed'
fi
systemctl enable --now docker.service
docker_ok || die 'selected Docker endpoint is not a local Linux x86-64 engine'
printf 'Dependencies ready: %s\n' "$school"
