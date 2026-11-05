import { cn } from "@/lib/utils";
import { downloadJson } from "@/lib/capture";
import { repository } from "@/lib/memory";
import { AlertTriangle, ChevronDown, Download, RotateCcw } from "lucide-react";
import { Component, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  exportFailed: boolean;
}

/**
 * The last thing a user sees when the dashboard throws, which makes it the
 * place where two decisions matter more than they look.
 *
 * It used to print the raw stack trace as the entire body of the screen, and
 * offer one button: reload. A crash caused by a record the library cannot
 * render reliably recurs on reload, so that button was an invitation to loop
 * through the same failure while the actual data sat behind a screen that would
 * not open. The stack is still here, because it is what makes a bug report
 * useful, but it is folded away: it is diagnostics, not a message to a person.
 *
 * The export is the part that matters. Everything Recall holds is local, so a
 * dashboard that will not load is, from where the user stands, their library
 * being gone. This reads straight from IndexedDB and never touches the
 * component tree that just failed, so it works precisely when it is needed.
 */
class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, exportFailed: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, exportFailed: false };
  }

  private exportEverything = async () => {
    try {
      downloadJson("recall-emergency-export.json", await repository.exportSnapshot());
      this.setState({ exportFailed: false });
    } catch (error) {
      console.error("[Recall] Emergency export failed:", error);
      this.setState({ exportFailed: true });
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-background p-8">
          <div className="flex w-full max-w-xl flex-col items-center">
            <AlertTriangle size={40} className="mb-5 flex-shrink-0 text-destructive" />

            <h2 className="mb-2 text-xl">Recall could not open your library.</h2>
            <p className="mb-6 text-center text-sm text-muted-foreground">
              Nothing has been deleted — everything you saved is still on this device. Take a backup first,
              then reload; if the reload lands here again, that backup is what makes the problem fixable.
            </p>

            <div className="mb-6 flex flex-wrap items-center justify-center gap-3">
              <button
                onClick={this.exportEverything}
                className={cn(
                  "flex items-center gap-2 rounded-lg px-4 py-2",
                  "bg-primary text-primary-foreground",
                  "cursor-pointer hover:opacity-90",
                )}
              >
                <Download size={16} />
                Export a backup
              </button>

              <button
                onClick={() => window.location.reload()}
                className={cn(
                  "flex items-center gap-2 rounded-lg border px-4 py-2",
                  "cursor-pointer hover:bg-muted",
                )}
              >
                <RotateCcw size={16} />
                Reload
              </button>
            </div>

            {this.state.exportFailed && (
              <p className="mb-6 text-center text-sm text-destructive">
                The export failed too. The details below are worth including in a bug report.
              </p>
            )}

            <details className="w-full rounded bg-muted">
              <summary className="flex cursor-pointer items-center gap-1.5 p-3 text-sm text-muted-foreground">
                <ChevronDown size={14} />
                Technical details
              </summary>
              <pre className="max-h-64 overflow-auto px-3 pb-3 text-xs whitespace-break-spaces text-muted-foreground">
                {this.state.error?.stack ?? this.state.error?.message ?? "No details were recorded."}
              </pre>
            </details>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
