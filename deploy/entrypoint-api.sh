#!/bin/sh
set -eu
cd /app
umask 077
exec python3 -B /app/container_api.py "$@"
