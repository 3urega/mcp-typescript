#!/bin/bash
set -e
# Ir al directorio del script para que funcione aunque el proceso se lance desde otro cwd
# (p. ej. MCP Inspector que no usa el proyecto como working directory).
cd "$(dirname "$0")"
export NODE_OPTIONS='--inspect-brk=9229'
exec ts-node ./src/app/mcp/server.ts