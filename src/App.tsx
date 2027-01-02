import { useEffect, useLayoutEffect } from 'react';
import useAppStore from './store/appStore';
import useBalanceSync from './hooks/useBalanceSync';
import useLessonTimers from './hooks/useLessonTimers';
import Header from './components/Header/Header';
import WeekView from './components/Calendar/WeekView';
import FinanceView from './components/Finance/FinanceView';
import AddStudentModal from './components/Modals/AddStudentModal';
import AddLessonModal from './components/Modals/AddLessonModal';
import StudentsListModal from './components/Modals/StudentsListModal';
import EditLessonModal from './components/Modals/EditLessonModal';
import ScheduleModal from './components/Modals/ScheduleModal';
import DiscountsModal from './components/Modals/DiscountsModal';
import SyncHistoryModal from './components/Modals/SyncHistoryModal';
import WhatsNewModal from './components/Modals/WhatsNewModal';
import SettingsModal from './components/Settings/SettingsModal';
import { NotificationProvider } from './components/common/NotificationProvider';
import CloudSync from './components/common/CloudSync';

function App() {
  const initialize = useAppStore((state) => state.initialize);
  const studentsError = useAppStore((state) => state.studentsError);
  const lessonsError = useAppStore((state) => state.lessonsError);
  const theme = useAppStore((state) => state.theme);
  const currentView = useAppStore((state) => state.currentView);

  useBalanceSync();
  useLessonTimers();

  // On the root, so dialogs and toasts outside the layout follow it too
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  return (
    <NotificationProvider>
      <CloudSync />
      <div className="flex flex-col h-screen bg-gray-50">
        <Header />

        {(studentsError || lessonsError) && (
          <div className="bg-red-50 border-b border-red-200 p-3 text-center">
            <span className="text-red-700 text-sm font-medium">
              ⚠️ {studentsError || lessonsError}
            </span>
          </div>
        )}

        {currentView === 'calendar' ? <WeekView /> : <FinanceView />}

        <AddStudentModal />
        <AddLessonModal />
        <StudentsListModal />
        <EditLessonModal />
        <ScheduleModal />
        <DiscountsModal />
        <SyncHistoryModal />
        <SettingsModal />
        <WhatsNewModal />
      </div>
    </NotificationProvider>
  );
}

export default App;
