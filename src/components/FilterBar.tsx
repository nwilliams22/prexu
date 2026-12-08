import { useBreakpoint, isTabletOrBelow } from "../hooks/useBreakpoint";
import type { LibraryFilters, FilterOption, SortOption } from "../types/library";

const SORT_OPTIONS: SortOption[] = [
  { label: "Title", value: "titleSort:asc" },
  { label: "Date Added", value: "addedAt:desc" },
  { label: "Rating", value: "rating:desc" },
  { label: "Year", value: "year:desc" },
  { label: "Release Date", value: "originallyAvailableAt:desc" },
];

interface FilterBarProps {
  filters: LibraryFilters;
  onFiltersChange: (filters: LibraryFilters) => void;
  genres: FilterOption[];
  years: FilterOption[];
  contentRatings: FilterOption[];
  resolutions: FilterOption[];
  isLoading: boolean;
  /** Hide content rating filter (e.g. when parental controls are active) */
  hideContentRating?: boolean;
  /** Current sort value */
  currentSort: string;
  onSortChange: (sort: string) => void;
}

function FilterBar({
  filters,
  onFiltersChange,
  genres,
  years,
  contentRatings,
  resolutions,
  isLoading,
  hideContentRating,
  currentSort,
  onSortChange,
}: FilterBarProps) {
  const bp = useBreakpoint();
  const touchMode = isTabletOrBelow(bp);
  const touchPadding = touchMode ? { padding: "0.6rem 0.75rem" } : {};

  // Shared style for every select in the bar (genre, year from/to, rating,
  // resolution, sort). Built once so the touch-mode `padding` shorthand can't
  // clobber the right-hand room reserved for the custom chevron.
  const selectStyle: React.CSSProperties = {
    ...styles.select,
    ...touchPadding,
    paddingRight: "1.9rem",
  };

  const hasActiveFilters =
    !!filters.genre ||
    !!filters.yearMin ||
    !!filters.yearMax ||
    (!hideContentRating && !!filters.contentRating) ||
    !!filters.resolution ||
    !!filters.unwatched;

  const updateFilter = (key: keyof LibraryFilters, value: string | boolean) => {
    const next = { ...filters };
    if (value === "" || value === false) {
      delete next[key];
    } else {
      (next as Record<string, string | boolean>)[key] = value;
    }
    onFiltersChange(next);
  };

  /**
   * Year-from select handler (prexu-nhgu). Picking a 'from' year while 'to'
   * is unset auto-fills 'to' with the same year, because the common intent
   * is an EXACT year — the chip collapses to just "1985". Widening to a
   * range is then an explicit second step on the 'to' select, and setting
   * 'to' back to "Any" clears only the upper bound for the old open-ended
   * "1985+" behavior. When 'to' already has a value it is left alone (the
   * user is editing an existing range's lower bound).
   *
   * If the user picks a from year that is greater than the existing 'to' year,
   * set 'to' equal to the new 'from' year to prevent inverted ranges (prexu-w7va).
   */
  const handleYearFromChange = (value: string) => {
    const next = { ...filters };
    if (value === "") {
      delete next.yearMin;
    } else {
      next.yearMin = value;
      if (!filters.yearMax) {
        next.yearMax = value;
      } else if (filters.yearMax && value > filters.yearMax) {
        // Prevent inverted range: if new from > existing to, set to = from
        next.yearMax = value;
      }
    }
    onFiltersChange(next);
  };

  /**
   * Year-to select handler. If the user picks a 'to' year that is less than
   * the existing 'from' year, set 'from' equal to the new 'to' year to prevent
   * inverted ranges (prexu-w7va).
   */
  const handleYearToChange = (value: string) => {
    const next = { ...filters };
    if (value === "") {
      delete next.yearMax;
    } else {
      next.yearMax = value;
      if (filters.yearMin && value < filters.yearMin) {
        // Prevent inverted range: if new to < existing from, set from = to
        next.yearMin = value;
      }
    }
    onFiltersChange(next);
  };

  const clearYearRange = () => {
    const next = { ...filters };
    delete next.yearMin;
    delete next.yearMax;
    onFiltersChange(next);
  };

  const clearAll = () => onFiltersChange({});

  /**
   * Get year options for the 'from' select: all years <= yearMax (if set).
   * Always includes empty string for "Any" option.
   */
  const getYearFromOptions = (): FilterOption[] => {
    if (!filters.yearMax) {
      return years;
    }
    return years.filter((y) => y.key <= filters.yearMax!);
  };

  /**
   * Get year options for the 'to' select: all years >= yearMin (if set).
   * Always includes empty string for "Any" option.
   */
  const getYearToOptions = (): FilterOption[] => {
    if (!filters.yearMin) {
      return years;
    }
    return years.filter((y) => y.key >= filters.yearMin!);
  };

  // Find display titles for active filter chips
  const activeChips: { label: string; onRemove: () => void }[] = [];
  if (filters.genre) {
    const match = genres.find((g) => g.key === filters.genre);
    activeChips.push({
      label: match?.title ?? filters.genre,
      onRemove: () => updateFilter("genre", ""),
    });
  }
  if (filters.yearMin || filters.yearMax) {
    const fromMatch = years.find((y) => y.key === filters.yearMin);
    const toMatch = years.find((y) => y.key === filters.yearMax);
    const fromLabel = fromMatch?.title ?? filters.yearMin;
    const toLabel = toMatch?.title ?? filters.yearMax;
    let label: string;
    if (filters.yearMin && filters.yearMax) {
      label = filters.yearMin === filters.yearMax ? fromLabel! : `${fromLabel}–${toLabel}`;
    } else if (filters.yearMin) {
      label = `${fromLabel}+`;
    } else {
      label = `–${toLabel}`;
    }
    activeChips.push({
      label,
      onRemove: clearYearRange,
    });
  }
  if (filters.contentRating && !hideContentRating) {
    const match = contentRatings.find((c) => c.key === filters.contentRating);
    activeChips.push({
      label: match?.title ?? filters.contentRating,
      onRemove: () => updateFilter("contentRating", ""),
    });
  }
  if (filters.resolution) {
    const match = resolutions.find((r) => r.key === filters.resolution);
    activeChips.push({
      label: match?.title ?? filters.resolution,
      onRemove: () => updateFilter("resolution", ""),
    });
  }
  if (filters.unwatched) {
    activeChips.push({
      label: "Unwatched",
      onRemove: () => updateFilter("unwatched", false),
    });
  }

  const disabledStyle = isLoading ? { opacity: 0.5, pointerEvents: "none" as const } : {};

  return (
    <div style={styles.wrapper}>
      {/* Filter controls row */}
      <div style={{ ...styles.controls, ...disabledStyle }}>
        <select
          aria-label="Genre filter"
          value={filters.genre ?? ""}
          onChange={(e) => updateFilter("genre", e.target.value)}
          style={selectStyle}
          disabled={isLoading}
        >
          <option value="">All Genres</option>
          {genres.map((g) => (
            <option key={g.key} value={g.key}>
              {g.title}
            </option>
          ))}
        </select>

        <div style={styles.yearRangeGroup}>
          <select
            aria-label="Year from"
            value={filters.yearMin ?? ""}
            onChange={(e) => handleYearFromChange(e.target.value)}
            style={selectStyle}
            disabled={isLoading}
          >
            <option value="">Year (from)</option>
            {getYearFromOptions().map((y) => (
              <option key={y.key} value={y.key}>
                {y.title}
              </option>
            ))}
          </select>
          <span aria-hidden="true" style={styles.yearRangeSeparator}>
            &ndash;
          </span>
          <select
            aria-label="Year to"
            value={filters.yearMax ?? ""}
            onChange={(e) => handleYearToChange(e.target.value)}
            style={selectStyle}
            disabled={isLoading}
          >
            <option value="">Year (to)</option>
            {getYearToOptions().map((y) => (
              <option key={y.key} value={y.key}>
                {y.title}
              </option>
            ))}
          </select>
        </div>

        {!hideContentRating && (
          <select
            aria-label="Rating filter"
            value={filters.contentRating ?? ""}
            onChange={(e) => updateFilter("contentRating", e.target.value)}
            style={selectStyle}
            disabled={isLoading}
          >
            <option value="">All Ratings</option>
            {contentRatings.map((cr) => (
              <option key={cr.key} value={cr.key}>
                {cr.title}
              </option>
            ))}
          </select>
        )}

        {(resolutions.length > 0 || isLoading) && (
          <select
            aria-label="Resolution filter"
            value={filters.resolution ?? ""}
            onChange={(e) => updateFilter("resolution", e.target.value)}
            style={selectStyle}
            disabled={isLoading}
          >
            <option value="">All Qualities</option>
            {resolutions.map((r) => (
              <option key={r.key} value={r.key}>
                {r.title}
              </option>
            ))}
          </select>
        )}

        <button
          onClick={() => updateFilter("unwatched", !filters.unwatched)}
          aria-pressed={!!filters.unwatched}
          style={{
            ...styles.toggleButton,
            ...touchPadding,
            ...(filters.unwatched ? styles.toggleActive : {}),
          }}
          disabled={isLoading}
        >
          Unwatched
        </button>

        {hasActiveFilters && (
          <button onClick={clearAll} style={styles.clearButton}>
            Clear Filters
          </button>
        )}

        {/* Sort control — inline with filters */}
        <div style={styles.sortGroup}>
          <select
            aria-label="Sort by"
            value={currentSort}
            onChange={(e) => onSortChange(e.target.value)}
            style={selectStyle}
            disabled={isLoading}
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                Sort: {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Active filter chips */}
      {activeChips.length > 0 && (
        <div style={styles.chips}>
          {activeChips.map((chip) => (
            <span key={chip.label} style={styles.chip}>
              {chip.label}
              <button
                onClick={chip.onRemove}
                style={styles.chipRemove}
                aria-label={`Remove ${chip.label} filter`}
              >
                <svg
                  width={10}
                  height={10}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1={18} y1={6} x2={6} y2={18} />
                  <line x1={6} y1={6} x2={18} y2={18} />
                </svg>
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrapper: {
    marginBottom: "1rem",
    display: "flex",
    flexDirection: "column",
    gap: "0.5rem",
  },
  controls: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    flexWrap: "wrap",
  },
  select: {
    // Native menulist rendering isn't consistently overridable across
    // WebViews — WebKitGTK (Linux) paints the platform's LIGHT GTK control
    // regardless of author background/color, unreadable on the dark UI
    // (prexu-1ua0). Opt out of native appearance entirely and paint the
    // control explicitly with the app's theme tokens. The dropdown arrow
    // disappears with `appearance: none`, so it's re-added as an inline SVG
    // chevron (#98a—mid-gray—legible on both theme backgrounds). The popup
    // list itself is themed via root `color-scheme` + the global
    // `select option` rule in styles.css. Focus ring comes from the global
    // `:focus-visible` rule.
    appearance: "none",
    WebkitAppearance: "none",
    MozAppearance: "none",
    backgroundColor: "var(--bg-card)",
    backgroundImage:
      "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23989eb0' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
    backgroundRepeat: "no-repeat",
    backgroundPosition: "right 0.6rem center",
    color: "var(--text-primary)",
    border: "1px solid var(--border)",
    borderRadius: "8px",
    padding: "0.4rem 1.9rem 0.4rem 0.6rem",
    fontSize: "0.85rem",
    cursor: "pointer",
  },
  yearRangeGroup: {
    display: "flex",
    alignItems: "center",
    gap: "0.3rem",
  },
  yearRangeSeparator: {
    color: "var(--text-secondary)",
    fontSize: "0.85rem",
  },
  toggleButton: {
    background: "transparent",
    color: "var(--text-secondary)",
    border: "1px solid var(--border)",
    borderRadius: "8px",
    padding: "0.4rem 0.75rem",
    fontSize: "0.85rem",
    cursor: "pointer",
    fontWeight: 500,
  },
  toggleActive: {
    background: "var(--accent)",
    color: "var(--on-accent)",
    borderColor: "var(--accent)",
    fontWeight: 600,
  },
  clearButton: {
    background: "transparent",
    color: "var(--text-secondary)",
    border: "none",
    padding: "0.4rem 0.5rem",
    fontSize: "0.8rem",
    cursor: "pointer",
    textDecoration: "underline",
  },
  sortGroup: {
    marginLeft: "auto",
  },
  chips: {
    display: "flex",
    gap: "0.4rem",
    flexWrap: "wrap",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.35rem",
    background: "var(--bg-card)",
    color: "var(--text-primary)",
    border: "1px solid var(--border)",
    borderRadius: "12px",
    padding: "0.2rem 0.6rem",
    fontSize: "0.8rem",
  },
  chipRemove: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "transparent",
    color: "var(--text-secondary)",
    border: "none",
    padding: "1px",
    cursor: "pointer",
    borderRadius: "50%",
  },
};

export default FilterBar;
