import { MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Music, Volume2, VolumeX } from 'lucide-react';
import { Lang } from '../data/storeData';

const STORE_BGM_URL = 'https://files.catbox.moe/q827b0.mp4';

interface BackgroundMusicPlayerProps {
  lang: Lang;
}

export function BackgroundMusicPlayer({ lang }: BackgroundMusicPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  // Session-only mute flag so every fresh visit always starts with music enabled
  const sessionMutedRef = useRef<boolean>(false);

  const tryPlay = useCallback(async (): Promise<boolean> => {
    const el = audioRef.current;
    if (!el || sessionMutedRef.current || document.hidden) return false;
    try {
      el.volume = 0.5;
      el.muted = false;
      el.loop = true;
      if (el.paused) {
        await el.play();
      }
      setIsPlaying(true);
      return true;
    } catch {
      setIsPlaying(false);
      return false;
    }
  }, []);

  useEffect(() => {
    // 1. Attempt immediate autoplay on every page entry
    void tryPlay();

    // 2. If browser blocks initial sound before first gesture, unlock on the very first touch/click/key
    const handleUnlockGesture = () => {
      if (sessionMutedRef.current || document.hidden) return;
      void tryPlay().then((started) => {
        if (started) {
          removeGestureListeners();
        }
      });
    };

    const removeGestureListeners = () => {
      window.removeEventListener('touchstart', handleUnlockGesture, true);
      window.removeEventListener('touchend', handleUnlockGesture, true);
      window.removeEventListener('pointerdown', handleUnlockGesture, true);
      window.removeEventListener('click', handleUnlockGesture, true);
      window.removeEventListener('keydown', handleUnlockGesture, true);
    };

    const addGestureListeners = () => {
      window.addEventListener('touchstart', handleUnlockGesture, { capture: true, passive: true });
      window.addEventListener('touchend', handleUnlockGesture, { capture: true, passive: true });
      window.addEventListener('pointerdown', handleUnlockGesture, { capture: true, passive: true });
      window.addEventListener('click', handleUnlockGesture, true);
      window.addEventListener('keydown', handleUnlockGesture, true);
    };

    addGestureListeners();

    // 3. Pause immediately when leaving the website/tab, and resume automatically upon returning
    const handleVisibilityChange = () => {
      const el = audioRef.current;
      if (!el) return;
      if (document.hidden) {
        el.pause();
        setIsPlaying(false);
      } else if (!sessionMutedRef.current) {
        void tryPlay().then((started) => {
          if (!started) {
            addGestureListeners();
          }
        });
      }
    };

    const handleLeavePage = () => {
      const el = audioRef.current;
      if (el) {
        el.pause();
      }
      setIsPlaying(false);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handleLeavePage);
    window.addEventListener('beforeunload', handleLeavePage);

    return () => {
      removeGestureListeners();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handleLeavePage);
      window.removeEventListener('beforeunload', handleLeavePage);
      const el = audioRef.current;
      if (el) {
        el.pause();
      }
    };
  }, [tryPlay]);

  const handleToggle = async (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const el = audioRef.current;
    if (!el) return;

    if (!el.paused) {
      sessionMutedRef.current = true;
      el.pause();
      setIsPlaying(false);
    } else {
      sessionMutedRef.current = false;
      try {
        el.volume = 0.5;
        el.muted = false;
        el.loop = true;
        await el.play();
        setIsPlaying(true);
      } catch {
        // Reload source once if the network connection stalled
        el.load();
        try {
          await el.play();
          setIsPlaying(true);
        } catch {
          setIsPlaying(false);
        }
      }
    }
  };

  const handleEnded = () => {
    const el = audioRef.current;
    if (!el || sessionMutedRef.current || document.hidden) return;
    el.currentTime = 0;
    void el.play().catch(() => {
      setIsPlaying(false);
    });
  };

  return (
    <>
      <audio
        ref={audioRef}
        src={STORE_BGM_URL}
        loop
        autoPlay
        preload="auto"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={handleEnded}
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
