import assert from "node:assert/strict";
import { test } from "node:test";
import { labelQuery, labelToken, nextLabelColor } from "./labels.ts";

const labels = ["CI", "Build checks", "ביקורת"].map((name, index) => ({
  name,
  id: String(index),
  color: "#9771ee",
  revision: "r",
  description: "",
}));
test("label filters preserve thread text and match exact names and exclusions", () => {
  const q = labelQuery('release label:ci label:"Build checks" -label:ביקורת', labels);
  assert.equal(q.text, "release");
  assert.equal(labelQuery("release label:CI checks", labels).text, "release checks");
  assert.equal(
    labelQuery('release label:CI label:"Build checks" checks', labels).text,
    "release checks",
  );
  assert.equal(q.matches(["0", "1"]), true);
  assert.equal(q.matches(["0"]), false);
  assert.equal(q.matches(["0", "1", "2"]), false);
  assert.equal(labelQuery('label:CI label:"Build checks"', labels, true).matches(["1"]), true);
  assert.equal(labelQuery("no:label", labels).matches(), true);
  assert.equal(labelQuery("no:label", labels).matches(["0"]), false);
  assert.equal(labelQuery("label:C", labels).matches(["0"]), false);
  assert.equal(labelQuery("relabel:ci", labels).text, "relabel:ci");
  assert.equal(labelToken("Build checks"), 'label:"Build checks"');
  assert.notEqual(nextLabelColor(labels), labels[0]!.color);
});
