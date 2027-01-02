# Student Manager

## 📑 Table of Contents

- [📖 About the Project](#-about-the-project)
  - [📸 Screenshots](#-screenshots)
    - [Calendar](#calendar)
    - [Finance](#finance)
    - [Students and Lessons](#students-and-lessons)
    - [Settings](#settings)
    - [Phone](#phone)
  - [Key Features](#key-features)
- [🛠 Technologies](#-technologies)
- [📦 Installation and Setup](#-installation-and-setup)
  - [Prerequisites](#prerequisites)
  - [Installing Dependencies](#installing-dependencies)
  - [Development Mode](#development-mode)
- [🏗 Building and Installing](#-building-and-installing)
  - [Windows](#windows)
  - [Linux](#linux)
  - [Building Windows from Linux](#building-windows-from-linux)
- [🔄 Updating an Installed App](#-updating-an-installed-app)
- [🚀 Publishing a Release](#-publishing-a-release)
- [📱 Phone Sync](#-phone-sync)
  - [Connecting a computer](#connecting-a-computer)
  - [Running the cloud](#running-the-cloud)
- [📁 Project Structure](#-project-structure)
- [💾 Database](#-database)
  - [Database Schema](#database-schema)
- [🔧 Available Commands](#-available-commands)
- [🐛 Debugging and Development](#-debugging-and-development)
- [👨‍💻 Author](#-author)

---

## 📖 About the Project

**Student Manager** is a desktop application for managing students and lesson scheduling. Built with Electron + React, it's designed for tutors and teachers who need to:

- Keep students with their prices, balances and discounts
- Plan lessons by hand or from a weekly schedule
- See what is paid, what is owed and what is paid ahead
- Count the income and the taxes of a Ukrainian ФОП
- Do the everyday part of it from the phone, in Telegram

> **Note:** The application interface is in **Ukrainian** language.

## 📸 Screenshots

The students on the screenshots are made up.

### Calendar

Week view with every lesson status at once: 🟢 given and paid, 🔴 given and unpaid, 🟡 scheduled, and a free trial as a half-height card. The hours share the height of the window, and the header carries the total of the week.

![Week with all lesson statuses](attachments/01_calendar_week.png)

The same week in the purple theme.

![Purple theme](attachments/02_calendar_purple.png)

### Finance

A period in numbers: the cash received, which is the tax base, the taxes, and what is left. Advances and debts are shown as of the end of the period.

![Finance overview](attachments/03_finance_overview.png)

The payment history with a search over all time. A payment opens for editing, and every change goes to the log.

![Payment history](attachments/04_finance_payments.png)

The income calculator answers "what happens if I raise prices", based on the active weekly schedule.

![Income calculator](attachments/05_finance_calculator.png)

### Students and Lessons

The student list shows the balance, the lessons given and the price per lesson; every action lives in the row menu.

![Student list](attachments/07_students_list.png)

![Student row menu](attachments/08_students_menu.png)

Packages of one student, the templates that can be added with one click, and the discounts that work for everybody.

![Discounts](attachments/09_discounts.png)

A recurring weekly schedule, and the lessons generated from it.

![Schedule](attachments/10_schedule.png)

Adding a student: the form says what the starting balance will be recorded as.

![Add student](attachments/11_add_student.png)

Adding a lesson, including a free 30-minute trial for someone who is not a student yet.

![Add lesson](attachments/12_add_lesson.png)

![Trial lesson](attachments/13_add_trial_lesson.png)

Editing a lesson. Hovering the price tells which payment it comes from.

![Edit lesson](attachments/14_edit_lesson.png)

### Settings

Everything is in one window behind ⚙️ in the header. General: the price and the balance a new student starts with, the working hours and the theme.

![General settings](attachments/15_settings.png)

Discounts for everybody and templates: a percent, or a total for the students of one price.

![Discount settings](attachments/16_settings_discounts.png)

Taxes: each rate works from the month it is set for, so past months stay as they were.

![Tax settings](attachments/06_tax_settings.png)

Backups, on this computer and in Telegram.

![Backups](attachments/17_settings_backups.png)

What changed in every version.

![What's new](attachments/18_settings_whats_new.png)

### Phone

The Mini App in Telegram: today, the week and the students.

![Phone](attachments/19_phone.png)

---

### Key Features

✅ **Students**

- Add, rename and delete students, each with a price per lesson
- Balance in lessons: a positive one is prepaid, a negative one is debt
- Price history, so a past lesson keeps the price it was given at
- Deleting a student who has paid ahead asks whether the money goes back or stays as income

✅ **Calendar and schedule**

- Weekly view with four statuses: scheduled, given and paid, given and unpaid, trial
- A recurring weekly schedule per student; lessons for this week and the next are made from it, and a slot deleted by hand is not made again
- Working hours from the settings: a lesson at another time is possible, the app asks first
- Free 30-minute trial lessons for someone who is not a student yet

✅ **Discounts**

- Packages of a student: 10 lessons with a percent off, or for a total
- Discounts for everybody in percent, or a total for the students who pay a certain price
- Templates that do nothing until they are added to a student
- A discount works when exactly that many lessons are paid for at once. The student's own package comes first, then the one for their price, then the percent for everybody

✅ **Money and taxes**

- Earnings by day, week, month, quarter, year or all time, as cash received (the tax base) or as lessons given
- ФОП taxes: єдиний податок, військовий збір and ЄСВ, each with its own rate from any month, planned ahead if needed
- The income for the tax declaration, ready to copy
- A quarter marked as paid keeps the amounts that were really paid, and the app warns if the calculation changes later
- Payments can be edited, deleted or left out of the income; corrections can be added, and everything is in the change log
- A student or a single payment can be left out of the percentage taxes

✅ **Accounting that adds up**

- A lesson is marked as given once its time has passed
- Paying takes the oldest debts first, each at the price of its own date
- A refund releases the lessons it paid for without rewriting a past tax period

✅ **Data**

- A local SQLite database that works without the internet
- Daily backups on the computer, one before every update, and a scheduled copy to Telegram if switched on
- A database opened by a newer version is not opened by an older one, which could misread it

## 🛠 Technologies

- **Electron** 44.2.0 - desktop framework
- **React** 19.2.8 - UI library
- **Vite** 8.2.2 - build tool and dev server
- **Tailwind CSS** 3.4.19 - styling
- **Better-SQLite3** 13.0.3 - local database
- **electron-updater** 6.8.9 - auto-updates from GitHub Releases
- **TypeScript** 5.9.3 - renderer, Mini App and cloud
- **Zustand** 5.0.15 - state management
- **date-fns** 4.4.0 - date utilities
- **Lucide React** - icons
- **Cloudflare Workers + D1** - the cloud between the computer and the phone

---

## 📦 Installation and Setup

### Prerequisites

- **Node.js** version 22 or higher
- **npm** or **yarn**
- **Python** (for building native modules)
- **Build tools** for your OS:
  - **Windows**: Visual Studio Build Tools or Windows SDK
  - **Linux**: `build-essential`, `python3`, `make`, `g++`

### Installing Dependencies

```bash
git clone https://github.com/Danylo37/student-manager
cd student-manager
npm install
```

`npm install` runs `postinstall`, which rebuilds the native module `better-sqlite3` against the Electron ABI. No extra step is needed.

### Development Mode

```bash
npm run dev
```

This command will start:

- Vite dev server on `http://localhost:5173`
- Electron application with hot-reload

---

## 🏗 Building and Installing

Each block below is copy-paste ready: run it from a clean machine and you end up with the app installed.

### Windows

Install the toolchain once (PowerShell), then reopen the terminal so `PATH` picks up `git` and `node`:

```powershell
winget install Git.Git
winget install OpenJS.NodeJS.LTS
```

Build and install the app:

```powershell
git clone https://github.com/Danylo37/student-manager
cd student-manager
npm install
npm run dist:win
Start-Process (Get-ChildItem release\*.exe).FullName
```

The last line opens the generated `Student Manager Setup <version>.exe`, a regular NSIS wizard with a folder choice and Desktop / Start Menu shortcuts.

If `npm install` fails while compiling `better-sqlite3`, the prebuilt binary was unavailable and a compiler is required:

```powershell
winget install Python.Python.3.12
winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

> The old `npm install --global windows-build-tools` package is deprecated and no longer works on current Node versions; use the Build Tools installer above instead.

### Linux

```bash
git clone https://github.com/Danylo37/student-manager
cd student-manager
npm install
npm run install:linux
student-manager
```

`install:linux` builds an AppImage and copies it to `~/.local/bin/student-manager`, so the app starts with a single word (make sure `~/.local/bin` is in your `PATH`). AppImage bundles every library it needs, which is why it runs on any distribution, Arch included.

If you want the artifacts without installing them, use `npm run dist:linux`. It writes to `release/`:

- `.AppImage` - universal, just make it executable and run it
- `.deb` - for Ubuntu/Debian, install with `sudo apt install ./release/*.deb`

Compiler packages are only needed if the `better-sqlite3` prebuilt binary is unavailable for your platform:

```bash
sudo pacman -S base-devel python          # Arch
sudo apt-get install build-essential python3 make g++   # Debian/Ubuntu
sudo dnf install gcc-c++ make python3     # Fedora/RHEL
```

### Building Windows from Linux

Don't. `better-sqlite3` is a native module and has to be compiled on the target OS, so a Wine build of `npm run dist:win` breaks on the database. Use the `Release` workflow on GitHub Actions, which runs on a Windows runner, or build on a real Windows machine with the block above.

---

## 🔄 Updating an Installed App

**Windows** installations update themselves. On every start the app checks the GitHub releases of this repository, downloads a newer version in the background and offers a restart to install it; the notes of that release are shown once afterwards, and the notes of every release are in ⚙️ → **Що нового**. Nothing has to be done by hand, and the very first `.exe` is the only one a user installs manually - take it from the [latest release](https://github.com/Danylo37/student-manager/releases/latest).

The installer is not code-signed, so Windows SmartScreen shows a warning on that first install: **More info** → **Run anyway**.

**Linux** has no auto-update; rebuild from the repo:

```bash
git pull
npm install
npm run install:linux
```

The installed AppImage is overwritten in place, nothing else to do. For a `.deb` install run `npm run dist:linux && sudo apt install ./release/*.deb` instead.

The database lives outside the app (`~/.config/student-manager/students.db`, `%APPDATA%/student-manager/students.db` on Windows), so data survives every update and reinstall. Going back to an older version is a different matter: from 1.8 on, the app refuses a database that a newer one has opened (patch releases excepted) and offers the download page.

Copies of it are made automatically into `backups/` next to the database: once a day, before a new app version touches it and before a restore, the last 14 of each. ⚙️ → **Резервні копії** lists them, restores or deletes one, saves a copy to a file, and sets how often the bot sends one to the owner's chat (off by default). A copy that leaves the computer carries no cloud secret.

---

## 🚀 Publishing a Release

Windows builds are produced by the `Release` workflow on GitHub Actions - a Windows runner is required, because `better-sqlite3` is compiled natively.

1. Bump `version` in `package.json` and push to `main`. Versions follow semver and must strictly increase, otherwise installed copies will not see the update.
2. Start the workflow: **Actions** → **Release** → **Run workflow**. The `v<version>` tag is created by GitHub when the release is published, so do not push one by hand.
3. The workflow uploads `Student Manager Setup <version>.exe`, `latest.yml` and the blockmap to a **draft** release.
4. Write what changed into the release body, then publish it. Updates only start flowing once the release is published, and that body is the text users see in the app after updating - write it in Ukrainian, as a short bullet list.

---

## 📱 Phone Sync

A cut-down version of the app runs inside Telegram as a Mini App (`miniapp/`): today's and this week's lessons, students and balances, plus the quick actions - add or move a lesson, mark it paid, top up a balance, add a student. The phone never computes anything: every action is an _intent_ the computer applies through the same code as its own UI, so bundles, prices and the tax base can never diverge. In between sits one Cloudflare Worker with a D1 database (`cloud/`) that keeps the latest snapshot per computer and the queue of intents waiting for it; the computer pulls that queue every minute while it runs, and a week offline is fine - the intents are applied in order when it comes back.

### Connecting a computer

Each tutor connects their own computer; no settings other than a code from the bot.

1. In Telegram, open the bot and send `/connect`. It answers with a six-digit code, valid for 10 minutes.
2. In the app, open ⚙️ → **Хмара**, type the code and press **Підключити**.
3. The status turns green, the first sync pushes the data, and the Mini App (menu button in the bot chat) comes alive.

Good to know:

- An expired or mistyped code is refused; send `/connect` again for a fresh one.
- One computer per account: connecting a second computer with a new code disconnects the first one, which then shows a red dot on ⚙️ and a hint to connect again.
- Several phones can watch one computer: the owner sends `/invite` and forwards the link (or the `/join <code>` line) to the other person. The computer's history of phone changes then names who did what. `/leave` disconnects a phone; for the owner it closes the whole account after a confirmation.
- The bot only talks to Telegram ids the developer has allowed. Anyone else gets a message with their id to pass on.
- **Вимкнути синхронізацію** on the same tab removes the secret from this computer; the account in the cloud stays and a new `/connect` code reconnects it.

### Running the cloud

`cloud/` is its own npm package. Secrets live only in Cloudflare (`wrangler secret put NAME`) and, for `wrangler dev`, in `cloud/.dev.vars` (copy `.dev.vars.example`):

| Secret           | Purpose                                                                   |
| ---------------- | ------------------------------------------------------------------------- |
| `BOT_TOKEN`      | the bot's token from BotFather                                            |
| `WEBHOOK_SECRET` | random string Telegram sends back with every webhook call                 |
| `ALLOWED_TG_IDS` | comma-separated Telegram user ids allowed to use the bot and the Mini App |

To let a new tutor in, add their id to `ALLOWED_TG_IDS` (`wrangler secret put ALLOWED_TG_IDS` with the whole new list) - they do the rest with `/connect`. Device secrets are generated by the Worker at pairing and stored hashed, so there is nothing to hand out or to rotate by hand; a lost secret is replaced by connecting again. To rotate `WEBHOOK_SECRET`, put the new value in Cloudflare and in `.dev.vars`, then re-run `npm run telegram:setup <worker-origin>` so Telegram sends the new one. A new `BOT_TOKEN` (BotFather → revoke) needs the same setup run afterwards.

Deploying is the **Cloud** workflow on GitHub Actions (**Actions** → **Cloud** → **Run workflow**): it typechecks and builds the Mini App into `cloud/public`, applies pending D1 migrations and runs `wrangler deploy`. It needs two repository secrets: `CLOUDFLARE_API_TOKEN` (a token with _Workers Scripts: Edit_ and _D1: Edit_) and `CLOUDFLARE_ACCOUNT_ID`. It is started by hand on purpose: when a Worker change also changes what the desktop sends, publish the desktop release first and deploy the Worker once it is out, otherwise installed copies are left talking to a cloud they no longer understand. The same steps run locally with `npm run build:miniapp` in the repository root and `npm run migrate && npm run deploy` in `cloud/`.

---

## 📁 Project Structure

```
student-manager/
├── main/                       # Electron main process (CommonJS)
│   ├── main.js                 # Entry point, window and IPC handlers
│   ├── preload.js              # window.electron for the renderer
│   ├── database.js             # All SQL: schema upgrades, ledger, statistics
│   ├── actions.js              # Validation and transactions over database.js
│   ├── rejection.js            # Refusals with a reason for the user
│   ├── backup.js               # Local copies, restore, copies to Telegram
│   ├── updater.js              # Auto-update and release notes
│   ├── logger.js
│   ├── constants.js
│   ├── db/schema.sql
│   └── sync/                   # Cloud: client, snapshot, intents from the phone
│
├── src/                        # Desktop UI (React)
│   ├── App.tsx
│   ├── components/
│   │   ├── Calendar/           # Week, day, lesson card
│   │   ├── Finance/            # Statistics, payment history, change log
│   │   ├── Header/
│   │   ├── Modals/             # Students, lessons, schedule, discounts, payments
│   │   ├── Settings/           # One window, a file per tab
│   │   └── common/             # Pickers, notifications, menus
│   ├── hooks/
│   ├── store/appStore.ts       # Zustand store
│   ├── types/index.ts
│   └── utils/                  # Dates, money, taxes, discounts, working hours
│
├── shared/                     # Used by the desktop, the Mini App and the cloud
├── miniapp/                    # Telegram Mini App (React)
├── cloud/                      # Cloudflare Worker, its D1 migrations and the bot
├── scripts/ledger-check.js     # Checks of the money on a temporary database
├── attachments/                # Screenshots for this file
├── build/                      # App icons
└── .github/workflows/          # release.yml (Windows build), cloud.yml (Worker)
```

---

## 💾 Database

The application uses **SQLite** for local data storage. The database is automatically created on first launch in the user data directory:

- **Windows**: `%APPDATA%/student-manager/students.db`
- **Linux**: `~/.config/student-manager/students.db`

### Database Schema

Money is stored in kopiyky as integers, moments in UTC. [`main/db/schema.sql`](main/db/schema.sql) has every column with comments; columns added later are filled in on start by `addMissingColumns()` in `main/database.js`.

| Table                                      | What it holds                                                           |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| `students`                                 | name, balance in lessons, tax flag                                      |
| `lessons`                                  | time, whether it is given and paid, its price and the payment behind it |
| `lesson_prices`                            | prices of a student by the date they start from                         |
| `schedules`, `deleted_lesson_slots`        | the weekly schedule and the slots that must not be made again           |
| `payment_bundles`                          | payments and refunds: how many lessons, how much, how many are used     |
| `balance_history`, `payment_changes`       | the payment history and the log of its changes                          |
| `discounts`                                | packages of students, discounts for everybody and templates             |
| `tax_rates`, `tax_payments`, `tax_changes` | rates by month, quarters marked as paid and the log                     |
| `settings`                                 | defaults for a new student and the working hours                        |
| `applied_intents`, `sync_state`            | what the phone asked for, and the state of the cloud and the backups    |

---

## 🔧 Available Commands

Day to day you only need these:

```bash
npm run dev              # develop with hot reload
npm run check:ledger     # check the money on a temporary database, run it after any change in main/
npm run install:linux    # build and install/update the app on Linux
npm run dist:win         # build the Windows installer
npm run release:win      # build and publish a draft GitHub release (used by CI)
```

Everything else is a building block the commands above already call:

```bash
npm run build            # compile React into dist/
npm run package          # pack dist/ + main/ into an installer for the current OS
npm run package:win      # same, forced to the Windows target
npm run package:linux    # same, forced to the Linux targets
npm run dist             # build + package for the current OS
npm run dist:linux       # build + package the AppImage and .deb
npm run dev:vite         # Vite dev server only
npm run dev:electron     # Electron window only (expects Vite to be running)
npm run rebuild          # rebuild native modules manually (npm install already does it)
npm run dev:miniapp      # Vite dev server for the Mini App
npm run build:miniapp    # build the Mini App into cloud/public
npm run check:miniapp    # typecheck the Mini App
```

Naming rule: `dev*` is for working on the code, `dist*` is for producing installers, and the suffix after the colon is the target platform.

---

## 🐛 Debugging and Development

### Issues with better-sqlite3

If you encounter errors with the `better-sqlite3` module:

```bash
rm -rf node_modules package-lock.json
npm install
```

### Hot Reload

In development mode, React changes are automatically applied without reloading. For changes in the Electron main process (`main/`), you need to restart the application.

---

## 👨‍💻 Author

**Danylo Lopatin**  
Email: danilofokinn@gmail.com
