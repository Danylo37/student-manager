import { formatUAH } from './financials';
import { formatDate, isSameDayAs } from './dateHelpers';
import { lessonsWordUA } from '@shared/plural';
import type { BalanceHistoryEntry, ChangeRow, PaymentChange, PaymentState } from '@/types';

/**
 * The moment to store for a day picked by hand: the original time stays when only
 * the day changes, and today never ends up later than now.
 */
export function paymentMoment(day: Date, original: Date = new Date()): string {
  if (isSameDayAs(day, original)) return original.toISOString();
  const moment = new Date(day);
  moment.setHours(original.getHours(), original.getMinutes(), original.getSeconds(), 0);
  return new Date(Math.min(moment.getTime(), Date.now())).toISOString();
}

const quarterIndex = (date: Date) => date.getFullYear() * 4 + Math.floor(date.getMonth() / 3);

/** "2 кв. 2026, 3 кв. 2026": the finished quarters these dates fall into. */
export function pastQuarters(dates: Date[], now: Date = new Date()): string {
  const past = dates.map(quarterIndex).filter((q) => q < quarterIndex(now));
  return [...new Set(past)]
    .sort((a, b) => a - b)
    .map((q) => `${(q % 4) + 1} кв. ${Math.floor(q / 4)}`)
    .join(', ');
}

export function signedLessons(lessons: number): string {
  const n = Math.abs(lessons);
  return `${lessons < 0 ? '−' : '+'}${n} ${lessonsWordUA(n)}`;
}

const normalize = (text: string) => text.toLowerCase().replace(/[\s\u00a0\u202f₴]/g, '');

/** By name, date (05.12, 12.2026), amount (1400 or 1 400,50) or note. */
export function matchesPayment(entry: BalanceHistoryEntry, query: string): boolean {
  const text = query.trim().toLowerCase();
  if (entry.student_name.toLowerCase().includes(text)) return true;
  if (entry.note?.toLowerCase().includes(text)) return true;
  if (formatDate(new Date(entry.paid_at)).includes(text)) return true;

  const digits = normalize(query).replace('.', ',');
  if (entry.amount === null || !/^\d+(,\d*)?$/.test(digits)) return false;
  return normalize(formatUAH(Math.abs(entry.amount))).startsWith(digits);
}

/** What differs between two states of a payment, one line per field. */
function describeChange(before: PaymentState, after: PaymentState): string[] {
  const money = (kopiyky: number | null) => (kopiyky === null ? '-' : formatUAH(kopiyky));
  const day = (iso: string) => formatDate(new Date(iso));
  const lines: string[] = [];
  if (before.amount !== after.amount) {
    lines.push(`Сума: ${money(before.amount)} → ${money(after.amount)}`);
  }
  if (before.paidAt !== after.paidAt) {
    lines.push(`Дата: ${day(before.paidAt)} → ${day(after.paidAt)}`);
  }
  if (before.isExcluded !== after.isExcluded) {
    lines.push(after.isExcluded ? 'Більше не враховується в доходах' : 'Враховується в доходах');
  }
  if (before.isTaxExempt !== after.isTaxExempt) {
    lines.push(after.isTaxExempt ? 'Більше не враховується в податках' : 'Враховується в податках');
  }
  if (before.note !== after.note) {
    lines.push(`Коментар: ${before.note ?? 'не було'} → ${after.note ?? 'видалено'}`);
  }
  return lines;
}

export function paymentChangeRow(change: PaymentChange): ChangeRow {
  const { id, action, before, after, created_at, student_name, lessons } = change;
  const state = (before ?? after)!;
  return {
    key: `payment-${id}`,
    action,
    created_at,
    title: [student_name, lessons !== 0 && signedLessons(lessons)].filter(Boolean).join(', '),
    lines:
      before && after
        ? describeChange(before, after)
        : [
            `${state.amount === null ? 'Без суми' : formatUAH(state.amount)} від ${formatDate(new Date(state.paidAt))}`,
            ...(state.note ? [`Коментар: ${state.note}`] : []),
          ],
  };
}
