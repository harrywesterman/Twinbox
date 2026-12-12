#!/usr/bin/env bash
set -euo pipefail

kubectl create namespace monitoring --dry-run=client -o yaml | kubectl apply -f - >/dev/null
if [[ -n "$(kubectl -n monitoring get secret ntfy-public-access --ignore-not-found -o name)" ]]; then
  exit 0
fi
umask 077
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
if [[ -z "$(kubectl -n monitoring get secret ntfy-client-credentials --ignore-not-found -o name)" ]]; then
  openssl rand -hex 32 | tr -d '\n' >"$workdir/password"
  kubectl -n monitoring create secret generic ntfy-client-credentials \
    --from-file=password="$workdir/password"
else
  kubectl -n monitoring get secret ntfy-client-credentials -o jsonpath='{.data.password}' |
    base64 -d >"$workdir/password"
fi
{ printf 'ntfy:'; openssl passwd -apr1 -stdin <"$workdir/password"; } >"$workdir/users"
kubectl -n monitoring create secret generic ntfy-public-access \
  --from-file=users="$workdir/users"
