import { useCallback, useSyncExternalStore } from 'react';

/** Follows a media query, for what CSS alone cannot do: the order things are read and tabbed in. */
export function useMedia(query: string): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const list = matchMedia(query);
    list.addEventListener('change', notify);
    return () => list.removeEventListener('change', notify);
  }, [query]);
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches);
}
