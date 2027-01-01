import {Component, type ErrorInfo, type ReactNode} from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {hasError: false, message: ''};
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Aria UI ErrorBoundary:', error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[#0b0d12] px-6 text-[#f3f1ec]">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#141822] p-6 text-center space-y-4">
            <h1 className="font-display text-xl font-medium">Something went wrong</h1>
            <p className="text-xs leading-relaxed text-[#9da3b0]">
              Aria hit an unexpected issue while rendering. Reloading usually restores your session
              cleanly.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-[#e2a66e] px-5 text-xs font-semibold text-[#17120c] transition hover:bg-[#ebb784]"
            >
              Reload Aria
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
