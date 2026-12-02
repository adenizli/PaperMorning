import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

export function RouteEffects() {
  const { pathname, hash } = useLocation();
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    const initial = previous.current === undefined;
    previous.current = pathname;
    if (hash) {
      let id: string;
      try {
        id = decodeURIComponent(hash.slice(1));
      } catch {
        return;
      }
      const reveal = () => {
        const target = document.getElementById(id);
        if (!target) return false;
        target.scrollIntoView();
        target.focus({ preventScroll: true });
        return true;
      };
      if (reveal()) return;
      const observer = new MutationObserver(() => {
        if (reveal()) observer.disconnect();
      });
      observer.observe(document.getElementById('root') ?? document.body, {
        childList: true,
        subtree: true,
      });
      return () => observer.disconnect();
    }
    if (!initial) {
      window.scrollTo(0, 0);
      document.getElementById('icerik')?.focus({ preventScroll: true });
    }
  }, [pathname, hash]);
  return null;
}

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · PaperMorning`;
  }, [title]);
}
