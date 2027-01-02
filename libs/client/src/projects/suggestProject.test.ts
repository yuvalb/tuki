import { test } from "node:test";
import assert from "node:assert/strict";
import { PROJECT_ICONS } from "@tuki/protocol/constants";
import catalog from "../iconPicker/catalog.json" with { type: "json" };
import { suggestProject } from "./suggestProject.ts";

test("automatic choices are searchable icons and only match complete words", () => {
  assert.equal(suggestProject("Trip budget", {}, {}).suggestedIcon, "wallet");
  for (const [icon, color, tags] of PROJECT_ICONS) {
    assert.ok(Object.hasOwn(catalog.keywords, icon), icon);
    assert.deepEqual(suggestProject(tags.split(" ")[0]!, {}, {}), {
      suggestedIcon: icon,
      suggestedColor: color,
    });
  }
  for (const name of ["Studio", "happy", "application", "travel books", "api-game"])
    assert.equal(suggestProject(name, {}, {}).suggestedIcon, "folder");
  assert.equal(suggestProject("תחזית", {}, {}).suggestedIcon, "cloud-rain");
});
test("similar names get distinct combinations without changing existing suggestions", () => {
  const first = suggestProject("Garden planner", {}, {});
  assert.deepEqual(first, { suggestedIcon: "sprout", suggestedColor: "green" });
  const second = suggestProject("Garden notes", { first }, {});
  assert.deepEqual(second, { suggestedIcon: "leaf", suggestedColor: "teal" });
  assert.equal(suggestProject("Garden app", { first, second }, {}).suggestedColor, "pink");
  assert.deepEqual(suggestProject("Garden app", { first }, { first: "G" }), first);
  assert.deepEqual(suggestProject("Garden app", { first: { ...first, icon: "sun" } }, {}), first);
});
