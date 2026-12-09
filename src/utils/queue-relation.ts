import type { PlaybackQueue } from "../types/queue";

/**
 * How the saved playback queue relates to the item that is playing now.
 *
 *  - "current":  the queue's current entry is the playing item. Up Next,
 *                Next/Previous and PostPlay all follow the queue.
 *  - "pending":  a user-built queue with no current entry yet (items the
 *                user added while something outside the queue was playing).
 *                The playing item is not in it; Up Next is the whole queue
 *                and Next starts it.
 *  - "detached": the queue belongs to something else (a leftover episode
 *                queue, or an older Play All that the playing item is not
 *                part of). It must not drive Up Next, Next/Previous or
 *                PostPlay, and must not show a "now playing" row (BAD-718).
 */
export type QueueRelation = "current" | "pending" | "detached";

export function queueRelation(
  queue: PlaybackQueue,
  playingRatingKey: string | undefined,
): QueueRelation {
  if (
    playingRatingKey &&
    queue.currentIndex >= 0 &&
    queue.items[queue.currentIndex]?.ratingKey === playingRatingKey
  ) {
    return "current";
  }
  if (
    queue.source === "user-built" &&
    queue.currentIndex < 0 &&
    queue.items.length > 0
  ) {
    return "pending";
  }
  return "detached";
}

const EMPTY: PlaybackQueue = { items: [], currentIndex: -1 };

/**
 * The queue as the player should use it for the playing item: the real
 * queue when it is "current" or "pending", an empty queue when it is
 * "detached". The saved queue itself is not changed.
 */
export function activeQueueFor(
  queue: PlaybackQueue,
  playingRatingKey: string | undefined,
): PlaybackQueue {
  return queueRelation(queue, playingRatingKey) === "detached" ? EMPTY : queue;
}

/** Number of queue items after the current one (all of them when pending). */
export function remainingIn(queue: PlaybackQueue): number {
  return queue.currentIndex >= 0
    ? Math.max(0, queue.items.length - queue.currentIndex - 1)
    : queue.items.length;
}
