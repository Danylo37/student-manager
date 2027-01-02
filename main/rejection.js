/**
 * A request the ledger refuses on purpose, with a reason written for the person
 * who made it. IPC hands it to the renderer as "Rejection: <reason>", an intent
 * records it as a rejected outcome; anything else that is thrown is a failure.
 */
class Rejection extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Rejection';
  }
}

const REASON = {
  noPrice: 'Вкажіть ціну уроку, щоб записати оплату',
  nothingToRefund: 'Немає оплачених уроків, які можна зняти',
  alreadyPaid: 'Урок уже оплачено',
  studentDeleted: 'Учня видалено, проведений урок уже не можна запланувати знову',
  paymentNotFound: 'Оплату не знайдено, можливо її вже видалено',
  noMoney: 'За цим записом немає грошей у касі, змінювати нічого',
  futureDate: 'Дата оплати не може бути в майбутньому',
  refundAmount: 'Сума повернення дорівнює ціні знятих уроків, її не можна змінити',
  fullyRefunded: 'Оплату повністю повернено, її суму змінити не можна',
  lessThanRefunded: (kopiyky) =>
    `Сума не може бути меншою за вже повернену: ${(kopiyky / 100).toFixed(2).replace('.', ',')} ₴`,
  hasRefund: 'Частину цієї оплати вже повернено: спочатку видаліть повернення',
  oldRefund: 'Це повернення записала старіша версія, видалити його не можна. Додайте коригування',
  sameDiscount: 'Знижка на таку кількість уроків уже є',
  zeroCorrection: 'Сума коригування не може бути нульовою',
};

module.exports = { Rejection, REASON };
