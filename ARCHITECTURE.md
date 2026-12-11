# Architecture & Technical Overview

This document explains how the Vinschool Timetable to Google Calendar integration works internally, including authentication, API extraction, data normalization, period merging, and idempotent synchronization.

---

## 1. System Overview & File Map

```text
+-----------------------+      +--------------------+      +-----------------------+      +-----------+      +-----------------+
| Vinschool Canvas LMS  | ---> | fetch_timetable.mjs| ---> |  lib/timetable.mjs    | ---> | sync_gcal | ---> | Google Calendar |
| & LTI Timetable App   |      | (Playwright-core)  |      | (Normalize/Merge/Diff)|      | endar.mjs |      | (gcalendar CLI) |
+-----------------------+      +--------------------+      +-----------------------+      +-----------+      +-----------------+
```

| File | Responsibility |
| --- | --- |
| `config.json` | User settings: target Calendar ID, timezone/offset, Chromium binary/profile paths, merge thresholds, and pastel color mappings. |
| `fetch_timetable.mjs` | Launches Playwright (`playwright-core`) with a persistent Chromium profile (or connects over CDP), completes Canvas LTI 1.3 authentication, queries `/info` and `/gettimetable`, and outputs normalized/merged days as JSON. |
| `lib/timetable.mjs` | Pure, side-effect-free logic for parsing times, cleaning API quirks, merging adjacent periods, picking pastel colors, building event payloads, and computing idempotent calendar diffs. |
| `sync_gcalendar.mjs` | Orchestrates fetching (or reading `--input`), queries existing events via `gcalendar readonly events`, computes diffs, and applies creates/updates/cancellations via `gcalendar mutate`. |
| `test/merge.test.mjs` | Node built-in test suite (`node --test`) verifying real timetable payloads, merge boundaries, normalization, color assignment, partial/full cancellations, and idempotency. |

---

## 2. Authentication & LTI 1.3 Handshake

### Why Simple HTTP Requests Fail

Vinschool's timetable application (`https://lms-lti-timetables.vinschool.edu.vn`) is an **`ltijs` (LTI 1.3)** React app embedded as an iframe inside Canvas LMS (`https://lms.vinschool.edu.vn`).

- Opening the iframe URL (`/?ltik=<JWT>`) outside the authenticated Canvas session returns **`401 Unauthorized: {"details":{"message":"Session not found."}}`**.
- `ltijs` requires **both**:
  1. `Authorization: Bearer <ltik>` (the short-lived LTI token passed in the query string), and
  2. The `HttpOnly` LTI session cookie minted during Canvas's OIDC/LTI 1.3 launch redirect.

Because a standard Canvas REST API token cannot perform the browser-based LTI 1.3 launch handshake, `fetch_timetable.mjs` drives a real Chromium browser via `playwright-core`.

### Persistent Chromium Profile & `STUDENT LOGIN` Gate

To avoid interfering with your primary browser (such as Firefox), `fetch_timetable.mjs` uses `chromium.launchPersistentContext(config.profileDir, ...)` pointing at your system Chromium executable.

When navigating to `config.lmsToolUrl`, Vinschool Canvas exhibits a two-stage login flow:
1. If Canvas's own session cookie has expired, Canvas redirects to `https://online.vinschool.edu.vn/login`, which displays a **`STUDENT LOGIN`** button.
2. Even when your Google `@stu.vinschool.edu.vn` session is still cached in the Chromium profile, you must click **`STUDENT LOGIN`** once to initiate the silent Google SSO redirect back into Canvas.

Inside `waitForLtiFrame()` (`fetch_timetable.mjs`):
- It tracks `clickedStudentLogin` and `renavigatedToTool` booleans so each step happens **at most once per run** (preventing infinite redirect loops).
- If `online.vinschool.edu.vn/login` appears, it clicks the button matching `/student login|đăng nhập học sinh/i`.
- If Google SSO completes and drops the browser onto the Canvas dashboard (`https://lms.vinschool.edu.vn/` without `external_tools/236`), it navigates once to `config.lmsToolUrl` to trigger the LTI iframe launch.
- Once any frame matches `config.timetableOrigin` with an `ltik` query parameter, it verifies `GET /info` inside that frame.
- If no valid LTI frame appears within 25 seconds (or `/info` / `/gettimetable` returns HTTP `401` or `403`), the script closes the browser cleanly, prints `LOGIN_REQUIRED` to `stderr`, and exits with code **`2`** rather than failing silently.

---

## 3. API Extraction & Data Quirks

### Why API Queries Are Used Instead of DOM Scraping

The timetable React frontend fetches `GET /gettimetable?date=DD/MM/YYYY` and renders only `course_name`, `period_name`, `time_frame`, and `classroom`. **The `teacher` (lecturer) and `teacher_classification` fields are never rendered in the DOM**; they exist solely in the `/gettimetable` JSON response.

Querying `/gettimetable` directly inside the authenticated iframe using `fetch(..., { headers: { Authorization: 'Bearer ' + ltik }, credentials: 'include' })` retrieves all fields reliably for every date in the configured rolling window (`daysAhead`, default `7` days in `config.timezone`), without needing to click individual calendar cells in the UI.

### Normalized API Quirks (`lib/timetable.mjs`)

- **Course name cleanup**: Some `course_name` strings returned by the API begin with a raw `\t` character and include trailing grade/section tags (for example, `"\tA Level Psychology-11-01"`). `formatCourseName()` trims whitespace, removes trailing `-<grade>-<section>` suffixes, and normalizes `"A Level "` to `"A-Level "` (producing `"A-Level Psychology"`).
- **Unpadded times**: `time_frame` strings use `H:MM-H:MM` (such as `"8:00-8:45"`). `parseTimeRange()` parses hours/minutes into integer minutes since midnight and formats zero-padded `HH:MM` strings (`"08:00"`, `"08:45"`).
- **Classroom room codes**: `normalizeClassroom()` converts `"none"` (case-insensitive) and whitespace-only values to `""`, compacts `ROOM.<name>(<code>)` to `<name>-<code>` (e.g., `ROOM.10A1(A101)` → `10A1-A101`), and compacts `MOVING <num>-<code>` to `MV<num>-<code>` (e.g., `MOVING 1-A102` → `MV1-A102`).
- **Short publishing horizon**: Vinschool typically publishes timetable data about one week ahead; querying dates further out returns `data: []`. A daily rolling 7-day window keeps upcoming classes populated as soon as they are published.

---

## 4. Period Merging Algorithm (`mergeDayPeriods`)

1. All items for a day are normalized and sorted by `startMin`, then `period_index_order`, then `timetable_id`.
2. Adjacent periods (`prevBlock` and `nextItem`) are merged if and only if **all** of the following hold:
   - `prevBlock.course_name === nextItem.course_name`
   - `prevBlock.classroom === nextItem.classroom`
   - `prevBlock.teacher === nextItem.teacher`
   - `gap = nextItem.startMin - lastPeriod.endMin >= 0`
   - Break-duration threshold:
     - **Afternoon rule**: If both `lastPeriod.startMin` and `nextItem.startMin` are at or after `afternoonStartHour * 60` (`13:00` by default), `gap <= afternoonMaxGapMinutes` (`30` minutes). This merges both 5-minute breaks and 20-minute afternoon breaks (e.g., Period 6 `13:35-14:20` + Period 7 `14:40-15:25` → `13:35–15:25`) without merging across full free blocks.
     - **Morning / lunch-boundary rule**: Otherwise, `gap <= morningMaxGapMinutes` (`10` minutes). This merges 5-minute morning breaks (e.g., Period 1 `8:00-8:45` + Period 2 `8:50-9:35` → `08:00–09:35`) while splitting across 20-minute morning breaks (e.g., Period 3 `9:55-10:40` stays separate).
3. Merged blocks format `periodLabel` as `Period <first>–<last>` (e.g., `Period 1–2`, `Period 4–5S`, `Period 6–7`) and store sorted unique `timetable_ids`.

---

## 5. Idempotent Sync, Partial Changes & Cancellations

### Event Title & Sync Marker Format

`buildEventPayload()` formats the event title as `<Course> [<Lecturer>]` (for example, `A-Level Psychology [Lecturer Name]`) and appends a deterministic marker to the end of each event's description:

```text
Lecturer: Lecturer Name (GV)
Periods: Period 1 (8:00-8:45), Period 2 (8:50-9:35)
Room: MV1-A102
Course ID: 100001

[vinschool-sync:date=2026-09-01;ids=900001,900002]
```

### Three-Pass Diff (`computeDayDiff`)

For each day, `sync_gcalendar.mjs` reads existing events via `gcalendar readonly events --cal <id> --date <YYYY-MM-DD> --max 50 --timezone <tz> --json`. Events without a matching `[vinschool-sync:date=<date>;ids=...]` tag are completely ignored, so personal events on the same calendar are never altered.

Tagged events for that date are reconciled in three passes:

1. **Pass 1 — Exact ID set match**: Matches desired blocks whose `timetable_ids` array equals an existing event's `ids`. If `summary`, `location`, `description`, `colorId`, `transparency`, and timestamps all match, the event is recorded as `unchanged`; otherwise a `mutate update` is queued.
   - Start and end timestamps are compared via `Date.parse(a) === Date.parse(b)` so equivalent RFC3339 representations (such as `+07:00` vs `Z`) do not trigger false updates.
2. **Pass 2 — Overlapping ID set match**: Matches remaining desired blocks that share at least one `timetable_id` with an unmatched existing event. This handles partial schedule changes cleanly (for example, if Period 2 is cancelled from a merged `Period 1–2` event, the existing calendar event is updated in place to `Period 1` instead of creating a duplicate). Remaining unmatched desired blocks become `mutate create` operations.
3. **Pass 3 — Cancellations (non-destructive)**: Any existing synced event for that date that is no longer present in Vinschool's response is **never deleted**. Instead, it is updated with:
   - `summary`: prefixed with `[CANCELLED] ` (guarded against double-prefixing),
   - `colorId`: `config.colors.cancelled` (`"8"` Graphite soft grey),
   - `transparency`: `"transparent"` (Free, so cancelled classes do not block your availability).
   - If the event already has all three cancellation attributes, it is counted as `unchanged`.

All `gcalendar mutate create` and `gcalendar mutate update` calls pass `--send-updates none` and include no attendees.

### Pastel Color Selection (`pickColorId`)

`pickColorId()` checks `config.colors.subjects` via case-insensitive substring match against `course_name`. Any unmapped subject is hashed deterministically to an index in `config.colors.pastelFallbackOrder`, ensuring consistent pastel colors across runs.

---

## 6. Automated Testing

The unit test suite in `test/merge.test.mjs` (`npm test`) exercises:
- Synthetic Vinschool-shaped API payloads (including leading `\t` tabs and unpadded times).
- 5-minute morning break merging vs. 20-minute morning break splitting.
- 20-minute afternoon break merging vs. >30-minute afternoon gap splitting.
- Room/teacher mismatch boundaries and `"none"` classroom normalization.
- `computeDayDiff()` across initial creation, no-op re-runs (`Z` vs `+07:00` timestamps), room/period updates, partial cancellations, repeated full cancellations, and untagged event preservation.
