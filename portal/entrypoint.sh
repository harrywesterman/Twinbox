#!/bin/sh
set -eu
if [ -f /etc/twinbox/workplace-ca/ca.crt ]; then
  export NODE_EXTRA_CA_CERTS=/etc/twinbox/workplace-ca/ca.crt
fi
exec "$@"
