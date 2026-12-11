import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeDayDiff } from "./lib/timetable.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, "config.json");

function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
}

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    cdp: null,
    date: null,
    days: null,
    input: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--cdp") opts.cdp = argv[++i];
    else if (arg === "--date") opts.date = argv[++i];
    else if (arg === "--days") opts.days = Number(argv[++i]);
    else if (arg === "--input") opts.input = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function fetchTimetableData(opts) {
  if (opts.input) {
    return JSON.parse(fs.readFileSync(opts.input, "utf8"));
  }
  const args = [path.join(__dirname, "fetch_timetable.mjs")];
  if (opts.cdp) args.push("--cdp", opts.cdp);
  if (opts.date) args.push("--date", opts.date);
  if (opts.days != null) args.push("--days", String(opts.days));

  try {
    const stdout = execFileSync(process.execPath, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
    return JSON.parse(stdout);
  } catch (err) {
    if (typeof err?.status === "number" && err.status === 2) {
      process.exit(2);
    }
    throw err;
  }
}

function runGcal(args) {
  return execFileSync("gcalendar", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function listExistingEvents(calendarId, dateISO, timezone) {
  const out = runGcal([
    "readonly",
    "events",
    "--cal",
    calendarId,
    "--date",
    dateISO,
    "--max",
    "50",
    "--timezone",
    timezone,
    "--json",
  ]);
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [];
}

function createEvent(calendarId, timezone, payload) {
  const args = [
    "mutate",
    "create",
    "--cal",
    calendarId,
    "--timezone",
    timezone,
    "--summary",
    payload.summary,
    "--description",
    payload.description,
    "--start",
    payload.start,
    "--end",
    payload.end,
    "--color",
    String(payload.colorId),
    "--transparency",
    payload.transparency || "opaque",
    "--send-updates",
    "none",
  ];
  if (payload.location) {
    args.push("--location", payload.location);
  }
  return runGcal(args).trim();
}

function updateEvent(calendarId, timezone, eventId, payload, isCancellation = false) {
  const args = [
    "mutate",
    "update",
    eventId,
    "--cal",
    calendarId,
    "--timezone",
    timezone,
    "--summary",
    payload.summary,
    "--color",
    String(payload.colorId),
    "--transparency",
    payload.transparency || "opaque",
    "--send-updates",
    "none",
  ];
  if (!isCancellation) {
    args.push(
      "--description",
      payload.description,
      "--location",
      payload.location ?? "",
      "--start",
      payload.start,
      "--end",
      payload.end
    );
  }
  return runGcal(args).trim();
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const timetable = fetchTimetableData(opts);

  const summary = {
    dryRun: opts.dryRun,
    calendarId: config.calendarId,
    calendarName: config.calendarName,
    timezone: config.timezone,
    student: timetable.student,
    totals: { created: 0, updated: 0, cancelled: 0, unchanged: 0 },
    days: [],
  };

  for (const day of timetable.days) {
    const existing = listExistingEvents(config.calendarId, day.dateISO, config.timezone);
    const diff = computeDayDiff(day.dateISO, day.blocks, existing, config);

    const dayReport = {
      dateISO: day.dateISO,
      rawCount: day.rawCount,
      blockCount: day.blocks.length,
      created: [],
      updated: [],
      cancelled: [],
      unchanged: diff.unchanged.map((u) => u.summary),
    };

    for (const item of diff.creates) {
      if (opts.dryRun) {
        dayReport.created.push({ summary: item.payload.summary, start: item.payload.start, end: item.payload.end, colorId: item.payload.colorId, location: item.payload.location });
      } else {
        const res = createEvent(config.calendarId, config.timezone, item.payload);
        dayReport.created.push({ summary: item.payload.summary, result: res });
      }
    }

    for (const item of diff.updates) {
      if (opts.dryRun) {
        dayReport.updated.push({ eventId: item.eventId, summary: item.payload.summary });
      } else {
        const res = updateEvent(config.calendarId, config.timezone, item.eventId, item.payload, false);
        dayReport.updated.push({ eventId: item.eventId, summary: item.payload.summary, result: res });
      }
    }

    for (const item of diff.cancellations) {
      if (opts.dryRun) {
        dayReport.cancelled.push({ eventId: item.eventId, summary: item.payload.summary });
      } else {
        const res = updateEvent(config.calendarId, config.timezone, item.eventId, item.payload, true);
        dayReport.cancelled.push({ eventId: item.eventId, summary: item.payload.summary, result: res });
      }
    }

    summary.totals.created += dayReport.created.length;
    summary.totals.updated += dayReport.updated.length;
    summary.totals.cancelled += dayReport.cancelled.length;
    summary.totals.unchanged += dayReport.unchanged.length;
    summary.days.push(dayReport);
  }

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

try {
  main();
} catch (err) {
  console.error(err?.stderr || err?.stack || String(err));
  process.exit(1);
}
