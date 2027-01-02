export { LessonStatus } from '../utils/lessonStatus';

// # DATABASE TYPES

export interface Student {
  id: number;
  name: string;
  balance: number;
  /** 0 | 1 — payments from this student stay out of the percentage tax base. */
  is_tax_exempt: number;
  created_at: string;
  completed_lessons_count?: number;
  current_price?: number | null; // kopiyky
}

export interface Lesson {
  id: number;
  student_id: number | null; // null if student was deleted
  student_name_cache: string | null;
  datetime: string;
  previous_datetime: string | null;
  is_completed: number;
  is_paid: number;
  /** 0 | 1 — a free 30-minute trial lesson: no student, no price, no balance. */
  is_trial: number;
  price: number | null; // kopiyky; null until lesson completes
  /** Scheduled lessons only: the prepaid slot it will take, else the current price. */
  expected_price?: number | null; // kopiyky
  payment_bundle_id: number | null;
  created_at: string;
  // Joined fields
  student_name?: string;
  balance?: number;
  student_current_price?: number | null; // kopiyky
}

export interface Schedule {
  id: number;
  student_id: number;
  day_of_week: number; // 0-6 Monday-Sunday
  time: string; // HH:mm
  is_active: number;
  created_at: string;
}

/** How many lessons a student has booked in a normal week (active slots only). */
export interface WeeklyScheduleCount {
  student_id: number;
  per_week: number;
}

export interface LessonPrice {
  id: number;
  student_id: number;
  price: number; // kopiyky
  valid_from: string;
  created_at: string;
}

/** A bundle of N lessons paid at once with a fixed total price. */
export interface PaymentBundle {
  id: number;
  student_id: number | null;
  total_price: number; // kopiyky
  lessons_count: number;
  lessons_used: number;
  created_at: string;
}

/**
 * A discount for exactly lessons_count lessons paid at once: a fixed total, or a
 * percent off the student's own price. student_id = null: for everybody, or with
 * is_template one that waits to be copied to a student.
 */
export interface Discount {
  id: number;
  student_id: number | null;
  lessons_count: number;
  total_price: number; // kopiyky, 0 with a percent
  percent: number | null;
  is_template: number;
  /** Common with a total only: it is for the students who pay this much per lesson. */
  for_price: number | null; // kopiyky
  description: string | null;
  is_active: number;
  created_at: string;
}

export interface AppSettings {
  defaultPrice: number | null; // kopiyky
  defaultBalance: number; // lessons
  /** Lessons start from workFrom:00 until workTo:00. */
  workFrom: number;
  workTo: number;
}

export type TaxKind = 'single' | 'military' | 'esv';

export type TaxAmounts = Record<TaxKind, number>; // kopiyky

/** What a tax costs from a month on, until the next rate of the same tax. */
export interface TaxRate {
  tax: TaxKind;
  month: string; // YYYY-MM
  value: number; // percent, or kopiyky a month for ЄСВ; 0 = switched off
}

/** The base of the percentage taxes received in a month. */
export interface MonthlyTaxable {
  month: string; // YYYY-MM
  taxable: number; // kopiyky
}

export interface TaxPaymentInput {
  paid: TaxAmounts;
  calculated: TaxAmounts;
  note: string | null;
}

/** A quarter marked as paid, with what the app counted for it at that moment. */
export interface TaxPayment extends TaxPaymentInput {
  quarter: string; // YYYY-Q1 .. YYYY-Q4
  created_at: string; // ISO (UTC)
}

type TaxPaymentState = Pick<TaxPayment, 'paid' | 'note'>;

export interface TaxChange {
  id: number;
  quarter: string;
  action: 'add' | 'edit' | 'delete';
  before: TaxPaymentState | null;
  after: TaxPaymentState | null;
  created_at: string; // ISO (UTC)
}

/** A line of the change log, whatever was changed. */
export interface ChangeRow {
  key: string;
  action: 'add' | 'edit' | 'delete';
  created_at: string; // ISO (UTC)
  title: string | null;
  lines: string[];
}

export interface EarningsStats {
  total: number; // kopiyky
  lessons_with_price: number;
  lessons_paid: number; // completed, paid and priced — the ones `total` is built from
  lessons_total: number;
}

export interface EarningsByDay {
  day: string; // YYYY-MM-DD
  total: number; // kopiyky
  count: number;
}

export interface EarningsByStudent {
  student_id: number;
  student_name: string;
  total: number; // kopiyky
  count: number;
}

/** Money actually received in a period — the tax base (касовий метод). */
export interface CashStats {
  total: number; // kopiyky
  taxable: number; // kopiyky; the part of total the percentage taxes are charged on
  lessons: number; // lessons bought
  corrections: number; // kopiyky; the part of total entered as corrections of the income
  excluded: number; // kopiyky; received but kept out of the income, not in total
}

/** One balance change made by the teacher: who paid, for how many lessons, for how much. */
export interface BalanceHistoryEntry {
  id: number;
  student_id: number | null;
  student_name: string;
  lessons: number; // signed: +N paid, -N removed, 0 a correction of the income
  amount: number | null; // kopiyky; null when no price was known
  income: number; // kopiyky; what the row adds to the cash
  note: string | null;
  paid_at: string; // ISO (UTC)
  created_at: string; // ISO (UTC)
  is_tax_exempt: number; // 0 | 1
  is_excluded: number; // 0 | 1
  /** 0 | 1: without money in the ledger there is nothing to change. */
  has_money: number;
  is_edited: number; // 0 | 1
}

export interface PaymentState {
  amount: number | null; // kopiyky
  paidAt: string; // ISO (UTC)
  isTaxExempt: boolean;
  isExcluded: boolean;
  note: string | null;
}

/** What was done to a payment after it was recorded. */
export interface PaymentChange {
  id: number;
  history_id: number;
  student_name: string | null;
  lessons: number;
  action: 'add' | 'edit' | 'delete';
  before: PaymentState | null;
  after: PaymentState | null;
  created_at: string; // ISO (UTC)
}

/** Only what is given is changed; amount is signed kopiyky, paidAt a UTC ISO string. */
export type PaymentEdit = Partial<Omit<PaymentState, 'amount'>> & { amount?: number };

export interface CorrectionInput {
  amount: number;
  paidAt: string;
  isTaxExempt: boolean;
  note: string | null;
}

/** What a payment for N lessons will cost; null when no price is set. */
export interface PaymentQuote {
  total: number; // kopiyky
  discount: Discount | null;
  /** Unpaid lessons it closes, each at the price of its own date. */
  debtLessons: number;
}

/** Where the price of a lesson comes from; all money in kopiyky. */
export interface PriceDetails {
  price: number | null;
  state: 'trial' | 'paid' | 'handPaid' | 'debt' | 'reserved' | 'ahead';
  priceSince: string | null; // ISO (UTC)
  payment: {
    paidAt: string; // ISO (UTC)
    lessons: number;
    amount: number;
    regularPrice: number | null; // per lesson, without a package
    lessonNumber: number | null;
    lessonsLeft: number;
    lessonsRefunded: number;
    /** Total of the whole payment when it was split by price. */
    partOf: number | null;
    isTaxExempt: boolean;
    isExcluded: boolean;
    isEdited: boolean;
    note: string | null;
  } | null;
}

/** What is still open at a moment: paid ahead vs given and not paid for. */
export interface BalanceTotals {
  advance: number; // kopiyky, always >= 0
  debt: number; // kopiyky, always >= 0
}

// # API TYPES

/** Either a total or a percent. A total for everybody names the price it is for. */
export interface DiscountInput {
  lessonsCount: number;
  totalPriceKopiyky: number | null;
  percent: number | null;
  description?: string | null;
  isTemplate?: boolean;
  forPriceKopiyky?: number | null;
}

/** When the starting balance was paid, and whether it counts as income. */
export interface StartingPayment {
  paidAt: string; // UTC ISO
  isExcluded: boolean;
}

export interface AddLessonData {
  studentId: number | null; // null for a trial lesson
  datetime: string;
  isCompleted: boolean;
  isTrial?: boolean;
  /** Trial lesson only: the name typed once, kept on the lesson itself. */
  studentName?: string | null;
}

export interface UpdateLessonData {
  datetime?: string;
  is_completed?: number;
  /** Trial lesson only: it has no student, so its name lives on the lesson. */
  student_name_cache?: string;
}

// # ELECTRON API

export interface ElectronAPI {
  // Students
  getStudents: () => Promise<Student[]>;
  /** balance is lessons already paid for: it is recorded as a payment and needs a price. */
  addStudent: (
    name: string,
    balance: number,
    priceKopiyky?: number | null,
    isTaxExempt?: boolean,
    discounts?: DiscountInput[],
    payment?: StartingPayment | null,
  ) => Promise<{ id: number; name: string; balance: number }>;
  updateBalance: (
    studentId: number,
    amount: number,
  ) => Promise<{ lessons: number; amount: number }>;
  payForLessons: (
    studentId: number,
    amount: number,
    totalPriceKopiyky: number | null,
  ) => Promise<void>;
  markUnpaidLessonsPaid: (studentId: number, count: number) => Promise<void>;
  setStudentTaxExempt: (studentId: number, exempt: boolean) => Promise<void>;
  updateStudentName: (studentId: number, name: string) => Promise<void>;
  /** Open slots and their money: what a refund on deletion gives back. */
  getStudentAdvance: (studentId: number) => Promise<{ lessons: number; amount: number }>;
  /** refundAdvance: hand the advance back as a refund, otherwise it stays as income. */
  deleteStudent: (studentId: number, refundAdvance: boolean) => Promise<void>;

  // Lesson prices (all in kopiyky)
  setStudentPrice: (studentId: number, priceKopiyky: number) => Promise<{ id: number }>;
  getStudentCurrentPrice: (studentId: number) => Promise<LessonPrice | null>;
  getStudentPriceHistory: (studentId: number) => Promise<LessonPrice[]>;
  deleteStudentPrice: (priceId: number) => Promise<void>;

  // Discounts (total_price in kopiyky)
  getDiscounts: (studentId: number) => Promise<Discount[]>;
  getGlobalDiscounts: () => Promise<Discount[]>;
  addDiscount: (studentId: number | null, discount: DiscountInput) => Promise<{ id: number }>;
  setDiscountTemplate: (discountId: number, isTemplate: boolean) => Promise<void>;
  deleteDiscount: (discountId: number) => Promise<void>;
  toggleDiscountActive: (discountId: number) => Promise<void>;
  getPaymentQuote: (studentId: number, count: number) => Promise<PaymentQuote | null>;

  // Settings
  getSettings: () => Promise<AppSettings>;
  saveSettings: (changes: Partial<AppSettings>) => Promise<AppSettings>;

  // Taxes
  getTaxRates: () => Promise<TaxRate[]>;
  setTaxRate: (tax: TaxKind, month: string, value: number) => Promise<void>;
  deleteTaxRate: (tax: TaxKind, month: string) => Promise<void>;
  getTaxableByMonth: (startDate: string, endDate: string) => Promise<MonthlyTaxable[]>;
  getTaxPayments: () => Promise<TaxPayment[]>;
  saveTaxPayment: (quarter: string, payment: TaxPaymentInput) => Promise<void>;
  deleteTaxPayment: (quarter: string) => Promise<void>;
  /** Newest first. */
  getTaxChanges: () => Promise<TaxChange[]>;

  // Financial stats (totals in kopiyky)
  getEarningsStats: (startDate: string, endDate: string) => Promise<EarningsStats>;
  getEarningsByDay: (startDate: string, endDate: string) => Promise<EarningsByDay[]>;
  getEarningsByStudent: (startDate: string, endDate: string) => Promise<EarningsByStudent[]>;
  getCashStats: (startDate: string, endDate: string) => Promise<CashStats>;
  getCashByDay: (startDate: string, endDate: string) => Promise<EarningsByDay[]>;
  getCashByStudent: (startDate: string, endDate: string) => Promise<EarningsByStudent[]>;
  getBalanceTotals: (asOf: string) => Promise<BalanceTotals>;
  getBalanceHistory: (startDate: string, endDate: string) => Promise<BalanceHistoryEntry[]>;

  // Changes to payments
  editPayment: (id: number, changes: PaymentEdit) => Promise<void>;
  deletePayment: (id: number) => Promise<void>;
  addCorrection: (correction: CorrectionInput) => Promise<{ id: number }>;
  /** Of one payment, or of all of them; newest first. */
  getPaymentChanges: (id?: number) => Promise<PaymentChange[]>;

  // Lessons
  getLessons: (startDate: string, endDate: string) => Promise<Lesson[]>;
  getPriceDetails: (id: number) => Promise<PriceDetails | null>;
  addLesson: (data: AddLessonData) => Promise<{ id: number }>;
  updateLesson: (id: number, updates: UpdateLessonData) => Promise<void>;
  toggleLessonPayment: (id: number) => Promise<void>;
  deleteLesson: (id: number) => Promise<void>;

  // Schedules
  getSchedules: (studentId: number) => Promise<Schedule[]>;
  getWeeklyScheduleCounts: () => Promise<WeeklyScheduleCount[]>;
  addSchedule: (studentId: number, dayOfWeek: number, time: string) => Promise<{ id: number }>;
  deleteSchedule: (scheduleId: number) => Promise<void>;
  toggleScheduleActive: (scheduleId: number) => Promise<void>;
  autoCreateLessons: (studentId: number) => Promise<number>;

  // Sync
  syncLessons: () => Promise<number>;

  // Cloud sync
  getSyncSettings: () => Promise<SyncSettings>;
  /** The six digits the bot answered /connect with; wrong or expired is a Rejection. */
  pairSync: (code: string) => Promise<SyncSettings>;
  disableSync: () => Promise<SyncSettings>;
  getSyncStatus: () => Promise<SyncStatus>;
  syncNow: () => Promise<SyncStatus>;
  /** What the phone did since the last call; main forgets it once handed over. */
  takeSyncChanges: () => Promise<SyncChange[]>;
  /** Every intent the desktop decided on, newest first. */
  getSyncHistory: () => Promise<SyncHistoryEntry[]>;
  /** Intents from the phone were decided on; students and lessons need a reload. */
  onSyncChanged: (callback: (event: { decided: number }) => void) => () => void;
  onSyncStatus: (callback: (status: SyncStatus) => void) => () => void;

  // Backups
  getBackupState: () => Promise<BackupState>;
  /** Sends a copy right away when one is due under the new schedule. */
  setBackupFrequency: (frequency: BackupFrequency) => Promise<BackupState>;
  sendBackup: () => Promise<BackupState>;
  /** False when the dialog was closed. */
  saveBackupAs: () => Promise<boolean>;
  deleteBackup: (name: string) => Promise<BackupState>;
  /** A local copy by name, or null to pick a file; the window reloads once restored. */
  restoreBackup: (name: string | null) => Promise<boolean>;

  // Updates
  getReleaseNotes: () => Promise<ReleaseNotes | null>;
  getReleases: () => Promise<ReleaseList>;
}

export interface ReleaseNotes {
  version: string;
  notes: string;
}

export interface ReleaseList {
  /** The version that is running. */
  current: string;
  releases: (ReleaseNotes & { publishedAt: string })[]; // newest first
  /** False when GitHub did not answer and the list is the one saved before. */
  isFresh: boolean;
}

export type BackupFrequency = 'off' | 'daily' | 'weekly' | 'monthly' | 'quarterly';

export interface LocalBackup {
  name: string;
  kind: 'daily' | 'update' | 'restore';
  createdAt: string;
}

export interface BackupState {
  frequency: BackupFrequency;
  /** Without a connected phone there is no chat to send to. */
  paired: boolean;
  sentAt: string | null;
  error: string | null;
  copies: LocalBackup[];
}

export interface SyncSettings {
  hasSecret: boolean;
}

export type SyncState = 'off' | 'idle' | 'syncing' | 'error';

export interface SyncChange {
  status: 'applied' | 'rejected';
  /** One line in Ukrainian, e.g. "Поповнення: Іван, +4 уроки, 1 400 ₴". */
  summary: string;
  reason: string | null;
  /** When the phone recorded it, UTC ISO. */
  createdAt: string;
}

export interface SyncHistoryEntry {
  id: string;
  type: string;
  source: string | null;
  status: 'applied' | 'rejected';
  /** Rows decided on before the history existed carry no line. */
  summary: string | null;
  reason: string | null;
  /** When the phone recorded it and when the desktop decided on it, both UTC ISO. */
  createdAt: string;
  appliedAt: string;
}

export interface SyncStatus {
  state: SyncState;
  lastSyncAt: string | null;
  error: string | null;
  /** The cloud refused the secret: paired again elsewhere or the account is closed. */
  needsPairing: boolean;
}

declare global {
  interface Window {
    electron: ElectronAPI;
  }
}

// # MODAL & STORE TYPES

export interface ModalState {
  addStudent: boolean;
  addLesson: boolean;
  studentsList: boolean;
  editLesson: boolean;
  schedule: boolean;
  discounts: boolean;
  settings: boolean;
  syncHistory: boolean;
}

export type ModalName = keyof ModalState;
export type SettingsTab = 'general' | 'discounts' | 'taxes' | 'cloud' | 'backups' | 'about';
export type Theme = 'default' | 'purple';
export type AppView = 'calendar' | 'finance';

export interface AppState {
  students: Student[];
  studentsLoading: boolean;
  studentsError: string | null;

  lessons: Lesson[];
  lessonsLoading: boolean;
  lessonsError: string | null;
  /** Counter bumped on every lessons reload; a refetch signal for views with own queries. */
  dataVersion: number;

  schedules: Schedule[];
  schedulesLoading: boolean;
  schedulesError: string | null;

  currentWeek: Date;
  currentView: AppView;

  modals: ModalState;
  selectedLesson: Lesson | null;
  selectedStudentForSchedule: Student | null;
  selectedStudentForDiscounts: Student | null;
  prefilledLessonDateTime: Date | null;
  prefilledLessonStudentId: number | null;
  /** The open modal was reached from the students list, so it offers a way back. */
  returnToStudentsList: boolean;

  theme: Theme;
  settings: AppSettings;
  settingsTab: SettingsTab;
  taxRates: TaxRate[];
  taxPayments: TaxPayment[];
  syncStatus: SyncStatus | null;

  // Actions — Students
  loadStudents: () => Promise<void>;
  addStudent: (
    name: string,
    balance: number,
    priceKopiyky?: number | null,
    isTaxExempt?: boolean,
    discounts?: DiscountInput[],
    payment?: StartingPayment | null,
  ) => Promise<Student>;
  deleteStudent: (studentId: number, refundAdvance: boolean) => Promise<void>;
  updateBalance: (studentId: number, amount: number) => Promise<number>;
  setStudentTaxExempt: (studentId: number, exempt: boolean) => Promise<void>;
  updateStudentName: (studentId: number, name: string) => Promise<void>;

  // Actions — Lessons
  loadLessons: () => Promise<void>;
  addLesson: (data: AddLessonData) => Promise<void>;
  updateLesson: (lessonId: number, updates: UpdateLessonData) => Promise<void>;
  toggleLessonPayment: (lessonId: number) => Promise<void>;
  deleteLesson: (lessonId: number) => Promise<void>;
  syncLessons: () => Promise<void>;

  // Actions — Schedules
  loadSchedules: (studentId: number) => Promise<void>;
  addSchedule: (studentId: number, dayOfWeek: number, time: string) => Promise<void>;
  deleteSchedule: (scheduleId: number) => Promise<void>;
  toggleScheduleActive: (scheduleId: number) => Promise<void>;
  autoCreateLessons: (studentId: number) => Promise<number>;

  // Actions — Navigation
  nextWeek: () => void;
  prevWeek: () => void;
  goToToday: () => void;

  // Actions — View
  setView: (view: AppView) => void;

  // Actions — Modals
  openModal: (modalName: ModalName) => void;
  openSettings: (tab?: SettingsTab) => void;
  openAddLessonModal: (datetime: Date | null, studentId?: number) => void;
  setReturnToStudentsList: (value: boolean) => void;
  closeModal: (modalName: ModalName) => void;
  selectLesson: (lesson: Lesson) => void;
  selectStudentForSchedule: (student: Student) => void;
  selectStudentForDiscounts: (student: Student) => void;

  // Actions: settings
  loadSettings: () => Promise<void>;
  saveSettings: (changes: Partial<AppSettings>) => Promise<void>;

  // Actions — Taxes
  loadTaxes: () => Promise<void>;
  setTaxRate: (tax: TaxKind, month: string, value: number) => Promise<void>;
  deleteTaxRate: (tax: TaxKind, month: string) => Promise<void>;
  saveTaxPayment: (quarter: string, payment: TaxPaymentInput) => Promise<void>;
  deleteTaxPayment: (quarter: string) => Promise<void>;

  // Actions — Cloud sync
  setSyncStatus: (status: SyncStatus) => void;

  // App lifecycle
  initialize: () => Promise<void>;
  setTheme: (theme: Theme) => void;
}
