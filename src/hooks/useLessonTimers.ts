import { useEffect, useRef } from 'react';
import useAppStore from '@/store/appStore';
import { lessonDurationMinutes } from '@shared/constants';

const END_MARGIN_MS = 1000;
/** Longer delays overflow setTimeout and fire at once. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * Asks main to settle the lessons whenever one on screen ends. Main takes what
 * the phone sent first, so the lesson may turn out moved or deleted instead.
 */
function useLessonTimers(): void {
  const lessons = useAppStore((state) => state.lessons);
  const syncLessons = useAppStore((state) => state.syncLessons);

  // Overdue lessons already asked about: each reload runs the effect again, so
  // one that main leaves as it is would otherwise be asked about forever.
  const askedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const settle = () => {
      syncLessons().catch((error) => console.error('Error settling lessons:', error));
    };

    const now = Date.now();
    let nextEnd = Infinity;
    let overdue = false;

    for (const lesson of lessons) {
      if (lesson.is_completed) continue;
      const end =
        new Date(lesson.datetime).getTime() + lessonDurationMinutes(lesson.is_trial) * 60 * 1000;
      if (end > now) {
        nextEnd = Math.min(nextEnd, end);
        continue;
      }
      const key = `${lesson.id}:${lesson.datetime}`;
      if (askedRef.current.has(key)) continue;
      askedRef.current.add(key);
      overdue = true;
    }

    if (overdue) settle();
    if (nextEnd === Infinity) return;

    const timer = setTimeout(settle, Math.min(nextEnd - now + END_MARGIN_MS, MAX_DELAY_MS));
    return () => clearTimeout(timer);
  }, [lessons, syncLessons]);
}

export default useLessonTimers;
