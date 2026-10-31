import { AlertTriangle, Download, Home, RotateCw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from './common';

/** Every key the app keeps in localStorage starts with this. */
const PREFIX = 'al.';

/** Downloads everything the app has saved (progress, drafts, versions) as one JSON file. */
export function downloadSaveData() {
  const data: Record<string, unknown> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      const raw = localStorage.getItem(k);
      try {
        data[k] = raw === null ? null : JSON.parse(raw);
      } catch {
        data[k] = raw;
      }
    }
  } catch {
    /* storage unavailable: export what we have (nothing) */
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `architecture-lab-save-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Props {
  children: ReactNode;
  /** Changing this (e.g. navigating to another view) clears the error and re-renders the children. */
  resetKey: string;
  onHome: () => void;
}

/**
 * Catches render errors so one broken screen does not blank the whole app. React only supports
 * error boundaries as class components, hence the class.
 */
export class ErrorBoundary extends Component<Props, { error: Error | null; key: string }> {
  state = { error: null as Error | null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: { error: Error | null; key: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Architecture Lab crashed while rendering', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="mx-auto flex h-full max-w-xl flex-col items-center justify-center gap-3 px-6 text-center">
        <AlertTriangle className="text-amber-300" size={30} />
        <h1 className="text-xl font-semibold">This screen hit a bug</h1>
        <p className="text-[14px] text-ink-300">Your progress and designs are saved in this browser and are not affected. Go back home, or reload the page.</p>
        <pre className="max-w-full overflow-x-auto rounded-md bg-ink-900 px-3 py-2 text-left font-mono text-[11.5px] text-ink-400">{error.message}</pre>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="primary" onClick={() => (this.setState({ error: null }), this.props.onHome())}>
            <Home size={14} /> Home
          </Button>
          <Button onClick={() => window.location.reload()}>
            <RotateCw size={14} /> Reload
          </Button>
          <Button onClick={downloadSaveData} title="A JSON copy of everything this app saved in your browser">
            <Download size={14} /> Download my data
          </Button>
        </div>
      </div>
    );
  }
}
