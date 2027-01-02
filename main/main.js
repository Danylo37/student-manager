const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const db = require('./database');
const actions = require('./actions');
const backup = require('./backup');
const { Rejection } = require('./rejection');
const logger = require('./logger');
const { initUpdater, consumeReleaseNotes, listReleases, RELEASES_PAGE } = require('./updater');
const sync = require('./sync/client');
const intents = require('./sync/intents');

let mainWindow;

function createWindow() {
  const iconPath =
    process.platform === 'win32'
      ? path.join(__dirname, '../build/icon.ico')
      : path.join(__dirname, '../build/icon.png');

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  mainWindow.maximize();

  if (process.env.NODE_ENV === 'development') {
    mainWindow
      .loadURL('http://localhost:5173')
      .catch((e) => logger.error('Failed to load dev URL', { error: e.message }));
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow
      .loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
      .catch((e) => logger.error('Failed to load prod file', { error: e.message }));
  }

  mainWindow.webContents.on('did-fail-load', (_e, code, desc) =>
    logger.error('Window failed to load', { code, desc }),
  );
  mainWindow.webContents.on('render-process-gone', (_e, details) =>
    logger.error('Renderer process gone', details),
  );
}

app.whenReady().then(async () => {
  logger.info('Application ready', {
    version: app.getVersion(),
    platform: process.platform,
    nodeVersion: process.versions.node,
    electronVersion: process.versions.electron,
  });

  try {
    backup.openDatabase();
  } catch (error) {
    logger.error('Startup initialization failed', { error: error.message });
    const { dialog } = require('electron');
    if (error instanceof Rejection) {
      const answer = dialog.showMessageBoxSync({
        type: 'warning',
        buttons: ['Завантажити', 'Закрити'],
        defaultId: 0,
        cancelId: 1,
        title: 'Student Manager',
        message: 'Потрібна новіша версія застосунку',
        detail: error.message,
      });
      if (answer === 0) await shell.openExternal(`${RELEASES_PAGE}/latest`);
      app.exit();
      return;
    }
    dialog.showErrorBox('Database Error', `Failed to initialize database: ${error.message}`);
  }

  registerIpcHandlers();
  createWindow();
  initUpdater();
  sync.start();
  backup.start();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', { error: error.message, stack: error.stack });
  const { dialog } = require('electron');
  dialog.showErrorBox('Error', `An error occurred: ${error.message}`);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { reason });
});

// Channels that change nothing; every other one is a mutation the cloud snapshot has to follow.
const READ_ONLY = /^(sync:|backup:|db:get-|db:find-|app:get-)/;

function registerIpcHandlers() {
  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (...args) => {
      try {
        const result = await fn(...args);
        if (!READ_ONLY.test(channel)) sync.markDirty();
        return result;
      } catch (e) {
        if (e instanceof Rejection) logger.warn(`IPC ${channel} refused`, { reason: e.message });
        else logger.error(`IPC ${channel} failed`, { error: e.message });
        throw e;
      }
    });
  };

  // # App
  handle('app:get-release-notes', () => consumeReleaseNotes());
  handle('app:get-releases', () => listReleases());

  // # Students
  handle('db:get-students', () => db.getStudents());
  // Money entered on the desktop is received right now unless a paidAt is given
  handle('db:add-student', (_, name, balance, price, isTaxExempt, discounts, payment) =>
    actions.addStudent(name, balance, price, {
      isTaxExempt: !!isTaxExempt,
      discounts: discounts ?? [],
      paidAt: payment?.paidAt ?? null,
      isExcluded: !!payment?.isExcluded,
    }),
  );
  handle('db:update-balance', (_, studentId, amount) =>
    actions.adjustBalance(studentId, amount, null),
  );
  handle('db:pay-for-lessons', (_, studentId, amount, totalPriceKopiyky) =>
    actions.payForLessons(studentId, amount, totalPriceKopiyky, null),
  );
  handle('db:mark-unpaid-lessons-paid', (_, studentId, count) =>
    db.markOldestUnpaidLessonsAsPaid(studentId, count),
  );
  handle('db:set-student-tax-exempt', (_, studentId, exempt) =>
    db.setStudentTaxExempt(studentId, exempt),
  );
  handle('db:update-student-name', (_, studentId, name) => db.updateStudentName(studentId, name));
  handle('db:get-student-advance', (_, studentId) => db.getStudentAdvance(studentId));
  handle('db:delete-student', (_, studentId, refundAdvance) =>
    actions.deleteStudent(studentId, !!refundAdvance),
  );

  // # Lesson prices
  handle('db:set-student-price', (_, studentId, price) => db.setStudentPrice(studentId, price));
  handle('db:get-student-current-price', (_, studentId) => db.getStudentCurrentPrice(studentId));
  handle('db:get-student-price-history', (_, studentId) => db.getStudentPriceHistory(studentId));
  handle('db:delete-student-price', (_, priceId) => db.deleteStudentPrice(priceId));

  // # Discounts
  handle('db:get-discounts', (_, studentId) => db.getDiscounts(studentId));
  handle('db:get-global-discounts', () => db.getGlobalDiscounts());
  handle('db:add-discount', (_, studentId, discount) => actions.addDiscount(studentId, discount));
  handle('db:set-discount-template', (_, id, isTemplate) =>
    actions.setDiscountTemplate(id, !!isTemplate),
  );
  handle('db:delete-discount', (_, id) => db.deleteDiscount(id));
  handle('db:toggle-discount-active', (_, id) => actions.toggleDiscount(id));
  handle('db:get-payment-quote', (_, studentId, count) => db.quotePayment(studentId, count));

  // Settings
  handle('db:get-settings', () => db.getSettings());
  handle('db:save-settings', (_, changes) => actions.saveSettings(changes));

  // Taxes
  handle('db:get-tax-rates', () => db.getTaxRates());
  handle('db:set-tax-rate', (_, tax, month, value) => actions.setTaxRate(tax, month, value));
  handle('db:delete-tax-rate', (_, tax, month) => actions.deleteTaxRate(tax, month));
  handle('db:get-taxable-by-month', (_, s, e) => db.getTaxableByMonth(s, e));
  handle('db:get-tax-payments', () => db.getTaxPayments());
  handle('db:save-tax-payment', (_, quarter, payment) => actions.saveTaxPayment(quarter, payment));
  handle('db:delete-tax-payment', (_, quarter) => actions.deleteTaxPayment(quarter));
  handle('db:get-tax-changes', () => db.getTaxChanges());

  // # Financial stats
  handle('db:get-earnings-stats', (_, s, e) => db.getEarningsStats(s, e));
  handle('db:get-earnings-by-day', (_, s, e) => db.getEarningsByDay(s, e));
  handle('db:get-earnings-by-student', (_, s, e) => db.getEarningsByStudent(s, e));
  handle('db:get-cash-stats', (_, s, e) => db.getCashStats(s, e));
  handle('db:get-cash-by-day', (_, s, e) => db.getCashByDay(s, e));
  handle('db:get-cash-by-student', (_, s, e) => db.getCashByStudent(s, e));
  handle('db:get-balance-totals', (_, asOf) => db.getBalanceTotals(asOf));
  handle('db:get-balance-history', (_, s, e) => db.getBalanceHistory(s, e));

  // Changes to payments
  handle('db:edit-payment', (_, id, changes) => actions.editPayment(id, changes));
  handle('db:delete-payment', (_, id) => actions.deletePayment(id));
  handle('db:add-correction', (_, correction) => actions.addCorrection(correction));
  handle('db:get-payment-changes', (_, id) => db.getPaymentChanges(id ?? null));

  // # Lessons
  handle('db:get-lessons', (_, s, e) => db.getLessons(s, e));
  handle('db:get-price-details', (_, id) => db.getPriceDetails(id));
  handle('db:add-lesson', (_, data) =>
    actions.addLesson(
      data.studentId,
      data.datetime,
      data.isCompleted,
      data.isTrial,
      data.studentName,
    ),
  );
  handle('db:update-lesson', (_, id, updates) => actions.updateLesson(id, updates));
  handle('db:toggle-lesson-payment', (_, id) => actions.toggleLessonPayment(id, null));
  handle('db:delete-lesson', (_, id) => actions.deleteLesson(id));

  // # Schedules
  handle('db:get-schedules', (_, studentId) => db.getSchedules(studentId));
  handle('db:get-weekly-schedule-counts', () => db.getWeeklyScheduleCounts());
  handle('db:add-schedule', (_, studentId, day, time) => db.addSchedule(studentId, day, time));
  handle('db:delete-schedule', (_, id) => db.deleteSchedule(id));
  handle('db:toggle-schedule-active', (_, id) => db.toggleScheduleActive(id));
  handle('db:auto-create-lessons', (_, studentId) => db.autoCreateLessons(studentId));

  // # Sync
  handle('db:sync-lessons', async () => {
    await sync.pullFirst();
    const completed = db.syncCompletedLessons();
    // Top up the two-week schedule too, otherwise it only grows on app start
    db.autoCreateLessonsForAllStudents();
    return completed;
  });

  // # Cloud sync
  handle('sync:get-settings', () => sync.getSettings());
  handle('sync:pair', (_, code) => sync.pair(code));
  handle('sync:disable', () => {
    backup.setFrequency('off');
    return sync.disable();
  });
  handle('sync:get-status', () => sync.getStatus());
  handle('sync:now', () => sync.sync());
  handle('sync:take-changes', () => sync.takeChanges());
  handle('sync:get-history', () => intents.history(200));

  // Backups
  handle('backup:get-state', () => backup.getState());
  handle('backup:set-frequency', async (_, value) => {
    backup.setFrequency(value);
    await backup.tick();
    return backup.getState();
  });
  handle('backup:send', async () => {
    await backup.send();
    return backup.getState();
  });
  handle('backup:save-as', () => backup.saveAs(mainWindow));
  handle('backup:delete', (_, name) => {
    backup.removeLocal(name);
    return backup.getState();
  });
  handle('backup:restore', async (event, name) => {
    const restored = await backup.restore(mainWindow, name);
    if (restored) event.sender.reload();
    return restored;
  });

  logger.debug('IPC handlers registered');
}
