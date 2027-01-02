import { create } from 'zustand';
import { getWeekStart, getWeekRange } from '../utils/dateHelpers';
import type { Student, Lesson, AddLessonData, Theme, AppView, AppState } from '@/types';

const useAppStore = create<AppState>((set, get) => ({
  // # State
  students: [],
  studentsLoading: false,
  studentsError: null,

  lessons: [],
  lessonsLoading: false,
  lessonsError: null,

  // Bumped on every lessons reload. Views that query the DB themselves
  // (Finance) watch it to refetch after a sync or any lesson change.
  dataVersion: 0,

  schedules: [],
  schedulesLoading: false,
  schedulesError: null,

  currentWeek: getWeekStart(new Date()),
  currentView: 'calendar' as AppView,

  modals: {
    addStudent: false,
    addLesson: false,
    studentsList: false,
    editLesson: false,
    schedule: false,
    discounts: false,
    settings: false,
    syncHistory: false,
  },

  selectedLesson: null,
  selectedStudentForSchedule: null,
  selectedStudentForDiscounts: null,
  prefilledLessonDateTime: null,
  prefilledLessonStudentId: null,
  returnToStudentsList: false,

  theme: (localStorage.getItem('theme') as Theme) || 'default',
  settings: { defaultPrice: null, defaultBalance: 0, workFrom: 9, workTo: 21 },
  settingsTab: 'general',
  taxRates: [],
  taxPayments: [],
  syncStatus: null,

  // # Students

  loadStudents: async () => {
    set({ studentsLoading: true, studentsError: null });
    try {
      const students = await window.electron.getStudents();
      set({ students, studentsLoading: false });
    } catch (error) {
      set({
        studentsError: error instanceof Error ? error.message : 'Error',
        studentsLoading: false,
      });
    }
  },

  addStudent: async (name, balance, priceKopiyky, isTaxExempt, discounts, payment) => {
    const { id } = await window.electron.addStudent(
      name,
      balance,
      priceKopiyky ?? null,
      !!isTaxExempt,
      discounts ?? [],
      payment ?? null,
    );
    await get().loadStudents();
    return get().students.find((s) => s.id === id)!;
  },

  deleteStudent: async (studentId, refundAdvance) => {
    await window.electron.deleteStudent(studentId, refundAdvance);
    await get().loadStudents();
    await get().loadLessons();
  },

  updateBalance: async (studentId, amount) => {
    // Lessons actually added or taken off: a removal stops short of the request
    // when there is less to give back than asked.
    let applied = 0;
    if (amount > 0) {
      // payForLessons: backend auto-detects applicable discount or current price,
      // creates payment bundle, marks unpaid lessons as paid.
      await window.electron.payForLessons(studentId, amount, null);
      applied = amount;
    } else if (amount < 0) {
      applied = (await window.electron.updateBalance(studentId, amount)).lessons;
    }
    await get().loadStudents();
    await get().loadLessons();
    return applied;
  },

  setStudentTaxExempt: async (studentId, exempt) => {
    await window.electron.setStudentTaxExempt(studentId, exempt);
    await get().loadStudents();
  },

  updateStudentName: async (studentId, name) => {
    await window.electron.updateStudentName(studentId, name);
    await get().loadStudents();
    await get().loadLessons();
  },

  // # Lessons

  loadLessons: async () => {
    set({ lessonsLoading: true, lessonsError: null });
    try {
      const { currentWeek } = get();
      const { start, end } = getWeekRange(currentWeek);
      const lessons = await window.electron.getLessons(start, end);
      set((state) => ({ lessons, lessonsLoading: false, dataVersion: state.dataVersion + 1 }));
      // The open lesson is a snapshot: repoint it so the editor shows fresh data.
      const open = get().selectedLesson;
      if (open) {
        const fresh = lessons.find((l) => l.id === open.id);
        if (fresh) set({ selectedLesson: fresh });
      }
    } catch (error) {
      set({
        lessonsError: error instanceof Error ? error.message : 'Error',
        lessonsLoading: false,
      });
    }
  },

  addLesson: async (lessonData: AddLessonData) => {
    await window.electron.addLesson(lessonData);
    await get().loadLessons();
    await get().loadStudents();
  },

  updateLesson: async (lessonId, updates) => {
    await window.electron.updateLesson(lessonId, updates);
    await get().loadLessons();
    await get().loadStudents();
  },

  toggleLessonPayment: async (lessonId) => {
    await window.electron.toggleLessonPayment(lessonId);
    await get().loadLessons();
    await get().loadStudents();
  },

  deleteLesson: async (lessonId) => {
    await window.electron.deleteLesson(lessonId);
    await get().loadLessons();
    await get().loadStudents();
  },

  syncLessons: async () => {
    await window.electron.syncLessons();
    await get().loadLessons();
    await get().loadStudents();
  },

  // # Schedules

  loadSchedules: async (studentId) => {
    set({ schedulesLoading: true, schedulesError: null });
    try {
      const schedules = await window.electron.getSchedules(studentId);
      set({ schedules, schedulesLoading: false });
    } catch (error) {
      set({
        schedulesError: error instanceof Error ? error.message : 'Error',
        schedulesLoading: false,
      });
    }
  },

  addSchedule: async (studentId, dayOfWeek, time) => {
    await window.electron.addSchedule(studentId, dayOfWeek, time);
    await get().loadSchedules(studentId);
  },

  deleteSchedule: async (scheduleId) => {
    const studentId = get().selectedStudentForSchedule?.id;
    await window.electron.deleteSchedule(scheduleId);
    if (studentId) await get().loadSchedules(studentId);
  },

  toggleScheduleActive: async (scheduleId) => {
    const studentId = get().selectedStudentForSchedule?.id;
    await window.electron.toggleScheduleActive(scheduleId);
    if (studentId) await get().loadSchedules(studentId);
  },

  autoCreateLessons: async (studentId) => {
    const created = await window.electron.autoCreateLessons(studentId);
    await get().loadLessons();
    await get().loadStudents();
    return created;
  },

  // Taxes

  loadTaxes: async () => {
    try {
      const [taxRates, taxPayments] = await Promise.all([
        window.electron.getTaxRates(),
        window.electron.getTaxPayments(),
      ]);
      set({ taxRates, taxPayments });
    } catch (error) {
      console.error('Failed to load taxes:', error);
    }
  },

  setTaxRate: async (tax, month, value) => {
    await window.electron.setTaxRate(tax, month, value);
    await get().loadTaxes();
  },

  deleteTaxRate: async (tax, month) => {
    await window.electron.deleteTaxRate(tax, month);
    await get().loadTaxes();
  },

  saveTaxPayment: async (quarter, payment) => {
    await window.electron.saveTaxPayment(quarter, payment);
    await get().loadTaxes();
  },

  deleteTaxPayment: async (quarter) => {
    await window.electron.deleteTaxPayment(quarter);
    await get().loadTaxes();
  },

  // # Cloud sync

  setSyncStatus: (syncStatus) => set({ syncStatus }),

  // # Navigation

  nextWeek: () => {
    const next = new Date(get().currentWeek);
    next.setDate(next.getDate() + 7);
    set({ currentWeek: getWeekStart(next) });
    void get().loadLessons();
  },

  prevWeek: () => {
    const prev = new Date(get().currentWeek);
    prev.setDate(prev.getDate() - 7);
    set({ currentWeek: getWeekStart(prev) });
    void get().loadLessons();
  },

  goToToday: () => {
    set({ currentWeek: getWeekStart(new Date()) });
    void get().loadLessons();
  },

  setView: (view) => set({ currentView: view }),

  // # Modals

  openModal: (modalName) => set((state) => ({ modals: { ...state.modals, [modalName]: true } })),

  openSettings: (tab = 'general') => {
    set({ settingsTab: tab });
    get().openModal('settings');
  },

  setReturnToStudentsList: (value) => set({ returnToStudentsList: value }),

  openAddLessonModal: (datetime, studentId) => {
    set({ prefilledLessonDateTime: datetime, prefilledLessonStudentId: studentId ?? null });
    set((state) => ({ modals: { ...state.modals, addLesson: true } }));
  },

  closeModal: (modalName) => {
    set((state) => ({ modals: { ...state.modals, [modalName]: false } }));
    // Closing the list itself keeps the flag: it is set right before the list closes.
    if (modalName !== 'studentsList') set({ returnToStudentsList: false });
    if (modalName === 'editLesson') set({ selectedLesson: null });
    if (modalName === 'schedule') set({ selectedStudentForSchedule: null, schedules: [] });
    if (modalName === 'discounts') set({ selectedStudentForDiscounts: null });
    if (modalName === 'addLesson')
      set({ prefilledLessonDateTime: null, prefilledLessonStudentId: null });
  },

  selectLesson: (lesson: Lesson) => {
    set({ selectedLesson: lesson });
    get().openModal('editLesson');
  },

  selectStudentForSchedule: (student: Student) => set({ selectedStudentForSchedule: student }),

  selectStudentForDiscounts: (student: Student) => {
    set({ selectedStudentForDiscounts: student });
    get().openModal('discounts');
  },

  // Settings

  loadSettings: async () => set({ settings: await window.electron.getSettings() }),

  saveSettings: async (changes) => set({ settings: await window.electron.saveSettings(changes) }),

  // # App lifecycle

  initialize: async () => {
    await get().syncLessons();
    await Promise.all([
      get().loadStudents(),
      get().loadLessons(),
      get().loadTaxes(),
      get().loadSettings(),
    ]);
  },

  setTheme: (theme) => {
    localStorage.setItem('theme', theme);
    set({ theme });
  },
}));

export default useAppStore;
