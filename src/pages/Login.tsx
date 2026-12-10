import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-shell";
import { createPin, getAuthUrl, pollForAuth } from "../services/plex-auth";
import { useAuth } from "../hooks/useAuth";
import { logger } from "../services/logger";
import { Copy, LogIn } from "lucide-react";
import BrandMark from "../components/BrandMark";
import "../components/cinema.css";

type LoginState = "idle" | "waiting" | "success" | "error";

function Login() {
  const { login } = useAuth();
  const [state, setState] = useState<LoginState>("idle");
  const [error, setError] = useState<string | null>(null);

  const attemptRef = useRef<AbortController | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [browserFailed, setBrowserFailed] = useState(false);

  useEffect(() => () => attemptRef.current?.abort(), []);

  const handleCancel = () => {
    attemptRef.current?.abort();
    setAuthUrl(null);
    setCopyStatus(null);
    setState("idle");
  };

  const handleSignIn = async () => {
    attemptRef.current?.abort();
    const attempt = new AbortController();
    attemptRef.current = attempt;
    const { signal } = attempt;
    setState("waiting");
    setError(null);
    setAuthUrl(null);
    setCopyStatus(null);
    setBrowserFailed(false);

    try {
      const pin = await createPin(signal);
      signal.throwIfAborted();
      const url = await getAuthUrl(pin.code);
      signal.throwIfAborted();
      setAuthUrl(url);
      try {
        await open(url);
      } catch {
        // Keep polling: the user can open the copied link in another browser.
        if (!signal.aborted) setBrowserFailed(true);
      }
      signal.throwIfAborted();
      const authToken = await pollForAuth(pin.id, signal);
      signal.throwIfAborted();

      // Authentication is now accepted; remove Cancel before saving the session.
      setState("success");
      setAuthUrl(null);
      await login(authToken);
    } catch (err) {
      if (signal.aborted) return;
      attempt.abort();
      // Log the cause without any URL: a shell or network error can carry the PIN link.
      const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      void logger.warn("auth", "sign-in failed", {
        reason: reason.replace(/\bhttps?:\/\/\S+/gi, "[url]"),
      });
      setAuthUrl(null);
      setState("error");
      // Network and shell errors can contain the PIN URL. Never display them.
      setError("Authentication failed or timed out. Please try again.");
    }
  };

  const handleCopyLink = async () => {
    const attempt = attemptRef.current;
    if (!authUrl || !attempt || attempt.signal.aborted) return;
    try {
      await navigator.clipboard.writeText(authUrl);
      if (!attempt.signal.aborted) setCopyStatus("Sign-in link copied.");
    } catch {
      if (!attempt.signal.aborted) {
        setCopyStatus("Could not copy the link. Try again or restart sign-in.");
      }
    }
  };

  return (
    <div className="signin">
      <div className="signin-card">
        <div className="signin-brand">
          <BrandMark height={76} />
          <h1 className="signin-title">Prexu</h1>
          <p className="signin-sub">A custom Plex client</p>
        </div>

        {state === "idle" && (
          <div className="signin-actions">
            <button type="button" onClick={handleSignIn} className="cin-btn cin-btn--primary">
              <LogIn size={18} strokeWidth={2} aria-hidden="true" />
              Sign in with Plex
            </button>
          </div>
        )}

        {state === "waiting" && (
          <div style={styles.waitingContainer}>
            <div className="spin-forever" style={styles.spinner} />
            <p style={styles.waitingText}>
              Waiting for you to sign in...
            </p>
            <p className="signin-sub" style={styles.waitingHint}>
              {browserFailed
                ? "Could not open your browser."
                : "A browser window should have opened."}{" "}
              Complete the sign-in there, then come back here. If it does not work,
              copy the sign-in link and open it in another browser.
            </p>
            <div className="signin-actions" style={{ width: "100%" }}>
              {authUrl && (
                <button type="button" onClick={handleCopyLink} className="cin-btn cin-btn--secondary">
                  <Copy size={18} strokeWidth={2} aria-hidden="true" />
                  Copy sign-in link
                </button>
              )}
              {copyStatus && <p role="status" className="signin-sub" style={styles.waitingHint}>{copyStatus}</p>}
              <button type="button" onClick={handleCancel} className="cin-btn cin-btn--ghost">
                Cancel
              </button>
            </div>
          </div>
        )}

        {state === "success" && <p role="status" className="signin-sub">Completing sign-in...</p>}

        {state === "error" && (
          <div style={styles.errorContainer}>
            <p role="alert" style={styles.errorText}>{error}</p>
            <div className="signin-actions" style={{ width: "100%" }}>
              <button type="button" onClick={handleSignIn} className="cin-btn cin-btn--primary">
                Try Again
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  waitingContainer: {
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    gap: "var(--space-4)",
  },
  spinner: {
    width: "40px",
    height: "40px",
    border: "3px solid var(--border)",
    borderTopColor: "var(--accent)",
    borderRadius: "50%",
  },
  waitingText: {
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    color: "var(--text-1)",
  },
  waitingHint: {
    fontSize: "var(--fs-caption)",
  },
  errorContainer: {
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    gap: "var(--space-4)",
  },
  errorText: {
    color: "var(--error)",
    fontSize: "var(--fs-body)",
    lineHeight: 1.5,
  },
};

export default Login;
