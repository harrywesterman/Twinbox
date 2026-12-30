#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${STEP_CONTEXT_JSON:?missing STEP_CONTEXT_JSON}"
: "${KUBECONFIG_FILE:?missing KUBECONFIG_FILE}"
WORKSPACE_ROOT="${WORKSPACE_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)}"
# shellcheck disable=SC1091
source "$WORKSPACE_ROOT/scripts/manager/cluster-public-zone.sh"
# shellcheck disable=SC1091
source "$WORKSPACE_ROOT/scripts/manager/openbao-secret-sync.sh"
export KUBECONFIG="$KUBECONFIG_FILE"

fail() { echo "DAWO: $*" >&2; exit 1; }
cluster_slug="$(jq -er '.cluster | .slug // .id' <<<"$STEP_CONTEXT_JSON")"
export CLUSTER_ID
CLUSTER_ID="$(jq -er '.cluster.id' <<<"$STEP_CONTEXT_JSON")"
cluster_domain="$(jq -er '.cluster.dns_domain' <<<"$STEP_CONTEXT_JSON")"
zone="$(twinbox_public_zone_name "$cluster_slug" "$cluster_domain")"
[[ -n "$zone" && -f "$KUBECONFIG_FILE" ]] || fail "Cluster zone or kubeconfig missing"
export TWINBOX_NETBIRD_BASTION_SECRET="/opt/twinbox/bootstrap/secrets/global/netbird-bastion-${CLUSTER_ID}.json"
[[ -f "$TWINBOX_NETBIRD_BASTION_SECRET" ]] || fail "NetBird bastion configuration missing"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

openbao_read_global_secret_json dawo-vm-bootstrap >"$tmp/seed.json" 2>/dev/null ||
  fail "Create the dawo-vm-bootstrap secret in OpenBao first"
if jq -e 'has("releaseRevision")' "$tmp/seed.json" >/dev/null; then
  python3 "$WORKSPACE_ROOT/scripts/manager/initialize-dawo-site.py" --seed "$tmp/seed.json" --zone "$zone"
  bash "$WORKSPACE_ROOT/scripts/manager/sync-openbao-global-secret.sh" \
    --secret-name dawo-vm-bootstrap --json-file "$tmp/seed.json"
  python3 "$WORKSPACE_ROOT/scripts/manager/bootstrap-dawo-services.py" \
    --seed "$tmp/seed.json" --zone "$zone" \
    --forgejo-admin /opt/twinbox/bootstrap/secrets/global/forgejo.json
  bash "$WORKSPACE_ROOT/scripts/manager/sync-openbao-global-secret.sh" \
    --secret-name dawo-vm-bootstrap --json-file "$tmp/seed.json"
  export WORKSPACE_ROOT
  bash "$WORKSPACE_ROOT/scripts/manager/setup-dawo-authentik.sh" "$tmp/seed.json" >/dev/null 2>&1 ||
    fail "Authentik setup failed; check the provider, flows and mappings"
fi
python3 "$WORKSPACE_ROOT/scripts/manager/prepare-dawo-vm.py" \
  --seed "$tmp/seed.json" --zone "$zone" --output "$tmp" --before-import
python3 "$WORKSPACE_ROOT/scripts/manager/provision-dawo-template.py" \
  --seed "$tmp/seed.json" --import-script "$WORKSPACE_ROOT/workplace/dawo/import-template.sh"
python3 "$WORKSPACE_ROOT/scripts/manager/prepare-dawo-vm.py" \
  --seed "$tmp/seed.json" --zone "$zone" --output "$tmp"

for entry in "runtime:twinbox-workplace" "sextant:dawo-sextant" "fleet:dawo-sextant-fleet-git" "ca:twinbox-workplace-ca"; do
  file="${entry%%:*}"
  secret="${entry#*:}"
  if [[ -f "$tmp/$file.json" ]]; then
    bash "$WORKSPACE_ROOT/scripts/manager/sync-openbao-global-secret.sh" \
      --secret-name "$secret" --json-file "$tmp/$file.json"
  fi
done
if [[ -f "$tmp/argocd-repo-creds.json" ]]; then
  kubectl apply --server-side --field-manager=twinbox-dawo -f "$tmp/argocd-repo-creds.json"
fi

for app in dawo-workplace-secrets dawo-sextant; do
  kubectl apply --validate=false -f "$tmp/$app.yaml"
  kubectl -n argocd annotate application "$app" argocd.argoproj.io/refresh=hard --overwrite >/dev/null
done
for secret in twinbox-workplace-runtime sextant sextant-fleet-git; do
  namespace=sextant
  [[ "$secret" != twinbox-workplace-runtime ]] || namespace=twinbox-portal
  ready=false
  for ((attempt=0; attempt<120; attempt++)); do
    if kubectl -n "$namespace" get externalsecret "$secret" >/dev/null 2>&1 &&
      kubectl -n "$namespace" wait --for=condition=Ready "externalsecret/$secret" --timeout=5s >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 5
  done
  [[ "$ready" == true ]] || fail "ExternalSecret $namespace/$secret is not ready"
done
kubectl -n sextant rollout status deployment/sextant --timeout=15m
bash "$WORKSPACE_ROOT/scripts/manager/ensure-netbird-service.sh" \
  --service-name sextant --service-domain "sextant.$zone" \
  --private-group-id "$(cat "$tmp/group")" \
  --private-group-id "$(cat "$tmp/workspace-group")"
python3 "$WORKSPACE_ROOT/scripts/manager/prepare-dawo-vm.py" \
  --seed "$tmp/seed.json" --zone "$zone" --output "$tmp" --verify-proxy
kubectl -n twinbox-portal rollout restart deployment/twinbox-portal
kubectl -n twinbox-portal rollout status deployment/twinbox-portal --timeout=10m
if [[ -n "${STEP_RESULT_FILE:-}" ]]; then
  jq -n --arg portal "https://portal.$zone" --arg sextant "https://sextant.$zone" \
    '{portal_url: $portal, sextant_url: $sextant}' >"$STEP_RESULT_FILE"
fi
