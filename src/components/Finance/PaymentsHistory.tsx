import { useEffect, useMemo, useState } from 'react';
import { History, Pencil, Plus, Search } from 'lucide-react';
import useAppStore from '@/store/appStore';
import { formatUAH, getDateRangeForPeriod } from '@/utils/financials';
import { formatDate, formatTime } from '@/utils/dateHelpers';
import { matchesPayment, paymentChangeRow, signedLessons } from '@/utils/payments';
import { taxChangeRow } from '@/utils/taxes';
import { lessonsWordUA } from '@shared/plural';
import Modal from '../Modals/Modal';
import PaymentModal from '../Modals/PaymentModal';
import PaymentChanges from './PaymentChanges';
import type { BalanceHistoryEntry, ChangeRow } from '@/types';

function PaymentRow({ entry, onOpen }: { entry: BalanceHistoryEntry; onOpen: () => void }) {
  const isCorrection = entry.lessons === 0;
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!entry.has_money}
      title={entry.has_money ? 'Змінити або видалити' : 'Запис без грошей у касі'}
      className="group w-full flex items-center gap-3 py-2 px-2 text-sm text-left rounded enabled:hover:bg-gray-50"
    >
      <div className="w-28 text-xs text-gray-400 flex-shrink-0">
        {formatDate(new Date(entry.paid_at))} {formatTime(entry.paid_at)}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-gray-800 truncate">{entry.student_name}</span>
          {!!entry.is_excluded && (
            <span className="text-xs text-gray-500 bg-gray-100 px-1.5 rounded flex-shrink-0">
              не дохід
            </span>
          )}
          {!!entry.is_edited && (
            <span className="text-xs text-amber-700 bg-amber-50 px-1.5 rounded flex-shrink-0">
              змінено
            </span>
          )}
        </div>
        {entry.note && <div className="text-xs text-gray-400 truncate">{entry.note}</div>}
      </div>
      <div className={`w-28 text-right ${entry.lessons < 0 ? 'text-red-500' : 'text-gray-600'}`}>
        {!isCorrection && signedLessons(entry.lessons)}
      </div>
      <div className="w-28 text-right font-semibold text-gray-700">
        {entry.amount != null ? (
          formatUAH(entry.amount)
        ) : (
          <span className="text-xs font-normal text-gray-400">без ціни</span>
        )}
      </div>
      <Pencil size={14} className="text-gray-400 opacity-0 group-enabled:group-hover:opacity-100" />
    </button>
  );
}

/** Payments, refunds and corrections: of the period on screen, or found among all of them. */
function PaymentsHistory({ entries }: { entries: BalanceHistoryEntry[] }) {
  const dataVersion = useAppStore((s) => s.dataVersion);
  const [query, setQuery] = useState('');
  const [all, setAll] = useState<BalanceHistoryEntry[] | null>(null);
  const [opened, setOpened] = useState<BalanceHistoryEntry | 'correction' | null>(null);
  const [changes, setChanges] = useState<ChangeRow[] | null>(null);

  const searching = query.trim() !== '';

  useEffect(() => {
    if (!searching) return;
    const { start, end } = getDateRangeForPeriod('all');
    window.electron.getBalanceHistory(start, end).then(setAll).catch(console.error);
  }, [searching, dataVersion]);

  const shown = useMemo(
    () => (searching ? (all ?? []).filter((e) => matchesPayment(e, query)) : entries),
    [searching, all, query, entries],
  );
  const lessons = shown.reduce((sum, e) => sum + e.lessons, 0);
  const income = shown.reduce((sum, e) => sum + e.income, 0);

  const openChanges = async () => {
    const [payments, taxes] = await Promise.all([
      window.electron.getPaymentChanges(),
      window.electron.getTaxChanges(),
    ]);
    setChanges(
      [...payments.map(paymentChangeRow), ...taxes.map(taxChangeRow)].sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      ),
    );
  };

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5">
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <h2 className="text-sm font-semibold text-gray-600">Історія оплат</h2>
        {shown.length > 0 && (
          <span className="text-xs text-gray-400">
            {lessons} {lessonsWordUA(Math.abs(lessons))}, дохід {formatUAH(income)}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOpened('correction')}
            className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-200 text-gray-700 rounded-lg hover:bg-gray-50"
          >
            <Plus size={14} /> Коригування
          </button>
          <button
            type="button"
            onClick={() => void openChanges()}
            className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-200 text-gray-700 rounded-lg hover:bg-gray-50"
          >
            <History size={14} /> Журнал змін
          </button>
        </div>
      </div>

      <div className="relative mb-2">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Пошук за весь час: ім'я, сума, дата (05.12 або 12.2026), коментар"
          className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      <div className="max-h-96 overflow-y-auto divide-y divide-gray-50">
        {shown.map((entry) => (
          <PaymentRow key={entry.id} entry={entry} onOpen={() => setOpened(entry)} />
        ))}
        {shown.length === 0 && (!searching || all) && (
          <p className="py-6 text-center text-sm text-gray-400">
            {searching ? 'Нічого не знайдено' : 'Оплат за цей період немає'}
          </p>
        )}
      </div>

      {opened && (
        <PaymentModal
          payment={opened === 'correction' ? null : opened}
          onClose={() => setOpened(null)}
        />
      )}
      <Modal
        isOpen={changes !== null}
        onClose={() => setChanges(null)}
        title="Журнал змін"
        size="md"
      >
        {changes?.length ? (
          <PaymentChanges changes={changes} />
        ) : (
          <p className="text-sm text-gray-500">Оплати і податки ще не змінювали.</p>
        )}
      </Modal>
    </div>
  );
}

export default PaymentsHistory;
