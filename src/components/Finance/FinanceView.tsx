import { useState, useEffect, useCallback, type ReactNode } from 'react';
import {
  Check,
  Copy,
  Settings,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import useAppStore from '@/store/appStore';
import {
  formatUAH,
  formatChange,
  kopiykyToInput,
  getDateRangeForPeriod,
  getDayRange,
  parseInputToKopiyky,
  WEEKS_PER_MONTH,
  type EarningsPeriod,
  type DateRange,
} from '@/utils/financials';
import {
  calculateTaxes,
  describeAmounts,
  monthOf,
  netOf,
  quarterLabel,
  quarterOf,
  rateAt,
  sameAmounts,
  TAXES,
  totalOf,
} from '@/utils/taxes';
import type {
  EarningsStats,
  EarningsByDay,
  EarningsByStudent,
  BalanceHistoryEntry,
  CashStats,
  BalanceTotals,
  MonthlyTaxable,
} from '@/types';
import { monthsWordUA, lessonsWordUA } from '@shared/plural';
import { formatDate, isSameDayAs } from '@/utils/dateHelpers';
import { DatePickerInput } from '../common/DateTimePicker';
import { useNotification } from '../common/NotificationProvider';
import TaxPaymentModal from '../Modals/TaxPaymentModal';
import PaymentsHistory from './PaymentsHistory';

// # Bar chart
function MiniBarChart({ data }: { data: EarningsByDay[] }) {
  if (!data.length) return null;
  const max = Math.max(...data.map((d) => d.total), 1);
  return (
    <div>
      <div className="flex items-end gap-1 h-24">
        {data.map((d) => (
          <div
            key={d.day}
            className="flex-1 min-w-0 bg-blue-400 hover:bg-blue-500 rounded-t transition-colors cursor-default"
            style={{ height: `${Math.max((d.total / max) * 100, 2)}%` }}
            title={`${d.day}: ${formatUAH(d.total)} (${d.count} уроків)`}
          />
        ))}
      </div>
      {data.length <= 20 && (
        <div className="flex gap-1 mt-1">
          {data.map((d) => (
            <div key={d.day} className="flex-1 min-w-0 text-center overflow-hidden">
              <span className="text-gray-400" style={{ fontSize: '9px' }}>
                {d.day.slice(5)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// # Stat card
function StatCard({
  label,
  value,
  sub,
  accent = false,
  change,
  children,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
  change?: { text: string; positive: boolean; neutral: boolean };
  children?: ReactNode;
}) {
  return (
    <div
      className={`rounded-xl p-5 border ${accent ? 'bg-green-50 border-green-200' : 'bg-white border-gray-200'}`}
    >
      <div className="text-sm text-gray-500 mb-1">{label}</div>
      <div className={`text-2xl font-bold ${accent ? 'text-green-700' : 'text-gray-900'}`}>
        {value}
      </div>
      {sub && <div className="text-xs text-gray-400 mt-0.5">{sub}</div>}
      {change && !change.neutral && (
        <div
          className={`text-xs font-semibold mt-1 ${change.positive ? 'text-green-600' : 'text-red-500'}`}
        >
          {change.text} vs попередній
        </div>
      )}
      {children}
    </div>
  );
}

// # Day navigator
function DayNavigator({
  selectedDate,
  onChange,
}: {
  selectedDate: Date;
  onChange: (d: Date) => void;
}) {
  const shift = (days: number) => {
    const d = new Date(selectedDate);
    d.setDate(d.getDate() + days);
    onChange(d);
  };
  const isToday = isSameDayAs(selectedDate, new Date());
  return (
    <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3 py-2">
      <button onClick={() => shift(-1)} className="p-1 hover:bg-gray-100 rounded-lg">
        <ChevronLeft size={18} className="text-gray-600" />
      </button>
      <DatePickerInput
        value={selectedDate}
        onChange={(date) => date && onChange(date)}
        maxDate={new Date()}
        className="w-24 text-center text-sm font-medium text-gray-700 border-none outline-none bg-transparent cursor-pointer"
      />
      <button
        onClick={() => shift(1)}
        disabled={isToday}
        className="p-1 hover:bg-gray-100 rounded-lg disabled:opacity-30"
      >
        <ChevronRight size={18} className="text-gray-600" />
      </button>
      {!isToday && (
        <button
          onClick={() => onChange(new Date())}
          className="ml-1 px-2 py-0.5 text-xs text-blue-600 hover:bg-blue-50 rounded-md"
        >
          Сьогодні
        </button>
      )}
    </div>
  );
}

// # Period navigator (week / month / quarter / year)
function PeriodNavigator({
  offset,
  onOffset,
  label,
}: {
  offset: number;
  onOffset: (o: number) => void;
  label: string;
}) {
  return (
    <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3 py-2">
      <button onClick={() => onOffset(offset - 1)} className="p-1 hover:bg-gray-100 rounded-lg">
        <ChevronLeft size={18} className="text-gray-600" />
      </button>
      <span className="text-sm font-medium text-gray-700 min-w-32 text-center">{label}</span>
      <button
        onClick={() => onOffset(offset + 1)}
        disabled={offset >= 0}
        className="p-1 hover:bg-gray-100 rounded-lg disabled:opacity-30"
      >
        <ChevronRight size={18} className="text-gray-600" />
      </button>
      {offset < 0 && (
        <button
          onClick={() => onOffset(0)}
          className="ml-1 px-2 py-0.5 text-xs text-blue-600 hover:bg-blue-50 rounded-md"
        >
          Поточний
        </button>
      )}
    </div>
  );
}

function Collapsible({
  title,
  hint,
  open,
  onToggle,
  children,
}: {
  title: string;
  hint: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
      <button
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between px-5 py-4 hover:bg-gray-50 transition-colors"
      >
        <div>
          <span className="font-semibold text-gray-800">{title}</span>
          <span className="text-sm text-gray-500 ml-2">{hint}</span>
        </div>
        {open ? (
          <ChevronUp size={18} className="text-gray-400" />
        ) : (
          <ChevronDown size={18} className="text-gray-400" />
        )}
      </button>
      {open && <div className="border-t border-gray-100 p-5">{children}</div>}
    </div>
  );
}

// # Income simulator
function IncomeSimulator() {
  const students = useAppStore((s) => s.students);
  const taxRates = useAppStore((s) => s.taxRates);
  const [weeklyLessons, setWeeklyLessons] = useState<Record<number, number>>({});
  const [simulatedPrices, setSimulatedPrices] = useState<Record<number, string>>({});
  const [open, setOpen] = useState(false);

  /**
   * The projection is based on the weekly schedule — the lessons actually
   * booked for each student — not on how many lessons happened in the past.
   */
  const loadWeekly = useCallback(async () => {
    try {
      const data = await window.electron.getWeeklyScheduleCounts();
      const map: Record<number, number> = {};
      data.forEach((s) => {
        map[s.student_id] = s.per_week;
      });
      setWeeklyLessons(map);
      // Keep prices the user has already typed; fill in the rest from current ones.
      setSimulatedPrices((prev) => {
        const next = { ...prev };
        students.forEach((s) => {
          if (next[s.id] === undefined) {
            next[s.id] = s.current_price != null ? (s.current_price / 100).toFixed(2) : '';
          }
        });
        return next;
      });
    } catch (e) {
      console.error(e);
    }
  }, [students]);

  const handleToggle = () => {
    if (!open) void loadWeekly();
    setOpen((v) => !v);
  };

  /** Lessons per month implied by the weekly schedule. */
  const monthlyLessons = (studentId: number) => (weeklyLessons[studentId] ?? 0) * WEEKS_PER_MONTH;

  // Monthly lesson counts are fractional, so round the money back to whole kopiyky.
  const currentMonthly = Math.round(
    students.reduce((sum, s) => sum + (s.current_price ?? 0) * monthlyLessons(s.id), 0),
  );
  const simulatedMonthly = Math.round(
    students.reduce((sum, s) => {
      const simK = parseInputToKopiyky(simulatedPrices[s.id] ?? '') ?? s.current_price ?? 0;
      return sum + simK * monthlyLessons(s.id);
    }, 0),
  );
  // Students excluded from taxes still earn, they just stay out of the tax base.
  const currentTaxable = Math.round(
    students.reduce(
      (sum, s) => (s.is_tax_exempt ? sum : sum + (s.current_price ?? 0) * monthlyLessons(s.id)),
      0,
    ),
  );
  const simulatedTaxable = Math.round(
    students.reduce((sum, s) => {
      if (s.is_tax_exempt) return sum;
      const simK = parseInputToKopiyky(simulatedPrices[s.id] ?? '') ?? s.current_price ?? 0;
      return sum + simK * monthlyLessons(s.id);
    }, 0),
  );
  const diff = simulatedMonthly - currentMonthly;
  // A whole month by the rates of this one
  const month = monthOf(new Date());
  const thisMonth = { period: 'month' as const, ...getDateRangeForPeriod('month') };
  const monthlyNet = (gross: number, taxable: number) =>
    netOf(gross, calculateTaxes(taxRates, [{ month, taxable }], thisMonth));
  const taxesOn = TAXES.some(({ key }) => rateAt(taxRates, key, month) > 0);
  const currentNet = monthlyNet(currentMonthly, currentTaxable);
  const simulatedNet = monthlyNet(simulatedMonthly, simulatedTaxable);
  const netDiff = simulatedNet - currentNet;
  const studentsWithData = students.filter((s) => s.current_price || weeklyLessons[s.id]);

  return (
    <Collapsible
      title="🧮 Калькулятор доходу"
      hint="Що буде, якщо змінити ціни?"
      open={open}
      onToggle={handleToggle}
    >
      <div className="space-y-4">
        <p className="text-xs text-gray-400">
          Розрахунок за активним розкладом на тиждень (1 тиждень ≈ {WEEKS_PER_MONTH.toFixed(2)}{' '}
          разів на місяць).
        </p>
        {studentsWithData.length === 0 ? (
          <div className="text-center py-6 text-gray-400 text-sm">
            Немає даних. Додайте учням розклад і ціну.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-gray-400 border-b border-gray-100">
                    <th className="text-left pb-2 font-medium">Учень</th>
                    <th className="text-right pb-2 font-medium">Уроків/тиж</th>
                    <th className="text-right pb-2 font-medium">Поточна</th>
                    <th className="text-right pb-2 font-medium">Нова ціна</th>
                    <th className="text-right pb-2 font-medium">Поточно</th>
                    <th className="text-right pb-2 font-medium">Прогноз</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {studentsWithData.map((s) => {
                    const perWeek = weeklyLessons[s.id] ?? 0;
                    const lessons = monthlyLessons(s.id);
                    const curK = s.current_price ?? 0;
                    const simK = parseInputToKopiyky(simulatedPrices[s.id] ?? '') ?? curK;
                    const changed = simK !== curK;
                    return (
                      <tr key={s.id} className={changed ? 'bg-yellow-50' : ''}>
                        <td className="py-2 font-medium text-gray-800">{s.name}</td>
                        <td className="py-2 text-right text-gray-600">{perWeek || '—'}</td>
                        <td className="py-2 text-right text-gray-500">
                          {curK ? formatUAH(curK) : '—'}
                        </td>
                        <td className="py-2 text-right">
                          <div className="flex items-center justify-end gap-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={simulatedPrices[s.id] ?? ''}
                              onChange={(e) =>
                                setSimulatedPrices((p) => ({ ...p, [s.id]: e.target.value }))
                              }
                              onFocus={(e) => e.target.select()}
                              className="w-24 px-2 py-1 border border-gray-200 rounded text-right text-sm focus:ring-1 focus:ring-blue-400"
                              placeholder={curK ? (curK / 100).toFixed(2) : '—'}
                            />
                            <span className="text-gray-400 text-xs">₴</span>
                          </div>
                        </td>
                        <td className="py-2 text-right text-gray-600">
                          {curK && lessons ? formatUAH(Math.round(curK * lessons)) : '—'}
                        </td>
                        <td
                          className={`py-2 text-right font-medium ${simK > curK ? 'text-green-600' : simK < curK ? 'text-red-500' : 'text-gray-600'}`}
                        >
                          {simK && lessons ? formatUAH(Math.round(simK * lessons)) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="border-t border-gray-100 pt-4 grid grid-cols-2 gap-4">
              <div className="bg-gray-50 rounded-lg p-3">
                <div className="text-xs text-gray-500 mb-1">Поточний дохід/місяць</div>
                <div className="text-xl font-bold text-gray-800">{formatUAH(currentMonthly)}</div>
                {taxesOn && (
                  <div className="text-xs text-gray-400">нетто ≈ {formatUAH(currentNet)}</div>
                )}
              </div>
              <div
                className={`rounded-lg p-3 ${diff > 0 ? 'bg-green-50' : diff < 0 ? 'bg-red-50' : 'bg-gray-50'}`}
              >
                <div className="text-xs text-gray-500 mb-1">Прогноз/місяць</div>
                <div
                  className={`text-xl font-bold ${diff > 0 ? 'text-green-700' : diff < 0 ? 'text-red-600' : 'text-gray-800'}`}
                >
                  {formatUAH(simulatedMonthly)}
                  {diff !== 0 && (
                    <span className="text-sm ml-1">
                      ({diff > 0 ? '+' : ''}
                      {formatUAH(Math.abs(diff))})
                    </span>
                  )}
                </div>
                {taxesOn && (
                  <div className="text-xs text-gray-400">
                    нетто ≈ {formatUAH(simulatedNet)}
                    {netDiff !== 0 && (
                      <span className={netDiff > 0 ? 'text-green-600' : 'text-red-500'}>
                        {' '}
                        ({netDiff > 0 ? '+' : ''}
                        {formatUAH(Math.abs(netDiff))})
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </Collapsible>
  );
}

// # FinanceView

/**
 * Which money the view shows.
 *  - cash    — what was received in the period. Taxes are due on this: a ФОП
 *              declares income by payment date, so lessons paid a month ahead
 *              belong to the quarter of the payment, not of the lesson.
 *  - accrual — what was worked off in the period. Real load, no tax meaning.
 */
type IncomeBasis = 'cash' | 'accrual';

const BASES: { key: IncomeBasis; label: string; hint: string }[] = [
  { key: 'cash', label: 'Каса', hint: 'гроші, отримані в періоді — база для податків' },
  { key: 'accrual', label: 'Зароблено', hint: 'вартість проведених уроків періоду' },
];

const GRID_COLS: Record<number, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-3',
};

const PERIODS: { key: EarningsPeriod; label: string }[] = [
  { key: 'day', label: 'День' },
  { key: 'week', label: 'Тиждень' },
  { key: 'month', label: 'Місяць' },
  { key: 'quarter', label: 'Квартал' },
  { key: 'year', label: 'Рік' },
  { key: 'all', label: 'Весь час' },
];

/** A declaration counts the income from the start of the year. */
const yearStart = ({ start }: DateRange) =>
  new Date(new Date(start).getFullYear(), 0, 1).toISOString();

/** What goes into the declaration: the money received, except for what is not taxed. */
function DeclaredIncome({ cash, range }: { cash: CashStats; range: DateRange }) {
  const { showToast } = useNotification();
  const declared = Math.max(0, cash.taxable);
  const exempt = cash.total - cash.taxable;
  const last = new Date(new Date(range.end).getTime() - 1);
  const months =
    last.getMonth() === 11
      ? `${last.getFullYear()} рік`
      : `січень - ${formatDate(last, 'LLLL yyyy')}`;

  const copy = async () => {
    await navigator.clipboard.writeText(kopiykyToInput(declared));
    showToast('Суму скопійовано', 'success');
  };

  return (
    <div className="mt-3 pt-3 border-t border-gray-200 text-xs text-gray-500">
      <div>Дохід для декларації</div>
      <div className="flex items-center gap-1 text-base font-bold text-gray-900">
        {formatUAH(declared)}
        <button
          type="button"
          onClick={() => void copy()}
          title="Скопіювати суму"
          className="p-1 text-gray-400 hover:text-gray-700"
        >
          <Copy size={14} />
        </button>
      </div>
      <div>з каси за {months}</div>
      {exempt !== 0 && <div>без податків: {formatUAH(exempt)}, сюди не входить</div>}
    </div>
  );
}

function FinanceView() {
  const openSettings = useAppStore((s) => s.openSettings);
  const taxRates = useAppStore((s) => s.taxRates);
  const taxPayments = useAppStore((s) => s.taxPayments);
  const dataVersion = useAppStore((s) => s.dataVersion);

  const [period, setPeriod] = useState<EarningsPeriod>('month');
  const [offset, setOffset] = useState(0); // 0 = current, -1 = previous, etc.
  const [selectedDay, setSelectedDay] = useState<Date>(new Date());
  const [basis, setBasis] = useState<IncomeBasis>('cash');
  const [notesOpen, setNotesOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<EarningsStats | null>(null);
  const [prevStats, setPrevStats] = useState<EarningsStats | null>(null);
  const [byDay, setByDay] = useState<EarningsByDay[]>([]);
  const [byStudent, setByStudent] = useState<EarningsByStudent[]>([]);
  const [history, setHistory] = useState<BalanceHistoryEntry[]>([]);
  const [cash, setCash] = useState<CashStats | null>(null);
  const [yearCash, setYearCash] = useState<CashStats | null>(null);
  const [prevCash, setPrevCash] = useState<CashStats | null>(null);
  const [cashByDay, setCashByDay] = useState<EarningsByDay[]>([]);
  const [cashByStudent, setCashByStudent] = useState<EarningsByStudent[]>([]);
  const [taxable, setTaxable] = useState<MonthlyTaxable[]>([]);
  const [payingTaxes, setPayingTaxes] = useState(false);
  const [openTotals, setOpenTotals] = useState<BalanceTotals>({ advance: 0, debt: 0 });

  // Reset offset when switching periods
  useEffect(() => {
    setOffset(0);
  }, [period]);

  const getActiveRange = useCallback((): DateRange => {
    if (period === 'day') return getDayRange(selectedDay);
    return getDateRangeForPeriod(period, offset);
  }, [period, offset, selectedDay]);

  const getPrevRange = useCallback((): DateRange | null => {
    if (period === 'all') return null;
    if (period === 'day') {
      const p = new Date(selectedDay);
      p.setDate(p.getDate() - 1);
      return getDayRange(p);
    }
    return getDateRangeForPeriod(period, offset - 1);
  }, [period, offset, selectedDay]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const range = getActiveRange();
      const prevRange = getPrevRange();
      const [s, byday, bystudent, ps, hist, c, cbyday, cbystudent, pc, totals, tax, yc] =
        await Promise.all([
          window.electron.getEarningsStats(range.start, range.end),
          window.electron.getEarningsByDay(range.start, range.end),
          window.electron.getEarningsByStudent(range.start, range.end),
          prevRange
            ? window.electron.getEarningsStats(prevRange.start, prevRange.end)
            : Promise.resolve(null),
          window.electron.getBalanceHistory(range.start, range.end),
          window.electron.getCashStats(range.start, range.end),
          window.electron.getCashByDay(range.start, range.end),
          window.electron.getCashByStudent(range.start, range.end),
          prevRange
            ? window.electron.getCashStats(prevRange.start, prevRange.end)
            : Promise.resolve(null),
          window.electron.getBalanceTotals(range.end),
          window.electron.getTaxableByMonth(range.start, range.end),
          window.electron.getCashStats(yearStart(range), range.end),
        ]);
      setStats(s);
      setByDay(byday);
      setByStudent(bystudent);
      setPrevStats(ps);
      setHistory(hist);
      setCash(c);
      setCashByDay(cbyday);
      setCashByStudent(cbystudent);
      setPrevCash(pc);
      setOpenTotals(totals);
      setTaxable(tax);
      setYearCash(yc);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
    // dataVersion refetches after a sync, a payment or any lesson change
  }, [getActiveRange, getPrevRange, dataVersion]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeRange = getActiveRange();

  const isCash = basis === 'cash';
  const gross = (isCash ? cash?.total : stats?.total) ?? 0;
  const prevGross = (isCash ? prevCash?.total : prevStats?.total) ?? 0;
  const activeByDay = isCash ? cashByDay : byDay;
  const activeByStudent = isCash ? cashByStudent : byStudent;

  // Taxes always follow the cash, whichever view is on screen. Money from students
  // excluded from taxes is still cash, it simply carries no ЄП/ВЗ and lands in the net.
  const cashTotal = cash?.total ?? 0;
  const taxableCash = cash?.taxable ?? cashTotal;
  const exemptCash = cashTotal - taxableCash;
  const taxPeriod = { period, start: activeRange.start, end: activeRange.end };
  const taxes = calculateTaxes(taxRates, taxable, taxPeriod, taxPayments);
  const net = netOf(cashTotal, taxes);

  // The quarter this period is, or belongs to, and the mark it was paid with
  const quarter = quarterOf(new Date(activeRange.start));
  const quarterPayment = taxPayments.find((p) => p.quarter === quarter) ?? null;
  const calculated = calculateTaxes(taxRates, taxable, taxPeriod);
  const isQuarter = period === 'quarter';
  const paidDiff =
    isQuarter && quarterPayment
      ? totalOf(quarterPayment.paid) - totalOf(quarterPayment.calculated)
      : 0;
  const outdated =
    isQuarter &&
    !!quarterPayment &&
    !sameAmounts(calculated, quarterPayment.calculated) &&
    !sameAmounts(calculated, quarterPayment.paid);
  const change = formatChange(gross, prevGross);

  // Net of the period: removed lessons cancel out paid ones, and nothing left
  // over means there is no payment worth naming.
  const cashLessons = cash?.lessons ?? 0;
  const cashSub = cashLessons
    ? `${cashLessons > 0 ? '' : '−'}${Math.abs(cashLessons)} ${lessonsWordUA(Math.abs(cashLessons))} оплачено · база для податків`
    : 'база для податків';

  // Taxes that are off now still show in the periods they were due for
  const lastDay = new Date(new Date(activeRange.end).getTime() - 1);
  const lastMonth = monthOf(new Date(Math.min(lastDay.getTime(), Date.now())));
  const hasTax =
    taxes.total > 0 ||
    taxes.paid.length > 0 ||
    TAXES.some(({ key }) => rateAt(taxRates, key, lastMonth) > 0);

  const noPrice = (stats?.lessons_total ?? 0) > 0 && (stats?.lessons_with_price ?? 0) === 0;

  const esvMonths = taxes.esvMonths.reduce((sum, m) => sum + m.count, 0);
  const showMonthNote = period === 'month' && !!quarterPayment;

  // The two views differ by the advances that moved in or out of the period and by
  // money that has no lessons behind it
  const corrections = cash?.corrections ?? 0;
  const excluded = cash?.excluded ?? 0;
  const earned = stats?.total ?? 0;
  const gap = cashTotal - earned;
  const lessonsGap = gap - corrections;
  const showExemptNote = hasTax && exemptCash !== 0;
  const hasNotes =
    gap !== 0 ||
    corrections !== 0 ||
    excluded !== 0 ||
    showExemptNote ||
    esvMonths > 0 ||
    showMonthNote ||
    taxes.paid.length > 0;
  const signed = (kopiyky: number) => `${kopiyky > 0 ? '+' : '−'}${formatUAH(Math.abs(kopiyky))}`;
  const showAdvance = isCash && openTotals.advance > 0;
  const showDebt = isCash && openTotals.debt > 0;
  const cardCount = 1 + (hasTax ? 2 : 0) + 1 + (showAdvance ? 1 : 0) + (showDebt ? 1 : 0);

  // Both are a balance at a moment, not a sum over the period: what is paid for
  // and not yet given, and what is given and not yet paid for.
  const asOfLabel = lastDay.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });

  return (
    <div className="finance-view flex-1 overflow-y-auto bg-gray-50 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Фінанси</h1>
            <p className="text-sm text-gray-500 mt-0.5">{activeRange.label}</p>
          </div>
          <button
            onClick={() => openSettings('taxes')}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-200 text-gray-700 rounded-lg hover:bg-gray-50 text-sm font-medium"
          >
            <Settings size={16} /> Податки
          </button>
        </div>

        {/* Period tabs + navigator */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-1 bg-white border border-gray-200 rounded-xl p-1">
            {PERIODS.map(({ key, label }) => (
              <button
                key={key}
                onClick={() => setPeriod(key)}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                  period === key
                    ? 'bg-blue-500 text-white shadow-sm'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {period === 'day' && (
            <DayNavigator selectedDate={selectedDay} onChange={setSelectedDay} />
          )}
          {period !== 'day' && period !== 'all' && (
            <PeriodNavigator offset={offset} onOffset={setOffset} label={activeRange.label} />
          )}

          <div className="flex gap-1 bg-white border border-gray-200 rounded-xl p-1">
            {BASES.map(({ key, label, hint }) => (
              <button
                key={key}
                onClick={() => setBasis(key)}
                title={hint}
                className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                  basis === key
                    ? 'bg-blue-500 text-white shadow-sm'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* No price warning */}
        {noPrice && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-amber-800 text-sm">
            ⚠️ Уроки є, але ціна не встановлена.{' '}
            <button
              className="underline font-medium"
              onClick={() => useAppStore.getState().openModal('studentsList')}
            >
              Відкрити список учнів
            </button>
          </div>
        )}

        {/* Only the first load blanks the page; a refresh updates in place */}
        {loading && !stats ? (
          <div className="flex items-center justify-center py-20 text-gray-400">
            <div className="animate-spin rounded-full h-8 w-8 border-2 border-blue-500 border-t-transparent mr-3" />
            Завантаження...
          </div>
        ) : (
          <>
            {/* Summary cards */}
            <div className={`grid gap-4 ${GRID_COLS[cardCount] ?? 'grid-cols-4'}`}>
              <StatCard
                label={isCash ? 'Отримано (каса)' : 'Зароблено (брутто)'}
                value={formatUAH(gross)}
                sub={isCash ? cashSub : 'вартість проведених уроків'}
                accent={gross > 0}
                change={period !== 'all' ? change : undefined}
              >
                {hasTax && yearCash && (isQuarter || period === 'year') && (
                  <DeclaredIncome cash={yearCash} range={activeRange} />
                )}
              </StatCard>
              {hasTax && (
                <StatCard
                  label="Податки"
                  value={formatUAH(taxes.total)}
                  sub={describeAmounts(taxes) || undefined}
                >
                  {isQuarter && (
                    <button
                      type="button"
                      onClick={() => setPayingTaxes(true)}
                      disabled={loading}
                      title={quarterPayment ? 'Змінити або зняти позначку' : undefined}
                      className={`mt-3 flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                        quarterPayment
                          ? 'bg-green-100 text-green-700 hover:bg-green-200'
                          : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                      }`}
                    >
                      {quarterPayment ? (
                        <>
                          <Check size={14} /> Сплачено
                        </>
                      ) : (
                        'Позначити сплаченим'
                      )}
                    </button>
                  )}
                  {paidDiff !== 0 && (
                    <div className="text-xs text-gray-500 mt-2">
                      розраховано {formatUAH(totalOf(quarterPayment!.calculated))}, змінено на{' '}
                      {signed(paidDiff)}
                    </div>
                  )}
                  {outdated && (
                    <div className="text-xs text-amber-700 mt-2">
                      ⚠️ За розрахунком тепер {formatUAH(calculated.total)}
                    </div>
                  )}
                  {showMonthNote && (
                    <div className="text-xs text-gray-400 mt-1">
                      за розрахунком, квартал уже сплачено
                    </div>
                  )}
                </StatCard>
              )}
              {hasTax && <StatCard label="Нетто" value={formatUAH(net)} accent={net > 0} />}
              {showAdvance && (
                <StatCard
                  label={`Аванси на ${asOfLabel}`}
                  value={formatUAH(openTotals.advance)}
                  sub="оплачено наперед, ще не відпрацьовано"
                />
              )}
              {showDebt && (
                <StatCard
                  label={`Уроки в борг на ${asOfLabel}`}
                  value={formatUAH(openTotals.debt)}
                  sub="проведено, але ще не оплачено"
                />
              )}
              <StatCard
                label="Уроків проведено"
                value={String(stats?.lessons_total ?? 0)}
                sub={
                  // Only paid lessons carry a price, so say how many that is
                  stats && stats.lessons_paid < stats.lessons_total
                    ? `${stats.lessons_paid} оплачено — лише вони у «зароблено»`
                    : undefined
                }
              />
            </div>

            {hasNotes && (
              <Collapsible
                title="ℹ️ Пояснення до цифр"
                hint="Звідки різниця між касою і заробленим, як пораховано податки"
                open={notesOpen}
                onToggle={() => setNotesOpen((v) => !v)}
              >
                <div className="space-y-3 text-sm text-gray-600">
                  {(gap !== 0 || corrections !== 0) && (
                    <div>
                      Каса {formatUAH(cashTotal)}, зароблено {formatUAH(earned)}. Різниця{' '}
                      {formatUAH(Math.abs(gap))}:
                      <ul className="list-disc pl-5 mt-1">
                        {lessonsGap !== 0 && (
                          <li>
                            {signed(lessonsGap)}{' '}
                            {lessonsGap > 0
                              ? 'оплати за уроки інших періодів, зазвичай наперед'
                              : 'уроки, оплачені в інших періодах або не враховані в доходах'}
                          </li>
                        )}
                        {corrections !== 0 && <li>{signed(corrections)} коригування доходу</li>}
                      </ul>
                      Податки рахуються з каси, бо ФОП декларує дохід за датою отримання грошей.
                    </div>
                  )}
                  {excluded !== 0 && (
                    <p>Не враховано в доходах і в касі: оплати на {formatUAH(excluded)}.</p>
                  )}
                  {showExemptNote && (
                    <p>
                      Без податків: {formatUAH(exemptCash)}. ЄП і ВЗ рахуються з{' '}
                      {formatUAH(taxableCash)}, а ця сума йде в нетто повністю. ЄСВ від цього не
                      залежить.
                    </p>
                  )}
                  {esvMonths > 0 && (
                    <p>
                      ЄСВ за {esvMonths} {monthsWordUA(esvMonths)}:{' '}
                      {taxes.esvMonths
                        .map(({ value, count }) => `${formatUAH(value)} × ${count}`)
                        .join(' + ')}
                      . Він платиться щомісяця, навіть без уроків. Майбутні місяці не рахуються.
                      {isQuarter && ' Сплатити до 20 числа після кварталу.'}
                    </p>
                  )}
                  {taxes.paid.length > 0 && (
                    <p>
                      Сплачено і закріплено:{' '}
                      {taxes.paid
                        .map((p) => `${quarterLabel(p.quarter)} (${formatUAH(totalOf(p.paid))})`)
                        .join(', ')}
                      . Нові ставки і зміни в оплатах ці суми не змінюють.
                      {isQuarter && quarterPayment?.note && ` Коментар: ${quarterPayment.note}`}
                    </p>
                  )}
                  {showMonthNote && (
                    <p>
                      {quarterLabel(quarter)} позначено сплаченим, а місяць показано за розрахунком,
                      тому сума трьох місяців може відрізнятися від кварталу.
                    </p>
                  )}
                </div>
              </Collapsible>
            )}

            {/* Chart */}
            {activeByDay.length > 0 && period !== 'day' && (
              <div className="bg-white border border-gray-200 rounded-xl p-5">
                <h2 className="text-sm font-semibold text-gray-600 mb-4">
                  {isCash ? 'Оплати по днях' : 'Зароблено по днях'}
                </h2>
                <MiniBarChart data={activeByDay} />
              </div>
            )}

            {/* By student */}
            {activeByStudent.length > 0 && (
              <div className="bg-white border border-gray-200 rounded-xl p-5">
                <h2 className="text-sm font-semibold text-gray-600 mb-4">По учнях</h2>
                <div className="space-y-3">
                  {activeByStudent.map((s) => {
                    const pct =
                      gross > 0
                        ? Math.min(100, Math.max(0, Math.round((s.total / gross) * 100)))
                        : 0;
                    return (
                      <div key={s.student_id} className="flex items-center gap-3">
                        <div className="w-36 text-sm font-medium text-gray-800 truncate">
                          {s.student_name}
                        </div>
                        <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-blue-400 rounded-full"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="text-sm font-semibold text-gray-700 w-28 text-right">
                          {formatUAH(s.total)}
                        </div>
                        <div className="text-xs text-gray-400 w-16 text-right">
                          {s.count !== 0 && `${s.count} ${lessonsWordUA(Math.abs(s.count))}`}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <PaymentsHistory entries={history} />

            <IncomeSimulator />
          </>
        )}

        {payingTaxes && isQuarter && (
          <TaxPaymentModal
            quarter={quarter}
            calculated={{
              single: calculated.single,
              military: calculated.military,
              esv: calculated.esv,
            }}
            payment={quarterPayment}
            onClose={() => setPayingTaxes(false)}
          />
        )}
      </div>
    </div>
  );
}

export default FinanceView;
