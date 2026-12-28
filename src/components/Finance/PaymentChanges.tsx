import { formatDate, formatTime } from '@/utils/dateHelpers';
import type { ChangeRow } from '@/types';

const ACTION_LABEL = { add: 'Додано', edit: 'Змінено', delete: 'Видалено' };

const ACTION_CLASS = {
  add: 'bg-green-100 text-green-700',
  edit: 'bg-amber-100 text-amber-700',
  delete: 'bg-red-100 text-red-700',
};

function PaymentChanges({ changes }: { changes: ChangeRow[] }) {
  return (
    <ul className="divide-y divide-gray-100">
      {changes.map(({ key, action, created_at, title, lines }) => (
        <li key={key} className="py-2 text-sm">
          <div className="flex items-center gap-2">
            <span className={`px-2 py-0.5 rounded text-xs font-medium ${ACTION_CLASS[action]}`}>
              {ACTION_LABEL[action]}
            </span>
            {title && <span className="font-medium text-gray-800 truncate">{title}</span>}
            <span className="ml-auto text-xs text-gray-400 flex-shrink-0">
              {formatDate(new Date(created_at))} {formatTime(created_at)}
            </span>
          </div>
          {lines.map((line) => (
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
