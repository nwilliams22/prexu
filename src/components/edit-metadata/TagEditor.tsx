import { useState } from "react";
import { X } from "lucide-react";
import LockButton from "./LockButton";
import { editStyles as styles } from "./styles";

interface TagEditorProps {
  label: string;
  tags: readonly string[];
  locked: boolean;
  onChange: (tags: string[]) => void;
  onToggleLock: () => void;
}

export default function TagEditor({ label, tags, locked, onChange, onToggleLock }: TagEditorProps) {
  const [text, setText] = useState("");

  const add = () => {
    const tag = text.trim();
    setText("");
    if (tag && !tags.some((t) => t.toLowerCase() === tag.toLowerCase())) onChange([...tags, tag]);
  };

  return (
    <div style={styles.field}>
      <span style={styles.label}>{label}</span>
      <div style={styles.row}>
        <LockButton label={label} locked={locked} onToggle={onToggleLock} />
        <div style={styles.tagBox}>
          {tags.map((tag) => (
            <span key={tag} style={styles.tag}>
              {tag}
              <button
                type="button"
                aria-label={`Remove ${tag} from ${label}`}
                onClick={() => onChange(tags.filter((t) => t !== tag))}
                style={styles.tagRemove}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </span>
          ))}
          <input
            type="text"
            aria-label={`Add to ${label}`}
            placeholder="Type and press Enter"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // An IME uses Enter to accept a suggestion, not to finish a tag.
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              add();
            }}
            // Clicking Save must not lose a tag that was typed but not entered.
            onBlur={add}
            style={styles.tagInput}
          />
        </div>
      </div>
    </div>
  );
}
