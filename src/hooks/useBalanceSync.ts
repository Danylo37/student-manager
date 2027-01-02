import { useEffect, useRef } from 'react';
import useAppStore from '@/store/appStore';

/** A spare sync on start and on coming back to the window; useLessonTimers does the rest. */
function useBalanceSync(): void {
  const syncLessons = useAppStore((state) => state.syncLessons);

  const lastSyncTime = useRef<number>(0);

  const performSync = async (): Promise<void> => {
    try {
      const now = Date.now();
      if (now - lastSyncTime.current < 60 * 1000) {
        return;
      }

      lastSyncTime.current = now;

      await syncLessons();
    } catch (error) {
      console.error('Sync error:', error);
    }
  };

  useEffect(() => {
    void performSync();

    const handleFocus = (): void => {
      void performSync();
    };

    window.addEventListener('focus', handleFocus);

    return () => {
      window.removeEventListener('focus', handleFocus);
    };
  }, [syncLessons]);
}

export default useBalanceSync;
