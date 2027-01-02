#!/usr/bin/env bash
# Only release-lab.mjs controls this runner. lab-school.sh still supports the V10 single-school lab.
set -euo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8
die(){ echo "$*" >&2; exit 2; }
[[ $EUID == 0 && ${2:-} == --confirm && ${3:-} == schooltest && ${4:-} =~ ^[a-f0-9]{12}$ ]] || die 'Expected a dedicated synthetic run'
for key in ${!CAMPUS_@} ${!DOCKER_@} ${!COMPOSE_@} ${!BUILDX_@} ${!BUILDKIT_@} NODE_OPTIONS NODE_PATH BASH_ENV; do unset "$key"; done
export SMARTOA_LAB_RUN=$4
run=$4
school=rc$run
project=school-$school
r=/opt/smartoa-release/$run
site=/srv/smartoa-runs/$school/$school
cd -- "$(dirname -- "$0")/.."
[[ $WSL_DISTRO_NAME == SmartOA-Lab2404 || $WSL_DISTRO_NAME == SmartOA-DR2404 ]] || die 'Wrong WSL distro'
if [[ $1 == check ]]; then
  for _ in {1..40}; do docker info --format '{{.ID}}' >/dev/null 2>&1 && break; sleep 1; done
fi
[[ -S /var/run/docker.sock && ! -L /var/run/docker.sock &&
   $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix:///var/run/docker.sock &&
   $(docker info --format '{{.DockerRootDir}}') == /var/lib/docker ]] || die 'Expected an independent Docker Engine'
free_linux=$(df -B1 --output=avail /var/lib/docker | tail -1 | tr -d ' ')
if [[ $free_linux =~ ^[0-9]+$ ]] && ((free_linux < 50*1024*1024*1024)); then
  echo "LAB_LOW_SPACE $free_linux" >&2
fi
if [[ $1 == check ]]; then
  grep -qx 'VERSION_ID="24.04"' /etc/os-release
  grep -qx 'ID=ubuntu' /etc/os-release
  [[ $(uname -m) == x86_64 ]]
  node -e "require('node:sqlite')"
  docker compose version >/dev/null
  if [[ $WSL_DISTRO_NAME == SmartOA-DR2404 ]]; then
    [[ -z $(docker ps -aq) ]] || die 'DR host must be idle'
  else
    python3 -B -c 'import openpyxl'
    docker buildx version >/dev/null
    git rev-parse --verify HEAD >/dev/null
    node scripts/lab-retention.mjs overdue >&2 || echo LAB_RETENTION_UNAVAILABLE >&2
  fi
  docker info --format '{{.ID}}' | tr -d '\n' | sha256sum | cut -d' ' -f1
  exit
fi
case "$1" in
  retention)
    [[ $WSL_DISTRO_NAME == SmartOA-Lab2404 && $# == 4 ]] || die 'Not source lab'
    flock -n /run/lock/smartoa-release.lock node scripts/lab-retention.mjs rotate
    exit;;
  retire)
    [[ $WSL_DISTRO_NAME == SmartOA-Lab2404 ]] || die 'Not source lab'
    flock -n /run/lock/smartoa-release.lock node scripts/lab-retire.mjs "${@:5}"
    exit;;
  prepare|export|restore|verify)
    [[ ${5:-} =~ ^[0-9a-f]{12}$ ]] || die 'Invalid transfer identifier'
    parent=$PWD/.local/verification/release-lab/$run
    [[ $(realpath -e "$parent") == "$parent" ]] || die 'Invalid exchange root'
    # The exchange media, second WSL filesystem and image import share the
    # Windows data drive in the standard lab. Check before creating a transfer.
    if [[ $1 == prepare ]]; then
      free=$(df -B1 --output=avail "$parent" | tail -1 | tr -d ' ')
      [[ $free =~ ^[0-9]+$ ]] && ((free >= 4*1024*1024*1024)) ||
        die 'Insufficient host disk space for offline media and DR import. Free space, then resume the same lab run.'
    fi
    node scripts/lab-dr.mjs "$1" --dir "$parent/media-$5" --confirm schooltest "${@:6}"
    exit;;
esac
[[ $WSL_DISTRO_NAME == SmartOA-Lab2404 && ! -L /opt/smartoa-release && ! -L $r ]] || die 'Expected release lab'
if [[ $1 == checkout ]]; then
  [[ ! -e $r ]] || die 'Run exists'
  mkdir -p /opt/smartoa-release
  mkdir "$r"
  # Ownership begins here only. A resume must never enroll a pre-policy lab.
  printf 'campus-release-lab-v1 %s\n' "$run" >"$r/retention.owner"
  git clone -q --no-local --depth=1 "$PWD" "$r/candidate"
  [[ $(git -C "$r/candidate" rev-parse HEAD) == "$(git rev-parse HEAD)" ]] || die 'Revision changed during clone'
  git rev-parse HEAD >"$r/source-revision"
  if [[ ${5:-} == workspace ]]; then
    # Include tracked edits in the disposable clone only. Never copy a worktree or secrets into the build context.
    patch=$PWD/.local/verification/release-lab/$run/worktree.patch
    [[ ${6:-} =~ ^[a-f0-9]{64}$ && $(realpath -e "$patch") == "$patch" ]] || die 'Invalid local patch'
    install -m 0600 "$patch" "$r/local.patch"
    [[ $(sha256sum "$r/local.patch" | cut -d' ' -f1) == "$6" ]] || die 'Local patch changed'
    git -C "$r/candidate" apply --index "$r/local.patch"
    git -C "$r/candidate" -c user.name=Lab -c user.email=lab@localhost commit -q -m "Local tracked changes for $run"
  fi
  git clone -q --no-local "$r/candidate" "$r/prior"
  echo "Rollback rehearsal companion $run" >"$r/prior/LAB-BUILD.txt"
  git -C "$r/prior" add LAB-BUILD.txt
  git -C "$r/prior" -c user.name=Lab -c user.email=lab@localhost commit -q -m 'Temporary WSL rollback companion'
  exit
fi
[[ -d $r && $(realpath "$r") == "$r" ]] || die 'Run missing'
revision=$(git -C "$r/candidate" rev-parse HEAD)
source_revision=$revision
if [[ -f $r/source-revision ]]; then source_revision=$(<"$r/source-revision"); fi
[[ $source_revision == "$(git rev-parse HEAD)" ]] || die 'Source revision changed'
school_step(){
  local name=$1
  shift
  [[ ! -e $r/$name.ok ]] || return 0
  bash scripts/lab-school.sh "$1" --confirm schooltest "${@:2}" >"$r/$name.log"
  date -Iseconds >"$r/$name.ok"
}
case "$1" in
  cold|warm)
    flags=()
    [[ ${5:-} != regional ]] || flags+=(--regional)
    [[ $1 != warm ]] || flags+=(--prior)
    if [[ ! -e $r/$1/build.json ]]; then
      if [[ -d $r/$1 && ! -L $r/$1 ]]; then mv -- "$r/$1" "$r/$1.incomplete-$(date +%s%N)"; fi
      python3 -B scripts/lab-cold.py --confirm schooltest "${flags[@]}" >"$r/$1-build.log"
    fi
    python3 -B scripts/lab-cold.py --confirm schooltest "${flags[@]}" --verify
    if [[ $1 == cold && ! -f $r/mysql.id ]]; then
      docker pull --platform linux/amd64 mysql:8.4 >&2
      docker image inspect -f '{{.Id}}' mysql:8.4 >"$r/mysql.id"
    fi
    [[ $1 != cold || $(docker image inspect -f '{{.Id}}' mysql:8.4) == "$(<"$r/mysql.id")" ]] || die 'MySQL image changed';;
  schema)
    node scripts/lab-schema.mjs --confirm schooltest --image "$project-backup:$revision" >"$r/schema.json"
    cat "$r/schema.json";;
  patch)
    docker image inspect mysql:8.4.7 >/dev/null || docker pull --platform linux/amd64 mysql:8.4.7 >&2
    node scripts/lab-mysql-patch.mjs --confirm schooltest >"$r/patch.json"
    cat "$r/patch.json";;
  gateway)
    docker image inspect node:24-slim >/dev/null || docker pull node:24-slim >&2
    node scripts/company-gateway-container-check.mjs >"$r/gateway.log"
    echo '{"simulated":true,"passed":true}';;
  init)
    if [[ ! -e $site/site.json && ! -e $site/trust ]]; then school_step init init; fi
    bash scripts/lab-school.sh status --confirm schooltest >/dev/null;;
  pack1|pack2|pack3) school_step "$1" pack "${1:4}";;
  install|upgrade|start|accept|outage)
    school_step "$1" "$1"
    case "$1" in start|accept|outage) head -1 "$r/$1.log";; esac;;
  journey) bash scripts/lab-school.sh verify --confirm schooltest;;
  issuer) node scripts/lab-issuer.mjs status --dir "/srv/smartoa-runs/$school/issuer";;
  park)
    # Preserve the signed packages, database and lab volumes. Only stop the four exact running IDs.
    [[ -f $r/outage.ok && -f $site/lab/baseline.json && $(realpath "$site") == "$site" ]]
    ids=()
    for service in web api backup; do
      id=$(docker ps --no-trunc -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service")
      [[ $id =~ ^[a-f0-9]{64}$ && $(docker inspect -f '{{.Config.Image}}' "$id") == "$project-$service:$revision" ]] || die 'Unverified application'
      ids+=("$id")
    done
    id=$(docker inspect --type container -f '{{.Id}}' "smartoa-$school-mysql")
    [[ $id =~ ^[a-f0-9]{64}$ && $(docker inspect -f '{{.Image}}' "$id") == "$(docker image inspect -f '{{.Id}}' mysql:8.4)" ]] || die 'Unverified lab database'
    docker stop "${ids[@]}" >/dev/null
    docker stop "$id" >/dev/null
    date -Iseconds >"$r/park.ok";;
  *) die 'Unexpected lab action';;
esac
