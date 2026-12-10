import { CircleExclamationPoint, RefreshCw } from "lucide-react";
import "./cinema.css";

interface ErrorStateProps {
  message: string;
  onRetry?: () => void;
}

/** Shared error state (ER-03), A · Cinema style: error icon, message, Retry. */
function ErrorState({ message, onRetry }: ErrorStateProps) {
  return (
    <div className="state" role="alert" data-testid="error-state">
      <div className="state-icon state-icon--error" aria-hidden="true">
        <CircleExclamationPoint strokeWidth={2} />
      </div>
      <p className="state-text" style={{ color: "var(--text-1)" }}>{message}</p>
      {onRetry && (
        <div className="state-actions">
          <button type="button" onClick={onRetry} className="cin-btn cin-btn--secondary">
            <RefreshCw size={18} strokeWidth={2} aria-hidden="true" />
            Retry
          </button>
        </div>
      )}
    </div>
  );
}

export default ErrorState;
