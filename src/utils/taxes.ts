import type {
  ChangeRow,
  MonthlyTaxable,
  TaxAmounts,
  TaxChange,
  TaxKind,
  TaxPayment,
  TaxRate,
} from '@/types';
import { formatUAH, WEEKS_PER_MONTH, type EarningsPeriod } from './financials';
import { formatDate } from './dateHelpers';

// All money is in kopiyky, months are YYYY-MM and quarters YYYY-Q1 .. YYYY-Q4,
// so both compare as strings.

export const TAXES: { key: TaxKind; label: string; short: string }[] = [
  { key: 'single', label: 'Єдиний податок', short: 'ЄП' },
  { key: 'military', label: 'Військовий збір', short: 'ВЗ' },
  { key: 'esv', label: 'ЄСВ', short: 'ЄСВ' },
];

/** The month of a rate that has been there from the very beginning. */
export const FIRST_MONTH = '0000-01';

const ESV_PERCENT = 22;

/** Minimum wages set by the state budget, offered when ЄСВ is updated in a new year. */
export const MIN_WAGES: Record<number, number> = { 2026: 864700, 2027: 954600 };

export const esvOfWage = (wage: number) => Math.round((wage * ESV_PERCENT) / 100);

export const monthOf = (date: Date) => formatDate(date, 'yyyy-MM');

export function monthStart(month: string): Date {
  const [year, number] = month.split('-').map(Number);
  return new Date(year, number - 1, 1);
}

export function nextMonth(date: Date): string {
  return monthOf(new Date(date.getFullYear(), date.getMonth() + 1, 1));
}

const quarterOfMonth = (month: string) =>
  `${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(5)) / 3)}`;

export const quarterOf = (date: Date) => quarterOfMonth(monthOf(date));

export const quarterLabel = (quarter: string) =>
  `${quarter.slice(6)} квартал ${quarter.slice(0, 4)}`;

const rowAt = (rates: TaxRate[], tax: TaxKind, month: string) =>
  rates.filter((r) => r.tax === tax && r.month <= month).pop();

/** What a tax costs in a month: percent, or kopiyky for ЄСВ. */
export const rateAt = (rates: TaxRate[], tax: TaxKind, month: string) =>
  rowAt(rates, tax, month)?.value ?? 0;

/** Whether taxes have ever been switched on. */
export const hasAnyTax = (rates: TaxRate[]) => rates.some((r) => r.value > 0);

export const totalOf = (amounts: TaxAmounts) => amounts.single + amounts.military + amounts.esv;

export const sameAmounts = (a: TaxAmounts, b: TaxAmounts) =>
  TAXES.every(({ key }) => a[key] === b[key]);

export interface TaxPeriod {
  period: EarningsPeriod;
  start: string; // ISO (inclusive)
  end: string; // ISO (exclusive)
}

export interface Taxes extends TaxAmounts {
  total: number;
  /** Months ЄСВ was counted for, by amount; empty for a day or a week. */
  esvMonths: { value: number; count: number }[];
  /** Quarters of the period that are marked as paid and keep their own amounts. */
  paid: TaxPayment[];
}

/**
 * Taxes of a period, every month by its own rates.
 *
 * ЄСВ is due every month, income or not, but not for months that have not come
 * yet. A day or a week takes a share of it. A quarter marked as paid counts with
 * the amounts it was paid with; a single month of it stays calculated.
 */
export function calculateTaxes(
  rates: TaxRate[],
  taxable: MonthlyTaxable[],
  { period, start, end }: TaxPeriod,
  payments: TaxPayment[] = [],
  now: Date = new Date(),
): Taxes {
  const from = new Date(start);
  const to = new Date(end);
  const wholeQuarters = period === 'quarter' || period === 'year' || period === 'all';
  const paid = wholeQuarters
    ? payments.filter((p) => p.quarter >= quarterOf(from) && p.quarter < quarterOf(to))
    : [];
  const isOpen = (month: string) => !paid.some((p) => p.quarter === quarterOfMonth(month));

  // Refunds and corrections can outweigh the income, but a tax is never negative
  const percentage = (tax: TaxKind) => {
    const sum = taxable
      .filter((m) => isOpen(m.month))
      .reduce((acc, m) => acc + m.taxable * rateAt(rates, tax, m.month), 0);
    return Math.max(0, Math.round(sum / 100));
  };

  const esvMonths: Taxes['esvMonths'] = [];
  let esv = 0;
  if (period === 'day' || period === 'week') {
    const share = period === 'day' ? 1 / 30 : 1 / WEEKS_PER_MONTH;
    if (from <= now) esv = Math.round(rateAt(rates, 'esv', monthOf(from)) * share);
  } else {
    const month = new Date(from.getFullYear(), from.getMonth(), 1);
    for (; month < to && month <= now; month.setMonth(month.getMonth() + 1)) {
      const value = rateAt(rates, 'esv', monthOf(month));
      if (value === 0 || !isOpen(monthOf(month))) continue;
      esv += value;
      const last = esvMonths[esvMonths.length - 1];
      if (last?.value === value) last.count++;
      else esvMonths.push({ value, count: 1 });
    }
  }

  const amounts = { single: percentage('single'), military: percentage('military'), esv };
  for (const payment of paid) {
    for (const { key } of TAXES) amounts[key] += payment.paid[key];
  }
  return { ...amounts, total: totalOf(amounts), esvMonths, paid };
}

export const netOf = (gross: number, taxes: Taxes) => Math.max(0, gross - taxes.total);

/** "ЄП: 500,00 ₴ + ЄСВ: 1 902,34 ₴", without the taxes that charged nothing. */
export const describeAmounts = (amounts: TaxAmounts) =>
  TAXES.filter(({ key }) => amounts[key] > 0)
    .map(({ key, short }) => `${short}: ${formatUAH(amounts[key])}`)
    .join(' + ');

export function taxChangeRow({ id, quarter, action, before, after, created_at }: TaxChange) {
  const lines: string[] = [];
  if (before && after) {
    for (const { key, short } of TAXES) {
      if (before.paid[key] !== after.paid[key]) {
        lines.push(`${short}: ${formatUAH(before.paid[key])} → ${formatUAH(after.paid[key])}`);
      }
    }
    if (before.note !== after.note) {
      lines.push(`Коментар: ${before.note ?? 'немає'} → ${after.note ?? 'немає'}`);
    }
  } else {
    const state = (before ?? after)!;
    lines.push(describeAmounts(state.paid) || formatUAH(0));
    if (state.note) lines.push(`Коментар: ${state.note}`);
  }
  const row: ChangeRow = {
    key: `tax-${id}`,
    action,
    created_at,
    title: `Податки, ${quarterLabel(quarter)}`,
    lines,
  };
  return row;
}

/**
 * The year ЄСВ has to be checked in: it is being paid, but by an amount from
 * before this year's minimum wage. null when there is nothing to remind of.
 */
export function esvYearToCheck(rates: TaxRate[], now: Date = new Date()): number | null {
  const year = now.getFullYear();
  const current = rowAt(rates, 'esv', monthOf(now));
  if (!current?.value || current.month >= `${year}-01`) return null;
  return MIN_WAGES[year] && current.value === esvOfWage(MIN_WAGES[year]) ? null : year;
}
