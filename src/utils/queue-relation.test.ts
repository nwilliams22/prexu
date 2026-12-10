import { describe, it, expect } from "vitest";
import { activeQueueFor, queueRelation, remainingIn } from "./queue-relation";
import type { PlaybackQueue, QueueItem } from "../types/queue";

const item = (ratingKey: string, type: "movie" | "episode" = "movie"): QueueItem => ({
  ratingKey, title: ratingKey, subtitle: "", thumb: "/t", duration: 1, type,
});

describe("queueRelation (BAD-718)", () => {
  it("is current when the queue's current entry is the playing item", () => {
    const q: PlaybackQueue = { items: [item("e1", "episode"), item("e2", "episode")], currentIndex: 0, source: "auto-episodes" };
    expect(queueRelation(q, "e1")).toBe("current");
  });

  it("is detached for an episode queue while a movie plays", () => {
    const q: PlaybackQueue = { items: [item("e1", "episode"), item("e2", "episode")], currentIndex: 0, source: "auto-episodes" };
    expect(queueRelation(q, "movie")).toBe("detached");
    expect(activeQueueFor(q, "movie")).toEqual({ items: [], currentIndex: -1 });
  });

  it("is detached for a source-less queue from an older build", () => {
    expect(queueRelation({ items: [item("e1", "episode")], currentIndex: 0 }, "movie")).toBe("detached");
    expect(queueRelation({ items: [item("e1", "episode")], currentIndex: -1 }, "movie")).toBe("detached");
  });

  it("is detached for a user-built queue whose current entry is another item", () => {
    const q: PlaybackQueue = { items: [item("a"), item("b")], currentIndex: 0, source: "user-built" };
    expect(queueRelation(q, "movie")).toBe("detached");
  });

  it("is pending for items the user queued with no current entry", () => {
    const q: PlaybackQueue = { items: [item("a")], currentIndex: -1, source: "user-built" };
    expect(queueRelation(q, "movie")).toBe("pending");
    expect(activeQueueFor(q, "movie")).toBe(q);
    expect(remainingIn(q)).toBe(1);
  });

  it("counts the items after the current one", () => {
    expect(remainingIn({ items: [item("a"), item("b"), item("c")], currentIndex: 0 })).toBe(2);
    expect(remainingIn({ items: [], currentIndex: -1 })).toBe(0);
  });
});
