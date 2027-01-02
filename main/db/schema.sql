-- # STUDENTS
-- is_tax_exempt: payments from this student stay out of the percentage tax base.
CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  balance INTEGER DEFAULT 0,
  is_tax_exempt INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- PAYMENT BUNDLES
-- The cash ledger: one row per payment received (+N lessons).
-- Tracks how many lessons from this payment have been consumed.
-- total_price in KOPIYKY (1 hryvnia = 100 kopiyky).
-- paid_at is when the money was actually received — taxes are calculated on it,
-- because a ФОП declares income by payment date, not by lesson date.
-- A refund is a row with negative lessons_count and total_price; it is never
-- consumed by lessons and simply reduces the cash of its period.
-- is_tax_exempt snapshots the student's flag when the payment is recorded, so the
-- tax base of a past period never changes and survives the student's deletion.
-- lessons_cancelled/amount_cancelled are the slots a refund took back: the money
-- of this row never changes (it is the tax base of its period), the refund lives
-- in its own negative row, and what is left to work off is
-- total_price - amount_cancelled minus the lessons already taken from it.
-- history_id is the balance_history row this money is shown as; one row can stand
-- for several bundles (old debts at their own prices next to new lessons).
-- refund_of is the payment a negative row gave back money from.
-- regular_price is what one lesson cost without a package when it was paid for.
-- is_excluded: money that is not income here, e.g. paid before the app was used.
-- A correction of the income is a row with lessons_count = 0 and no student.
CREATE TABLE IF NOT EXISTS payment_bundles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER,
  total_price INTEGER NOT NULL, -- kopiyky
  lessons_count INTEGER NOT NULL,
  lessons_used INTEGER DEFAULT 0,
  lessons_cancelled INTEGER DEFAULT 0,
  amount_cancelled INTEGER DEFAULT 0, -- kopiyky
  is_tax_exempt INTEGER DEFAULT 0,
  is_excluded INTEGER DEFAULT 0,
  history_id INTEGER,
  refund_of INTEGER,
  regular_price INTEGER, -- kopiyky
  paid_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE SET NULL
);

-- BALANCE HISTORY
-- One row per balance change made by the teacher (payment or manual correction).
-- lessons is signed (+N paid, -N removed, 0 a correction of the income);
-- amount in KOPIYKY, NULL when no price was known.
CREATE TABLE IF NOT EXISTS balance_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER,
  student_name_cache TEXT,
  lessons INTEGER NOT NULL,
  amount INTEGER, -- kopiyky
  note TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE SET NULL
);

-- PAYMENT CHANGES
-- What was done to a payment after it was recorded. before/after are JSON
-- {amount, paidAt, isTaxExempt, isExcluded, note}; the row outlives the payment.
-- action: 'add' (a correction) | 'edit' | 'delete'
CREATE TABLE IF NOT EXISTS payment_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  history_id INTEGER NOT NULL,
  student_name TEXT,
  lessons INTEGER NOT NULL,
  action TEXT NOT NULL,
  before TEXT,
  after TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- LESSONS
-- student_id is nullable so completed lessons survive student deletion.
-- student_name_cache preserves the name after deletion.
-- price in KOPIYKY.
-- payment_bundle_id links to the bundle that paid for this lesson.
-- is_trial: a 30-minute free lesson with no student of its own — it keeps the
-- name in student_name_cache and never touches balances, bundles or income.
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER,
  student_name_cache TEXT,
  datetime TEXT NOT NULL,
  previous_datetime TEXT,
  is_completed BOOLEAN DEFAULT 0,
  is_paid BOOLEAN DEFAULT 0,
  is_trial BOOLEAN DEFAULT 0,
  price INTEGER DEFAULT NULL, -- kopiyky
  payment_bundle_id INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE SET NULL,
  FOREIGN KEY (payment_bundle_id) REFERENCES payment_bundles (id) ON DELETE SET NULL
);

-- # SCHEDULES
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  day_of_week INTEGER NOT NULL,
  time TEXT NOT NULL,
  is_active BOOLEAN DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
);

-- # DELETED LESSON SLOTS
CREATE TABLE IF NOT EXISTS deleted_lesson_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  datetime TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
);

-- LESSON PRICES
-- price in KOPIYKY.
CREATE TABLE IF NOT EXISTS lesson_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  price INTEGER NOT NULL, -- kopiyky
  valid_from DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
);

-- DISCOUNTS
-- total_price in KOPIYKY; with a percent the price follows the student's own
-- and total_price is 0.
-- student_id = NULL means a discount for everybody, or with is_template one that
-- does nothing until it is copied to a student. One with for_price is only for the
-- students who pay that much (KOPIYKY) per lesson.
CREATE TABLE IF NOT EXISTS discounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER,
  lessons_count INTEGER NOT NULL,
  total_price INTEGER NOT NULL, -- kopiyky
  percent INTEGER,
  is_template INTEGER DEFAULT 0,
  for_price INTEGER,
  description TEXT,
  is_active BOOLEAN DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
);

-- SETTINGS
-- default_price (kopiyky) and default_balance (lessons) of a new student,
-- work_from and work_to (hours). A missing row means the default.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

-- TAX SETTINGS (single row)
-- Written by the versions before tax_rates and only read once, to seed it.
CREATE TABLE IF NOT EXISTS tax_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  esv_type TEXT DEFAULT 'none',
  esv_fixed INTEGER DEFAULT 0, -- kopiyky/month
  esv_since TEXT,
  single_tax_enabled INTEGER DEFAULT 0,
  single_tax_rate REAL DEFAULT 5.0,
  military_tax_enabled INTEGER DEFAULT 0,
  military_tax_rate REAL DEFAULT 1.0,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

INSERT
OR IGNORE INTO tax_settings (id)
VALUES
  (1);

-- TAX RATES
-- What a tax costs from a month on, until the next row of the same tax. A month
-- before the first row costs nothing, 0 means the tax is switched off.
-- tax: 'single' (percent) | 'military' (percent) | 'esv' (kopiyky a month)
-- month: YYYY-MM, or 0000-01 for a rate that has always been there
CREATE TABLE IF NOT EXISTS tax_rates (
  tax TEXT NOT NULL,
  month TEXT NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (tax, month)
);

-- TAX PAYMENTS
-- A quarter marked as paid keeps the amounts it was paid with, whatever happens
-- to the rates or the income later. paid and calculated are JSON {single,
-- military, esv} in kopiyky; calculated is what the app counted at that moment,
-- so a later change of the quarter can be noticed.
-- quarter: YYYY-Q1 .. YYYY-Q4
CREATE TABLE IF NOT EXISTS tax_payments (
  quarter TEXT PRIMARY KEY,
  paid TEXT NOT NULL,
  calculated TEXT NOT NULL,
  note TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- before/after are JSON {paid, note}
-- action: 'add' | 'edit' | 'delete'
CREATE TABLE IF NOT EXISTS tax_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quarter TEXT NOT NULL,
  action TEXT NOT NULL,
  before TEXT,
  after TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- APPLIED INTENTS
-- One row per intent id ever decided on (see main/sync/intents.js): a mutation
-- recorded outside the desktop and applied here once. A repeat of the same id
-- is answered from this table and never touches the ledger.
-- status: 'applied' | 'rejected'; result and payload are JSON; created_at is the
-- intent's own UTC ISO timestamp, applied_at is when it reached this database.
-- summary is the one-line Ukrainian description written when the intent was
-- decided on, with the names as they were then; the history window lists it.
CREATE TABLE IF NOT EXISTS applied_intents (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  source TEXT,
  payload TEXT,
  created_at TEXT NOT NULL,
  applied_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  status TEXT NOT NULL,
  result TEXT,
  reason TEXT,
  summary TEXT
);

-- SYNC STATE
-- Key-value settings and counters of the cloud sync (main/sync/client.js):
-- worker_url, device_secret (safeStorage ciphertext, base64), snapshot_revision,
-- snapshot_hash, last_sync_at.
CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- # INDEXES
CREATE INDEX IF NOT EXISTS idx_lessons_datetime ON lessons (datetime);

CREATE INDEX IF NOT EXISTS idx_lessons_student ON lessons (student_id);

CREATE INDEX IF NOT EXISTS idx_schedules_student ON schedules (student_id);

CREATE INDEX IF NOT EXISTS idx_deleted_slots_student ON deleted_lesson_slots (student_id, datetime);

CREATE INDEX IF NOT EXISTS idx_lesson_prices_student ON lesson_prices (student_id, valid_from);

CREATE INDEX IF NOT EXISTS idx_discounts_student ON discounts (student_id);

CREATE INDEX IF NOT EXISTS idx_bundles_student ON payment_bundles (student_id, created_at);

CREATE INDEX IF NOT EXISTS idx_bundles_paid_at ON payment_bundles (paid_at);

CREATE INDEX IF NOT EXISTS idx_balance_history_created ON balance_history (created_at);
