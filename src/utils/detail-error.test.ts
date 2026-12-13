import { describe, it, expect } from "vitest";
import { PlexApiError } from "../services/plex-library/base";
import {
  detailLoadErrorMessage,
  DETAIL_MISSING_MESSAGE,
  DETAIL_LOAD_FAILED_MESSAGE,
} from "./detail-error";

describe("detailLoadErrorMessage", () => {
  it("maps a Plex 404 to plain copy instead of the raw API text", () => {
    const err = new PlexApiError(404, "Not Found");
    expect(err.message).toBe("Plex API error: 404 Not Found");
    expect(detailLoadErrorMessage(err)).toBe(DETAIL_MISSING_MESSAGE);
    expect(DETAIL_MISSING_MESSAGE).toBe("This item is no longer on the server.");
  });

  it("maps an empty metadata response to the same missing-item copy", () => {
    expect(
      detailLoadErrorMessage(new Error("No metadata found for ratingKey 999999999")),
    ).toBe(DETAIL_MISSING_MESSAGE);
  });

  it("leaves other failures alone", () => {
    expect(detailLoadErrorMessage(new PlexApiError(500, "Internal Server Error"))).toBe(
      "Plex API error: 500 Internal Server Error",
    );
    expect(detailLoadErrorMessage(new Error("boom"))).toBe("boom");
  });

  it("falls back to generic copy for non-Error values", () => {
    expect(detailLoadErrorMessage("nope")).toBe(DETAIL_LOAD_FAILED_MESSAGE);
    expect(detailLoadErrorMessage(undefined)).toBe(DETAIL_LOAD_FAILED_MESSAGE);
  });
});
