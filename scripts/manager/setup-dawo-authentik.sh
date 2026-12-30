#!/usr/bin/env bash
set -euo pipefail

: "${WORKSPACE_ROOT:?missing WORKSPACE_ROOT}"
seed="$1"
# shellcheck disable=SC1091
source "$WORKSPACE_ROOT/scripts/manager/openbao-secret-sync.sh"
# shellcheck disable=SC1091
source "$WORKSPACE_ROOT/scripts/manager/authentik-auth.sh"
authentik_ensure_token
authentik_setup_forward

for group in dawo-fleet-admins dawo-fleet-viewers; do
  groups_json="$(authentik_api_get "/core/groups/?search=$group&page_size=100")"
  count="$(jq --arg name "$group" '[.results[] | select(.name == $name)] | length' <<<"$groups_json")"
  [[ "$count" -le 1 ]] || { echo "Ambiguous Authentik group" >&2; exit 1; }
  if [[ "$count" == 0 ]]; then
    group_payload="$(jq -n --arg name "$group" '{name:$name}')"
    authentik_api_write POST /core/groups/ "$group_payload" >/dev/null
  fi
done

client="$(jq -er '.oidcClientId' "$seed")"
secret="$(jq -er '.sextantSecrets.SEXTANT_OIDC_CLIENT_SECRET' "$seed")"
callback="$(jq -er '.runtime.sextant.url + "/callback"' "$seed")"
authorization="$(authentik_resolve_flow_id default-provider-authorization-implicit-consent authorization)"
invalidation="$(authentik_resolve_flow_id default-provider-invalidation-flow invalidation)"
signing="$(authentik_resolve_signing_key_id)"
openid="$(authentik_resolve_scope_mapping_id openid)"
email="$(authentik_resolve_scope_mapping_id email)"
profile="$(authentik_resolve_scope_mapping_id profile)"
mapping="$(authentik_api_get '/propertymappings/provider/scope/?scope_name=groups&page_size=200' |
  jq -c '[.results[] | select(.name == "Twinbox DAWO groups" and .scope_name == "groups")]')"
[[ "$(jq length <<<"$mapping")" -le 1 ]] || { echo "Ambiguous group mapping" >&2; exit 1; }
mapping_payload="$(jq -n --arg expression 'return {
    "groups": [group.name for group in request.user.ak_groups.all()],
}' '{name:"Twinbox DAWO groups",scope_name:"groups",
  description:"Expose DAWO group membership",expression:$expression}')"
groups="$(jq -r '.[0].pk // empty' <<<"$mapping")"
if [[ -n "$groups" ]]; then
  authentik_api_write PATCH "/propertymappings/provider/scope/$groups/" "$mapping_payload" >/dev/null
else
  groups="$(authentik_api_write POST /propertymappings/provider/scope/ "$mapping_payload" | jq -er '.pk')"
fi
for value in "$authorization" "$invalidation" "$signing" "$openid" "$email" "$profile" "$groups"; do
  [[ -n "$value" ]] || { echo "Missing Authentik flow or mapping" >&2; exit 1; }
done
payload="$(jq -n --arg client "$client" --arg secret "$secret" --arg callback "$callback" \
  --arg authorization "$authorization" --arg invalidation "$invalidation" --arg signing "$signing" \
  --arg openid "$openid" --arg email "$email" --arg profile "$profile" --arg groups "$groups" '
  {name:"Twinbox DAWO Sextant", client_id:$client, client_secret:$secret,
   authorization_flow:$authorization, invalidation_flow:$invalidation, signing_key:$signing,
   redirect_uris:[{matching_mode:"strict",url:$callback}],
   property_mappings:[$openid,$email,$profile,$groups], include_claims_in_id_token:true,
   client_type:"confidential", grant_types:["authorization_code"], issuer_mode:"per_provider"}')"
existing="$(authentik_api_get '/providers/oauth2/?page_size=200' |
  jq -c '[.results[] | select(.name == "Twinbox DAWO Sextant")]')"
[[ "$(jq length <<<"$existing")" -le 1 ]] || { echo "Ambiguous Sextant provider" >&2; exit 1; }
provider="$(jq -r '.[0].pk // empty' <<<"$existing")"
if [[ -n "$provider" ]]; then
  [[ "$(jq -r '.[0].client_id' <<<"$existing")" == "$client" ]] ||
    { echo "Existing Sextant provider belongs to another configuration" >&2; exit 1; }
  authentik_api_write PATCH "/providers/oauth2/$provider/" "$payload" >/dev/null
else
  provider="$(authentik_api_write POST /providers/oauth2/ "$payload" | jq -er '.pk')"
fi
application="$(authentik_api_get '/core/applications/?page_size=200' |
  jq -c '[.results[] | select(.slug == "dawo-sextant")]')"
[[ "$(jq length <<<"$application")" -le 1 ]] || { echo "Ambiguous Sextant application" >&2; exit 1; }
app_payload="$(jq -n --arg provider "$provider" '{name:"DAWO Sextant",slug:"dawo-sextant",provider:($provider|tonumber)}')"
if [[ "$(jq length <<<"$application")" == 1 ]]; then
  [[ "$(jq -r '.[0].provider' <<<"$application")" == "$provider" ]] ||
    { echo "Existing Sextant application has another provider" >&2; exit 1; }
  authentik_api_write PATCH /core/applications/dawo-sextant/ "$app_payload" >/dev/null
else
  authentik_api_write POST /core/applications/ "$app_payload" >/dev/null
fi
