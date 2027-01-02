import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  connect,
  newThread,
  primary,
  profileDir,
  restartAfter,
  thread,
  useServer,
} from "@tuki/testing/workspace-rpc";
import { startPhoneHost } from "@tuki/testing/phone-host";

useServer();

test("reviewing a diff cannot replace another viewer's text, drop attachments or replay feedback", async () => {
  const id = primary.views[0].selected;
  const reviewer = thread(primary, id);
  const editor = thread(await connect(id), id);
  const feedback = "routes.txt:2 (working, removed)\n> -Lake\nKeep this route.";
  const append = (draft: string) => reviewer.act({ type: "appendDiffComments", draft, feedback });
  const saved = async () => (await connect(id)).views[0].threads[id]!;
  await editor.act({ type: "setDraft", draft: "Original" });
  await editor.act({ type: "setDraft", draft: "Updated" });
  await editor.act({
    type: "attachImages",
    images: [{ name: "notes.txt", mimeType: "text/plain", data: "QQ==" }],
    insertion: { draft: "Updated", at: 2 },
  });
  const original = await saved();
  assert.equal(original.draftFiles?.[0]?.at, 2);
  await assert.rejects(append("Original"), /draft changed/i);
  await assert.rejects(
    reviewer.act({
      type: "appendDiffComments",
      draft: "Updated",
      feedback: "🌱".repeat(8000),
    }),
    /32 KB/,
  );
  await assert.rejects(
    reviewer.act({
      type: "appendDiffComments",
      draft: "Updated",
      feedback: " ",
    }),
    /32 KB/,
  );
  await assert.rejects(
    primary.requestRaw({
      type: "thread",
      threadId: id,
      action: { type: "appendDiffComments", feedback },
    }),
    /Invalid workspace command/,
  );
  assert.equal((await saved()).draft, "Updated");
  await append("Updated");
  await assert.rejects(append("Updated"), /draft changed/i);
  await restartAfter(0);
  const reopened = await saved();
  assert.equal(reopened.draft, "Updated\n\n" + feedback);
  assert.deepEqual(reopened.draftFiles, original.draftFiles);
});

test("diff comment receipts survive restart, changed drafts and mixed retries", async () => {
  const { root } = await primary.request({ type: "projects" });
  const id = await primary.request(newThread(root, { draft: "Notes" }));
  const reviewer = thread(await connect(id), id);
  const editor = thread(await connect(id), id);
  const first = {
    id: crypto.randomUUID(),
    revision: 0,
    feedback: "routes.txt:2 (working, added)\n> +Garden\nKeep this path",
  };
  const next = { ...first, id: crypto.randomUUID() };
  const append = (draft: string, ...comments: import("@tuki/protocol").DiffComment[]) =>
    ({
      type: "appendDiffComments",
      draft,
      feedback: { repository: "garden", comments },
    }) as const;
  const block = "Repository: garden\n\n" + first.feedback;
  await editor.act({
    type: "attachImages",
    images: [{ name: "map.txt", mimeType: "text/plain", data: "QQ==" }],
    insertion: { draft: "Notes", at: 1 },
  });
  const read = async () => (await connect(id)).views[0];
  const files = (await read()).threads[id]!.draftFiles;
  await assert.rejects(reviewer.act(append("Old", first)), /draft changed/i);
  await assert.rejects(reviewer.act(append("Notes", first, first)), /invalid/i);
  await assert.rejects(reviewer.act(append("Notes", { ...first, revision: 1 })), /invalid/i);
  await assert.rejects(reviewer.act(append("Notes", { ...first, id: "bad" })), /invalid/i);
  const large = Array.from({ length: 257 }, () => ({ ...first, id: crypto.randomUUID() }));
  await assert.rejects(reviewer.act(append("Notes", ...large)), /256 comments/);
  await reviewer.act(append("Notes", first));
  const saved = await read();
  assert.equal(saved.threads[id]!.draft, "Notes\n\n" + block);
  assert.equal(saved.threads[id]!.diffRevision, 1);
  assert.ok(!JSON.stringify(saved).includes(first.id));
  const edited = "Notes\n\n" + block + "\nUpdated from the phone";
  await editor.act({ type: "setDraft", draft: edited, draftFiles: files });
  await restartAfter(0);
  const reopened = thread(await connect(id), id);
  const before = reopened.client.views.length;
  await reopened.act(append(edited, first));
  const current = await read();
  assert.equal(
    current.threads[id]!.draft,
    edited,
    "A saved diff comment must not be appended twice",
  );
  assert.equal(
    reopened.client.views.slice(before).findLast((v) => v.threads?.[id])?.threads?.[id]?.draft,
    edited,
  );
  await assert.rejects(
    reopened.act(append(edited, next, { ...first, feedback: "Changed" })),
    /already used/i,
  );
  await reopened.act(append(edited, first, next));
  const mixed = await read();
  assert.equal(mixed.threads[id]!.draft, edited + "\n\n" + block);
  assert.equal(mixed.threads[id]!.diffRevision, 2);
  assert.deepEqual(mixed.threads[id]!.draftFiles, files);
  assert.deepEqual(
    mixed.outbox.images.map((image) => image.data),
    ["QQ=="],
  );
  assert.deepEqual(mixed.outbox.queue, []);
  await reopened.act({ type: "setDraft", draft: "" });
  await reopened.act(append("", first, next));
  assert.equal((await read()).threads[id]!.draft, "");
});

test("plan comment receipts survive restart and preserve another viewer's changes", async () => {
  const { root } = await primary.request({ type: "projects" });
  const id = await primary.request(newThread(root, { draft: "Notes" }));
  const reviewer = thread(await connect(id), id);
  const editor = thread(await connect(id), id);
  const first = {
    id: crypto.randomUUID(),
    revision: 0,
    source: { type: "reviewed" as const },
    feedback: "Plan step 1\n> Check route\nCheck the park.",
  };
  const next = {
    ...first,
    id: crypto.randomUUID(),
    feedback: first.feedback + "\n\nCheck the lake.",
  };
  const append = (draft: string, ...comments: import("@tuki/protocol").PlanComment[]) =>
    ({ type: "appendPlanComments", draft, comments }) as const;
  const draft = next.feedback;
  await editor.act({ type: "setDraft", draft });
  await editor.act({
    type: "attachImages",
    images: [{ name: "map.txt", mimeType: "text/plain", data: "QQ==" }],
    insertion: { draft, at: 1 },
  });
  const files = (await connect(id)).views[0].threads[id]!.draftFiles;
  assert.equal(files?.[0]?.at, 1);
  await assert.rejects(
    reviewer.actRaw({
      type: "appendPlanComments",
      draft,
      comments: [{ feedback: first.feedback }],
    }),
    /Invalid workspace command/,
  );
  await assert.rejects(reviewer.act(append(draft, first, first)), /Invalid plan comment/);
  await assert.rejects(
    reviewer.act(append(draft, { ...first, id: "bad" })),
    /Invalid plan comment/,
  );
  await assert.rejects(
    reviewer.act(append(draft, { ...first, revision: 5 })),
    /Invalid plan comment/,
  );
  await assert.rejects(reviewer.act(append("Old", first)), /draft changed/i);
  const missing = { ...first, source: { type: "current" as const, position: 9, version: "gone" } };
  await assert.rejects(
    reviewer.act(append(draft, missing)),
    { code: "planChanged", message: /plan changed/i },
    "Do not save an unconfirmed quote from a missing plan",
  );
  await assert.rejects(reviewer.act(append(draft, { ...first, feedback: "x".repeat(32_000) })), {
    code: "commentDraftLimit",
    message: /32 KB/,
  });
  await reviewer.act(append(draft, first));
  const received = reviewer.client.views.findLast((view) => view.threads?.[id])?.threads?.[id];
  assert.equal(
    received?.draft,
    draft + "\n\n" + first.feedback,
    "Deliver the saved draft before acknowledging plan feedback",
  );
  const saved = (await connect(id)).views[0];
  assert.equal(saved.threads[id]!.draft, draft + "\n\n" + first.feedback);
  assert.equal(saved.threads[id]!.planRevision, 1);
  assert.ok(!JSON.stringify(saved).includes(first.id));
  const edited = draft.replace("park", "trail") + "\n\n" + first.feedback + " Updated.";
  await editor.act({ type: "setDraft", draft: edited });
  await restartAfter(0);
  const reopened = thread(await connect(id), id);
  const beforeRetry = reopened.client.views.length;
  await reopened.act(append(edited, first));
  const retryViews = reopened.client.views.slice(beforeRetry);
  assert.equal(
    (await connect(id)).views[0].threads[id]!.draft,
    edited,
    "A saved comment must not be appended twice",
  );
  assert.equal(
    retryViews.findLast((v) => v.threads?.[id])?.threads?.[id]?.draft,
    edited,
    "A retry must publish the current draft even when all IDs were saved",
  );
  // A lost reply remains recoverable after the original row disappeared.
  await reopened.act(append(edited, missing));
  await assert.rejects(
    reopened.act(append(edited, next, { ...first, feedback: "Replaced" })),
    /already used/,
  );
  await reopened.act(append(edited, first, next));
  const visible = reopened.client.views.findLast((view) => view.threads?.[id])?.threads?.[id];
  assert.ok(visible);
  const current = (await connect(id)).views[0].threads[id]!;
  assert.equal(current.draft, edited + "\n\n" + next.feedback);
  assert.equal(current.planRevision, 2);
  assert.deepEqual(current.draftFiles, files);
  await reopened.act({
    type: "setDraft",
    draft: visible.draft + " Keep the bridge.",
  });
  assert.equal(
    (await connect(id)).views[0].threads[id]!.draft,
    current.draft + " Keep the bridge.",
  );
  await reopened.act({ type: "setDraft", draft: "" });
  await reopened.act(append("", first, next));
  assert.equal((await connect(id)).views[0].threads[id]!.draft, "");
});

test("browser feedback saves every crop with the notes or rolls back the entire batch", async () => {
  const { root } = await primary.request({ type: "projects" });
  const draft = "Keep the route";
  const id = await primary.request(newThread(root, { draft }));
  const reviewer = thread(await connect(id), id);
  const editor = thread(await connect(id), id);
  const read = async () => (await connect(id)).views[0];
  await editor.act({
    type: "attachImages",
    images: [{ name: "notes.txt", mimeType: "text/plain", data: "QQ==" }],
    insertion: { draft, at: 2 },
  });
  const original = await read();
  const action = {
    type: "appendBrowserFeedback" as const,
    expectedProvider: original.threads[id]!.provider,
    draft,
    draftGeneration: original.threads[id]!.draftGeneration!,
    attachmentIds: original.outbox.images.map((item) => item.id),
    feedback: "1. Button\nUse full width.\n\n2. Area\nAlign edges.",
    images: [
      {
        name: "Button.png",
        mimeType: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    ],
  };
  action.images.push({ ...action.images[0]!, name: "Area.png" });
  await assert.rejects(reviewer.act({ ...action, images: [] }), /PNG/);
  await assert.rejects(
    reviewer.actRaw({ ...action, images: undefined }),
    /Invalid workspace command/,
  );
  await assert.rejects(reviewer.act({ ...action, expectedProvider: "other" }), /original thread/);
  await assert.rejects(
    reviewer.act({ ...action, attachmentIds: [] }),
    /draft changed/i,
    "Reject browser feedback when the attachment list changed",
  );
  await assert.rejects(
    reviewer.act({ ...action, images: [...action.images, { ...action.images[0]!, data: "QQ==" }] }),
    /PNG/,
  );
  const stored = { id: crypto.randomUUID(), size: 1024 };
  await assert.rejects(
    reviewer.act({ ...action, images: [action.images[0]!, { ...action.images[1]!, stored }] }),
    /PNG/,
    "Reject stored file references even on a later crop with valid PNG bytes",
  );
  {
    using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
    db.exec(
      "CREATE TRIGGER refuse_feedback BEFORE INSERT ON threads BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    try {
      await assert.rejects(reviewer.act(action));
    } finally {
      db.exec("DROP TRIGGER refuse_feedback");
    }
  }
  const failed = await read();
  assert.equal(failed.threads[id]!.draft, draft);
  assert.deepEqual(
    failed.outbox.images,
    original.outbox.images,
    "A refused save must remove the uncommitted screenshot",
  );
  assert.equal(failed.threads[id]!.draftGeneration, action.draftGeneration);
  await editor.act({ type: "setDraft", draft: "Newer" });
  await assert.rejects(reviewer.act(action), /draft changed/i);
  assert.equal((await read()).threads[id]!.draft, "Newer");
  await editor.act({ type: "setDraft", draft });
  const unchanged = await read();
  assert.deepEqual(unchanged.outbox.images, original.outbox.images);
  await reviewer.act(action);
  await assert.rejects(reviewer.act(action), /draft changed/i);
  await assert.rejects(
    editor.act({ type: "setDraft", draft: "Late edit", draftGeneration: action.draftGeneration }),
    /consumed/,
  );
  await restartAfter(0);
  const reopened = await read();
  assert.equal(reopened.threads[id]!.draft, draft + "\n\n" + action.feedback);
  assert.deepEqual(reopened.threads[id]!.draftFiles, unchanged.threads[id]!.draftFiles);
  assert.deepEqual(
    reopened.outbox.images.map((item) => item.data),
    ["QQ==", ...action.images.map((image) => image.data)],
  );
  assert.deepEqual(
    reopened.outbox.images.slice(1).map((image) => image.name),
    ["Button.png", "Area.png"],
  );
  assert.deepEqual(reopened.outbox.queue, []);
});

test("a paired phone can only append feedback in its selected conversation", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const id = phone.views[0].selected;
  const draft = phone.views[0].threads[id]!.draft;
  const revision = phone.views[0].threads[id]!.diffRevision ?? 0;
  const action = {
    type: "appendDiffComments",
    draft,
    feedback: "Check the alias.",
  } as const;
  const side = await desktop.request({
    type: "newSideChat",
    parentId: id,
    draft: "Private note",
    command: null,
  });
  await phone.request({ type: "watchThread", threadId: side });
  const browserFeedback = {
    type: "appendBrowserFeedback" as const,
    expectedProvider: phone.views[0].threads[id]!.provider,
    draft,
    draftGeneration: 0,
    attachmentIds: [],
    feedback: "Use full width.",
    images: [{ mimeType: "image/png", data: "QQ==" }],
  };
  await assert.rejects(thread(phone, id).act(browserFeedback), /unavailable on a paired phone/);
  await assert.rejects(
    thread(phone, id).actRaw({ ...action, trackedId: "unavailable" }),
    /unavailable on a paired phone/,
  );
  await assert.rejects(thread(desktop, side).act(browserFeedback), /original thread/);
  await assert.rejects(
    thread(phone, side).act({ ...action, draft: "Private note" }),
    /unavailable on a paired phone/,
  );
  await assert.rejects(
    thread(desktop, side).act({ ...action, draft: "Private note" }),
    /Select this thread first/,
  );
  await thread(phone, id).act(action);
  const fresh = (await connect(id)).views[0].threads;
  assert.equal(fresh[side]!.draft, "Private note");
  assert.equal(fresh[id]!.draft, [draft, action.feedback].filter(Boolean).join("\n\n"));
  const comment = { id: crypto.randomUUID(), revision, feedback: "Keep this path" };
  const review = { ...action, draft: fresh[id]!.draft, feedback: { comments: [comment] } };
  await assert.rejects(thread(phone, side).act(review), /unavailable on a paired phone/);
  await thread(phone, id).act(review);
  await thread(phone, id).act(review);
  const confirmed = phone.views.findLast((view) => view.threads?.[id])!.threads![id]!;
  assert.equal(confirmed.diffRevision, revision + 1);
  assert.equal(confirmed.draft, review.draft + "\n\n" + comment.feedback);
  assert.ok(!JSON.stringify(phone.views).includes(comment.id));
  const plan = {
    type: "appendPlanComments",
    draft: "Private note",
    comments: [
      {
        id: crypto.randomUUID(),
        revision: 0,
        source: { type: "reviewed" },
        feedback: "Plan step 2\n> Stop\nReview first.",
      },
    ],
  } as const;
  await assert.rejects(thread(phone, side).actRaw(plan), /unavailable on a paired phone/);
  await assert.rejects(thread(desktop, side).actRaw(plan), /Select this thread first/);
  const current = confirmed.draft;
  await thread(phone, id).actRaw({ ...plan, draft: current });
  const after = (await connect(id)).views[0].threads;
  assert.equal(after[id]!.draft, current + "\n\n" + plan.comments[0].feedback);
  assert.equal(after[side]!.draft, "Private note");
});
