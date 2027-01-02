import React, { useEffect, useState } from 'react';
import { Calendar } from 'lucide-react';
import useAppStore from '@/store/appStore';
import useStudents from '@/hooks/useStudents';
import { useNotification } from '../common/NotificationProvider';
import { formatUAH, kopiykyToInput, parseInputToKopiyky } from '@/utils/financials';
import { hasAnyTax } from '@/utils/taxes';
import { lessonsWordUA } from '@shared/plural';
import { rejectionReason } from '@/utils/ipc';
import { paymentMoment } from '@/utils/payments';
import { DatePickerInput } from '../common/DateTimePicker';
import PackageFields from '../common/PackageFields';
import Modal from './Modal';
import {
  EMPTY_PACKAGE,
  discountLabel,
  fitsPrice,
  packageTotal,
  parsePackage,
  toDiscountInput,
  toPackageDraft,
  type PackageDraft,
} from '@/utils/discounts';
import type { Discount, DiscountInput, Student } from '@/types';

function AddStudentModal() {
  const isOpen = useAppStore((s) => s.modals.addStudent);
  const closeModal = useAppStore((s) => s.closeModal);
  const openModal = useAppStore((s) => s.openModal);
  const selectStudentForSchedule = useAppStore((s) => s.selectStudentForSchedule);
  const settings = useAppStore((s) => s.settings);
  const taxesOn = useAppStore((s) => hasAnyTax(s.taxRates));
  const { addStudent } = useStudents();
  const { showToast } = useNotification();

  const [name, setName] = useState('');
  const [priceStr, setPriceStr] = useState('');
  const [balanceStr, setBalanceStr] = useState('');
  const [paidOn, setPaidOn] = useState<Date | null>(null);
  const [isExcluded, setIsExcluded] = useState(false);
  const [packages, setPackages] = useState<PackageDraft[]>([]);
  const [taxExempt, setTaxExempt] = useState(false);
  const [globalDiscounts, setGlobalDiscounts] = useState<Discount[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || settings.defaultPrice === null) return;
    setPriceStr(kopiykyToInput(settings.defaultPrice));
    setBalanceStr(String(settings.defaultBalance || ''));
  }, [isOpen, settings]);

  // A global package prices the starting balance too, so it has to be known here
  useEffect(() => {
    if (!isOpen) return;
    window.electron
      .getGlobalDiscounts()
      .then(setGlobalDiscounts)
      .catch(() => setGlobalDiscounts([]));
  }, [isOpen]);

  // Without a price there is nothing to price a payment or a package with
  const hasPrice = priceStr.trim() !== '';
  const priceKopiyky = hasPrice ? parseInputToKopiyky(priceStr) : null;
  const balance = balanceStr.trim() === '' ? 0 : Number(balanceStr);
  const forPrice = globalDiscounts.filter((d) => fitsPrice(d, priceKopiyky));
  const active = forPrice.filter((d) => d.is_active && !d.is_template);
  // A package for this very price replaces a percent on the same number of lessons
  const forEverybody = active.filter(
    (d) =>
      d.for_price !== null ||
      !active.some((p) => p.for_price !== null && p.lessons_count === d.lessons_count),
  );
  const templates = forPrice.filter(
    (d) => d.is_template && !packages.some((p) => Number(p.count) === d.lessons_count),
  );

  // What the starting balance is recorded as: a package from this form when the
  // count matches it, else a common one, else price × lessons. The ledger
  // applies the same rule to any payment.
  const own = packages
    .map((p) => parsePackage(p, priceKopiyky))
    .find((p) => typeof p !== 'string' && p.lessonsCount === balance);
  const common = forEverybody.find((d) => d.lessons_count === balance);
  const discount =
    own && typeof own !== 'string' ? own : common ? toDiscountInput(common) : undefined;
  const paymentTotal =
    balance > 0 && priceKopiyky !== null
      ? discount
        ? packageTotal(discount, priceKopiyky)
        : priceKopiyky * balance
      : null;

  const validate = (): { balance: number; discounts: DiscountInput[] } | null => {
    if (!name.trim()) return fail("Введіть ім'я учня");
    if (hasPrice && priceKopiyky === null) return fail('Введіть коректну ціну');
    if (!Number.isInteger(balance) || balance < 0) {
      return fail('Початковий баланс: ціле число уроків, не менше 0');
    }
    if (balance > 0 && priceKopiyky === null) {
      return fail('Вкажіть ціну уроку: початковий баланс запишеться як оплата');
    }
    const discounts: DiscountInput[] = [];
    for (const draft of packages.filter((p) => p.count.trim() || p.value.trim())) {
      const parsed = parsePackage(draft, priceKopiyky);
      if (typeof parsed === 'string') return fail(parsed);
      if (discounts.some((d) => d.lessonsCount === parsed.lessonsCount)) {
        return fail(
          `Два пакети на ${parsed.lessonsCount} ${lessonsWordUA(parsed.lessonsCount)}, залиште один`,
        );
      }
      discounts.push(parsed);
    }
    return { balance, discounts };
  };

  const fail = (message: string) => {
    setError(message);
    return null;
  };

  const createStudent = async (): Promise<Student | null> => {
    const input = validate();
    if (!input) return null;

    setLoading(true);
    setError(null);
    try {
      const student = await addStudent(
        name.trim(),
        input.balance,
        priceKopiyky,
        taxesOn && taxExempt,
        input.discounts,
        { paidAt: paymentMoment(paidOn ?? new Date()), isExcluded },
      );
      showToast(`Учня "${name.trim()}" додано!`, 'success');
      return student;
    } catch (err) {
      const reason = rejectionReason(err);
      if (reason) setError(reason);
      else showToast('Помилка при додаванні учня!', 'error');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (await createStudent()) handleClose();
  };

  const handleCreateWithSchedule = async () => {
    const student = await createStudent();
    if (!student) return;
    handleClose();
    selectStudentForSchedule(student);
    openModal('schedule');
  };

  const handlePriceChange = (value: string) => {
    setPriceStr(value);
    // The balance and the package hang on the price, so they go with it
    if (value.trim() === '') {
      setBalanceStr('');
      setPackages([]);
    }
  };

  const handleClose = () => {
    setName('');
    setPriceStr('');
    setBalanceStr('');
    setPaidOn(null);
    setIsExcluded(false);
    setPackages([]);
    setTaxExempt(false);
    setError(null);
    closeModal('addStudent');
  };

  const inputClass =
    'w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent disabled:bg-gray-50 disabled:text-gray-400';

  const chipClass =
    'px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg transition-colors disabled:opacity-50';

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Додати учня" size="sm">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">Ім'я учня *</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
            placeholder="Ім'я учня"
            autoFocus
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">Ціна за урок (₴)</label>
          <input
            type="text"
            inputMode="decimal"
            value={priceStr}
            onChange={(e) => handlePriceChange(e.target.value)}
            onFocus={(e) => e.target.select()}
            className={inputClass}
            placeholder="350.00"
          />
          <p className="text-xs text-gray-500 mt-1">Можна змінити пізніше.</p>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Початковий баланс (уроків)
          </label>
          <input
            type="text"
            inputMode="numeric"
            value={balanceStr}
            onChange={(e) => setBalanceStr(e.target.value)}
            onFocus={(e) => e.target.select()}
            className={inputClass}
            placeholder="0"
            disabled={!hasPrice}
          />
          <p className="text-xs text-gray-500 mt-1">
            {paymentTotal !== null
              ? `Запишеться як оплата: ${balance} ${lessonsWordUA(balance)} на ${formatUAH(paymentTotal)}`
              : 'Вже оплачені уроки. Запишуться як оплата за ціною уроку.'}
          </p>
          {paymentTotal !== null && (
            <div className="mt-3 space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Дата оплати</label>
                <DatePickerInput
                  value={paidOn ?? new Date()}
                  onChange={setPaidOn}
                  maxDate={new Date()}
                />
              </div>
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isExcluded}
                  onChange={(e) => setIsExcluded(e.target.checked)}
                  className="w-4 h-4 rounded"
                />
                <span className="text-sm text-gray-700">
                  Не враховувати в доходах (оплачено до початку обліку)
                </span>
              </label>
            </div>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Пакети зі знижкою (необов'язково)
          </label>
          {forEverybody.length > 0 && (
            <p className="text-xs text-gray-500 mb-2">
              Вже діють для всіх: {forEverybody.map(discountLabel).join('; ')}
            </p>
          )}
          <div className="space-y-2">
            {packages.map((draft, index) => (
              <PackageFields
                key={index}
                value={draft}
                onChange={(next) => setPackages(packages.map((p, i) => (i === index ? next : p)))}
                onRemove={() => setPackages(packages.filter((_, i) => i !== index))}
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-2 mt-2">
            <button
              type="button"
              onClick={() => setPackages([...packages, EMPTY_PACKAGE])}
              disabled={!hasPrice}
              className={chipClass}
            >
              + {packages.length > 0 ? 'Ще пакет' : 'Пакет'}
            </button>
            {templates.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setPackages([...packages, toPackageDraft(d)])}
                disabled={!hasPrice}
                className={chipClass}
              >
                + {discountLabel(d)}
              </button>
            ))}
          </div>
        </div>

        {taxesOn && (
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={taxExempt}
              onChange={(e) => setTaxExempt(e.target.checked)}
              className="w-4 h-4 rounded"
            />
            <span className="text-sm text-gray-700">Не враховувати податки</span>
          </label>
        )}

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={handleCreateWithSchedule}
          disabled={loading}
          className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
        >
          <Calendar size={16} /> Додати й створити розклад
        </button>

        <div className="flex gap-3 pt-2">
          <button
            type="button"
            onClick={handleClose}
            disabled={loading}
            className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Скасувати
          </button>
          <button
            type="submit"
            disabled={loading}
            className="flex-1 px-4 py-2 bg-green-500 hover:bg-green-600 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
          >
            {loading ? 'Додавання...' : 'Додати'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default AddStudentModal;
