import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart2,
  CalendarDays,
  Plus,
  RefreshCw,
  Settings,
  Users,
} from 'lucide-react';
import { formatDateRange } from '@/utils/dateHelpers';
import { formatShortUAH, formatUAH } from '@/utils/financials';
import { calculateTaxes, monthOf, netOf } from '@/utils/taxes';
import { lessonsWordUA } from '@shared/plural';
import { describeSyncStatus } from '@/utils/syncStatus';
import useLessons from '@/hooks/useLessons';
import useAppStore from '@/store/appStore';
import type { AppView } from '@/types';

function Header() {
  const { nextWeek, prevWeek, goToToday, lessonsLoading, lessons } = useLessons();
  const openModal = useAppStore((s) => s.openModal);
  const syncLessons = useAppStore((s) => s.syncLessons);
  const openSettings = useAppStore((s) => s.openSettings);
  const currentView = useAppStore((s) => s.currentView);
  const setView = useAppStore((s) => s.setView);
  const taxRates = useAppStore((s) => s.taxRates);
  const currentWeek = useAppStore((s) => s.currentWeek);
  const students = useAppStore((s) => s.students);
  const syncStatus = useAppStore((s) => s.syncStatus);

  const [syncing, setSyncing] = useState(false);

  const weekStart = new Date(currentWeek);
  const weekEnd = new Date(currentWeek);
  weekEnd.setDate(weekEnd.getDate() + 6);

  // Weekly earnings in kopiyky (only paid, completed lessons with price set)
  const weekPaidLessons = lessons.filter((l) => l.is_completed && l.is_paid && l.price != null);
  const weekGrossKopiyky = weekPaidLessons.reduce((sum, l) => sum + (l.price ?? 0), 0);

  // Students excluded from taxes stay out of the ЄП/ВЗ base. This badge counts lessons,
  // not payments, so it follows the student's flag today rather than a payment snapshot.
  const exemptStudentIds = new Set(students.filter((s) => s.is_tax_exempt).map((s) => s.id));
  const weekTaxable = weekPaidLessons
    .filter((l) => l.student_id == null || !exemptStudentIds.has(l.student_id))
    .map((l) => ({ month: monthOf(new Date(l.datetime)), taxable: l.price ?? 0 }));

  // Week end is exclusive for the tax helper
  const weekEndExclusive = new Date(weekStart);
  weekEndExclusive.setDate(weekEndExclusive.getDate() + 7);

  const weekNetKopiyky = netOf(
    weekGrossKopiyky,
    calculateTaxes(taxRates, weekTaxable, {
      period: 'week',
      start: weekStart.toISOString(),
      end: weekEndExclusive.toISOString(),
    }),
  );

  // syncLessons already reloads lessons and students, and the reload bumps
  // dataVersion, which is what makes the finance view refetch.
  const handleSync = async () => {
    setSyncing(true);
    try {
      await syncLessons();
    } catch (e) {
      console.error('Sync failed:', e);
    } finally {
      setSyncing(false);
    }
  };

  const cloudFailed = syncStatus?.state === 'error';
  const button =
    'h-9 px-3 rounded-lg text-sm font-medium whitespace-nowrap transition-colors flex items-center gap-1.5 disabled:opacity-50';
  const primary = `${button} bg-blue-500 hover:bg-blue-600 text-white`;
  const secondary = `${button} bg-gray-100 hover:bg-gray-200 text-gray-700`;
  const viewButton = (view: AppView) =>
    `h-7 px-3 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5 ${
      currentView === view
        ? 'bg-white text-gray-800 shadow-sm'
        : 'text-gray-500 hover:text-gray-700'
    }`;

  return (
    <header className="flex-shrink-0 bg-white border-b border-gray-200 shadow-sm">
      <div className="px-4 py-2.5 flex items-center justify-between gap-4">
        {/* Left: actions */}
        <div className="flex items-center gap-2">
          <button onClick={() => openModal('addStudent')} className={primary}>
            <Plus size={16} /> Учень
          </button>
          <button onClick={() => openModal('addLesson')} className={primary}>
            <Plus size={16} /> Урок
          </button>
          <button onClick={() => openModal('studentsList')} className={secondary}>
            <Users size={16} /> Учні
          </button>
          <button
            onClick={handleSync}
            disabled={syncing}
            className={`${secondary} px-2.5`}
            title="Оновити дані"
          >
            <RefreshCw size={16} className={syncing || lessonsLoading ? 'animate-spin' : ''} />
          </button>
          <button
            onClick={() => openSettings(cloudFailed ? 'cloud' : 'general')}
            className={`${secondary} px-2.5 relative`}
            title={cloudFailed ? describeSyncStatus(syncStatus) : 'Налаштування'}
          >
            <Settings size={16} />
            {cloudFailed && (
              <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-red-500 border-2 border-white" />
            )}
          </button>

          {/* View toggle */}
          <div className="h-9 px-1 ml-2 flex items-center gap-1 bg-gray-100 rounded-lg">
            <button
              onClick={() => setView('calendar')}
              className={viewButton('calendar')}
              title="Календар"
            >
              <CalendarDays size={15} /> <span className="max-[1180px]:hidden">Календар</span>
            </button>
            <button
              onClick={() => setView('finance')}
              className={viewButton('finance')}
              title="Фінанси"
            >
              <BarChart2 size={15} /> <span className="max-[1180px]:hidden">Фінанси</span>
            </button>
          </div>
        </div>

        {/* Center: week + earnings */}
        <div className="flex items-baseline gap-2 whitespace-nowrap text-sm text-gray-600">
          <span className="text-lg font-bold text-gray-800">
            {formatDateRange(weekStart, weekEnd)}
          </span>
          <span className="hidden xl:inline">
            · {lessons.length} {lessonsWordUA(lessons.length)}
          </span>
          {weekGrossKopiyky > 0 && (
            <span
              title={
                weekNetKopiyky !== weekGrossKopiyky
                  ? `Після податків ≈ ${formatUAH(weekNetKopiyky)}`
                  : undefined
              }
            >
              ·{' '}
              <span className="font-semibold text-green-700">
                {formatShortUAH(weekGrossKopiyky)}
              </span>
              {weekNetKopiyky !== weekGrossKopiyky && (
                <span className="hidden 2xl:inline">
                  {' '}
                  (≈ {formatShortUAH(weekNetKopiyky)} нетто)
                </span>
              )}
            </span>
          )}
        </div>

        {/* Right: navigation (calendar only) */}
        {currentView === 'calendar' ? (
          <div className="flex items-center gap-2">
            <button
              onClick={prevWeek}
              disabled={lessonsLoading}
              className={`${secondary} px-2.5`}
              title="Попередній тиждень"
            >
              <ArrowLeft size={16} />
            </button>
            <button onClick={goToToday} disabled={lessonsLoading} className={primary}>
              Сьогодні
            </button>
            <button
              onClick={nextWeek}
              disabled={lessonsLoading}
              className={`${secondary} px-2.5`}
              title="Наступний тиждень"
            >
              <ArrowRight size={16} />
            </button>
          </div>
        ) : (
          <div />
        )}
      </div>
    </header>
  );
}

export default Header;
