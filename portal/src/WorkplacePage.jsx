import { useCallback, useEffect, useState } from "react";
import { workplaceStatus } from "./workplace-model.js";
import "./WorkplacePage.css";

const icons = {
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8m-4-4v4" />
    </>
  ),
  play: <path d="m8 5 11 7-11 7z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  trash: (
    <>
      <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 3v7m4-7v7" />
    </>
  ),
  external: (
    <>
      <path d="M13 5h6v6m0-6-9 9" />
      <path d="M19 14v5H5V5h5" />
    </>
  ),
};

function WorkIcon({ name }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icons[name]}
    </svg>
  );
}

function DesktopArt() {
  return (
    <svg className="workplace-art" viewBox="0 0 220 160" aria-hidden="true">
      <defs>
        <linearGradient id="workplace-screen" x2="1" y2="1">
          <stop stopColor="#2dd4bf" stopOpacity=".38" />
          <stop offset="1" stopColor="#3b82f6" stopOpacity=".14" />
        </linearGradient>
      </defs>
      <rect
        x="20"
        y="18"
        width="180"
        height="112"
        rx="12"
        fill="url(#workplace-screen)"
        stroke="#5ccfc9"
        strokeOpacity=".65"
      />
      <path d="M21 39h178M80 130l-4 15h68l-4-15" fill="none" stroke="#65c8d3" strokeOpacity=".7" />
      <g fill="#70dcd2">
        <circle cx="33" cy="29" r="2.5" />
        <circle cx="42" cy="29" r="2.5" opacity=".65" />
        <circle cx="51" cy="29" r="2.5" opacity=".4" />
      </g>
      <path d="M22 104c29-1 45-39 77-41s50 39 100 9v43H22z" fill="#2dd4bf" opacity=".18" />
      <path d="M22 113c34-6 59-35 88-29s48 19 89-9v40H22z" fill="#60a5fa" opacity=".2" />
    </svg>
  );
}

export default function WorkplacePage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [identityRequired, setIdentityRequired] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/workplace");
      const result = await response.json();
      if (result.code === "netbird_identity_required") setIdentityRequired(true);
      if (!response.ok) throw new Error(result.error || "Werkplek ophalen mislukt");
      setError("");
      setData(result);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (identityRequired) return;
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, [refresh, identityRequired]);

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
  const status = workplaceStatus(workspace?.status, { busy, loading, enabled: data?.enabled });
  return (
    <section className="workplace-page">
      <header className="workplace-heading">
        <p className="workplace-eyebrow">
          <WorkIcon name="monitor" /> Digitale werkplek
        </p>
        <h1>Mijn DAWO-werkplek</h1>
        <p>Je persoonlijke werkomgeving, veilig bereikbaar vanuit je browser.</p>
      </header>
      {error && <p role="alert">{error}</p>}
      {identityRequired && (
        <p>
          <a className="primary-button" href="/auth/login?reauth=1&returnTo=%2Fworkplace">
            Opnieuw aanmelden via Authentik
          </a>
        </p>
      )}
      {(loading || data) && (
        <article className="workplace-card">
          <div className="workplace-overview">
            <div className="workplace-copy">
              <span className={`workplace-status workplace-status--${status.tone}`} role="status">
                <span className="workplace-status-dot" />
                {status.label}
              </span>
              <h2>DAWO Virtual Desktop</h2>
              <p>{status.description}</p>
            </div>
            <DesktopArt />
          </div>
          {workspace?.error && <p role="alert">{workspace.error}</p>}
          {data?.enabled && (
            <div className="workplace-actions">
              {!workspace && (
                <button className="primary-button" disabled={busy} onClick={() => action("create")}>
                  VM aanmaken
                </button>
              )}
              {workspace?.pendingAction === "create" && (
                <button
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => action("create")}
                >
                  Aanmaken opnieuw proberen
                </button>
              )}
              {workspace?.url && workspace.status !== "stopped" && (
                <a className="primary-button" href={workspace.url} target="_blank" rel="noreferrer">
                  <WorkIcon name="external" /> Werkplek openen
                </a>
              )}
              {workspace && workspace.status === "stopped" && (
                <button
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => action("start")}
                >
                  <WorkIcon name="play" /> Starten
                </button>
              )}
              {workspace && workspace.status !== "stopped" && (
                <button className="secondary-button" disabled={busy} onClick={() => action("stop")}>
                  <WorkIcon name="stop" /> Stoppen
                </button>
              )}
              {workspace && (
                <button
                  className="workplace-delete"
                  disabled={busy}
                  onClick={() => action("delete")}
                >
                  <WorkIcon name="trash" /> Verwijderen
                </button>
              )}
            </div>
          )}
        </article>
      )}
    </section>
  );
}
