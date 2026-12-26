import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import useAppStore from '@/store/appStore';
import { useNotification } from '../common/NotificationProvider';
import { formatDate, formatTime } from '@/utils/dateHelpers';
import { rejectionReason } from '@/utils/ipc';
import type { BackupFrequency, BackupState, LocalBackup } from '@/types';
import Modal from './Modal';

const FREQUENCIES: { value: BackupFrequency; label: string }[] = [
  { value: 'off', label: 'Не надсилати' },
  { value: 'daily', label: 'Щодня' },
  { value: 'weekly', label: 'Щотижня' },
  { value: 'monthly', label: 'Щомісяця' },
  { value: 'quarterly', label: 'Раз на 3 місяці' },
];

const KIND_LABEL: Record<LocalBackup['kind'], string> = {
  daily: 'щоденна',
  update: 'перед оновленням',
  restore: 'перед відновленням',
};

const when = (iso: string) => {
  const at = new Date(iso);
  return `${formatDate(at, 'dd.MM.yyyy')} ${formatTime(at)}`;
};

const errorText = (err: unknown) =>
  rejectionReason(err) ??
  (err instanceof Error ? err.message : String(err)).replace(/^.*?Error: /, '');

function BackupsModal() {
  const isOpen = useAppStore((s) => s.modals.backups);
  const closeModal = useAppStore((s) => s.closeModal);
  const { showToast, showConfirm } = useNotification();

  const [state, setState] = useState<BackupState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => window.electron.getBackupState().then(setState);

  useEffect(() => {
    if (isOpen) void load();
  }, [isOpen]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      showToast(errorText(err), 'error');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleFrequency = (frequency: BackupFrequency) =>
    run(async () => setState(await window.electron.setBackupFrequency(frequency)));

  const handleSend = () =>
    run(async () => {
      setState(await window.electron.sendBackup());
      showToast('Копію надіслано в Telegram', 'success');
    });

  const handleSaveAs = () =>
    run(async () => {
      if (await window.electron.saveBackupAs()) showToast('Копію збережено', 'success');
    });

  const handleRestore = (copy: LocalBackup | null) =>
    run(async () => {
      const confirmed = await showConfirm({
        title: 'Відновити дані з копії?',
        message: `Усі поточні дані буде замінено${copy ? ` копією від ${when(copy.createdAt)}` : ''}. Зміни, зроблені після неї, зникнуть, зокрема надіслані з телефону. Поточна база збережеться у списку копій.`,
        confirmLabel: 'Відновити',
        cancelLabel: 'Скасувати',
        danger: true,
      });
      if (confirmed) await window.electron.restoreBackup(copy?.name ?? null);
    });

  const handleDelete = (copy: LocalBackup) =>
    run(async () => {
      const confirmed = await showConfirm({
        title: 'Видалити копію?',
        message: `Копію від ${when(copy.createdAt)} (${KIND_LABEL[copy.kind]}) буде видалено назавжди. Поточні дані не зміняться.`,
        confirmLabel: 'Видалити',
        cancelLabel: 'Скасувати',
        danger: true,
      });
      if (confirmed) setState(await window.electron.deleteBackup(copy.name));
    });

  const buttonClass =
    'px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50';

  return (
    <Modal isOpen={isOpen} onClose={() => closeModal('backups')} title="Резервні копії" size="md">
      {state && (
        <div className="space-y-6">
          <section className="space-y-3">
            <h3 className="font-semibold text-gray-700">Копія в Telegram</h3>
            <p className="text-sm text-gray-600">
              Бот надсилатиме файл бази власнику комп’ютера. У ньому імена учнів, уроки й усі
              фінанси, тож не пересилайте його іншим.
            </p>
            <div className="flex gap-3">
              <select
                value={state.frequency}
                onChange={(e) => void handleFrequency(e.target.value as BackupFrequency)}
                disabled={busy || !state.paired}
                className="flex-1 px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              >
                {FREQUENCIES.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={busy || !state.paired}
                className={buttonClass}
              >
                Надіслати зараз
              </button>
            </div>
            <p className={`text-xs ${state.error ? 'text-red-600' : 'text-gray-500'}`}>
              {!state.paired
                ? 'Спочатку підключіть телефон: іконка хмари в шапці.'
                : state.error
                  ? `Не вдалося надіслати: ${state.error}`
                  : state.sentAt
                    ? `Остання копія: ${when(state.sentAt)}`
                    : 'Копій ще не надсилали.'}
            </p>
          </section>

          <section className="space-y-3">
            <h3 className="font-semibold text-gray-700">Копії на цьому комп’ютері</h3>
            <p className="text-sm text-gray-600">
              Створюються автоматично щодня та перед кожним оновленням застосунку.
            </p>
            {state.copies.length === 0 ? (
              <p className="text-sm text-gray-500">Копій ще немає.</p>
            ) : (
              <ul className="max-h-56 overflow-y-auto divide-y divide-gray-100 border border-gray-200 rounded-lg px-3">
                {state.copies.map((copy) => (
                  <li key={copy.name} className="flex items-center gap-3 py-2 text-sm">
                    <span className="text-gray-800">{when(copy.createdAt)}</span>
                    <span className="flex-1 text-gray-500">{KIND_LABEL[copy.kind]}</span>
                    <button
                      type="button"
                      onClick={() => void handleRestore(copy)}
                      disabled={busy}
                      className="text-blue-600 hover:underline disabled:opacity-50"
                    >
                      Відновити
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(copy)}
                      disabled={busy}
                      title="Видалити копію"
                      className="p-1 text-gray-400 hover:text-red-600 transition-colors disabled:opacity-50"
                    >
                      <Trash2 size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => void handleSaveAs()}
                disabled={busy}
                className={buttonClass}
              >
                Зберегти копію
              </button>
              <button
                type="button"
                onClick={() => void handleRestore(null)}
                disabled={busy}
                className={buttonClass}
              >
                Відновити з файлу
              </button>
            </div>
          </section>
        </div>
      )}
    </Modal>
  );
}

export default BackupsModal;
