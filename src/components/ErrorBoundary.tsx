import { Component, ErrorInfo, ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'មានបញ្ហាបច្ចេកទេសបណ្តោះអាសន្ន។',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Application ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#090710] text-white flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl bg-[#141026] border border-white/15 p-6 space-y-4 text-center">
            <h1 className="text-xl font-bold text-white">មានបញ្ហាក្នុងការផ្ទុកទិន្នន័យ</h1>
            <p className="text-sm text-slate-300 leading-[1.7]">
              សូមព្យាយាមផ្ទុកទំព័រឡើងវិញ ឬពិនិត្យការតភ្ជាប់អ៊ីនធឺណិតរបស់អ្នក។
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-11 px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-[#ff1e8a] hover:bg-[#d9046c] cursor-pointer"
            >
              ផ្ទុកទំព័រឡើងវិញ
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
