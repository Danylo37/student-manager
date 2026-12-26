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

// # STUDENTS

function getStudents() {
  return db
    .prepare(
      `
    SELECT
      s.*,
      COUNT(CASE WHEN l.is_completed = 1 THEN 1 END) AS completed_lessons_count,
      (SELECT lp.price FROM lesson_prices lp
       WHERE lp.student_id = s.id ORDER BY lp.valid_from DESC LIMIT 1) AS current_price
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
    ORDER BY valid_from DESC LIMIT 1
  `,
      )
      .get(studentId) || null
  );
}

function getStudentPriceAt(studentId, datetime) {
  const row = db
    .prepare(
      `
    SELECT price FROM lesson_prices
    WHERE student_id = ? AND valid_from <= ?
    ORDER BY valid_from DESC LIMIT 1
  `,
    )
    .get(studentId, datetime);
  return row ? row.price : null;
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
 * Create a payment bundle when teacher records a payment.
 * Called automatically from updateBalance / payForLessons.
 *
 * Bundles are the cash ledger, so every payment has to end up here: taxes are
 * calculated on money received, not on lessons given.
 *
 * @param {number} studentId
 * @param {number} count     - lessons purchased; negative for a refund
 * @param {number|null} totalPriceKopiyky - if null, computed from current price
 * @param {string|null} paidAt - when the money arrived (default: now)
 * @param {number|null} isTaxExempt - the flag to store; null snapshots the student's
 * @returns {{id: number, total: number}|null} the bundle, or null if no price info
 */
function createPaymentBundle(
  studentId,
  count,
  totalPriceKopiyky = null,
  paidAt = null,
  isTaxExempt = null,
) {
  if (count === 0) return null;

  const lessons = Math.abs(count);
  let total = totalPriceKopiyky;

  if (total === null) {
    // Try applicable discount first
    const discount = findApplicableDiscount(studentId, lessons);
    if (discount) {
      total = discount.total_price;
    } else {
      // Fall back to current price × count
      const priceRecord = getStudentCurrentPrice(studentId);
      if (priceRecord) {
        total = priceRecord.price * lessons;
      }
    }
  }

  if (total === null) return null; // no price info → no bundle

  // A refund is stored as a negative bundle: it lowers the cash of its period
  // and is never consumed by a lesson.
  const sign = count < 0 ? -1 : 1;

  // Snapshot the student's tax exemption: the tax base of a period is settled when
  // the money arrives, so flipping the flag later must not rewrite it. A refund
  // is handed the flag of the payment it undoes instead, so it lands in the
  // same base.
  const student = db.prepare('SELECT is_tax_exempt FROM students WHERE id = ?').get(studentId);
  const exempt = isTaxExempt ?? (student && student.is_tax_exempt ? 1 : 0);

  const result = db
    .prepare(
      `
    INSERT INTO payment_bundles (student_id, total_price, lessons_count, is_tax_exempt, paid_at)
    VALUES (?, ?, ?, ?, COALESCE(?, datetime('now')))
  `,
    )
    .run(studentId, sign * Math.abs(total), sign * lessons, exempt, paidAt);

  logger.info('Payment bundle created', {
    studentId,
    count,
    total: sign * Math.abs(total),
    bundleId: result.lastInsertRowid,
  });
  return { id: result.lastInsertRowid, total: sign * Math.abs(total) };
}

/** Slots of a bundle that nobody has worked off or cancelled yet. */
const FREE_SLOTS = 'lessons_count > 0 AND lessons_used < lessons_count - lessons_cancelled';

/**
 * Price of one slot of a bundle, by its index.
 * Integer arithmetic distributes total_price exactly:
 *   - each lesson gets floor(total / count)
 *   - the last one gets the remainder so the slots sum up to total exactly
 */
function slotPrice(bundle, index) {
  const base = Math.floor(bundle.total_price / bundle.lessons_count);
  return index === bundle.lessons_count - 1 ? bundle.total_price - base * index : base;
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

  const price = slotPrice(bundle, bundle.lessons_used);

  db.prepare('UPDATE payment_bundles SET lessons_used = lessons_used + 1 WHERE id = ?').run(
    bundle.id,
  );

  return { price, bundleId: bundle.id };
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
    for (let i = bundle.lessons_used; i < bundle.lessons_count - bundle.lessons_cancelled; i++) {
      lessons++;
      amount += slotPrice(bundle, i);
    }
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
 * @returns {{lessons: number, amount: number, refunds: Array<{isTaxExempt: number,
 *   lessons: number, amount: number}>}} what was actually taken back; the amount
 *   is what those slots were paid for, which is what a refund gives back, and
 *   refunds splits it by the tax flag of the payments it came from
 */
function cancelPrepaidLessons(studentId, count, { detachLessons = true, asOf = null } = {}) {
  if (!studentId || count <= 0) return { lessons: 0, amount: 0, refunds: [] };

  let amount = 0;
  // Per tax flag of the payment a slot came from: a refund row has to sit in the
  // same tax base as the money it undoes.
  const byFlag = new Map();

  const cancelSlot = (bundle) => {
    const index = bundle.lessons_count - bundle.lessons_cancelled - 1;
    const price = slotPrice(bundle, index);
    amount += price;
    const flag = bundle.is_tax_exempt ? 1 : 0;
    const group = byFlag.get(flag) ?? { isTaxExempt: flag, lessons: 0, amount: 0 };
    group.lessons += 1;
    group.amount += price;
    byFlag.set(flag, group);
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

  const bundleById = db.prepare('SELECT * FROM payment_bundles WHERE id = ?');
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
    cancelSlot(bundleById.get(lesson.payment_bundle_id));
    left--;
  }

  const cancelled = count - left;
  if (cancelled > 0) logger.info('Prepaid lessons cancelled', { studentId, cancelled, amount });
  return { lessons: cancelled, amount, refunds: [...byFlag.values()] };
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
 * IPC layer: the -1 per completed lesson is bookkeeping, not something the
 * teacher did, and would flood the history.
 * @param {number|null} studentId - null once the student is deleted
 * @param {number} lessons  - signed (+N paid for, -N removed)
 * @param {number|null} amountKopiyky - what it was worth, null if no price is known
 * @param {string|null} studentName - the name to show when the student is gone
 */
function recordBalanceChange(studentId, lessons, amountKopiyky = null, studentName = null) {
  if (!lessons) return;

  const student = studentId
    ? db.prepare('SELECT name FROM students WHERE id = ?').get(studentId)
    : null;

  db.prepare(
    `
    INSERT INTO balance_history (student_id, student_name_cache, lessons, amount)
    VALUES (?, ?, ?, ?)
  `,
  ).run(studentId ?? null, student ? student.name : studentName, lessons, amountKopiyky ?? null);
}

/**
 * Balance changes inside a period, newest first.
 * created_at is stored as UTC without a timezone marker, so both the comparison
 * and the returned value are normalised to make it unambiguous.
 */
function getBalanceHistory(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT
      h.id,
      h.student_id,
      COALESCE(s.name, h.student_name_cache, 'Видалений учень') AS student_name,
      h.lessons,
      h.amount,
      strftime('%Y-%m-%dT%H:%M:%SZ', h.created_at)             AS created_at
    FROM balance_history h
    LEFT JOIN students s ON s.id = h.student_id
    WHERE datetime(h.created_at) >= datetime(?) AND datetime(h.created_at) < datetime(?)
    ORDER BY h.created_at DESC, h.id DESC
  `,
    )
    .all(startDate, endDate);
}

// # DISCOUNTS  (total_price in kopiyky)

function getDiscounts(studentId) {
  return db
    .prepare(
      `
    SELECT * FROM discounts
    WHERE student_id = ? OR student_id IS NULL
    ORDER BY CASE WHEN student_id IS NULL THEN 1 ELSE 0 END ASC, lessons_count ASC
  `,
    )
    .all(studentId);
}

function getGlobalDiscounts() {
  return db
    .prepare(`SELECT * FROM discounts WHERE student_id IS NULL ORDER BY lessons_count ASC`)
    .all();
}

function addDiscount(studentId, lessonsCount, totalPriceKopiyky, description) {
  const result = db
    .prepare(
      `
    INSERT INTO discounts (student_id, lessons_count, total_price, description)
    VALUES (?, ?, ?, ?)
  `,
    )
    .run(studentId ?? null, lessonsCount, totalPriceKopiyky, description ?? null);
  return { id: result.lastInsertRowid };
}

function deleteDiscount(discountId) {
  db.prepare('DELETE FROM discounts WHERE id = ?').run(discountId);
}

function toggleDiscountActive(discountId) {
  db.prepare('UPDATE discounts SET is_active = NOT is_active WHERE id = ?').run(discountId);
}

function findApplicableDiscount(studentId, count) {
  return (
    db
      .prepare(
        `
    SELECT * FROM discounts
    WHERE (student_id = ? OR student_id IS NULL) AND is_active = 1 AND lessons_count = ?
    ORDER BY CASE WHEN student_id IS NULL THEN 1 ELSE 0 END ASC LIMIT 1
  `,
      )
      .get(studentId, count) || null
  );
}

// # TAX SETTINGS

function getTaxSettings() {
  db.prepare('INSERT OR IGNORE INTO tax_settings (id) VALUES (1)').run();
  return db.prepare('SELECT * FROM tax_settings WHERE id = 1').get();
}

function saveTaxSettings(s) {
  db.prepare(
    `
    UPDATE tax_settings SET
      esv_type             = ?,
      esv_fixed            = ?,
      esv_since            = CASE WHEN ? = 'fixed' THEN COALESCE(?, date('now')) ELSE NULL END,
      single_tax_enabled   = ?,
      single_tax_rate      = ?,
      military_tax_enabled = ?,
      military_tax_rate    = ?,
      updated_at           = datetime('now')
    WHERE id = 1
  `,
  ).run(
    s.esv_type,
    s.esv_fixed,
    s.esv_type,
    s.esv_since ?? null,
    s.single_tax_enabled ? 1 : 0,
    s.single_tax_rate,
    s.military_tax_enabled ? 1 : 0,
    s.military_tax_rate,
  );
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
      COALESCE(SUM(total_price), 0)   AS total,
      COALESCE(SUM(CASE WHEN ${IS_TAXABLE()} THEN total_price END), 0) AS taxable,
      COALESCE(SUM(lessons_count), 0) AS lessons,
      COUNT(*)                        AS payments
    FROM payment_bundles
    WHERE ${PAID_AT()} >= datetime(?) AND ${PAID_AT()} < datetime(?)
  `,
    )
    .get(startDate, endDate);
}

function getCashByDay(startDate, endDate) {
  return db
    .prepare(
      `
    SELECT
      DATE(COALESCE(paid_at, created_at)) AS day,
      SUM(total_price)                    AS total,
      SUM(lessons_count)                  AS count
    FROM payment_bundles
    WHERE ${PAID_AT()} >= datetime(?) AND ${PAID_AT()} < datetime(?)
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
      COALESCE(s.id, -1)                              AS student_id,
      COALESCE(s.name, 'Видалений учень')             AS student_name,
      SUM(b.total_price)                              AS total,
      SUM(b.lessons_count)                            AS count
    FROM payment_bundles b
    LEFT JOIN students s ON s.id = b.student_id
    WHERE ${PAID_AT('b.')} >= datetime(?) AND ${PAID_AT('b.')} < datetime(?)
    GROUP BY COALESCE(s.id, -1)
    HAVING SUM(b.total_price) <> 0 OR SUM(b.lessons_count) <> 0
    ORDER BY total DESC
  `,
    )
    .all(startDate, endDate);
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
    SELECT DATE(datetime) AS day, SUM(price) AS total, COUNT(*) AS count
    FROM lessons
    WHERE ${IS_INCOME()} AND datetime >= ? AND datetime < ?
    GROUP BY DATE(datetime)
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
  return db
    .prepare(
      `
    SELECT
      l.*,
      COALESCE(s.name, l.student_name_cache, 'Видалений учень') AS student_name,
      COALESCE(s.balance, 0) AS balance,
      (SELECT lp.price FROM lesson_prices lp
       WHERE lp.student_id = l.student_id
       ORDER BY lp.valid_from DESC LIMIT 1) AS student_current_price
    FROM lessons l
    LEFT JOIN students s ON s.id = l.student_id
    WHERE l.datetime >= ? AND l.datetime < ?
    ORDER BY l.datetime
  `,
    )
    .all(startDate, endDate);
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
          current.datetime,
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
      if (current.payment_bundle_id) {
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
  if (!bundleId) {
    if (price === null && lesson.student_id) {
      price = getStudentPriceAt(lesson.student_id, lesson.datetime);
    }
    const bundle = createPaymentBundle(lesson.student_id, 1, price, paidAt);
    if (!bundle) throw new Rejection(REASON.noPrice);
    bundleId = bundle.id;
    price = bundle.total;
    db.prepare('UPDATE payment_bundles SET lessons_used = 1 WHERE id = ?').run(bundleId);
  }

  db.prepare('UPDATE lessons SET is_paid = 1, price = ?, payment_bundle_id = ? WHERE id = ?').run(
    price,
    bundleId,
    lessonId,
  );
  // One lesson less owed, whatever the balance was
  if (lesson.student_id) updateStudentBalance(lesson.student_id, 1);
  return { studentId: lesson.student_id, studentName: lesson.student_name_cache, price };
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
    if (lesson.payment_bundle_id) {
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
  createPaymentBundle,
  cancelPrepaidLessons,
  getStudentAdvance,
  countHandPrepaidLessons,
  // Balance history
  recordBalanceChange,
  getBalanceHistory,
  // Discounts
  getDiscounts,
  getGlobalDiscounts,
  addDiscount,
  deleteDiscount,
  toggleDiscountActive,
  findApplicableDiscount,
  // Tax
  getTaxSettings,
  saveTaxSettings,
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
  getSyncState,
  listSyncState,
  setSyncState,
};
