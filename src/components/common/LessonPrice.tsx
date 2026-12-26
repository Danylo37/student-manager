import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import useAppStore from '@/store/appStore';
import { formatUAH } from '@/utils/financials';
import { formatDate } from '@/utils/dateHelpers';
import { lessonsWordUA } from '@shared/plural';
import type { PriceDetails } from '@/types';

const day = (iso: string) => formatDate(new Date(iso));

const STATE_LABEL: Record<PriceDetails['state'], string> = {
  trial: 'Пробний урок безкоштовний',
  paid: 'Оплачено',
  reserved: 'Урок оплачено наперед',
  handPaid: 'Оплачено до початку обліку в застосунку',
  debt: 'Ще не оплачено, ціна на дату уроку',
  ahead: 'Оплати наперед немає, буде поточна ціна',
};

/** [label, value] rows: how the price of a lesson came about. */
function detailRows({ price, payment, priceSince }: PriceDetails): [string, string][] {
  const rows: [string, string][] = [];
  if (priceSince) rows.push(['Ціна діє з', day(priceSince)]);
  if (!payment) return rows;

  const { regularPrice, lessons } = payment;
  rows.push(['Дата поповнення', day(payment.paidAt)]);
  rows.push(['Поповнення', `${lessons} ${lessonsWordUA(lessons)} за ${formatUAH(payment.amount)}`]);
  if (payment.partOf !== null) rows.push(['Частина оплати', formatUAH(payment.partOf)]);
  if (payment.lessonNumber !== null) {
    rows.push(['Урок з поповнення', `${payment.lessonNumber} з ${lessons}`]);
  }
  rows.push(['Залишилось уроків', String(payment.lessonsLeft)]);
  if (payment.lessonsRefunded > 0) rows.push(['Знято уроків', String(payment.lessonsRefunded)]);
  if (regularPrice !== null && price !== null && Math.abs(regularPrice - price) > 1) {
    const difference = Math.abs(regularPrice - price);
    const percent =
      regularPrice > 0
        ? ` (${Number(((difference / regularPrice) * 100).toFixed(1)).toLocaleString('uk-UA')}%)`
        : '';
    rows.push(['Звичайна ціна', formatUAH(regularPrice)]);
    rows.push([price < regularPrice ? 'Знижка' : 'Надбавка', formatUAH(difference) + percent]);
  } else if (regularPrice !== null) {
    rows.push(['Знижка', 'немає']);
  }
  if (payment.isExcluded) rows.push(['Дохід', 'не враховується']);
  else if (payment.isTaxExempt) rows.push(['Податки', 'не враховуються']);
  if (payment.isEdited) rows.push(['Поповнення змінювали', 'так, див. «Фінанси»']);
  if (payment.note) rows.push(['Коментар', payment.note]);
  return rows;
}

/** The price of a lesson; hovering or focusing it tells where the price comes from. */
function LessonPrice({ lessonId }: { lessonId: number }) {
  const dataVersion = useAppStore((s) => s.dataVersion);
  const [details, setDetails] = useState<PriceDetails | null>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ left: 0, top: 0 });
  const priceRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    window.electron
      .getPriceDetails(lessonId)
      .then((value) => current && setDetails(value))
      .catch(console.error);
    return () => {
      current = false;
    };
  }, [lessonId, dataVersion]);

  // Fixed to the window, so the scrolling body of a modal does not cut it off
  useLayoutEffect(() => {
    if (!open || !priceRef.current || !cardRef.current) return;
    const anchor = priceRef.current.getBoundingClientRect();
    const height = cardRef.current.offsetHeight;
    const below = anchor.bottom + height <= window.innerHeight;
    setPlace({ left: anchor.left, top: below ? anchor.bottom : anchor.top - height });
  }, [open, details]);

  if (!details) return null;
  const { price, state } = details;

  return (
    <div
      className="inline-block"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <button
        ref={priceRef}
        type="button"
        aria-describedby={open ? 'price-details' : undefined}
        className="text-sm text-gray-700 underline decoration-dotted underline-offset-4 cursor-help"
      >
        Ціна: <b>{price === null ? 'не вказана' : formatUAH(price)}</b>
      </button>
      {open && (
        <div
          ref={cardRef}
          id="price-details"
          role="tooltip"
          className="fixed z-[60] py-2 w-80"
          style={place}
        >
          <div className="bg-white border border-gray-200 rounded-lg shadow-xl p-4 text-sm">
            <div className="font-medium text-gray-800">{STATE_LABEL[state]}</div>
            <dl className="mt-2 space-y-1">
              {detailRows(details).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4">
                  <dt className="text-gray-500 flex-shrink-0">{label}</dt>
                  <dd className="text-gray-800 text-right break-words min-w-0">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

export default LessonPrice;
