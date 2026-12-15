/**
 * Pure timetable normalization, period merging, pastel color selection,
 * and idempotent Google Calendar diff computation.
 */

const SYNC_MARKER_RE = /\[vinschool-sync:date=(\d{4}-\d{2}-\d{2});ids=([0-9,]+)\]/;
const CANCELLED_PREFIX = "[CANCELLED] ";

/**
 * Parse a "H:MM-H:MM" or "HH:MM-HH:MM" time range string into minutes and zero-padded HH:MM.
 */
export function parseTimeRange(timeFrame) {
  const match = String(timeFrame ?? "")
    .trim()
    .match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) {
    throw new Error(`Invalid time_frame format: ${JSON.stringify(timeFrame)}`);
  }
  const sh = Number(match[1]);
  const sm = Number(match[2]);
  const eh = Number(match[3]);
  const em = Number(match[4]);
  if (sh > 23 || eh > 23 || sm > 59 || em > 59) {
    throw new Error(`Out-of-range time_frame: ${JSON.stringify(timeFrame)}`);
  }
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  if (endMin < startMin) {
    throw new Error(`End time precedes start time: ${JSON.stringify(timeFrame)}`);
  }
  const pad2 = (n) => String(n).padStart(2, "0");
  return {
    startMin,
    endMin,
    startHHMM: `${pad2(sh)}:${pad2(sm)}`,
    endHHMM: `${pad2(eh)}:${pad2(em)}`,
  };
}

/**
 * Clean raw course names (strips tabs, trailing grade/section codes like "-11-01",
 * and normalizes "A Level" to "A-Level").
 */
export function formatCourseName(courseName) {
  return String(courseName ?? "")
    .trim()
    .replace(/-\d+-\d+$/, "")
    .trim()
    .replace(/^A\s+Level\b/i, "A-Level");
}

/**
 * Normalize classroom strings into compact room codes, treating "none" as empty.
 */
export function normalizeClassroom(classroom) {
  const trimmed = String(classroom ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "none") {
    return "";
  }
  const roomParen = trimmed.match(/^ROOM\.?\s*([^(]+?)\s*\(([^)]+)\)$/i);
  if (roomParen) {
    return `${roomParen[1].trim()}-${roomParen[2].trim()}`;
  }
  const moving =
    trimmed.match(/^MOVING\s+(\d+)\s*-\s*(.+)$/i) ||
    trimmed.match(/^MOVING\s+(\d+)\s*\(([^)]+)\)$/i);
  if (moving) {
    return `MV${moving[1]}-${moving[2].trim()}`;
  }
  const roomPlain = trimmed.match(/^ROOM\.?\s*(.+)$/i);
  if (roomPlain) {
    return roomPlain[1].trim();
  }
  return trimmed;
}

/**
 * Normalize one raw Vinschool /gettimetable item (strips leading tabs, cleans names/rooms, parses times).
 */
export function normalizeItem(raw) {
  const time = parseTimeRange(raw.time_frame);
  return {
    teacher_classification: String(raw.teacher_classification ?? "").trim(),
    timetable_period_id: raw.timetable_period_id ?? null,
    period_index_order: Number(raw.period_index_order ?? 0),
    period_name: String(raw.period_name ?? "").trim(),
    time_frame: String(raw.time_frame ?? "").trim(),
    course_name: formatCourseName(raw.course_name),
    course_id: raw.course_id ?? null,
    timetable_id: Number(raw.timetable_id),
    classroom: normalizeClassroom(raw.classroom),
    teacher: String(raw.teacher ?? "").trim(),
    ...time,
  };
}

function buildPeriodLabel(periods) {
  if (periods.length === 1) {
    return periods[0].period_name;
  }
  const first = periods[0].period_name;
  const last = periods[periods.length - 1].period_name;
  const firstMatch = first.match(/^Period\s+(.+)$/i);
  const lastMatch = last.match(/^Period\s+(.+)$/i);
  if (firstMatch && lastMatch) {
    return `Period ${firstMatch[1]}–${lastMatch[1]}`;
  }
  return `${first}–${last}`;
}

function canMerge(prevBlock, nextItem, mergeRules) {
  const lastPeriod = prevBlock.periods[prevBlock.periods.length - 1];
  if (
    prevBlock.course_name !== nextItem.course_name ||
    prevBlock.classroom !== nextItem.classroom ||
    prevBlock.teacher !== nextItem.teacher
  ) {
    return false;
  }
  const gap = nextItem.startMin - lastPeriod.endMin;
  if (gap < 0) {
    return false;
  }
  const afternoonStartMin = (mergeRules.afternoonStartHour ?? 13) * 60;
  const bothAfternoon =
    lastPeriod.startMin >= afternoonStartMin &&
    nextItem.startMin >= afternoonStartMin;
  const maxGap = bothAfternoon
    ? (mergeRules.afternoonMaxGapMinutes ?? 30)
    : (mergeRules.morningMaxGapMinutes ?? 10);
  return gap <= maxGap;
}

function isCourseExcluded(courseName, excludeCourses = []) {
  const lower = String(courseName ?? "").toLowerCase();
  return (excludeCourses ?? []).some((pattern) => {
    const p = String(pattern ?? "").trim().toLowerCase();
    return p.length > 0 && lower.includes(p);
  });
}

/**
 * Merge adjacent periods on a single day according to morning/afternoon gap rules.
 */
export function mergeDayPeriods(rawItems, mergeRules = {}, excludeCourses = []) {
  const normalized = (rawItems ?? [])
    .map(normalizeItem)
    .filter((item) => !isCourseExcluded(item.course_name, excludeCourses))
    .sort(
      (a, b) =>
        a.startMin - b.startMin ||
        a.period_index_order - b.period_index_order ||
        a.timetable_id - b.timetable_id
    );

  const blocks = [];
  for (const item of normalized) {
    const prev = blocks[blocks.length - 1];
    if (prev && canMerge(prev, item, mergeRules)) {
      prev.periods.push(item);
      prev.endMin = item.endMin;
      prev.endHHMM = item.endHHMM;
    } else {
      blocks.push({
        course_name: item.course_name,
        course_id: item.course_id,
        classroom: item.classroom,
        teacher: item.teacher,
        teacher_classification: item.teacher_classification,
        startMin: item.startMin,
        endMin: item.endMin,
        startHHMM: item.startHHMM,
        endHHMM: item.endHHMM,
        periods: [item],
      });
    }
  }

  return blocks.map((block) => ({
    ...block,
    periodLabel: buildPeriodLabel(block.periods),
    timetable_ids: [...new Set(block.periods.map((p) => p.timetable_id))].sort(
      (a, b) => a - b
    ),
  }));
}

/**
 * Pick a pastel Google Calendar color ID for a course name.
 */
export function pickColorId(courseName, colorsConfig = {}) {
  const lower = String(courseName ?? "").toLowerCase();
  const subjects = colorsConfig.subjects ?? {};
  for (const [needle, colorId] of Object.entries(subjects)) {
    if (lower.includes(needle.toLowerCase())) {
      return String(colorId);
    }
  }
  const fallback = colorsConfig.pastelFallbackOrder ?? ["1", "5", "6", "3", "2", "4"];
  let hash = 0;
  for (let i = 0; i < lower.length; i += 1) {
    hash = (hash * 31 + lower.charCodeAt(i)) >>> 0;
  }
  return String(fallback[hash % fallback.length]);
}

/**
 * Build the canonical Google Calendar event payload for one merged timetable block.
 */
export function buildEventPayload(dateISO, block, config) {
  const tzOffset = config.tzOffset ?? "+07:00";
  const lecturerLine = block.teacher
    ? `${block.teacher}${block.teacher_classification ? ` (${block.teacher_classification})` : ""}`
    : "Unknown";
  const periodBreakdown = block.periods
    .map((p) => `${p.period_name} (${p.time_frame})`)
    .join(", ");

  const lines = [
    `Lecturer: ${lecturerLine}`,
    `Periods: ${periodBreakdown}`,
    `Room: ${block.classroom || "TBA"}`,
  ];
  if (block.course_id != null) {
    lines.push(`Course ID: ${block.course_id}`);
  }
  lines.push("");
  lines.push(`[vinschool-sync:date=${dateISO};ids=${block.timetable_ids.join(",")}]`);

  const summary = block.teacher
    ? `${block.course_name} [${block.teacher}]`
    : block.course_name;

  return {
    summary,
    start: `${dateISO}T${block.startHHMM}:00${tzOffset}`,
    end: `${dateISO}T${block.endHHMM}:00${tzOffset}`,
    location: block.classroom,
    colorId: pickColorId(block.course_name, config.colors),
    transparency: "opaque",
    description: lines.join("\n"),
    timetable_ids: block.timetable_ids,
  };
}

/**
 * Extract the Vinschool sync tag from an existing Google Calendar event description.
 */
export function parseSyncMarker(description) {
  const match = String(description ?? "").match(SYNC_MARKER_RE);
  if (!match) {
    return null;
  }
  const ids = match[2]
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  if (ids.length === 0) {
    return null;
  }
  return {
    date: match[1],
    ids,
  };
}

function getEventTime(field) {
  if (!field) return "";
  if (typeof field === "string") return field;
  return field.dateTime ?? field.date ?? "";
}

function sameTimestamp(a, b) {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) {
    return a === b;
  }
  return ta === tb;
}

function sameIdSet(a, b) {
  if (a.length !== b.length) return false;
  return a.every((v, idx) => v === b[idx]);
}

function hasIdOverlap(a, b) {
  const setB = new Set(b);
  return a.some((v) => setB.has(v));
}

function payloadsEqual(desired, existing) {
  const existingTransparency = existing.transparency || "opaque";
  return (
    (existing.summary ?? "") === desired.summary &&
    (existing.location ?? "") === (desired.location ?? "") &&
    (existing.description ?? "") === desired.description &&
    String(existing.colorId ?? "") === String(desired.colorId ?? "") &&
    existingTransparency === desired.transparency &&
    sameTimestamp(getEventTime(existing.start), desired.start) &&
    sameTimestamp(getEventTime(existing.end), desired.end)
  );
}

/**
 * Compute idempotent creates, updates, cancellations, and unchanged events for one day.
 */
export function computeDayDiff(dateISO, desiredBlocks, existingGcalEvents, config) {
  const desiredPayloads = desiredBlocks.map((b) => buildEventPayload(dateISO, b, config));
  const syncedExisting = [];

  for (const ev of existingGcalEvents ?? []) {
    const marker = parseSyncMarker(ev.description);
    if (marker && marker.date === dateISO) {
      syncedExisting.push({ event: ev, marker });
    }
  }

  const usedExistingIds = new Set();
  const creates = [];
  const updates = [];
  const cancellations = [];
  const unchanged = [];

  // Pass 1: exact timetable_ids match
  const unmatchedDesired = [];
  for (const desired of desiredPayloads) {
    const match = syncedExisting.find(
      (entry) =>
        !usedExistingIds.has(entry.event.id) &&
        sameIdSet(entry.marker.ids, desired.timetable_ids)
    );
    if (match) {
      usedExistingIds.add(match.event.id);
      if (payloadsEqual(desired, match.event)) {
        unchanged.push({ eventId: match.event.id, summary: desired.summary });
      } else {
        updates.push({ eventId: match.event.id, payload: desired });
      }
    } else {
      unmatchedDesired.push(desired);
    }
  }

  // Pass 2: overlapping timetable_ids match (handles partial merge/split/cancel)
  for (const desired of unmatchedDesired) {
    const match = syncedExisting.find(
      (entry) =>
        !usedExistingIds.has(entry.event.id) &&
        hasIdOverlap(entry.marker.ids, desired.timetable_ids)
    );
    if (match) {
      usedExistingIds.add(match.event.id);
      if (payloadsEqual(desired, match.event)) {
        unchanged.push({ eventId: match.event.id, summary: desired.summary });
      } else {
        updates.push({ eventId: match.event.id, payload: desired });
      }
    } else {
      creates.push({ payload: desired });
    }
  }

  // Pass 3: remaining unmatched synced events -> mark [CANCELLED]
  const cancelledColor = String(config.colors?.cancelled ?? "8");
  for (const entry of syncedExisting) {
    if (usedExistingIds.has(entry.event.id)) {
      continue;
    }
    const ev = entry.event;
    const currentSummary = ev.summary ?? "";
    const targetSummary = currentSummary.startsWith(CANCELLED_PREFIX)
      ? currentSummary
      : `${CANCELLED_PREFIX}${currentSummary}`;
    const currentTransparency = ev.transparency || "opaque";
    const alreadyCancelled =
      currentSummary.startsWith(CANCELLED_PREFIX) &&
      String(ev.colorId ?? "") === cancelledColor &&
      currentTransparency === "transparent";

    if (alreadyCancelled) {
      unchanged.push({ eventId: ev.id, summary: currentSummary });
    } else {
      cancellations.push({
        eventId: ev.id,
        payload: {
          summary: targetSummary,
          colorId: cancelledColor,
          transparency: "transparent",
        },
      });
    }
  }

  return { creates, updates, cancellations, unchanged };
}
