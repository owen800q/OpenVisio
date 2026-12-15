/**
 * Keeps an unexpected error from leaving a blank page. Instead the person
 * sees what happened and can try again, which draws the app afresh from the
 * drawing as it is now (a shared drawing may already have been repaired by
 * the next change), or reload the page.
 */
import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";

interface State {
  error: Error | null;
  attempt: number;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("OpenVisio stopped with an error", error, info.componentStack);
  }

  override render(): ReactNode {
    const { error, attempt } = this.state;
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    return (
      <div className="dim" style={{ position: "fixed" }}>
        <div className="dialog" role="alertdialog" aria-label="Something went wrong">
          <h3>Something went wrong</h3>
          <p>OpenVisio ran into an error and could not show the drawing. A shared drawing is still kept on the server, and a drawing of your own is kept in this browser.</p>
          <p style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--muted)", wordBreak: "break-word" }}>{error.message}</p>
          <div className="dfoot">
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              Reload page
            </button>
            <button type="button" className="btn primary" onClick={() => this.setState({ error: null, attempt: attempt + 1 })}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
}
