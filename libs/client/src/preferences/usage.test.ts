import assert from "node:assert/strict";
import { test } from "node:test";
import { period, ranges, readings } from "./aggregate.ts";

const now = +new Date(2026, 11, 17, 14, 15);
const meter = {
  pool: "team",
  id: "week",
  label: "Weekly",
  status: null,
  percent: 32,
  unit: null,
  remaining: null,
  resetsAt: null,
};
const row = (time: number, percent: number | null) => ({
  time,
  provider: "example",
  meters: [{ ...meter, percent }],
});
test("Limit history uses the latest snapshot and keeps unknown periods distinct from zero", () => {
  for (const range of ranges) {
    const { start, dates } = period(range, now);
    const values = readings(
      [
        row(start - 1, 10),
        row(start, 0),
        row(+dates[2]!, 42),
        row(+dates[2]! + 1, 47),
        row(+dates[3]!, 69),
        row(+dates[3]! + 1, null),
        row(now, 3),
        row(now + 1, 15),
      ],
      meter,
      range,
      now,
    ).map((b) => b.value);
    assert.equal(values.length, parseInt(range, 10));
    assert.deepEqual(values.slice(0, 5), [0, null, 47, null, null]);
    assert.equal(values.at(-1), 3);
    assert.ok(readings([], meter, range, now).every((b) => b.value === null));
  }
});
test("A changed or missing meter never borrows another allowance", () => {
  const values = readings(
    [
      row(now - 1, 50),
      {
        ...row(now, 10),
        meters: [
          { ...meter, pool: "other" },
          { ...meter, id: "other" },
        ],
      },
    ],
    meter,
    "24h",
    now,
  );
  assert.equal(values.at(-1)?.value, null);
});
