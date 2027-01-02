import { lessonsWordUA } from '@shared/plural';
import { formatUAH, kopiykyToInput, parseInputToKopiyky } from './financials';
import type { Discount, DiscountInput } from '@/types';

/** A package as it is typed in a form. */
export interface PackageDraft {
  count: string;
  value: string;
  unit: 'percent' | 'uah';
}

export const EMPTY_PACKAGE: PackageDraft = { count: '', value: '', unit: 'percent' };

export function discountLabel(d: Discount): string {
  const lessons = `${d.lessons_count} ${lessonsWordUA(d.lessons_count)}`;
  return d.percent === null
    ? `${lessons} за ${formatUAH(d.total_price)}`
    : `${lessons} зі знижкою ${d.percent}%`;
}

export const toDiscountInput = (d: Discount): DiscountInput => ({
  lessonsCount: d.lessons_count,
  totalPriceKopiyky: d.percent === null ? d.total_price : null,
  percent: d.percent,
});

export const toPackageDraft = (d: Discount): PackageDraft => ({
  count: String(d.lessons_count),
  value: d.percent === null ? kopiykyToInput(d.total_price) : String(d.percent),
  unit: d.percent === null ? 'uah' : 'percent',
});

/** A common total is for the students with its own price only, a percent is for any. */
export const fitsPrice = (d: Discount, priceKopiyky: number | null): boolean =>
  d.for_price === null || d.for_price === priceKopiyky;

/** What the package costs at this price per lesson; a percent gives whole hryvnias. */
export function packageTotal(d: DiscountInput, priceKopiyky: number): number {
  if (d.percent === null) return d.totalPriceKopiyky ?? 0;
  return Math.round((priceKopiyky * d.lessonsCount * (100 - d.percent)) / 10000) * 100;
}

/** The package, or what is wrong with it. */
export function parsePackage(
  { count, value, unit }: PackageDraft,
  priceKopiyky: number | null,
): DiscountInput | string {
  const lessonsCount = Number(count);
  if (!Number.isInteger(lessonsCount) || lessonsCount < 2) return 'Мінімум 2 уроки в пакеті';

  if (unit === 'percent') {
    const percent = Number(value.replace(/[\s%]/g, ''));
    if (!Number.isInteger(percent) || percent < 1 || percent > 99) {
      return 'Знижка: ціле число від 1 до 99%';
    }
    return { lessonsCount, percent, totalPriceKopiyky: null };
  }

  const totalPriceKopiyky = parseInputToKopiyky(value);
  if (!totalPriceKopiyky) return 'Вкажіть коректну суму пакета';
  if (priceKopiyky !== null && totalPriceKopiyky >= priceKopiyky * lessonsCount) {
    return `Пакет має бути дешевшим за ${formatUAH(priceKopiyky * lessonsCount)}`;
  }
  return { lessonsCount, percent: null, totalPriceKopiyky };
}
