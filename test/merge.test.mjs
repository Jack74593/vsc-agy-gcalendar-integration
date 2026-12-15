import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatCourseName,
  mergeDayPeriods,
  buildEventPayload,
  computeDayDiff,
  normalizeClassroom,
} from "../lib/timetable.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "config.example.json"), "utf8")
);

const DAY_1_RAW = [
  {
    teacher_classification: "GV",
    timetable_period_id: 101,
    period_index_order: 1,
    period_name: "Period 1",
    time_frame: "8:00-8:45",
    course_name: "\tA Level Psychology-11-01",
    course_id: 100001,
    timetable_id: 900001,
    classroom: "MOVING 1-A102",
    teacher: "Jane Doe",
  },
  {
    teacher_classification: "GV",
    timetable_period_id: 102,
    period_index_order: 2,
    period_name: "Period 2",
    time_frame: "8:50-9:35",
    course_name: "\tA Level Psychology-11-01",
    course_id: 100001,
    timetable_id: 900002,
    classroom: "MOVING 1-A102",
    teacher: "Jane Doe",
  },
  {
    teacher_classification: "GV",
    timetable_period_id: 103,
    period_index_order: 3,
    period_name: "Period 3",
    time_frame: "9:55-10:40",
    course_name: "A Level Ngữ văn-11-02",
    course_id: 100002,
    timetable_id: 900003,
    classroom: "ROOM.10A2(A102)",
    teacher: "Alex Nguyen",
  },
  {
    teacher_classification: "GV",
    timetable_period_id: 104,
    period_index_order: 4,
    period_name: "Period 4",
    time_frame: "10:45-11:30",
    course_name: "A Level Ngữ văn-11-02",
    course_id: 100002,
    timetable_id: 900004,
    classroom: "ROOM.10A2(A102)",
    teacher: "Alex Nguyen",
  },
  {
    teacher_classification: "GV",
    timetable_period_id: 105,
    period_index_order: 5,
    period_name: "Period 5S",
    time_frame: "11:35-12:20",
    course_name: "\tA Level Business-11-01",
    course_id: 100003,
    timetable_id: 900005,
    classroom: "ROOM.10A3(A103)",
    teacher: "Sam Taylor",
  },
];

const DAY_2_RAW = [
  {
    teacher_classification: "GV",
    timetable_period_id: 101,
    period_index_order: 1,
    period_name: "Period 1",
    time_frame: "8:00-8:45",
    course_name: "\tA Level Business-11-01",
    course_id: 100003,
    timetable_id: 900006,
    classroom: "ROOM.10A3(A103)",
    teacher: "Sam Taylor",
  },
  {
    teacher_classification: "GV",
    timetable_period_id: 102,
    period_index_order: 2,
    period_name: "Period 2",
    time_frame: "8:50-9:35",
    course_name: "\tA Level Business-11-01",
    course_id: 100003,
    timetable_id: 900007,
    classroom: "ROOM.10A3(A103)",
    teacher: "Sam Taylor",
  },
  {
    teacher_classification: "GV",
    timetable_period_id: 103,
    period_index_order: 3,
    period_name: "Period 3",
    time_frame: "9:55-10:40",
    course_name: "\tA Level Business-11-01",
    course_id: 100003,
    timetable_id: 900008,
    classroom: "ROOM.10A3(A103)",
    teacher: "Sam Taylor",
  },
  {
    teacher_classification: "GV",
    timetable_period_id: 106,
    period_index_order: 6,
    period_name: "Period 6",
    time_frame: "13:35-14:20",
    course_name: "\tA Level Psychology-11-01",
    course_id: 100001,
    timetable_id: 900009,
    classroom: "MOVING 1-A102",
    teacher: "Jane Doe",
  },
  {
    teacher_classification: "GV",
    timetable_period_id: 107,
    period_index_order: 7,
    period_name: "Period 7",
    time_frame: "14:40-15:25",
    course_name: "\tA Level Psychology-11-01",
    course_id: 100001,
    timetable_id: 900010,
    classroom: "MOVING 1-A102",
    teacher: "Jane Doe",
  },
];

test("merges 5-min morning breaks, formats titles/rooms, and assigns pastel colors", () => {
  const blocks = mergeDayPeriods(DAY_1_RAW, config.mergeRules);
  assert.equal(blocks.length, 3);

  const p1 = buildEventPayload("2026-09-01", blocks[0], config);
  assert.equal(p1.summary, "A-Level Psychology [Jane Doe]");
  assert.equal(p1.start, "2026-09-01T08:00:00+07:00");
  assert.equal(p1.end, "2026-09-01T09:35:00+07:00");
  assert.equal(p1.colorId, "4");
  assert.equal(p1.location, "MV1-A102");
  assert.deepEqual(p1.timetable_ids, [900001, 900002]);

  const p2 = buildEventPayload("2026-09-01", blocks[1], config);
  assert.equal(p2.summary, "A-Level Ngữ văn [Alex Nguyen]");
  assert.equal(p2.start, "2026-09-01T09:55:00+07:00");
  assert.equal(p2.end, "2026-09-01T11:30:00+07:00");
  assert.equal(p2.location, "10A2-A102");
  assert.equal(p2.colorId, "3");

  const p3 = buildEventPayload("2026-09-01", blocks[2], config);
  assert.equal(p3.summary, "A-Level Business [Sam Taylor]");
  assert.equal(p3.start, "2026-09-01T11:35:00+07:00");
  assert.equal(p3.end, "2026-09-01T12:20:00+07:00");
  assert.equal(p3.location, "10A3-A103");
  assert.equal(p3.colorId, "2");
});

test("splits 20-min morning break but merges 20-min afternoon break", () => {
  const blocks = mergeDayPeriods(DAY_2_RAW, config.mergeRules);
  assert.equal(blocks.length, 3);

  const morning1 = buildEventPayload("2026-09-02", blocks[0], config);
  assert.equal(morning1.summary, "A-Level Business [Sam Taylor]");
  assert.equal(morning1.start, "2026-09-02T08:00:00+07:00");
  assert.equal(morning1.end, "2026-09-02T09:35:00+07:00");
  assert.equal(morning1.location, "10A3-A103");

  const morning2 = buildEventPayload("2026-09-02", blocks[1], config);
  assert.equal(morning2.summary, "A-Level Business [Sam Taylor]");
  assert.equal(morning2.start, "2026-09-02T09:55:00+07:00");
  assert.equal(morning2.end, "2026-09-02T10:40:00+07:00");

  const afternoon = buildEventPayload("2026-09-02", blocks[2], config);
  assert.equal(afternoon.summary, "A-Level Psychology [Jane Doe]");
  assert.equal(afternoon.start, "2026-09-02T13:35:00+07:00");
  assert.equal(afternoon.end, "2026-09-02T15:25:00+07:00");
  assert.equal(afternoon.location, "MV1-A102");
  assert.equal(afternoon.colorId, "4");
  assert.deepEqual(afternoon.timetable_ids, [900009, 900010]);
});

test("room/teacher mismatch, >30-min afternoon gap, and course/classroom normalization", () => {
  assert.equal(formatCourseName("\tA Level Psychology-11-01"), "A-Level Psychology");
  assert.equal(formatCourseName("A Level Economics-11-01"), "A-Level Economics");
  assert.equal(normalizeClassroom("none"), "");
  assert.equal(normalizeClassroom(" None "), "");
  assert.equal(normalizeClassroom("ROOM.10A1(A101)"), "10A1-A101");
  assert.equal(normalizeClassroom("ROOM.10A2(A102)"), "10A2-A102");
  assert.equal(normalizeClassroom("ROOM.10A3(A103)"), "10A3-A103");
  assert.equal(normalizeClassroom("MOVING 1-A102"), "MV1-A102");

  const items = [
    {
      period_index_order: 6,
      period_name: "Period 6",
      time_frame: "13:35-14:20",
      course_name: "A Level Psychology-11-01",
      timetable_id: 1,
      classroom: "none",
      teacher: "Jane Doe",
    },
    {
      period_index_order: 7,
      period_name: "Period 7",
      time_frame: "14:40-15:25",
      course_name: "A Level Psychology-11-01",
      timetable_id: 2,
      classroom: "A104",
      teacher: "Jane Doe",
    },
    {
      period_index_order: 8,
      period_name: "Period 8",
      time_frame: "15:30-16:15",
      course_name: "A Level Psychology-11-01",
      timetable_id: 3,
      classroom: "A104",
      teacher: "Other Teacher",
    },
    {
      period_index_order: 9,
      period_name: "Period 9",
      time_frame: "17:00-17:45",
      course_name: "A Level Psychology-11-01",
      timetable_id: 4,
      classroom: "A104",
      teacher: "Other Teacher",
    },
  ];
  const blocks = mergeDayPeriods(items, config.mergeRules);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].classroom, "");
});

test("computeDayDiff is idempotent, handles updates/partial cancels/full cancels, and ignores untagged events", () => {
  const blocks = mergeDayPeriods(DAY_1_RAW, config.mergeRules);

  // 1. Empty calendar -> creates 3
  const diff1 = computeDayDiff("2026-09-01", blocks, [], config);
  assert.equal(diff1.creates.length, 3);
  assert.equal(diff1.updates.length, 0);
  assert.equal(diff1.cancellations.length, 0);

  // Simulate existing GCal events (using Z timestamp format to verify Date.parse equality)
  const existing = diff1.creates.map((c, idx) => ({
    id: `ev_${idx}`,
    summary: c.payload.summary,
    location: c.payload.location,
    description: c.payload.description,
    colorId: c.payload.colorId,
    transparency: c.payload.transparency,
    start: { dateTime: new Date(c.payload.start).toISOString() },
    end: { dateTime: new Date(c.payload.end).toISOString() },
  }));
  existing.push({
    id: "personal_ev",
    summary: "Dentist",
    description: "Not synced",
    start: { dateTime: "2026-09-01T16:00:00+07:00" },
    end: { dateTime: "2026-09-01T17:00:00+07:00" },
  });

  // 2. Re-run -> all 3 unchanged, personal_ev untouched
  const diff2 = computeDayDiff("2026-09-01", blocks, existing, config);
  assert.equal(diff2.creates.length, 0);
  assert.equal(diff2.updates.length, 0);
  assert.equal(diff2.cancellations.length, 0);
  assert.equal(diff2.unchanged.length, 3);

  // 3. Partial cancel (Period 2 dropped) + room change on Ngữ văn
  const partialRaw = DAY_1_RAW.filter((r) => r.timetable_id !== 900002).map((r) =>
    r.timetable_id === 900003 || r.timetable_id === 900004
      ? { ...r, classroom: "ROOM.NEW" }
      : r
  );
  const partialBlocks = mergeDayPeriods(partialRaw, config.mergeRules);
  const diff3 = computeDayDiff("2026-09-01", partialBlocks, existing, config);
  assert.equal(diff3.creates.length, 0);
  assert.equal(diff3.updates.length, 2);
  assert.equal(diff3.cancellations.length, 0);
  assert.equal(diff3.unchanged.length, 1);

  // 4. Full cancellation of Business Period 5S
  const noBusinessBlocks = mergeDayPeriods(
    DAY_1_RAW.filter((r) => r.timetable_id !== 900005),
    config.mergeRules
  );
  const diff4 = computeDayDiff("2026-09-01", noBusinessBlocks, existing, config);
  assert.equal(diff4.cancellations.length, 1);
  assert.equal(diff4.cancellations[0].eventId, "ev_2");
  assert.equal(
    diff4.cancellations[0].payload.summary,
    "[CANCELLED] A-Level Business [Sam Taylor]"
  );
  assert.equal(diff4.cancellations[0].payload.colorId, "8");
  assert.equal(diff4.cancellations[0].payload.transparency, "transparent");

  // 5. Re-run after cancellation -> already cancelled event stays unchanged (no double prefix)
  const existingAfterCancel = existing.map((e) =>
    e.id === "ev_2"
      ? {
          ...e,
          summary: diff4.cancellations[0].payload.summary,
          colorId: "8",
          transparency: "transparent",
        }
      : e
  );
  const diff5 = computeDayDiff("2026-09-01", noBusinessBlocks, existingAfterCancel, config);
  assert.equal(diff5.creates.length, 0);
  assert.equal(diff5.updates.length, 0);
  assert.equal(diff5.cancellations.length, 0);
  assert.equal(diff5.unchanged.length, 3);
});

test("excludeCourses filters out matching courses case-insensitively", () => {
  const withLunch = [
    ...DAY_1_RAW,
    {
      teacher_classification: "GV",
      timetable_period_id: 199,
      period_index_order: 6,
      period_name: "Trưa",
      time_frame: "12:50-13:30",
      course_name: "Trông trưa-11B2",
      course_id: 999999,
      timetable_id: 900999,
      classroom: "none",
      teacher: "Staff Member",
    },
  ];
  const blocks = mergeDayPeriods(withLunch, config.mergeRules, config.excludeCourses);
  assert.equal(blocks.length, 3);
  assert.equal(
    blocks.some((b) => b.course_name.toLowerCase().includes("trông trưa")),
    false
  );
});
