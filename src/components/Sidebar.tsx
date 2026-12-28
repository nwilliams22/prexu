/**
 * The app's navigation rail (A · Cinema, BAD-662).
 *
 * 76 px of icons with tooltips when collapsed, icons plus labels when
 * expanded (Settings › Appearance › Sidebar default). Every former sidebar and
 * top-bar destination lives here: Home, Watchlist, Playlists, Downloads (active count),
 * Requests (unread count), Search, the library sections (type icon, "new"
 * dot, right-click / ⋯ menu), and a footer with the activity, update,
 * settings, expand and account controls passed in by AppLayout.
 */
import { useEffect, useRef, useState, memo, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import {
  Bookmark,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Download,
  Ellipsis,
  House,
  Inbox,
  ListVideo,
  Search,
  Settings,
} from "lucide-react";
import { useAuth } from "../hooks/useAuth";
import { useLibrary } from "../hooks/useLibrary";
import { rememberSearchOrigin, useShellSearchOpen } from "../hooks/useShellSearch";
import { useDownloads } from "../hooks/useDownloads";
import { useContentRequests } from "../hooks/useContentRequests";
import {
  scanLibrary,
  refreshLibraryMetadata,
  emptyLibraryTrash,
} from "../services/plex-library";
import BrandMark from "./BrandMark";
import LibraryIcon from "./LibraryIcon";
import ContextMenu from "./ContextMenu";
import UpdateNotification from "./UpdateNotification";
import type { ContextMenuItem } from "./ContextMenu";
import "./Rail.css";

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
  newSections?: Set<string>;
  onMarkSectionSeen?: (sectionKey: string) => void;
  /** Account / activity controls rendered at the foot of the rail. */
  footer?: ReactNode;
  /** Hide the expand/collapse toggle (the narrow-window overlay is always expanded). */
  hideToggle?: boolean;
}

interface SectionMenuState {
  position: { x: number; y: number };
  sectionKey: string;
}

const ICON = 22;

/** Selector the rail's Search entry focuses (SearchBar's input). */
export const SHELL_SEARCH_INPUT = '[data-shell-search] input';

/**
 * Isolated downloads badge (prexu-9f4s.1).
 *
 * The badge only needs a COUNT, but download progress mutates the downloads
 * array many times a second (per-byte ticks). Consuming that context in
 * Sidebar itself re-ran the entire rail — including its library-section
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
  return (
    <span className="rail-badge" aria-hidden="true">
      {activeDownloadCount}
    </span>
  );
});

/** Unread content-request count (the former header bell, SH-16). */
const RequestUnreadBadge = memo(function RequestUnreadBadge() {
  const { unreadCount } = useContentRequests();
  if (unreadCount <= 0) return null;
  return (
    <span className="rail-badge" aria-hidden="true" data-testid="request-unread-badge">
      {unreadCount > 99 ? "99+" : unreadCount}
    </span>
  );
});

function RequestsLabel({ children }: { children: (label: string) => ReactNode }) {
  const { unreadCount } = useContentRequests();
  return <>{children(unreadCount > 0 ? `Requests, ${unreadCount} unread` : "Requests")}</>;
}

/**
 * One tooltip for the whole collapsed rail. It listens for pointer and focus
 * events on the rail and reads the hovered entry's `data-tip`, so showing a
 * tooltip re-renders only this node. Fixed-positioned beside the rail, so the
 * scrolling section list does not clip it.
 */
function RailTooltip({ railRef, enabled }: { railRef: React.RefObject<HTMLElement | null>; enabled: boolean }) {
  const [tip, setTip] = useState<{ text: string; top: number } | null>(null);
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !enabled) {
      setTip(null);
      return;
    }
    const show = (e: Event) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tip]");
      if (!el || !rail.contains(el)) {
        // The pointer is still in the rail but on no entry (padding, a gap,
        // the divider). `pointerleave` does not fire for that.
        setTip(null);
        return;
      }
      // Keyboard focus shows the tooltip only for keyboard users; a mouse
      // click should not leave a tooltip parked on the clicked item.
      if (e.type === "focusin" && !el.matches(":focus-visible")) return;
      const r = el.getBoundingClientRect();
      setTip({ text: el.dataset.tip ?? "", top: r.top + r.height / 2 });
    };
    const hide = () => setTip(null);
    rail.addEventListener("pointerover", show);
    rail.addEventListener("focusin", show);
    rail.addEventListener("pointerleave", hide);
    rail.addEventListener("focusout", hide);
    rail.addEventListener("click", hide);
    rail.addEventListener("scroll", hide, true);
    // Switching apps with the pointer over the rail sends no pointer event.
    window.addEventListener("blur", hide);
    return () => {
      rail.removeEventListener("pointerover", show);
      rail.removeEventListener("focusin", show);
      rail.removeEventListener("pointerleave", hide);
      rail.removeEventListener("focusout", hide);
      rail.removeEventListener("click", hide);
      rail.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, [railRef, enabled]);
  if (!tip || !tip.text) return null;
  return (
    <div className="rail-tooltip" role="presentation" aria-hidden="true" style={{ top: tip.top }}>
      {tip.text}
    </div>
  );
}

function Sidebar({
  collapsed,
  onToggle,
  onNavigate,
  newSections,
  onMarkSectionSeen,
  footer,
  hideToggle = false,
}: SidebarProps) {
  const { server } = useAuth();
  const { sections, isLoading } = useLibrary();
  const navigate = useNavigate();
  const location = useLocation();
  const railRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<SectionMenuState | null>(null);
  const [moreBelow, setMoreBelow] = useState(false);

  const isActive = (path: string) =>
    location.pathname === path ||
    (path !== "/" && location.pathname.startsWith(`${path}/`));

  // Short windows: the middle list scrolls. Mark which edges have more
  // entries past them so the CSS can fade that edge (BAD-700).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const above = el.scrollTop > 1;
      const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      el.dataset.moreAbove = above ? "true" : "false";
      el.dataset.moreBelow = below ? "true" : "false";
      setMoreBelow(below);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [sections.length, isLoading]);

  // Keep the active entry in view when the route changes, e.g. opening a
  // library that sits below the fold of a short rail.
  useEffect(() => {
    const el = scrollRef.current;
    const active = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !active) return;
    const box = el.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    // Leave room for the edge fade so the entry is not drawn under it.
    const margin = 28;
    if (item.top < box.top + margin) {
      el.scrollTop -= box.top + margin - item.top;
    } else if (item.bottom > box.bottom - margin) {
      el.scrollTop += item.bottom - (box.bottom - margin);
    }
  }, [location.pathname, sections.length]);

  const navigateTo = (path: string) => {
    navigate(path);
    onNavigate?.();
  };

  const searchOpen = useShellSearchOpen();

  // Clicking Search hands focus to the floating field; Escape there returns
  // it to this entry. Clicking again while search is open keeps the field
  // focused and its text (the mousedown never takes focus away).
  const focusSearch = (e: React.MouseEvent<HTMLButtonElement>) => {
    onNavigate?.();
    const input = document.querySelector<HTMLInputElement>(SHELL_SEARCH_INPUT);
    if (!input) {
      navigate("/search");
      return;
    }
    rememberSearchOrigin(e.currentTarget);
    input.focus();
  };

  const openSectionMenu = (e: React.MouseEvent, sectionKey: string) => {
    e.preventDefault();
    e.stopPropagation();
    let { clientX: x, clientY: y } = e;
    // Keyboard-activated ⋯ has no pointer position; anchor to the button.
    if (x === 0 && y === 0) {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      x = r.right;
      y = r.bottom;
    }
    setContextMenu({ position: { x, y }, sectionKey });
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

  const expanded = !collapsed;

  const item = (
    path: string,
    label: string,
    icon: ReactNode,
    opts: { ariaLabel?: string; badge?: ReactNode } = {},
  ) => (
    <button
      type="button"
      className="rail-item"
      onClick={() => navigateTo(path)}
      aria-label={opts.ariaLabel ?? label}
      aria-current={isActive(path) ? "page" : undefined}
      data-tip={label}
    >
      <span className="rail-icon">
        {icon}
        {opts.badge}
      </span>
      <span className="rail-label" aria-hidden="true">{label}</span>
    </button>
  );

  return (
    <nav
      ref={railRef}
      aria-label="Main navigation"
      className="rail"
      data-expanded={expanded ? "true" : "false"}
      data-search-open={searchOpen ? "true" : undefined}
    >
      <button
        type="button"
        className="rail-logo"
        onClick={() => navigateTo("/")}
        aria-label="Prexu home"
        data-tip="Prexu home"
      >
        <BrandMark height={26} />
        {expanded && <span aria-hidden="true">Prexu</span>}
      </button>

      <div className="rail-scroll" ref={scrollRef}>
        {item("/", "Home", <House size={ICON} strokeWidth={2} aria-hidden="true" />)}
        <button
          type="button"
          className="rail-item"
          onClick={focusSearch}
          onMouseDown={(e) => {
            if (searchOpen) e.preventDefault();
          }}
          aria-label="Search"
          aria-current={isActive("/search") ? "page" : undefined}
          data-search-entry
          data-active={searchOpen ? "true" : undefined}
          data-tip="Search"
        >
          <span className="rail-icon">
            <Search size={ICON} strokeWidth={2} aria-hidden="true" />
          </span>
          <span className="rail-label" aria-hidden="true">Search</span>
        </button>
        {item("/watchlist", "Watchlist", <Bookmark size={ICON} strokeWidth={2} aria-hidden="true" />)}
        {item("/playlists", "Playlists", <ListVideo size={ICON} strokeWidth={2} aria-hidden="true" />)}
        {item("/downloads", "Downloads", <Download size={ICON} strokeWidth={2} aria-hidden="true" />, {
          badge: <DownloadCountBadge />,
        })}
        <RequestsLabel>
          {(requestsLabel) =>
            item("/requests", "Requests", <Inbox size={ICON} strokeWidth={2} aria-hidden="true" />, {
              ariaLabel: requestsLabel,
              badge: <RequestUnreadBadge />,
            })
          }
        </RequestsLabel>

        <div className="rail-divider" role="separator" />

        {isLoading &&
          sections.length === 0 &&
          [1, 2, 3].map((i) => <div key={i} className="rail-skeleton" aria-hidden="true" />)}

        {sections.map((section) => {
          const path = `/library/${section.key}`;
          const isNew = newSections?.has(section.key) ?? false;
          return (
            <div key={section.key} className="rail-section">
              <button
                type="button"
                className="rail-item"
                onClick={() => {
                  navigateTo(path);
                  onMarkSectionSeen?.(section.key);
                }}
                onContextMenu={(e) => openSectionMenu(e, section.key)}
                aria-label={isNew ? `${section.title}, new content` : section.title}
                aria-current={isActive(path) ? "page" : undefined}
                data-tip={section.title}
                data-section-key={section.key}
              >
                <span className="rail-icon">
                  <LibraryIcon type={section.type} size={ICON} />
                  {isNew && <span className="rail-dot" data-testid="rail-new-dot" />}
                </span>
                <span className="rail-label" aria-hidden="true">{section.title}</span>
              </button>
              {expanded && (
                <button
                  type="button"
                  className="rail-more"
                  onClick={(e) => openSectionMenu(e, section.key)}
                  aria-label={`${section.title} options`}
                >
                  <Ellipsis size={16} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {moreBelow && (
        // A visible "more below" cue: WebKitGTK hides overlay scrollbars at
        // rest, so a short window otherwise gives no hint (BAD-700). Keyboard
        // users reach the entries with Tab, so it stays out of the tab order.
        <button
          type="button"
          className="rail-scroll-more"
          tabIndex={-1}
          aria-label="Scroll the rail down"
          onClick={() =>
            scrollRef.current?.scrollBy({
              top: scrollRef.current.clientHeight * 0.75,
              behavior: "smooth",
            })
          }
        >
          <ChevronDown size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      )}

      <div className="rail-footer">
        <UpdateNotification collapsed={collapsed} />
        {footer}
        {item("/settings", "Settings", <Settings size={ICON} strokeWidth={2} aria-hidden="true" />)}
        {!hideToggle && (
          <button
            type="button"
            className="rail-item"
            onClick={onToggle}
            aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
            aria-expanded={expanded}
            data-tip={collapsed ? "Expand navigation" : "Collapse navigation"}
          >
            <span className="rail-icon">
              {collapsed ? (
                <ChevronsRight size={ICON} strokeWidth={2} aria-hidden="true" />
              ) : (
                <ChevronsLeft size={ICON} strokeWidth={2} aria-hidden="true" />
              )}
            </span>
            <span className="rail-label" aria-hidden="true">Collapse</span>
          </button>
        )}
      </div>

      <RailTooltip railRef={railRef} enabled={collapsed} />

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

// Memoized so an AppLayout re-render with unchanged props doesn't re-render
// the whole rail (prexu-9f4s.1). Download-progress churn is handled by the
// isolated DownloadCountBadge above, so Sidebar no longer subscribes to it.
export default memo(Sidebar);
