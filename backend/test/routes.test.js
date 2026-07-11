"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { _internals } = require("../routes");
const { _internals: autoMailInternals } = require("../autoMail");

test("normalizeScheduleDate returns TBA for TBA values", () => {
  assert.equal(_internals.normalizeScheduleDate("TBA"), "TBA");
  assert.equal(_internals.normalizeScheduleDate(" tba "), "TBA");
});

test("normalizeScheduleDate returns YYYY-MM-DD for Date values", () => {
  assert.equal(_internals.normalizeScheduleDate(new Date("2026-07-08T09:30:00.000Z")), "2026-07-08");
});

test("normalizeScheduleDate slices legacy timestamp text to YYYY-MM-DD", () => {
  assert.equal(_internals.normalizeScheduleDate("2026-07-08 00:00:00+08"), "2026-07-08");
  assert.equal(_internals.normalizeScheduleDate("2026-07-08T00:00:00.000Z"), "2026-07-08");
});

test("autoMailErrorResponse preserves expected status errors", () => {
  const error = new Error("SMTP_USER and SMTP_PASS must be configured before sending mail.");
  error.statusCode = 500;

  assert.deepEqual(_internals.autoMailErrorResponse(error), {
    status: 500,
    message: "SMTP_USER and SMTP_PASS must be configured before sending mail."
  });
});

test("autoMailErrorResponse maps SMTP transport errors to bad gateway", () => {
  const error = new Error("Invalid login");
  error.code = "EAUTH";

  assert.deepEqual(_internals.autoMailErrorResponse(error), {
    status: 502,
    message: "Mail server error: Invalid login"
  });
});

test("autoMailErrorResponse maps SMTP timeout messages to bad gateway", () => {
  const error = new Error("Connection timed out");

  assert.deepEqual(_internals.autoMailErrorResponse(error), {
    status: 502,
    message: "Mail server timeout: Connection timed out"
  });
});

test("firstBodyValue keeps frontend email aliases from falling back to defaults", () => {
  assert.equal(
    autoMailInternals.firstBodyValue({ bossMail: "tester@example.com" }, ["bossEmail", "boss_email", "bossMail"], "default@example.com"),
    "tester@example.com"
  );
});

test("normalizeEmailList accepts comma and semicolon separated mail lists", () => {
  assert.equal(
    autoMailInternals.normalizeEmailList(" one@example.com; two@example.com,three@example.com "),
    "one@example.com, two@example.com, three@example.com"
  );
});
