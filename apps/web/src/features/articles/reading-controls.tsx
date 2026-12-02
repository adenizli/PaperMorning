import { Minus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { RefObject } from 'react';

export function ReadingProgress({ content }: { content: RefObject<HTMLElement | null> }) {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    const target = content.current;
    if (!target) return;
    const measure = () => {
      const { top, height, bottom } = target.getBoundingClientRect();
      const visible = window.innerHeight;
      setProgress(
        bottom <= visible
          ? 100
          : Math.max(0, Math.round((-top / Math.max(height - visible, 1)) * 100)),
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [content]);
  return (
    <progress
      className="reading-progress"
      value={progress}
      max={100}
      aria-label="Okuma ilerlemesi"
    />
  );
}

export function TextSize({ size, setSize }: { size: number; setSize: (value: number) => void }) {
  return (
    <div className="text-size" role="group" aria-label="Yazı boyutu">
      <button
        type="button"
        disabled={size <= 0}
        onClick={() => setSize(size - 1)}
        aria-label="Yazıyı küçült"
      >
        <Minus aria-hidden="true" />
      </button>
      <span aria-hidden="true">Aa</span>
      <button
        type="button"
        disabled={size >= 2}
        onClick={() => setSize(size + 1)}
        aria-label="Yazıyı büyüt"
      >
        <Plus aria-hidden="true" />
      </button>
    </div>
  );
}
