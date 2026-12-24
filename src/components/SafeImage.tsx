import { useState } from 'react';
import { ImageOff } from 'lucide-react';

interface SafeImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackTitle?: string;
  fetchPriority?: 'high' | 'low' | 'auto';
  loading?: 'eager' | 'lazy';
  decoding?: 'sync' | 'async' | 'auto';
}

export function SafeImage({
  src,
  alt,
  className = '',
  fallbackTitle,
  fetchPriority,
  loading,
  decoding = 'async',
}: SafeImageProps) {
  const [failed, setFailed] = useState(false);

  if (failed || !src) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex flex-col items-center justify-center gap-2.5 bg-gradient-to-br from-[#18122b] via-[#100c1d] to-[#231b3d] text-slate-300 p-6 text-center ${className}`}
      >
        <ImageOff className="w-7 h-7 text-[#ff5ca8]" strokeWidth={1.5} aria-hidden="true" />
        <span className="text-sm font-medium text-slate-200 max-w-[24ch]">
          {fallbackTitle || alt}
        </span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      fetchPriority={fetchPriority}
      loading={loading}
      decoding={decoding}
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
