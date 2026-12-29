#!/bin/sh
set -e
cd /app
# risk FastAPI (Java calls http://127.0.0.1:8010)
python3 -B -m uvicorn services.risk.app:app --host 127.0.0.1 --port 8010 --no-access-log &
exec java ${JAVA_OPTS:--Xmx512m -XX:MaxMetaspaceSize=192m} -jar /app/campus-api.jar
