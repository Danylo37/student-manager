import DatePicker from 'react-datepicker';
import { uk } from 'date-fns/locale';
import 'react-datepicker/dist/react-datepicker.css';
import './DateTimePicker.css';
import useAppStore from '@/store/appStore';
import { isWorkHour } from '@/utils/workHours';

const FIELD_CLASS =
  'w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent';

interface DateTimePickerProps {
  value: Date | null;
  onChange: (date: Date | null) => void;
  showTimeSelect?: boolean;
  maxDate?: Date;
  className?: string;
}

/**
 * Custom DateTimePicker with Ukrainian locale
 */
function DateTimePicker({
  value,
  onChange,
  showTimeSelect = false,
  maxDate,
  className = FIELD_CLASS,
}: DateTimePickerProps) {
  const handleChange = (date: Date | null): void => {
    if (onChange) {
      onChange(date);
    }
  };

  return (
    <DatePicker
      selected={value}
      onChange={handleChange}
      showTimeSelect={showTimeSelect}
      maxDate={maxDate}
      timeFormat="HH:mm"
      timeIntervals={15}
      dateFormat={showTimeSelect ? 'dd.MM.yyyy HH:mm' : 'dd.MM.yyyy'}
      locale={uk}
      className={className}
      calendarClassName="custom-calendar"
    />
  );
}

interface DatePickerInputProps {
  value: Date | null;
  onChange: (date: Date | null) => void;
  maxDate?: Date;
  className?: string;
}

/**
 * Separate Date Picker
 */
export function DatePickerInput({ value, onChange, maxDate, className }: DatePickerInputProps) {
  return (
    <DateTimePicker
      value={value}
      onChange={onChange}
      showTimeSelect={false}
      maxDate={maxDate}
      className={className}
    />
  );
}

/** A month and a year; the value is any moment of that month. */
export function MonthPickerInput({
  value,
  onChange,
  className = FIELD_CLASS,
}: DatePickerInputProps) {
  return (
    <DatePicker
      selected={value}
      onChange={onChange}
      showMonthYearPicker
      dateFormat="LLLL yyyy"
      locale={uk}
      className={className}
      popperProps={{ strategy: 'fixed' }}
    />
  );
}

interface TimePickerInputProps {
  value: Date | null;
  onChange: (date: Date | null) => void;
  className?: string;
}

/**
 * Separate Time Picker: any time of the day, the hours outside the working ones are grey
 */
export function TimePickerInput({
  value,
  onChange,
  className = FIELD_CLASS,
}: TimePickerInputProps) {
  const settings = useAppStore((state) => state.settings);

  return (
    <DatePicker
      selected={value}
      onChange={onChange}
      showTimeSelect
      showTimeSelectOnly
      timeIntervals={5}
      timeCaption="Час"
      dateFormat="HH:mm"
      locale={uk}
      timeClassName={(time) => (isWorkHour(time.getHours(), settings) ? '' : 'off-hours')}
      className={className}
    />
  );
}
