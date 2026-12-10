import { renderHook, waitFor } from "@testing-library/react";
import { usePlexPersonData } from "./usePlexPersonData";

const mockFindId = vi.fn();
const mockDetail = vi.fn();
const mockCredits = vi.fn();

vi.mock("../services/plex-people", () => ({
  findPlexPersonId: (...a: unknown[]) => mockFindId(...a),
  getPlexPersonDetail: (...a: unknown[]) => mockDetail(...a),
  getPlexPersonCredits: (...a: unknown[]) => mockCredits(...a),
  logPlexPersonFailure: vi.fn(),
}));

const PERSON = {
  id: "p1", name: "Some Actor", summary: "Bio", bornAt: null, diedAt: null,
  birthPlace: null, knownFor: "Acting", thumb: null,
};
const CREDIT = { id: "m1", title: "Film", type: "movie", year: 2020, role: "Lead", thumb: null, ratingCount: 1 };

describe("usePlexPersonData (BAD-712)", () => {
  beforeEach(() => {
    mockFindId.mockReset();
    mockDetail.mockReset();
    mockCredits.mockReset();
  });

  it("requests detail and credits together once the person id is known", async () => {
    mockFindId.mockResolvedValue("p1");
    let releaseDetail: (v: unknown) => void = () => {};
    mockDetail.mockReturnValue(new Promise((r) => { releaseDetail = r; }));
    mockCredits.mockResolvedValue([CREDIT]);

    const { result } = renderHook(() => usePlexPersonData("acct", "Some Actor"));

    // Credits land while the detail request is still open: not sequential.
    await waitFor(() => expect(result.current.credits).toHaveLength(1));
    expect(mockCredits).toHaveBeenCalledWith("acct", "p1");
    expect(result.current.isLoading).toBe(true);

    releaseDetail(PERSON);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.person?.summary).toBe("Bio");
  });

  it("finishes with nothing when Plex has no such person", async () => {
    mockFindId.mockResolvedValue(null);

    const { result } = renderHook(() => usePlexPersonData("acct", "Nobody"));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.person).toBeNull();
    expect(mockDetail).not.toHaveBeenCalled();
    expect(mockCredits).not.toHaveBeenCalled();
  });

  it("keeps the credits when only the detail request fails", async () => {
    mockFindId.mockResolvedValue("p1");
    mockDetail.mockRejectedValue(new Error("502"));
    mockCredits.mockResolvedValue([CREDIT]);

    const { result } = renderHook(() => usePlexPersonData("acct", "Some Actor"));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.credits).toHaveLength(1);
    expect(result.current.person).toBeNull();
  });
});
