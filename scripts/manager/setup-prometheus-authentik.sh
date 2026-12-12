#!/usr/bin/env bash
set -euo pipefail

: "${WORKSPACE_ROOT:?missing workspace}"
: "${1:?missing public zone}"
source "$WORKSPACE_ROOT/scripts/manager/openbao-secret-sync.sh"
source "$WORKSPACE_ROOT/scripts/manager/authentik-auth.sh"
authentik_ensure_token
authentik_setup_forward
trap authentik_teardown_forward EXIT

host="https://prometheus.$1"
group="$(authentik_find_group_id admins)"
authorization="$(authentik_resolve_flow_id default-provider-authorization-implicit-consent authorization)"
invalidation="$(authentik_resolve_flow_id default-provider-invalidation-flow invalidation)"
[[ -n "$group" && -n "$authorization" && -n "$invalidation" ]] || exit 1

provider="$(authentik_api_get '/providers/proxy/?search=Prometheus' |
  jq -r '.results[] | select(.name=="Prometheus") | .pk')"
payload="$(jq -n --arg host "$host" --arg auth "$authorization" --arg invalid "$invalidation" \
  '{name:"Prometheus",external_host:$host,mode:"forward_single",authorization_flow:$auth,invalidation_flow:$invalid}')"
if [[ -z "$provider" ]]; then
  provider="$(authentik_api_write POST /providers/proxy/ "$payload" | jq -er .pk)"
else
  authentik_api_write PATCH "/providers/proxy/$provider/" "$payload" >/dev/null
fi

app="$(authentik_api_get '/core/applications/?slug=prometheus' |
  jq -r '.results[] | select(.slug=="prometheus") | .pk')"
payload="$(jq -n --arg host "$host" --argjson provider "$provider" \
  '{name:"Prometheus",slug:"prometheus",meta_launch_url:$host,provider:$provider}')"
if [[ -z "$app" ]]; then
  app="$(authentik_api_write POST /core/applications/ "$payload" | jq -er .pk)"
else
  authentik_api_write PATCH /core/applications/prometheus/ "$payload" >/dev/null
fi

bindings="$(authentik_api_get "/policies/bindings/?target=$app&page_size=200")"
if ! jq -e --arg app "$app" --arg group "$group" \
  'any(.results[]; .target==$app and .group==$group and .enabled)' <<<"$bindings" >/dev/null; then
  payload="$(jq -n --arg app "$app" --arg group "$group" '{target:$app,group:$group,order:1,enabled:true}')"
  authentik_api_write POST /policies/bindings/ "$payload" >/dev/null
fi

outpost="$(authentik_api_get /outposts/instances/ |
  jq -ce '.results[] | select(.name=="authentik Embedded Outpost")')"
id="$(jq -er .pk <<<"$outpost")"
if ! jq -e --argjson provider "$provider" '.providers | index($provider)' <<<"$outpost" >/dev/null; then
  payload="$(jq -c --argjson provider "$provider" '{providers:(.providers + [$provider] | unique)}' <<<"$outpost")"
  authentik_api_write PATCH "/outposts/instances/$id/" "$payload" >/dev/null
fi
