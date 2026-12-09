import { useState, useEffect, useRef, useCallback } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useBreakpoint, isMobile } from "../hooks/useBreakpoint";
import { useSearchSuggestions } from "../hooks/useSearchSuggestions";
import type { SearchSuggestion } from "../hooks/useSearchSuggestions";
import {
  getRecentSearches,
  addRecentSearch,
  removeRecentSearch,
} from "../services/storage";
import SearchDropdown, { DROPDOWN_ID, getDropdownItemCount } from "./SearchDropdown";
import {
  clearSearchOrigin,
  rememberSearchOrigin,
  setShellSearchOpen,
  takeSearchOrigin,
  useShellSearchOpen,
} from "../hooks/useShellSearch";

const DEBOUNCE_MS = 300;

function SearchBar() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [value, setValue] = useState(searchParams.get("q") ?? "");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [dropdownWanted, setDropdownWanted] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);

  // The results page is itself the live result of the query, so the quick
  // suggestions dropdown never opens there and its request never runs
  // (BAD-726). Everywhere else typing shows suggestions; Enter or
  // "Search all" opens the results page.
  const onResultsPage = useLocation().pathname === "/search";
  const isDropdownOpen = dropdownWanted && !onResultsPage;

  const { suggestions, isLoading } = useSearchSuggestions(value, isDropdownOpen);

  // Sync input when navigating away from search page
  useEffect(() => {
    const q = searchParams.get("q") ?? "";
    setValue(q);
  }, [searchParams]);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
      setShellSearchOpen(false);
      clearSearchOrigin();
    };
  }, []);

  // Ctrl/Cmd+K focuses search from anywhere in the shell (BAD-706). Skipped
  // while a modal dialog is up or the shell is hidden behind the player.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "k") return;
      const input = inputRef.current;
      if (!input) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (typeof input.checkVisibility === "function" &&
          !input.checkVisibility({ visibilityProperty: true } as CheckVisibilityOptions)) {
        return;
      }
      e.preventDefault();
      if (document.activeElement !== input) {
        rememberSearchOrigin(document.activeElement);
        input.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const loadRecents = useCallback(async () => {
    const recents = await getRecentSearches();
    setRecentSearches(recents);
  }, []);

  const closeDropdown = useCallback(() => {
    setDropdownWanted(false);
    setActiveIndex(-1);
  }, []);

  const navigateToSearch = useCallback(
    (q: string) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      closeDropdown();
      if (q.trim()) {
        navigate(`/search?q=${encodeURIComponent(q.trim())}`, { replace: true });
        addRecentSearch(q.trim()).then(setRecentSearches);
      }
    },
    [navigate, closeDropdown]
  );

  const navigateToItem = useCallback(
    (suggestion: SearchSuggestion) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      closeDropdown();
      const path =
        suggestion.type === "episode" || suggestion.type === "clip"
          ? `/item/${suggestion.ratingKey}`
          : `/item/${suggestion.ratingKey}`;
      navigate(path);
      addRecentSearch(suggestion.title).then(setRecentSearches);
    },
    [navigate, closeDropdown]
  );

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    rememberSearchOrigin(e.relatedTarget, true);
    setShellSearchOpen(true);
    setDropdownWanted(true);
    loadRecents();
  };

  const handleBlur = () => {
    blurTimeoutRef.current = setTimeout(() => {
      closeDropdown();
      setShellSearchOpen(false);
      clearSearchOrigin();
    }, 150);
  };

  // Escape leaves search: close the dropdown and give focus back to where
  // it came from (the rail entry, or whatever was focused before). The typed
  // text stays so re-opening search picks up where the user left off.
  const dismiss = () => {
    if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    closeDropdown();
    const origin = takeSearchOrigin();
    setShellSearchOpen(false);
    if (origin) origin.focus();
    else inputRef.current?.blur();
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const q = e.target.value;
    setValue(q);
    setActiveIndex(-1);
    setDropdownWanted(true);

    if (debounceRef.current) clearTimeout(debounceRef.current);

    // Only the results page follows the typed text live. Elsewhere the
    // dropdown is the preview, and navigating would put the results page
    // underneath it showing the same items twice.
    if (!onResultsPage) return;
    debounceRef.current = setTimeout(() => {
      if (q.trim()) {
        navigate(`/search?q=${encodeURIComponent(q.trim())}`, { replace: true });
      }
    }, DEBOUNCE_MS);
  };

  const handleClear = () => {
    setValue("");
    setActiveIndex(-1);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    inputRef.current?.focus();
    navigate("/", { replace: true });
  };

  const itemCount = getDropdownItemCount(recentSearches, suggestions, value);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
      return;
    }

    // With no dropdown on the results page, arrows keep their normal
    // caret behaviour and Enter just commits the query immediately.
    if (onResultsPage && (e.key === "ArrowDown" || e.key === "ArrowUp")) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isDropdownOpen) {
        setDropdownWanted(true);
        loadRecents();
      }
      setActiveIndex((prev) => (prev + 1) % itemCount);
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!isDropdownOpen) {
        setDropdownWanted(true);
        loadRecents();
      }
      setActiveIndex((prev) => (prev <= 0 ? itemCount - 1 : prev - 1));
      return;
    }

    if (e.key === "Enter") {
      if (debounceRef.current) clearTimeout(debounceRef.current);

      if (activeIndex >= 0 && isDropdownOpen) {
        e.preventDefault();
        // Determine what's at this index
        const trimmed = value.trim();
        const filteredRecents = trimmed
          ? recentSearches.filter((s) =>
              s.toLowerCase().includes(trimmed.toLowerCase())
            )
          : recentSearches;

        if (activeIndex < filteredRecents.length) {
          const recent = filteredRecents[activeIndex];
          if (recent) navigateToSearch(recent);
        } else if (activeIndex < filteredRecents.length + suggestions.length) {
          const suggestion = suggestions[activeIndex - filteredRecents.length];
          if (suggestion) navigateToItem(suggestion);
        } else {
          // "Search all" item
          navigateToSearch(trimmed);
        }
      } else {
        const q = value.trim();
        if (q) {
          navigateToSearch(q);
        }
      }
    }
  };

  const handleSelectRecent = (term: string) => {
    setValue(term);
    navigateToSearch(term);
  };

  const handleRemoveRecent = async (term: string) => {
    const updated = await removeRecentSearch(term);
    setRecentSearches(updated);
  };

  const handleSelectSuggestion = (suggestion: SearchSuggestion) => {
    navigateToItem(suggestion);
  };

  const handleSearchAll = (q: string) => {
    navigateToSearch(q);
  };

  const bp = useBreakpoint();
  const mobile = isMobile(bp);

  const activeOptionId =
    activeIndex >= 0 ? `search-option-${activeIndex}` : undefined;

  const searchOpen = useShellSearchOpen();

  return (
    <div
      role="search"
      className="shell-search shell-pill"
      data-shell-search
      data-active={searchOpen ? "true" : "false"}
      style={{
        ...styles.container,
        ...(mobile ? { width: "auto", flex: 1 } : {}),
      }}
    >
      {/* Magnifying glass icon */}
      <svg
        aria-hidden="true"
        style={styles.icon}
        width={18}
        height={18}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx={11} cy={11} r={8} />
        <line x1={21} y1={21} x2={16.65} y2={16.65} />
      </svg>

      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onFocus={handleFocus}
        onBlur={handleBlur}
        placeholder="Search movies, shows, episodes..."
        aria-label="Search movies, shows, episodes"
        role="combobox"
        aria-expanded={isDropdownOpen}
        aria-autocomplete="list"
        aria-controls={isDropdownOpen ? DROPDOWN_ID : undefined}
        aria-activedescendant={activeOptionId}
        className="shell-search-input"
        style={styles.input}
        spellCheck={false}
      />

      {/* Clear button */}
      {value && (
        <button
          type="button"
          onClick={handleClear}
          className="shell-search-clear"
          style={styles.clearButton}
          aria-label="Clear search"
        >
          <svg
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1={18} y1={6} x2={6} y2={18} />
            <line x1={6} y1={6} x2={18} y2={18} />
          </svg>
        </button>
      )}

      {/* Autocomplete dropdown */}
      {isDropdownOpen && (
        <SearchDropdown
          recentSearches={recentSearches}
          suggestions={suggestions}
          isLoading={isLoading}
          activeIndex={activeIndex}
          query={value}
          onSelectRecent={handleSelectRecent}
          onRemoveRecent={handleRemoveRecent}
          onSelectSuggestion={handleSelectSuggestion}
          onSearchAll={handleSearchAll}
        />
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    padding: "0 0.5rem 0 1rem",
    height: "44px",
    position: "relative",
  },
  icon: {
    flexShrink: 0,
  },
  input: {
    flex: 1,
    background: "transparent",
    border: "none",
    // The focus indicator is the whole pill (.shell-search[data-active]
    // in Rail.css): accent border, ring, solid surface (BAD-706).
    outline: "none",
    fontSize: "var(--fs-body)",
    padding: "0 0.5rem",
    minWidth: 0,
    height: "100%",
  },
  clearButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "transparent",
    padding: "2px",
    borderRadius: "4px",
    flexShrink: 0,
  },
};

export default SearchBar;
