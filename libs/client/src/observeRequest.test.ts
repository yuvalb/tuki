import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { observeRequest, requestMessage } from "./observeRequest.ts";

test("only the current request can update the view or report an error", async () => {
  const updates: string[] = [];
  const show = (value: string) => updates.push(value);
  const fail = (reason: unknown) => show(requestMessage(reason));
  const leave = observeRequest(setImmediate("old reply"), show, fail);
  const leaveFailed = observeRequest(Promise.reject(new Error("old failure")), show, fail);
  leave();
  leaveFailed();

  observeRequest(Promise.resolve("new reply"), show, fail);
  observeRequest(Promise.reject(new Error("new failure")), show, fail);
  await setImmediate();
  assert.deepEqual(updates, ["new reply", "new failure"]);
});

test("a failure while reading the reply reaches the current error handler", async () => {
  const failure = new Error("invalid response");
  const errors: unknown[] = [];
  observeRequest(
    Promise.resolve(null),
    () => {
      throw failure;
    },
    (reason) => errors.push(reason),
  );
  await setImmediate();
  assert.deepEqual(errors, [failure]);
  assert.equal(requestMessage("untrusted detail"), "The operation failed. Refresh and try again.");
});
