import { createContext } from "react";

/**
 * Whether a PosterCard may use `content-visibility: auto` to skip painting
 * while off screen (default: yes).
 *
 * Virtualised grids turn it off (BAD-668). They already unmount off-screen
 * cards, and in WebKitGTK a freshly mounted card stays skipped (blank, and
 * 0px tall because there is no intrinsic size) until WebKit's asynchronous
 * relevance check runs. At deep scroll that left the viewport empty, or one
 * or two rows tall, while the DOM said the rows were there.
 */
export const PosterOffscreenPaintContext = createContext(true);
