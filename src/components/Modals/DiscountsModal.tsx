import { useState, useEffect, useCallback } from 'react';
import useAppStore from '@/store/appStore';
import { useNotification } from '../common/NotificationProvider';
import PackageFields from '../common/PackageFields';
import { formatUAH, pricePerLesson } from '@/utils/financials';
import {
  EMPTY_PACKAGE,
  discountLabel,
  packageTotal,
  parsePackage,
  toDiscountInput,
} from '@/utils/discounts';
import { rejectionReason } from '@/utils/ipc';
import { submitOnEnter } from '@/utils/keyboard';
import Modal from './Modal';
import type { Discount, DiscountInput } from '@/types';

/** What a package costs this student and how much it saves. */
function PackagePrice({ discount, price }: { discount: DiscountInput; price: number | null }) {
  if (price === null && discount.percent !== null) return null;
  const total = packageTotal(discount, price ?? 0);
  const saving = price === null ? 0 : price * discount.lessonsCount - total;
  return (
    <span className="text-sm text-gray-500">
      {discount.percent !== null && `${formatUAH(total)}, `}
      {formatUAH(pricePerLesson(total, discount.lessonsCount))}/урок
      {saving > 0 && <span className="text-green-600 ml-2">економія {formatUAH(saving)}</span>}
    </span>
  );
}

function DiscountsModal() {
  const isOpen = useAppStore((s) => s.modals.discounts);
  const closeModal = useAppStore((s) => s.closeModal);
  const openModal = useAppStore((s) => s.openModal);
  const returnToList = useAppStore((s) => s.returnToStudentsList);
  const student = useAppStore((s) => s.selectedStudentForDiscounts);
  const { showToast, showConfirm } = useNotification();

  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [templates, setTemplates] = useState<Discount[]>([]);
  const [draft, setDraft] = useState(EMPTY_PACKAGE);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const studentId = student?.id;

  const load = useCallback(async () => {
    if (studentId === undefined) return;
    const [own, common] = await Promise.all([
      window.electron.getDiscounts(studentId),
      window.electron.getGlobalDiscounts(),
    ]);
    setDiscounts(own);
    setTemplates(common.filter((d) => d.is_template));
  }, [studentId]);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(EMPTY_PACKAGE);
    setDescription('');
    setFormError(null);
    load().catch(() => showToast('Помилка завантаження знижок', 'error'));
  }, [isOpen, load, showToast]);

  if (!student) return null;

  const price = student.current_price ?? null;
  const own = discounts.filter((d) => d.student_id !== null);
  const common = discounts.filter((d) => d.student_id === null && d.is_active);
  const covered = new Set(own.filter((d) => d.is_active).map((d) => d.lessons_count));
  const offered = templates.filter((d) => !covered.has(d.lessons_count));
  const preview = parsePackage(draft, price);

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
    if (typeof preview === 'string') {
      setFormError(preview);
      return;
    }
    void run(async () => {
      await window.electron.addDiscount(student.id, {
        ...preview,
        description: description.trim() || null,
      });
      setDraft(EMPTY_PACKAGE);
      setDescription('');
    });
  };

  const handleDelete = async (d: Discount) => {
    const confirmed = await showConfirm({
      title: 'Видалити знижку?',
      message: `Пакет «${discountLabel(d)}» буде видалено.`,
      confirmLabel: 'Видалити',
      cancelLabel: 'Скасувати',
      danger: true,
    });
    if (confirmed) void run(() => window.electron.deleteDiscount(d.id));
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => closeModal('discounts')}
      onBack={
        returnToList
          ? () => {
              closeModal('discounts');
              openModal('studentsList');
            }
          : undefined
      }
      title={`Знижки: ${student.name}`}
      size="md"
    >
      <div className="space-y-5">
        {price !== null ? (
          <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 text-sm text-blue-800">
            Базова ціна: <strong>{formatUAH(price)}/урок</strong>
          </div>
        ) : (
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-800">
            ⚠️ Ціна за урок не встановлена. Встановіть її в списку учнів.
          </div>
        )}

        <div
          className="bg-gray-50 border border-gray-200 rounded-lg p-4 space-y-3"
          onKeyDown={submitOnEnter(handleAdd)}
        >
          <h3 className="font-semibold text-gray-700 text-sm">Новий пакет</h3>
          <div className="flex items-center gap-2">
            <PackageFields
              value={draft}
              onChange={(next) => {
                setDraft(next);
                setFormError(null);
              }}
            />
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500"
              placeholder="коментар"
            />
            <button
              type="button"
              onClick={handleAdd}
              disabled={busy}
              className="px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg text-sm font-medium disabled:opacity-50"
            >
              Додати
            </button>
          </div>
          {typeof preview !== 'string' && <PackagePrice discount={preview} price={price} />}
          {formError && <div className="text-sm text-red-600">{formError}</div>}
          {offered.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500">
              Заготовки:
              {offered.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() =>
                    void run(() => window.electron.addDiscount(student.id, toDiscountInput(d)))
                  }
                  disabled={busy}
                  className="px-3 py-1.5 bg-white border border-gray-300 hover:bg-gray-100 text-gray-700 rounded-lg disabled:opacity-50"
                >
                  + {discountLabel(d)}
                </button>
              ))}
            </div>
          )}
        </div>

        {own.length === 0 ? (
          <div className="text-center py-4 text-gray-400 text-sm">Своїх пакетів ще немає.</div>
        ) : (
          <div className="space-y-2">
            <h3 className="font-semibold text-gray-700 text-sm">Пакети учня</h3>
            {own.map((d) => (
              <div
                key={d.id}
                className={`flex items-center gap-3 p-3 rounded-lg border border-gray-200 ${d.is_active ? 'bg-white' : 'bg-gray-50 opacity-60'}`}
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="font-semibold text-gray-800">{discountLabel(d)}</span>
                    <PackagePrice discount={toDiscountInput(d)} price={price} />
                  </div>
                  {d.description && (
                    <div className="text-xs text-gray-400 mt-0.5">{d.description}</div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void run(() => window.electron.toggleDiscountActive(d.id))}
                  className="text-lg hover:scale-110 transition-transform"
                  title={d.is_active ? 'Призупинити' : 'Активувати'}
                >
                  {d.is_active ? '⏸' : '▶'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(d)}
                  className="text-red-400 hover:text-red-600 font-bold text-xl"
                  title="Видалити"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        {common.length > 0 && (
          <div className="space-y-2">
            <h3 className="font-semibold text-gray-700 text-sm">Для всіх учнів</h3>
            {common.map((d) => (
              <div key={d.id} className="flex items-baseline gap-2 flex-wrap px-3 text-sm">
                <span className="text-gray-800">{discountLabel(d)}</span>
                {covered.has(d.lessons_count) ? (
                  <span className="text-gray-400">не діє, є свій пакет</span>
                ) : (
                  <PackagePrice discount={toDiscountInput(d)} price={price} />
                )}
              </div>
            ))}
            <p className="px-3 text-xs text-gray-500">Змінюються в налаштуваннях, «Знижки».</p>
          </div>
        )}
      </div>
    </Modal>
  );
}

export default DiscountsModal;
