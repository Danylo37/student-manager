const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const { LESSON_DURATION_MINUTES, TRIAL_LESSON_DURATION_MINUTES } = require('./constants');
const logger = require('./logger');
const { Rejection, REASON } = require('./rejection');

let db = null;

// # INIT & MIGRATION

const databasePath = () => path.join(app.getPath('userData'), 'students.db');

const connection = () => db;

function close() {
  if (db?.open) db.close();
}

/**
 * @param {(connection: object) => void} [beforeSchema] - called with an existing
 *   database before anything in it is changed, so it can be copied
 */
function initDatabase(beforeSchema) {
  logger.info('Initializing database');

  const userDataPath = app.getPath('userData');
  const dbPath = databasePath();

  if (!fs.existsSync(userDataPath)) {
    fs.mkdirSync(userDataPath, { recursive: true });
  }

  let schemaPath;
  if (process.env.NODE_ENV === 'development') {
    schemaPath = path.join(__dirname, 'db', 'schema.sql');
  } else {
    schemaPath = path.join(process.resourcesPath, 'main', 'db', 'schema.sql');
  }

  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Schema file not found: ${schemaPath}`);
  }

  const existed = fs.existsSync(dbPath);

  try {
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    if (existed) beforeSchema?.(db);

    const schema = fs.readFileSync(schemaPath, 'utf8');
    db.exec(schema);

    // Run migration if this is an existing (pre-v2) database
    if (needsMigrationV2()) {
      runMigrationV2();
    }

    // CREATE TABLE IF NOT EXISTS leaves older tables untouched, so columns
    // added after a table first shipped have to be filled in separately.
    addMissingColumns();
    backfillBalanceHistory();

    if (db.pragma('user_version', { simple: true }) < LEDGER_VERSION) {
      runLedgerRebuild();
    }
    if (db.prepare('SELECT 1 FROM payment_bundles WHERE history_id IS NULL').get()) linkPayments();
    if (db.pragma('user_version', { simple: true }) < TAX_RATES_VERSION) seedTaxRates();

    logger.info('Database initialized successfully');
    return db;
  } catch (error) {
    logger.error('Database initialization failed', { error: error.message });
    throw error;
  }
}

/**
 * Add columns that were introduced after a table already existed in the wild.
 * Each entry is applied only when the column is missing, so this is a no-op
 * on a freshly created database.
 */
function addMissingColumns() {
  const additions = [
    ['tax_settings', 'single_tax_enabled', 'INTEGER DEFAULT 0'],
    ['tax_settings', 'single_tax_rate', 'REAL DEFAULT 5.0'],
    // ЄСВ used to count from the first income; now from the month it was switched
    // on, and the last save of the settings is the closest thing to that moment.
    [
      'tax_settings',
      'esv_since',
      'TEXT',
      "UPDATE tax_settings SET esv_since = date(updated_at) WHERE esv_type = 'fixed'",
    ],
    // Payments made before paid_at existed happened when they were recorded.
    ['payment_bundles', 'paid_at', 'DATETIME', 'UPDATE payment_bundles SET paid_at = created_at'],
    // Nobody was exempt before the flag existed, so the default already backfills it.
    ['students', 'is_tax_exempt', 'INTEGER DEFAULT 0'],
    ['payment_bundles', 'is_tax_exempt', 'INTEGER DEFAULT 0'],
    // Nothing was ever cancelled before refunds started unwinding payments.
    ['payment_bundles', 'lessons_cancelled', 'INTEGER DEFAULT 0'],
    ['payment_bundles', 'amount_cancelled', 'INTEGER DEFAULT 0'],
    ['payment_bundles', 'is_excluded', 'INTEGER DEFAULT 0'],
    ['payment_bundles', 'history_id', 'INTEGER'],
    ['payment_bundles', 'refund_of', 'INTEGER'],
    ['payment_bundles', 'regular_price', 'INTEGER'],
    ['balance_history', 'note', 'TEXT'],
    ['discounts', 'percent', 'INTEGER'],
    ['discounts', 'is_template', 'INTEGER DEFAULT 0'],
    ['discounts', 'for_price', 'INTEGER'],
    // Every lesson that existed before trial lessons was a normal paid one.
    ['lessons', 'is_trial', 'INTEGER DEFAULT 0'],
    // Intents decided on before the history window existed stay without a line.
    ['applied_intents', 'summary', 'TEXT'],
  ];

  for (const [table, column, definition, backfill] of additions) {
    try {
      const cols = db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => c.name);
      if (cols.length === 0 || cols.includes(column)) continue;

      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      if (backfill) db.exec(backfill);
      logger.info(`Added column ${table}.${column}`);
    } catch (error) {
      logger.error(`Failed to add column ${table}.${column}`, { error: error.message });
    }
  }
}

/**
 * Balance history shipped after payment bundles, so an existing install has no
 * rows for payments it already recorded. Bundles hold the same facts (student,
 * lessons, money), so seed the history from them once.
 */
function backfillBalanceHistory() {
  try {
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM balance_history').get();
    if (count > 0) return;

    const inserted = db
      .prepare(
        `
      INSERT INTO balance_history (student_id, student_name_cache, lessons, amount, created_at)
      SELECT b.student_id, s.name, b.lessons_count, b.total_price, b.created_at
      FROM payment_bundles b
      LEFT JOIN students s ON s.id = b.student_id
    `,
      )
      .run().changes;

    if (inserted > 0) logger.info('Balance history backfilled from payment bundles', { inserted });
  } catch (error) {
    logger.error('Balance history backfill failed', { error: error.message });
  }
}

/** Detect pre-v2 schema: lessons table lacks student_name_cache column */
function needsMigrationV2() {
  try {
    const cols = db
      .prepare('PRAGMA table_info(lessons)')
      .all()
      .map((c) => c.name);
    return !cols.includes('student_name_cache');
  } catch {
    return false;
  }
}

function runMigrationV2() {
  logger.info('Running database migration to v2');

  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(migrateV2Steps)();
  } finally {
    db.pragma('foreign_keys = ON');
  }

  logger.info('Migration v2 complete');
}

function migrateV2Steps() {
  // Leftovers from an interrupted earlier attempt would collide with the
  // CREATE statements below.
  db.exec(`
    DROP TABLE IF EXISTS lessons_v2;
    DROP TABLE IF EXISTS tax_settings_v2;
  `);

  // 1. Ensure payment_bundles table exists (needed before recreating lessons)
  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_bundles (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id    INTEGER,
      total_price   INTEGER NOT NULL,
      lessons_count INTEGER NOT NULL,
      lessons_used  INTEGER DEFAULT 0,
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bundles_student ON payment_bundles (student_id, created_at);
  `);

  // 2. Recreate lessons table: nullable student_id, student_name_cache, price in kopiyky,
  //    payment_bundle_id. Copy data, convert price hryvnias→kopiyky.
  //    The pre-finance schema had no price column at all, so it is selected only
  //    when it is actually there.
  const lessonCols = db
    .prepare('PRAGMA table_info(lessons)')
    .all()
    .map((c) => c.name);
  const priceExpr = lessonCols.includes('price')
    ? 'CASE WHEN l.price IS NOT NULL THEN CAST(ROUND(l.price * 100) AS INTEGER) ELSE NULL END'
    : 'NULL';

  db.exec(`
    CREATE TABLE lessons_v2 (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id          INTEGER,
      student_name_cache  TEXT,
      datetime            TEXT    NOT NULL,
      previous_datetime   TEXT,
      is_completed        BOOLEAN  DEFAULT 0,
      is_paid             BOOLEAN  DEFAULT 0,
      price               INTEGER  DEFAULT NULL,
      payment_bundle_id   INTEGER,
      created_at          DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE SET NULL,
      FOREIGN KEY (payment_bundle_id) REFERENCES payment_bundles (id) ON DELETE SET NULL
    );

    INSERT INTO lessons_v2
      (id, student_id, student_name_cache, datetime, previous_datetime,
       is_completed, is_paid, price, created_at)
    SELECT
      l.id,
      l.student_id,
      s.name,
      l.datetime,
      l.previous_datetime,
      l.is_completed,
      l.is_paid,
      ${priceExpr},
      l.created_at
    FROM lessons l
    LEFT JOIN students s ON s.id = l.student_id;

    DROP TABLE lessons;
    ALTER TABLE lessons_v2 RENAME TO lessons;
    CREATE INDEX IF NOT EXISTS idx_lessons_datetime ON lessons (datetime);
    CREATE INDEX IF NOT EXISTS idx_lessons_student  ON lessons (student_id);
  `);

  // 3. Convert lesson_prices.price hryvnias→kopiyky
  try {
    db.exec(
      `UPDATE lesson_prices SET price = CAST(ROUND(price * 100) AS INTEGER) WHERE price < 100000`,
    );
  } catch (_) {}

  // 4. Convert discounts.total_price hryvnias→kopiyky
  try {
    db.exec(
      `UPDATE discounts SET total_price = CAST(ROUND(total_price * 100) AS INTEGER) WHERE total_price < 1000000`,
    );
  } catch (_) {}

  // 5. Recreate tax_settings: simplified schema, convert esv_fixed hryvnias→kopiyky
  db.exec(`
    CREATE TABLE tax_settings_v2 (
      id                   INTEGER PRIMARY KEY DEFAULT 1,
      esv_type             TEXT    DEFAULT 'none',
      esv_fixed            INTEGER DEFAULT 0,
      single_tax_enabled   INTEGER DEFAULT 0,
      single_tax_rate      REAL    DEFAULT 5.0,
      military_tax_enabled INTEGER DEFAULT 0,
      military_tax_rate    REAL    DEFAULT 1.0,
      updated_at           DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const oldTax = db.prepare('SELECT * FROM tax_settings WHERE id = 1').get();
  if (oldTax) {
    db.prepare(
      `
      INSERT OR IGNORE INTO tax_settings_v2
        (id, esv_type, esv_fixed, military_tax_enabled, military_tax_rate)
      VALUES (1, ?, ?, ?, ?)
    `,
    ).run(
      oldTax.esv_type || 'none',
      oldTax.esv_fixed ? Math.round(oldTax.esv_fixed * 100) : 0,
      oldTax.military_tax_enabled || 0,
      oldTax.military_tax_rate != null ? oldTax.military_tax_rate : 1.0,
    );
  } else {
    db.prepare('INSERT OR IGNORE INTO tax_settings_v2 (id) VALUES (1)').run();
  }

  db.exec(`
    DROP TABLE IF EXISTS tax_settings;
    ALTER TABLE tax_settings_v2 RENAME TO tax_settings;
  `);

  // 6. Add deleted_lesson_slots if missing (legacy)
  db.exec(`
    CREATE TABLE IF NOT EXISTS deleted_lesson_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      datetime   TEXT    NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_deleted_slots_student
      ON deleted_lesson_slots (student_id, datetime);
  `);
}

// # LEDGER REBUILD
//
// Earlier versions let a refund take the money back without releasing the lessons
// it had already paid for, and decided "paid" from students.balance instead of the
// payment a lesson actually came from, so the two ledgers drifted apart. Replaying
// every student's ledger in order with today's rules puts them back in step.
//
// Money is never touched: total_price and paid_at stay as they are, so the cash of
// every past period — the tax base — is unchanged. Lessons from before prices
// existed (no price) and students who never had a payment recorded keep what they
// have.

const LEDGER_VERSION = 3;

function runLedgerRebuild() {
  logger.info('Rebuilding payment ledger');

  const students = db
    .prepare('SELECT DISTINCT student_id AS id FROM payment_bundles WHERE student_id IS NOT NULL')
    .all();

  db.transaction(() => {
    for (const { id } of students) rebuildStudentLedger(id);
  })();

  db.pragma(`user_version = ${LEDGER_VERSION}`);
  logger.info('Payment ledger rebuilt', { students: students.length });
}

function rebuildStudentLedger(studentId) {
  db.prepare(
    `
    UPDATE payment_bundles SET lessons_used = 0, lessons_cancelled = 0, amount_cancelled = 0
    WHERE student_id = ?
  `,
  ).run(studentId);

  db.prepare(
    `
    UPDATE lessons SET is_paid = 0, payment_bundle_id = NULL
    WHERE student_id = ? AND is_completed = 1 AND price IS NOT NULL
  `,
  ).run(studentId);

  // Payments and lessons on one timeline. A lesson carries no lessons_count: it
  // only moves the clock, the settling below is what consumes a slot.
  const events = db
    .prepare(
      `
    SELECT ${PAID_AT()} AS at, lessons_count AS lessons
    FROM payment_bundles WHERE student_id = ?
    UNION ALL
    SELECT datetime(datetime) AS at, 0 AS lessons
    FROM lessons WHERE student_id = ? AND is_completed = 1 AND price IS NOT NULL
    ORDER BY at ASC
  `,
    )
    .all(studentId, studentId);

  const oldestUnpaid = db.prepare(
    `
    SELECT id FROM lessons
    WHERE student_id = ? AND is_completed = 1 AND is_paid = 0 AND price IS NOT NULL
      AND datetime(datetime) <= datetime(?)
    ORDER BY datetime ASC, id ASC LIMIT 1
  `,
  );
  const attach = db.prepare(
    'UPDATE lessons SET is_paid = 1, price = ?, payment_bundle_id = ? WHERE id = ?',
  );

  for (const { at, lessons } of events) {
    if (lessons < 0) cancelPrepaidLessons(studentId, -lessons, { asOf: at });

    // Every lesson already given takes the oldest slot still open
    for (;;) {
      const lesson = oldestUnpaid.get(studentId, at);
      if (!lesson) break;
      const slot = consumeFromBundle(studentId, at);
      if (!slot) break;
      attach.run(slot.price, slot.bundleId, lesson.id);
    }
  }

  // What nobody paid for is a debt at the price of its own date, not at the price
  // of the payment it used to hang on.
  const repriceStmt = db.prepare('UPDATE lessons SET price = ? WHERE id = ?');
  const unpaid = db
    .prepare(
      `
    SELECT id, datetime FROM lessons
    WHERE student_id = ? AND is_completed = 1 AND is_paid = 0 AND price IS NOT NULL
  `,
    )
    .all(studentId);
  for (const lesson of unpaid) {
    const price = getStudentPriceAt(studentId, lesson.datetime);
    if (price !== null) repriceStmt.run(price, lesson.id);
  }

  db.prepare('UPDATE students SET balance = ? WHERE id = ?').run(
    countPrepaidLessons(studentId) - unpaid.length,
    studentId,
  );
}

// PAYMENT LINKS
//
// History rows and the money behind them used to be written side by side without
// a link. They were written together, so the same student, the same direction and
// the same moment find the pair. Money left without a row gets one: the list of
// payments must add up to the cash. An older version can still open an upgraded
// database and write such rows, so every start looks for them.

const SAME_MOMENT_SECONDS = 5;

function linkPayments() {
  try {
    db.transaction(() => {
      const setHistory = db.prepare('UPDATE payment_bundles SET history_id = ? WHERE id = ?');
      const seconds = `CAST(strftime('%s', created_at) AS INTEGER) AS at`;
      const free = db
        .prepare(`SELECT *, ${seconds} FROM payment_bundles WHERE history_id IS NULL ORDER BY id`)
        .all();
      const rows = db
        .prepare(
          `
        SELECT *, ${seconds} FROM balance_history
        WHERE id NOT IN (SELECT history_id FROM payment_bundles WHERE history_id IS NOT NULL)
        ORDER BY id
      `,
        )
        .all();
      const take = (row, bundles) => {
        for (const bundle of bundles) {
          setHistory.run(row.id, bundle.id);
          free.splice(free.indexOf(bundle), 1);
        }
      };
      const near = (row) =>
        free.filter(
          (b) =>
            b.student_id === row.student_id &&
            Math.sign(b.lessons_count) === Math.sign(row.lessons) &&
            Math.abs(b.at - row.at) <= SAME_MOMENT_SECONDS,
        );
      const sum = (bundles, key) => bundles.reduce((total, b) => total + b[key], 0);

      // The surest pairs first, so a loose match never takes a bundle from them
      const left = rows.filter((row) => {
        const bundle = near(row).find(
          (b) => b.lessons_count === row.lessons && b.total_price === row.amount,
        );
        if (bundle) take(row, [bundle]);
        return !bundle;
      });
      for (const row of left) {
        const bundles = near(row);
        const bundle = bundles.find((b) => b.lessons_count === row.lessons);
        // A refund was split into one row per tax base
        if (sum(bundles, 'total_price') === row.amount) take(row, bundles);
        else if (bundle && row.student_id !== null) take(row, [bundle]);
      }

      const insert = db.prepare(
        `
        INSERT INTO balance_history (student_id, student_name_cache, lessons, amount, created_at)
        VALUES (?, (SELECT name FROM students WHERE id = ?), ?, ?, ?)
      `,
      );
      for (const b of [...free]) {
        const { lastInsertRowid } = insert.run(
          b.student_id,
          b.student_id,
          b.lessons_count,
          b.total_price,
          b.created_at,
        );
        setHistory.run(lastInsertRowid, b.id);
      }

      linkOldRefunds();
      logger.info('Payments linked to their history', { rows: rows.length, added: free.length });
    })();
  } catch (error) {
    logger.error('Payments were not linked to their history', { error: error.message });
  }
}

/** A refund and the only payment of the student it could have come from. */
function linkOldRefunds() {
  db.exec(`
    UPDATE payment_bundles AS r SET refund_of = (
      SELECT p.id FROM payment_bundles p
      WHERE p.student_id = r.student_id AND p.lessons_cancelled = -r.lessons_count
        AND p.amount_cancelled = -r.total_price AND p.is_tax_exempt = r.is_tax_exempt
    )
    WHERE r.lessons_count < 0 AND r.refund_of IS NULL AND r.student_id IS NOT NULL
      AND (SELECT COUNT(*) FROM payment_bundles o
           WHERE o.student_id = r.student_id AND o.lessons_count < 0) = 1
      AND (SELECT COUNT(*) FROM payment_bundles o
           WHERE o.student_id = r.student_id AND o.lessons_cancelled > 0) = 1
  `);
}

// # STUDENTS

function getStudents() {
  return db
    .prepare(
      `
    SELECT
      s.*,
      COUNT(CASE WHEN l.is_completed = 1 THEN 1 END) AS completed_lessons_count,
      (SELECT lp.price FROM lesson_prices lp
       WHERE lp.student_id = s.id ORDER BY lp.valid_from DESC, lp.id DESC LIMIT 1) AS current_price
    FROM students s
    LEFT JOIN lessons l ON s.id = l.student_id
    GROUP BY s.id
    ORDER BY s.name
  `,
    )
    .all();
}

/**
 * A new student. The balance starts at zero: lessons already paid for are a
 * payment, recorded by the caller (actions.addStudent) once the row exists, never
 * a number written straight to the student. The tax flag is set here so that
 * first payment already snapshots it.
 */
function addStudent(name, priceKopiyky = null, isTaxExempt = false) {
  const result = db
    .prepare('INSERT INTO students (name, balance, is_tax_exempt) VALUES (?, 0, ?)')
    .run(name, isTaxExempt ? 1 : 0);
  const studentId = result.lastInsertRowid;
  // 0 is a price too: lessons that cost nothing, or were paid before the ledger
  if (priceKopiyky !== null) setStudentPrice(studentId, priceKopiyky);
  return { id: studentId, name };
}

/**
 * Delete a student.
 * Completed lessons are preserved (student_id set to NULL, name cached).
 * Incomplete lessons are deleted.
 * Payments stay in the ledger with no owner (ON DELETE SET NULL), because the
 * cash of a past period is the tax base and must survive the student.
 */
function deleteStudent(studentId) {
  // Nobody is left to work off what was paid ahead, and the upcoming lessons are
  // about to be deleted, so close the open slots instead of leaving them as an
  // advance forever. The money stays in the cash of its period as income: handing
  // it back is the caller's decision, recorded as a refund before this runs
  // (actions.deleteStudent), while the student still exists to be named on it.
  cancelPrepaidLessons(studentId, countPrepaidLessons(studentId), { detachLessons: false });

  // Preserve completed lessons
  db.prepare(
    `
    UPDATE lessons SET student_id = NULL
    WHERE student_id = ? AND is_completed = 1
  `,
  ).run(studentId);

  // Delete incomplete lessons
  db.prepare(`DELETE FROM lessons WHERE student_id = ? AND is_completed = 0`).run(studentId);

  // Delete student (cascades schedules, lesson_prices, discounts, deleted_slots)
  db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
  logger.info('Student deleted', { studentId });
}

function updateStudentBalance(studentId, amount) {
  db.prepare('UPDATE students SET balance = balance + ? WHERE id = ?').run(amount, studentId);
}

/**
 * Keep a student's money out of the percentage tax base (єдиний податок + військовий
 * збір). Each payment snapshots the flag when it is recorded, so this only affects
 * payments made from now on.
 */
function setStudentTaxExempt(studentId, exempt) {
  db.prepare('UPDATE students SET is_tax_exempt = ? WHERE id = ?').run(exempt ? 1 : 0, studentId);
  logger.info('Student tax exemption changed', { studentId, exempt: exempt ? 1 : 0 });
}

function updateStudentName(studentId, name) {
  db.prepare('UPDATE students SET name = ? WHERE id = ?').run(name, studentId);
  // The caches are only read after the student is deleted, but keep them current
  // so the old name never resurfaces later.
  db.prepare('UPDATE lessons SET student_name_cache = ? WHERE student_id = ?').run(name, studentId);
  db.prepare('UPDATE balance_history SET student_name_cache = ? WHERE student_id = ?').run(
    name,
    studentId,
  );
  logger.info('Student renamed', { studentId });
}

function getUnpaidCompletedLessons(studentId) {
  return db
    .prepare(
      `
    SELECT id, datetime, price, payment_bundle_id FROM lessons
    WHERE student_id = ? AND is_completed = 1 AND is_paid = 0
    ORDER BY datetime ASC
  `,
    )
    .all(studentId);
}

/**
 * Close the oldest unpaid lessons with a payment that has just been recorded.
 * Each one takes its slot in the bundle it is paid from, so the advance left on
 * that payment stays correct; once the slots run out the rest stay unpaid.
 */
function markOldestUnpaidLessonsAsPaid(studentId, count) {
  if (count <= 0) return;
  const lessons = getUnpaidCompletedLessons(studentId).slice(0, count);
  const stmt = db.prepare(
    'UPDATE lessons SET is_paid = 1, price = ?, payment_bundle_id = ? WHERE id = ?',
  );
  for (const l of lessons) {
    if (l.payment_bundle_id) {
      db.prepare('UPDATE lessons SET is_paid = 1 WHERE id = ?').run(l.id);
      continue;
    }
    const { price, bundleId } = resolveLessonPrice(studentId, l.datetime);
    // No slot left means no payment behind this lesson: it stays a debt.
    if (bundleId === null) break;
    stmt.run(price, bundleId, l.id);
  }
}

// # LESSON PRICES  (all values in kopiyky)

function setStudentPrice(studentId, priceKopiyky) {
  return db
    .prepare(
      `
    INSERT INTO lesson_prices (student_id, price, valid_from)
    VALUES (?, ?, datetime('now'))
  `,
    )
    .run(studentId, priceKopiyky);
}

function getStudentCurrentPrice(studentId) {
  return (
    db
      .prepare(
        `
    SELECT * FROM lesson_prices WHERE student_id = ?
    ORDER BY valid_from DESC, id DESC LIMIT 1
  `,
      )
      .get(studentId) || null
  );
}

/** The price in effect at a moment; before the first one was set, that first one. */
function getStudentPriceAt(studentId, datetime) {
  return getStudentPriceRecordAt(studentId, datetime)?.price ?? null;
}

function getStudentPriceRecordAt(studentId, datetime) {
  return (
    db
      .prepare(
        `
    SELECT * FROM lesson_prices
    WHERE student_id = ? AND datetime(valid_from) <= datetime(?)
    ORDER BY valid_from DESC, id DESC LIMIT 1
  `,
      )
      .get(studentId, datetime) ??
    db
      .prepare(
        'SELECT * FROM lesson_prices WHERE student_id = ? ORDER BY valid_from ASC, id ASC LIMIT 1',
      )
      .get(studentId)
  );
}

function getStudentPriceHistory(studentId) {
  return db
    .prepare(
      `
    SELECT * FROM lesson_prices WHERE student_id = ?
    ORDER BY valid_from DESC
  `,
    )
    .all(studentId);
}

function deleteStudentPrice(priceId) {
  db.prepare('DELETE FROM lesson_prices WHERE id = ?').run(priceId);
}

// # PAYMENT BUNDLES

/**
 * What a payment for N lessons costs and what it is made of. A package for that
 * count covers everything at its own price, or takes its percent off what follows,
 * to a whole hryvnia. Otherwise the oldest unpaid lessons
 * cost what they cost on their date and the rest goes at today's price, so a
 * raise never touches lessons given before it.
 * @returns {{total: number, discount: object|null, debtLessons: number, parts: Array<{
 *   lessons: number, total: number, regularPrice: number|null, lessonIds: number[]}>}|null}
 *   one part per bundle to record; null when a price is missing
 */
function quotePayment(studentId, lessons, totalPriceKopiyky = null) {
  const debts = getUnpaidCompletedLessons(studentId)
    .filter((lesson) => !lesson.payment_bundle_id)
    .slice(0, lessons);
  const current = getStudentCurrentPrice(studentId)?.price ?? null;
  const discount =
    totalPriceKopiyky === null ? (findApplicableDiscount(studentId, lessons) ?? null) : null;
  const isPercent = discount?.percent != null;
  const asPackage = (total) => {
    const lessonIds = debts.map((lesson) => lesson.id);
    const parts = [{ lessons, total, regularPrice: current, lessonIds }];
    return { total, discount, debtLessons: debts.length, parts };
  };

  if (totalPriceKopiyky !== null) return asPackage(totalPriceKopiyky);
  if (discount && !isPercent) return asPackage(discount.total_price);

  const byPrice = new Map();
  const add = (price, count, lessonIds) => {
    const part = byPrice.get(price) ?? { lessons: 0, total: 0, regularPrice: price, lessonIds: [] };
    part.lessons += count;
    part.total += price * count;
    part.lessonIds.push(...lessonIds);
    byPrice.set(price, part);
  };
  for (const lesson of debts) {
    const price = lesson.price ?? current;
    if (price === null) return null;
    add(price, 1, [lesson.id]);
  }
  const ahead = lessons - debts.length;
  if (ahead > 0) {
    if (current === null) return null;
    add(current, ahead, []);
  }
  const parts = [...byPrice.values()];
  const total = parts.reduce((sum, part) => sum + part.total, 0);
  if (isPercent) return asPackage(Math.round((total * (100 - discount.percent)) / 10000) * 100);
  return { total, discount: null, debtLessons: debts.length, parts };
}

/**
 * One row of the cash ledger. Every payment has to end up here: taxes are
 * calculated on money received, not on lessons given.
 *
 * @param {number|null} studentId
 * @param {number} lessons - signed: a refund is negative, lowers the cash of its
 *   period and is never consumed by a lesson; 0 is a correction of the income
 * @param {number} total   - signed kopiyky
 * @param {{paidAt?: string|null, isTaxExempt?: number|null, isExcluded?: boolean|number,
 *   refundOf?: number|null, regularPrice?: number|null}} [options] - no paidAt means
 *   now; no isTaxExempt snapshots the student's flag, because the tax base of a
 *   period is settled when the money arrives
 * @returns {number} the bundle id
 */
function createPaymentBundle(studentId, lessons, total, options = {}) {
  const { paidAt = null, isTaxExempt = null, isExcluded = 0 } = options;
  const student = db.prepare('SELECT is_tax_exempt FROM students WHERE id = ?').get(studentId);
  const exempt = isTaxExempt ?? student?.is_tax_exempt ?? 0;

  const { lastInsertRowid } = db
    .prepare(
      `
    INSERT INTO payment_bundles (student_id, total_price, lessons_count, is_tax_exempt,
      is_excluded, refund_of, regular_price, paid_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
  `,
    )
    .run(
      studentId,
      total,
      lessons,
      exempt ? 1 : 0,
      isExcluded ? 1 : 0,
      options.refundOf ?? null,
      options.regularPrice ?? null,
      paidAt,
    );

  logger.info('Payment bundle created', { studentId, lessons, total, bundleId: lastInsertRowid });
  return lastInsertRowid;
}

/** Pay for these lessons from this payment, at the price of its slots. */
function attachLessons(bundleId, lessonIds) {
  const attach = db.prepare(
    'UPDATE lessons SET is_paid = 1, price = ?, payment_bundle_id = ? WHERE id = ?',
  );
  for (const id of lessonIds) attach.run(takeSlot(bundleId), bundleId, id);
}

/** Slots of a bundle that nobody has worked off or cancelled yet. */
const FREE_SLOTS = 'lessons_count > 0 AND lessons_used < lessons_count - lessons_cancelled';

/** What the open slots of a bundle are worth: its money less refunds and lessons given. */
function freeAmount(bundle) {
  const { worked } = db
    .prepare('SELECT COALESCE(SUM(price), 0) AS worked FROM lessons WHERE payment_bundle_id = ?')
    .get(bundle.id);
  return Math.max(0, bundle.total_price - bundle.amount_cancelled - worked);
}

/**
 * Price of the next slot of a bundle: an even share of what is left, in whole
 * kopiyky. The last one takes the rest, so the lessons always add up to the money.
 */
function slotPrice(bundle) {
  const open = bundle.lessons_count - bundle.lessons_cancelled - bundle.lessons_used;
  return Math.floor(freeAmount(bundle) / open);
}

const getBundle = (id) => db.prepare('SELECT * FROM payment_bundles WHERE id = ?').get(id);

function takeSlot(bundleId) {
  const price = slotPrice(getBundle(bundleId));
  db.prepare('UPDATE payment_bundles SET lessons_used = lessons_used + 1 WHERE id = ?').run(
    bundleId,
  );
  return price;
}

/**
 * Consume one lesson from the oldest active bundle for a student.
 * Returns { price (kopiyky), bundleId } or null if no bundle available.
 * @param {string|null} [asOf] - only payments received by then (ledger rebuild)
 */
function consumeFromBundle(studentId, asOf = null) {
  const bundle = db
    .prepare(
      `
    SELECT * FROM payment_bundles
    WHERE student_id = ? AND ${FREE_SLOTS} AND (? IS NULL OR ${PAID_AT()} <= datetime(?))
    ORDER BY COALESCE(paid_at, created_at) ASC, id ASC LIMIT 1
  `,
    )
    .get(studentId, asOf, asOf);

  if (!bundle) return null;

  return { price: takeSlot(bundle.id), bundleId: bundle.id };
}

/** Lessons a student has paid for and not worked off yet. */
function countPrepaidLessons(studentId) {
  const { free } = db
    .prepare(
      `
    SELECT COALESCE(SUM(lessons_count - lessons_cancelled - lessons_used), 0) AS free
    FROM payment_bundles WHERE student_id = ? AND ${FREE_SLOTS}
  `,
    )
    .get(studentId);
  return free;
}

/**
 * The advance a student holds: the open slots and what they were paid for,
 * which is exactly what a refund of them gives back.
 * @returns {{lessons: number, amount: number}}
 */
function getStudentAdvance(studentId) {
  const bundles = db
    .prepare(`SELECT * FROM payment_bundles WHERE student_id = ? AND ${FREE_SLOTS}`)
    .all(studentId);
  let lessons = 0;
  let amount = 0;
  for (const bundle of bundles) {
    lessons += bundle.lessons_count - bundle.lessons_cancelled - bundle.lessons_used;
    amount += freeAmount(bundle);
  }
  return { lessons, amount };
}

/**
 * Prepaid lessons a student holds outside the ledger: a starting balance that an
 * older version wrote straight to the student, so no payment bundle stands
 * behind it. balance = open slots + hand prepaid - unpaid lessons, so this is
 * what is left of the balance once the ledger's own numbers are taken out;
 * never below zero.
 */
function countHandPrepaidLessons(studentId) {
  const student = db.prepare('SELECT balance FROM students WHERE id = ?').get(studentId);
  if (!student) return 0;
  const { unpaid } = db
    .prepare(
      'SELECT COUNT(*) AS unpaid FROM lessons WHERE student_id = ? AND is_completed = 1 AND is_paid = 0',
    )
    .get(studentId);
  return Math.max(0, student.balance - countPrepaidLessons(studentId) + unpaid);
}

/**
 * Take N prepaid lessons back off a student - a refund, or a payment entered by
 * mistake and removed. Open slots go first, newest payment first; when they run
 * out, the newest completed lessons are detached and become unpaid, so the money
 * and the lessons worked off stay in step.
 *
 * The bundles keep their money: the cash of a past period is the tax base, and a
 * refund lives in its own negative row. Only the slots are closed here.
 *
 * @param {number} count - lessons to take back (positive)
 * @param {boolean} [detachLessons] - false to close open slots only
 * @param {string|null} [asOf] - only payments and lessons up to then (ledger rebuild)
 * @returns {{lessons: number, amount: number, refunds: Array<{refundOf: number,
 *   isTaxExempt: number, isExcluded: number, lessons: number, amount: number}>}}
 *   what was actually taken back; the amount is what those slots were paid for,
 *   which is what a refund gives back, and refunds splits it by payment, so each
 *   part lands in the same tax base as the money it undoes
 */
function cancelPrepaidLessons(studentId, count, { detachLessons = true, asOf = null } = {}) {
  if (!studentId || count <= 0) return { lessons: 0, amount: 0, refunds: [] };

  let amount = 0;
  const byBundle = new Map();

  const cancelSlot = (bundle) => {
    const price = slotPrice(bundle);
    amount += price;
    const refund = byBundle.get(bundle.id) ?? {
      refundOf: bundle.id,
      isTaxExempt: bundle.is_tax_exempt ? 1 : 0,
      isExcluded: bundle.is_excluded ? 1 : 0,
      lessons: 0,
      amount: 0,
    };
    refund.lessons += 1;
    refund.amount += price;
    byBundle.set(bundle.id, refund);
    db.prepare(
      `
      UPDATE payment_bundles
      SET lessons_cancelled = lessons_cancelled + 1, amount_cancelled = amount_cancelled + ?
      WHERE id = ?
    `,
    ).run(price, bundle.id);
  };

  const newestFreeBundle = db.prepare(
    `
    SELECT * FROM payment_bundles
    WHERE student_id = ? AND ${FREE_SLOTS} AND (? IS NULL OR ${PAID_AT()} <= datetime(?))
    ORDER BY COALESCE(paid_at, created_at) DESC, id DESC LIMIT 1
  `,
  );

  // Undo the newest payment first, like the open slots above: the lesson to
  // detach is the latest one hanging on that payment, so the slot cancelled and
  // the lesson released always belong to the same bundle.
  const newestPaidLesson = db.prepare(
    `
    SELECT l.id, l.datetime, l.price, l.payment_bundle_id FROM lessons l
    JOIN payment_bundles b ON b.id = l.payment_bundle_id
    WHERE l.student_id = ?
      AND (? IS NULL OR ${PAID_AT('b.')} <= datetime(?))
      AND (? IS NULL OR datetime(l.datetime) <= datetime(?))
    ORDER BY COALESCE(b.paid_at, b.created_at) DESC, b.id DESC, l.datetime DESC, l.id DESC
    LIMIT 1
  `,
  );

  const detach = db.prepare(
    'UPDATE lessons SET is_paid = 0, price = ?, payment_bundle_id = NULL WHERE id = ?',
  );
  const releaseSlot = db.prepare(
    'UPDATE payment_bundles SET lessons_used = MAX(0, lessons_used - 1) WHERE id = ?',
  );

  let left = count;

  while (left > 0) {
    const bundle = newestFreeBundle.get(studentId, asOf, asOf);
    if (!bundle) break;
    cancelSlot(bundle);
    left--;
  }

  while (left > 0 && detachLessons) {
    const lesson = newestPaidLesson.get(studentId, asOf, asOf, asOf, asOf);
    if (!lesson) break;
    // The lesson was given, so it stays a debt at the price of its date.
    detach.run(getStudentPriceAt(studentId, lesson.datetime) ?? lesson.price, lesson.id);
    releaseSlot.run(lesson.payment_bundle_id);
    cancelSlot(getBundle(lesson.payment_bundle_id));
    left--;
  }

  const cancelled = count - left;
  if (cancelled > 0) logger.info('Prepaid lessons cancelled', { studentId, cancelled, amount });
  return { lessons: cancelled, amount, refunds: [...byBundle.values()] };
}

/**
 * Price to record on a lesson that is being completed.
 * Prefers a prepaid bundle so package deals stay exact, otherwise falls back to
 * the price that was in effect at the lesson's date.
 * @returns {{price: number|null, bundleId: number|null}}
 */
function resolveLessonPrice(studentId, datetime) {
  if (!studentId) return { price: null, bundleId: null };

  const bundle = consumeFromBundle(studentId);
  if (bundle) return { price: bundle.price, bundleId: bundle.bundleId };

  return { price: getStudentPriceAt(studentId, datetime), bundleId: null };
}

/**
 * Settle a lesson that has just been completed: it takes a slot from the oldest
 * prepayment, and holding that slot is what makes it paid. A balance filled in by
 * hand (a student who was already prepaid before the app) still counts as paid,
 * it simply has no bundle behind it.
 * @param {number} balance - the student's balance before this lesson
 * @returns {{price: number|null, bundleId: number|null, isPaid: boolean}}
 */
function settleCompletedLesson(studentId, datetime, balance) {
  const { price, bundleId } = resolveLessonPrice(studentId, datetime);
  return { price, bundleId, isPaid: bundleId !== null || balance > 0 };
}

/**
 * Return one lesson to its bundle (called when a completed lesson is deleted).
 */
function returnLessonToBundle(bundleId) {
  if (!bundleId) return;
  db.prepare('UPDATE payment_bundles SET lessons_used = MAX(0, lessons_used - 1) WHERE id = ?').run(
    bundleId,
  );
}

// # BALANCE HISTORY

/**
 * Log a payment or balance correction made by the teacher. Only called from the
 * actions: the -1 per completed lesson is bookkeeping, not something the teacher
 * did, and would flood the history.
 * @param {number|null} studentId - null once the student is deleted
 * @param {number} lessons  - signed (+N paid for, -N removed, 0 a correction)
 * @param {number|null} amountKopiyky - what it was worth, null if no price is known
 * @param {number[]} bundleIds - the money behind it
 * @param {{studentName?: string|null, note?: string|null}} [options] - studentName is
 *   the name to show when the student is gone
 * @returns {number} the row id
 */
function recordBalanceChange(studentId, lessons, amountKopiyky, bundleIds, options = {}) {
  const student = studentId
    ? db.prepare('SELECT name FROM students WHERE id = ?').get(studentId)
    : null;

  const { lastInsertRowid } = db
    .prepare(
      `
    INSERT INTO balance_history (student_id, student_name_cache, lessons, amount, note)
    VALUES (?, ?, ?, ?, ?)
  `,
    )
    .run(
      studentId ?? null,
      student ? student.name : (options.studentName ?? null),
      lessons,
      amountKopiyky ?? null,
      options.note ?? null,
    );
  const link = db.prepare('UPDATE payment_bundles SET history_id = ? WHERE id = ?');
  for (const id of bundleIds) link.run(lastInsertRowid, id);
  return lastInsertRowid;
}

/**
 * A refund can undo payments with different flags, so income is what the row adds
 * to the cash; the flags are set only when they hold for all of it.
 */
const PAYMENT_ROWS = (where) => `
  SELECT
    h.id,
    h.student_id,
    COALESCE(s.name, h.student_name_cache, 'Видалений учень') AS student_name,
    h.lessons,
    COALESCE(p.amount, h.amount)                              AS amount,
    COALESCE(p.income, 0)                                     AS income,
    h.note,
    strftime('%Y-%m-%dT%H:%M:%SZ', COALESCE(p.paid_at, h.created_at)) AS paid_at,
    strftime('%Y-%m-%dT%H:%M:%SZ', h.created_at)              AS created_at,
    COALESCE(p.is_tax_exempt, 0)                              AS is_tax_exempt,
    COALESCE(p.is_excluded, 0)                                AS is_excluded,
    p.history_id IS NOT NULL                                  AS has_money,
    EXISTS (SELECT 1 FROM payment_changes c
            WHERE c.history_id = h.id AND c.action = 'edit')  AS is_edited
  FROM balance_history h
  LEFT JOIN students s ON s.id = h.student_id
  LEFT JOIN (
    SELECT history_id, SUM(total_price) AS amount, MIN(${PAID_AT()}) AS paid_at,
      SUM(CASE WHEN is_excluded = 0 THEN total_price ELSE 0 END) AS income,
      MIN(is_tax_exempt) AS is_tax_exempt, MIN(is_excluded) AS is_excluded
    FROM payment_bundles WHERE history_id IS NOT NULL GROUP BY history_id
  ) p ON p.history_id = h.id
  WHERE ${where}
  ORDER BY paid_at DESC, h.id DESC
`;

/** Payments, refunds and corrections of a period by the date of the money, newest first. */
function getBalanceHistory(startDate, endDate) {
  const at = 'datetime(COALESCE(p.paid_at, h.created_at))';
  return db
    .prepare(PAYMENT_ROWS(`${at} >= datetime(?) AND ${at} < datetime(?)`))
    .all(startDate, endDate);
}

/** One row of the history with the bundles behind it, or null. */
function getPayment(historyId) {
  const payment = db.prepare(PAYMENT_ROWS('h.id = ?')).get(historyId);
  if (!payment) return null;
  const bundles = db
    .prepare('SELECT * FROM payment_bundles WHERE history_id = ? ORDER BY id')
    .all(historyId);
  return { ...payment, bundles };
}

// CHANGES TO PAYMENTS

const getRefundsOf = (bundleId) =>
  db.prepare('SELECT * FROM payment_bundles WHERE refund_of = ?').all(bundleId);

/**
 * What was given back from a payment. The slots a deleted student left open are
 * closed too, but that money stayed as income, so only the refunds count there.
 */
function getRefunded(bundle) {
  if (bundle.student_id !== null) {
    return { lessons: bundle.lessons_cancelled, amount: bundle.amount_cancelled };
  }
  const refunds = getRefundsOf(bundle.id);
  return {
    lessons: -refunds.reduce((sum, refund) => sum + refund.lessons_count, 0),
    amount: -refunds.reduce((sum, refund) => sum + refund.total_price, 0),
  };
}

/**
 * Split the new amount of a payment over its bundles in the proportion they had.
 * What was already given back stays as it was.
 */
function setPaymentAmount(bundles, amount) {
  const open = bundles
    .map((bundle) => {
      const back = getRefunded(bundle);
      return { bundle, refunded: back.amount, slots: bundle.lessons_count - back.lessons };
    })
    .filter(({ slots }) => slots > 0);
  const refunded = bundles.reduce((sum, b) => sum + getRefunded(b).amount, 0);
  const change = amount - bundles.reduce((sum, b) => sum + b.total_price, 0);
  if (open.length === 0) throw new Rejection(REASON.fullyRefunded);
  const before = open.reduce((sum, o) => sum + o.bundle.total_price - o.refunded, 0);
  const after = before + change;
  if (after < 0) throw new Rejection(REASON.lessThanRefunded(refunded));

  const slots = open.reduce((sum, o) => sum + o.slots, 0);
  let left = after;
  open.forEach(({ bundle, refunded: back, slots: n }, index) => {
    const share =
      index === open.length - 1
        ? left
        : Math.floor(
            before > 0 ? (after * (bundle.total_price - back)) / before : (after * n) / slots,
          );
    left -= share;
    db.prepare('UPDATE payment_bundles SET total_price = ? WHERE id = ?').run(
      back + share,
      bundle.id,
    );
    repriceLessons(bundle, share, n);
  });
}

function setCorrectionAmount(historyId, amount) {
  db.prepare('UPDATE payment_bundles SET total_price = ? WHERE history_id = ?').run(
    amount,
    historyId,
  );
}

/** Lessons paid from a bundle whose money changed cost their share of the new amount. */
function repriceLessons(bundle, amount, slots) {
  const lessons = db
    .prepare('SELECT id FROM lessons WHERE payment_bundle_id = ? ORDER BY datetime ASC, id ASC')
    .all(bundle.id);
  const setPrice = db.prepare('UPDATE lessons SET price = ? WHERE id = ?');
  let left = amount;
  lessons.forEach(({ id }, index) => {
    const price = Math.floor(left / (slots - index));
    setPrice.run(price, id);
    left -= price;
  });
  // Nobody is left to use the rest of a deleted student's payment
  if (bundle.student_id === null) {
    db.prepare('UPDATE payment_bundles SET amount_cancelled = ? WHERE id = ?').run(
      getRefunded(bundle).amount + left,
      bundle.id,
    );
  }
}

/** Dates and flags of a payment; its refunds follow the flags to stay in the same base. */
function setPaymentDetails(historyId, { paidAt, isTaxExempt, isExcluded, note }) {
  if (paidAt !== undefined) {
    db.prepare('UPDATE payment_bundles SET paid_at = ? WHERE history_id = ?').run(
      paidAt,
      historyId,
    );
  }
  const setFlag = (column, value) =>
    db
      .prepare(
        `
      UPDATE payment_bundles SET ${column} = ?
      WHERE history_id = ? OR refund_of IN (SELECT id FROM payment_bundles WHERE history_id = ?)
    `,
      )
      .run(value ? 1 : 0, historyId, historyId);
  if (isTaxExempt !== undefined) setFlag('is_tax_exempt', isTaxExempt);
  if (isExcluded !== undefined) setFlag('is_excluded', isExcluded);
  if (note !== undefined) {
    db.prepare('UPDATE balance_history SET note = ? WHERE id = ?').run(note, historyId);
  }
  db.prepare(
    `
    UPDATE balance_history
    SET amount = (SELECT SUM(total_price) FROM payment_bundles WHERE history_id = ?)
    WHERE id = ?
  `,
  ).run(historyId, historyId);
}

/**
 * A payment that never happened. Its lessons go back to being unpaid at the price
 * of their date, or take the slots still open on the other payments.
 */
function deletePayment({ id, student_id: studentId, bundles }) {
  const detach = db.prepare(
    'UPDATE lessons SET is_paid = 0, price = ?, payment_bundle_id = NULL WHERE id = ?',
  );
  for (const bundle of bundles) {
    if (getRefunded(bundle).lessons > 0) throw new Rejection(REASON.hasRefund);
    const lessons = db
      .prepare('SELECT id, datetime, price FROM lessons WHERE payment_bundle_id = ?')
      .all(bundle.id);
    for (const lesson of lessons) {
      detach.run(getStudentPriceAt(studentId, lesson.datetime) ?? lesson.price, lesson.id);
    }
  }
  removePaymentRows(id);
}

/** A refund that never happened: the slots it closed are open again. */
function deleteRefund({ id, student_id: studentId, bundles }) {
  if (bundles.some((bundle) => bundle.refund_of === null)) throw new Rejection(REASON.oldRefund);
  for (const bundle of bundles) {
    // Nobody is left to use the slots of a deleted student: they stay closed
    if (studentId === null) continue;
    db.prepare(
      `
      UPDATE payment_bundles SET lessons_cancelled = lessons_cancelled + ?,
        amount_cancelled = amount_cancelled + ?
      WHERE id = ?
    `,
    ).run(bundle.lessons_count, bundle.total_price, bundle.refund_of);
    const paid = getBundle(bundle.refund_of);
    const slots = paid.lessons_count - paid.lessons_cancelled;
    repriceLessons(paid, paid.total_price - paid.amount_cancelled, slots);
  }
  removePaymentRows(id);
}

function removePaymentRows(historyId) {
  db.prepare('DELETE FROM payment_bundles WHERE history_id = ?').run(historyId);
  db.prepare('DELETE FROM balance_history WHERE id = ?').run(historyId);
}

const paymentState = (payment) => ({
  amount: payment.amount,
  paidAt: payment.paid_at,
  isTaxExempt: !!payment.is_tax_exempt,
  isExcluded: !!payment.is_excluded,
  note: payment.note,
});

/** before/after are getPayment() rows; null for a payment that was not there or is gone. */
function recordPaymentChange(action, before, after) {
  const payment = after ?? before;
  db.prepare(
    `
    INSERT INTO payment_changes (history_id, student_name, lessons, action, before, after)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
  ).run(
    payment.id,
    payment.student_name,
    payment.lessons,
    action,
    before && JSON.stringify(paymentState(before)),
    after && JSON.stringify(paymentState(after)),
  );
}

/** Newest first; of one payment, or of all of them. */
function getPaymentChanges(historyId = null) {
  return db
    .prepare(
      `
    SELECT id, history_id, student_name, lessons, action, before, after,
      strftime('%Y-%m-%dT%H:%M:%SZ', created_at) AS created_at
    FROM payment_changes WHERE ? IS NULL OR history_id = ?
    ORDER BY id DESC
  `,
    )
    .all(historyId, historyId)
    .map((row) => ({
      ...row,
      before: row.before && JSON.parse(row.before),
      after: row.after && JSON.parse(row.after),
    }));
}

// # DISCOUNTS  (total_price in kopiyky)

/** The student's own packages and the common discounts that fit their price. */
function getDiscounts(studentId) {
  return db
    .prepare(
      `
    SELECT * FROM discounts
    WHERE student_id = ?
      OR (student_id IS NULL AND is_template = 0 AND (for_price IS NULL OR for_price = ?))
    ORDER BY student_id IS NULL, lessons_count, for_price IS NULL
  `,
    )
    .all(studentId, getStudentCurrentPrice(studentId)?.price ?? null);
}

function getGlobalDiscounts() {
  return db
    .prepare(`SELECT * FROM discounts WHERE student_id IS NULL ORDER BY lessons_count, for_price`)
    .all();
}

/** Lessons at a fixed total, or with a percent at that much off the student's own price. */
function addDiscount(studentId, lessonsCount, totalPriceKopiyky, description, options = {}) {
  const { percent = null, isTemplate = false, forPriceKopiyky = null } = options;
  const result = db
    .prepare(
      `
    INSERT INTO discounts
      (student_id, lessons_count, total_price, percent, is_template, for_price, description)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      studentId ?? null,
      lessonsCount,
      totalPriceKopiyky ?? 0,
      percent,
      isTemplate ? 1 : 0,
      forPriceKopiyky,
      description ?? null,
    );
  return { id: result.lastInsertRowid };
}

function getDiscount(discountId) {
  return db.prepare('SELECT * FROM discounts WHERE id = ?').get(discountId);
}

/**
 * Another active discount for this count with the same owner: a student, everybody, or
 * everybody with this price.
 */
function hasDiscount(studentId, lessonsCount, forPriceKopiyky = null) {
  return !!db
    .prepare(
      `SELECT 1 FROM discounts
       WHERE student_id IS ? AND is_template = 0 AND is_active = 1 AND lessons_count = ?
         AND for_price IS ?`,
    )
    .get(studentId ?? null, lessonsCount, forPriceKopiyky);
}

function setDiscountTemplate(discountId, isTemplate) {
  db.prepare('UPDATE discounts SET is_template = ?, is_active = 1 WHERE id = ?').run(
    isTemplate ? 1 : 0,
    discountId,
  );
}

function deleteDiscount(discountId) {
  db.prepare('DELETE FROM discounts WHERE id = ?').run(discountId);
}

function toggleDiscountActive(discountId) {
  db.prepare('UPDATE discounts SET is_active = NOT is_active WHERE id = ?').run(discountId);
}

/** The student's own package first, then one made for their price, then any for everybody. */
function findApplicableDiscount(studentId, count) {
  return (
    getDiscounts(studentId).find((d) => d.is_active === 1 && d.lessons_count === count) ?? null
  );
}

// TAXES
//
// Rates are kept with the month they come into effect, so a change never touches
// the months before it. What the taxes of a period come to is counted in the
// renderer (src/utils/taxes.ts); a paid quarter keeps its own amounts.

const TAX_RATES_VERSION = 5;
const FIRST_MONTH = '0000-01';

/** The single settings row had one rate for all time, and ЄСВ with its first month. */
function seedTaxRates() {
  db.transaction(() => {
    const old = db.prepare('SELECT * FROM tax_settings WHERE id = 1').get();
    const add = db.prepare('INSERT OR IGNORE INTO tax_rates (tax, month, value) VALUES (?, ?, ?)');
    if (old?.single_tax_enabled && old.single_tax_rate > 0) {
      add.run('single', FIRST_MONTH, old.single_tax_rate);
    }
    if (old?.military_tax_enabled && old.military_tax_rate > 0) {
      add.run('military', FIRST_MONTH, old.military_tax_rate);
    }
    if (old?.esv_type === 'fixed' && old.esv_fixed > 0 && old.esv_since) {
      add.run('esv', old.esv_since.slice(0, 7), old.esv_fixed);
    }
    db.pragma(`user_version = ${TAX_RATES_VERSION}`);
  })();
}

function getTaxRates() {
  return db.prepare('SELECT tax, month, value FROM tax_rates ORDER BY tax, month').all();
}

/** A tax switched off stays off, so whatever was planned after that month goes too. */
function setTaxRate(tax, month, value) {
  if (value === 0) {
    db.prepare('DELETE FROM tax_rates WHERE tax = ? AND month > ?').run(tax, month);
  }
  db.prepare('INSERT OR REPLACE INTO tax_rates (tax, month, value) VALUES (?, ?, ?)').run(
    tax,
    month,
    value,
  );
  dropRepeatedRates(tax);
}

function deleteTaxRate(tax, month) {
  db.prepare('DELETE FROM tax_rates WHERE tax = ? AND month = ?').run(tax, month);
  dropRepeatedRates(tax);
}

/** A row that changes nothing is not a change. */
function dropRepeatedRates(tax) {
  const drop = db.prepare('DELETE FROM tax_rates WHERE tax = ? AND month = ?');
  let previous = 0;
  for (const { month, value } of getTaxRates().filter((rate) => rate.tax === tax)) {
    if (value === previous) drop.run(tax, month);
    previous = value;
  }
}

const parseTaxPayment = (row) =>
  row && { ...row, paid: JSON.parse(row.paid), calculated: JSON.parse(row.calculated) };

const TAX_PAYMENT = `
  SELECT quarter, paid, calculated, note, strftime('%Y-%m-%dT%H:%M:%SZ', created_at) AS created_at
  FROM tax_payments
`;

function getTaxPayments() {
  return db.prepare(`${TAX_PAYMENT} ORDER BY quarter`).all().map(parseTaxPayment);
}

function getTaxPayment(quarter) {
  return parseTaxPayment(db.prepare(`${TAX_PAYMENT} WHERE quarter = ?`).get(quarter)) ?? null;
}

function saveTaxPayment(quarter, { paid, calculated, note }) {
  db.prepare(
    `
    INSERT INTO tax_payments (quarter, paid, calculated, note) VALUES (?, ?, ?, ?)
    ON CONFLICT (quarter) DO UPDATE SET
      paid = excluded.paid, calculated = excluded.calculated, note = excluded.note
  `,
  ).run(quarter, JSON.stringify(paid), JSON.stringify(calculated), note);
}

function deleteTaxPayment(quarter) {
  db.prepare('DELETE FROM tax_payments WHERE quarter = ?').run(quarter);
}

/** before/after are getTaxPayment() rows; null for a mark that was not there or is gone. */
function recordTaxChange(quarter, action, before, after) {
  const state = (payment) => payment && JSON.stringify({ paid: payment.paid, note: payment.note });
  db.prepare('INSERT INTO tax_changes (quarter, action, before, after) VALUES (?, ?, ?, ?)').run(
    quarter,
    action,
    state(before),
    state(after),
  );
}

/** Newest first. */
function getTaxChanges() {
  return db
    .prepare(
      `
    SELECT id, quarter, action, before, after,
      strftime('%Y-%m-%dT%H:%M:%SZ', created_at) AS created_at
    FROM tax_changes ORDER BY id DESC
  `,
    )
    .all()
    .map((row) => ({
      ...row,
      before: row.before && JSON.parse(row.before),
      after: row.after && JSON.parse(row.after),
    }));
}

// # FINANCIAL STATS
//
// Two views of the same money, and they legitimately differ inside a period:
//  - CASH     — what was paid (payment_bundles by paid_at). This is the tax base:
//               a ФОП declares income on the date the money arrives, so a month
//               paid upfront in June belongs to Q2 even if the lessons are in Q3.
//  - EARNED   — what was worked off (lessons by datetime). Shows real load.
// cash = earned + change in what is still open (see getBalanceTotals).

/** A lesson counts as earned once it is completed, paid and has a price. */
const IS_INCOME = (t = '') => `${t}is_completed = 1 AND ${t}is_paid = 1 AND ${t}price IS NOT NULL`;

/** Payment date, falling back to the row's creation for pre-paid_at bundles. */
const PAID_AT = (t = '') => `datetime(COALESCE(${t}paid_at, ${t}created_at))`;

/** A payment feeds the percentage tax base unless its student was exempt when it came in. */
const IS_TAXABLE = (t = '') => `COALESCE(${t}is_tax_exempt, 0) = 0`;

function getCashStats(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT
      COALESCE(SUM(CASE WHEN is_excluded = 0 THEN total_price END), 0) AS total,
      COALESCE(SUM(CASE WHEN is_excluded = 0 AND ${IS_TAXABLE()} THEN total_price END), 0)
        AS taxable,
      COALESCE(SUM(CASE WHEN is_excluded = 0 THEN lessons_count END), 0) AS lessons,
      COALESCE(SUM(CASE WHEN is_excluded = 0 AND lessons_count = 0 THEN total_price END), 0)
        AS corrections,
      COALESCE(SUM(CASE WHEN is_excluded = 1 THEN total_price END), 0) AS excluded
    FROM payment_bundles
    WHERE ${PAID_AT()} >= datetime(?) AND ${PAID_AT()} < datetime(?)
  `,
    )
    .get(startDate, endDate);
}

/** The base of the percentage taxes by the local month the money arrived in. */
function getTaxableByMonth(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT strftime('%Y-%m', COALESCE(paid_at, created_at), 'localtime') AS month,
      SUM(total_price) AS taxable
    FROM payment_bundles
    WHERE is_excluded = 0 AND ${IS_TAXABLE()}
      AND ${PAID_AT()} >= datetime(?) AND ${PAID_AT()} < datetime(?)
    GROUP BY month ORDER BY month
  `,
    )
    .all(startDate, endDate);
}

function getCashByDay(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT
      DATE(COALESCE(paid_at, created_at), 'localtime') AS day,
      SUM(total_price)                    AS total,
      SUM(lessons_count)                  AS count
    FROM payment_bundles
    WHERE is_excluded = 0 AND ${PAID_AT()} >= datetime(?) AND ${PAID_AT()} < datetime(?)
    GROUP BY day
    HAVING SUM(total_price) <> 0 OR SUM(lessons_count) <> 0
    ORDER BY day ASC
  `,
    )
    .all(startDate, endDate);
}

function getCashByStudent(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT
      COALESCE(s.id, CASE WHEN b.lessons_count = 0 THEN -2 ELSE -1 END) AS student_key,
      COALESCE(s.name, CASE WHEN b.lessons_count = 0 THEN 'Коригування доходу'
        ELSE 'Видалений учень' END)                   AS student_name,
      SUM(b.total_price)                              AS total,
      SUM(b.lessons_count)                            AS count
    FROM payment_bundles b
    LEFT JOIN students s ON s.id = b.student_id
    WHERE b.is_excluded = 0
      AND ${PAID_AT('b.')} >= datetime(?) AND ${PAID_AT('b.')} < datetime(?)
    GROUP BY student_key
    HAVING SUM(b.total_price) <> 0 OR SUM(b.lessons_count) <> 0
    ORDER BY total DESC
  `,
    )
    .all(startDate, endDate)
    .map(({ student_key, ...row }) => ({ student_id: student_key, ...row }));
}

/**
 * The two sides of what is still open at a moment in time:
 *  - advance — money received for lessons that have not been given yet. Counted
 *    per payment and never below zero, so one student's debt cannot eat another
 *    student's advance.
 *  - debt    — lessons already given and not paid for, at the price of their date.
 * Refunds do not appear here: a refund closes slots on the payment it cancels
 * (amount_cancelled), so the money it took back is already out of the advance.
 * @param {string} asOf - ISO moment (exclusive)
 * @returns {{advance: number, debt: number}} kopiyky
 */
function getBalanceTotals(asOf) {
  const { advance } = db
    .prepare(
      `
    SELECT COALESCE(SUM(MAX(0, b.total_price - b.amount_cancelled - COALESCE(w.worked, 0))), 0)
             AS advance
    FROM payment_bundles b
    LEFT JOIN (
      SELECT payment_bundle_id, SUM(price) AS worked FROM lessons
      WHERE payment_bundle_id IS NOT NULL AND price IS NOT NULL AND datetime < ?
      GROUP BY payment_bundle_id
    ) w ON w.payment_bundle_id = b.id
    WHERE b.lessons_count > 0 AND ${PAID_AT('b.')} < datetime(?)
  `,
    )
    .get(asOf, asOf);

  const { debt } = db
    .prepare(
      `
    SELECT COALESCE(SUM(price), 0) AS debt FROM lessons
    WHERE is_completed = 1 AND is_paid = 0 AND price IS NOT NULL AND datetime < ?
  `,
    )
    .get(asOf);

  return { advance, debt };
}

function getEarningsStats(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT
      COALESCE(SUM(CASE WHEN is_paid = 1 THEN price END), 0) AS total,
      COUNT(CASE WHEN price IS NOT NULL THEN 1 END)          AS lessons_with_price,
      COUNT(CASE WHEN ${IS_INCOME()} THEN 1 END)             AS lessons_paid,
      COUNT(*)                                               AS lessons_total
    FROM lessons
    WHERE is_completed = 1 AND is_trial = 0 AND datetime >= ? AND datetime < ?
  `,
    )
    .get(startDate, endDate);
}

function getEarningsByDay(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT DATE(datetime, 'localtime') AS day, SUM(price) AS total, COUNT(*) AS count
    FROM lessons
    WHERE ${IS_INCOME()} AND datetime >= ? AND datetime < ?
    GROUP BY day
    ORDER BY day ASC
  `,
    )
    .all(startDate, endDate);
}

function getEarningsByStudent(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT
      COALESCE(s.id, -1)                           AS student_id,
      COALESCE(s.name, l.student_name_cache, '?')  AS student_name,
      SUM(l.price)                                 AS total,
      COUNT(*)                                     AS count
    FROM lessons l
    LEFT JOIN students s ON s.id = l.student_id
    WHERE ${IS_INCOME('l.')} AND l.datetime >= ? AND l.datetime < ?
    GROUP BY COALESCE(s.id, -1)
    ORDER BY total DESC
  `,
    )
    .all(startDate, endDate);
}

// # LESSONS

function getLessons(startDate, endDate) {
  const lessons = db
    .prepare(
      `
    SELECT
      l.*,
      COALESCE(s.name, l.student_name_cache, 'Видалений учень') AS student_name,
      COALESCE(s.balance, 0) AS balance,
      (SELECT lp.price FROM lesson_prices lp
       WHERE lp.student_id = l.student_id
       ORDER BY lp.valid_from DESC, lp.id DESC LIMIT 1) AS student_current_price
    FROM lessons l
    LEFT JOIN students s ON s.id = l.student_id
    WHERE l.datetime >= ? AND l.datetime < ?
    ORDER BY l.datetime
  `,
    )
    .all(startDate, endDate);

  const expected = new Map();
  for (const lesson of lessons) {
    if (lesson.is_completed || lesson.is_trial || !lesson.student_id) continue;
    if (!expected.has(lesson.student_id)) {
      expected.set(lesson.student_id, getExpectedPrices(lesson.student_id));
    }
    lesson.expected_price = expected.get(lesson.student_id).get(lesson.id)?.price ?? null;
  }
  return lessons;
}

/**
 * What the scheduled lessons of a student will cost: they take the open slots in
 * the order they are held, the oldest payment first, then go at today's price. The
 * balance an older version wrote by hand has no payment but covers lessons as well.
 * @returns {Map<number, {price: number|null, bundleId: number|null, isHandPaid?: boolean}>}
 *   by lesson id
 */
function getExpectedPrices(studentId) {
  const lessons = db
    .prepare(
      `
    SELECT id FROM lessons WHERE student_id = ? AND is_completed = 0 AND is_trial = 0
    ORDER BY datetime ASC, id ASC
  `,
    )
    .all(studentId);
  const slots = [];
  const bundles = db
    .prepare(
      `
    SELECT * FROM payment_bundles WHERE student_id = ? AND ${FREE_SLOTS}
    ORDER BY COALESCE(paid_at, created_at) ASC, id ASC
  `,
    )
    .all(studentId);
  for (const bundle of bundles) {
    let left = freeAmount(bundle);
    let open = bundle.lessons_count - bundle.lessons_cancelled - bundle.lessons_used;
    for (; open > 0 && slots.length < lessons.length; open--) {
      const price = Math.floor(left / open);
      slots.push({ price, bundleId: bundle.id });
      left -= price;
    }
  }
  const price = getStudentCurrentPrice(studentId)?.price ?? null;
  const { balance } = getStudentById(studentId);
  return new Map(
    lessons.map(({ id }, i) => [
      id,
      slots[i] ?? { price, bundleId: null, isHandPaid: i < balance },
    ]),
  );
}

/**
 * Where the price of a lesson comes from.
 * @returns {{price: number|null, state: 'trial'|'paid'|'handPaid'|'debt'|'reserved'|'ahead',
 *   payment: object|null, priceSince: string|null}|null} payment is the one the lesson took
 *   or will take its slot from; priceSince is when the price list entry came into effect
 */
function getPriceDetails(lessonId) {
  const lesson = getLessonById(lessonId);
  if (!lesson) return null;
  if (lesson.is_trial) return { price: 0, state: 'trial', payment: null, priceSince: null };

  const held = !!lesson.is_completed;
  const { price, bundleId, isHandPaid } = held
    ? { price: lesson.price, bundleId: lesson.payment_bundle_id, isHandPaid: !!lesson.is_paid }
    : (getExpectedPrices(lesson.student_id).get(lessonId) ?? { price: null, bundleId: null });

  if (bundleId !== null) {
    const payment = getPaymentDetails(bundleId, held ? lessonId : null);
    return { price, state: held ? 'paid' : 'reserved', payment, priceSince: null };
  }
  const record = held
    ? getStudentPriceRecordAt(lesson.student_id, lesson.datetime)
    : getStudentCurrentPrice(lesson.student_id);
  const from = record?.price === price ? new Date(`${record.valid_from.replace(' ', 'T')}Z`) : null;
  // The first price also covers the lessons from before it was set
  const covers = from && (!held || from <= new Date(lesson.datetime));
  return {
    price,
    state: isHandPaid ? 'handPaid' : held ? 'debt' : 'ahead',
    payment: null,
    priceSince: covers ? from.toISOString() : null,
  };
}

function getPaymentDetails(bundleId, lessonId) {
  const bundle = getBundle(bundleId);
  const lessons = db
    .prepare('SELECT id FROM lessons WHERE payment_bundle_id = ? ORDER BY datetime ASC, id ASC')
    .all(bundleId);
  const payment = bundle.history_id === null ? null : getPayment(bundle.history_id);
  const place = lessons.findIndex(({ id }) => id === lessonId);
  return {
    paidAt: new Date(`${(bundle.paid_at ?? bundle.created_at).replace(' ', 'T')}Z`).toISOString(),
    lessons: bundle.lessons_count,
    amount: bundle.total_price,
    regularPrice: bundle.regular_price ?? getStudentPriceAt(bundle.student_id, bundle.created_at),
    lessonNumber: place === -1 ? null : place + 1,
    lessonsLeft: bundle.lessons_count - bundle.lessons_cancelled - bundle.lessons_used,
    lessonsRefunded: bundle.lessons_cancelled,
    // Debts at an old price and new lessons are paid at once but kept apart
    partOf: payment && payment.bundles.length > 1 ? payment.amount : null,
    isTaxExempt: !!bundle.is_tax_exempt,
    isExcluded: !!bundle.is_excluded,
    isEdited: !!payment?.is_edited,
    note: payment?.note ?? null,
  };
}

/**
 * A trial lesson has no student of its own: it keeps the typed name, stays free
 * and never touches a balance or a payment bundle.
 */
function addLesson(studentId, datetime, isCompleted, isTrial = false, trialName = null) {
  if (isTrial) studentId = null;

  // Get student name for cache
  const student = studentId
    ? db.prepare('SELECT name, balance FROM students WHERE id = ?').get(studentId)
    : null;
  const studentNameCache = isTrial ? (trialName || '').trim() || null : (student?.name ?? null);

  // Whether a completed lesson is paid is decided here, by the slot it takes.
  const {
    price,
    bundleId,
    isPaid: paid,
  } = isCompleted && studentId
    ? settleCompletedLesson(studentId, datetime, student ? student.balance : 0)
    : { price: null, bundleId: null, isPaid: false };

  const result = db
    .prepare(
      `
    INSERT INTO lessons
      (student_id, student_name_cache, datetime, is_paid, is_completed, is_trial, price, payment_bundle_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      studentId,
      studentNameCache,
      datetime,
      paid ? 1 : 0,
      isCompleted ? 1 : 0,
      isTrial ? 1 : 0,
      price,
      bundleId,
    );

  if (isCompleted && studentId) {
    updateStudentBalance(studentId, -1);
  }

  return { id: result.lastInsertRowid };
}

function updateLesson(lessonId, updates) {
  const current = db
    .prepare(
      `
    SELECT l.*, s.balance FROM lessons l
    LEFT JOIN students s ON l.student_id = s.id
    WHERE l.id = ?
  `,
    )
    .get(lessonId);

  if (!current) return;

  const fields = [];
  const values = [];

  if (updates.is_completed !== undefined) {
    const completed = !!updates.is_completed;
    fields.push('is_completed = ?');
    values.push(completed ? 1 : 0);

    // Marked completed: snapshot the price and settle the payment. is_paid is not
    // taken from the caller — it follows the prepayment slot the lesson takes.
    if (completed && !current.is_completed && current.student_id) {
      if (current.price === null) {
        const settled = settleCompletedLesson(
          current.student_id,
          updates.datetime ?? current.datetime,
          current.balance,
        );
        fields.push('price = ?', 'payment_bundle_id = ?', 'is_paid = ?');
        values.push(settled.price, settled.bundleId, settled.isPaid ? 1 : 0);
      }
      updateStudentBalance(current.student_id, -1);
    }

    // Back to a scheduled lesson: the money it took goes back to the payment,
    // and the freed slot straight to the oldest lesson still waiting for one.
    if (!completed && current.is_completed) {
      // It would lose its price, and nobody is left to take it again
      if (!current.student_id && !current.is_trial) throw new Rejection(REASON.studentDeleted);
      if (current.payment_bundle_id) {
        db.prepare('UPDATE lessons SET payment_bundle_id = NULL WHERE id = ?').run(lessonId);
        returnLessonToBundle(current.payment_bundle_id);
        markOldestUnpaidLessonsAsPaid(current.student_id, 1);
      }
      fields.push('price = NULL', 'payment_bundle_id = NULL', 'is_paid = 0');
      if (current.student_id) updateStudentBalance(current.student_id, 1);
    }
  }

  // A trial lesson has no student of its own: its name lives on the lesson.
  if (updates.student_name_cache !== undefined) {
    fields.push('student_name_cache = ?');
    values.push(updates.student_name_cache);
  }

  if (updates.datetime !== undefined) {
    if (!current.previous_datetime) {
      fields.push('previous_datetime = ?');
      values.push(current.datetime);
    }
    fields.push('datetime = ?');
    values.push(updates.datetime);

    // A debt costs what a lesson cost on its date, so it follows the date
    const staysHeld = current.is_completed && (updates.is_completed ?? 1);
    if (staysHeld && !current.is_paid && current.student_id) {
      const price = getStudentPriceAt(current.student_id, updates.datetime);
      if (price !== null) {
        fields.push('price = ?');
        values.push(price);
      }
    }
  }

  if (fields.length === 0) return;
  values.push(lessonId);
  db.prepare(`UPDATE lessons SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

function toggleLessonPayment(lessonId, paidAt = null) {
  const lesson = db
    .prepare(
      `
    SELECT l.*, s.balance FROM lessons l
    LEFT JOIN students s ON l.student_id = s.id WHERE l.id = ?
  `,
    )
    .get(lessonId);
  if (!lesson || !lesson.is_completed) throw new Error('Lesson not found or not completed');
  if (lesson.is_trial) throw new Error('Trial lesson is free');
  // Paying twice would move the balance with no money behind it
  if (lesson.is_paid) throw new Rejection(REASON.alreadyPaid);

  // Money arrives, now or at paidAt when it is recorded after the fact, so it
  // needs its own row in the cash ledger. The lesson is attached to it right
  // away — it is exactly what that payment bought. When the student is already
  // deleted the row simply has no owner, like every other payment that outlived
  // its student.
  let price = lesson.price;
  let bundleId = lesson.payment_bundle_id;
  const paid = [];
  if (!bundleId) {
    price ??= getStudentPriceAt(lesson.student_id, lesson.datetime);
    if (price === null) throw new Rejection(REASON.noPrice);
    bundleId = createPaymentBundle(lesson.student_id, 1, price, { paidAt, regularPrice: price });
    db.prepare('UPDATE payment_bundles SET lessons_used = 1 WHERE id = ?').run(bundleId);
    paid.push(bundleId);
  }

  db.prepare('UPDATE lessons SET is_paid = 1, price = ?, payment_bundle_id = ? WHERE id = ?').run(
    price,
    bundleId,
    lessonId,
  );
  // One lesson less owed, whatever the balance was
  if (lesson.student_id) updateStudentBalance(lesson.student_id, 1);
  return {
    studentId: lesson.student_id,
    studentName: lesson.student_name_cache,
    price,
    bundleIds: paid,
  };
}

function deleteLesson(lessonId) {
  const lesson = db.prepare('SELECT * FROM lessons WHERE id = ?').get(lessonId);
  if (!lesson) return;

  db.prepare('DELETE FROM lessons WHERE id = ?').run(lessonId);

  if (lesson.is_completed) {
    // Restore balance
    if (lesson.student_id) updateStudentBalance(lesson.student_id, 1);
    // Return the lesson to its payment bundle, and hand the freed slot straight
    // to the oldest lesson still waiting for one
    if (lesson.payment_bundle_id && !lesson.student_id) {
      // Nobody is left to use the slot: it is closed and the money stays as income
      db.prepare(
        `
        UPDATE payment_bundles SET lessons_used = lessons_used - 1,
          lessons_cancelled = lessons_cancelled + 1, amount_cancelled = amount_cancelled + ?
        WHERE id = ?
      `,
      ).run(lesson.price, lesson.payment_bundle_id);
    } else if (lesson.payment_bundle_id) {
      returnLessonToBundle(lesson.payment_bundle_id);
      markOldestUnpaidLessonsAsPaid(lesson.student_id, 1);
    }
  }

  // Record deleted slot to prevent auto-recreation
  if (lesson.student_id) {
    db.prepare(
      `INSERT OR IGNORE INTO deleted_lesson_slots (student_id, datetime) VALUES (?, ?)`,
    ).run(lesson.student_id, lesson.datetime);
  }
}

function cleanupExpiredDeletedSlots() {
  const threshold = new Date(Date.now() - LESSON_DURATION_MINUTES * 60 * 1000).toISOString();
  return db.prepare('DELETE FROM deleted_lesson_slots WHERE datetime < ?').run(threshold).changes;
}

// # AUTO SYNC

function syncCompletedLessons() {
  cleanupExpiredDeletedSlots();

  const threshold = new Date(Date.now() - LESSON_DURATION_MINUTES * 60 * 1000).toISOString();
  const trialThreshold = new Date(
    Date.now() - TRIAL_LESSON_DURATION_MINUTES * 60 * 1000,
  ).toISOString();

  const sync = db.transaction(() => {
    const lessons = db
      .prepare(
        `
      SELECT l.id, l.student_id, l.datetime, l.price, l.is_trial, s.balance
      FROM lessons l
      LEFT JOIN students s ON l.student_id = s.id
      WHERE l.is_completed = 0
        AND ((l.is_trial = 0 AND l.student_id IS NOT NULL AND l.datetime < ?)
          OR (l.is_trial = 1 AND l.datetime < ?))
      ORDER BY l.datetime ASC
    `,
      )
      .all(threshold, trialThreshold);

    if (lessons.length === 0) return 0;

    const studentBalances = {};
    const balanceUpdates = {};

    const completeStmt = db.prepare(
      'UPDATE lessons SET is_completed = 1, is_paid = ? WHERE id = ?',
    );
    const priceStmt = db.prepare(
      'UPDATE lessons SET price = ?, payment_bundle_id = ? WHERE id = ?',
    );

    // Each lesson takes a slot from the oldest prepayment, and that slot is what
    // makes it paid. Lessons that already carry a price keep it, so they do not
    // consume a second slot.
    for (const { id, student_id, datetime, price: existing, is_trial, balance } of lessons) {
      // A trial lesson is free: it just ends, without a price or a balance move.
      if (is_trial) {
        completeStmt.run(0, id);
        continue;
      }

      if (studentBalances[student_id] === undefined) studentBalances[student_id] = balance ?? 0;

      if (existing === null) {
        const settled = settleCompletedLesson(student_id, datetime, studentBalances[student_id]);
        priceStmt.run(settled.price, settled.bundleId, id);
        completeStmt.run(settled.isPaid ? 1 : 0, id);
      } else {
        completeStmt.run(studentBalances[student_id] > 0 ? 1 : 0, id);
      }

      studentBalances[student_id]--;
      balanceUpdates[student_id] = (balanceUpdates[student_id] || 0) - 1;
    }

    const balStmt = db.prepare('UPDATE students SET balance = balance + ? WHERE id = ?');
    for (const [sid, amt] of Object.entries(balanceUpdates)) {
      balStmt.run(amt, parseInt(sid));
    }

    return lessons.length;
  });

  return sync();
}

// # SCHEDULES

function getSchedules(studentId) {
  return db
    .prepare(
      `
    SELECT * FROM schedules WHERE student_id = ?
    ORDER BY is_active DESC, day_of_week, time
  `,
    )
    .all(studentId);
}

/**
 * Active weekly slots per student. This is the planned load, so income
 * projections use it instead of looking back at lessons already given.
 */
function getWeeklyScheduleCounts() {
  return db
    .prepare(
      `
    SELECT student_id, COUNT(*) AS per_week
    FROM schedules WHERE is_active = 1
    GROUP BY student_id
  `,
    )
    .all();
}

function addSchedule(studentId, dayOfWeek, time) {
  const existing = db
    .prepare(
      `
    SELECT id, is_active FROM schedules WHERE student_id = ? AND day_of_week = ? AND time = ?
  `,
    )
    .get(studentId, dayOfWeek, time);

  if (existing) {
    if (!existing.is_active) {
      db.prepare('UPDATE schedules SET is_active = 1 WHERE id = ?').run(existing.id);
      return { id: existing.id };
    }
    throw new Error('Schedule with same day and time already exists');
  }

  const result = db
    .prepare(
      `
    INSERT INTO schedules (student_id, day_of_week, time, is_active) VALUES (?, ?, ?, 1)
  `,
    )
    .run(studentId, dayOfWeek, time);
  return { id: result.lastInsertRowid };
}

function deleteSchedule(scheduleId) {
  db.prepare('DELETE FROM schedules WHERE id = ?').run(scheduleId);
}

function toggleScheduleActive(scheduleId) {
  db.prepare('UPDATE schedules SET is_active = NOT is_active WHERE id = ?').run(scheduleId);
}

// # AUTO CREATE LESSONS

function autoCreateLessons(studentId) {
  const schedules = getSchedules(studentId).filter((s) => s.is_active);
  if (!schedules.length) return 0;

  const now = new Date();
  const startOfWeek = new Date(now);
  const dow = startOfWeek.getDay();
  startOfWeek.setDate(startOfWeek.getDate() - (dow === 0 ? 6 : dow - 1));
  startOfWeek.setHours(0, 0, 0, 0);

  const endDate = new Date(startOfWeek);
  endDate.setDate(endDate.getDate() + 14);
  endDate.setHours(23, 59, 59, 999);

  const student = db.prepare('SELECT name FROM students WHERE id = ?').get(studentId);
  const studentName = student ? student.name : null;

  let created = 0;
  const possibleLessons = [];

  for (let week = 0; week < 2; week++) {
    for (const sched of schedules) {
      const d = new Date(startOfWeek);
      d.setDate(d.getDate() + sched.day_of_week + week * 7);
      const [h, m] = sched.time.split(':');
      d.setHours(parseInt(h), parseInt(m), 0, 0);
      if (d <= now || d > endDate) continue;
      possibleLessons.push(d.toISOString());
    }
  }

  possibleLessons.sort();

  for (const iso of possibleLessons) {
    const exists = db
      .prepare(
        `
      SELECT id FROM lessons WHERE student_id = ? AND (datetime = ? OR previous_datetime = ?)
    `,
      )
      .get(studentId, iso, iso);
    if (exists) continue;

    const deleted = db
      .prepare(
        `
      SELECT id FROM deleted_lesson_slots WHERE student_id = ? AND datetime = ?
    `,
      )
      .get(studentId, iso);
    if (deleted) continue;

    db.prepare(
      `
      INSERT INTO lessons (student_id, student_name_cache, datetime, is_paid, is_completed)
      VALUES (?, ?, ?, 0, 0)
    `,
    ).run(studentId, studentName, iso);
    created++;
  }

  return created;
}

function autoCreateLessonsForAllStudents() {
  const students = db.prepare('SELECT id FROM students').all();
  let total = 0;
  for (const s of students) total += autoCreateLessons(s.id);
  return total;
}

// # INTENT LOG
//
// What the sync layer (main/sync/intents.js) reads before it applies an intent,
// and how it remembers the ones it decided on. Nothing here moves money.

function getStudentById(studentId) {
  return db.prepare('SELECT * FROM students WHERE id = ?').get(studentId) ?? null;
}

function getLessonById(lessonId) {
  return db.prepare('SELECT * FROM lessons WHERE id = ?').get(lessonId) ?? null;
}

/**
 * A lesson whose time overlaps the given one, because the tutor gives one lesson
 * at a time: a regular lesson lasts LESSON_DURATION_MINUTES, a trial one
 * TRIAL_LESSON_DURATION_MINUTES, and two lessons clash when their intervals
 * intersect. datetime is a UTC ISO string; both sides are compared as seconds
 * since the epoch.
 */
function findOverlappingLesson(datetime, isTrial = false, exceptLessonId = null) {
  const start = Date.parse(datetime) / 1000;
  const end = start + (isTrial ? TRIAL_LESSON_DURATION_MINUTES : LESSON_DURATION_MINUTES) * 60;
  return (
    db
      .prepare(
        `
    SELECT id FROM lessons
    WHERE (? IS NULL OR id <> ?)
      AND CAST(strftime('%s', datetime) AS INTEGER) < ?
      AND CAST(strftime('%s', datetime) AS INTEGER)
        + CASE WHEN is_trial = 1 THEN ? ELSE ? END * 60 > ?
    ORDER BY datetime ASC LIMIT 1
  `,
      )
      .get(
        exceptLessonId,
        exceptLessonId,
        end,
        TRIAL_LESSON_DURATION_MINUTES,
        LESSON_DURATION_MINUTES,
        start,
      ) ?? null
  );
}

function getAppliedIntent(id) {
  const row = db
    .prepare('SELECT status, result, reason, summary, applied_at FROM applied_intents WHERE id = ?')
    .get(id);
  if (!row) return null;
  return {
    status: row.status,
    result: row.result === null ? null : JSON.parse(row.result),
    reason: row.reason,
    summary: row.summary,
    appliedAt: row.applied_at,
  };
}

function recordAppliedIntent(intent, status, result = null, reason = null, summary = null) {
  db.prepare(
    `
    INSERT INTO applied_intents
      (id, type, source, payload, created_at, status, result, reason, summary)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    intent.id,
    intent.type,
    intent.source ?? null,
    JSON.stringify(intent.payload),
    intent.createdAt,
    status,
    result === null ? null : JSON.stringify(result),
    reason,
    summary,
  );
}

/**
 * The intents decided on most recently first (rowid is the order they were
 * decided in), for the history window; applied_at is UTC without a zone.
 */
function listAppliedIntents(limit) {
  return db
    .prepare(
      `
    SELECT id, type, source, status, reason, summary, payload, result, created_at, applied_at
    FROM applied_intents
    ORDER BY rowid DESC
    LIMIT ?
  `,
    )
    .all(limit)
    .map((row) => ({
      id: row.id,
      type: row.type,
      source: row.source,
      status: row.status,
      reason: row.reason,
      summary: row.summary,
      payload: row.payload === null ? null : JSON.parse(row.payload),
      result: row.result === null ? null : JSON.parse(row.result),
      createdAt: row.created_at,
      appliedAt: new Date(row.applied_at.replace(' ', 'T') + 'Z').toISOString(),
    }));
}

// SETTINGS

const SETTINGS = {
  defaultPrice: { key: 'default_price', fallback: null },
  defaultBalance: { key: 'default_balance', fallback: 0 },
  workFrom: { key: 'work_from', fallback: 9 },
  workTo: { key: 'work_to', fallback: 21 },
};

function getSettings() {
  const stored = new Map(
    db
      .prepare('SELECT key, value FROM settings')
      .all()
      .map(({ key, value }) => [key, value]),
  );
  return Object.fromEntries(
    Object.entries(SETTINGS).map(([name, { key, fallback }]) => [
      name,
      stored.get(key) ?? fallback,
    ]),
  );
}

/** null brings a setting back to its default. */
function saveSettings(changes) {
  const remove = db.prepare('DELETE FROM settings WHERE key = ?');
  const store = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  for (const [name, { key }] of Object.entries(SETTINGS)) {
    if (changes[name] === undefined) continue;
    if (changes[name] === null) remove.run(key);
    else store.run(key, changes[name]);
  }
}

// # SYNC STATE

function getSyncState(key) {
  return db.prepare('SELECT value FROM sync_state WHERE key = ?').get(key)?.value ?? null;
}

function listSyncState() {
  return db.prepare('SELECT key, value FROM sync_state').all();
}

/** null removes the key. */
function setSyncState(key, value) {
  if (value == null) {
    db.prepare('DELETE FROM sync_state WHERE key = ?').run(key);
    return;
  }
  db.prepare(
    `
    INSERT INTO sync_state (key, value) VALUES (?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value
  `,
  ).run(key, String(value));
}

// # EXPORTS

module.exports = {
  initDatabase,
  databasePath,
  connection,
  close,
  // Students
  getStudents,
  addStudent,
  updateStudentBalance,
  setStudentTaxExempt,
  updateStudentName,
  markOldestUnpaidLessonsAsPaid,
  deleteStudent,
  // Lesson prices
  setStudentPrice,
  getStudentCurrentPrice,
  getStudentPriceHistory,
  deleteStudentPrice,
  // Payment bundles
  quotePayment,
  createPaymentBundle,
  attachLessons,
  cancelPrepaidLessons,
  getStudentAdvance,
  countHandPrepaidLessons,
  // Balance history
  recordBalanceChange,
  getBalanceHistory,
  getPayment,
  setPaymentAmount,
  setCorrectionAmount,
  setPaymentDetails,
  deletePayment,
  deleteRefund,
  recordPaymentChange,
  getPaymentChanges,
  // Discounts
  getDiscounts,
  getGlobalDiscounts,
  addDiscount,
  getDiscount,
  hasDiscount,
  setDiscountTemplate,
  deleteDiscount,
  toggleDiscountActive,
  findApplicableDiscount,
  // Tax
  getTaxRates,
  setTaxRate,
  deleteTaxRate,
  getTaxPayments,
  getTaxPayment,
  saveTaxPayment,
  deleteTaxPayment,
  recordTaxChange,
  getTaxChanges,
  getTaxableByMonth,
  // Financial stats
  getEarningsStats,
  getEarningsByDay,
  getEarningsByStudent,
  getCashStats,
  getCashByDay,
  getCashByStudent,
  getBalanceTotals,
  // Lessons
  getLessons,
  getPriceDetails,
  addLesson,
  updateLesson,
  toggleLessonPayment,
  deleteLesson,
  syncCompletedLessons,
  // Schedules
  getSchedules,
  getWeeklyScheduleCounts,
  addSchedule,
  deleteSchedule,
  toggleScheduleActive,
  autoCreateLessons,
  autoCreateLessonsForAllStudents,
  // Intent log
  getStudentById,
  getLessonById,
  findOverlappingLesson,
  getAppliedIntent,
  recordAppliedIntent,
  listAppliedIntents,
  // Sync state
  getSettings,
  saveSettings,
  getSyncState,
  listSyncState,
  setSyncState,
};
