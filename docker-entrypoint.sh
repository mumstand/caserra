#!/bin/sh
# Seed the demo project on first start (the seed is a no-op once the
# database has a project), unless CASERRA_SEED=0 asks for an empty start.
set -e
if [ "${CASERRA_SEED:-1}" != "0" ]; then
  node apps/api/dist/seed.js
fi
exec node apps/api/dist/index.js
