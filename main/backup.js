const { createHash } = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { addDays, addMonths, addSeconds, format, startOfDay } = require('date-fns');
const { app, dialog } = require('electron');
const actions = require('./actions');
const db = require('./database');
const logger = require('./logger');
const { Rejection } = require('./rejection');
const sync = require('./sync/client');

// Copies of the database. Local ones are made once a day, before a new version
// of the app touches the schema and before a restore. The owner can also have
// one sent to their chat with the bot on a schedule; a copy that leaves the
// computer carries no cloud secret.

const KEEP_PER_KIND = 14;
const TICK_MS = 60 * 60 * 1000;
const FIRST_TICK_MS = 15_000;
const LOCAL_NAME =
  /^students-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:-before-(update|restore))?\.db$/;

const KEY = {
  version: 'app_version',
  frequency: 'backup_frequency',
  sentAt: 'backup_sent_at',
  sentHash: 'backup_sent_hash',
};

const NEXT_SEND = {
  daily: (last) => addDays(last, 1),
  weekly: (last) => addDays(last, 7),
  monthly: (last) => addMonths(last, 1),
  quarterly: (last) => addMonths(last, 3),
};

const directory = () => path.join(app.getPath('userData'), 'backups');

const remove = (file) => fs.rmSync(file, { force: true });

/** A consistent copy of an open database; the name appears only once it is whole. */
function writeCopy(connection, file) {
  const partial = `${file}.tmp`;
  remove(partial);
  connection.prepare('VACUUM INTO ?').run(partial);
  fs.renameSync(partial, file);
}

/** A second one within the same second must not replace the first. */
function localName(kind) {
  const suffix = kind === 'daily' ? '' : `-before-${kind}`;
  for (let at = new Date(); ; at = addSeconds(at, 1)) {
    const name = `students-${format(at, 'yyyy-MM-dd_HH-mm-ss')}${suffix}.db`;
    if (!fs.existsSync(path.join(directory(), name))) return name;
  }
}

/** Local copies, newest first: the name starts with the time it was made. */
function listLocal() {
  if (!fs.existsSync(directory())) return [];
  return fs
    .readdirSync(directory())
    .filter((name) => LOCAL_NAME.test(name))
    .sort()
    .reverse()
    .map((name) => {
      const [, date, hours, minutes] = name.match(/^students-(.{10})_(\d{2})-(\d{2})/);
      return {
        name,
        kind: name.match(LOCAL_NAME)[1] ?? 'daily',
        createdAt: new Date(`${date}T${hours}:${minutes}:00`).toISOString(),
      };
    });
}

function prune(kind) {
  const old = listLocal()
    .filter((copy) => copy.kind === kind)
    .slice(KEEP_PER_KIND);
  for (const { name } of old) remove(path.join(directory(), name));
}

function copyLocally(connection, kind) {
  fs.mkdirSync(directory(), { recursive: true });
  const name = localName(kind);
  writeCopy(connection, path.join(directory(), name));
  prune(kind);
  logger.info('Local backup made', { name });
}

function copyDaily(connection) {
  const today = `students-${format(new Date(), 'yyyy-MM-dd')}`;
  if (listLocal().some((c) => c.kind === 'daily' && c.name.startsWith(today))) return;
  copyLocally(connection, 'daily');
}

// OPENING

function savedVersion(connection) {
  try {
    const row = connection.prepare('SELECT value FROM sync_state WHERE key = ?').get(KEY.version);
    return row?.value ?? null;
  } catch {
    return null;
  }
}

/**
 * An older app would misread what a newer one wrote, money included. A patch never
 * changes the database, so going back within 1.8.x is fine.
 */
function assertNotNewer(connection) {
  const minor = (version) => version.split('.').slice(0, 2).join('.');
  const version = savedVersion(connection);
  if (version && isNewer(minor(version), minor(app.getVersion()))) {
    throw new Rejection(
      `Базу даних уже відкривала версія ${version}, а це ${app.getVersion()}. Встановіть новішу версію, дані на місці.`,
    );
  }
}

/** A failed copy must not keep the app from starting. */
function beforeSchema(connection) {
  assertNotNewer(connection);
  try {
    if (savedVersion(connection) !== app.getVersion()) copyLocally(connection, 'update');
    copyDaily(connection);
  } catch (error) {
    logger.error('Backup before start failed', { error: error.message });
  }
}

function openDatabase({ copyFirst = true } = {}) {
  actions.init(db.initDatabase(copyFirst ? beforeSchema : undefined));
  db.setSyncState(KEY.version, app.getVersion());
}

// EXPORT

/** A copy to take off this computer: the settings of the cloud stay behind. */
function writeExport(file) {
  writeCopy(db.connection(), file);
  const copy = new Database(file);
  try {
    copy.prepare('DELETE FROM sync_state WHERE key <> ?').run(KEY.version);
    copy.exec('VACUUM');
  } finally {
    copy.close();
  }
}

function withExport(use) {
  const file = path.join(app.getPath('userData'), 'export.db');
  try {
    writeExport(file);
    return use(file);
  } finally {
    remove(file);
  }
}

/** @returns {Promise<boolean>} false when the dialog was closed */
async function saveAs(window) {
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    title: 'Зберегти копію',
    defaultPath: `student-manager-${format(new Date(), 'yyyy-MM-dd')}.db`,
    filters: [{ name: 'Резервна копія', extensions: ['db'] }],
  });
  if (canceled || !filePath) return false;
  withExport((file) => fs.copyFileSync(file, filePath));
  return true;
}

// BOT

let lastError = null;
let sending = null;

const frequency = () => db.getSyncState(KEY.frequency) ?? 'off';

function isDue(now = new Date()) {
  const next = NEXT_SEND[frequency()];
  if (!next) return false;
  const last = db.getSyncState(KEY.sentAt);
  return !last || next(startOfDay(new Date(last))) <= now;
}

async function upload(evenUnchanged) {
  const content = withExport((file) => fs.readFileSync(file));
  const hash = createHash('sha256').update(content).digest('hex');
  if (!evenUnchanged && hash === db.getSyncState(KEY.sentHash)) return;
  await sync.uploadBackup(content, format(new Date(), 'yyyy-MM-dd'));
  db.setSyncState(KEY.sentAt, new Date().toISOString());
  db.setSyncState(KEY.sentHash, hash);
  logger.info('Backup sent to the bot', { bytes: content.length });
}

/** One upload at a time; a failure is kept for the window and thrown to the caller. */
function send(evenUnchanged = true) {
  sending ??= upload(evenUnchanged)
    .then(() => {
      lastError = null;
    })
    .catch((error) => {
      lastError = error.message;
      throw error;
    })
    .finally(() => {
      sending = null;
    });
  return sending;
}

function setFrequency(value) {
  if (value !== 'off' && !Object.hasOwn(NEXT_SEND, value)) {
    throw new Error(`unknown backup frequency: ${value}`);
  }
  db.setSyncState(KEY.frequency, value === 'off' ? null : value);
  lastError = null;
}

async function tick() {
  try {
    copyDaily(db.connection());
  } catch (error) {
    logger.error('Daily backup failed', { error: error.message });
  }
  if (!sync.getSettings().hasSecret || !isDue()) return;
  try {
    await send(false);
  } catch (error) {
    logger.warn('Backup was not sent', { error: error.message });
  }
}

function start() {
  setTimeout(() => void tick(), FIRST_TICK_MS).unref();
  setInterval(() => void tick(), TICK_MS).unref();
}

// RESTORE

const isNewer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

/** Refuses anything but a whole database of this app, made by this version or an older one. */
function assertRestorable(file) {
  let copy;
  try {
    copy = new Database(file);
    const tables = copy
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .pluck()
      .all();
    if (!['students', 'lessons', 'schedules'].every((name) => tables.includes(name))) {
      throw new Rejection('Це не резервна копія Student Manager');
    }
    if (copy.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new Rejection('Файл копії пошкоджено');
    }
    const version = savedVersion(copy);
    if (version && isNewer(version, app.getVersion())) {
      throw new Rejection(`Копію зроблено у версії ${version}, спочатку оновіть застосунок`);
    }
  } catch (error) {
    if (error instanceof Rejection) throw error;
    logger.warn('Backup refused', { error: error.message });
    throw new Rejection('Файл не вдалося прочитати як резервну копію');
  } finally {
    copy?.close();
  }
}

function currentSettings() {
  try {
    return db.listSyncState().filter(({ key }) => key !== KEY.version);
  } catch (error) {
    // A damaged database is a reason to restore, not to refuse it
    logger.warn('Settings are lost with the database', { error: error.message });
    return [];
  }
}

/** The phone and the schedule belong to this computer, not to the copy. */
function keepSettings(file) {
  const copy = new Database(file);
  try {
    copy.exec('CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    copy.prepare('DELETE FROM sync_state WHERE key <> ?').run(KEY.version);
    const insert = copy.prepare('INSERT INTO sync_state (key, value) VALUES (?, ?)');
    for (const { key, value } of currentSettings()) insert.run(key, value);
  } finally {
    copy.close();
  }
}

/** What the tutor would lose with the file: every table but the settings of the sync. */
function contentHash(file) {
  const copy = new Database(file, { fileMustExist: true });
  try {
    const hash = createHash('sha256');
    const tables = copy
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'sync_state' ORDER BY name`,
      )
      .pluck()
      .all();
    for (const table of tables) {
      hash.update(table);
      for (const row of copy.prepare(`SELECT * FROM "${table}"`).iterate()) {
        hash.update(JSON.stringify(row));
      }
    }
    return hash.digest('hex');
  } finally {
    copy.close();
  }
}

/** Restoring several times in a row must not fill the list with the same data. */
function dropRepeated(file) {
  try {
    const own = path.basename(file);
    const hash = contentHash(file);
    const repeated = listLocal().some(
      ({ name }) => name !== own && contentHash(path.join(directory(), name)) === hash,
    );
    if (repeated) remove(file);
  } catch (error) {
    logger.warn('Copies were not compared', { error: error.message });
  }
}

function moveDatabase(from, to) {
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(from + suffix)) fs.renameSync(from + suffix, to + suffix);
  }
}

/** The database in use becomes a local copy, and comes back if the new one does not open. */
function restoreFrom(source) {
  const current = db.databasePath();
  const incoming = path.join(app.getPath('userData'), 'restore.db');
  fs.mkdirSync(directory(), { recursive: true });
  const previous = path.join(directory(), localName('restore'));
  try {
    fs.copyFileSync(source, incoming);
    assertRestorable(incoming);
    keepSettings(incoming);

    db.close();
    try {
      moveDatabase(current, previous);
      fs.renameSync(incoming, current);
      // The copy it came from is still there, another one would only repeat it
      openDatabase({ copyFirst: false });
    } catch (error) {
      db.close();
      if (fs.existsSync(previous)) {
        for (const suffix of ['', '-wal', '-shm']) remove(current + suffix);
        moveDatabase(previous, current);
      }
      openDatabase({ copyFirst: false });
      throw error;
    }
  } finally {
    remove(incoming);
  }
  // Before pruning: a repeat must not push a distinct copy over the limit
  dropRepeated(previous);
  prune('restore');
  // The cloud still holds the replaced data, so the next cycle has to push.
  sync.forgetSnapshot();
  logger.info('Database restored', { source: path.basename(source) });
}

function localPath(name) {
  if (!LOCAL_NAME.test(name)) throw new Error(`not a backup: ${name}`);
  return path.join(directory(), name);
}

function removeLocal(name) {
  remove(localPath(name));
  logger.info('Local backup deleted', { name });
}

/**
 * @param {string|null} name - a local copy from the list, or null to pick a file
 * @returns {Promise<boolean>} false when the dialog was closed
 */
async function restore(window, name) {
  if (name != null) {
    restoreFrom(localPath(name));
    return true;
  }
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: 'Відновити з файлу',
    properties: ['openFile'],
    filters: [{ name: 'Резервна копія', extensions: ['db'] }],
  });
  if (canceled || filePaths.length === 0) return false;
  restoreFrom(filePaths[0]);
  return true;
}

function getState() {
  return {
    frequency: frequency(),
    paired: sync.getSettings().hasSecret,
    sentAt: db.getSyncState(KEY.sentAt),
    error: lastError,
    copies: listLocal(),
  };
}

module.exports = {
  openDatabase,
  start,
  tick,
  getState,
  setFrequency,
  send,
  saveAs,
  restore,
  removeLocal,
};
