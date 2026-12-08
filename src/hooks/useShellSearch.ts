/**
 * Shared "search is open" state for the shell (BAD-706).
 *
 * The floating SearchBar and the rail's Search entry live in different
 * subtrees (and the rail is memoized), so they share this tiny store instead
 * of lifting state into AppLayout. Search is "open" while the search field
 * has focus, whichever way it got there: the rail icon, Ctrl/Cmd+K, a click
 * or Tab. The rail shows its Search entry as active while it is open, and the
 * stage dims behind the field.
 */
import { useSyncExternalStore } from "react";

type Listener = () => void;

let open = false;
/** Element to give focus back to when search is dismissed with Escape. */
let returnFocusTo: HTMLElement | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l();
}

function subscribe(l: Listener) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Mark search open/closed. Called by SearchBar on focus and blur. */
export function setShellSearchOpen(next: boolean) {
  if (open === next) return;
  open = next;
  emit();
}

export function isShellSearchOpen() {
  return open;
}

/**
 * Remember where focus should go back to on Escape. The rail and the keyboard
 * shortcut record their origin before focusing the field; the field's own
 * focus handler records `relatedTarget` only if nothing is recorded yet.
 * Re-activating while search is already open keeps the original origin.
 */
export function rememberSearchOrigin(el: Element | null, onlyIfUnset = false) {
  if (open) return;
  if (onlyIfUnset && returnFocusTo) return;
  returnFocusTo = el instanceof HTMLElement && el !== document.body ? el : null;
}

/** Forget the recorded origin (search closed by clicking elsewhere). */
export function clearSearchOrigin() {
  returnFocusTo = null;
}

/** Take (and forget) the element focus should return to. */
export function takeSearchOrigin(): HTMLElement | null {
  const el = returnFocusTo;
  returnFocusTo = null;
  return el && el.isConnected ? el : null;
}

/** Whether search is open; re-renders on change. */
export function useShellSearchOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open, () => false);
}

/** Test helper: reset module state between tests. */
export function __resetShellSearchForTests() {
  open = false;
  returnFocusTo = null;
}
