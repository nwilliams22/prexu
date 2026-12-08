import type { ReactNode } from "react";
import "./cinema.css";

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  subtitle?: string;
  action?: { label: string; onClick: () => void };
}

/** Shared empty state (ER-04), A · Cinema style: icon tile, title, text, action. */
function EmptyState({ icon, title, subtitle, action }: EmptyStateProps) {
  return (
    <div className="state" data-testid="empty-state">
      <div className="state-icon" aria-hidden="true">{icon}</div>
      <h3 className="state-title">{title}</h3>
      {subtitle && <p className="state-text">{subtitle}</p>}
      {action && (
        <div className="state-actions">
          <button type="button" onClick={action.onClick} className="cin-btn cin-btn--primary">
            {action.label}
          </button>
        </div>
      )}
    </div>
  );
}

export default EmptyState;
