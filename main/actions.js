const db = require('./database');
const { LESSON_DURATION_MINUTES, TRIAL_LESSON_DURATION_MINUTES } = require('./constants');
const { Rejection, REASON } = require('./rejection');

// Every mutation the app makes goes through here, whether it comes from the
// desktop UI or from a command recorded elsewhere. Each action repeats, step
// for step, the sequence its IPC handler used to run inline, inside a single
// transaction, so a caller cannot run a shorter sequence or leave half of one
// behind. database.js still owns every SQL statement; this file only orders
// the calls.

let conn = null;

/** The connection initDatabase() returned; every action runs inside its transaction. */
function init(connection) {
  conn = connection;
}

/** Run fn inside one transaction; nested calls become savepoints. */
function transaction(fn) {
  return conn.transaction(fn)();
}

const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** A moment written as a UTC ISO string, the only form the app stores. */
function isUtcIso(value) {
  return typeof value === 'string' && UTC_ISO.test(value) && !Number.isNaN(Date.parse(value));
}

function isLessonOver(datetime, isTrial) {
  const minutes = isTrial ? TRIAL_LESSON_DURATION_MINUTES : LESSON_DURATION_MINUTES;
  return Date.parse(datetime) + minutes * 60_000 < Date.now();
}

/**
 * When the money actually arrived, for a payment recorded after the fact: an
 * intent carries its own createdAt, the desktop passes null and the money is
 * dated when it is entered. paid_at is ordered as text next to rows stamped by
 * datetime('now'), so the ISO string is rewritten to that same format; the
 * moment itself is unchanged.
 */
function toLedgerTime(paidAt) {
  if (paidAt == null) return null;
  if (!isUtcIso(paidAt)) throw new Error(`paidAt must be a UTC ISO string, got ${paidAt}`);
  return new Date(paidAt).toISOString().slice(0, 19).replace('T', ' ');
}

// # STUDENTS

/**
 * A new student, with the lessons they have already paid for recorded as the
 * payment they are: money received on paidAt, or the day the student appeared,
 * priced like any other payment (a package when the count matches one, else
 * price × lessons), so it lands in the cash and the tax base of that day.
 * isExcluded keeps it out of both, for money received before the app was used.
 * The tax flag and the package are written first: the payment snapshots the one
 * and is priced by the other.
 * @param {number} balance - lessons already paid for, never negative
 * @param {{isTaxExempt?: boolean, discount?: {lessonsCount: number,
 *   totalPriceKopiyky: number}|null, paidAt?: string|null, isExcluded?: boolean}} [options]
 */
function addStudent(name, balance, priceKopiyky = null, options = {}) {
  const { isTaxExempt = false, discounts = [], paidAt = null, isExcluded = false } = options;
  if (!Number.isInteger(balance) || balance < 0) {
    throw new Error(`starting balance must be a whole number of lessons, got ${balance}`);
  }
  return transaction(() => {
    const { id } = db.addStudent(name, priceKopiyky ?? null, isTaxExempt);
    for (const discount of discounts) addDiscount(id, discount);
    if (balance > 0) {
      // Money with no price behind it cannot be put in the ledger: the student is
      // refused as a whole rather than created with a balance nobody paid for.
      if (priceKopiyky == null) throw new Rejection(REASON.noPrice);
      payForLessons(id, balance, null, paidAt, isExcluded);
    }
    return { id, name, balance };
  });
}

/**
 * Parting with a student. What they paid ahead is either handed back — a refund
 * like any other, recorded before the row goes so it can still name them — or
 * kept as the income of its period. One transaction, so a deletion that fails
 * leaves no refund behind.
 */
function deleteStudent(studentId, refundAdvance = false) {
  return transaction(() => {
    const open = db.getStudentAdvance(studentId).lessons;
    if (refundAdvance && open > 0) adjustBalance(studentId, -open, null);
    db.deleteStudent(studentId);
  });
}

// DISCOUNTS

/**
 * A package of a student, or with no student a discount for everybody (a template
 * when isTemplate). It costs totalPriceKopiyky, or percent less than the lessons would.
 * A total for everybody makes sense for one price only, so it names that price.
 */
function addDiscount(studentId, discount) {
  const { lessonsCount, totalPriceKopiyky = null, percent = null } = discount;
  const { description = null, isTemplate = false, forPriceKopiyky = null } = discount;
  const isPriced =
    percent === null
      ? Number.isInteger(totalPriceKopiyky) && totalPriceKopiyky >= 0
      : totalPriceKopiyky === null && Number.isInteger(percent) && percent > 0 && percent < 100;
  const needsPrice = studentId === null && percent === null;
  const isPriceRight = needsPrice
    ? Number.isInteger(forPriceKopiyky) && forPriceKopiyky > 0
    : forPriceKopiyky === null;
  if (!Number.isInteger(lessonsCount) || lessonsCount < 2 || !isPriced || !isPriceRight) {
    throw new Error(`malformed discount: ${JSON.stringify(discount)}`);
  }
  return transaction(() => {
    if (!isTemplate && db.hasDiscount(studentId, lessonsCount, forPriceKopiyky)) {
      throw new Rejection(REASON.sameDiscount);
    }
    return db.addDiscount(studentId, lessonsCount, totalPriceKopiyky, description, {
      percent,
      isTemplate,
      forPriceKopiyky,
    });
  });
}

/** Pause a package, or bring it back. */
function toggleDiscount(discountId) {
  transaction(() => {
    const discount = db.getDiscount(discountId);
    const { student_id: studentId, lessons_count: count, for_price: forPrice } = discount;
    if (!discount.is_active && db.hasDiscount(studentId, count, forPrice)) {
      throw new Rejection(REASON.sameDiscount);
    }
    db.toggleDiscountActive(discountId);
  });
}

/** Give a template to everybody, or make one of a discount for everybody. */
function setDiscountTemplate(discountId, isTemplate) {
  transaction(() => {
    const discount = db.getDiscount(discountId);
    if (!discount || discount.student_id !== null) {
      throw new Error(`not a common discount: ${discountId}`);
    }
    if (!isTemplate && db.hasDiscount(null, discount.lessons_count, discount.for_price)) {
      throw new Rejection(REASON.sameDiscount);
    }
    db.setDiscountTemplate(discountId, isTemplate);
  });
}

// # BALANCE

/**
 * Explicit payment for N lessons, with a known total when a discount applies,
 * otherwise priced by db.quotePayment: a package, or old debts at the price of
 * their date and the rest at the current one.
 * @returns {{lessons: number, amount: number}} the lessons paid for and what they cost
 */
function payForLessons(
  studentId,
  lessons,
  totalPriceKopiyky = null,
  paidAt = null,
  isExcluded = false,
) {
  return transaction(() => {
    // Money with no price behind it cannot be put in the ledger, so it is refused
    // outright rather than marked paid on the quiet.
    const quote = db.quotePayment(studentId, lessons, totalPriceKopiyky);
    if (!quote) throw new Rejection(REASON.noPrice);
    const bundleIds = quote.parts.map((part) => {
      const bundleId = db.createPaymentBundle(studentId, part.lessons, part.total, {
        paidAt: toLedgerTime(paidAt),
        isExcluded,
        regularPrice: part.regularPrice,
      });
      db.attachLessons(bundleId, part.lessonIds);
      return bundleId;
    });
    db.updateStudentBalance(studentId, lessons);
    db.recordBalanceChange(studentId, lessons, quote.total, bundleIds);
    return { lessons, amount: quote.total };
  });
}

/**
 * Lessons added to or taken off a balance by hand. Both directions hit the
 * cash ledger: a negative change is money given back or a payment entered by
 * mistake, and either way the period must show it, in the tax base of the payment
 * it undoes (one refund row per payment touched).
 *
 * Taking lessons off gives back what the ledger holds, open slots first and
 * then lessons already worked off, newest payment first; what those slots cost
 * is exactly the money going back, the price list of today has nothing to do
 * with it. A balance an older version wrote by hand has no money behind it and
 * gives the rest while it lasts. Whatever is left over is not applied: a lesson
 * nobody paid for cannot be taken back, so the balance moves by what actually
 * happened and the caller learns that number.
 * @returns {{lessons: number, amount: number}} lessons added or taken off, and
 *   the money that moved with them
 */
function adjustBalance(studentId, lessons, paidAt = null) {
  if (lessons > 0) return payForLessons(studentId, lessons, null, paidAt);

  return transaction(() => {
    const requested = -lessons;
    const hand = db.countHandPrepaidLessons(studentId);
    const refunded = db.cancelPrepaidLessons(studentId, requested);
    const removed = refunded.lessons + Math.min(requested - refunded.lessons, hand);
    if (removed === 0) throw new Rejection(REASON.nothingToRefund);

    db.updateStudentBalance(studentId, -removed);
    const bundleIds = refunded.refunds.map(({ lessons: count, amount, ...origin }) =>
      db.createPaymentBundle(studentId, -count, -amount, {
        ...origin,
        paidAt: toLedgerTime(paidAt),
      }),
    );
    const amount = refunded.lessons > 0 ? -refunded.amount : null;
    db.recordBalanceChange(studentId, -removed, amount, bundleIds);
    return { lessons: removed, amount: refunded.amount };
  });
}

// CHANGES TO PAYMENTS
//
// Every one of them leaves a line in payment_changes with what it was before.

function getPayment(historyId) {
  const payment = db.getPayment(historyId);
  if (!payment) throw new Rejection(REASON.paymentNotFound);
  if (payment.bundles.length === 0) throw new Rejection(REASON.noMoney);
  return payment;
}

function assertNotFuture(paidAt) {
  if (Date.parse(paidAt) > Date.now()) throw new Rejection(REASON.futureDate);
}

const cleanNote = (note) => note?.trim() || null;

/**
 * A payment as it should have been recorded. Changing the amount changes what
 * the lessons paid from it cost.
 * @param {{amount?: number, paidAt?: string, isTaxExempt?: boolean, isExcluded?: boolean,
 *   note?: string|null}} changes - only what is given is changed
 */
function editPayment(historyId, changes) {
  return transaction(() => {
    const before = getPayment(historyId);
    const { amount, paidAt } = changes;
    if (amount !== undefined && amount !== before.amount) {
      if (!Number.isInteger(amount)) throw new Error(`malformed amount: ${amount}`);
      if (before.lessons < 0) throw new Rejection(REASON.refundAmount);
      if (before.lessons === 0) {
        if (amount === 0) throw new Rejection(REASON.zeroCorrection);
        db.setCorrectionAmount(historyId, amount);
      } else {
        if (amount < 0) throw new Error(`malformed amount: ${amount}`);
        db.setPaymentAmount(before.bundles, amount);
      }
    }
    if (paidAt !== undefined) assertNotFuture(paidAt);
    // A refund sits in the same tax base as the payment it undoes
    const flags =
      before.lessons < 0
        ? {}
        : { isTaxExempt: changes.isTaxExempt, isExcluded: changes.isExcluded };
    db.setPaymentDetails(historyId, {
      ...flags,
      paidAt: paidAt === undefined ? undefined : toLedgerTime(paidAt),
      note: changes.note === undefined ? undefined : cleanNote(changes.note),
    });
    const after = db.getPayment(historyId);
    const changed = ['amount', 'paid_at', 'is_tax_exempt', 'is_excluded', 'note'].some(
      (key) => before[key] !== after[key],
    );
    if (changed) db.recordPaymentChange('edit', before, after);
  });
}

function deletePayment(historyId) {
  return transaction(() => {
    const payment = getPayment(historyId);
    if (payment.lessons < 0) db.deleteRefund(payment);
    else db.deletePayment(payment);
    if (payment.student_id !== null && payment.lessons !== 0) {
      db.updateStudentBalance(payment.student_id, -payment.lessons);
      // A slot that is open again goes to the oldest lesson still waiting for one
      db.markOldestUnpaidLessonsAsPaid(payment.student_id, Infinity);
    }
    db.recordPaymentChange('delete', payment, null);
  });
}

/** Income or a loss with no student and no lessons behind it, signed. */
function addCorrection({ amount, paidAt, isTaxExempt = false, note = null }) {
  if (!Number.isInteger(amount)) throw new Error(`malformed amount: ${amount}`);
  if (amount === 0) throw new Rejection(REASON.zeroCorrection);
  assertNotFuture(paidAt);
  return transaction(() => {
    const bundleId = db.createPaymentBundle(null, 0, amount, {
      paidAt: toLedgerTime(paidAt),
      isTaxExempt: isTaxExempt ? 1 : 0,
    });
    const historyId = db.recordBalanceChange(null, 0, amount, [bundleId], {
      studentName: 'Коригування доходу',
      note: cleanNote(note),
    });
    db.recordPaymentChange('add', null, db.getPayment(historyId));
    return { id: historyId };
  });
}

// TAXES

const TAXES = ['single', 'military', 'esv'];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const QUARTER = /^\d{4}-Q[1-4]$/;

const isTaxAmounts = (amounts) =>
  TAXES.every((tax) => Number.isInteger(amounts?.[tax]) && amounts[tax] >= 0);

/** @param {number} value - percent, or kopiyky a month for ЄСВ; 0 switches the tax off */
function setTaxRate(tax, month, value) {
  const inRange = tax === 'esv' ? Number.isInteger(value) : value <= 100;
  if (!TAXES.includes(tax) || !MONTH.test(month) || !(value >= 0) || !inRange) {
    throw new Error(`malformed tax rate: ${tax} ${month} ${value}`);
  }
  transaction(() => db.setTaxRate(tax, month, value));
}

function deleteTaxRate(tax, month) {
  transaction(() => db.deleteTaxRate(tax, month));
}

/** Mark a quarter as paid, or correct what it was marked with. */
function saveTaxPayment(quarter, { paid, calculated, note = null }) {
  if (!QUARTER.test(quarter) || !isTaxAmounts(paid) || !isTaxAmounts(calculated)) {
    throw new Error(`malformed tax payment: ${quarter}`);
  }
  transaction(() => {
    const before = db.getTaxPayment(quarter);
    db.saveTaxPayment(quarter, { paid, calculated, note: cleanNote(note) });
    const after = db.getTaxPayment(quarter);
    const same =
      before && before.note === after.note && TAXES.every((t) => before.paid[t] === after.paid[t]);
    if (!same) db.recordTaxChange(quarter, before ? 'edit' : 'add', before, after);
  });
}

function deleteTaxPayment(quarter) {
  transaction(() => {
    const before = db.getTaxPayment(quarter);
    if (!before) return;
    db.deleteTaxPayment(quarter);
    db.recordTaxChange(quarter, 'delete', before, null);
  });
}

// # LESSONS

function addLesson(studentId, datetime, isCompleted, isTrial, studentName) {
  return transaction(() => db.addLesson(studentId, datetime, isCompleted, isTrial, studentName));
}

function updateLesson(lessonId, updates) {
  return transaction(() => db.updateLesson(lessonId, updates));
}

/**
 * A new time for a lesson, held or not. A held one whose new time is not over
 * yet goes back to scheduled, and the slot it took goes back to its payment.
 */
function moveLesson(lessonId, datetime) {
  return transaction(() => {
    const lesson = db.getLessonById(lessonId);
    const updates = { datetime };
    if (lesson.is_completed && !isLessonOver(datetime, lesson.is_trial)) updates.is_completed = 0;
    return db.updateLesson(lessonId, updates);
  });
}

function deleteLesson(lessonId) {
  return transaction(() => db.deleteLesson(lessonId));
}

/**
 * Paying for a single lesson after the fact: a payment like any other.
 * @returns {{lessons: number, amount: number}} the one lesson and its price
 */
function toggleLessonPayment(lessonId, paidAt = null) {
  return transaction(() => {
    const { studentId, studentName, price, bundleIds } = db.toggleLessonPayment(
      lessonId,
      toLedgerTime(paidAt),
    );
    db.recordBalanceChange(studentId, 1, price, bundleIds, { studentName });
    return { lessons: 1, amount: price };
  });
}

const isCount = (value) => Number.isInteger(value) && value >= 0;

/** Only the given settings change; null brings one back to its default. */
function saveSettings(changes) {
  return transaction(() => {
    db.saveSettings(changes);
    const saved = db.getSettings();
    const { defaultPrice, defaultBalance, workFrom, workTo } = saved;
    if (
      !(defaultPrice === null || isCount(defaultPrice)) ||
      !isCount(defaultBalance) ||
      !(isCount(workFrom) && Number.isInteger(workTo) && workFrom < workTo && workTo <= 24)
    ) {
      throw new Error(`malformed settings: ${JSON.stringify(changes)}`);
    }
    return saved;
  });
}

module.exports = {
  init,
  transaction,
  isUtcIso,
  isLessonOver,
  addStudent,
  deleteStudent,
  addDiscount,
  setDiscountTemplate,
  toggleDiscount,
  payForLessons,
  adjustBalance,
  editPayment,
  deletePayment,
  addCorrection,
  setTaxRate,
  deleteTaxRate,
  saveTaxPayment,
  deleteTaxPayment,
  addLesson,
  updateLesson,
  moveLesson,
  deleteLesson,
  toggleLessonPayment,
  saveSettings,
};
