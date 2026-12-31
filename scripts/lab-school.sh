#!/usr/bin/env bash
# Disposable WSL host only. Use the production tools for every delivery operation.
set -euo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG NODE_OPTIONS NODE_PATH BASH_ENV
usage(){ echo 'bash scripts/lab-school.sh init|issue|pack|install|start|upgrade|accept|outage|verify|drill|recover|status --confirm schooltest [1|2|3]'; }
die(){ echo "$*" >&2; exit 2; }
if [[ $# == 0 || $1 == --help ]]; then usage; exit; fi
[[ $EUID == 0 && ${WSL_DISTRO_NAME:-} == SmartOA-Lab2404 && ${2:-} == --confirm && ${3:-} == schooltest ]] || die 'Only SmartOA-Lab2404 root and --confirm schooltest are allowed'
[[ $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix:///var/run/docker.sock && ! -L /var/run/docker.sock && $(docker info --format '{{.DockerRootDir}}') == /var/lib/docker ]] || die 'Expected local lab engine'
cd -- "$(dirname -- "$0")/.."
lab=/srv/lab-company
site=/srv/smartoa/schooltest
school=schooltest
port=18080
build=$PWD
if [[ -v SMARTOA_LAB_RUN ]]; then
  [[ $SMARTOA_LAB_RUN =~ ^[a-f0-9]{12}$ ]] || die 'Invalid release run'
  school=rc$SMARTOA_LAB_RUN
  base=/srv/smartoa-runs/$school
  [[ ! -L /srv/smartoa-runs && ! -L $base ]] || die 'Invalid run directory'
  lab=$base/issuer
  site=$base/$school
  port=28080
  build=/opt/smartoa-release/$SMARTOA_LAB_RUN/candidate
  [[ -d $build && ! -L $build ]] || die 'Missing release build'
fi
issuer(){ node scripts/lab-issuer.mjs "$1" --dir "$lab" "${@:2}"; }
journey(){ node scripts/lab-journey.mjs "$1" --site "$site" --confirm schooltest "${@:2}"; }
apply(){ bash scripts/school-linux.sh "$1" --plan "$site/site.json" --offline --apply --confirm "$school" "${@:2}"; }
receipt(){ issuer accept --receipt "$lab/$1.acceptance.json" >/dev/null; issuer status; }
if [[ $1 == init && $# == 3 ]]; then
  [[ ! -e $lab && ! -e $site && ! -L $lab && ! -L $site && ! -L /srv/smartoa ]] || die 'Refusing to initialise existing directories'
  if [[ $school == schooltest ]]; then
    [[ -z $(docker ps -aq) && -z $(docker volume ls -q) ]] || die 'Expected empty test engine'
  else
    [[ ! -e $base && -z $(docker ps -aq --filter "name=$school") && -z $(docker ps -q --filter "publish=$port") ]] || die 'Run or port already in use'
    install -d -m 0700 "$base"
  fi
  issuer init
  install -d -m 0700 "$site" "$site/trust"
  install -m 0644 "$lab/release.pub" "$lab/license.pub" "$site/trust/"
  exit
fi
[[ -f $lab/.lab-issuer.json && ! -L $lab && ! -L $site && ! -L /srv/smartoa ]] || die 'Missing dedicated lab installation'
for key in release license; do cmp -s "$lab/$key.pub" "$site/trust/$key.pub" || die 'Wrong lab key'; done
issuer status >/dev/null
case "$1" in
  issue|pack)
    [[ $# == 4 && $4 =~ ^[123]$ ]] || die 'Expected sequence 1, 2 or 3'
    seq=$4
    args=()
    action=upgrade
    if [[ $seq == 1 ]]; then args+=(--with-mysql); action=install; fi
    [[ $1 == pack ]] || args+=(--build)
    [[ ! -e $lab/$seq.tar ]] || die 'Already packaged'
    verified="$lab/$seq.verified.json"
    if [[ ! -e $verified ]]; then
      if [[ $school != schooltest && $seq != 2 ]]; then build=/opt/smartoa-release/$SMARTOA_LAB_RUN/prior; fi
      (cd "$build" && node scripts/school-issue.mjs --root "$lab/catalog" --private "$lab/release.pem" --public "$lab/release.pub" \
        --school "$school" --sequence "$seq" "${args[@]}") >"$verified.tmp"
      mv "$verified.tmp" "$verified"
    fi
    issuer "$action" --verify "$verified" >"$lab/$seq.order.json"
    cat "$verified"
    exit;;
esac
[[ $# == 3 ]] || die 'Unexpected arguments'
case "$1" in
  install)
    [[ ! -e $site/site.json && -f $lab/1.tar ]] || die 'Existing installation or missing lab package'
    hash=$(<"$lab/1.sha256")
    [[ $hash =~ ^[a-f0-9]{64}$ ]] || die 'Invalid dispatch digest'
    printf '{"format":1,"school":"%s","mode":"compose","network":"%s-private","dbHost":"mysql.school.lan","dbPort":3306,"port":%s,"admin":"school_admin","sha256":"%s"}\n' "$school" "$school" "$port" "$hash" >"$site/site.json"
    apply install --archive "$lab/1.tar" --name '演练管理员';;
  start) journey start --out "$lab/1.acceptance.json"; receipt 1;;
  upgrade) apply upgrade --archive "$lab/2.tar" --sha256 "$(<"$lab/2.sha256")";;
  accept) journey upgrade --out "$lab/2.acceptance.json"; receipt 2;;
  outage)
    node scripts/lab-outage.mjs --confirm schooltest
    journey verify
    issuer cancel --sequence 3 >/dev/null
    issuer status;;
  verify) journey verify;;
  drill) apply drill; journey verify;;
  recover) node scripts/lab-recovery.mjs --confirm schooltest; journey verify;;
  status) issuer status; docker ps -a --filter "label=com.docker.compose.project=school-$school" --format '{{.Names}} {{.Status}}';;
  *) usage; exit 2;;
esac
