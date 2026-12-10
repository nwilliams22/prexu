/**
 * Settings > Appearance > Visual effects (BAD-666, owner decision BAD-678).
 *
 * Auto (default) / Full / Reduced, with a switch underneath for each effect.
 * Any pick here is a manual choice: the store marks `userChose`, so neither
 * the hardware guess nor the choppiness monitor changes it afterwards.
 * Stored on this device only (not part of the Plex profile preferences).
 */
import { setEffectsLevel, setEffectSwitch, useVisualEffects } from "../../hooks/useVisualEffects";
import type { EffectSwitchName, EffectsLevel } from "../../services/visual-effects";
import { SettingsChoiceGroup, SettingsRow, SettingsSection } from "./SettingsPrimitives";

const SWITCHES: ReadonlyArray<{ name: EffectSwitchName; id: string; label: string; help: string }> = [
  { name: "animations", id: "fx-animations", label: "Animations", help: "Movement between screens and on hover. Off: simple fades." },
  { name: "blur", id: "fx-blur", label: "Blur and transparency", help: "Frosted glass on the player controls, menus and dialogs. Off: solid panels." },
  { name: "backdrops", id: "fx-backdrops", label: "Large moving backdrops", help: "Slideshows and slow zoom behind Home and details. Off: still pictures." },
];

function autoSummary(base: "full" | "reduced", choppy: boolean, osReduce: boolean, reasons: readonly string[]): string {
  const why: string[] = [];
  if (choppy) why.push("playback looked choppy on this computer");
  if (reasons.includes("software-rendering")) why.push("no graphics acceleration");
  if (reasons.includes("few-cores")) why.push("few processor cores");
  if (reasons.includes("low-memory")) why.push("low memory");
  const level = base === "full" ? "Full" : "Reduced";
  const motion = osReduce ? " Your system asks for reduced motion, so animations and moving backdrops are off." : "";
  return `Auto is using ${level}${why.length ? ` (${why.join(", ")})` : ""}.${motion}`;
}

export function VisualEffectsSettings() {
  const fx = useVisualEffects();
  const level = fx.stored.level;

  // The store logs each choice (ui:effects).
  const pickLevel = (value: string) => setEffectsLevel(value as EffectsLevel);
  const pickSwitch = (name: EffectSwitchName, on: boolean) => setEffectSwitch(name, on);

  return <SettingsSection id="visual-effects" title="Visual effects" description="Reduced keeps the same layout, artwork and controls; blur becomes solid panels, movement becomes simple fades and moving backdrops become still pictures. Saved on this device.">
    <div className="settings-row" id="fx-level-row">
      <div className="settings-row-copy">
        <SettingsChoiceGroup id="fx-level" legend="Effects level" aria-describedby="fx-level-help" value={level}
          options={[{ value: "auto", label: "Auto" }, { value: "full", label: "Full" }, { value: "reduced", label: "Reduced" }]}
          onChange={pickLevel} />
        <p className="settings-help" id="fx-level-help" aria-live="polite">
          {level === "auto"
            ? autoSummary(fx.base, fx.stored.autoReducedForChoppiness, fx.osReduceMotion, fx.guess?.reasons ?? [])
            : `${level === "full" ? "Full" : "Reduced"} is your choice; Auto will not change it.`}
        </p>
      </div>
    </div>
    {SWITCHES.map((s) => <SettingsRow key={s.name} id={s.id} label={s.label} help={s.help}>
      {(props) => <input {...props} type="checkbox" checked={fx.switches[s.name]} onChange={(e) => pickSwitch(s.name, e.target.checked)} />}
    </SettingsRow>)}
  </SettingsSection>;
}
