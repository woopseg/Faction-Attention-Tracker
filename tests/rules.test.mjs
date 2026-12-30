import test from "node:test";
import assert from "node:assert/strict";
import { failurePenalty, resolveTraceCheck, attentionBand, DEFAULT_FAILURE_TABLE } from "../scripts/rules.mjs";

const penalties = { unknown: 1, rumors: 2, identifying: 3, watching: 5, search: 7, opposition: 9, priority: 12 };

test("every value from 0 to 100 resolves, with the penalty of the band shown", () => {
  for (let i = 0; i <= 10000; i++) {
    const v = i / 100;
    assert.equal(failurePenalty(v), penalties[attentionBand(v)], `at ${v}`);
  }
});

test("whole numbers keep their old penalty", () => {
  for (let v = 0; v <= 100; v++) {
    assert.equal(failurePenalty(v), DEFAULT_FAILURE_TABLE.find((r) => v >= r.min && v <= r.max).value);
  }
});

test("a failed check between two bands can be confirmed", () => {
  const r = resolveTraceCheck({ participants: [{ status: "submitted", sl: -2 }], attention: 9.5 });
  assert.equal(r.success, false);
  assert.equal(r.delta, 2);
});

test("row order does not matter; critical failures still double", () => {
  const table = [...DEFAULT_FAILURE_TABLE].reverse();
  assert.equal(failurePenalty(5, table), 1);
  assert.equal(failurePenalty(24.5, table, { critical: true }), 6);
});
