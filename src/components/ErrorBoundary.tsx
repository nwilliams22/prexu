import { Component } from "react";
import type { ReactNode, ErrorInfo } from "react";
import { CircleExclamationPoint } from "lucide-react";
import { logger } from "../services/logger";
import "./cinema.css";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    void logger.error("error-boundary", "uncaught error in component tree", {
      name: error.name,
      message: error.message,
      stack: error.stack ?? "",
      componentStack: info.componentStack ?? "",
    });
  }

  handleReload = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="state state--boundary" role="alert">
          <div className="state-icon state-icon--error" aria-hidden="true">
            <CircleExclamationPoint strokeWidth={2} />
          </div>
          <h2 className="state-title">Something went wrong</h2>
          <p className="state-text">
            {this.state.error?.message || "An unexpected error occurred."}
          </p>
          <div className="state-actions">
            <button type="button" onClick={this.handleReload} className="cin-btn cin-btn--primary">
              Try Again
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
