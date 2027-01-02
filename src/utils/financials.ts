export { parseInputToKopiyky, kopiykyToInput, formatUAH, formatShortUAH } from '@shared/financials';

export type EarningsPeriod = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'all';

/** Average weeks in a month (52 / 12) — converts a weekly rate to a monthly one. */
export const WEEKS_PER_MONTH = 52 / 12;

// # DATE RANGES

export interface DateRange {
  start: string; // ISO (inclusive)
  end: string; // ISO (exclusive)
  label: string;
}

const MONTHS_UA = [
  'Січень',
  'Лютий',
  'Березень',
  'Квітень',
  'Травень',
  'Червень',
  'Липень',
  'Серпень',
  'Вересень',
  'Жовтень',
  'Листопад',
  'Грудень',
];
const MONTHS_UA_GEN = [
  'січня',
  'лютого',
  'березня',
  'квітня',
  'травня',
  'червня',
  'липня',
  'серпня',
  'вересня',
  'жовтня',
  'листопада',
  'грудня',
];

/** Date range for a specific day. */
export function getDayRange(date: Date): DateRange {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  let label: string;
  if (start.getTime() === today.getTime()) label = 'Сьогодні';
  else if (start.getTime() === yesterday.getTime()) label = 'Вчора';
  else label = `${start.getDate()} ${MONTHS_UA_GEN[start.getMonth()]} ${start.getFullYear()}`;

  return { start: start.toISOString(), end: end.toISOString(), label };
}

/**
 * Date range for a period with offset.
 * offset=0 → current, offset=-1 → previous, etc.
 */
export function getDateRangeForPeriod(period: EarningsPeriod, offset = 0): DateRange {
  const now = new Date();

  if (period === 'day') {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return getDayRange(d);
  }

  if (period === 'week') {
    const d = new Date(now);
    d.setDate(d.getDate() + offset * 7);
    const dow = d.getDay();
    const monday = new Date(d);
    monday.setDate(monday.getDate() - (dow === 0 ? 6 : dow - 1));
    monday.setHours(0, 0, 0, 0);
    const sunday = new Date(monday);
    sunday.setDate(sunday.getDate() + 7);
    const label =
      offset === 0 ? 'Цей тиждень' : offset === -1 ? 'Минулий тиждень' : fmtShort(monday);
    return { start: monday.toISOString(), end: sunday.toISOString(), label };
  }

  if (period === 'month') {
    const d = new Date(now);
    d.setMonth(d.getMonth() + offset);
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const label =
      offset === 0
        ? 'Цей місяць'
        : offset === -1
          ? 'Минулий місяць'
          : `${MONTHS_UA[d.getMonth()]} ${d.getFullYear()}`;
    return { start: start.toISOString(), end: end.toISOString(), label };
  }

  if (period === 'quarter') {
    const d = new Date(now);
    const totalMonths = d.getFullYear() * 12 + d.getMonth() + offset * 3;
    const year = Math.floor(totalMonths / 12);
    const month = totalMonths % 12;
    const q = Math.floor(month / 3);
    const startMonth = q * 3;
    const start = new Date(year, startMonth, 1);
    const end = new Date(year, startMonth + 3, 1);
    const qNum = q + 1;
    const label =
      offset === 0
        ? `${qNum} квартал ${year}`
        : offset === -1
          ? 'Попередній квартал'
          : `${qNum} кв. ${year}`;
    return { start: start.toISOString(), end: end.toISOString(), label };
  }

  if (period === 'year') {
    const year = now.getFullYear() + offset;
    const start = new Date(year, 0, 1);
    const end = new Date(year + 1, 0, 1);
    const label = offset === 0 ? 'Цей рік' : String(year);
    return { start: start.toISOString(), end: end.toISOString(), label };
  }

  // 'all'
  return {
    start: new Date(2020, 0, 1).toISOString(),
    end: new Date(now.getFullYear() + 1, 0, 1).toISOString(),
    label: 'Весь час',
  };
}

function fmtShort(d: Date): string {
  return d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
}

// # MISC HELPERS

/** Format a percentage change: "+12%" or "−5%" */
export function formatChange(
  current: number,
  previous: number,
): { text: string; positive: boolean; neutral: boolean } {
  if (previous === 0) {
    if (current === 0) return { text: '—', positive: false, neutral: true };
    return current > 0
      ? { text: '+100%', positive: true, neutral: false }
      : { text: '-100%', positive: false, neutral: false };
  }
  const pct = Math.round(((current - previous) / Math.abs(previous)) * 100);
  return { text: `${pct >= 0 ? '+' : ''}${pct}%`, positive: pct >= 0, neutral: false };
}

/** Price per lesson from a bundle (in kopiyky). */
export function pricePerLesson(totalKopiyky: number, lessonsCount: number): number {
  return Math.round(totalKopiyky / lessonsCount);
}
