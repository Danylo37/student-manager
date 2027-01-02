import React, { useState, useEffect } from 'react';
import useAppStore from '@/store/appStore';
import useLessons from '@/hooks/useLessons';
import { getLessonStatus, getStatusLabel, shouldBeCompleted } from '@/utils/lessonStatus';
import { DatePickerInput, TimePickerInput } from '../common/DateTimePicker';
import LessonPrice from '../common/LessonPrice';
import useOffHours from '@/hooks/useOffHours';
import { useNotification } from '../common/NotificationProvider';
import { submitOnEnter } from '@/utils/keyboard';
import { rejectionReason } from '@/utils/ipc';
import Modal from './Modal';

/**
 * Modal for editing lesson
 */
function EditLessonModal() {
  const isOpen = useAppStore((state) => state.modals.editLesson);
  const closeModal = useAppStore((state) => state.closeModal);
  const selectedLesson = useAppStore((state) => state.selectedLesson);
  const { updateLesson, deleteLesson } = useLessons();
  const updateStudentName = useAppStore((state) => state.updateStudentName);
  const { showToast, showConfirm } = useNotification();
  const confirmOffHours = useOffHours();

  const [date, setDate] = useState<Date | null>(null);
  const [time, setTime] = useState<Date | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<boolean>(false);
  const [nameStr, setNameStr] = useState<string>('');

  // Keyed on the lesson itself, not on the object: a rename reloads the lessons and
  // would otherwise throw away a date the teacher has already picked here.
  const lessonId = selectedLesson?.id;
  const lessonDatetime = selectedLesson?.datetime;

  useEffect(() => {
    if (!lessonDatetime) return;
    const lessonDate = new Date(lessonDatetime);
    setDate(lessonDate);
    setTime(lessonDate);
    setEditingName(false);
  }, [lessonId, lessonDatetime]);

  const handleSubmit = async (e?: React.SyntheticEvent<HTMLFormElement>): Promise<void> => {
    e?.preventDefault();

    if (loading || !selectedLesson) return;

    if (!date || !time) {
      setError('Вкажіть дату та час');
      return;
    }

    const sameHour = new Date(selectedLesson.datetime).getHours() === time.getHours();
    if (!sameHour && !(await confirmOffHours(time))) return;

    setLoading(true);
    setError(null);

    try {
      const datetime = new Date(date);
      datetime.setHours(time.getHours(), time.getMinutes(), 0, 0);

      const is_completed = shouldBeCompleted(datetime.toISOString(), selectedLesson.is_trial);
      const completionStatusChanged = is_completed !== (selectedLesson.is_completed === 1);

      const updateData: {
        datetime: string;
        is_completed?: number;
      } = {
        datetime: datetime.toISOString(),
      };

      // Whether the lesson counts as paid follows the prepayment it takes,
      // and that is settled in the database.
      if (completionStatusChanged) updateData.is_completed = is_completed ? 1 : 0;

      await updateLesson(selectedLesson.id, updateData);
      showToast('Урок оновлено успішно!', 'success');
      closeModal('editLesson');
    } catch (err) {
      setError(rejectionReason(err) ?? 'Помилка при оновленні уроку!');
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!selectedLesson) return;

    const confirmed = await showConfirm({
      title: 'Видалити урок?',
      message: `Урок учня "${selectedLesson.student_name}" буде видалено. Цю дію неможливо скасувати.`,
      confirmLabel: 'Видалити',
      cancelLabel: 'Скасувати',
      danger: true,
    });

    if (!confirmed) return;

    try {
      await deleteLesson(selectedLesson.id);
      showToast('Урок видалено успішно!', 'success');
      closeModal('editLesson');
    } catch (err) {
      showToast('Помилка при видаленні уроку!', 'error');
      console.error(err);
    }
  };

  /**
   * A trial lesson has no student: the name it shows is its own. Any other lesson
   * shows the student's name, so editing it renames the student everywhere.
   */
  const handleNameSubmit = async (): Promise<void> => {
    if (!selectedLesson) return;

    const name = nameStr.trim();
    if (!name) {
      showToast("Введіть ім'я", 'error');
      return;
    }

    try {
      if (selectedLesson.is_trial) {
        await updateLesson(selectedLesson.id, { student_name_cache: name });
      } else if (selectedLesson.student_id) {
        await updateStudentName(selectedLesson.student_id, name);
      }
      showToast(`Ім'я змінено: ${name}`, 'success');
      setEditingName(false);
    } catch (err) {
      showToast('Помилка при зміні імені!', 'error');
      console.error(err);
    }
  };

  // The form submits on Enter and the modal closes on Escape, so the name field
  // keeps both keys to itself.
  const handleNameKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      void handleNameSubmit();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      setEditingName(false);
    }
  };

  const handleClose = (): void => {
    setError(null);
    setEditingName(false);
    closeModal('editLesson');
  };

  if (!selectedLesson) return null;

  // A deleted student's lesson keeps only a cached name — there is nothing to rename.
  const canRenameStudent = !!selectedLesson.is_trial || selectedLesson.student_id !== null;
  const status = getLessonStatus(selectedLesson);
  const statusLabel = getStatusLabel(status);

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Редагувати урок" size="md">
      <form
        onSubmit={handleSubmit}
        onKeyDown={submitOnEnter(() => void handleSubmit())}
        className="space-y-4"
      >
        {/* Student */}
        <div className="bg-gray-50 p-4 rounded-lg">
          <div className="text-sm text-gray-600">Учень</div>
          {editingName ? (
            <div className="flex items-center gap-2 mt-1">
              <input
                type="text"
                value={nameStr}
                onChange={(e) => setNameStr(e.target.value)}
                onKeyDown={handleNameKeyDown}
                onFocus={(e) => e.target.select()}
                className="flex-1 px-2 py-1 border border-gray-300 rounded text-sm focus:ring-2 focus:ring-blue-500"
                placeholder="Ім'я учня"
                autoFocus
              />
              <button
                type="button"
                onClick={() => void handleNameSubmit()}
                className="px-3 py-1 bg-green-500 hover:bg-green-600 text-white rounded text-sm"
              >
                ✓
              </button>
              <button
                type="button"
                onClick={() => setEditingName(false)}
                className="px-3 py-1 bg-gray-300 hover:bg-gray-400 text-gray-700 rounded text-sm"
              >
                ✕
              </button>
            </div>
          ) : canRenameStudent ? (
            <button
              type="button"
              onClick={() => {
                setNameStr(selectedLesson.student_name ?? '');
                setEditingName(true);
              }}
              title="Змінити ім'я"
              className="text-lg font-bold text-gray-800 hover:underline"
            >
              {selectedLesson.student_name}
            </button>
          ) : (
            <div className="text-lg font-bold text-gray-800">{selectedLesson.student_name}</div>
          )}
          <div className="text-sm text-gray-600 mt-1">
            {selectedLesson.is_trial
              ? `Пробний урок · 30 хв | Статус: ${statusLabel}`
              : `Баланс: ${selectedLesson.balance} | Статус: ${statusLabel}`}
          </div>
          {!selectedLesson.is_trial && (
            <div className="mt-1">
              <LessonPrice lessonId={selectedLesson.id} />
            </div>
          )}
        </div>

        {/* Date and time */}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Дата *</label>
            <DatePickerInput value={date} onChange={setDate} />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Час *</label>
            <TimePickerInput value={time} onChange={setTime} />
          </div>
        </div>

        {/* Error message */}
        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
            {error}
          </div>
        )}

        {/* Buttons */}
        <div className="flex gap-3 pt-4">
          <button
            type="button"
            onClick={handleDelete}
            className="px-4 py-2 bg-red-500 hover:bg-red-600 text-white rounded-lg font-medium transition-colors"
            disabled={loading}
          >
            Видалити
          </button>
          <div className="flex-1"></div>
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
            disabled={loading}
          >
            Скасувати
          </button>
          <button
            type="submit"
            className="px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
            disabled={loading}
          >
            {loading ? 'Збереження...' : 'Зберегти'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default EditLessonModal;
