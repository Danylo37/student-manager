import { useMemo } from 'react';
import { formatDate, formatDayOfWeekShort } from '@/utils/dateHelpers';
import { isToday } from '@/utils/lessonStatus';
import { lessonDurationMinutes } from '@shared/constants';
import { isWorkHour } from '@/utils/workHours';
import useLessons from '@/hooks/useLessons';
import useOffHours from '@/hooks/useOffHours';
import useAppStore from '@/store/appStore';
import LessonCard from './LessonCard';
import type { Lesson } from '@/types';

interface DayColumnProps {
  date: Date;
  timeSlots: number[];
}

interface LessonTime {
  id: number;
  lesson: Lesson;
  hour: number;
  minuteOffset: number;
}

/**
 * Day column component for calendar with time grid
 */
function DayColumn({ date, timeSlots }: DayColumnProps) {
  const { getLessonsForDate } = useLessons();
  const openAddLessonModal = useAppStore((state) => state.openAddLessonModal);
  const settings = useAppStore((state) => state.settings);
  const confirmOffHours = useOffHours();
  const dayLessons = getLessonsForDate(date);
  const isTodayDate = isToday(date.toISOString());

  /**
   * This memo recalculates only when dayLessons changes
   */
  const lessonTimes = useMemo((): LessonTime[] => {
    return dayLessons.map((lesson) => {
      const lessonDate = new Date(lesson.datetime);
      return {
        id: lesson.id,
        lesson,
        hour: lessonDate.getHours(),
        minuteOffset: lessonDate.getMinutes(),
      };
    });
  }, [dayLessons]);

  /**
   * Get lessons for a specific hour
   */
  const getLessonsForHour = (hour: number): LessonTime[] => {
    return lessonTimes.filter((lt) => lt.hour === hour);
  };

  /**
   * Handle click on time slot
   */
  const handleTimeSlotClick = async (hour: number): Promise<void> => {
    const datetime = new Date(date);
    datetime.setHours(hour, 0, 0, 0);
    if (await confirmOffHours(datetime)) openAddLessonModal(datetime);
  };

  return (
    <div className="flex flex-col h-full border-r border-gray-200 last:border-r-0">
      {/* Day header */}
      <div
        className={`
                    p-3
                    h-20
                    border-b
                    border-gray-200 
                    text-center
                    flex
                    flex-col
                    justify-center
                    ${isTodayDate ? 'bg-blue-50 border-blue-300' : 'bg-gray-50'}
                `}
      >
        {/* Day of week */}
        <div
          className={`
                    text-xs 
                    font-semibold
                    uppercase
                    ${isTodayDate ? 'text-blue-600' : 'text-gray-500'}
                    `}
        >
          {formatDayOfWeekShort(date)}
        </div>

        {/* Date */}
        <div
          className={`
                    text-sm 
                    font-bold 
                    mt-1
                    ${isTodayDate ? 'text-blue-700' : 'text-gray-700'}
                    `}
        >
          {formatDate(date, 'dd.MM')}
        </div>
      </div>

      {/* Time grid */}
      <div className="flex-1 relative">
        {timeSlots.map((hour) => {
          const hourLessons = getLessonsForHour(hour);
          const offHours = !isWorkHour(hour, settings);

          return (
            <div
              key={hour}
              className={`h-20 border-b border-gray-200 relative p-2 transition-colors cursor-pointer ${
                offHours ? 'bg-gray-100' : ''
              } ${hourLessons.length === 0 ? 'hover:bg-blue-50' : ''}`}
              title={offHours ? 'Поза годинами роботи' : undefined}
              onClick={() => void handleTimeSlotClick(hour)}
            >
              {/* Lessons in this hour */}
              {hourLessons.map(({ id, lesson, minuteOffset }) => {
                // Position and height follow the clock (60 minutes = 80px),
                // so a 30-minute trial lesson is visibly shorter.
                const topPosition = (minuteOffset / 60) * 80;
                const height = (lessonDurationMinutes(lesson.is_trial) / 60) * 80;

                return (
                  <div
                    key={id}
                    className="absolute left-1 right-3 z-10"
                    style={{ top: `${topPosition}px`, height: `${height}px` }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <LessonCard lesson={lesson} />
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default DayColumn;
