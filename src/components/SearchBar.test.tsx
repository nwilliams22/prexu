import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";

vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ server: null, authToken: null, activeUser: null }),
}));

// Records the `isOpen` argument, which is what gates the suggestions request.
const suggestionCalls = vi.hoisted(() => [] as Array<{ query: string; isOpen: boolean }>);
vi.mock("../hooks/useSearchSuggestions", () => ({
  useSearchSuggestions: (query: string, isOpen: boolean) => {
    suggestionCalls.push({ query, isOpen });
    return {
      suggestions: isOpen
        ? [{ ratingKey: "17", title: "Prexu QA Seasons", type: "show", thumb: "" }]
        : [],
      isLoading: false,
    };
  },
}));

vi.mock("../services/storage", () => ({
  getRecentSearches: vi.fn(async () => ["Prexu QA Pattern"]),
  addRecentSearch: vi.fn(async () => []),
  removeRecentSearch: vi.fn(async () => []),
}));

import SearchBar from "./SearchBar";

// Helper: wrap in BrowserRouter for react-router hooks
function renderSearchBar() {
  return render(
    <BrowserRouter>
      <SearchBar />
    </BrowserRouter>
  );
}

describe("SearchBar", () => {
  it("renders a text input with placeholder", () => {
    renderSearchBar();
    expect(
      screen.getByPlaceholderText("Search movies, shows, episodes...")
    ).toBeInTheDocument();
  });

  it("allows typing in the input", async () => {
    const user = userEvent.setup();
    renderSearchBar();

    const input = screen.getByPlaceholderText("Search movies, shows, episodes...");
    await user.type(input, "inception");

    expect(input).toHaveValue("inception");
  });

  it("shows clear button when input has value", async () => {
    const user = userEvent.setup();
    renderSearchBar();

    const input = screen.getByPlaceholderText("Search movies, shows, episodes...");
    await user.type(input, "test");

    expect(screen.getByLabelText("Clear search")).toBeInTheDocument();
  });

  it("does not show clear button when input is empty", () => {
    renderSearchBar();
    expect(screen.queryByLabelText("Clear search")).not.toBeInTheDocument();
  });

  it("clears input when clear button is clicked", async () => {
    const user = userEvent.setup();
    renderSearchBar();

    const input = screen.getByPlaceholderText("Search movies, shows, episodes...");
    await user.type(input, "test");
    await user.click(screen.getByLabelText("Clear search"));

    expect(input).toHaveValue("");
  });

  it("Escape leaves search, keeps the text and closes the dropdown (BAD-706)", async () => {
    const user = userEvent.setup();
    renderSearchBar();

    const input = screen.getByPlaceholderText("Search movies, shows, episodes...");
    await user.type(input, "test");
    expect(input).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");

    expect(input).not.toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("test");
  });

  it("renders a magnifying glass SVG icon", () => {
    const { container } = renderSearchBar();
    expect(container.querySelector("svg")).toBeInTheDocument();
  });
});


describe("SearchBar pending navigation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });

  it.each(["pointer", "keyboard"])("keeps the selected detail route after %s selection", async (method) => {
    renderSearchBar();
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Seasons" } });
    await act(() => vi.advanceTimersByTimeAsync(250));
    if (method === "pointer") {
      fireEvent.click(screen.getByRole("option", { name: /Seasons.*Show/ }));
    } else {
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "Enter" });
    }
    expect(window.location.pathname).toBe("/item/17");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(window.location.pathname).toBe("/item/17");
  });

  it("keeps a clicked recent search instead of the pending typed query", async () => {
    renderSearchBar();
    const input = screen.getByRole("combobox");
    await act(async () => { fireEvent.focus(input); });
    fireEvent.change(input, { target: { value: "Prexu" } });
    fireEvent.click(screen.getByRole("option", { name: /QA Pattern/ }));
    expect(new URLSearchParams(window.location.search).get("q")).toBe("Prexu QA Pattern");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(new URLSearchParams(window.location.search).get("q")).toBe("Prexu QA Pattern");
  });

  it("the results page still follows the typed query automatically", async () => {
    window.history.replaceState(null, "", "/search?q=Prexu");
    renderSearchBar();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Seasons" } });
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(window.location.search).toBe("?q=Prexu");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(window.location.pathname + window.location.search).toBe("/search?q=Seasons");
  });
});

// BAD-726: the suggestions dropdown and the results page never show together.
describe("SearchBar on the results page vs elsewhere", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    suggestionCalls.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });

  it("results page: typing shows no dropdown and never enables the suggestions request", async () => {
    window.history.replaceState(null, "", "/search?q=Prexu");
    renderSearchBar();
    const input = screen.getByRole("combobox");
    await act(async () => { fireEvent.focus(input); });
    fireEvent.change(input, { target: { value: "Prexu QA" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await act(() => vi.advanceTimersByTimeAsync(500));

    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.queryByText(/Search all for/)).not.toBeInTheDocument();
    expect(suggestionCalls.length).toBeGreaterThan(0);
    expect(suggestionCalls.every((c) => !c.isOpen)).toBe(true);
    // The page itself updated to the new query.
    expect(new URLSearchParams(window.location.search).get("q")).toBe("Prexu QA");
  });

  it("other page: typing shows the dropdown without leaving; Enter opens results and closes it for good", async () => {
    window.history.replaceState(null, "", "/");
    renderSearchBar();
    const input = screen.getByRole("combobox");
    await act(async () => { fireEvent.focus(input); });
    fireEvent.change(input, { target: { value: "Seasons" } });
    await act(() => vi.advanceTimersByTimeAsync(500));

    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getByText(/Search all for/)).toBeInTheDocument();
    expect(suggestionCalls.some((c) => c.isOpen && c.query === "Seasons")).toBe(true);
    // Typing alone does not put the results page under the dropdown.
    expect(window.location.pathname).toBe("/");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(window.location.pathname + window.location.search).toBe("/search?q=Seasons");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    suggestionCalls.length = 0;
    fireEvent.change(input, { target: { value: "Seasons 2" } });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(suggestionCalls.every((c) => !c.isOpen)).toBe(true);
    expect(new URLSearchParams(window.location.search).get("q")).toBe("Seasons 2");
  });

  it("other page: \"Search all\" opens results and closes the dropdown", async () => {
    window.history.replaceState(null, "", "/");
    renderSearchBar();
    const input = screen.getByRole("combobox");
    await act(async () => { fireEvent.focus(input); });
    fireEvent.change(input, { target: { value: "Seasons" } });
    fireEvent.click(screen.getByText(/Search all for/));
    expect(window.location.pathname + window.location.search).toBe("/search?q=Seasons");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
