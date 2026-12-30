#!/usr/bin/env bash
# Use a separately verified tools directory, never an entry point from a customer tar.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG NODE_OPTIONS NODE_PATH BASH_ENV
cd -- "$(dirname -- "$0")/.."
if [[ $# -eq 0 || "$1" == --help ]]; then
  echo 'bash scripts/school-linux.sh install --plan /srv/smartoa/zx01/site.json --archive /media/new.tar --name ADMIN_NAME [--offline] [--apply --confirm zx01]'
  echo 'node scripts/school-linux.mjs --help'
  exit 0
fi
if [[ $1 == install ]]; then
  args=("$@")
  shift
  # Validate all required arguments before asking the package manager to do anything.
  declare -A opt=()
  while (($#)); do
    case "$1" in
      --plan|--archive|--confirm|--domain|--email|--name)
        [[ $# -ge 2 && -n "$2" && "$2" != --* && -z "${opt[$1]+x}" ]] || exit 2
        opt[$1]=$2; shift 2;;
      --offline|--apply|--accept-terms|--renew-test|--resume)
        [[ -z "${opt[$1]+x}" ]] || exit 2
        opt[$1]=1; shift;;
      *) echo 'Unknown installation argument' >&2; exit 2;;
    esac
  done
  plan=${opt[--plan]:-}
  school=$(basename -- "$(dirname -- "$plan")")
  [[ $plan == /*/site.json && -f $plan && ! -L $plan && ${opt[--archive]:-} == /* && -f ${opt[--archive]} &&
     ! -L ${opt[--archive]} && -n ${opt[--name]:-} ]] || { echo 'Check plan, admin name and local tar path' >&2; exit 2; }
  flags=(--school "$school")
  if [[ -n ${opt[--offline]:-} ]]; then flags+=(--offline); fi
  if [[ -n ${opt[--apply]:-} ]]; then
    [[ ${opt[--confirm]:-} == "$school" && $EUID -eq 0 ]] || { echo 'Run as root and confirm exact school' >&2; exit 2; }
    [[ -f $(dirname -- "$plan")/trust/release.pub && -f $(dirname -- "$plan")/trust/license.pub ]] || { echo 'Check trusted public keys' >&2; exit 2; }
    if [[ -n ${opt[--domain]:-}${opt[--email]:-}${opt[--accept-terms]:-}${opt[--renew-test]:-} ]]; then
      [[ -n ${opt[--domain]:-} && -n ${opt[--email]:-} && -n ${opt[--accept-terms]:-} && -z ${opt[--offline]:-} ]] || exit 2
    fi
    flags+=(--apply --confirm "$school")
    bash scripts/linux-host-bootstrap.sh "${flags[@]}"
  elif ! command -v node >/dev/null; then
    bash scripts/linux-host-bootstrap.sh "${flags[@]}"
    exit 1
  fi
  set -- "${args[@]}"
fi
exec node scripts/school-linux.mjs "$@"
