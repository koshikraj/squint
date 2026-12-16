import { Component, type ReactNode } from "react";
import { Squint } from "../mascot/Squint";
import "./crash.css";

type Props = {
  children: ReactNode;
  /** Offered as a second button, e.g. to hide the fullscreen capture. */
  onClose?: () => void;
};

type State = { error: Error | null };

/**
 * Shows what broke instead of a blank window. Without it, a crash in the
 * capture would leave a fullscreen, empty window on top of everything.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("squint:", error);
    // Lets Esc close a fullscreen capture that broke.
    document.documentElement.dataset.crashed = "";
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash" role="alert">
        <Squint size={56} />
        <p className="crash-title">Something broke in Squint.</p>
        <p className="crash-detail">{error.message}</p>
        <div className="crash-actions">
          <button
            type="button"
            className="pill-button"
            data-tone="primary"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
          {this.props.onClose && (
            <button
              type="button"
              className="pill-button"
              data-tone="quiet"
              onClick={this.props.onClose}
            >
              Close
            </button>
          )}
        </div>
      </div>
    );
  }
}
