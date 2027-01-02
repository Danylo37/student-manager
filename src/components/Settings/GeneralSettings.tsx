import { useState } from 'react';
import useAppStore from '@/store/appStore';
import { useNotification } from '../common/NotificationProvider';
import { kopiykyToInput, parseInputToKopiyky } from '@/utils/financials';
import type { AppSettings, Theme } from '@/types';

const THEMES: { value: Theme; label: string; color: string }[] = [
  { value: 'default', label: 'Синя', color: 'rgb(59 130 246)' },
  { value: 'purple', label: 'Фіолетова', color: 'rgb(147 51 234)' },
];

const HOURS = Array.from({ length: 25 }, (_, hour) => hour);
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

const fieldClass =
  'px-4 py-2 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent disabled:bg-gray-50 disabled:text-gray-400';

/** Every change is saved at once; a value that makes no sense is only marked. */
function GeneralSettings() {
  const settings = useAppStore((s) => s.settings);
  const saveSettings = useAppStore((s) => s.saveSettings);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const { showToast } = useNotification();

  const [priceStr, setPriceStr] = useState(
    settings.defaultPrice === null ? '' : kopiykyToInput(settings.defaultPrice),
  );
  const [balanceStr, setBalanceStr] = useState(String(settings.defaultBalance || ''));

  const parsePrice = (str: string) => (str.trim() === '' ? null : parseInputToKopiyky(str));
  const priceInvalid = priceStr.trim() !== '' && parsePrice(priceStr) === null;
  const balanceInvalid = !/^\d{0,3}$/.test(balanceStr.trim());

  const save = (changes: Partial<AppSettings>) =>
    saveSettings(changes).catch(() => showToast('Помилка при збереженні!', 'error'));

  const changePrice = (str: string) => {
    setPriceStr(str);
    const price = parsePrice(str);
    if (price !== null || str.trim() === '') void save({ defaultPrice: price });
  };

  const changeBalance = (str: string) => {
    setBalanceStr(str);
    if (/^\d{0,3}$/.test(str.trim())) void save({ defaultBalance: Number(str) });
  };

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h3 className="font-semibold text-gray-800">Новий учень</h3>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm text-gray-600 mb-1">Ціна за урок (₴)</label>
            <input
              type="text"
              inputMode="decimal"
              value={priceStr}
              onChange={(e) => changePrice(e.target.value)}
              onFocus={(e) => e.target.select()}
              className={`w-full ${fieldClass}`}
              placeholder="не вказано"
            />
            {priceInvalid && <p className="text-xs text-red-600 mt-1">Введіть коректну ціну</p>}
          </div>
          <div>
            <label className="block text-sm text-gray-600 mb-1">Початковий баланс (уроків)</label>
            <input
              type="text"
              inputMode="numeric"
              value={balanceStr}
              onChange={(e) => changeBalance(e.target.value)}
              onFocus={(e) => e.target.select()}
              className={`w-full ${fieldClass}`}
              placeholder="0"
              disabled={settings.defaultPrice === null}
            />
            {balanceInvalid && (
              <p className="text-xs text-red-600 mt-1">Введіть ціле число уроків</p>
            )}
          </div>
        </div>
        <p className="text-xs text-gray-500">
          Підставиться у форму нового учня, там це можна змінити. Баланс запишеться як оплата.
        </p>
      </section>

      <section className="space-y-3">
        <h3 className="font-semibold text-gray-800">Години роботи</h3>
        <div className="flex items-center gap-3 text-sm text-gray-600">
          з
          <select
            value={settings.workFrom}
            onChange={(e) => void save({ workFrom: Number(e.target.value) })}
            className={`w-28 ${fieldClass}`}
          >
            {HOURS.filter((hour) => hour < settings.workTo).map((hour) => (
              <option key={hour} value={hour}>
                {hourLabel(hour)}
              </option>
            ))}
          </select>
          до
          <select
            value={settings.workTo}
            onChange={(e) => void save({ workTo: Number(e.target.value) })}
            className={`w-28 ${fieldClass}`}
          >
            {HOURS.filter((hour) => hour > settings.workFrom).map((hour) => (
              <option key={hour} value={hour}>
                {hourLabel(hour)}
              </option>
            ))}
          </select>
        </div>
        <p className="text-xs text-gray-500">
          Однакові для всіх днів. Урок в інший час теж можна поставити, застосунок перепитає.
        </p>
      </section>

      <section className="space-y-3">
        <h3 className="font-semibold text-gray-800">Тема</h3>
        <div className="flex gap-3">
          {THEMES.map(({ value, label, color }) => (
            <button
              key={value}
              type="button"
              onClick={() => setTheme(value)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg border text-sm transition-colors ${
                theme === value
                  ? 'border-blue-500 bg-blue-50 text-blue-700 font-medium'
                  : 'border-gray-300 text-gray-700 hover:bg-gray-50'
              }`}
            >
              <span className="w-4 h-4 rounded-full" style={{ backgroundColor: color }} />
              {label}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

export default GeneralSettings;
