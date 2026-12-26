import { Lock, LockOpen } from "lucide-react";
import { editStyles as styles } from "./styles";

interface LockButtonProps {
  label: string;
  locked: boolean;
  onToggle: () => void;
}

/** A locked field is left alone when Plex refreshes metadata. */
export default function LockButton({ label, locked, onToggle }: LockButtonProps) {
  const Icon = locked ? Lock : LockOpen;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={locked}
      aria-label={`Lock ${label}`}
      title={locked ? "Locked: Plex will not change this" : "Unlocked: a metadata refresh may change this"}
      style={{ ...styles.lock, ...(locked ? styles.lockOn : {}) }}
    >
      <Icon size={16} aria-hidden="true" />
    </button>
  );
}
