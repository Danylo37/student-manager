import { formatUAH } from '@/utils/financials';
import { formatDate, formatTime } from '@/utils/dateHelpers';
import { describeChange, signedLessons } from '@/utils/payments';
import type { PaymentChange } from '@/types';

const ACTION_LABEL = { add: 'Додано', edit: 'Змінено', delete: 'Видалено' };

const ACTION_CLASS = {
  add: 'bg-green-100 text-green-700',
  edit: 'bg-amber-100 text-amber-700',
  delete: 'bg-red-100 text-red-700',
};

function describe({ before, after }: PaymentChange): string[] {
  if (before && after) return describeChange(before, after);
  const state = (before ?? after)!;
  return [
    `${state.amount === null ? 'Без суми' : formatUAH(state.amount)} від ${formatDate(new Date(state.paidAt))}`,
    ...(state.note ? [`Коментар: ${state.note}`] : []),
  ];
}

function PaymentChanges({ changes, showName }: { changes: PaymentChange[]; showName?: boolean }) {
  return (
    <ul className="divide-y divide-gray-100">
      {changes.map((change) => (
        <li key={change.id} className="py-2 text-sm">
          <div className="flex items-center gap-2">
            <span
              className={`px-2 py-0.5 rounded text-xs font-medium ${ACTION_CLASS[change.action]}`}
            >
              {ACTION_LABEL[change.action]}
            </span>
            {showName && (
              <span className="font-medium text-gray-800 truncate">
                {change.student_name}
                {change.lessons !== 0 && `, ${signedLessons(change.lessons)}`}
              </span>
            )}
            <span className="ml-auto text-xs text-gray-400 flex-shrink-0">
              {formatDate(new Date(change.created_at))} {formatTime(change.created_at)}
            </span>
          </div>
          {describe(change).map((line) => (
            <div key={line} className="mt-1 text-gray-600 break-words">
              {line}
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

export default PaymentChanges;
