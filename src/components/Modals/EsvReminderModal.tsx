import React, { useState } from 'react';
import useAppStore from '@/store/appStore';
import { useNotification } from '../common/NotificationProvider';
import { formatUAH, kopiykyToInput, parseInputToKopiyky } from '@/utils/financials';
import { esvOfWage, esvYearToCheck, MIN_WAGES, monthOf, rateAt } from '@/utils/taxes';
import Modal from './Modal';

// The amount is a part of the mark: a restored copy may bring an old one back
const CHECKED = 'esvChecked';
const mark = (year: number, amount: number) => `${year}:${amount}`;

/** Shown in a new year until the ЄСВ amount is updated for its minimum wage. */
function EsvReminderModal() {
  const taxRates = useAppStore((s) => s.taxRates);
  const amount = rateAt(taxRates, 'esv', monthOf(new Date()));
  const [closed, setClosed] = useState(false);

  const year = esvYearToCheck(taxRates);
  if (year === null || closed || localStorage.getItem(CHECKED) === mark(year, amount)) return null;

  return <EsvForm year={year} current={amount} onClose={() => setClosed(true)} />;
}

interface EsvFormProps {
  year: number;
  current: number; // kopiyky
  onClose: () => void;
}

function EsvForm({ year, current, onClose }: EsvFormProps) {
  const setTaxRate = useAppStore((s) => s.setTaxRate);
  const { showToast } = useNotification();
  const [wageStr, setWageStr] = useState(MIN_WAGES[year] ? kopiykyToInput(MIN_WAGES[year]) : '');
  const [saving, setSaving] = useState(false);

  const wage = parseInputToKopiyky(wageStr);

  const finish = (amount: number) => {
    localStorage.setItem(CHECKED, mark(year, amount));
    onClose();
  };

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!wage) return showToast('Введіть мінімальну зарплату', 'error');
    setSaving(true);
    try {
      await setTaxRate('esv', `${year}-01`, esvOfWage(wage));
      showToast('ЄСВ оновлено', 'success');
      finish(esvOfWage(wage));
    } catch {
      showToast('Помилка при збереженні!', 'error');
      setSaving(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={`ЄСВ у ${year} році`} size="sm">
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-gray-600">
          З 1 січня могла змінитися мінімальна зарплата, а від неї залежить ЄСВ. Зараз у вас{' '}
          {formatUAH(current)} на місяць.
        </p>
        <div>
          <label htmlFor="min-wage" className="block text-sm font-medium text-gray-700 mb-2">
            Мінімальна зарплата у {year} році (₴)
          </label>
          <input
            id="min-wage"
            type="text"
            inputMode="decimal"
            value={wageStr}
            onChange={(e) => setWageStr(e.target.value)}
            onFocus={(e) => e.target.select()}
            placeholder="0.00"
            className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
        </div>
        {!!wage && (
          <p className="text-sm text-gray-800">
            Новий ЄСВ: <b>{formatUAH(esvOfWage(wage))}</b> на місяць з січня. Минулий рік не
            зміниться.
          </p>
        )}
        <div className="flex items-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => finish(current)}
            className="text-sm text-gray-500 hover:text-gray-700 underline whitespace-nowrap"
          >
            Залишити як є
          </button>
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-2 text-sm whitespace-nowrap border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Нагадати пізніше
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-3 py-2 text-sm bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
          >
            Оновити
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default EsvReminderModal;
