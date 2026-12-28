import { useState } from 'react';
import useAppStore from '@/store/appStore';
import { MonthPickerInput } from '../common/DateTimePicker';
import { useNotification } from '../common/NotificationProvider';
import { formatUAH, kopiykyToInput, parseInputToKopiyky } from '@/utils/financials';
import { formatDate } from '@/utils/dateHelpers';
import { submitOnEnter } from '@/utils/keyboard';
import { FIRST_MONTH, monthOf, monthStart, nextMonth, rateAt, TAXES } from '@/utils/taxes';
import Modal from './Modal';
import type { TaxKind } from '@/types';

const HINTS: Record<TaxKind, string> = {
  single: '5% від доходу: ставка для ФОП 3 групи без ПДВ.',
  military: '1% від доходу для ФОП 3 групи.',
  esv: 'Щомісяця, навіть без уроків. Мінімум: 22% від мінімальної зарплати.',
};

const DEFAULT_VALUE: Record<TaxKind, string> = { single: '5', military: '1', esv: '' };

const fieldClass =
  'px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent';

const formatRate = (tax: TaxKind, value: number) => {
  if (value === 0) return 'не сплачую';
  return tax === 'esv' ? `${formatUAH(value)} на місяць` : `${String(value).replace('.', ',')}%`;
};

const monthGenitive = (month: string) => formatDate(monthStart(month), 'MMMM yyyy');

function parseRate(tax: TaxKind, str: string): number | null {
  if (tax === 'esv') return parseInputToKopiyky(str) || null;
  const cleaned = str.replace(/[\s%]/g, '').replace(',', '.');
  const value = /^\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : 0;
  return value > 0 && value <= 100 ? value : null;
}

function TaxSection({ tax, label }: { tax: TaxKind; label: string }) {
  const taxRates = useAppStore((s) => s.taxRates);
  const setTaxRate = useAppStore((s) => s.setTaxRate);
  const deleteTaxRate = useAppStore((s) => s.deleteTaxRate);
  const { showToast, showConfirm } = useNotification();

  const [form, setForm] = useState<'rate' | 'off' | null>(null);
  const [valueStr, setValueStr] = useState('');
  const [month, setMonth] = useState<Date | null>(null);
  const [saving, setSaving] = useState(false);

  const thisMonth = monthOf(new Date());
  const current = rateAt(taxRates, tax, thisMonth);
  const rows = taxRates.filter((r) => r.tax === tax);

  // Off is picked by the last month that is paid, so it starts a month later
  const from = month && (form === 'off' ? nextMonth(month) : monthOf(month));
  const following = from ? rows.find((r) => r.month > from) : undefined;

  const open = (next: 'rate' | 'off') => {
    setForm(next);
    setMonth(new Date());
    if (!current) setValueStr(DEFAULT_VALUE[tax]);
    else setValueStr(tax === 'esv' ? kopiykyToInput(current) : String(current));
  };

  const save = async () => {
    if (saving) return;
    const value = form === 'off' ? 0 : parseRate(tax, valueStr);
    if (value === null) {
      showToast(tax === 'esv' ? 'Введіть коректну суму' : 'Введіть коректний відсоток', 'error');
      return;
    }
    if (!from) {
      showToast('Вкажіть місяць', 'error');
      return;
    }
    setSaving(true);
    try {
      await setTaxRate(tax, from, value);
      showToast('Збережено', 'success');
      setForm(null);
    } catch {
      showToast('Помилка при збереженні!', 'error');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (rowMonth: string) => {
    const confirmed = await showConfirm({
      title: 'Прибрати зміну?',
      message: `Місяці, де вона діяла, рахуватимуться ${rowMonth === rows[0].month ? 'без цього податку' : 'за попередньою ставкою'}. Сплачені квартали не зміняться.`,
      confirmLabel: 'Прибрати',
      cancelLabel: 'Скасувати',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await deleteTaxRate(tax, rowMonth);
    } catch {
      showToast('Помилка при збереженні!', 'error');
    }
  };

  return (
    <div className="border border-gray-200 rounded-lg p-4 space-y-3">
      <div className="flex items-center gap-3">
        <h3 className="font-semibold text-gray-800">{label}</h3>
        <span className={`ml-auto text-sm ${current ? 'text-gray-800' : 'text-gray-400'}`}>
          {formatRate(tax, current)}
        </span>
      </div>

      {rows.length > 0 && (
        <ul className="text-sm text-gray-600 space-y-1">
          {rows.map((row) => (
            <li key={row.month} className="flex items-center gap-2">
              <span>
                {row.month === FIRST_MONTH ? 'З самого початку' : `З ${monthGenitive(row.month)}`}:{' '}
                {formatRate(tax, row.value)}
              </span>
              {row.month > thisMonth && (
                <span className="text-xs text-blue-700 bg-blue-50 px-1.5 rounded">заплановано</span>
              )}
              <button
                type="button"
                onClick={() => void remove(row.month)}
                title="Прибрати цю зміну"
                className="ml-auto px-1 text-gray-400 hover:text-red-500"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {form === null ? (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => open('rate')}
            className="px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg"
          >
            {current ? 'Змінити' : 'Сплачую'}
          </button>
          {current > 0 && (
            <button
              type="button"
              onClick={() => open('off')}
              className="px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg"
            >
              Більше не сплачую
            </button>
          )}
        </div>
      ) : (
        <div
          className="space-y-3 border-t border-gray-100 pt-3"
          onKeyDown={submitOnEnter(() => void save())}
        >
          {form === 'rate' && (
            <div className="flex items-center gap-2 text-sm text-gray-600">
              <span className="w-24">{tax === 'esv' ? 'Сума' : 'Ставка'}</span>
              <input
                type="text"
                inputMode="decimal"
                value={valueStr}
                onChange={(e) => setValueStr(e.target.value)}
                onFocus={(e) => e.target.select()}
                placeholder={tax === 'esv' ? '0.00' : '0'}
                className={`w-40 ${fieldClass}`}
                autoFocus
              />
              {tax === 'esv' ? '₴ на місяць' : '%'}
            </div>
          )}
          <div className="flex items-center gap-2 text-sm text-gray-600">
            <span className={form === 'off' ? '' : 'w-24'}>
              {form === 'off' ? 'Останній місяць, за який сплачую' : 'Діє з'}
            </span>
            <MonthPickerInput value={month} onChange={setMonth} className={`w-40 ${fieldClass}`} />
          </div>
          {form === 'rate' && <p className="text-xs text-gray-400">{HINTS[tax]}</p>}
          {from && from < thisMonth && (
            <p className="text-xs text-amber-700">
              Податки перерахуються з {monthGenitive(from)}, крім сплачених кварталів.
            </p>
          )}
          {following && (
            <p className="text-xs text-amber-700">
              {form === 'off'
                ? `Зміни після цього місяця буде прибрано, перша з них з ${monthGenitive(following.month)}.`
                : `Діятиме до наступної зміни, вона з ${monthGenitive(following.month)}.`}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setForm(null)}
              className="px-3 py-1.5 text-sm border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50"
            >
              Скасувати
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="px-3 py-1.5 text-sm bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium disabled:opacity-50"
            >
              Зберегти
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function TaxSettingsModal() {
  const isOpen = useAppStore((s) => s.modals.taxSettings);
  const closeModal = useAppStore((s) => s.closeModal);

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => closeModal('taxSettings')}
      title="Налаштування податків"
      size="sm"
    >
      <div className="space-y-4">
        <p className="text-sm text-gray-500">
          Кожна зміна діє з вибраного місяця, попередні місяці залишаються як були.
        </p>
        {TAXES.map(({ key, label }) => (
          <TaxSection key={key} tax={key} label={label} />
        ))}
      </div>
    </Modal>
  );
}

export default TaxSettingsModal;
