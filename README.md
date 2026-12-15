# Vinschool Timetable to Google Calendar Sync

An automated sync utility that fetches your Vinschool Canvas LMS timetable; including course name, period, time, room number, and lecturer; and syncs it into a dedicated Google Calendar using colors and smart period merging.

> Technical stuff, please see [ARCHITECTURE.md](./ARCHITECTURE.md).

---

## Prerequisites

1. **Antigravity with the `gcalendar` plugin connected** and authenticated to your Google account.
   - *Note*: The `gcalendar` CLI runs inside Antigravity's environment. Standard macOS terminal shells outside Antigravity will not have `gcalendar` on `PATH` unless configured separately.
   - ***You cannot use a different coding agent. At least, not for this project. This project utilises the gcalendar plugin, which is exclusive to Antigravity I think.***
2. **Node.js 20 or newer** (uses native ES modules and `node:test`).
3. **Chromium or Google Chrome** installed locally (e.g., `/Applications/Chromium.app/Contents/MacOS/Chromium` on macOS). No Playwright browser download is required.

---

## Features

- **Complete Class Details**: Captures lecturer names and classifications from the timetable API (which are not displayed in the Vinschool web UI), formatting event titles as `A-Level <Subject> [<Lecturer>]` (for example, `A-Level Psychology [Lecturer Name]`) with compact room codes (such as `10A1-A101` or `MV1-A102`), start/end times, and full period details in the description.
- **Smart Period Merging**:
  - **Morning classes**: Merges consecutive periods separated by short breaks (up to 10 minutes, e.g., 5-minute breaks) and splits across longer breaks (such as 20-minute morning breaks).
  - **Afternoon classes**: Merges consecutive afternoon periods of the same subject, room, and lecturer, including 20-minute afternoon breaks.
- **Safe & Idempotent Sync**: Re-running the sync never creates duplicate events. Only events tagged by this tool are updated or marked `[CANCELLED]` (colored soft grey and marked Free); your personal events are never modified or deleted.
- **Non-Intrusive Browser Auth**: Uses a dedicated persistent Chromium profile so your primary browser (such as Firefox) remains untouched.

---

## Quick start

> **If you're lazy, just copy the URL of this repo into Antigravity, and tell it to set it up for you.**

### 1. Install Dependencies

From the project directory (`/path/to/calendar`), install `playwright-core` without downloading extra browser binaries:

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

### 2. Create a Dedicated Google Calendar

To keep school classes separate from your personal schedule:

1. Open [Google Calendar](https://calendar.google.com) in your browser.
2. Under **Other calendars**, click **`+`** → **Create new calendar**.
3. Name it (for example, `Vinschool Calendar`) and set its **Time zone** to **`(GMT+07:00) Indochina Time - Ho Chi Minh` (`Asia/Ho_Chi_Minh`)**.
4. Optionally choose a pastel color for the calendar itself in the sidebar.
5. Retrieve the new calendar's ID (within Antigravity) by running:
   ```bash
   gcalendar readonly calendars --json
   ```
   Copy the `"id"` field (formatted like `<your-calendar-id>@group.calendar.google.com`).

### 3. Configure `config.json`

Copy the example configuration file and edit `config.json` in the project root to match your environment and color preferences:

```bash
cp config.example.json config.json
```

```json
{
  "calendarId": "<your-calendar-id>@group.calendar.google.com",
  "calendarName": "Vinschool Calendar",
  "timezone": "Asia/Ho_Chi_Minh",
  "tzOffset": "+07:00",
  "daysAhead": 7,
  "chromiumPath": "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "profileDir": "/Users/<username>/.local/share/vinschool-timetable-profile",
  "lmsToolUrl": "https://lms.vinschool.edu.vn/accounts/1/external_tools/236?launch_type=global_navigation&toolId=timetable-236",
  "timetableOrigin": "https://lms-lti-timetables.vinschool.edu.vn",
  "mergeRules": {
    "afternoonStartHour": 13,
    "morningMaxGapMinutes": 10,
    "afternoonMaxGapMinutes": 30
  },
  "colors": {
    "cancelled": "8",
    "subjects": {
      "psychology": "4",
      "economics": "3",
      "business": "2"
    },
    "pastelFallbackOrder": ["1", "5", "6", "3", "2", "4"]
  }
}
```

### 4. Sign In Once (`npm run login`)

Run the interactive login helper once to store your Vinschool Google SSO session in the dedicated Chromium profile:

```bash
npm run login
```

1. A Chromium window will open to Vinschool LMS.
2. Click **STUDENT LOGIN** and sign in with your `@stu.vinschool.edu.vn` Google account.
3. Once your timetable finishes loading, the window will close automatically and confirm your saved session.

On future headless sync runs, if Canvas redirects to the **STUDENT LOGIN** screen while your Google session is still valid, the script automatically clicks **STUDENT LOGIN** for you. You only need to re-run `npm run login` when your Google SSO session eventually expires.

### 5. Preview & Run Your First Sync

Preview what will be created without modifying Google Calendar:

```bash
node sync_gcalendar.mjs --dry-run
```

If everything looks right, run the sync:

```bash
npm run sync
```

---

## Configuration Reference (`config.json`)

| Key | Description |
| --- | --- |
| `calendarId` | Target Google Calendar ID (from `gcalendar readonly calendars --json`). |
| `calendarName` | Human-readable label shown in sync summary output. |
| `timezone` | IANA timezone passed to `gcalendar` and used to compute target dates (e.g., `Asia/Ho_Chi_Minh`). |
| `tzOffset` | Fixed RFC3339 offset appended to event timestamps (e.g., `+07:00`). |
| `daysAhead` | Number of days to fetch starting from today (default: `7`, covering today + next 6 days). |
| `chromiumPath` | Absolute path to your local Chromium or Google Chrome binary. |
| `profileDir` | Directory where the dedicated Chromium login session is persisted. |
| `lmsToolUrl` | Vinschool Canvas External Tool URL that launches the timetable LTI iframe. |
| `timetableOrigin` | Origin of the LTI timetable application (`https://lms-lti-timetables.vinschool.edu.vn`). |
| `mergeRules.afternoonStartHour` | Hour of day (24h, default `13`) from which afternoon merge rules apply. |
| `mergeRules.morningMaxGapMinutes` | Maximum break in minutes merged for morning or lunch-boundary periods (default `10`). |
| `mergeRules.afternoonMaxGapMinutes` | Maximum break in minutes merged when both periods start in the afternoon (default `30`). |
| `excludeCourses` | Optional list of case-insensitive course-name substrings to skip during sync (e.g., `["Trông trưa"]`). |
| `colors.cancelled` | Event color ID applied to `[CANCELLED]` classes (default `"8"` Graphite). |
| `colors.subjects` | Case-insensitive substring map from subject name to Google Calendar event color ID. |
| `colors.pastelFallbackOrder` | Ordered list of pastel color IDs used deterministically for unmapped subjects. |

### Google Calendar Pastel Color IDs

| ID | Name | Hex | Typical Use |
| --- | --- | --- | --- |
| `"1"` | Lavender | `#a4bdfc` | Pastel blue-lavender (fallback) |
| `"2"` | Sage | `#7ae7bf` | Pastel mint green |
| `"3"` | Grape | `#dbadff` | Pastel lilac |
| `"4"` | Flamingo | `#ff887c` | Pastel pink / coral |
| `"5"` | Banana | `#fbd75b` | Pastel yellow (fallback) |
| `"6"` | Tangerine | `#ffb878` | Pastel peach (fallback) |
| `"8"` | Graphite | `#e1e1e1` | Soft grey for `[CANCELLED]` events |

---

## CLI Commands & Options

### NPM Scripts

| Command | Equivalent | Purpose |
| --- | --- | --- |
| `npm run login` | `node fetch_timetable.mjs --login` | Open visible Chromium once to save Canvas/Google SSO login. |
| `npm run fetch` | `node fetch_timetable.mjs` | Fetch and normalize the timetable to JSON on stdout. |
| `npm run sync` | `node sync_gcalendar.mjs` | Fetch timetable and sync changes to Google Calendar. |
| `npm test` | `node --test test/merge.test.mjs` | Run unit tests for normalization, merging, and idempotent diffing. |

### `fetch_timetable.mjs` Flags

- `--login` — Launch a visible browser window to establish or refresh your saved login session.
- `--days <N>` — Override `config.daysAhead` (fetch `N` days starting from today in `config.timezone`).
- `--date <YYYY-MM-DD>` — Fetch only one specific date.
- `--cdp <url>` — Attach to an already-open Chrome/Chromium instance with remote debugging enabled (e.g., `http://127.0.0.1:9222`) instead of using `profileDir`.
- `--out <file>` — Write the normalized JSON output to a file instead of stdout.

### `sync_gcalendar.mjs` Flags

- `--dry-run` — Compute and print planned creates, updates, and cancellations without modifying Google Calendar.
- `--days <N>` — Sync `N` days starting from today.
- `--date <YYYY-MM-DD>` — Sync only one specific date.
- `--cdp <url>` — Pass through to `fetch_timetable.mjs --cdp <url>`.
- `--input <file>` — Sync from a pre-saved JSON file (produced by `fetch_timetable.mjs --out`) without launching a browser.

---

## Daily Automation (Optional)

You can schedule daily syncs (for example, at **20:30 `Asia/Ho_Chi_Minh`**) using **Antigravity Scheduled Automations** (`/automation`):

- **Command**: `node /path/to/calendar/sync_gcalendar.mjs`
- **Important**: Local Antigravity scheduled automations run only while your computer is **awake** and Antigravity is running. Because the sync fetches a **7-day rolling window**, missing an evening run while your laptop is closed will automatically be caught up on the next run.

---

## Troubleshooting

- **`LOGIN_REQUIRED` (exit code `2`)**: Your Google/Canvas SSO session in `profileDir` has expired or has not been initialized yet. Run `npm run login`, sign in until the timetable appears, and re-run `npm run sync`.
- **Events appear at the wrong hour**: Verify that both `timezone` (`Asia/Ho_Chi_Minh`) and `tzOffset` (`+07:00`) in `config.json` match your Google Calendar timezone settings.
- **`gcalendar: command not found`**: `gcalendar` is managed inside Antigravity's agent environment rather than your global shell `PATH`. Trigger syncs from Antigravity or an Antigravity Scheduled Automation.
- **Future dates show 0 classes**: Vinschool typically publishes timetable entries only about one week in advance. Empty future days (`rawCount: 0`) are expected and will populate automatically as new weeks are published.
