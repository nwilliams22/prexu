import type { AppliedMatch } from "../services/plex-match";
/**
 * Modal dialog for fixing/adding metadata matches on library items.
 * Admin-only — uses the Plex match API with title or IMDb ID search.
 */

import { useState, useRef, useEffect } from "react";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useFixMatch } from "../hooks/useFixMatch";
import { isValidImdbId } from "../services/tmdb";
import type { PlexSearchResult } from "../types/fix-match";

interface FixMatchDialogProps {
  ratingKey: string;
  currentTitle: string;
  currentYear?: string;
  mediaType: string; // "movie" | "show" | "episode"
  onClose: () => void;
  onMatchApplied?: (destination: AppliedMatch) => void;
}

/**
 * Fixed-size poster slot. The placeholder is always laid out, so a slow,
 * missing or broken image never changes the row height.
 */
function MatchPoster({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  const showImage = !!src && !failed;
  return (
    <div style={styles.poster} data-testid="fix-match-poster">
      <svg
        width={22}
        height={22}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={styles.posterIcon}
      >
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <path d="M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4" />
      </svg>
      {showImage && (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          style={styles.posterImage}
        />
      )}
    </div>
  );
}

function FixMatchDialog({
  ratingKey,
  currentTitle,
  currentYear,
  mediaType,
  onClose,
  onMatchApplied,
}: FixMatchDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, true);

  const fixMatch = useFixMatch(ratingKey);

  const [titleInput, setTitleInput] = useState(currentTitle);
  const [yearInput, setYearInput] = useState(currentYear ?? "");
  const [imdbInput, setImdbInput] = useState("");
  const [useImdb, setUseImdb] = useState(false);
  const [success, setSuccess] = useState(false);

  // Close on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !fixMatch.isApplying) onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose, fixMatch.isApplying]);

  useEffect(() => {
    if (!success) return;
    const timeout = setTimeout(onClose, 1500);
    return () => clearTimeout(timeout);
  }, [success, onClose]);

  const handleSearch = async () => {
    if (useImdb) {
      if (isValidImdbId(imdbInput.trim())) {
        await fixMatch.searchByImdb(imdbInput.trim(), mediaType);
      }
    } else {
      if (titleInput.trim()) {
        await fixMatch.search(
          titleInput.trim(),
          yearInput.trim() || undefined,
          mediaType,
        );
      }
    }
  };

  const handleApply = async (result: PlexSearchResult) => {
    const ok = await fixMatch.applyMatch(result.guid, result.name, result.year);
    if (ok) {
      setSuccess(true);
      onMatchApplied?.(ok);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSearch();
    }
  };

  if (success) {
    return (
      <div style={styles.backdrop} onClick={() => { if (!fixMatch.isApplying) onClose(); }}>
        <div ref={panelRef} style={styles.panel} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Match applied">
          <div style={styles.successMessage}>
            <svg width={32} height={32} viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth={2}>
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <p style={styles.successText}>Match applied! Refreshing metadata...</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={styles.backdrop} onClick={() => { if (!fixMatch.isApplying) onClose(); }}>
      <div ref={panelRef} style={styles.panel} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Fix match">
        <div style={styles.header}>
          <h2 style={styles.title}>Fix Match</h2>
          <p style={styles.subtitle}>
            Currently matched as {currentTitle}
            {currentYear ? ` (${currentYear})` : ""}
          </p>
        </div>

        {/* Toggle between title search and IMDb ID */}
        <div style={styles.toggleRow} role="group" aria-label="Search mode">
          <button
            onClick={() => { setUseImdb(false); fixMatch.reset(); }}
            aria-pressed={!useImdb}
            style={{
              ...styles.toggle,
              ...(!useImdb ? styles.toggleActive : {}),
            }}
          >
            Search by Title
          </button>
          <button
            onClick={() => { setUseImdb(true); fixMatch.reset(); }}
            aria-pressed={useImdb}
            style={{
              ...styles.toggle,
              ...(useImdb ? styles.toggleActive : {}),
            }}
          >
            IMDb ID
          </button>
        </div>

        {/* Search inputs */}
        {useImdb ? (
          <div style={styles.inputRow}>
            <input
              type="text"
              placeholder="tt1234567"
              aria-label="IMDb ID"
              value={imdbInput}
              onChange={(e) => setImdbInput(e.target.value)}
              onKeyDown={handleKeyDown}
              style={{ ...styles.input, flex: 1 }}
              autoFocus
            />
            <button
              onClick={handleSearch}
              disabled={!isValidImdbId(imdbInput.trim()) || fixMatch.isSearching}
              style={{
                ...styles.searchButton,
                ...((!isValidImdbId(imdbInput.trim()) || fixMatch.isSearching) ? styles.buttonDisabled : {}),
              }}
            >
              Search
            </button>
          </div>
        ) : (
          <div style={styles.inputGroup}>
            <div style={styles.inputRow}>
              <input
                type="text"
                placeholder="Title"
                aria-label="Title"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                onKeyDown={handleKeyDown}
                style={{ ...styles.input, flex: 1 }}
                autoFocus
              />
              <input
                type="text"
                placeholder="Year"
                aria-label="Year"
                value={yearInput}
                onChange={(e) => setYearInput(e.target.value)}
                onKeyDown={handleKeyDown}
                style={{ ...styles.input, width: "84px", flex: "0 0 84px" }}
              />
              <button
                onClick={handleSearch}
                disabled={!titleInput.trim() || fixMatch.isSearching}
                style={{
                  ...styles.searchButton,
                  ...((!titleInput.trim() || fixMatch.isSearching) ? styles.buttonDisabled : {}),
                }}
              >
                Search
              </button>
            </div>
          </div>
        )}

        {/* Status messages */}
        {fixMatch.isSearching && (
          <p style={styles.statusText}>Searching...</p>
        )}
        <div aria-live="polite" role="status" style={styles.visuallyHidden}>
          {fixMatch.isSearching
            ? "Searching"
            : fixMatch.searchResults.length === 1
              ? "1 match found"
              : fixMatch.searchResults.length > 1
                ? `${fixMatch.searchResults.length} matches found`
                : ""}
        </div>
        {fixMatch.searchError && (
          <p role="alert" style={styles.errorText}>{fixMatch.searchError}</p>
        )}
        {fixMatch.applyError && (
          <p role="alert" style={styles.errorText}>{fixMatch.applyError}</p>
        )}

        {/* Results */}
        {fixMatch.searchResults.length > 0 && (
          <ul style={styles.resultsList} aria-label="Match results">
            {fixMatch.searchResults.map((result, i) => {
              const label = result.year ? `${result.name} (${result.year})` : result.name;
              const cast = fixMatch.castByGuid[result.guid];
              return (
                <li
                  key={result.guid || i}
                  style={styles.resultItem}
                  data-testid="fix-match-result"
                >
                  <MatchPoster src={result.thumb} />
                  <div style={styles.resultInfo}>
                    <span style={styles.resultTitle}>{result.name}</span>
                    <span style={styles.resultMeta}>
                      {result.year || "Unknown year"}
                      {result.score !== null && ` · Match: ${result.score}%`}
                    </span>
                    {cast && cast.length > 0 && (
                      <span style={styles.resultCast} data-testid="fix-match-cast">
                        <span style={styles.visuallyHidden}>Cast: </span>
                        {cast.join(", ")}
                      </span>
                    )}
                    {result.summary && (
                      <span style={styles.resultSummary}>
                        {result.summary.length > 160
                          ? result.summary.slice(0, 160) + "..."
                          : result.summary}
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => handleApply(result)}
                    disabled={fixMatch.isApplying}
                    aria-label={`Apply match: ${label}`}
                    style={{
                      ...styles.applyButton,
                      ...(fixMatch.isApplying ? styles.buttonDisabled : {}),
                    }}
                  >
                    {fixMatch.isApplying ? "..." : "Apply"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {!fixMatch.isSearching &&
          fixMatch.searchResults.length === 0 &&
          !fixMatch.searchError && (
            <p style={styles.hintText}>
              Search for the correct title or enter an IMDb ID to find a match.
            </p>
          )}

        <div style={styles.footer}>
          <button onClick={onClose} disabled={fixMatch.isApplying} style={styles.cancelButton}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  // A · Cinema modal: a fixed overlay, so the glass blur is allowed here
  // (BAD-639). Reduced effects swap --overlay-blur to none and
  // --overlay-bg to a solid panel colour.
  backdrop: {
    position: "fixed",
    inset: 0,
    background: "var(--overlay-bg)",
    backdropFilter: "var(--overlay-blur)",
    WebkitBackdropFilter: "var(--overlay-blur)",
    zIndex: 100,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "var(--space-4)",
  },
  panel: {
    background: "var(--bg-2)",
    border: "1px solid var(--border)",
    borderRadius: "var(--r-xl)",
    padding: "var(--space-5)",
    width: "100%",
    maxWidth: "720px",
    maxHeight: "85vh",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-4)",
    boxShadow: "0 24px 64px rgba(0,0,0,0.55)",
    fontFamily: "var(--font-sans)",
  },
  header: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-1)",
  },
  title: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-subsection)",
    fontWeight: "var(--fw-display)",
    letterSpacing: "-0.01em",
    color: "var(--text-1)",
    margin: 0,
  },
  subtitle: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-3)",
    margin: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  toggleRow: {
    display: "flex",
    gap: "var(--space-1)",
    padding: "var(--space-1)",
    borderRadius: "var(--r-btn)",
    background: "var(--bg-1)",
    border: "1px solid var(--border)",
  },
  toggle: {
    flex: 1,
    padding: "var(--space-2) var(--space-3)",
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    borderRadius: "var(--r-sm)",
    border: "none",
    background: "transparent",
    color: "var(--text-2)",
    cursor: "pointer",
  },
  toggleActive: {
    background: "var(--bg-3)",
    color: "var(--text-1)",
  },
  inputGroup: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-2)",
  },
  inputRow: {
    display: "flex",
    gap: "var(--space-2)",
    alignItems: "center",
  },
  input: {
    padding: "var(--space-2) var(--space-3)",
    minHeight: "40px",
    fontSize: "var(--fs-body)",
    fontFamily: "var(--font-sans)",
    borderRadius: "var(--r-sm)",
    border: "1px solid var(--border)",
    background: "var(--bg-1)",
    color: "var(--text-1)",
    boxSizing: "border-box",
    minWidth: 0,
  },
  searchButton: {
    padding: "0 var(--space-4)",
    minHeight: "40px",
    fontSize: "var(--fs-body)",
    fontWeight: 700,
    borderRadius: "var(--r-btn)",
    background: "var(--accent)",
    color: "var(--on-accent)",
    border: "none",
    cursor: "pointer",
    whiteSpace: "nowrap",
    flexShrink: 0,
  },
  buttonDisabled: {
    opacity: 0.5,
    cursor: "not-allowed",
  },
  resultsList: {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-2)",
  },
  resultItem: {
    display: "flex",
    gap: "var(--space-3)",
    padding: "var(--space-3)",
    borderRadius: "var(--r-md)",
    border: "1px solid var(--border)",
    background: "var(--bg-1)",
    alignItems: "center",
    flexShrink: 0,
  },
  poster: {
    position: "relative",
    width: "60px",
    height: "90px",
    flex: "0 0 60px",
    borderRadius: "var(--r-sm)",
    overflow: "hidden",
    background: "var(--bg-3)",
    color: "var(--text-3)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  posterIcon: {
    opacity: 0.6,
  },
  posterImage: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "cover",
  },
  resultInfo: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-1)",
    overflow: "hidden",
    flex: 1,
    minWidth: 0,
  },
  resultCast: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-2)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  resultTitle: {
    fontSize: "var(--fs-body)",
    fontWeight: 700,
    color: "var(--text-1)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  resultMeta: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-2)",
  },
  resultSummary: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-3)",
    lineHeight: 1.4,
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  applyButton: {
    padding: "var(--space-2) var(--space-4)",
    fontSize: "var(--fs-caption)",
    fontWeight: 700,
    borderRadius: "var(--r-btn)",
    background: "var(--accent)",
    color: "var(--on-accent)",
    border: "none",
    cursor: "pointer",
    flexShrink: 0,
  },
  visuallyHidden: {
    position: "absolute",
    width: "1px",
    height: "1px",
    padding: 0,
    margin: "-1px",
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    whiteSpace: "nowrap",
    border: 0,
  },
  statusText: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-2)",
    textAlign: "center",
    margin: 0,
  },
  errorText: {
    fontSize: "var(--fs-caption)",
    color: "var(--error)",
    margin: 0,
  },
  hintText: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-3)",
    textAlign: "center",
    padding: "var(--space-4) 0",
    margin: 0,
  },
  footer: {
    display: "flex",
    justifyContent: "flex-end",
  },
  cancelButton: {
    padding: "var(--space-2) var(--space-4)",
    minHeight: "40px",
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    borderRadius: "var(--r-btn)",
    background: "var(--bg-3)",
    color: "var(--text-1)",
    border: "1px solid var(--border)",
    cursor: "pointer",
  },
  successMessage: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "var(--space-3)",
    padding: "var(--space-6) var(--space-4)",
  },
  successText: {
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    color: "var(--text-1)",
    margin: 0,
  },
};

export default FixMatchDialog;
