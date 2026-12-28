import React, { useEffect, useState } from 'react';
import useAppStore from '@/store/appStore';
import { useNotification } from '../common/NotificationProvider';
import { DatePickerInput } from '../common/DateTimePicker';
import PaymentChanges from '../Finance/PaymentChanges';
import { formatUAH, kopiykyToInput, parseInputToKopiyky } from '@/utils/financials';
import { hasAnyTax, quarterLabel, quarterOf } from '@/utils/taxes';
import { formatDate, isSameDayAs } from '@/utils/dateHelpers';
import { paymentChangeRow, pastQuarters, paymentMoment, signedLessons } from '@/utils/payments';
import { rejectionReason } from '@/utils/ipc';
import Modal from './Modal';
import type { BalanceHistoryEntry, PaymentChange } from '@/types';

interface PaymentModalProps {
  /** null writes a new correction of the income. */
  payment: BalanceHistoryEntry | null;
  onClose: () => void;
}

function PaymentModal({ payment, onClose }: PaymentModalProps) {
  const loadStudents = useAppStore((s) => s.loadStudents);
  const loadLessons = useAppStore((s) => s.loadLessons);
  const taxesOn = useAppStore((s) => hasAnyTax(s.taxRates));
  const taxPayments = useAppStore((s) => s.taxPayments);
  const { showToast, showConfirm } = useNotification();

  const isCorrection = !payment || payment.lessons === 0;
  const isRefund = !!payment && payment.lessons < 0;
  const paidAt = payment ? new Date(payment.paid_at) : new Date();

  const [negative, setNegative] = useState((payment?.amount ?? 0) < 0);
  const [amountStr, setAmountStr] = useState(
    payment?.amount != null ? kopiykyToInput(Math.abs(payment.amount)) : '',
  );
  const [day, setDay] = useState<Date | null>(paidAt);
  const [note, setNote] = useState(payment?.note ?? '');
  const [isExcluded, setIsExcluded] = useState(!!payment?.is_excluded);
  const [isTaxed, setIsTaxed] = useState(!payment?.is_tax_exempt);
  const [changes, setChanges] = useState<PaymentChange[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const paymentId = payment?.id;
  useEffect(() => {
    if (paymentId === undefined) return;
    window.electron.getPaymentChanges(paymentId).then(setChanges).catch(console.error);
  }, [paymentId]);

  const parsed = parseInputToKopiyky(amountStr);
  const amount = parsed === null ? null : negative ? -parsed : parsed;
  const dateChanged = !!day && !isSameDayAs(day, paidAt);
  const moneyChanged =
    !payment ||
    dateChanged ||
    amount !== payment.amount ||
    isExcluded !== !!payment.is_excluded ||
    isTaxed === !!payment.is_tax_exempt;
  const quarters = pastQuarters([paidAt, day ?? paidAt]);
  const paidQuarters = taxPayments
    .map((p) => p.quarter)
    .filter((q) => q === quarterOf(paidAt) || q === quarterOf(day ?? paidAt));
  const taxesChange =
    taxesOn && [paidAt, day ?? paidAt].some((date) => !paidQuarters.includes(quarterOf(date)));

  const run = async (action: () => Promise<unknown>, done: string) => {
    setLoading(true);
    setError(null);
    try {
      await action();
      await Promise.all([loadStudents(), loadLessons()]);
      showToast(done, 'success');
      onClose();
    } catch (err) {
      setError(rejectionReason(err) ?? 'Не вдалося зберегти зміни');
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (amount === null) return setError('Введіть коректну суму');
    if (!day) return setError('Вкажіть дату');
    if (!payment) {
      const correction = { amount, paidAt: paymentMoment(day), isTaxExempt: !isTaxed, note };
      void run(() => window.electron.addCorrection(correction), 'Коригування додано');
      return;
    }
    const edited = {
      amount,
      paidAt: dateChanged ? paymentMoment(day, paidAt) : undefined,
      isTaxExempt: !isTaxed,
      isExcluded,
      note,
    };
    void run(() => window.electron.editPayment(payment.id, edited), 'Зміни збережено');
  };

  const handleDelete = async () => {
    if (!payment) return;
    const what = isCorrection ? 'Коригування' : isRefund ? 'Повернення' : 'Оплату';
    const effect = isCorrection
      ? ''
      : isRefund
        ? ' Зняті уроки повернуться на баланс.'
        : ' Уроки, оплачені з неї, стануть неоплаченими, якщо немає іншої оплати.';
    const past = pastQuarters([paidAt]);
    const confirmed = await showConfirm({
      title: `Видалити ${what.toLowerCase()}?`,
      message: `${what} на ${formatUAH(Math.abs(payment.amount ?? 0))} буде видалено, запис залишиться в журналі змін.${effect}${past ? ` Зміниться дохід за ${past}.` : ''}`,
      confirmLabel: 'Видалити',
      cancelLabel: 'Скасувати',
      danger: true,
    });
    if (confirmed) await run(() => window.electron.deletePayment(payment.id), 'Видалено');
  };

  const inputClass =
    'w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent disabled:bg-gray-50 disabled:text-gray-400';
  const title = !payment
    ? 'Нове коригування'
    : isCorrection
      ? 'Коригування доходу'
      : isRefund
        ? 'Повернення'
        : 'Оплата';

  return (
    <Modal isOpen onClose={onClose} title={title} size="sm">
      <form onSubmit={handleSubmit} className="space-y-4">
        {isCorrection ? (
          <p className="text-sm text-gray-500">
            Змінює дохід, але не баланс учнів: наприклад, оплата поза застосунком або розбіжність зі
            звітом.
          </p>
        ) : (
          <div className="text-gray-800">
            <span className="font-bold">{payment.student_name}</span>,{' '}
            {signedLessons(payment.lessons)}
          </div>
        )}

        {isCorrection && (
          <div className="grid grid-cols-2 gap-2">
            {[false, true].map((value) => (
              <button
                key={String(value)}
                type="button"
                onClick={() => setNegative(value)}
                className={`px-3 py-2 rounded-lg text-sm font-medium border ${
                  negative === value
                    ? 'bg-blue-500 border-blue-500 text-white'
                    : 'border-gray-300 text-gray-700 hover:bg-gray-50'
                }`}
              >
                {value ? 'Зменшити дохід' : 'Збільшити дохід'}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Сума (₴)</label>
            <input
              type="text"
              inputMode="decimal"
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              onFocus={(e) => e.target.select()}
              disabled={isRefund}
              placeholder="0.00"
              className={inputClass}
              autoFocus={!payment}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Дата</label>
            <DatePickerInput value={day} onChange={setDay} maxDate={new Date()} />
          </div>
        </div>
        {isRefund && (
          <p className="text-xs text-gray-500">
            Сума повернення дорівнює ціні знятих уроків. Якщо повернули іншу суму, додайте
            коригування.
          </p>
        )}
        {!isRefund && !isCorrection && amount !== payment.amount && (
          <p className="text-xs text-gray-500">
            Ціна уроків із цієї оплати перерахується під нову суму.
          </p>
        )}

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">Коментар</label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={300}
            className={inputClass}
            placeholder="Необов'язково"
          />
        </div>

        {!isRefund && (
          <div className="space-y-2">
            {!isCorrection && (
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isExcluded}
                  onChange={(e) => setIsExcluded(e.target.checked)}
                  className="w-4 h-4 rounded"
                />
                <span className="text-sm text-gray-700">Не враховувати в доходах</span>
              </label>
            )}
            {(taxesOn || !isTaxed) && !isExcluded && (
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isTaxed}
                  onChange={(e) => setIsTaxed(e.target.checked)}
                  className="w-4 h-4 rounded"
                />
                <span className="text-sm text-gray-700">Враховувати в податках</span>
              </label>
            )}
          </div>
        )}

        {moneyChanged && quarters && (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 text-sm px-4 py-3 rounded">
            Зміниться дохід{taxesChange ? ' і податки' : ''} за {quarters}. Якщо звіт уже подано,
            перевірте, чи не треба його уточнити.
            {paidQuarters.length > 0 &&
              ` Податки за ${paidQuarters.map(quarterLabel).join(', ')} позначено сплаченими: закріплені суми залишаться, а різницю буде видно у «Фінансах».`}
          </div>
        )}

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
            {error}
          </div>
        )}

        <div className="flex gap-3 pt-2">
          {payment && (
            <button
              type="button"
              onClick={() => void handleDelete()}
              disabled={loading}
              className="px-4 py-2 bg-red-500 hover:bg-red-600 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
            >
              Видалити
            </button>
          )}
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Скасувати
          </button>
          <button
            type="submit"
            disabled={loading}
            className="px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
          >
            Зберегти
          </button>
        </div>

        {payment && (
          <div className="pt-2 border-t border-gray-100 text-xs text-gray-400">
            Записано {formatDate(new Date(payment.created_at), 'dd.MM.yyyy HH:mm')}
            {changes.length > 0 && (
              <PaymentChanges
                changes={changes.map((c) => ({ ...paymentChangeRow(c), title: null }))}
              />
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}

export default PaymentModal;
