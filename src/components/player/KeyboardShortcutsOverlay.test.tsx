import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import KeyboardShortcutsOverlay from "./KeyboardShortcutsOverlay";

it("lists the S skip-segment shortcut and the volume and gain limits", () => {
  render(<KeyboardShortcutsOverlay visible onClose={() => {}} />);
  expect(screen.getByText("Skip intro / credits (when shown)")).toBeTruthy();
  expect(screen.getByText("Volume up (to 200%)")).toBeTruthy();
  expect(screen.getByText("Decrease audio gain (to 25%)")).toBeTruthy();
  expect(screen.getByText("Increase audio gain (to 300%)")).toBeTruthy();
});
