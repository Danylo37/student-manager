import type { AppSettings } from '@/types';

type WorkHours = Pick<AppSettings, 'workFrom' | 'workTo'>;

export const hourLabel = (hour: number): string => `${String(hour).padStart(2, '0')}:00`;

/** A lesson may start in this hour without asking. */
export const isWorkHour = (hour: number, { workFrom, workTo }: WorkHours): boolean =>
  hour >= workFrom && hour < workTo;

/** What a form offers when nothing suggests a better time. */
export const defaultHour = (hours: WorkHours): number =>
  isWorkHour(14, hours) ? 14 : hours.workFrom;
