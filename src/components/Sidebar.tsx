import { useState, memo } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { useLibrary } from "../hooks/useLibrary";
import { useDownloads } from "../hooks/useDownloads";
import { useBreakpoint, isTabletOrBelow } from "../hooks/useBreakpoint";
import { useServerHealth } from "../hooks/useServerHealth";
import {
  scanLibrary,
  refreshLibraryMetadata,
  emptyLibraryTrash,
} from "../services/plex-library";
import LibraryIcon from "./LibraryIcon";
import ContextMenu from "./ContextMenu";
import UpdateNotification from "./UpdateNotification";
import ServerHealthBadge from "./ServerHealthBadge";
import NewBadge from "./NewBadge";
import type { ContextMenuItem } from "./ContextMenu";

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
  newSections?: Set<string>;
  onMarkSectionSeen?: (sectionKey: string) => void;
}

interface SectionMenuState {
  position: { x: number; y: number };
  sectionKey: string;
}

/**
 * Isolated downloads badge (prexu-9f4s.1).
 *
 * The badge only needs a COUNT, but download progress mutates the downloads
 * array many times a second (per-byte ticks). Consuming that context in
 * Sidebar itself re-ran the entire Sidebar — including its library-section
 * list — on every tick. Subscribing here instead confines those re-renders
 * to this tiny node; when the count is unchanged the rendered number is
 * identical, so the DOM diff is a no-op.
 */
const DownloadCountBadge = memo(function DownloadCountBadge() {
  const { downloads } = useDownloads();
  const activeDownloadCount = downloads.filter(
    (d) => d.status === "downloading" || d.status === "queued",
  ).length;
  if (activeDownloadCount === 0) return null;
  return <span style={styles.downloadBadge}>{activeDownloadCount}</span>;
});

function Sidebar({ collapsed, onToggle, onNavigate, newSections, onMarkSectionSeen }: SidebarProps) {
  const { server } = useAuth();
  const { sections, isLoading } = useLibrary();
  const health = useServerHealth(server);
  const bp = useBreakpoint();
  const touchMode = isTabletOrBelow(bp);
  const navigate = useNavigate();
  const location = useLocation();
  const [hoveredSection, setHoveredSection] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<SectionMenuState | null>(null);

  const isActive = (path: string) => location.pathname === path || (path === "/settings" && location.pathname.startsWith("/settings/"));

  const navigateTo = (path: string) => {
    navigate(path);
    onNavigate?.();
  };

  const iconSize = collapsed ? 24 : 20;

  const navItemStyle: React.CSSProperties = {
    ...styles.navItem,
    ...(touchMode ? { minHeight: "44px", padding: "0.75rem 1rem" } : {}),
    ...(collapsed ? { justifyContent: "center", padding: "0.6rem 0", gap: 0 } : {}),
  };

  const openSectionMenu = (e: React.MouseEvent, sectionKey: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ position: { x: e.clientX, y: e.clientY }, sectionKey });
  };

  const buildSectionMenuItems = (sectionKey: string): ContextMenuItem[] => {
    if (!server) return [];
    return [
      {
        label: "Scan Library Files",
        onClick: async () => {
          await scanLibrary(server.uri, server.accessToken, sectionKey);
        },
      },
      {
        label: "Refresh All Metadata",
        onClick: async () => {
          await refreshLibraryMetadata(server.uri, server.accessToken, sectionKey);
        },
      },
      {
        label: "Empty Trash",
        dividerAbove: true,
        onClick: async () => {
          await emptyLibraryTrash(server.uri, server.accessToken, sectionKey);
        },
      },
      ...(newSections?.has(sectionKey)
        ? [
            {
              label: "Mark as Seen",
              dividerAbove: true,
              onClick: () => {
                onMarkSectionSeen?.(sectionKey);
              },
            },
          ]
        : []),
    ];
  };

  return (
    <nav aria-label="Main navigation" style={{ ...styles.sidebar, width: collapsed ? 60 : 220 }}>
      <div style={styles.sectionList}>
        {/* Home */}
        <button
          onClick={() => navigateTo("/")}
          style={{
            ...navItemStyle,
            ...(isActive("/") ? styles.navItemActive : {}),
          }}
          title="Home"
          aria-current={isActive("/") ? "page" : undefined}
        >
          <svg
            aria-hidden="true"
            width={iconSize}
            height={iconSize}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
            <polyline points="9 22 9 12 15 12 15 22" />
          </svg>
          <span style={{
            ...styles.navLabel,
            opacity: collapsed ? 0 : 1,
            width: collapsed ? 0 : "auto",
          }}>Home</span>
        </button>

        {/* Playlists */}
        <button
          onClick={() => navigateTo("/playlists")}
          style={{
            ...navItemStyle,
            ...(isActive("/playlists") ? styles.navItemActive : {}),
          }}
          title="Playlists"
          aria-current={isActive("/playlists") ? "page" : undefined}
        >
          <svg
            aria-hidden="true"
            width={iconSize}
            height={iconSize}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1={8} y1={6} x2={21} y2={6} />
            <line x1={8} y1={12} x2={21} y2={12} />
            <line x1={8} y1={18} x2={21} y2={18} />
            <line x1={3} y1={6} x2={3.01} y2={6} />
            <line x1={3} y1={12} x2={3.01} y2={12} />
            <line x1={3} y1={18} x2={3.01} y2={18} />
          </svg>
          <span style={{
            ...styles.navLabel,
            opacity: collapsed ? 0 : 1,
            width: collapsed ? 0 : "auto",
          }}>Playlists</span>
        </button>

        {/* Downloads */}
        <button
          onClick={() => navigateTo("/downloads")}
          style={{
            ...navItemStyle,
            ...(isActive("/downloads") ? styles.navItemActive : {}),
          }}
          title="Downloads"
          aria-current={isActive("/downloads") ? "page" : undefined}
        >
          <span style={{ position: "relative", display: "inline-flex" }}>
            <svg
              aria-hidden="true"
              width={iconSize}
              height={iconSize}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1={12} y1={15} x2={12} y2={3} />
            </svg>
            <DownloadCountBadge />
          </span>
          <span style={{
            ...styles.navLabel,
            opacity: collapsed ? 0 : 1,
            width: collapsed ? 0 : "auto",
          }}>Downloads</span>
        </button>

        {/* Requests */}
        <button
          onClick={() => navigateTo("/requests")}
          style={{
            ...navItemStyle,
            ...(isActive("/requests") ? styles.navItemActive : {}),
          }}
          title="Requests"
          aria-current={isActive("/requests") ? "page" : undefined}
        >
          <svg
            aria-hidden="true"
            width={iconSize}
            height={iconSize}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
            <path d="M5.45 5.11L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.45-6.89A2 2 0 0016.76 4H7.24a2 2 0 00-1.79 1.11z" />
          </svg>
          <span style={{
            ...styles.navLabel,
            opacity: collapsed ? 0 : 1,
            width: collapsed ? 0 : "auto",
          }}>Requests</span>
        </button>

        {/* Divider */}
        <div style={styles.divider} />

        {/* Library sections */}
        {isLoading &&
          !collapsed &&
          [1, 2, 3].map((i) => (
            <div key={i} style={styles.skeletonItem} />
          ))}

        {sections.map((section) => {
          const path = `/library/${section.key}`;
          const isHovered = hoveredSection === section.key;
          return (
            <div
              key={section.key}
              style={styles.sectionWrapper}
              onMouseEnter={() => setHoveredSection(section.key)}
              onMouseLeave={() => setHoveredSection(null)}
            >
              <button
                onClick={() => {
                  navigateTo(path);
                  onMarkSectionSeen?.(section.key);
                }}
                onContextMenu={(e) => openSectionMenu(e, section.key)}
                style={{
                  ...navItemStyle,
                  ...(isActive(path) ? styles.navItemActive : {}),
                }}
                title={section.title}
                aria-current={isActive(path) ? "page" : undefined}
              >
                <LibraryIcon type={section.type} size={iconSize} />
                <span style={{
                  ...styles.navLabel,
                  opacity: collapsed ? 0 : 1,
                  width: collapsed ? 0 : "auto",
                }}>{section.title}</span>
                {!collapsed && (
                  <NewBadge visible={newSections?.has(section.key) ?? false} />
                )}
              </button>
              {/* Three-dot menu button (non-collapsed, hovered) */}
              {!collapsed && (
                <button
                  onClick={(e) => openSectionMenu(e, section.key)}
                  style={{
                    ...styles.sectionMoreBtn,
                    opacity: isHovered ? 1 : 0,
                    pointerEvents: isHovered ? "auto" : "none",
                  }}
                  aria-label="Library options"
                >
                  <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="12" cy="5" r="2" />
                    <circle cx="12" cy="12" r="2" />
                    <circle cx="12" cy="19" r="2" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Server health indicator */}
      {server && (
        <div style={{
          ...styles.healthRow,
          justifyContent: collapsed ? "center" : "flex-start",
          padding: collapsed ? "0.5rem 0" : "0.5rem 0.75rem",
        }}>
          <ServerHealthBadge status={health.status} latencyMs={health.latencyMs} />
          {!collapsed && (
            <span style={styles.healthLabel}>{server.name ?? "Server"}</span>
          )}
        </div>
      )}

      {/* Update notification */}
      <UpdateNotification collapsed={collapsed} />

      {/* Collapse toggle */}
      <button onClick={onToggle} style={styles.collapseButton} title="Toggle sidebar">
        <svg
          width={18}
          height={18}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            transform: collapsed ? "rotate(180deg)" : "none",
            transition: "transform 0.2s",
          }}
        >
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </button>

      {/* Section context menu */}
      {contextMenu && (
        <ContextMenu
          items={buildSectionMenuItems(contextMenu.sectionKey)}
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
        />
      )}
    </nav>
  );
}

const styles: Record<string, React.CSSProperties> = {
  sidebar: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    background: "var(--bg-secondary)",
    borderRight: "1px solid var(--border)",
    transition: "width 0.2s ease",
    overflow: "hidden",
    flexShrink: 0,
  },
  sectionList: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "0.75rem 0.5rem",
    overflowY: "auto",
    flex: 1,
  },
  navItem: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    padding: "0.6rem 0.75rem",
    borderRadius: "6px",
    background: "transparent",
    color: "var(--text-secondary)",
    fontSize: "0.9rem",
    whiteSpace: "nowrap" as const,
    transition: "background 0.15s, color 0.15s",
    width: "100%",
    textAlign: "left" as const,
    minHeight: "38px",
  },
  navItemActive: {
    background: "rgb(var(--accent-rgb) / 0.12)",
    color: "var(--accent)",
  },
  navLabel: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap" as const,
    transition: "opacity 0.15s ease",
  },
  downloadBadge: {
    position: "absolute",
    top: -4,
    right: -6,
    background: "var(--accent)",
    color: "var(--on-accent)",
    fontSize: "0.55rem",
    fontWeight: 700,
    minWidth: 14,
    height: 14,
    borderRadius: 7,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "0 3px",
    lineHeight: 1,
  },
  divider: {
    height: "1px",
    background: "var(--border)",
    margin: "0.5rem 0.75rem",
  },
  skeletonItem: {
    height: "38px",
    borderRadius: "6px",
    background: "var(--border)",
    opacity: 0.3,
    margin: "2px 0",
  },
  sectionWrapper: {
    position: "relative",
    display: "flex",
    alignItems: "center",
  },
  sectionMoreBtn: {
    position: "absolute",
    right: "6px",
    width: "24px",
    height: "24px",
    borderRadius: "4px",
    background: "rgba(255, 255, 255, 0.08)",
    color: "var(--text-secondary)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    border: "none",
    cursor: "pointer",
    zIndex: 1,
    transition: "opacity 0.15s ease",
  },
  healthRow: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    margin: "0 0.5rem",
    borderTop: "1px solid var(--border)",
  },
  healthLabel: {
    fontSize: "0.78rem",
    color: "var(--text-secondary)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap" as const,
  },
  collapseButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "0.75rem",
    background: "transparent",
    color: "var(--text-secondary)",
    borderTop: "1px solid var(--border)",
  },
};

// Memoized so an AppLayout re-render with unchanged props doesn't re-render
// the whole sidebar (prexu-9f4s.1). Download-progress churn is handled by the
// isolated DownloadCountBadge above, so Sidebar no longer subscribes to it.
export default memo(Sidebar);
