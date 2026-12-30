import { useCallback, useEffect, useState } from "react";

export default function WorkplacePage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/workplace");
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Werkplek ophalen mislukt");
      setData(result);
    } catch (failure) {
      setError(failure.message);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function action(name) {
    if (
      name === "delete" &&
      !window.confirm("Je VM en alle lokale gegevens definitief verwijderen?")
    )
      return;
    setSending(true);
    setError("");
    try {
      const response = await fetch("/api/workplace/" + name, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: name === "delete" }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Actie mislukt");
      await refresh();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setSending(false);
    }
  }

  const workspace = data?.workspace;
  const busy = sending || data?.busy;
  return (
    <section className="panel">
      <h1>Mijn DAWO-werkplek</h1>
      {error && <p role="alert">{error}</p>}
      {!data && <p>Werkplek ophalen…</p>}
      {data && !data.enabled && <p>DAWO-werkplekken zijn nog niet geconfigureerd.</p>}
      {data?.enabled && (
        <>
          <p role="status">
            {busy ? "Bezig met verwerken…" : workspace?.status || "Geen VM aangemaakt"}
          </p>
          {workspace?.error && <p role="alert">{workspace.error}</p>}
          <div className="hero-actions">
            {!workspace && (
              <button className="primary-button" disabled={busy} onClick={() => action("create")}>
                VM aanmaken
              </button>
            )}
            {workspace?.pendingAction === "create" && (
              <button disabled={busy} onClick={() => action("create")}>
                Aanmaken opnieuw proberen
              </button>
            )}
            {workspace?.url && workspace.status !== "stopped" && (
              <a className="primary-button" href={workspace.url} target="_blank" rel="noreferrer">
                Werkplek openen
              </a>
            )}
            {workspace && (
              <button disabled={busy} onClick={() => action("start")}>
                Starten
              </button>
            )}
            {workspace && (
              <button disabled={busy} onClick={() => action("stop")}>
                Stoppen
              </button>
            )}
            {workspace && (
              <button disabled={busy} onClick={() => action("delete")}>
                Verwijderen
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
