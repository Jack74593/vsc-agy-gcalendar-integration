import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { mergeDayPeriods } from "./lib/timetable.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, "config.json");

function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
}

function parseArgs(argv) {
  const opts = {
    login: false,
    cdp: null,
    date: null,
    days: null,
    out: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--login") opts.login = true;
    else if (arg === "--cdp") opts.cdp = argv[++i];
    else if (arg === "--date") opts.date = argv[++i];
    else if (arg === "--days") opts.days = Number(argv[++i]);
    else if (arg === "--out") opts.out = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function getTodayISOInTimezone(timezone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function addDaysISO(dateISO, deltaDays) {
  const [y, m, d] = dateISO.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function toVinschoolDate(dateISO) {
  const [y, m, d] = dateISO.split("-");
  return `${d}/${m}/${y}`;
}

function buildTargetDates(opts, config) {
  if (opts.date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) {
      throw new Error(`--date must be YYYY-MM-DD, got: ${opts.date}`);
    }
    return [opts.date];
  }
  const days = opts.days ?? config.daysAhead ?? 7;
  const todayISO = getTodayISOInTimezone(config.timezone);
  const result = [];
  for (let i = 0; i < days; i += 1) {
    result.push(addDaysISO(todayISO, i));
  }
  return result;
}

function findLtiFrame(pages, timetableOrigin) {
  for (const page of pages) {
    for (const frame of page.frames()) {
      const url = frame.url();
      if (url.startsWith(timetableOrigin) && url.includes("ltik=")) {
        try {
          const parsed = new URL(url);
          const ltik = parsed.searchParams.get("ltik");
          if (ltik) {
            return { page, frame, ltik };
          }
        } catch {
          // ignore malformed transient URL
        }
      }
    }
  }
  return null;
}

async function waitForLtiFrame(context, timetableOrigin, timeoutMs, lmsToolUrl = null) {
  const deadline = Date.now() + timeoutMs;
  let clickedStudentLogin = false;
  let renavigatedToTool = false;

  while (Date.now() < deadline) {
    const found = findLtiFrame(context.pages(), timetableOrigin);
    if (found) {
      return found;
    }

    for (const page of context.pages()) {
      const url = page.url();
      if (!clickedStudentLogin && /online\.vinschool\.edu\.vn\/login/i.test(url)) {
        const studentBtn = page.getByRole("button", {
          name: /student login|đăng nhập học sinh/i,
        });
        const visible = await studentBtn
          .first()
          .isVisible()
          .catch(() => false);
        if (visible) {
          clickedStudentLogin = true;
          await studentBtn
            .first()
            .click()
            .catch(() => {});
          break;
        }
      } else if (
        clickedStudentLogin &&
        !renavigatedToTool &&
        lmsToolUrl &&
        url.startsWith("https://lms.vinschool.edu.vn/") &&
        !url.includes("external_tools/236") &&
        !url.includes("/login")
      ) {
        renavigatedToTool = true;
        await page.goto(lmsToolUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
        break;
      }
    }

    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

async function verifyInfo(frame, ltik) {
  return frame.evaluate(async (token) => {
    try {
      const res = await fetch("/info", {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "include",
      });
      if (!res.ok) {
        return { ok: false, status: res.status };
      }
      const data = await res.json();
      return { ok: true, status: res.status, data };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }, ltik);
}

async function fetchDayInFrame(frame, ltik, vinschoolDate) {
  return frame.evaluate(
    async ({ token, dateStr }) => {
      const res = await fetch(
        `/gettimetable?date=${encodeURIComponent(dateStr)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          credentials: "include",
        }
      );
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        // non-JSON error body
      }
      return { ok: res.ok, status: res.status, json, rawText: text.slice(0, 300) };
    },
    { token: ltik, dateStr: vinschoolDate }
  );
}

async function runLoginMode(config) {
  fs.mkdirSync(config.profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(config.profileDir, {
    executablePath: config.chromiumPath,
    headless: false,
    viewport: { width: 1280, height: 860 },
  });
  try {
    const page = context.pages()[0] || (await context.newPage());
    console.error("Opening Vinschool Canvas in Chromium. Please sign in until the Timetable loads...");
    await page.goto(config.lmsToolUrl, { waitUntil: "domcontentloaded" });

    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      const found = findLtiFrame(context.pages(), config.timetableOrigin);
      if (found) {
        const info = await verifyInfo(found.frame, found.ltik);
        if (info.ok) {
          console.error(
            `Authenticated as ${info.data?.name ?? "student"} (${info.data?.email ?? ""}). Session saved to ${config.profileDir}.`
          );
          return;
        }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error("Timed out waiting 5 minutes for Vinschool Canvas login.");
  } finally {
    await context.close();
  }
}

async function acquireSession(opts, config) {
  if (opts.cdp) {
    const browser = await chromium.connectOverCDP(opts.cdp);
    const context = browser.contexts()[0];
    if (!context) {
      await browser.close();
      throw new Error("No browser context found on CDP endpoint.");
    }
    let found = findLtiFrame(context.pages(), config.timetableOrigin);
    let tempPage = null;
    if (!found) {
      tempPage = await context.newPage();
      await tempPage.goto(config.lmsToolUrl, { waitUntil: "domcontentloaded" });
      found = await waitForLtiFrame(
        context,
        config.timetableOrigin,
        25000,
        config.lmsToolUrl
      );
    }
    return {
      found,
      cleanup: async () => {
        if (tempPage) {
          await tempPage.close().catch(() => {});
        }
        await browser.close();
      },
    };
  }

  fs.mkdirSync(config.profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(config.profileDir, {
    executablePath: config.chromiumPath,
    headless: true,
  });
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(config.lmsToolUrl, { waitUntil: "domcontentloaded" });
  const found = await waitForLtiFrame(
    context,
    config.timetableOrigin,
    25000,
    config.lmsToolUrl
  );
  return {
    found,
    cleanup: async () => {
      await context.close();
    },
  };
}

function exitLoginRequired() {
  console.error(
    `LOGIN_REQUIRED: Canvas session expired or not initialized. Run: node ${path.join(__dirname, "fetch_timetable.mjs")} --login`
  );
  process.exit(2);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = loadConfig();

  if (opts.login) {
    await runLoginMode(config);
    return;
  }

  const targetDates = buildTargetDates(opts, config);
  const { found, cleanup } = await acquireSession(opts, config);

  let output;
  try {
    if (!found) {
      await cleanup();
      exitLoginRequired();
    }

    const info = await verifyInfo(found.frame, found.ltik);
    if (!info.ok) {
      await cleanup();
      if (info.status === 401 || info.status === 403) {
        exitLoginRequired();
      }
      throw new Error(`Failed to verify /info: ${JSON.stringify(info)}`);
    }

    const days = [];
    for (const dateISO of targetDates) {
      const vinschoolDate = toVinschoolDate(dateISO);
      const res = await fetchDayInFrame(found.frame, found.ltik, vinschoolDate);
      if (!res.ok || !res.json || res.json.success !== true) {
        if (res.status === 401 || res.status === 403) {
          await cleanup();
          exitLoginRequired();
        }
        throw new Error(
          `Failed /gettimetable for ${vinschoolDate} (HTTP ${res.status}): ${res.rawText}`
        );
      }
      const rawItems = Array.isArray(res.json.data) ? res.json.data : [];
      const blocks = mergeDayPeriods(
        rawItems,
        config.mergeRules,
        config.excludeCourses
      );
      days.push({
        dateISO,
        vinschoolDate,
        rawCount: rawItems.length,
        blocks,
      });
    }

    output = {
      fetchedAt: new Date().toISOString(),
      timezone: config.timezone,
      student: {
        name: info.data?.name ?? null,
        email: info.data?.email ?? null,
      },
      days,
    };
  } finally {
    await cleanup().catch(() => {});
  }

  const jsonStr = JSON.stringify(output, null, 2);
  if (opts.out) {
    fs.writeFileSync(opts.out, `${jsonStr}\n`, "utf8");
  } else {
    process.stdout.write(`${jsonStr}\n`);
  }
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
