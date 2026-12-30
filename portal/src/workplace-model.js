export function workplaceStatus(status, { busy = false, loading = false, enabled = true } = {}) {
  if (loading)
    return { tone: "neutral", label: "Ophalen", description: "Werkplekgegevens ophalen…" };
  if (enabled === false)
    return {
      tone: "neutral",
      label: "Niet geconfigureerd",
      description: "DAWO-werkplekken zijn nog niet geconfigureerd.",
    };
  if (busy)
    return {
      tone: "pending",
      label: "Bezig",
      description: "Twinbox verwerkt je aanvraag. Dit kan even duren.",
    };
  if (status === "ready" || status === "running")
    return {
      tone: "online",
      label: "Beschikbaar",
      description: "Je werkplek staat klaar om te openen.",
    };
  if (status === "stopped")
    return {
      tone: "neutral",
      label: "Gestopt",
      description: "Start je werkplek om verder te werken.",
    };
  if (status === "error")
    return {
      tone: "error",
      label: "Aandacht nodig",
      description: "Er ging iets mis met je werkplek.",
    };
  if (status)
    return {
      tone: "pending",
      label: "In verwerking",
      description: "Je werkplek wordt bijgewerkt.",
    };
  return {
    tone: "neutral",
    label: "Nog niet aangemaakt",
    description: "Maak je persoonlijke werkplek aan om te beginnen.",
  };
}
