import { MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Music, Volume2, VolumeX } from 'lucide-react';
import { Lang } from '../data/storeData';

const STORE_BGM_URL = 'https://files.catbox.moe/q827b0.mp4';
const BGM_MUTED_KEY = 'nz_store_bgm_muted';

interface BackgroundMusicPlayerProps {
  lang: Lang;
}

export function BackgroundMusicPlayer({ lang }: BackgroundMusicPlayerProps) {
  const mediaRef = useRef<HTMLVideoElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasError, setHasError] = useState(false);
  const userPausedRef = useRef<boolean>(false);

  // Restore saved mute preference
  useEffect(() => {
    try {
      userPausedRef.current = localStorage.getItem(BGM_MUTED_KEY) === '1';
    } catch {
      userPausedRef.current = false;
    }
  }, []);

  const startPlayback = useCallback(async () => {
    const el = mediaRef.current;
    if (!el || userPausedRef.current) return;
    try {
      el.volume = 0.45;
      el.muted = false;
      await el.play();
      setIsPlaying(true);
      setHasError(false);
    } catch {
      // Autoplay blocked by browser until user taps the screen
      setIsPlaying(false);
    }
  }, []);

  // Try autoplay on load, and seamlessly unlock playback on the visitor's first tap/click
  useEffect(() => {
    if (userPausedRef.current) return;

    void startPlayback();

    const handleFirstInteraction = () => {
      if (userPausedRef.current) {
        cleanup();
        return;
      }
      void startPlayback().then(() => {
        if (mediaRef.current && !mediaRef.current.paused) {
          cleanup();
        }
      });
    };

    const cleanup = () => {
      document.removeEventListener('pointerdown', handleFirstInteraction, true);
      document.removeEventListener('keydown', handleFirstInteraction, true);
    };

    document.addEventListener('pointerdown', handleFirstInteraction, true);
    document.addEventListener('keydown', handleFirstInteraction, true);

    return cleanup;
  }, [startPlayback]);

  const handleToggle = async (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const el = mediaRef.current;
    if (!el) return;

    if (!el.paused) {
      el.pause();
      userPausedRef.current = true;
      setIsPlaying(false);
      try {
        localStorage.setItem(BGM_MUTED_KEY, '1');
      } catch {
        // Ignore storage errors
      }
    } else {
      userPausedRef.current = false;
      try {
        localStorage.removeItem(BGM_MUTED_KEY);
      } catch {
        // Ignore storage errors
      }
      try {
        el.volume = 0.45;
        el.muted = false;
        await el.play();
        setIsPlaying(true);
        setHasError(false);
      } catch {
        setHasError(true);
        setIsPlaying(false);
      }
    }
  };

  if (hasError) return null;

  return (
    <>
      <video
        ref={mediaRef}
        src={STORE_BGM_URL}
        loop
        playsInline
        preload="metadata"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onError={() => setHasError(true)}
        className="hidden"
        aria-hidden="true"
      />

      <button
        type="button"
        onClick={handleToggle}
        aria-label={isPlaying ? 'Pause background music' : 'Play background music'}
        aria-pressed={isPlaying}
        className={`fixed bottom-5 right-4 sm:right-6 z-40 inline-flex items-center gap-2 min-h-10 px-3.5 py-2 rounded-xl text-xs font-bold backdrop-blur-md border shadow-xl transition-all cursor-pointer ${
          isPlaying
            ? 'bg-[#17112b]/95 text-white border-[#ff1e8a]/60 shadow-[#ff1e8a]/25'
            : 'bg-[#120e22]/90 text-slate-200 border-white/15 hover:border-[#22d3ee]/50 hover:text-white'
        }`}
      >
        {isPlaying ? (
          <Volume2 className="w-4 h-4 text-[#ff5ca8] shrink-0 animate-pulse" aria-hidden="true" />
        ) : (
          <VolumeX className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
        )}
        <span className="inline-flex items-center gap-1.5">
          <Music className="w-3.5 h-3.5 text-[#22d3ee] shrink-0" aria-hidden="true" />
          <span>
            {isPlaying
              ? lang === 'km'
                ? 'កំពុងចាក់ភ្លេង'
                : 'Music On'
              : lang === 'km'
                ? 'បើកចម្រៀង'
                : 'Play Music'}
          </span>
        </span>
      </button>
    </>
  );
}
