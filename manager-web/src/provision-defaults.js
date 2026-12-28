const SUGGESTED_FIELD_IDS = [
  "name",
  "start_vmid",
  "vip_ip",
  "node_prefix_length",
  "gateway_ip",
  "dns_servers",
  "dns_domain",
];

export function buildSuggestedProvisionInputs(data = {}) {
  return {
    name: data.name_suggestion ?? undefined,
    start_vmid: data.start_vmid ?? undefined,
    vip_ip: data.vip_ip ?? undefined,
    node_prefix_length: data.node_prefix_length ?? undefined,
    gateway_ip: data.gateway_ip ?? undefined,
    dns_servers: Array.isArray(data.dns_servers)
      ? data.dns_servers.join(", ")
      : (data.dns_servers ?? undefined),
    dns_domain: typeof data.dns_domain === "string" ? data.dns_domain : undefined,
  };
}

export function buildProvisionSuggestionAnswerUpdates({
  suggestionData = {},
  currentDraft = {},
  dirtyFields = {},
  vmIpMap,
} = {}) {
  const updates = {
    vip_ip: suggestionData.vip_ip || currentDraft.vip_ip,
    node_prefix_length: suggestionData.node_prefix_length ?? currentDraft.node_prefix_length,
    gateway_ip: suggestionData.gateway_ip || currentDraft.gateway_ip,
    dns_servers: Array.isArray(suggestionData.dns_servers)
      ? suggestionData.dns_servers.join(",")
      : suggestionData.dns_servers || currentDraft.dns_servers,
    dns_domain: suggestionData.dns_domain ?? currentDraft.dns_domain,
  };

  if (vmIpMap !== undefined) {
    updates.vm_ip_map = vmIpMap;
  }

  if (!dirtyFields.name && suggestionData.name_suggestion) {
    updates.name = suggestionData.name_suggestion;
  }

  if (
    !dirtyFields.start_vmid &&
    suggestionData.start_vmid !== undefined &&
    suggestionData.start_vmid !== null
  ) {
    updates.start_vmid = suggestionData.start_vmid;
  }

  return updates;
}

export function mergeSuggestedProvisionDraft({
  currentDraft = {},
  previousSuggested = {},
  suggestionData = {},
  stepInputs = [],
  dirtyFields = {},
}) {
  const nextSuggested = buildSuggestedProvisionInputs(suggestionData);
  const defaults = new Map((stepInputs || []).map((input) => [input.id, input.default]));
  const merged = { ...currentDraft };

  for (const fieldId of SUGGESTED_FIELD_IDS) {
    if (dirtyFields[fieldId]) {
      continue;
    }

    const suggestedValue = nextSuggested[fieldId];
    if (suggestedValue === undefined) {
      continue;
    }

    const currentValue = currentDraft[fieldId];
    const defaultValue = defaults.get(fieldId);
    const previousValue = previousSuggested[fieldId];
    if (
      currentValue === undefined ||
      currentValue === defaultValue ||
      currentValue === previousValue
    ) {
      merged[fieldId] = suggestedValue;
    }
  }

  return merged;
}
