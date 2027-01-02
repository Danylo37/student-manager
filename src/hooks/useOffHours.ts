import { useCallback } from 'react';
import useAppStore from '@/store/appStore';
import { useNotification } from '@/components/common/NotificationProvider';
import { formatTime } from '@/utils/dateHelpers';
import { hourLabel, isWorkHour } from '@/utils/workHours';

/**
 * Asks about a time outside the working hours: widen them or make an exception.
 * Resolves false when the tutor changed their mind.
 */
function useOffHours(): (time: Date) => Promise<boolean> {
  const settings = useAppStore((s) => s.settings);
  const saveSettings = useAppStore((s) => s.saveSettings);
  const { showChoice, showToast } = useNotification();

  return useCallback(
    async (time) => {
      const hour = time.getHours();
      if (isWorkHour(hour, settings)) return true;

      const workFrom = Math.min(settings.workFrom, hour);
      const workTo = Math.max(settings.workTo, hour + 1);
      const answer = await showChoice({
        title: `${formatTime(time)} поза годинами роботи`,
        message: `Зараз години роботи ${hourLabel(settings.workFrom)}-${hourLabel(settings.workTo)}. Поставити лише цього разу чи змінити їх на ${hourLabel(workFrom)}-${hourLabel(workTo)}?`,
        choices: [
          { value: 'once', label: 'Лише цього разу' },
          { value: 'change', label: 'Змінити години роботи' },
        ],
      });
      if (answer === 'change') {
        try {
          await saveSettings({ workFrom, workTo });
        } catch {
          showToast('Помилка при збереженні!', 'error');
          return false;
        }
      }
      return answer !== null;
    },
    [settings, saveSettings, showChoice, showToast],
  );
}

export default useOffHours;
