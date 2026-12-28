import React, { useEffect, useState } from 'react';
import useAppStore from '@/store/appStore';
import { useNotification } from '../common/NotificationProvider';
import PaymentChanges from '../Finance/PaymentChanges';
import { formatUAH, kopiykyToInput, parseInputToKopiyky } from '@/utils/financials';
import { quarterLabel, sameAmounts, TAXES, taxChangeRow, totalOf } from '@/utils/taxes';
import Modal from './Modal';
import type { TaxAmounts, TaxChange, TaxPayment } from '@/types';

interface TaxPaymentModalProps {
  quarter: string;
  /** What the app counts for the quarter now. */
  calculated: TaxAmounts;
  payment: TaxPayment | null;
  onClose: () => void;
}

function TaxPaymentModal({ quarter, calculated, payment, onClose }: TaxPaymentModalProps) {
  const saveTaxPayment = useAppStore((s) => s.saveTaxPayment);
  const deleteTaxPayment = useAppStore((s) => s.deleteTaxPayment);
  const { showToast, showConfirm } = useNotification();

  const initial = payment?.paid ?? calculated;
  const [values, setValues] = useState({
    single: kopiykyToInput(initial.single),
    military: kopiykyToInput(initial.military),
    esv: kopiykyToInput(initial.esv),
  });
  const [note, setNote] = useState(payment?.note ?? '');
  const [changes, setChanges] = useState<TaxChange[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.electron
      .getTaxChanges()
      .then((all) => setChanges(all.filter((c) => c.quarter === quarter)))
      .catch(console.error);
  }, [quarter]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setLoading(true);
    setError(null);
    try {
      await action();
      showToast(done, 'success');
      onClose();
    } catch {
      setError('Не вдалося зберегти зміни');
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const single = parseInputToKopiyky(values.single);
    const military = parseInputToKopiyky(values.military);
    const esv = parseInputToKopiyky(values.esv);
    if (single === null || military === null || esv === null) {
      return setError('Введіть коректні суми');
    }
    const paid = { single, military, esv };
    void run(
      () => saveTaxPayment(quarter, { paid, calculated, note }),
      payment ? 'Зміни збережено' : 'Квартал позначено сплаченим',
    );
  };

  const handleDelete = async () => {
    const confirmed = await showConfirm({
      title: 'Зняти позначку?',
      message: `Податки за ${quarterLabel(quarter)} знову рахуватимуться за ставками: ${formatUAH(totalOf(calculated))}.`,
      confirmLabel: 'Зняти',
      cancelLabel: 'Скасувати',
      danger: true,
    });
    if (confirmed) await run(() => deleteTaxPayment(quarter), 'Позначку знято');
  };

  return (
    <Modal isOpen onClose={onClose} title={`Податки, ${quarterLabel(quarter)}`} size="sm">
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-gray-500">
          Вкажіть, скільки сплачено насправді. Ці суми закріпляться: нові ставки і зміни в оплатах
          їх не змінять.
        </p>

        {TAXES.map(({ key, label }) => (
          <div key={key} className="flex items-center gap-3">
            <label htmlFor={`tax-${key}`} className="flex-1">
              <span className="block text-sm font-medium text-gray-700">{label}</span>
              <span className="block text-xs text-gray-400">
                розраховано {formatUAH(calculated[key])}
              </span>
            </label>
            <input
              id={`tax-${key}`}
              type="text"
              inputMode="decimal"
              value={values[key]}
              onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
              onFocus={(e) => e.target.select()}
              className="w-36 px-3 py-2 border border-gray-300 rounded-lg text-right focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
            <span className="text-gray-500 text-sm">₴</span>
          </div>
        ))}

        {payment && !sameAmounts(payment.calculated, calculated) && (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 text-sm px-4 py-3 rounded">
            Коли ви позначили квартал, розрахунок був {formatUAH(totalOf(payment.calculated))},
            тепер {formatUAH(totalOf(calculated))}. Перевірте, чи не треба доплатити. Якщо все
            гаразд, натисніть «Зберегти».
          </div>
        )}

        <div>
          <label htmlFor="tax-note" className="block text-sm font-medium text-gray-700 mb-2">
            Коментар
          </label>
          <input
            id="tax-note"
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={300}
            className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            placeholder="Необов'язково"
          />
        </div>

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
              className="px-3 py-2 text-sm whitespace-nowrap border border-red-300 text-red-600 rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50"
            >
              Зняти позначку
            </button>
          )}
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-3 py-2 text-sm border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Скасувати
          </button>
          <button
            type="submit"
            disabled={loading}
            className="px-3 py-2 text-sm bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
          >
            {payment ? 'Зберегти' : 'Сплачено'}
          </button>
        </div>

        {changes.length > 0 && (
          <div className="pt-2 border-t border-gray-100">
            <PaymentChanges changes={changes.map((c) => ({ ...taxChangeRow(c), title: null }))} />
          </div>
        )}
      </form>
    </Modal>
  );
}

export default TaxPaymentModal;
