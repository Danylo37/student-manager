import { getWeekDays } from '@/utils/dateHelpers';
import useLessons from '@/hooks/useLessons';
import DayColumn from './DayColumn';

const FIRST_HOUR = 9;
const LAST_HOUR = 21;

/**
 * Week view calendar component with time slots
 * Displays 7-day columns with time grid
 */
function WeekView() {
  const { currentWeek, lessons } = useLessons();
  const weekDays = getWeekDays(currentWeek);

  // The phone can set any time, so the grid stretches to show every lesson of the week
  const hours = lessons.map((lesson) => new Date(lesson.datetime).getHours());
  const first = Math.min(FIRST_HOUR, ...hours);
  const last = Math.max(LAST_HOUR, ...hours);
  const timeSlots = Array.from({ length: last - first + 1 }, (_, i) => first + i);

  return (
    <div className="flex-1 flex bg-white border-t border-gray-200">
      {/* Time column */}
      <div className="border-r border-gray-200 bg-gray-50 sticky left-0 z-10">
        {/* Empty header space */}
        <div className="h-20 border-b border-gray-200"></div>

        {/* Time slots */}
        {timeSlots.map((hour) => (
          <div key={hour} className="h-20 border-b border-gray-200 px-3 py-2 text-right">
            <span className="text-xs font-semibold text-gray-600">
              {String(hour).padStart(2, '0')}:00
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
  );
}

export default WeekView;
