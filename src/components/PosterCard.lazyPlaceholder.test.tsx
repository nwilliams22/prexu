import { act, cleanup, fireEvent, render } from "@testing-library/react";
import PosterCard from "./PosterCard";
import { _resetSharedObserversForTesting } from "../hooks/useLazyImage";

afterEach(() => {
  cleanup();
  _resetSharedObserversForTesting();
  vi.unstubAllGlobals();
});

it("can disable entrance effects without losing image loading or hover actions", () => {
  const onPlay = vi.fn();
  const { container, getByRole, rerender } = render(
    <PosterCard title="Poster" imageUrl="/full.jpg" onPlay={onPlay} />,
  );
  const card = getByRole("button", { name: "Poster" });
  expect(card).toHaveClass("card-enter");
  rerender(<PosterCard title="Poster" imageUrl="/full.jpg" onPlay={onPlay} animateEntrance={false} />);
  expect(card).not.toHaveClass("card-enter");
  expect(card).toHaveClass("poster-card");
  expect(card.style.transform).toBe("");
  expect(card.style.willChange).toBe("");
  const image = container.querySelector("img")!;
  expect(image.style.transition).toBe("");
  fireEvent.load(image);
  expect(image.style.opacity).toBe("1");
  expect(container.querySelector(".shimmer")).toBeNull();
  const play = getByRole("button", { name: "Play", exact: true });
  expect(play.style.backdropFilter).toBe("");
  fireEvent.mouseEnter(card);
  expect(card.style.transform).toContain("scale(var(--card-hover-scale))");
  expect(play.style.opacity).toBe("1");
  fireEvent.click(play);
  expect(onPlay).toHaveBeenCalledOnce();
  fireEvent.mouseLeave(card);
  expect(card.style.transform).toBe("");
  expect(play.style.backdropFilter).toBe("");
});

it("runs no skeleton animation or image request until the card intersects", () => {
  _resetSharedObserversForTesting();
  let notify!: IntersectionObserverCallback;
  let target!: Element;
  const unobserve = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { notify = callback; }
    observe(element: Element) { target = element; }
    unobserve = unobserve;
    disconnect() {}
  });
  const { container } = render(
    <PosterCard title="Poster" imageUrl="/full.jpg" placeholderUrl="/blur.jpg" />,
  );
  // Off-screen cards get a static box, not an infinite `.shimmer` animation:
  // every off-screen card on Home kept one running forever (BAD-704).
  expect(container.querySelector(".shimmer")).toBeNull();
  expect(container.querySelectorAll("img")).toHaveLength(0);
  act(() => notify([{ target, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
  expect(unobserve).toHaveBeenCalledWith(target);
  expect(container.querySelector(".shimmer")).not.toBeNull();
  const placeholder = container.querySelector('img[src="/blur.jpg"]')!;
  const full = container.querySelector('img[src="/full.jpg"]')!;
  expect(placeholder).not.toBeNull();
  expect(full).not.toBeNull();
  fireEvent.load(placeholder);
  expect(container.querySelector(".shimmer")).toBeNull();
  fireEvent.load(full);
  expect(container.querySelector('img[src="/blur.jpg"]')).toBeNull();
});
