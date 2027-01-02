import { formatUAH, pricePerLesson } from '@/utils/financials';
import { packageTotal } from '@/utils/discounts';
import type { DiscountInput } from '@/types';

/** What a package costs at this price per lesson and how much it saves. */
function PackagePrice({ discount, price }: { discount: DiscountInput; price: number | null }) {
  if (price === null && discount.percent !== null) return null;
  const total = packageTotal(discount, price ?? 0);
  const saving = price === null ? 0 : price * discount.lessonsCount - total;
  return (
    <span className="text-sm text-gray-500">
      {discount.percent !== null && `${formatUAH(total)}, `}
      {formatUAH(pricePerLesson(total, discount.lessonsCount))}/урок
      {saving > 0 && <span className="text-green-600 ml-2">економія {formatUAH(saving)}</span>}
    </span>
  );
}

export default PackagePrice;
