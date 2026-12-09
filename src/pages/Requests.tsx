/**
 * Requests page — view and manage content requests.
 * Admin: sees all incoming requests with approve/decline actions.
 * Non-admin: sees own submitted requests with status + can submit new ones.
 */

import { Inbox } from "lucide-react";
import { useState, useEffect } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { useContentRequests } from "../hooks/useContentRequests";
import { useBreakpoint, isMobile } from "../hooks/useBreakpoint";
import { getTmdbImageUrl } from "../services/tmdb";
import ContentRequestForm from "../components/ContentRequestForm";
import type { ContentRequest } from "../types/content-request";

type FilterTab = "all" | "pending" | "approved" | "declined";

function Requests() {
  const { activeUser } = useAuth();
  const {
    requests,
    isLoading,
    respondToRequest,
    dismissRequest,
    markAllRead,
    isRelayConnected,
  } = useContentRequests();
  const bp = useBreakpoint();
  const mobile = isMobile(bp);
  const isAdmin = activeUser?.isAdmin ?? false;

  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<FilterTab>("all");
  const [showRequestForm, setShowRequestForm] = useState(false);

  // Pre-fill request form from URL params (e.g., /requests?q=Taken&type=movie)
  const initialQuery = searchParams.get("q") ?? undefined;
  const initialMediaType = (searchParams.get("type") as "movie" | "tv") || undefined;
  const hasUrlParams = !!initialQuery;

  // Auto-open form if query params are present
  useEffect(() => {
    if (initialQuery) {
      setShowRequestForm(true);
    }
  }, [initialQuery]);

  // Mark all as read when admin visits the page
  useState(() => {
    if (isAdmin) markAllRead();
  });

  const filtered = requests.filter((r) => {
    if (filter === "all") return true;
    return r.status === filter;
  });

  const counts = {
    all: requests.length,
    pending: requests.filter((r) => r.status === "pending").length,
    approved: requests.filter((r) => r.status === "approved").length,
    declined: requests.filter((r) => r.status === "declined").length,
  };

  const formatDate = (timestamp: number): string => {
    const d = new Date(timestamp);
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
    });
  };

  return (
    <div style={styles.container}>
      <div style={{
        ...styles.header,
        ...(mobile ? { flexDirection: "column", alignItems: "flex-start", gap: "var(--space-3)" } : {}),
      }}>
        <div>
          <h2 style={styles.title}>
            {isAdmin ? "Content Requests" : "My Requests"}
          </h2>
          {isAdmin && !isRelayConnected && (
            <p style={styles.relayWarning}>
              Relay not connected — new requests won't arrive until reconnected.
            </p>
          )}
        </div>
        <button
          onClick={() => setShowRequestForm(true)}
          style={styles.requestButton}
        >
          + Request Something
        </button>
      </div>

      {/* Filter tabs */}
      <div style={styles.filterRow}>
        {(["all", "pending", "approved", "declined"] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setFilter(tab)}
            style={{
              ...styles.filterTab,
              ...(filter === tab ? styles.filterTabActive : {}),
            }}
          >
            {tab.charAt(0).toUpperCase() + tab.slice(1)}
            {counts[tab] > 0 && (
              <span style={styles.filterCount}>{counts[tab]}</span>
            )}
          </button>
        ))}
      </div>

      {/* Request list */}
      <div style={styles.list}>
        {/* Gated on isLoading — the persisted request list loads async on
            mount, so rendering this unconditionally on `filtered.length === 0`
            flashed "No requests yet" for a frame before real data landed
            (prexu-0szx.17). */}
        {!isLoading && filtered.length === 0 && (
          <div style={styles.emptyState}>
            <Inbox size={40} strokeWidth={1.5} color="var(--text-2)" aria-hidden="true" />
            <p style={styles.emptyText}>
              {filter === "all"
                ? isAdmin
                  ? "No content requests yet."
                  : "You haven't made any requests yet."
                : `No ${filter} requests.`}
            </p>
          </div>
        )}

        {filtered.map((request) => (
          <RequestCard
            key={request.requestId}
            request={request}
            isAdmin={isAdmin}
            mobile={mobile}
            onApprove={() => respondToRequest(request.requestId, "approved")}
            onDecline={() => respondToRequest(request.requestId, "declined")}
            onDismiss={() => dismissRequest(request.requestId)}
            formatDate={formatDate}
          />
        ))}
      </div>

      {/* Request form modal */}
      {showRequestForm && (
        <ContentRequestForm
          onClose={() => {
            setShowRequestForm(false);
            // If opened via URL params (from actor page etc.), go back instead of staying here
            if (hasUrlParams) {
              navigate(-1);
            }
          }}
          initialQuery={initialQuery}
          initialMediaType={initialMediaType}
        />
      )}
    </div>
  );
}

// ── Request Card ──

interface RequestCardProps {
  request: ContentRequest;
  isAdmin: boolean;
  mobile: boolean;
  onApprove: () => void;
  onDecline: () => void;
  onDismiss: () => void;
  formatDate: (ts: number) => string;
}

function RequestCard({
  request,
  isAdmin,
  mobile,
  onApprove,
  onDecline,
  onDismiss,
  formatDate,
}: RequestCardProps) {
  const posterUrl = getTmdbImageUrl(request.posterPath, "w92");

  const statusStyle: React.CSSProperties =
    request.status === "approved"
      ? { color: "var(--success)", background: "color-mix(in srgb, var(--success) 14%, transparent)" }
      : request.status === "declined"
        ? { color: "var(--error)", background: "color-mix(in srgb, var(--error) 14%, transparent)" }
        : { color: "var(--accent)", background: "rgb(var(--accent-rgb) / 0.1)" };

  return (
    <div style={{
      ...styles.card,
      ...(mobile ? { flexDirection: "column" } : {}),
    }}>
      <div style={styles.cardContent}>
        {posterUrl && (
          <img src={posterUrl} alt="" style={styles.cardPoster} />
        )}
        <div style={styles.cardInfo}>
          <div style={styles.cardTitleRow}>
            <span style={styles.cardTitle}>{request.title}</span>
            <span style={{ ...styles.statusBadge, ...statusStyle }}>
              {request.status}
            </span>
          </div>
          <div style={styles.cardMeta}>
            {request.year && <span>{request.year}</span>}
            <span>{request.mediaType === "movie" ? "Movie" : "TV Show"}</span>
            <span>Requested {formatDate(request.requestedAt)}</span>
            {request.targetServerName && (
              <span>→ {request.targetServerName}</span>
            )}
          </div>
          {isAdmin && request.requesterUsername && (
            <div style={styles.requesterRow}>
              {request.requesterThumb && (
                <img
                  src={request.requesterThumb}
                  alt=""
                  style={styles.requesterThumb}
                />
              )}
              <span style={styles.requesterName}>
                {request.requesterUsername}
              </span>
            </div>
          )}
          {request.overview && (
            <p style={styles.cardOverview}>
              {request.overview.length > 150
                ? request.overview.slice(0, 150) + "..."
                : request.overview}
            </p>
          )}
          {request.adminNote && (
            <p style={styles.adminNote}>
              <strong>Note:</strong> {request.adminNote}
            </p>
          )}
        </div>
      </div>

      {/* Actions */}
      <div style={styles.cardActions}>
        {isAdmin && request.status === "pending" && (
          <>
            <button onClick={onApprove} style={styles.approveButton}>
              Approve
            </button>
            <button onClick={onDecline} style={styles.declineButton}>
              Decline
            </button>
          </>
        )}
        {request.status !== "pending" && (
          <button onClick={onDismiss} style={styles.dismissButton}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    padding: "var(--space-5) var(--page-gutter)",
    maxWidth: "960px",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "var(--space-4)",
    marginBottom: "var(--space-4)",
  },
  title: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-title)",
    fontWeight: "var(--fw-display)",
    letterSpacing: "-0.02em",
    lineHeight: 1.1,
    margin: 0,
  },
  relayWarning: {
    fontSize: "var(--fs-caption)",
    color: "var(--error)",
    margin: "0.25rem 0 0",
  },
  requestButton: {
    background: "var(--accent)",
    color: "var(--on-accent)",
    fontSize: "var(--fs-caption)",
    fontWeight: 600,
    padding: "var(--space-2) var(--space-4)",
    borderRadius: "var(--r-btn)",
    border: "none",
    cursor: "pointer",
    whiteSpace: "nowrap",
    flexShrink: 0,
  },
  filterRow: {
    display: "flex",
    gap: "var(--space-1)",
    marginBottom: "var(--space-4)",
    overflowX: "auto",
    paddingBottom: "2px",
  },
  filterTab: {
    padding: "var(--space-2) var(--space-3)",
    fontSize: "var(--fs-caption)",
    fontWeight: 500,
    borderRadius: "var(--r-sm)",
    border: "1px solid var(--border)",
    background: "transparent",
    color: "var(--text-secondary)",
    cursor: "pointer",
    whiteSpace: "nowrap",
    display: "flex",
    alignItems: "center",
    gap: "var(--space-2)",
  },
  filterTabActive: {
    background: "var(--accent)",
    color: "var(--on-accent)",
    borderColor: "var(--accent)",
    fontWeight: 600,
  },
  filterCount: {
    fontSize: "var(--fs-caption)",
    opacity: 0.8,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-2)",
  },
  card: {
    display: "flex",
    gap: "var(--space-3)",
    padding: "var(--space-3)",
    background: "var(--bg-card)",
    borderRadius: "var(--r-btn)",
    border: "1px solid var(--border)",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  cardContent: {
    display: "flex",
    gap: "var(--space-3)",
    flex: 1,
    overflow: "hidden",
  },
  cardPoster: {
    width: "46px",
    height: "69px",
    borderRadius: "var(--r-sm)",
    objectFit: "cover",
    flexShrink: 0,
    background: "var(--bg-3)",
  },
  cardInfo: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-1)",
    overflow: "hidden",
    flex: 1,
  },
  cardTitleRow: {
    display: "flex",
    alignItems: "center",
    gap: "var(--space-2)",
  },
  cardTitle: {
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  statusBadge: {
    fontSize: "var(--fs-caption)",
    fontWeight: 600,
    padding: "1px 6px",
    borderRadius: "var(--r-sm)",
    textTransform: "capitalize",
    flexShrink: 0,
  },
  cardMeta: {
    display: "flex",
    gap: "var(--space-2)",
    fontSize: "var(--fs-caption)",
    color: "var(--text-secondary)",
  },
  requesterRow: {
    display: "flex",
    alignItems: "center",
    gap: "var(--space-2)",
    marginTop: "var(--space-1)",
  },
  requesterThumb: {
    width: "16px",
    height: "16px",
    borderRadius: "50%",
    objectFit: "cover",
  },
  requesterName: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-secondary)",
  },
  cardOverview: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-secondary)",
    lineHeight: 1.3,
    margin: "0.15rem 0 0",
    overflow: "hidden",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
  },
  adminNote: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-secondary)",
    fontStyle: "italic",
    margin: "0.15rem 0 0",
  },
  cardActions: {
    display: "flex",
    gap: "var(--space-2)",
    flexShrink: 0,
    alignItems: "center",
  },
  approveButton: {
    padding: "var(--space-2) var(--space-3)",
    fontSize: "var(--fs-caption)",
    fontWeight: 600,
    borderRadius: "var(--r-sm)",
    background: "var(--success)",
    color: "var(--on-accent)",
    border: "none",
    cursor: "pointer",
  },
  declineButton: {
    padding: "var(--space-2) var(--space-3)",
    fontSize: "var(--fs-caption)",
    fontWeight: 600,
    borderRadius: "var(--r-sm)",
    background: "transparent",
    color: "var(--error)",
    border: "1px solid var(--error)",
    cursor: "pointer",
  },
  dismissButton: {
    padding: "var(--space-2) var(--space-3)",
    fontSize: "var(--fs-caption)",
    borderRadius: "var(--r-sm)",
    background: "transparent",
    color: "var(--text-secondary)",
    border: "1px solid var(--border)",
    cursor: "pointer",
  },
  emptyState: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "var(--space-3)",
    padding: "var(--space-7) var(--space-4)",
  },
  emptyText: {
    fontSize: "var(--fs-body)",
    color: "var(--text-secondary)",
    margin: 0,
  },
};

export default Requests;
