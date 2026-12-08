import { useState, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { useHomeUsers } from "../hooks/useHomeUsers";
import { useServerHealth } from "../hooks/useServerHealth";
import type { HealthStatus } from "../hooks/useServerHealth";
import ServerHealthBadge from "./ServerHealthBadge";
import { useFocusTrap } from "../hooks/useFocusTrap";
import PinEntryModal from "./PinEntryModal";
import type { HomeUser } from "../types/home-user";

const HEALTH_LABELS: Record<HealthStatus, string> = {
  online: "Connected",
  degraded: "Slow connection",
  offline: "Offline",
};

interface UserSwitcherProps {
  /** The rail is expanded: show the name and server beside the avatar. */
  expanded?: boolean;
}

/** Account button at the foot of the navigation rail, with its menu. */
function UserSwitcher({ expanded = false }: UserSwitcherProps) {
  const { activeUser, server, logout, changeServer } = useAuth();
  const {
    homeUsers,
    isPlexHome,
    isSwitching,
    switchError,
    switchTo,
    clearError,
  } = useHomeUsers();
  const navigate = useNavigate();

  const [isOpen, setIsOpen] = useState(false);
  const [pinUser, setPinUser] = useState<HomeUser | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number } | null>(null);
  const health = useServerHealth(server ?? null);
  useFocusTrap(menuRef, isOpen);

  // Close dropdown on outside click
  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    const timer = setTimeout(() => {
      document.addEventListener("mousedown", handleClick);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", handleClick);
    };
  }, [isOpen]);

  // Close dropdown on Escape + arrow key navigation
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsOpen(false);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const menu = menuRef.current;
        if (!menu) return;
        const items = Array.from(
          menu.querySelectorAll<HTMLElement>("button:not([disabled])"),
        );
        if (items.length === 0) return;
        const idx = items.indexOf(document.activeElement as HTMLElement);
        if (e.key === "ArrowDown") {
          items[(idx + 1) % items.length]?.focus();
        } else {
          items[(idx - 1 + items.length) % items.length]?.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen]);

  const handleUserClick = (user: HomeUser) => {
    if (user.id === activeUser?.id) {
      setIsOpen(false);
      return;
    }
    if (user.protected) {
      setPinUser(user);
      setIsOpen(false);
    } else {
      switchTo(user);
      setIsOpen(false);
    }
  };

  const handlePinSubmit = (pin: string) => {
    if (pinUser) {
      switchTo(pinUser, pin);
    }
  };

  const handlePinCancel = () => {
    setPinUser(null);
    clearError();
  };

  // Close PIN modal on successful switch
  useEffect(() => {
    if (!isSwitching && !switchError && pinUser) {
      setPinUser(null);
    }
  }, [isSwitching, switchError, pinUser]);

  const displayName =
    activeUser?.title ?? activeUser?.username ?? "User";
  const displayThumb = activeUser?.thumb ?? "";

  const toggleMenu = () => {
    if (!isOpen && buttonRef.current) {
      // The rail clips overflow, so the menu is fixed-positioned beside the
      // avatar, opening upward from the rail foot.
      const r = buttonRef.current.getBoundingClientRect();
      // Beside the rail's own edge, not the button's, so it never overlaps.
      const railRight = buttonRef.current.closest("nav")?.getBoundingClientRect().right ?? r.right;
      setMenuPos({ left: Math.round(railRight + 8), bottom: Math.max(8, window.innerHeight - r.bottom) });
    }
    setIsOpen(!isOpen);
  };

  const serverName = server?.name ?? "Server";
  const healthText = HEALTH_LABELS[health.status] +
    (health.latencyMs != null ? ` (${health.latencyMs} ms)` : "");

  return (
    <div style={styles.container} ref={dropdownRef}>
      {/* Avatar button at the rail foot, with the server health dot */}
      <button
        ref={buttonRef}
        type="button"
        className="rail-item"
        onClick={toggleMenu}
        aria-label={`Account: ${displayName}. Server ${serverName}, ${healthText}`}
        data-tip={expanded ? undefined : `${displayName} · ${serverName} · ${healthText}`}
        aria-expanded={isOpen}
        aria-haspopup="true"
        style={styles.avatarButton}
      >
        <span style={styles.avatarWrap}>
          {displayThumb ? (
            <img src={displayThumb} alt="" style={styles.avatarImg} />
          ) : (
            <span style={styles.avatarFallback}>
              {displayName.charAt(0).toUpperCase()}
            </span>
          )}
          <span style={styles.healthDot} data-testid="avatar-health">
            <ServerHealthBadge status={health.status} latencyMs={health.latencyMs} />
          </span>
        </span>
        {expanded && (
          <span style={styles.expandedText} aria-hidden="true">
            <span style={styles.expandedName}>{displayName}</span>
            <span style={styles.expandedServer}>{serverName}</span>
          </span>
        )}
      </button>

      {/* Dropdown */}
      {isOpen && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Account menu"
          style={{ ...styles.dropdown, ...menuPos }}
        >
          {/* Current user info */}
          <div style={styles.currentUser}>
            <span style={styles.currentUserName}>{displayName}</span>
            {activeUser?.isAdmin && (
              <span style={styles.adminBadge}>Admin</span>
            )}
          </div>
          <div style={styles.serverRow} data-testid="account-menu-server">
            <ServerHealthBadge status={health.status} latencyMs={health.latencyMs} />
            <span style={styles.serverRowName}>{serverName}</span>
            <span style={styles.serverRowHealth}>{healthText}</span>
          </div>

          {/* Home users list */}
          {isPlexHome && (
            <>
              <div style={styles.divider} />
              <div style={styles.sectionLabel}>Switch User</div>
              {homeUsers.map((user) => {
                const isActive = user.id === activeUser?.id;
                return (
                  <button
                    key={user.id}
                    onClick={() => handleUserClick(user)}
                    style={{
                      ...styles.userItem,
                      opacity: isSwitching ? 0.5 : 1,
                      cursor: isSwitching ? "wait" : "pointer",
                    }}
                    disabled={isSwitching}
                  >
                    {user.thumb ? (
                      <img
                        src={user.thumb}
                        alt=""
                        style={styles.userItemAvatar}
                      />
                    ) : (
                      <div style={styles.userItemAvatarFallback}>
                        {user.title.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <span style={styles.userItemName}>{user.title}</span>
                    {user.protected && !isActive && (
                      <svg
                        width={12}
                        height={12}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="var(--text-secondary)"
                        strokeWidth={2}
                        style={{ marginLeft: "auto", flexShrink: 0 }}
                      >
                        <rect
                          x={3}
                          y={11}
                          width={18}
                          height={11}
                          rx={2}
                          ry={2}
                        />
                        <path d="M7 11V7a5 5 0 0110 0v4" />
                      </svg>
                    )}
                    {isActive && (
                      <svg
                        width={14}
                        height={14}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="var(--accent)"
                        strokeWidth={3}
                        style={{ marginLeft: "auto", flexShrink: 0 }}
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </button>
                );
              })}
            </>
          )}

          {/* Actions */}
          <div style={styles.divider} />
          <button
            role="menuitem"
            onClick={() => {
              navigate("/history");
              setIsOpen(false);
            }}
            style={styles.menuAction}
          >
            Watch History
          </button>
          <button
            role="menuitem"
            onClick={() => {
              navigate("/settings");
              setIsOpen(false);
            }}
            style={styles.menuAction}
          >
            Settings
          </button>
          <button
            role="menuitem"
            onClick={() => {
              changeServer();
              setIsOpen(false);
            }}
            style={styles.menuAction}
          >
            Change Server
          </button>
          <button
            role="menuitem"
            onClick={() => {
              logout();
              setIsOpen(false);
            }}
            style={{ ...styles.menuAction, color: "var(--error)" }}
          >
            Sign Out
          </button>
        </div>
      )}

      {/* PIN entry modal */}
      {pinUser && (
        <PinEntryModal
          userName={pinUser.title}
          userThumb={pinUser.thumb}
          error={switchError}
          isLoading={isSwitching}
          onSubmit={handlePinSubmit}
          onCancel={handlePinCancel}
        />
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: "relative",
    display: "flex",
    alignItems: "center",
  },
  avatarButton: {
    paddingLeft: 11,
  },
  avatarWrap: {
    position: "relative",
    display: "inline-flex",
    flexShrink: 0,
  },
  avatarImg: {
    width: "30px",
    height: "30px",
    borderRadius: "50%",
    objectFit: "cover",
    display: "block",
  },
  avatarFallback: {
    width: "30px",
    height: "30px",
    borderRadius: "50%",
    background: "var(--accent-grad)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "var(--fs-caption)",
    fontWeight: 700,
    color: "var(--on-accent)",
  },
  healthDot: {
    position: "absolute",
    right: -2,
    bottom: -2,
    display: "flex",
    padding: 2,
    borderRadius: "50%",
    background: "var(--bg-0)",
  },
  expandedText: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    lineHeight: 1.25,
  },
  expandedName: {
    color: "var(--text-1)",
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  expandedServer: {
    color: "var(--text-3)",
    fontSize: "var(--fs-caption)",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  dropdown: {
    position: "fixed",
    background: "var(--bg-2)",
    border: "1px solid var(--border)",
    borderRadius: "var(--r-md)",
    padding: "4px 0",
    minWidth: "240px",
    boxShadow: "0 12px 32px rgb(0 0 0 / 0.5)",
    zIndex: 1200,
    animation: "popIn 0.12s ease-out",
  },
  serverRow: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    padding: "0 14px 10px",
    fontSize: "var(--fs-caption)",
    color: "var(--text-2)",
  },
  serverRowName: {
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  serverRowHealth: {
    marginLeft: "auto",
    color: "var(--text-3)",
    whiteSpace: "nowrap",
  },
  currentUser: {
    padding: "10px 14px",
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
  },
  currentUserName: {
    fontSize: "0.9rem",
    fontWeight: 600,
    color: "var(--text-primary)",
  },
  adminBadge: {
    fontSize: "0.65rem",
    fontWeight: 600,
    color: "var(--on-accent)",
    background: "var(--accent)",
    padding: "1px 6px",
    borderRadius: "4px",
  },
  divider: {
    height: "1px",
    background: "var(--border)",
    margin: "4px 0",
  },
  sectionLabel: {
    padding: "6px 14px 4px",
    fontSize: "0.7rem",
    fontWeight: 600,
    color: "var(--text-secondary)",
    textTransform: "uppercase" as const,
    letterSpacing: "0.05em",
  },
  userItem: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    width: "100%",
    padding: "6px 14px",
    background: "transparent",
    border: "none",
    color: "var(--text-primary)",
    fontSize: "0.85rem",
    textAlign: "left",
    cursor: "pointer",
  },
  userItemAvatar: {
    width: "24px",
    height: "24px",
    borderRadius: "50%",
    objectFit: "cover",
    flexShrink: 0,
  },
  userItemAvatarFallback: {
    width: "24px",
    height: "24px",
    borderRadius: "50%",
    background: "var(--bg-secondary)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "0.7rem",
    fontWeight: 600,
    flexShrink: 0,
  },
  userItemName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  menuAction: {
    display: "block",
    width: "100%",
    textAlign: "left",
    padding: "8px 14px",
    fontSize: "0.85rem",
    color: "var(--text-primary)",
    background: "transparent",
    border: "none",
    cursor: "pointer",
  },
};

export default UserSwitcher;
