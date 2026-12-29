#!/bin/bash

export FRONTEND_URL="${FRONTEND_URL:-${HYPERDX_APP_URL:-http://localhost}:${HYPERDX_APP_PORT:-8080}}"
export OPAMP_PORT=${HYPERDX_OPAMP_PORT:-4320}
export HYPERDX_IMAGE="hyperdx"

if [ "${NEXT_PUBLIC_IS_LOCAL_MODE}" = "true" ]; then
  export IS_LOCAL_APP_MODE="DANGEROUSLY_is_local_app_mode💀"
  echo "WARNING: HyperDX authentication is DISABLED (local mode). Every request runs unauthenticated - do NOT expose this image to untrusted networks." >&2
else
  export IS_LOCAL_APP_MODE="${IS_LOCAL_APP_MODE:-REQUIRED_AUTH}"
fi

if [ -z "${DEFAULT_CONNECTIONS}" ] && [ -f "${DEFAULT_CONNECTIONS_FILE}" ]; then
  export DEFAULT_CONNECTIONS="$(cat "${DEFAULT_CONNECTIONS_FILE}")"
fi
if [ -z "${DEFAULT_SOURCES}" ] && [ -f "${DEFAULT_SOURCES_FILE}" ]; then
  export DEFAULT_SOURCES="$(cat "${DEFAULT_SOURCES_FILE}")"
fi

if [ -z "${NEXT_PUBLIC_HDX_LOCAL_DEFAULT_SOURCES}" ] && [ -f "${NEXT_PUBLIC_HDX_LOCAL_DEFAULT_SOURCES_FILE}" ]; then
  export NEXT_PUBLIC_HDX_LOCAL_DEFAULT_SOURCES="$(cat "${NEXT_PUBLIC_HDX_LOCAL_DEFAULT_SOURCES_FILE}")"
fi

ENV_JS="/app/packages/app/packages/app/public/__ENV.js"
if [ -d "$(dirname "${ENV_JS}")" ]; then
  node -e 'const fs=require("fs");const e={};for(const k in process.env){if(k.indexOf("NEXT_PUBLIC_")===0){e[k]=process.env[k];}}fs.writeFileSync(process.argv[1],"window.__ENV = "+JSON.stringify(e)+";\n");' "${ENV_JS}"
fi

echo ""
echo "Visit the HyperDX UI at $FRONTEND_URL"
echo ""

node /etc/local/refresh-env.js

# Optionally include the dashboard provisioner task
EXTRA_NAMES=""
EXTRA_CMDS=""
if [ -n "$DASHBOARD_PROVISIONER_DIR" ]; then
  EXTRA_NAMES=",DASH-PROVISION"
  EXTRA_CMDS="./packages/api/bin/hyperdx task provision-dashboards"
fi

# In DFE mode alerts are the engine's, so no alert checker is started.
ALERT_NAMES=",ALERT-TASK"
ALERT_CMD="./packages/api/bin/hyperdx task check-alerts"
if [ -n "${DFE_AUTH_MODE}" ]; then
  ALERT_NAMES=""
  ALERT_CMD=""
fi

# With TLS on, the API port serves HTTPS, so the app proxies to the loopback one.
if [ -n "${HYPERDX_TLS_CERT_PATH}" ]; then
  # docker-compose.yml always sets the API port's plain-HTTP address.
  case "${SERVER_URL%/}" in
    "http://127.0.0.1:${HYPERDX_API_PORT:-8000}" | "http://localhost:${HYPERDX_API_PORT:-8000}")
      unset SERVER_URL
      ;;
  esac
  export SERVER_URL="${SERVER_URL:-http://127.0.0.1:${HYPERDX_API_LOOPBACK_PORT:-8001}}"
fi
TLS_PRELOAD="${PWD}/packages/api/build/dfe/tls-app.js"

# Use concurrently to run all services
exec ./node_modules/.bin/concurrently \
  "--kill-others-on-fail" \
  "--names=API,APP${ALERT_NAMES}${EXTRA_NAMES}" \
  "PORT=${HYPERDX_API_PORT:-8000} HYPERDX_APP_PORT=${HYPERDX_APP_PORT:-8080} ./packages/api/bin/hyperdx api" \
  "cd ./packages/app/packages/app && HOSTNAME='${HYPERDX_APP_LISTEN_HOSTNAME:-0.0.0.0}' HYPERDX_API_PORT=${HYPERDX_API_PORT:-8000} PORT=${HYPERDX_APP_PORT:-8080} node -r '${TLS_PRELOAD}' server.js" \
  ${ALERT_CMD:+"$ALERT_CMD"} \
  ${EXTRA_CMDS:+"$EXTRA_CMDS"}
