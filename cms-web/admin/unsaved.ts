import { createContext, useContext, useEffect } from 'react';

// Every dirty form owns one registration. Unmounting or saving one plugin
// cannot silence warnings for other editors that are still dirty.
export const UnsavedContext = createContext<((dirty: boolean) => void) | null>(null);

export function useUnsavedChanges(dirty: boolean) {
  const mark = useContext(UnsavedContext);
  useEffect(() => {
    if (!dirty) return;
    mark?.(true);
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => {
      mark?.(false);
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty, mark]);
}
