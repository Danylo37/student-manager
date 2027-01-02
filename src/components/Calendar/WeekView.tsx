import { getWeekDays } from '@/utils/dateHelpers';
import { hourLabel, isWorkHour } from '@/utils/workHours';
import useLessons from '@/hooks/useLessons';
import useAppStore from '@/store/appStore';
import DayColumn, { ROW_CLASS } from './DayColumn';
import { lessonDurationMinutes } from '@shared/constants';
import type { Lesson } from '@/types';

/** The hour a lesson ends in, or the last one of its day. */
function lastHour({ datetime, is_trial }: Lesson): number {
  const start = new Date(datetime);
  const lastMinute = start.getMinutes() + lessonDurationMinutes(is_trial) - 1;
  return Math.min(start.getHours() + Math.floor(lastMinute / 60), 23);
}

/**
 * Week view calendar component with time slots
 * Displays 7-day columns with time grid. The rows share the height of the window
 * and scroll under the days only when they get too low to read
 */
function WeekView() {
  const { currentWeek, lessons } = useLessons();
  const settings = useAppStore((state) => state.settings);
  const weekDays = getWeekDays(currentWeek);

  // The working hours, stretched only for the lessons of this week outside them
  const first = Math.min(
    settings.workFrom,
    ...lessons.map((lesson) => new Date(lesson.datetime).getHours()),
  );
  const last = Math.max(settings.workTo - 1, ...lessons.map(lastHour));
  const timeSlots = Array.from({ length: last - first + 1 }, (_, i) => first + i);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-white">
      <div className="min-h-full flex">
        {/* Time column */}
        <div className="flex flex-col border-r border-gray-200 bg-gray-50">
          {/* Empty header space */}
          <div className="h-14 flex-shrink-0 sticky top-0 z-20 bg-gray-50 border-b border-gray-200" />

          {/* Time slots */}
          {timeSlots.map((hour) => (
            <div key={hour} className={`${ROW_CLASS} px-3 py-1 text-right`}>
              <span
                className={`text-xs font-semibold ${isWorkHour(hour, settings) ? 'text-gray-600' : 'text-gray-400'}`}
              >
                {hourLabel(hour)}
              </span>
            </div>
          ))}
        </div>

        {/* Days grid */}
        <div className="flex-1 grid grid-cols-7">
          {weekDays.map((date, index) => (
            <DayColumn key={index} date={date} timeSlots={timeSlots} />
          ))}
        </div>
      </div>
    </div>
  );
}

export default WeekView;
