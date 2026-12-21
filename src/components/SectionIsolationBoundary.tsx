import React from 'react';
import { RefreshCw } from 'lucide-react';
import { isChunkLoadError, triggerGuardedChunkReload } from '../utils/lazyWithRetry';

interface SectionIsolationBoundaryProps {
  sectionName: string;
  children: React.ReactNode;
}

interface SectionIsolationBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isChunkError: boolean;
  autoHealCount: number;
  recovering: boolean;
}

/**
 * Isolates a single tab/section so any unexpected runtime error stays strictly
 * contained within that tab and auto-heals once on transient render glitches.
 */
export class SectionIsolationBoundary extends React.Component<
  SectionIsolationBoundaryProps,
  SectionIsolationBoundaryState
> {
  private autoHealTimer: number | null = null;
  private clearCounterTimer: number | null = null;

  constructor(props: SectionIsolationBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      isChunkError: false,
      autoHealCount: 0,
      recovering: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<SectionIsolationBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Section reload needed.',
      isChunkError: isChunkLoadError(error),
    };
  }

  override componentDidCatch(error: Error) {
    if (isChunkLoadError(error)) {
      if (triggerGuardedChunkReload()) {
        this.setState({ recovering: true });
        return;
      }
      return;
    }

    if (this.state.autoHealCount < 1) {
      this.setState({ recovering: true });
      this.autoHealTimer = window.setTimeout(() => {
        this.setState((prev) => ({
          hasError: false,
          errorMessage: '',
          isChunkError: false,
          recovering: false,
          autoHealCount: prev.autoHealCount + 1,
        }));
        // Reset auto-heal counter if the section stays healthy for 30s
        if (this.clearCounterTimer !== null) window.clearTimeout(this.clearCounterTimer);
        this.clearCounterTimer = window.setTimeout(() => {
          this.setState((prev) => (prev.hasError ? prev : { ...prev, autoHealCount: 0 }));
        }, 30_000);
      }, 250);
    }
  }

  override componentWillUnmount() {
    if (this.autoHealTimer !== null) window.clearTimeout(this.autoHealTimer);
    if (this.clearCounterTimer !== null) window.clearTimeout(this.clearCounterTimer);
  }

  private handleReset = () => {
    if (this.state.isChunkError) {
      window.location.reload();
      return;
    }
    this.setState({
      hasError: false,
      errorMessage: '',
      isChunkError: false,
      autoHealCount: 0,
      recovering: false,
    });
  };

  override render() {
    if (this.state.hasError) {
      if (this.state.recovering) {
        return (
          <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-6 text-center">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                {this.state.isChunkError
                  ? `Refreshing ${this.props.sectionName}...`
                  : `Auto-healing ${this.props.sectionName}...`}
              </p>
            </div>
          </div>
        );
      }
      return (
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {this.props.sectionName} section temporarily paused
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {this.state.isChunkError
                ? 'App update ke baad latest module load karne ke liye ek quick refresh zaroori hai.'
                : 'Is section me temporary dikkat aayi thi, baaki poora app bilkul theek chal raha hai.'}
            </p>
            {this.state.errorMessage && (
              <p className="text-xs font-mono text-slate-500 dark:text-slate-400 break-words">
                {this.state.errorMessage}
              </p>
            )}
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              <span>
                {this.state.isChunkError
                  ? `Reload ${this.props.sectionName}`
                  : `Retry ${this.props.sectionName}`}
              </span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
