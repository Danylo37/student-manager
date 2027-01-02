import { getWeekDays } from '@/utils/dateHelpers';
import { hourLabel, isWorkHour } from '@/utils/workHours';
import useLessons from '@/hooks/useLessons';
import useAppStore from '@/store/appStore';
import DayColumn from './DayColumn';

/**
 * Week view calendar component with time slots
 * Displays 7-day columns with time grid
 */
function WeekView() {
  const { currentWeek, lessons } = useLessons();
  const settings = useAppStore((state) => state.settings);
  const weekDays = getWeekDays(currentWeek);

  // One hour around the working ones is there to click; further the grid stretches
  // only for the lessons of this week
  const hours = lessons.map((lesson) => new Date(lesson.datetime).getHours());
  const first = Math.min(Math.max(settings.workFrom - 1, 0), ...hours);
  const last = Math.max(Math.min(settings.workTo, 23), ...hours);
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
  );
}

export default WeekView;
