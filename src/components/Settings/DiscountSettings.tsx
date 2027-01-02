import { useCallback, useEffect, useState } from 'react';
import { useNotification } from '../common/NotificationProvider';
import PackageFields from '../common/PackageFields';
import { EMPTY_PACKAGE, discountLabel, parsePackage } from '@/utils/discounts';
import { rejectionReason } from '@/utils/ipc';
import { submitOnEnter } from '@/utils/keyboard';
import type { Discount } from '@/types';

function DiscountSettings() {
  const { showToast, showConfirm } = useNotification();
  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [draft, setDraft] = useState(EMPTY_PACKAGE);
  const [forEverybody, setForEverybody] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => window.electron.getGlobalDiscounts().then(setDiscounts), []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      await load();
    } catch (err) {
      showToast(rejectionReason(err) ?? 'Помилка при збереженні!', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = () => {
    const parsed = parsePackage(draft, null);
    if (typeof parsed === 'string') {
      showToast(parsed, 'error');
      return;
    }
    void run(async () => {
      await window.electron.addDiscount(null, { ...parsed, isTemplate: !forEverybody });
      setDraft(EMPTY_PACKAGE);
    });
  };

  const handleDelete = async (d: Discount) => {
    const confirmed = await showConfirm({
      title: 'Видалити знижку?',
      message: `«${discountLabel(d)}» буде видалено. Минулі оплати та пакети учнів не зміняться.`,
      confirmLabel: 'Видалити',
      cancelLabel: 'Скасувати',
      danger: true,
    });
    if (confirmed) void run(() => window.electron.deleteDiscount(d.id));
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-gray-500">
        Знижка діє, коли учень оплачує рівно стільки уроків. Ціна рахується від ціни учня й
        округлюється до гривні.
      </p>

      <div
        className="border border-gray-200 rounded-lg p-4 space-y-3"
        onKeyDown={submitOnEnter(handleAdd)}
      >
        <PackageFields value={draft} onChange={setDraft} percentOnly />
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={forEverybody}
              onChange={(e) => setForEverybody(e.target.checked)}
              className="w-4 h-4 rounded"
            />
            Для всіх учнів
          </label>
          <button
            type="button"
            onClick={handleAdd}
            disabled={busy}
            className="px-4 py-2 text-sm bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium disabled:opacity-50"
          >
            Додати
          </button>
        </div>
      </div>

      {discounts.length === 0 ? (
        <p className="text-sm text-gray-400">Знижок ще немає.</p>
      ) : (
        <ul className="divide-y divide-gray-100 border border-gray-200 rounded-lg px-4">
          {discounts.map((d) => (
            <li key={d.id} className="flex items-center gap-4 py-2.5 text-sm">
              <span className="flex-1 text-gray-800">{discountLabel(d)}</span>
              <label className="flex items-center gap-2 text-gray-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!d.is_template}
                  onChange={() =>
                    void run(() => window.electron.setDiscountTemplate(d.id, !d.is_template))
                  }
                  disabled={busy}
                  className="w-4 h-4 rounded"
                />
                Для всіх
              </label>
              <button
                type="button"
                onClick={() => void handleDelete(d)}
                disabled={busy}
                title="Видалити знижку"
                className="px-1 text-lg text-gray-400 hover:text-red-500"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="text-xs text-gray-500">
        «Для всіх» діє одразу в кожного учня, але пакет самого учня на таку ж кількість уроків
        важливіший. Без позначки це заготовка: її можна додати учневі однією кнопкою.
      </p>
    </div>
  );
}

export default DiscountSettings;
