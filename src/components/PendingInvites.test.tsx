import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PendingInvites from "./PendingInvites";
const navigate = vi.fn();
const dismiss = vi.fn();
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
let noInvites = false;
vi.mock("../hooks/useInvites", () => ({ useInvites: () => ({ dismissInvite: dismiss, invites: noInvites ? [] : [{ sessionId: "AB12CD34", mediaRatingKey: "17", senderUsername: "QA host", mediaTitle: "QA Seasons", sentAt: Date.now(), relayUrl: "" }] }) }));
describe("pending invites", () => {
  it("shows a Watch Together pill with the invite count as a badge", () => {
    render(<PendingInvites />);
    const summary = screen.getByText("Watch Together").closest("summary")!;
    expect(summary).toHaveAccessibleName("Watch Together, 1 pending invite");
    expect(summary.querySelector(".pending-invites-badge")).toHaveTextContent("1");
    expect(summary.querySelector("svg")).toBeInTheDocument();
  });
  it("shows no badge when nothing is waiting but still opens the invite list", async () => {
    noInvites = true;
    render(<PendingInvites />);
    const summary = screen.getByText("Watch Together").closest("summary")!;
    expect(summary).toHaveAccessibleName("Watch Together");
    expect(summary.querySelector(".pending-invites-badge")).toBeNull();
    await userEvent.setup().click(summary);
    expect(screen.getByText("No pending invites.")).toBeVisible();
    expect(screen.getByLabelText("Paste invite link")).toBeVisible();
    noInvites = false;
  });
  it("joins a saved invite with its sender, title, and expiry visible", async () => {
    render(<PendingInvites />);
    const user = userEvent.setup();
    await user.click(screen.getByText("Watch Together"));
    expect(screen.getByText("QA host")).toBeInTheDocument();
    expect(screen.getByText("600 seconds left")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Join QA Seasons" }));
    expect(navigate).toHaveBeenCalledWith("/play/17?session=AB12CD34&relay=");
    expect(dismiss).toHaveBeenCalledWith("AB12CD34");
  });
  it("rejects foreign relay links before navigation, then joins a valid pasted link", async () => {
    navigate.mockClear();
    render(<PendingInvites />);
    const user = userEvent.setup();
    await user.click(screen.getByText("Watch Together"));
    const input = screen.getByLabelText("Paste invite link");
    await user.type(input, "prexu://join/AB12CD34?media=17&relay=wss://evil.test");
    await user.click(screen.getByRole("button", { name: "Join by link" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid invite link");
    expect(navigate).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, "prexu://join/AB12CD34?media=17");
    await user.click(screen.getByRole("button", { name: "Join by link" }));
    expect(navigate).toHaveBeenCalledWith("/play/17?session=AB12CD34");
  });
  it("closes on Escape from the input or the pill and returns focus to the pill", async () => {
    render(<PendingInvites />);
    const user = userEvent.setup();
    const summary = screen.getByText("Watch Together").closest("summary")!;
    const details = summary.closest("details")!;
    await user.click(summary);
    expect(details.open).toBe(true);
    await user.click(screen.getByLabelText("Paste invite link"));
    await user.keyboard("{Escape}");
    expect(details.open).toBe(false);
    expect(summary).toHaveFocus();
    await user.click(summary);
    expect(details.open).toBe(true);
    summary.focus(); // a real browser focuses the pill on click; jsdom does not
    await user.keyboard("{Escape}");
    expect(details.open).toBe(false);
    expect(summary).toHaveFocus();
  });
});
