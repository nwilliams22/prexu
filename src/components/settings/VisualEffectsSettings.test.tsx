import { render, screen, fireEvent } from "@testing-library/react";
import { VisualEffectsSettings } from "./VisualEffectsSettings";
import { getVisualEffectsState, resetVisualEffectsForTests, setAutoGuess } from "../../hooks/useVisualEffects";
import { loadStoredEffects } from "../../services/visual-effects";

describe("VisualEffectsSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    resetVisualEffectsForTests();
  });

  it("defaults to Auto and explains what Auto resolved to", () => {
    setAutoGuess({ level: "reduced", reasons: ["software-rendering"] });
    render(<VisualEffectsSettings />);
    expect(screen.getByRole("radio", { name: "Auto" })).toBeChecked();
    expect(screen.getByText(/Auto is using Reduced \(no graphics acceleration\)/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Blur and transparency" })).not.toBeChecked();
  });

  it("a level pick is a stored manual choice that sets every switch", () => {
    render(<VisualEffectsSettings />);
    fireEvent.click(screen.getByRole("radio", { name: "Reduced" }));
    expect(loadStoredEffects()).toMatchObject({ level: "reduced", userChose: true });
    for (const name of ["Animations", "Blur and transparency", "Large moving backdrops"]) {
      expect(screen.getByRole("checkbox", { name })).not.toBeChecked();
    }
    expect(screen.getByText(/Reduced is your choice; Auto will not change it/)).toBeInTheDocument();
    expect(document.documentElement.dataset.fxBlur).toBe("off");
  });

  it("a switch overrides one effect on top of the level", () => {
    render(<VisualEffectsSettings />);
    fireEvent.click(screen.getByRole("radio", { name: "Full" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Blur and transparency" }));
    const fx = getVisualEffectsState();
    expect(fx.switches).toEqual({ animations: true, blur: false, backdrops: true });
    expect(fx.stored.userChose).toBe(true);
  });
});
