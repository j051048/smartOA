#!/usr/bin/env bash
# Run on a disposable Linux CI worker. Never bind a port or use a school database.
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
unset DOCKER_HOST DOCKER_CONTEXT
docker_ci() { docker --context default "$@"; }
fixture="campus-migration-$(openssl rand -hex 10)"
server="$fixture-db"
image="$fixture:local"
docker_ci build -q -f deploy/Dockerfile.migrate -t "$image" .
docker_ci network create --internal "$fixture" >/dev/null
cleanup() {
  docker_ci rm -f -v "$server" >/dev/null 2>&1 || :
  docker_ci network rm "$fixture" >/dev/null || :
  docker_ci image rm "$image" >/dev/null || :
}
trap cleanup EXIT
MYSQL_ROOT_PASSWORD=$(openssl rand -hex 32)
export MYSQL_ROOT_PASSWORD
docker_ci run --rm -d --network "$fixture" --network-alias ci-mysql --name "$server" \
  -e MYSQL_ROOT_PASSWORD -e MYSQL_ROOT_HOST=% mysql:8.4 --require-secure-transport=ON >/dev/null

# Only freshly generated secrets enter the job containers.
isolated() {
  docker_ci run --rm -i --network "$fixture" --read-only --tmpfs /tmp --cap-drop ALL "$@"
}
sql() {
  local user=$1 password=$2
  shift 2
  MYSQL_PWD=$password isolated -e MYSQL_PWD --entrypoint /usr/bin/mysql "$image" \
    --no-defaults --no-login-paths --protocol=TCP --host=ci-mysql --user="$user" \
    --ssl-mode=REQUIRED --skip-reconnect --local-infile=0 --batch --skip-column-names \
    --default-character-set=utf8mb4 "$@"
}
admin() { sql root "$MYSQL_ROOT_PASSWORD" "$@"; }
for i in {1..60}; do
  if admin -e 'SELECT 1' >/dev/null 2>&1; then break; fi
  sleep 2
done
[[ $(admin -e 'SELECT VERSION()') == 8.4.* ]]

export CAMPUS_SCHOOL_DB_ADMIN_PASSWORD=$MYSQL_ROOT_PASSWORD
export CAMPUS_SCHOOL_MIGRATION_PASSWORD CAMPUS_SCHOOL_DB_PASSWORD CAMPUS_SCHOOL_BACKUP_PASSWORD
grants() {
  isolated "${base[@]}" -e CAMPUS_SCHOOL_DB_ADMIN_USER=root -e CAMPUS_SCHOOL_DB_ADMIN_PASSWORD \
    -e CAMPUS_SCHOOL_DB_PASSWORD -e CAMPUS_SCHOOL_BACKUP_PASSWORD -e CAMPUS_SCHOOL_DB_ACCOUNT_HOST=% \
    --entrypoint /usr/local/bin/node "$image" /app/scripts/school-grants.mjs "$@"
}
migrate() { isolated "${base[@]}" "$image" "$@"; }
application() { sql "$app" "$CAMPUS_SCHOOL_DB_PASSWORD" --database="$db" -e "$1"; }
deny() {
  local message
  if message=$(sql "$1" "$2" --database="$db" -e "$3" 2>&1); then echo "grant unexpectedly allowed"; exit 1; fi
  [[ $message == *'ERROR 1142 '* ]]
}

for previous in 0 35 36 37 38 39 40 41 42 43 44 45 46 47 48; do
  code="ci$previous"
  db="campus_$code"
  app="app_$code"
  backup="backup_$code"
  operator="operator_$code"
  CAMPUS_SCHOOL_MIGRATION_PASSWORD=$(openssl rand -hex 32)
  CAMPUS_SCHOOL_DB_PASSWORD=$(openssl rand -hex 32)
  CAMPUS_SCHOOL_BACKUP_PASSWORD=$(openssl rand -hex 32)
  base=(-e CAMPUS_SCHOOL_CODE="$code" -e CAMPUS_SCHOOL_DB_HOST=ci-mysql -e CAMPUS_SCHOOL_DB_PORT=3306
    -e CAMPUS_ALLOW_TEST_DB_TLS=1 -e CAMPUS_SCHOOL_MIGRATION_USER="$operator" -e CAMPUS_SCHOOL_MIGRATION_PASSWORD
    -e CAMPUS_SCHOOL_DB_USER="$app" -e CAMPUS_SCHOOL_BACKUP_USER="$backup")
  admin -e "CREATE DATABASE $db CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
  grants prepare
  if [[ $previous == 0 ]]; then
    migrate apply
    grants activate
    grants audit
    admin --database="$db" -e "INSERT INTO campus_school(id,code,name) VALUES(1,'$code','CI');
      INSERT INTO campus_org_unit(id,school_id,code,name) VALUES(1,1,'QA','QA');
      INSERT INTO campus_user(id,school_id,home_unit_id,staff_code,display_name) VALUES(1,1,1,'QA','QA');"
    application "INSERT INTO campus_audit(school_id,actor_id,event_code,object_id) VALUES(1,1,'test',1);
      INSERT INTO campus_model_policy(school_id,version_no,actor_id,policy_json,reason) VALUES(1,1,1,JSON_OBJECT(),'test');"
    admin -e "GRANT UPDATE,DELETE ON $db.campus_audit TO '$app'@'%';"
    if grants audit; then echo "grant drift missed"; exit 1; fi
    grants harden --confirm="$db"
    grants audit
    deny "$app" "$CAMPUS_SCHOOL_DB_PASSWORD" "UPDATE campus_flow_snapshot SET school_id=school_id;"
    deny "$app" "$CAMPUS_SCHOOL_DB_PASSWORD" "DELETE FROM campus_flow_rule;"
    for table in campus_payment_policy campus_pay_dispatch campus_credit_order campus_credit_review campus_license_grant campus_point_statement campus_point_plan campus_point_event campus_travel_entry campus_travel_policy campus_travel_fund campus_travel_event campus_travel_claim campus_purchase_allocation campus_purchase_credit_part campus_stock_item campus_stock_move campus_meeting_minutes campus_meeting_event campus_office_file campus_minute_request campus_leave_work campus_leave_file campus_leave_policy campus_archive_evidence campus_archive_part campus_flow_requirement campus_pay_event campus_pay_reference campus_pay_receipt campus_pay_voucher; do
      deny "$app" "$CAMPUS_SCHOOL_DB_PASSWORD" "UPDATE $table SET school_id=school_id;"
      deny "$app" "$CAMPUS_SCHOOL_DB_PASSWORD" "DELETE FROM $table;"
    done
    for table in campus_meeting_task campus_pay_batch campus_pay_item; do
      application "UPDATE $table SET version_no=version_no WHERE FALSE;"
      deny "$app" "$CAMPUS_SCHOOL_DB_PASSWORD" "DELETE FROM $table;"
    done
    for table in campus_payment_policy campus_pay_dispatch campus_credit_order campus_credit_review campus_license_grant campus_point_statement campus_point_plan campus_point_event; do
      application "INSERT INTO $table SELECT * FROM $table WHERE FALSE;"
      deny "$backup" "$CAMPUS_SCHOOL_BACKUP_PASSWORD" "INSERT INTO $table SELECT * FROM $table WHERE FALSE;"
      [[ $(sql "$backup" "$CAMPUS_SCHOOL_BACKUP_PASSWORD" --database="$db" -e "SELECT COUNT(*) FROM $table;") == 0 ]]
    done
    for table in campus_audit campus_model_policy; do
      deny "$app" "$CAMPUS_SCHOOL_DB_PASSWORD" "UPDATE $table SET school_id=school_id;"
      deny "$app" "$CAMPUS_SCHOOL_DB_PASSWORD" "DELETE FROM $table;"
      deny "$backup" "$CAMPUS_SCHOOL_BACKUP_PASSWORD" "INSERT INTO $table SELECT * FROM $table WHERE FALSE;"
      [[ $(sql "$backup" "$CAMPUS_SCHOOL_BACKUP_PASSWORD" --database="$db" -e "SELECT COUNT(*) FROM $table;") == 1 ]]
    done
  else
    files=(infra/mysql/init/*.sql)
    cat "${files[@]:0:previous}" | sql "$operator" "$CAMPUS_SCHOOL_MIGRATION_PASSWORD" "$db"
    admin --database="$db" -e "INSERT INTO campus_school(id,code,name) VALUES(1,'$code','Previous');"
    migrate apply --baseline="0$previous"
    [[ $(admin --database="$db" -e "SELECT name FROM campus_school WHERE id=1;") == Previous ]]
  fi
  migrate check
  [[ $(admin --database="$db" -e "SELECT (SELECT COUNT(*) FROM campus_point_plan)+(SELECT COUNT(*) FROM campus_point_event)+(SELECT COUNT(*) FROM campus_payment_policy)+(SELECT COUNT(*) FROM campus_pay_dispatch)") == 0 ]]
  [[ $(migrate apply) == *'"applied":0'* ]]
  echo "PASS MySQL 8.4 migration from $previous and idempotent rerun"
done
