#!/usr/bin/env node
'use strict';

// Replays the money paths on throwaway databases and checks that the ledger
// ends up identical whichever way a mutation arrives: through the IPC handlers
// or through an intent. Also checks that a repeated intent changes nothing, that
// expected rejections write nothing, and that a failure inside an action rolls
// the whole action back.
//
//   node scripts/ledger-check.js
//   node scripts/ledger-check.js --before <dir> --fixed BUG-2
//        also replay through another checkout's main/ (a git worktree of the
//        previous commit) and diff the two; --fixed names the LEDGER-BUG tags
//        this tree fixes and the old one still has
//
// With --before, every scenario must end up byte for byte the same on both
// trees, except the ones whose `fixed` tag is named in --fixed: those must
// differ, and their `expect` assertions must fail on the old tree and pass on
// the new one. That is how a fix commit shows it changed exactly the scenario
// it meant to.
//
// main/ needs electron for app.getPath and ipcMain.handle, so a stand-in is
// served from here and the handlers are collected instead of registered.

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { randomUUID } = require('crypto');

// # ELECTRON STAND-IN

const state = { userData: null, handlers: null, startupError: null };

const fakeElectron = {
  app: {
    isPackaged: false,
    getPath: () => state.userData,
    getVersion: () => 'ledger-check',
    whenReady: () => Promise.resolve(),
    on() {},
  },
  BrowserWindow: class {
    constructor() {
      this.webContents = { on() {}, openDevTools() {} };
    }
    maximize() {}
    loadURL() {
      return Promise.resolve();
    }
    loadFile() {
      return Promise.resolve();
    }
    static getAllWindows() {
      return [];
    }
  },
  ipcMain: {
    handle: (channel, fn) => {
      state.handlers[channel] = fn;
    },
  },
  dialog: {
    showErrorBox: (title, message) => {
      state.startupError = new Error(`${title}: ${message}`);
    },
    showMessageBox: async () => ({ response: 1 }),
  },
};

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return fakeElectron;
  if (request === 'electron-updater') return { autoUpdater: {} };
  return originalLoad.call(this, request, ...rest);
};

// schema.sql is read from the tree itself in development
process.env.NODE_ENV = 'development';
// Days are local, so the checks need a zone where they differ from UTC
process.env.TZ = 'Europe/Kyiv';

const tempDirs = [];

/** Boot one main/ tree on a fresh database, the way electron would. */
async function loadTree(mainDir) {
  state.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-check-'));
  tempDirs.push(state.userData);
  state.handlers = {};
  state.startupError = null;

  for (const file of Object.keys(require.cache)) {
    if (file.startsWith(mainDir + path.sep)) delete require.cache[file];
  }
  require(path.join(mainDir, 'main.js'));
  require(path.join(mainDir, 'logger.js')).silent = true;
  await new Promise((resolve) => setImmediate(resolve));
  if (state.startupError) throw state.startupError;
  process.removeAllListeners('uncaughtException');
  process.removeAllListeners('unhandledRejection');

  const Database = require('better-sqlite3');
  const tree = {
    mainDir,
    handlers: state.handlers,
    db: require(path.join(mainDir, 'database.js')),
    raw: new Database(path.join(state.userData, 'students.db')),
  };
  const intentsFile = path.join(mainDir, 'sync', 'intents.js');
  if (fs.existsSync(intentsFile)) tree.intents = require(intentsFile);
  return tree;
}

// # DRIVERS
//
// The same eight operations, sent the way the renderer sends them (IPC
// channels) or wrapped as intents. Both return promises so scenarios read the
// same either way. `attempt` runs an operation that may be refused and returns
// the refusal instead of throwing, so a scenario can expect one.

async function attempt(fn) {
  try {
    await fn();
    return null;
  } catch (error) {
    return error.message;
  }
}

/** Deleting a student is desktop-only, so both drivers send it the IPC way. */
const removeStudent = (tree) => (studentId, refundAdvance) =>
  tree.handlers['db:delete-student']({}, studentId, refundAdvance);

function viaHandlers(tree) {
  const call = (channel, ...args) => tree.handlers[channel]({}, ...args);
  return {
    name: 'handlers',
    tree,
    attempt,
    removeStudent: removeStudent(tree),
    addStudent: async (name, balance, price, exempt = false, discount = null) => {
      // One package until 1.7, a list since then
      const packages =
        tree.handlers['db:set-discount-template'] && discount ? [discount] : discount;
      return (await call('db:add-student', name, balance, price, exempt, packages)).id;
    },
    pay: (studentId, lessons, total = null) =>
      call('db:pay-for-lessons', studentId, lessons, total),
    adjust: (studentId, lessons) => call('db:update-balance', studentId, lessons),
    addLesson: async (studentId, datetime, extra = {}) =>
      (await call('db:add-lesson', { studentId, datetime, isCompleted: false, ...extra })).id,
    move: (lessonId, datetime) => call('db:update-lesson', lessonId, { datetime }),
    complete: (lessonId, done) =>
      call('db:update-lesson', lessonId, { is_completed: done ? 1 : 0 }),
    remove: (lessonId) => call('db:delete-lesson', lessonId),
    toggle: (lessonId) => call('db:toggle-lesson-payment', lessonId),
  };
}

function viaIntents(tree) {
  const apply = (type, payload, createdAt = new Date().toISOString()) => {
    const intent = { id: randomUUID(), type, payload, createdAt, source: 'ledger-check' };
    const outcome = tree.intents.apply(intent);
    if (outcome.status !== 'applied') {
      throw new Error(`${type} ${JSON.stringify(payload)} -> ${outcome.status}: ${outcome.reason}`);
    }
    return outcome.result;
  };
  return {
    name: 'intents',
    tree,
    apply,
    attempt,
    removeStudent: removeStudent(tree),
    addStudent: async (name, balance, price) =>
      apply('student.add', { name, balance, priceKopiyky: price }).id,
    pay: async (studentId, lessons, total = null) =>
      apply('balance.pay', { studentId, lessons, totalPriceKopiyky: total }),
    adjust: async (studentId, lessons) => apply('balance.adjust', { studentId, lessons }),
    addLesson: async (studentId, datetime, extra = {}) =>
      apply('lesson.add', { studentId, datetime, ...extra }).id,
    move: async (lessonId, datetime) => apply('lesson.move', { lessonId, datetime }),
    complete: async (lessonId, done) => apply('lesson.complete', { lessonId, isCompleted: done }),
    remove: async (lessonId) => apply('lesson.delete', { lessonId }),
    toggle: async (lessonId) => apply('lesson.togglePayment', { lessonId }),
  };
}

// # SNAPSHOT

const WIDE = ['2000-01-01T00:00:00.000Z', '2100-01-01T00:00:00.000Z'];
const FAR = '2100-01-01T00:00:00.000Z';

// Every business column except the timestamps, which differ run to run
const TABLES = {
  students: 'SELECT id, name, balance, is_tax_exempt FROM students ORDER BY id',
  payment_bundles: `SELECT id, student_id, total_price, lessons_count, lessons_used,
      lessons_cancelled, amount_cancelled, is_tax_exempt FROM payment_bundles ORDER BY id`,
  lessons: `SELECT id, student_id, student_name_cache, datetime, previous_datetime, is_completed,
      is_paid, is_trial, price, payment_bundle_id FROM lessons ORDER BY id`,
  balance_history:
    'SELECT id, student_id, student_name_cache, lessons, amount FROM balance_history ORDER BY id',
  lesson_prices: 'SELECT id, student_id, price FROM lesson_prices ORDER BY id',
  deleted_lesson_slots: 'SELECT id, student_id, datetime FROM deleted_lesson_slots ORDER BY id',
};

function snapshot(tree) {
  const rows = {};
  for (const [table, sql] of Object.entries(TABLES)) rows[table] = tree.raw.prepare(sql).all();
  const { total, taxable, lessons } = tree.db.getCashStats(...WIDE);
  return {
    rows,
    cash: { total, taxable, lessons },
    earned: tree.db.getEarningsStats(...WIDE),
    open: tree.db.getBalanceTotals(FAR),
  };
}

/** First difference between two snapshots, or null. */
function diff(a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  for (const table of Object.keys(TABLES)) {
    const n = Math.max(a.rows[table].length, b.rows[table].length);
    for (let i = 0; i < n; i++) {
      const ra = JSON.stringify(a.rows[table][i]);
      const rb = JSON.stringify(b.rows[table][i]);
      if (ra !== rb) return `${table}[${i}]\n      ${ra}\n      ${rb}`;
    }
  }
  for (const key of ['cash', 'earned', 'open']) {
    const ja = JSON.stringify(a[key]);
    const jb = JSON.stringify(b[key]);
    if (ja !== jb) return `${key}: ${ja} vs ${jb}`;
  }
  return 'differs';
}

const uah = (kopiyky) => (kopiyky / 100).toFixed(2);

function summary(s) {
  const balances = s.rows.students.map((r) => `#${r.id}=${r.balance}`).join(' ') || '-';
  return (
    `cash ${uah(s.cash.total)} (taxable ${uah(s.cash.taxable)}, lessons ${s.cash.lessons}) ` +
    `earned ${uah(s.earned.total)} advance ${uah(s.open.advance)} debt ${uah(s.open.debt)} ` +
    `balances ${balances}`
  );
}

// # SCENARIOS

const PRICE = 50000; // 500 ₴ per lesson
const at = (hours) => new Date(Date.UTC(2030, 0, 1, 10) + hours * 3600e3).toISOString();

/** Add and complete `count` lessons, one per hour starting at slot `from`. */
async function given(t, studentId, count, from = 0) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    const id = await t.addLesson(studentId, at(from + i));
    await t.complete(id, true);
    ids.push(id);
  }
  return ids;
}

// `real` is the money that actually changed hands, so the printout shows where
// the ledger is known to drift (the LEDGER-BUG markers) and that the drift is
// the same before and after. `intents: false` marks a path the intent guards
// refuse on purpose; those run through the handlers only. `expect` lists
// assertions as [label, ok] pairs; with `fixed: 'BUG-N'` named in --fixed they
// must fail on the --before tree and the scenario must come out different there.
const scenarios = [
  {
    name: 'пополнение со скидкой: 10 уроків за 4000 ₴, 12 проведено',
    real: 400000,
    run: async (t) => {
      const s = await t.addStudent('Знижка', 0, PRICE);
      t.tree.db.addDiscount(s, 10, 400000, '10 уроків');
      await t.pay(s, 10);
      await given(t, s, 12);
    },
  },
  {
    name: 'возврат с отменой предоплаченных: оплата 5, 3 проведено, знято 4',
    real: 250000 - 200000,
    run: async (t) => {
      const s = await t.addStudent('Повернення', 0, PRICE);
      await t.pay(s, 5);
      await given(t, s, 3);
      await t.adjust(s, -4);
    },
  },
  {
    name: 'урок оплачен задним числом (💵 на долговом), потом пополнение 3',
    real: 50000 + 150000,
    run: async (t) => {
      const s = await t.addStudent('Борг', 0, PRICE);
      const [first] = await given(t, s, 2);
      await t.toggle(first);
      await t.pay(s, 3);
    },
  },
  {
    name: 'ошибочное пополнение 10, снято 5, добавлено 2 через баланс',
    real: 500000 - 250000 + 100000,
    run: async (t) => {
      const s = await t.addStudent('Помилка', 0, PRICE);
      await t.pay(s, 10);
      await t.adjust(s, -5);
      await t.adjust(s, 2);
    },
  },
  {
    name: 'перенос запланированного, проведён и отменён, удалён запланированный, пробный',
    real: 100000,
    run: async (t) => {
      const s = await t.addStudent('Рух', 0, PRICE);
      await t.pay(s, 2);
      const a = await t.addLesson(s, at(0));
      await t.move(a, at(5));
      await t.complete(a, true);
      await t.complete(a, false);
      const b = await t.addLesson(s, at(1));
      await t.remove(b);
      const trial = await t.addLesson(null, at(2), { isTrial: true, studentName: 'Пробний' });
      await t.complete(trial, true);
    },
  },
  {
    name: 'LEDGER-BUG-2: учень без цены, 2 проведено, пополнение 3 и 💵',
    real: null,
    fixed: 'BUG-2',
    run: async (t) => {
      const s = await t.addStudent('Без ціни', 0, null);
      const [first] = await given(t, s, 2);
      return {
        pay: await t.attempt(() => t.pay(s, 3)),
        toggle: await t.attempt(() => t.toggle(first)),
      };
    },
    expect: (snap, tree, notes) => [
      ['пополнение без цены отклонено', !!notes.pay && notes.pay.includes('Вкажіть ціну уроку')],
      ['💵 без цены отклонено', !!notes.toggle && notes.toggle.includes('Вкажіть ціну уроку')],
      ['баланс не изменился: -2', snap.rows.students[0].balance === -2],
      ['уроки остались неоплаченными', snap.rows.lessons.every((l) => l.is_paid === 0)],
      [
        'ни бандлов, ни истории',
        snap.rows.payment_bundles.length === 0 && snap.rows.balance_history.length === 0,
      ],
    ],
  },
  {
    name: 'ціна 0: пополнение 3, 4 проведено, 💵 на долговом — касса не трогается',
    real: 0,
    fixed: 'PRICE-0',
    run: async (t) => {
      const s = await t.addStudent('Нуль', 0, 0);
      const pay = await t.attempt(() => t.pay(s, 3));
      const ids = await given(t, s, 4);
      const toggle = await t.attempt(() => t.toggle(ids[3]));
      return { pay, toggle };
    },
    expect: (snap, tree, notes) => [
      ['пополнение и 💵 с ценой 0 не отклонены', notes.pay === null && notes.toggle === null],
      [
        'бандлы на 0 ₴: 3 урока и 1 урок',
        snap.rows.payment_bundles.some((b) => b.lessons_count === 3 && b.total_price === 0) &&
          snap.rows.payment_bundles.some((b) => b.lessons_count === 1 && b.total_price === 0),
      ],
      [
        'все 4 урока оплачены по 0',
        snap.rows.lessons.every((l) => l.is_paid === 1 && l.price === 0),
      ],
      [
        'касса 0, аванс 0, долг 0, баланс 0',
        snap.cash.total === 0 &&
          snap.open.advance === 0 &&
          snap.open.debt === 0 &&
          snap.rows.students[0].balance === 0,
      ],
    ],
  },
  {
    name: 'LEDGER-BUG-3: стартовый баланс 3 — оплата в день создания, 4 проведено; перенос старой предоплаты ценой 0; баланс без цены',
    real: 150000,
    fixed: 'BUG-3',
    run: async (t) => {
      const s = await t.addStudent('Старт', 3, PRICE);
      await given(t, s, 4);
      // Lessons paid before the ledger existed: a price of 0 keeps the cash untouched
      const old = await t.addStudent('Перенос', 2, 0);
      await given(t, old, 1, 10);
      return { noPrice: await t.attempt(() => t.addStudent('Без ціни', 2, null)) };
    },
    expect: (snap, tree, notes) => [
      [
        'стартовый баланс — платёж: касса 1500, бандл на 3 урока',
        snap.cash.total === 150000 &&
          snap.rows.payment_bundles.some(
            (b) => b.student_id === 1 && b.lessons_count === 3 && b.total_price === 150000,
          ),
      ],
      [
        '3 урока оплачены из бандла, четвёртый — долг 500',
        snap.rows.lessons.filter((l) => l.student_id === 1 && l.is_paid === 1).length === 3 &&
          snap.open.debt === 50000,
      ],
      [
        'история: +3 на 1500',
        snap.rows.balance_history.some(
          (h) => h.student_id === 1 && h.lessons === 3 && h.amount === 150000,
        ),
      ],
      [
        'перенос ценой 0: бандл 2 урока на 0 ₴, урок оплачен по 0',
        snap.rows.payment_bundles.some(
          (b) => b.student_id === 2 && b.lessons_count === 2 && b.total_price === 0,
        ) && snap.rows.lessons.some((l) => l.student_id === 2 && l.is_paid === 1 && l.price === 0),
      ],
      [
        'баланс без цены отклонён, ученик не создан',
        !!notes.noPrice &&
          notes.noPrice.includes('Вкажіть ціну уроку') &&
          snap.rows.students.length === 2,
      ],
      [
        'балансы -1 и 1',
        snap.rows.students[0].balance === -1 && snap.rows.students[1].balance === 1,
      ],
    ],
  },
  {
    name: 'создание с пакетом из формы и без податків: баланс 10 по пакету 4000, 2 проведено',
    real: 400000,
    intents: false,
    fixed: 'BUG-3',
    run: async (t) => {
      const s = await t.addStudent('Пакет', 10, PRICE, true, {
        lessonsCount: 10,
        totalPriceKopiyky: 400000,
      });
      await given(t, s, 2);
    },
    expect: (snap) => [
      [
        'платёж по пакету: касса 4000, taxable 0',
        snap.cash.total === 400000 && snap.cash.taxable === 0,
      ],
      [
        'бандл 10 уроков на 4000 со снимком пільги',
        snap.rows.payment_bundles.some(
          (b) => b.lessons_count === 10 && b.total_price === 400000 && b.is_tax_exempt === 1,
        ),
      ],
      ['ученик без податків', snap.rows.students[0].is_tax_exempt === 1],
      [
        '2 урока по 400 из пакета, баланс 8',
        snap.rows.lessons.filter((l) => l.is_paid === 1 && l.price === 40000).length === 2 &&
          snap.rows.students[0].balance === 8,
      ],
    ],
  },
  {
    name: 'LEDGER-BUG-4: оплата 5, 6 проведено, удалён оплаченный, 💵 на бывшем долговом; отмена проведения',
    real: 250000 + 100000,
    fixed: 'BUG-4',
    run: async (t) => {
      const s = await t.addStudent('Слот', 0, PRICE);
      await t.pay(s, 5);
      const ids = await given(t, s, 6);
      await t.remove(ids[2]);
      const toggle = await t.attempt(() => t.toggle(ids[5]));
      // The same through un-completing: the freed slot goes to the debt lesson
      const u = await t.addStudent('Скасування', 0, PRICE);
      await t.pay(u, 2);
      const [first] = await given(t, u, 3, 10);
      await t.complete(first, false);
      await t.complete(first, true);
      return { toggle };
    },
    expect: (snap, tree, notes) => {
      const lesson = (id) => snap.rows.lessons.find((l) => l.id === id);
      return [
        [
          'освободившийся слот занял шестой урок',
          lesson(6).is_paid === 1 && lesson(6).payment_bundle_id === 1,
        ],
        ['💵 на оплаченном отклонён', !!notes.toggle && notes.toggle.includes('Урок уже оплачено')],
        [
          'после отмены проведения слот ушёл долговому уроку',
          lesson(9).is_paid === 1 && lesson(7).is_paid === 0 && lesson(7).price === 50000,
        ],
        [
          'кэш = реальные деньги: 3500, аванс 0, долг 500',
          snap.cash.total === 350000 && snap.open.advance === 0 && snap.open.debt === 50000,
        ],
        [
          'балансы 0 и -1',
          snap.rows.students[0].balance === 0 && snap.rows.students[1].balance === -1,
        ],
      ];
    },
  },
  {
    name: 'LEDGER-BUG-5: оплата 5, флаг пільги, знято 2, оплата 3 (пільга), знято 4',
    real: 250000 - 100000 + 150000 - 200000,
    fixed: 'BUG-5',
    run: async (t) => {
      const s = await t.addStudent('Пільга', 0, PRICE);
      await t.pay(s, 5);
      t.tree.db.setStudentTaxExempt(s, true);
      await t.adjust(s, -2);
      await t.pay(s, 3);
      await t.adjust(s, -4);
    },
    expect: (snap) => {
      const refund = (lessons, total, exempt) =>
        snap.rows.payment_bundles.some(
          (b) =>
            b.lessons_count === lessons && b.total_price === total && b.is_tax_exempt === exempt,
        );
      return [
        ['taxable = 2500 − 1000 − 500 = 1000', snap.cash.taxable === 100000],
        ['возврат 2 наследует базу оплаты: -2/-1000 без пільги', refund(-2, -100000, 0)],
        ['возврат 4 разбит по флагу: -3/-1500 пільга', refund(-3, -150000, 1)],
        ['возврат 4 разбит по флагу: -1/-500 без пільги', refund(-1, -50000, 0)],
        [
          'история: одно снятие -4 на 2000',
          snap.rows.balance_history.some((h) => h.lessons === -4 && h.amount === -200000),
        ],
      ];
    },
  },
  {
    name: 'LEDGER-BUG-6: оплата 5, 2 проведено, ученик удалён, аванс оставлен как доход',
    real: 250000,
    run: async (t) => {
      const s = await t.addStudent('Пішов', 0, PRICE);
      await t.pay(s, 5);
      await given(t, s, 2);
      await t.removeStudent(s, false);
    },
    expect: (snap) => [
      [
        'деньги остались в кассе: 2500, аванс закрыт',
        snap.cash.total === 250000 && snap.open.advance === 0,
      ],
      ['строки возврата нет', snap.rows.payment_bundles.length === 1],
    ],
  },
  {
    name: 'LEDGER-BUG-6: оплата 5, 2 проведено, ученик удалён, аванс возвращён',
    real: 250000 - 150000,
    fixed: 'BUG-6',
    run: async (t) => {
      const s = await t.addStudent('Пішов', 0, PRICE);
      await t.pay(s, 5);
      await given(t, s, 2);
      // What the dialog offers to give back, read the way the renderer reads it
      const advance = t.tree.handlers['db:get-student-advance']
        ? await t.tree.handlers['db:get-student-advance']({}, s)
        : null;
      await t.removeStudent(s, true);
      return { advance };
    },
    expect: (snap, tree, notes) => [
      [
        'диалогу показано: 3 урока на 1500',
        !!notes.advance && notes.advance.lessons === 3 && notes.advance.amount === 150000,
      ],
      ['возврат 3 уроков на 1500: касса 1000', snap.cash.total === 100000],
      [
        'строка возврата -3/-1500 без владельца',
        snap.rows.payment_bundles.some(
          (b) => b.student_id === null && b.lessons_count === -3 && b.total_price === -150000,
        ),
      ],
      [
        'история: -3 на 1500 с именем ученика',
        snap.rows.balance_history.some(
          (h) =>
            h.student_id === null &&
            h.student_name_cache === 'Пішов' &&
            h.lessons === -3 &&
            h.amount === -150000,
        ),
      ],
      [
        'аванс 0, ученика нет, проведённые уроки оплачены и остались',
        snap.open.advance === 0 &&
          snap.rows.students.length === 0 &&
          snap.rows.lessons.length === 2 &&
          snap.rows.lessons.every((l) => l.student_id === null && l.is_paid === 1),
      ],
    ],
  },
  {
    name: 'LEDGER-BUG-1: должник удалён, 💵 на его уроке',
    real: 50000,
    fixed: 'BUG-1',
    run: async (t) => {
      const s = await t.addStudent('Боржник', 0, PRICE);
      const [first] = await given(t, s, 2);
      await t.removeStudent(s, false);
      await t.toggle(first);
    },
    expect: (snap) => [
      ['деньги в кэше: 500', snap.cash.total === 50000],
      [
        'бандл без владельца на 1 урок, слот занят',
        snap.rows.payment_bundles.some(
          (b) =>
            b.student_id === null &&
            b.lessons_count === 1 &&
            b.total_price === 50000 &&
            b.lessons_used === 1,
        ),
      ],
      ['урок привязан к бандлу', snap.rows.lessons[0].payment_bundle_id !== null],
      [
        'история: оплата от удалённого ученика',
        snap.rows.balance_history.some(
          (h) => h.student_id === null && h.lessons === 1 && h.amount === 50000,
        ),
      ],
    ],
  },
  {
    name: 'LEDGER-BUG-7: пакет по 400, ошибочный +1 по 500, внесён прошлый урок, снято 1',
    real: 400000 + 50000 - 50000,
    fixed: 'BUG-7',
    run: async (t) => {
      const s = await t.addStudent('Пакет', 0, PRICE);
      t.tree.db.addDiscount(s, 10, 400000, '10 уроків');
      await t.pay(s, 10);
      await given(t, s, 10, 10);
      await t.pay(s, 1);
      await given(t, s, 1, 0);
      await t.adjust(s, -1);
    },
    expect: (snap) => [
      ['кэш сошёлся с реальными деньгами: 4000', snap.cash.total === 400000],
      [
        'возврат снял слот ошибочной оплаты: -1/-500',
        snap.rows.payment_bundles.some((b) => b.lessons_count === -1 && b.total_price === -50000),
      ],
      [
        'пакет цел: 10 оплаченных уроков по 400',
        snap.rows.lessons.filter((l) => l.is_paid === 1 && l.price === 40000).length === 10,
      ],
      [
        'отцеплен урок ошибочной оплаты: долг 500',
        snap.open.debt === 50000 &&
          snap.rows.lessons.some((l) => l.is_paid === 0 && l.price === 50000),
      ],
    ],
  },
  {
    name: 'LEDGER-BUG-9: оплата 2, знято 5; ручной баланс 3 (старая версия), знято 2; нечего снимать',
    real: 100000 - 100000,
    fixed: 'BUG-9',
    run: async (t) => {
      const a = await t.addStudent('Двічі', 0, PRICE);
      await t.pay(a, 2);
      const over = await t.attempt(() => t.adjust(a, -5));
      // A balance an older version wrote straight to the student: no payment behind it
      const h = await t.addStudent('Рука', 0, PRICE);
      t.tree.raw.prepare('UPDATE students SET balance = 3 WHERE id = ?').run(h);
      const hand = await t.attempt(() => t.adjust(h, -2));
      const n = await t.addStudent('Нуль', 0, PRICE);
      const nothing = await t.attempt(() => t.adjust(n, -1));
      return { over, hand, nothing };
    },
    expect: (snap, tree, notes) => [
      [
        'снято 2 из 5: баланс 0, строка возврата -2 на 1000',
        snap.rows.students[0].balance === 0 &&
          snap.rows.payment_bundles.some(
            (b) => b.student_id === 1 && b.lessons_count === -2 && b.total_price === -100000,
          ),
      ],
      [
        'ручной баланс: снято 2, баланс 1, без денежной строки',
        snap.rows.students[1].balance === 1 &&
          !snap.rows.payment_bundles.some((b) => b.student_id === 2),
      ],
      [
        'история ручного снятия: -2 без суммы',
        snap.rows.balance_history.some(
          (h) => h.student_id === 2 && h.lessons === -2 && h.amount === null,
        ),
      ],
      ['нечего снимать: отказ, баланс 0', !!notes.nothing && snap.rows.students[2].balance === 0],
      ['первые два снятия не отклонены', notes.over === null && notes.hand === null],
    ],
  },
];

// # CHECKS
//
// Assertions are [label, ok] pairs, optionally tagged with the fix they prove:
// [label, ok, 'BUG-N']. Tagged pairs must fail on the --before tree.

let failures = 0;
const fixes = new Set(); // LEDGER-BUG tags this run proves against --before
const ok = (cond, message) => {
  if (!cond) failures++;
  console.log(`   ${cond ? '✓' : '✗'} ${message}`);
  return cond;
};

/**
 * Report assertions for the tree they ran on: after must pass; before must fail
 * for the fixes this run proves (--fixed), which the old tree does not have.
 */
function report(pairs, { before }) {
  for (const [label, passed, fixed] of pairs) {
    if (!before) ok(passed, label);
    else if (fixed && fixes.has(fixed)) ok(!passed, `падает до фикса (${fixed}): ${label}`);
  }
}

async function runScenario(scenario, trees) {
  console.log(`\n${scenario.name}`);
  const results = [];
  for (const { label, mainDir, driver, before } of trees) {
    if (driver === viaIntents && scenario.intents === false) continue;
    const tree = await loadTree(mainDir);
    if (driver === viaIntents && !tree.intents) continue;
    const t = driver(tree);
    const notes = await scenario.run(t);
    const snap = snapshot(tree);
    results.push({ label, before, snap, tree, notes });
    console.log(`   ${label.padEnd(16)} ${summary(snap)}`);
  }

  const after = results.filter((r) => !r.before);
  const before = results.find((r) => r.before);
  for (const other of after.slice(1)) {
    const d = diff(after[0].snap, other.snap);
    ok(!d, `${after[0].label} == ${other.label}${d ? `\n      ${d}` : ''}`);
  }
  const proves = scenario.fixed && fixes.has(scenario.fixed);
  if (before) {
    const d = diff(before.snap, after[0].snap);
    if (proves) ok(d, `before ≠ after, намеренно (${scenario.fixed})`);
    else ok(!d, `before == after${d ? `\n      ${d}` : ''}`);
  }
  if (scenario.expect) {
    report(scenario.expect(after[0].snap, after[0].tree, after[0].notes), { before: false });
    if (before && proves) {
      const pairs = scenario.expect(before.snap, before.tree, before.notes);
      ok(
        pairs.some(([, passed]) => !passed),
        `падает до фикса (${scenario.fixed}): ${
          pairs
            .filter(([, p]) => !p)
            .map(([l]) => l)
            .join('; ') || 'ничего не упало'
        }`,
      );
    }
  }

  const { cash, earned, open } = after[0].snap;
  const identity = cash.total - open.advance === earned.total;
  console.log(
    `   ${identity ? '=' : '≠'} cash − advance ${identity ? '=' : '≠'} earned` +
      (scenario.real === null
        ? '   real: невідомо (ціни немає)'
        : `   ledger ${uah(cash.total)} vs real ${uah(scenario.real)}` +
          (cash.total === scenario.real ? '' : '  ← known drift')),
  );
  return { name: scenario.name, changed: before ? !!diff(before.snap, after[0].snap) : null };
}

async function checkPastPaidAt(tree) {
  const t = viaIntents(tree);
  const s = await t.addStudent('Минуле', 0, PRICE);
  t.apply('balance.pay', { studentId: s, lessons: 5 }, '2024-02-10T10:00:00.000Z');
  t.apply('balance.adjust', { studentId: s, lessons: -1 }, '2024-05-03T09:30:00.000Z');
  await viaHandlers(tree).pay(s, 1);
  // A debt paid through an intent recorded in Q3 2024 belongs to Q3 2024
  const d = await t.addStudent('Борг', 0, PRICE);
  const [debt] = await given(t, d, 1, 3);
  t.apply('lesson.togglePayment', { lessonId: debt }, '2024-08-15T12:00:00.000Z');

  const cash = (from, to) => tree.db.getCashStats(from, to).total;
  const q1 = cash('2024-01-01T00:00:00.000Z', '2024-04-01T00:00:00.000Z');
  const q2 = cash('2024-04-01T00:00:00.000Z', '2024-07-01T00:00:00.000Z');
  const q3 = cash('2024-07-01T00:00:00.000Z', '2024-10-01T00:00:00.000Z');
  const year = new Date().getUTCFullYear();
  const thisYear = cash(`${year}-01-01T00:00:00.000Z`, FAR);
  const paidAt = tree.raw
    .prepare('SELECT paid_at FROM payment_bundles ORDER BY id')
    .all()
    .map((r) => r.paid_at);
  console.log(`   2024 Q1 ${uah(q1)}  Q2 ${uah(q2)}  Q3 ${uah(q3)}  ${year} ${uah(thisYear)}`);
  console.log(`   paid_at: ${paidAt.join(' | ')}`);
  return [
    ['оплата и возврат легли в свои кварталы 2024', q1 === 250000 && q2 === -50000],
    ['IPC-оплата без paidAt осталась в текущем периоде', thisYear === 50000],
    [
      "paid_at в формате datetime('now')",
      paidAt.every((p) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(p)),
    ],
    [
      '💵 по намерению из Q3 2024 лёг в Q3 2024',
      q3 === 50000 && paidAt[3] === '2024-08-15 12:00:00',
      'BUG-8',
    ],
  ];
}

async function checkIntents(tree) {
  const pairs = [];
  const t = viaIntents(tree);
  const s = await t.addStudent('Ідемпотентність', 0, PRICE);
  const now = new Date().toISOString();

  const intent = {
    id: 'pay-once',
    type: 'balance.pay',
    payload: { studentId: s, lessons: 5 },
    createdAt: now,
    source: 'ledger-check',
  };
  pairs.push(['первое применение: applied', tree.intents.apply(intent).status === 'applied']);
  const after = snapshot(tree);
  const again = tree.intents.apply(intent);
  pairs.push([
    'второе применение: duplicate',
    again.status === 'duplicate' && again.previous.status === 'applied',
  ]);
  const forged = tree.intents.apply({ ...intent, payload: { studentId: s, lessons: 50 } });
  pairs.push(['тот же id с другим payload: duplicate', forged.status === 'duplicate']);
  pairs.push(['после повторов база не изменилась', !diff(after, snapshot(tree))]);

  // Fixtures for the rejections
  const [done] = await given(t, s, 1, 0);
  const ghost = await t.addStudent('Привид', 0, PRICE);
  const [ghostLesson] = await given(t, ghost, 1, 1);
  tree.db.deleteStudent(ghost);
  const noPrice = await t.addStudent('Без ціни', 0, null);
  const [unpriced] = await given(t, noPrice, 1, 2);

  const cases = [
    ['ученик удалён', 'balance.pay', { studentId: ghost, lessons: 1 }, 'Учня видалено'],
    [
      'урок не найден',
      'lesson.complete',
      { lessonId: 9999, isCompleted: true },
      'Урок не знайдено',
    ],
    ['слот занят', 'lesson.add', { studentId: s, datetime: at(0) }, 'Цей час уже зайнято'],
    [
      'урок уже проведён',
      'lesson.complete',
      { lessonId: done, isCompleted: true },
      'Урок уже проведено',
    ],
    [
      'перенос на будущее проведённого урока удалённого ученика',
      'lesson.move',
      { lessonId: ghostLesson, datetime: at(9) },
      'Учня видалено',
    ],
    ['урок уже оплачен', 'lesson.togglePayment', { lessonId: done }, 'Урок уже оплачено'],
    [
      'пополнение без цены',
      'balance.pay',
      { studentId: noPrice, lessons: 1 },
      'Вкажіть ціну уроку, щоб записати оплату',
      'BUG-2',
    ],
    [
      '💵 без цены',
      'lesson.togglePayment',
      { lessonId: unpriced },
      'Вкажіть ціну уроку, щоб записати оплату',
      'BUG-2',
    ],
    [
      'нечего снимать',
      'balance.adjust',
      { studentId: noPrice, lessons: -1 },
      'Немає оплачених уроків, які можна зняти',
      'BUG-9',
    ],
    [
      'ученик с балансом без цены',
      'student.add',
      { name: 'Без ціни', balance: 2 },
      'Вкажіть ціну уроку, щоб записати оплату',
      'BUG-3',
    ],
  ];
  for (const [label, type, payload, reason, fixed] of cases) {
    const before = snapshot(tree);
    const id = randomUUID();
    const outcome = tree.intents.apply({
      id,
      type,
      payload,
      createdAt: now,
      source: 'ledger-check',
    });
    const repeat = tree.intents.apply({
      id,
      type,
      payload,
      createdAt: now,
      source: 'ledger-check',
    });
    pairs.push([
      `${label}: ${outcome.status} «${outcome.reason}», повтор ${repeat.status}, база без изменений`,
      outcome.status === 'rejected' &&
        outcome.reason === reason &&
        repeat.status === 'duplicate' &&
        !diff(before, snapshot(tree)),
      fixed,
    ]);
  }

  // 0 is a valid price: the student is created with it and their payments are 0 ₴
  const zero = tree.intents.apply({
    id: randomUUID(),
    type: 'student.add',
    payload: { name: 'Нуль', balance: 0, priceKopiyky: 0 },
    createdAt: now,
  });
  pairs.push([
    `ученик с ценой 0: ${zero.status}, цена записана`,
    zero.status === 'applied' && tree.db.getStudentCurrentPrice(zero.result.id)?.price === 0,
    'PRICE-0',
  ]);

  // A deleted student's debt can still be paid; the bundle simply has no owner
  const orphan = tree.intents.apply({
    id: randomUUID(),
    type: 'lesson.togglePayment',
    payload: { lessonId: ghostLesson },
    createdAt: now,
  });
  pairs.push([
    '💵 на уроке удалённого ученика: applied, бандл без владельца',
    orphan.status === 'applied' &&
      tree.raw.prepare('SELECT COUNT(*) AS n FROM payment_bundles WHERE student_id IS NULL').get()
        .n === 1,
    'BUG-1',
  ]);

  // Lessons take time, so a slot is an interval: 50 minutes, 30 for a trial
  const shift = (iso, minutes) => new Date(Date.parse(iso) + minutes * 60e3).toISOString();
  const scheduled = t.apply('lesson.add', { studentId: s, datetime: at(6) }).id;
  const overlaps = [
    [
      'урок через 30 хв після початку заняття',
      'lesson.add',
      { studentId: s, datetime: shift(at(0), 30) },
    ],
    [
      'пробний за 20 хв до заняття',
      'lesson.add',
      { datetime: shift(at(0), -20), isTrial: true, studentName: 'Проба' },
    ],
    [
      'перенос на 20 хв після початку заняття',
      'lesson.move',
      { lessonId: scheduled, datetime: shift(at(0), 20) },
    ],
  ];
  for (const [label, type, payload] of overlaps) {
    const before = snapshot(tree);
    const outcome = tree.intents.apply({ id: randomUUID(), type, payload, createdAt: now });
    pairs.push([
      `${label}: ${outcome.status} «${outcome.reason}»`,
      outcome.status === 'rejected' &&
        outcome.reason === 'Цей час уже зайнято' &&
        !diff(before, snapshot(tree)),
      'OVERLAP',
    ]);
  }
  const edges = [
    [
      'пробний, що закінчується рівно на початку заняття',
      { datetime: shift(at(0), -30), isTrial: true, studentName: 'Проба' },
    ],
    [
      'урок, що закінчується рівно на початку пробного',
      { studentId: s, datetime: shift(at(0), -80) },
    ],
  ];
  for (const [label, payload] of edges) {
    const outcome = tree.intents.apply({
      id: randomUUID(),
      type: 'lesson.add',
      payload,
      createdAt: now,
    });
    pairs.push([`${label}: ${outcome.status}`, outcome.status === 'applied']);
  }

  const malformed = [
    ['дробные копейки', 'balance.pay', { studentId: s, lessons: 1, totalPriceKopiyky: 12.5 }],
    ['datetime без Z', 'lesson.add', { studentId: s, datetime: '2030-01-01T10:00:00' }],
    ['отрицательный стартовый баланс', 'student.add', { name: 'Мінус', balance: -2 }],
    ['неизвестный тип', 'lesson.pay', { lessonId: done }],
  ];
  for (const [label, type, payload] of malformed) {
    const before = snapshot(tree);
    const outcome = tree.intents.apply({ id: randomUUID(), type, payload, createdAt: now });
    pairs.push([
      `${label}: rejected «${outcome.reason}»`,
      outcome.status === 'rejected' && !diff(before, snapshot(tree)),
    ]);
  }

  // A trial lesson without a name: refused like the desktop form does, and remembered
  {
    const before = snapshot(tree);
    const intent = {
      id: randomUUID(),
      type: 'lesson.add',
      payload: { datetime: shift(at(0), 120), isTrial: true, studentName: '  ' },
      createdAt: now,
    };
    const outcome = tree.intents.apply(intent);
    const repeat = tree.intents.apply(intent);
    pairs.push([
      `пробний без імені: ${outcome.status} «${outcome.reason}», повтор ${repeat.status}`,
      outcome.status === 'rejected' &&
        outcome.reason === "Вкажіть ім'я" &&
        repeat.status === 'duplicate' &&
        !diff(before, snapshot(tree)),
    ]);
  }

  // A failure inside the action: rolled back, not remembered, so a retry can succeed
  const original = tree.db.recordBalanceChange;
  tree.db.recordBalanceChange = () => {
    throw new Error('disk full (simulated)');
  };
  const before = snapshot(tree);
  const failing = {
    id: 'retry-me',
    type: 'balance.pay',
    payload: { studentId: s, lessons: 2 },
    createdAt: now,
  };
  const failed = tree.intents.apply(failing);
  const untouched = !diff(before, snapshot(tree));
  tree.db.recordBalanceChange = original;
  const retried = tree.intents.apply(failing);
  pairs.push([
    `сбой внутри действия: ${failed.status} «${failed.reason}», база без изменений, повтор после починки: ${retried.status}`,
    failed.status === 'failed' && untouched && retried.status === 'applied',
  ]);
  return pairs;
}

/** A lesson the desktop held on its own can still be moved from the phone. */
async function checkMoveHeld(tree) {
  const t = viaIntents(tree);
  const ago = (hours) => new Date(Date.now() - hours * 3600e3).toISOString();
  const row = (id) => tree.raw.prepare('SELECT * FROM lessons WHERE id = ?').get(id);
  const balance = (id) => tree.raw.prepare('SELECT balance FROM students WHERE id = ?').get(id);

  const s = await t.addStudent('Перенос', 2, PRICE);
  const lesson = await t.addLesson(s, ago(3));
  tree.db.syncCompletedLessons();
  const held = row(lesson);

  await t.move(lesson, ago(30));
  const past = row(lesson);
  const balancePast = balance(s).balance;

  await t.move(lesson, at(0));
  const ahead = row(lesson);
  const advance = tree.db.getStudentAdvance(s);

  const trial = await t.addLesson(undefined, ago(5), { isTrial: true, studentName: 'Проба' });
  tree.db.syncCompletedLessons();
  await t.move(trial, at(3));

  return [
    ['урок проведён сам и оплачен', held.is_completed === 1 && held.is_paid === 1],
    [
      'на другое прошедшее время: проведён, цена и баланс те же',
      past.is_completed === 1 &&
        past.price === held.price &&
        past.payment_bundle_id === held.payment_bundle_id &&
        balancePast === 1,
    ],
    [
      'на будущее: запланирован, урок вернулся в оплату',
      ahead.is_completed === 0 &&
        ahead.price === null &&
        balance(s).balance === 2 &&
        advance.lessons === 2 &&
        advance.amount === 2 * PRICE,
    ],
    ['пробный на будущее: запланирован', row(trial).is_completed === 0],
  ];
}

async function checkRollback(tree) {
  const t = viaHandlers(tree);
  const s = await t.addStudent('Відкат', 0, PRICE);
  const original = tree.db.recordBalanceChange;
  tree.db.recordBalanceChange = () => {
    throw new Error('disk full (simulated)');
  };
  const threw = (await t.attempt(() => t.pay(s, 5))) !== null;
  tree.db.recordBalanceChange = original;
  const { balance } = tree.raw.prepare('SELECT balance FROM students WHERE id = ?').get(s);
  const bundles = tree.raw.prepare('SELECT COUNT(*) AS n FROM payment_bundles').get().n;
  console.log(`   threw ${threw}, balance ${balance}, bundles ${bundles}`);
  return [['транзакция откатила всё', threw && balance === 0 && bundles === 0]];
}

// # MAIN

/** Everything that must hold whatever was done to the payments. */
function ledgerProblems(tree) {
  const all = (sql) => tree.raw.prepare(sql).all();
  const problems = [];
  for (const b of all(`
    SELECT b.*, COUNT(l.id) AS attached, COALESCE(SUM(l.price), 0) AS worked
    FROM payment_bundles b LEFT JOIN lessons l ON l.payment_bundle_id = b.id
    WHERE b.lessons_count > 0 GROUP BY b.id`)) {
    const free = b.lessons_count - b.lessons_cancelled - b.lessons_used;
    const left = b.total_price - b.amount_cancelled - b.worked;
    if (b.attached !== b.lessons_used)
      problems.push(`#${b.id}: занято ${b.lessons_used}, уроков ${b.attached}`);
    if (free < 0 || left < 0) problems.push(`#${b.id}: свободно ${free}, осталось ${left}`);
    if (b.student_id === null && free > 0) problems.push(`#${b.id}: слоты удалённого ученика`);
    if (free === 0 && left !== 0) problems.push(`#${b.id}: слотов нет, а осталось ${left} коп.`);
  }
  for (const s of all(`
    SELECT s.id, s.balance,
      (SELECT COALESCE(SUM(lessons_count - lessons_cancelled - lessons_used), 0)
       FROM payment_bundles WHERE student_id = s.id AND lessons_count > 0) AS free,
      (SELECT COUNT(*) FROM lessons WHERE student_id = s.id AND is_completed = 1 AND is_paid = 0) AS unpaid
    FROM students s`)) {
    if (s.balance !== s.free - s.unpaid)
      problems.push(`ученик ${s.id}: баланс ${s.balance}, слотов ${s.free}, долг ${s.unpaid}`);
    if (s.free > 0 && s.unpaid > 0) problems.push(`ученик ${s.id}: долг при свободных слотах`);
  }
  const listed = tree.db.getBalanceHistory(...WIDE);
  const income = listed.reduce((sum, h) => sum + h.income, 0);
  const { total } = tree.db.getCashStats(...WIDE);
  if (income !== total) problems.push(`список оплат ${income}, касса ${total}`);
  if (tree.db.getTaxableByMonth) {
    const byMonth = tree.db.getTaxableByMonth(...WIDE).reduce((sum, m) => sum + m.taxable, 0);
    const { taxable } = tree.db.getCashStats(...WIDE);
    if (byMonth !== taxable) problems.push(`налоговая база ${taxable}, по месяцам ${byMonth}`);
  }
  return problems;
}

const priceFrom = (tree, studentId, price, from) =>
  tree.raw
    .prepare('INSERT INTO lesson_prices (student_id, price, valid_from) VALUES (?, ?, ?)')
    .run(studentId, price, from);

/** The newest payment, refund or correction in the list. */
const lastPayment = (tree) =>
  tree.raw.prepare('SELECT MAX(id) AS id FROM balance_history').get().id;

async function checkExactPrices(tree) {
  const t = viaHandlers(tree);
  const lesson = (id) => tree.raw.prepare('SELECT * FROM lessons WHERE id = ?').get(id);
  const bundles = (s) =>
    tree.raw.prepare('SELECT * FROM payment_bundles WHERE student_id = ? ORDER BY id').all(s);
  const pairs = [];

  // 300 until the raise in the middle of a day, 350 after it
  const raised = async (name) => {
    const s = await t.addStudent(name, 0, 30000);
    priceFrom(tree, s, 35000, '2030-01-01 12:30:00');
    return s;
  };
  const s = await raised('Підвищення');
  const ids = await given(t, s, 4); // 10:00 11:00 12:00 | 13:00
  pairs.push([
    'урок до повышения в тот же день по 300, после по 350',
    ids.map((id) => lesson(id).price).join() === '30000,30000,30000,35000',
  ]);
  const quote = tree.db.quotePayment(s, 5);
  await t.pay(s, 5);
  const paid = lastPayment(tree);
  pairs.push([
    'оплата 5 закрывает долг по старым ценам: 3×300 + 2×350 = 1600, как и обещал расчёт',
    quote.total === 160000 && tree.db.getPayment(paid).amount === 160000,
  ]);
  pairs.push([
    'цены уроков не изменились, впереди один урок на 350',
    ids.map((id) => lesson(id).price).join() === '30000,30000,30000,35000' &&
      tree.db.getStudentAdvance(s).amount === 35000,
  ]);
  pairs.push(['в списке одна строка на две цены', bundles(s).length === 2]);

  const d = await raised('Пакет на борг');
  tree.db.addDiscount(d, 4, 100000, null);
  const old = await given(t, d, 2, 10);
  await t.pay(d, 4);
  pairs.push([
    'долг, закрытый пакетом, по цене пакета',
    old.every((id) => lesson(id).price === 25000),
  ]);

  // 100 kopiyky over three lessons: 33 + 33 + 34
  const k = await t.addStudent('Копійка', 0, PRICE);
  await t.pay(k, 3, 100);
  const parts = await given(t, k, 3, 20);
  await t.complete(parts[0], false);
  await t.complete(parts[0], true);
  pairs.push([
    'после возврата среднего слота уроки в сумме дают оплату',
    parts.reduce((sum, id) => sum + lesson(id).price, 0) === 100,
  ]);

  const e = await t.addStudent('Очікувана', 0, PRICE);
  await t.pay(e, 2, 80000);
  const planned = [];
  for (let i = 0; i < 3; i++) planned.push(await t.addLesson(e, at(30 + i)));
  const shown = tree.db.getLessons(...WIDE).filter((l) => l.student_id === e);
  pairs.push([
    'запланированные: два из пакета по 400, третий по текущей 500',
    shown.map((l) => l.expected_price).join() === '40000,40000,50000',
  ]);
  const ahead = tree.db.getPriceDetails(planned[2]);
  const reserved = tree.db.getPriceDetails(planned[0]);
  pairs.push([
    'подробности запланированных: из какой оплаты и обычная цена',
    ahead.state === 'ahead' &&
      ahead.payment === null &&
      reserved.state === 'reserved' &&
      reserved.payment.amount === 80000 &&
      reserved.payment.regularPrice === PRICE,
  ]);
  await t.complete(planned[0], true);
  await t.complete(planned[1], true);
  const second = tree.db.getPriceDetails(planned[1]);
  pairs.push([
    'подробности проведённого: урок 2 из 2, цена как ожидалась',
    second.state === 'paid' && second.payment.lessonNumber === 2 && second.price === 40000,
  ]);
  const problems = ledgerProblems(tree);
  pairs.push([`учёт сходится${problems.map((x) => `\n      ${x}`).join('')}`, !problems.length]);
  return pairs;
}

async function checkPaymentChanges(tree) {
  const t = viaHandlers(tree);
  const call = (channel, ...args) => tree.handlers[channel]({}, ...args);
  const refused = async (fn, reason) => ((await t.attempt(fn)) ?? '').includes(reason);
  const pairs = [];
  const prices = (s) =>
    tree.raw
      .prepare('SELECT price, is_paid FROM lessons WHERE student_id = ? ORDER BY datetime')
      .all(s)
      .map((l) => `${l.price}${l.is_paid ? '' : '!'}`)
      .join();
  const cash = (year) =>
    tree.db.getCashStats(`${year}-01-01T00:00:00.000Z`, `${year + 1}-01-01T00:00:00.000Z`);
  const balance = (s) => tree.db.getStudentById(s).balance;

  const s = await t.addStudent('Правка', 0, PRICE);
  await t.pay(s, 4);
  const pay = lastPayment(tree);
  await given(t, s, 2);
  await call('db:edit-payment', pay, { amount: 180000, paidAt: '2024-05-10T09:00:00.000Z' });
  pairs.push([
    'сумма и дата изменены: 1800 в 2024, уроки по 450, баланс прежний',
    cash(2024).total === 180000 && prices(s) === '45000,45000' && balance(s) === 2,
  ]);
  const [edit] = await call('db:get-payment-changes', pay);
  pairs.push([
    'журнал помнит, что было и что стало',
    edit.action === 'edit' && edit.before.amount === 200000 && edit.after.amount === 180000,
  ]);
  await call('db:edit-payment', pay, { amount: 180000 });
  pairs.push([
    'сохранение без изменений в журнал не пишется',
    (await call('db:get-payment-changes', pay)).length === 1,
  ]);
  await call('db:edit-payment', pay, { isExcluded: true });
  pairs.push([
    'не доход: в кассе 0, отдельно 1800',
    cash(2024).total === 0 && cash(2024).taxable === 0 && cash(2024).excluded === 180000,
  ]);
  await call('db:edit-payment', pay, { isExcluded: false, isTaxExempt: true });
  pairs.push([
    'без налогов: касса 1800, база 0',
    cash(2024).total === 180000 && cash(2024).taxable === 0,
  ]);
  pairs.push([
    'дата в будущем: отказ',
    await refused(() => call('db:edit-payment', pay, { paidAt: FAR }), 'в майбутньому'),
  ]);

  await t.adjust(s, -1);
  const refund = lastPayment(tree);
  pairs.push([
    'возврат 450 в той же базе',
    tree.db.getPayment(refund).amount === -45000 && tree.db.getPayment(refund).is_tax_exempt === 1,
  ]);
  pairs.push([
    'сумму возврата менять нельзя, оплату с возвратом удалить нельзя, сумма не ниже возврата',
    (await refused(() => call('db:edit-payment', refund, { amount: -1 }), 'Сума повернення')) &&
      (await refused(() => call('db:delete-payment', pay), 'спочатку видаліть повернення')) &&
      (await refused(() => call('db:edit-payment', pay, { amount: 100 }), 'меншою за вже')),
  ]);
  await call('db:edit-payment', pay, { amount: 195000 });
  pairs.push(['после возврата 450 остаток 1500 делится на 3 урока', prices(s) === '50000,50000']);
  await call('db:delete-payment', refund);
  pairs.push(['возврат удалён: слот снова открыт', balance(s) === 2]);
  await call('db:delete-payment', pay);
  pairs.push([
    'оплата удалена: уроки стали долгом по цене даты, баланс -2',
    prices(s) === '50000!,50000!' && balance(s) === -2 && cash(2024).total === 0,
  ]);
  pairs.push([
    'повторное удаление: отказ',
    await refused(() => call('db:delete-payment', pay), 'не знайдено'),
  ]);

  const twice = await t.addStudent('Двічі', 0, PRICE);
  await t.pay(twice, 2);
  const first = lastPayment(tree);
  await t.pay(twice, 2, 80000);
  await given(t, twice, 2, 10);
  await call('db:delete-payment', first);
  pairs.push([
    'удалена лишняя оплата: уроки перешли на вторую',
    prices(twice) === '40000,40000' && balance(twice) === 0,
  ]);

  const { id: fix } = await call('db:add-correction', {
    amount: -12345,
    paidAt: '2023-03-01T10:00:00.000Z',
    note: ' звірка ',
  });
  const exempt = { amount: 50000, paidAt: '2023-03-02T10:00:00.000Z', isTaxExempt: true };
  await call('db:add-correction', exempt);
  pairs.push([
    'корректировки: в кассе 376,55, в налоговой базе -123,45',
    cash(2023).total === 37655 && cash(2023).taxable === -12345 && cash(2023).corrections === 37655,
  ]);
  pairs.push(['комментарий сохранён', tree.db.getPayment(fix).note === 'звірка']);
  pairs.push([
    'корректировка 0: отказ',
    await refused(() => call('db:edit-payment', fix, { amount: 0 }), 'нульовою'),
  ]);
  await call('db:edit-payment', fix, { amount: 100 });
  await call('db:delete-payment', fix);
  pairs.push(['корректировку можно изменить и удалить', cash(2023).total === 50000]);

  const before = { paidAt: '2022-11-05T10:00:00.000Z', isExcluded: true };
  const old = (await call('db:add-student', 'До обліку', 3, PRICE, false, null, before)).id;
  await given(t, old, 1, 20);
  pairs.push([
    'оплачено до учёта: дохода нет, уроки по настоящей цене, баланс 2',
    cash(2022).total === 0 &&
      cash(2022).excluded === 150000 &&
      prices(old) === '50000' &&
      balance(old) === 2,
  ]);
  await t.adjust(old, -2);
  pairs.push([
    'возврат такой оплаты доход тоже не трогает',
    tree.db.getPayment(lastPayment(tree)).is_excluded === 1,
  ]);

  const gone = await t.addStudent('Пішов', 5, PRICE);
  const goneId = lastPayment(tree);
  await given(t, gone, 2, 30);
  await t.removeStudent(gone, false);
  await call('db:edit-payment', goneId, { amount: 300000 });
  const left = tree.raw
    .prepare("SELECT price FROM lessons WHERE student_name_cache = 'Пішов'")
    .all();
  pairs.push([
    'оплата удалённого ученика: 3000 на 5 уроков, проведённые по 600',
    left.map((l) => l.price).join() === '60000,60000',
  ]);
  const problems = ledgerProblems(tree);
  pairs.push([`учёт сходится${problems.map((x) => `\n      ${x}`).join('')}`, !problems.length]);
  return pairs;
}

/** Rare situations: an older version in between, a deleted student, a night lesson. */
async function checkEdges(tree) {
  const t = viaHandlers(tree);
  const call = (channel, ...args) => tree.handlers[channel]({}, ...args);
  const advance = () => tree.db.getBalanceTotals(FAR).advance;
  const cash = () => tree.db.getCashStats(...WIDE).total;
  const pairs = [];

  // An older version opened the upgraded database and wrote payments without links
  const old = await t.addStudent('Стара версія', 0, PRICE);
  await t.pay(old, 1);
  await t.pay(old, 1);
  await t.adjust(old, -1);
  const written = lastPayment(tree);
  tree.raw
    .prepare('UPDATE payment_bundles SET history_id = NULL, refund_of = NULL WHERE history_id >= ?')
    .run(written - 1);
  tree.db.close();
  tree.db.initDatabase();
  require(path.join(tree.mainDir, 'actions.js')).init(tree.db.connection());
  const rows = tree.db.getBalanceHistory(...WIDE);
  pairs.push([
    'оплаты, записанные старой версией после обновления, связаны заново',
    rows.length === 3 && rows.every((r) => r.has_money) && ledgerProblems(tree).length === 0,
  ]);
  pairs.push([
    'каждая строка со своими деньгами',
    rows.every((r) => tree.db.getPayment(r.id).bundles.length === 1),
  ]);

  const gone = await t.addStudent('Видалений', 5, PRICE);
  const goneId = lastPayment(tree);
  const ids = await given(t, gone, 2, 5);
  await t.adjust(gone, -1);
  await t.removeStudent(gone, false);
  await call('db:edit-payment', goneId, { amount: 300000 });
  pairs.push([
    'возврат, потом удаление ученика: 3000 - 500 делятся на 4 урока по 625',
    tree.raw.prepare('SELECT price FROM lessons WHERE id = ?').get(ids[0]).price === 62500,
  ]);
  const moved = await t.attempt(() =>
    call('db:update-lesson', ids[0], { datetime: FAR, is_completed: 0 }),
  );
  pairs.push(['урок удалённого ученика нельзя вернуть в запланированные', moved !== null]);
  const [paid, open] = [cash(), advance()];
  await t.remove(ids[1]);
  pairs.push([
    'урок удалённого ученика удалён: деньги остались доходом, а не вечным авансом',
    cash() === paid && advance() === open,
  ]);

  const hand = await t.addStudent('Старий баланс', 0, PRICE);
  tree.raw.prepare('UPDATE students SET balance = 1 WHERE id = ?').run(hand);
  const soon = new Date(Date.now() + 864e5).toISOString();
  const later = new Date(Date.now() + 2 * 864e5).toISOString();
  const planned = [await t.addLesson(hand, soon), await t.addLesson(hand, later)];
  pairs.push([
    'баланс без денег покрывает следующий урок, но не второй',
    planned.map((id) => tree.db.getPriceDetails(id).state).join() === 'handPaid,ahead',
  ]);
  tree.raw.prepare('UPDATE students SET balance = 0 WHERE id = ?').run(hand);

  const night = new Date(2031, 0, 5, 1, 10).toISOString();
  await t.pay(hand, 1);
  await t.addLesson(hand, night, { isCompleted: true });
  const days = tree.db.getEarningsByDay('2031-01-01T00:00:00.000Z', '2031-02-01T00:00:00.000Z');
  pairs.push(['урок в 01:10 попадает в свой день', days.map((d) => d.day).join() === '2031-01-05']);

  await t.pay(hand, 3000000, 100);
  const started = Date.now();
  tree.db.getLessons(...WIDE);
  pairs.push(['опечатка в количестве не вешает календарь', Date.now() - started < 200]);

  const problems = ledgerProblems(tree);
  pairs.push([`учёт сходится${problems.map((x) => `\n      ${x}`).join('')}`, !problems.length]);
  return pairs;
}

/** Rates by month and the quarters marked as paid. */
async function checkTaxes(tree) {
  const { db } = tree;
  const t = viaHandlers(tree);
  const call = async (channel, ...args) => tree.handlers[channel]({}, ...args);
  const pairs = [];
  const check = (name, actual, expected) =>
    pairs.push([name, JSON.stringify(actual) === JSON.stringify(expected)]);
  const refused = async (name, ...request) =>
    pairs.push([`отказ: ${name}`, (await attempt(() => call(...request))) !== null]);
  const setRate = (...args) => call('db:set-tax-rate', ...args);
  const pay = (...args) => call('db:save-tax-payment', ...args);
  const rates = (tax) =>
    db
      .getTaxRates()
      .filter((r) => r.tax === tax)
      .map((r) => `${r.month}=${r.value}`)
      .join(' ');

  check('новая база без налогов', db.getTaxRates(), []);
  await setRate('esv', '2026-03', 190234);
  await setRate('esv', '2027-01', 210012);
  check('план на январь не трогает прошлое', rates('esv'), '2026-03=190234 2027-01=210012');
  await setRate('esv', '2026-06', 190234);
  check('повтор той же суммы не запись', rates('esv'), '2026-03=190234 2027-01=210012');
  await setRate('esv', '2026-12', 0);
  check('отключение убирает план', rates('esv'), '2026-03=190234 2026-12=0');
  await call('db:delete-tax-rate', 'esv', '2026-12');
  check('отключение отменено', rates('esv'), '2026-03=190234');
  await setRate('single', '2026-01', 5);
  check('налоги независимы', [rates('single'), rates('esv')], ['2026-01=5', '2026-03=190234']);
  await refused('ставка 101%', 'db:set-tax-rate', 'single', '2026-01', 101);
  await refused('ставка не число', 'db:set-tax-rate', 'single', '2026-01', NaN);
  await refused('месяц 13', 'db:set-tax-rate', 'single', '2026-13', 5);
  await refused('дробные копейки ЄСВ', 'db:set-tax-rate', 'esv', '2026-01', 1.5);

  const calculated = { single: 170000, military: 34000, esv: 570702 };
  const paid = { ...calculated, single: 175000 };
  await pay('2026-Q3', { paid, calculated, note: ' штраф ' });
  const saved = db.getTaxPayment('2026-Q3');
  check('квартал закреплён', [saved.paid, saved.calculated], [paid, calculated]);
  check('комментарий сохранён', saved.note, 'штраф');
  await pay('2026-Q3', { paid, calculated: paid, note: 'штраф' });
  check('новый расчёт запомнен', db.getTaxPayment('2026-Q3').calculated, paid);
  check('но в журнал не попал', db.getTaxChanges().length, 1);
  await pay('2026-Q3', { paid: calculated, calculated: paid, note: null });
  await call('db:delete-tax-payment', '2026-Q3');
  await call('db:delete-tax-payment', '2026-Q3');
  const actions = db.getTaxChanges().map((c) => c.action);
  check('журнал: отмечен, изменён, снят один раз', actions, ['delete', 'edit', 'add']);
  check('отметка снята', db.getTaxPayments(), []);
  const negative = { paid: { ...paid, esv: -1 }, calculated };
  await refused('отрицательный налог', 'db:save-tax-payment', '2026-Q3', negative);
  await refused('квартал 5', 'db:save-tax-payment', '2026-Q5', { paid, calculated });

  const student = await t.addStudent('Аня', 0, PRICE);
  await t.pay(student, 3);
  const paidAt = '2024-05-10T09:00:00.000Z';
  await call('db:add-correction', { amount: -5000, paidAt, isTaxExempt: false });
  const months = db.getTaxableByMonth(...WIDE);
  check('база лежит в месяце денег', months[0], { month: '2024-05', taxable: -5000 });
  const base = months.reduce((sum, m) => sum + m.taxable, 0);
  check('база по месяцам сходится с кассой', base, db.getCashStats(...WIDE).taxable);
  return pairs;
}

/** Percent discounts, the ones for everybody, templates, and the settings. */
async function checkDiscounts(tree) {
  const { db } = tree;
  const t = viaHandlers(tree);
  const call = async (channel, ...args) => tree.handlers[channel]({}, ...args);
  const pairs = [];
  const check = (name, actual, expected) =>
    pairs.push([name, JSON.stringify(actual) === JSON.stringify(expected)]);
  const refused = async (name, ...request) =>
    pairs.push([`отказ: ${name}`, (await attempt(() => call(...request))) !== null]);
  const add = (student, lessonsCount, percent, extra = {}) =>
    call('db:add-discount', student, { lessonsCount, percent, ...extra });
  const quote = (student, lessons) => db.quotePayment(student, lessons)?.total ?? null;

  const cheap = await t.addStudent('Аня', 0, 33333);
  const dear = await t.addStudent('Боря', 0, 50000);
  const { id } = await add(null, 10, 10);
  check('10% от своей цены, до гривны', [quote(cheap, 10), quote(dear, 10)], [300000, 450000]);
  check('только ровно 10', [quote(dear, 9), quote(dear, 11)], [450000, 550000]);

  await add(dear, 10, 25);
  check('пакет ученика важнее общего', [quote(cheap, 10), quote(dear, 10)], [300000, 375000]);
  await refused('второй пакет на 10', 'db:add-discount', dear, { lessonsCount: 10, percent: 5 });
  await refused('вторая общая на 10', 'db:add-discount', null, { lessonsCount: 10, percent: 5 });

  await call('db:set-discount-template', id, true);
  check('заготовка сама не действует', quote(cheap, 10), 333330);
  check('и не видна ученику', (await call('db:get-discounts', cheap)).length, 0);
  await add(null, 10, 20);
  await refused('заготовка на занятое количество', 'db:set-discount-template', id, false);

  for (const bad of [
    { lessonsCount: 1, percent: 10 },
    { lessonsCount: 5, percent: 0 },
    { lessonsCount: 5, percent: 100 },
    { lessonsCount: 5, percent: 10, totalPriceKopiyky: 100 },
    { lessonsCount: 5 },
  ]) {
    await refused(`скидка ${JSON.stringify(bad)}`, 'db:add-discount', null, bad);
  }

  // Two lessons owed at 400, then the price goes up to 500
  const debtor = await t.addStudent('Вера', 0, 40000);
  await given(t, debtor, 2);
  priceFrom(tree, debtor, 50000, at(5));
  await add(null, 4, 10);
  check('процент от долга по старой цене', quote(debtor, 4), 162000);
  await t.pay(debtor, 4);
  check('касса получила эту сумму', db.getCashStats(...WIDE).total, 162000);

  const noPrice = await t.addStudent('Без цены', 0, null);
  check('без цены процента нет', quote(noPrice, 10), null);

  const packages = [
    { lessonsCount: 8, percent: 10 },
    { lessonsCount: 5, totalPriceKopiyky: 200000 },
  ];
  const { id: fresh } = await call('db:add-student', 'Галя', 8, 50000, false, packages, null);
  check('баланс по пакету из формы', db.getCashStats(...WIDE).total, 162000 + 360000);
  check('оба пакета записаны', quote(fresh, 5), 200000);
  const twice = [packages[0], packages[0]];
  await refused('одинаковые пакеты', 'db:add-student', 'Дима', 0, 50000, false, twice, null);
  check('ученик не создан', db.getStudents().filter((s) => s.name === 'Дима').length, 0);

  check('настройки по умолчанию', db.getSettings(), {
    defaultPrice: null,
    defaultBalance: 0,
    workFrom: 9,
    workTo: 21,
  });
  await call('db:save-settings', { workTo: 24, defaultPrice: 35000 });
  await call('db:save-settings', { defaultPrice: null });
  const { defaultPrice, workTo } = db.getSettings();
  check('сохраняются по одной', [defaultPrice, workTo], [null, 24]);
  await refused('конец раньше начала', 'db:save-settings', { workTo: 9 });
  await refused('25 часов', 'db:save-settings', { workTo: 25 });
  await refused('отрицательный баланс', 'db:save-settings', { defaultBalance: -1 });
  check('отказ ничего не записал', db.getSettings().workTo, 24);

  const problems = ledgerProblems(tree);
  pairs.push([`учёт сходится${problems.map((x) => `\n      ${x}`).join('')}`, !problems.length]);
  return pairs;
}

/** A common package with a total works only for the students who pay its price. */
async function checkPricedDiscounts(tree) {
  const { db } = tree;
  const t = viaHandlers(tree);
  const call = async (channel, ...args) => tree.handlers[channel]({}, ...args);
  const pairs = [];
  const check = (name, actual, expected) =>
    pairs.push([name, JSON.stringify(actual) === JSON.stringify(expected)]);
  const refused = async (name, ...request) =>
    pairs.push([`отказ: ${name}`, (await attempt(() => call(...request))) !== null]);
  const quote = (student, lessons) => db.quotePayment(student, lessons)?.total ?? null;
  const ten = (totalPriceKopiyky, forPriceKopiyky, extra = {}) => ({
    lessonsCount: 10,
    totalPriceKopiyky,
    forPriceKopiyky,
    ...extra,
  });

  const a = await t.addStudent('Аня', 0, 40000);
  const b = await t.addStudent('Боря', 0, 30000);
  const { id } = await call('db:add-discount', null, ten(350000, 40000));
  check('только для своей цены', [quote(a, 10), quote(b, 10)], [350000, 300000]);
  check('другому ученику не видна', (await call('db:get-discounts', b)).length, 0);
  await refused('вторая для той же цены', 'db:add-discount', null, ten(340000, 40000));
  await call('db:add-discount', null, ten(280000, 30000));
  check('у каждой цены своя', [quote(a, 10), quote(b, 10)], [350000, 280000]);

  await call('db:add-discount', null, { lessonsCount: 10, percent: 50 });
  const c = await t.addStudent('Вера', 0, 50000);
  check('важнее процента', [quote(a, 10), quote(c, 10)], [350000, 250000]);
  await call('db:set-discount-template', id, true);
  check('заготовка не действует', quote(a, 10), 200000);
  await call('db:add-discount', null, ten(330000, 40000));
  await refused('заготовка на занятую цену', 'db:set-discount-template', id, false);

  priceFrom(tree, c, 40000, at(1));
  check('новая цена, новый пакет', quote(c, 10), 330000);
  await call('db:add-discount', a, { lessonsCount: 10, totalPriceKopiyky: 320000 });
  check('пакет ученика важнее', quote(a, 10), 320000);
  await t.pay(a, 10);
  check('касса получила эту сумму', db.getCashStats(...WIDE).total, 320000);

  await refused('сумма для всех без цены', 'db:add-discount', null, ten(350000, null));
  await refused('цена 0', 'db:add-discount', null, ten(350000, 0));
  await refused('цена у пакета ученика', 'db:add-discount', b, ten(200000, 30000));
  const withPercent = { lessonsCount: 7, percent: 10, forPriceKopiyky: 40000 };
  await refused('цена у процента', 'db:add-discount', null, withPercent);

  const problems = ledgerProblems(tree);
  pairs.push([`учёт сходится${problems.map((x) => `\n      ${x}`).join('')}`, !problems.length]);
  return pairs;
}

/** Random actions in random order: the ledger has to add up after each one. */
async function checkRandom(tree) {
  const t = viaHandlers(tree);
  const call = (channel, ...args) => tree.handlers[channel]({}, ...args);
  let seed = 20261226;
  const random = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const pick = (rows) => rows[random(rows.length)];
  const students = [];
  for (let i = 0; i < 4; i++) students.push(await t.addStudent(`У${i}`, random(4), 30001 + i));
  tree.db.addDiscount(null, 5, 133337, null);
  tree.db.addDiscount(null, 3, 0, null, { percent: 7 });
  let slot = 0;
  let done = 0;
  let refusals = 0;
  const lessons = () => tree.raw.prepare('SELECT * FROM lessons').all();
  const payments = () => tree.raw.prepare('SELECT * FROM balance_history').all();
  const steps = [
    () => t.pay(pick(students), 1 + random(6)),
    () => t.pay(pick(students), 1 + random(4), 1000 + random(99999)),
    () => t.adjust(pick(students), -1 - random(4)),
    () => given(t, pick(students), 1 + random(3), (slot += 5)),
    () => priceFrom(tree, pick(students), 20000 + random(30000), at(random(slot + 10))),
    () => {
      const l = pick(lessons());
      return l && t.complete(l.id, !l.is_completed);
    },
    () => {
      const l = pick(lessons().filter((x) => x.is_completed && !x.is_paid));
      return l && t.toggle(l.id);
    },
    () => {
      const l = pick(lessons());
      return l && random(3) === 0 && t.remove(l.id);
    },
    () => {
      const l = pick(lessons());
      return l && t.move(l.id, at((slot += 5)));
    },
    () => call('db:edit-payment', pick(payments()).id, { amount: random(400000) }),
    () =>
      call('db:edit-payment', pick(payments()).id, {
        paidAt: new Date(Date.UTC(2020 + random(6), random(12), 5)).toISOString(),
        isExcluded: random(2) === 0,
        isTaxExempt: random(2) === 0,
      }),
    () => call('db:delete-payment', pick(payments()).id),
    async () => {
      if (random(8) > 0) return;
      const i = random(students.length);
      await t.removeStudent(students[i], random(2) === 0);
      students[i] = await t.addStudent(`Н${++slot}`, random(4), 30001);
    },
  ];
  for (let i = 0; i < 1500; i++) {
    const error = await t.attempt(pick(steps));
    if (error) refusals++;
    else done++;
    const problems = ledgerProblems(tree);
    if (problems.length) return [[`шаг ${i}: ${problems.join('; ')}`, false]];
  }
  return [[`1500 случайных действий: выполнено ${done}, отказов ${refusals}, учёт сходится`, true]];
}

/** Checks of channels an older tree may not have. */
const PAYMENT_CHECKS = new Set([checkExactPrices, checkPaymentChanges, checkEdges, checkRandom]);
const isNewerThan = (check, old) =>
  (PAYMENT_CHECKS.has(check) && !old.handlers['db:edit-payment']) ||
  (check === checkTaxes && !old.handlers['db:set-tax-rate']) ||
  (check === checkDiscounts && !old.handlers['db:set-discount-template']) ||
  (check === checkPricedDiscounts && !old.handlers['app:get-releases']);

async function main() {
  const args = process.argv.slice(2);
  const afterDir = path.resolve(__dirname, '..', 'main');
  const beforeArg = args[args.indexOf('--before') + 1];
  const fixedArg = args[args.indexOf('--fixed') + 1];
  if (args.includes('--fixed') && fixedArg) {
    for (const tag of fixedArg.split(',')) fixes.add(tag.trim());
  }
  const beforeDir =
    args.includes('--before') && beforeArg
      ? fs.existsSync(path.join(path.resolve(beforeArg), 'main.js'))
        ? path.resolve(beforeArg)
        : path.join(path.resolve(beforeArg), 'main')
      : null;

  const trees = [];
  if (beforeDir) {
    trees.push({ label: 'before/handlers', mainDir: beforeDir, driver: viaHandlers, before: true });
  }
  trees.push({ label: 'after/handlers', mainDir: afterDir, driver: viaHandlers, before: false });
  trees.push({ label: 'after/intents', mainDir: afterDir, driver: viaIntents, before: false });

  console.log(`after:  ${afterDir}`);
  if (beforeDir) console.log(`before: ${beforeDir}`);

  const outcomes = [];
  for (const scenario of scenarios) outcomes.push(await runScenario(scenario, trees));

  const checks = [
    ['сбой посреди pay-for-lessons (recordBalanceChange бросает)', checkRollback],
    ['намерение с createdAt в прошлом: paid_at попадает в тот период', checkPastPaidAt],
    ['повторное применение и отказы намерений: база не меняется', checkIntents],
    ['перенос проведённого урока с телефона', checkMoveHeld],
    ['точные цены: старые долги, копейки, ожидаемая цена', checkExactPrices],
    ['правка, удаление и корректировки оплат', checkPaymentChanges],
    ['редкие случаи', checkEdges],
    ['налоги по месяцам и сплаченные кварталы', checkTaxes],
    ['скидки в процентах и настройки', checkDiscounts],
    ['пакеты для одной цены', checkPricedDiscounts],
    ['случайные действия с деньгами', checkRandom],
  ];
  for (const [title, check] of checks) {
    console.log(`\n${title}`);
    const tree = await loadTree(afterDir);
    if (check !== checkRollback && !tree.intents) continue;
    report(await check(tree), { before: false });
    if (beforeDir) {
      const old = await loadTree(beforeDir);
      const known = check === checkRollback || old.intents;
      if (known && !isNewerThan(check, old)) {
        report(await check(old), { before: true });
      }
    }
  }

  if (beforeDir) {
    const changed = outcomes.filter((o) => o.changed).map((o) => o.name);
    console.log(
      `\nсценарии, изменившиеся относительно before: ${changed.length ? changed.join('; ') : 'ни одного'}`,
    );
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
