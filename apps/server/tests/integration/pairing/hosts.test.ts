import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdtempDisposable, unlink, writeFile } from "node:fs/promises";
import { createServer, get } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import type { ClientOperation, HostReply, HostRequest, HostStatus } from "@tuki/protocol";
import { linkedHosts, linkHost, startHost } from "@tuki/testing/linked-hosts";
import { exchange } from "@tuki/testing/phone-host";
import { backup, connectViewer, thread, latestChat } from "@tuki/testing/workspace-rpc";

const wait = { timeout: 10000 };

async function folder(t: TestContext) {
  const dir = await mkdtempDisposable(join(tmpdir(), "tuki-atlas-"));
  t.after(() => dir.remove());
  return join(dir.path, "atlas");
}

/** Send one request to a host and return its answer or close code. */
async function ask(remote: string, request: HostRequest | object, headers = {}) {
  const socket = new WebSocket(remote.replace("http", "ws") + "/host", {
    headers,
  });
  const messages: Record<string, unknown>[] = [];
  socket.on("message", (data) => {
    messages.push(JSON.parse(String(data)));
    if (messages.length === 1) socket.send(JSON.stringify(request));
    else if (messages.at(-1)?.view) socket.close();
  });
  const [code] = await once(socket, "close");
  return {
    hello: messages[0],
    reply: messages[1] as HostReply | undefined,
    code,
  };
}

test("a linked host lists projects and live status without opening a thread", async (t) => {
  const project = await folder(t);
  const [studio, laptop] = await Promise.all([
    startHost(t, "studio", project),
    startHost(t, "laptop", project, { remote: false }),
  ]);
  const id = studio.owner.views[0].selected;
  const { act } = thread(studio.owner, id);
  // A delegated child starts unread. A new, empty thread belongs to its own viewer.
  await act({ type: "submit", text: "delegate" });
  const child = () =>
    studio.owner.views
      .flatMap((v) => Object.values(v.threads ?? {}))
      .find((summary) => summary?.parentId === id);
  await t.waitFor(() => assert.equal(child()?.unread, true), wait);
  await studio.owner.request({ type: "newScratch", provider: null, draft: "" });
  await act({ type: "setDraft", draft: "Private draft" });
  const invitation = await studio.invite();
  await assert.rejects(
    laptop.manage({ action: "link", invitation }),
    /Name this host first/,
    "The other host needs a name to show",
  );
  await laptop.manage({ action: "rename", name: "Laptop" });
  const linked = await laptop.manage({ action: "link", invitation });
  const [link] = linked.links;
  assert.ok(link);
  assert.equal(linked.links.length, 1);
  assert.equal(linked.name, "Laptop");
  const list = () => linkedHosts(laptop.owner.views)[link.id];
  await t.waitFor(() => assert.equal(list()?.status, "connected"), wait);
  assert.equal(list()?.name, "studio");
  assert.equal(list()?.origin, studio.remote);
  const [folderShown] = list()?.projects ?? [];
  assert.equal(folderShown?.root, project);
  const { [child()!.id]: shown, ...rest } = list()!.threads;
  assert.deepEqual(Object.keys(rest), [id], "The new thread stays private");
  assert.equal(list()?.projects?.length, 1, "So does its folder");
  // A new field must be reviewed before another host receives it.
  assert.deepEqual(Object.keys(shown!).toSorted(), [
    "archived",
    "busy",
    "parentId",
    "pinned",
    "provider",
    "sideChat",
    "title",
    "unread",
    "updated",
    "waiting",
    "workspace",
  ]);
  assert.equal(shown?.unread, true, "Listing does not read the thread");
  const {
    grants: [grant],
  } = await studio.manage({ action: "list" });
  assert.equal(grant?.name, "Laptop");
  assert.equal(grant.connected, true);
  assert.ok(Math.abs(Date.now() - grant.used) < 60000);

  const before = laptop.owner.views.length;
  const revision = studio.owner.views.findLast((v) => v.resourceRevision)!.resourceRevision!;
  await studio.owner.request({
    type: "setProjectSnooze",
    projectId: folderShown!.id!,
    revision,
    change: { type: "snooze", until: null },
  });
  await t.waitFor(() => assert.equal(list()?.projects?.[0]?.snoozed, true), wait);
  await act({ type: "submit", text: "Check quiet completion" });
  await t.waitFor(() => assert.equal(list()?.threads[id]?.quietCompletion, true), wait);
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.equal(list()?.threads[id]?.waiting, true), wait);
  assert.equal(list()?.threads[id]?.busy, true);
  await studio.owner.request({
    type: "setProjectDisplay",
    projectId: folderShown!.id!,
    title: "Atlas maps",
    icon: "🗺",
  });
  await t.waitFor(() => assert.equal(list()?.projects?.[0]?.title, "Atlas maps"), wait);
  await studio.owner.request({
    type: "setProjectDisplay",
    projectId: folderShown!.id!,
    appearance: { icon: "mountain", color: "orange" },
  });
  await t.waitFor(() => assert.equal(list()?.projects?.[0]?.symbol, "mountain"), wait);
  assert.equal(list()?.projects?.[0]?.snoozed, true);
  assert.equal(list()?.projects?.[0]?.color, "orange");
  assert.equal(list()?.projects?.[0]?.icon, undefined);
  await studio.manage({ action: "rename", name: "Workshop" });
  await t.waitFor(() => assert.equal(list()?.name, "Workshop"), wait);
  const sent = JSON.stringify(laptop.owner.views);
  for (const secret of ["Private draft", "optionId", "requestId", "studio.example.org"])
    assert.ok(!sent.includes(secret), secret + " stays on its own host");
  const late = laptop.owner.views.slice(before).flatMap((v) => (v.hosts ? [v.hosts] : []));
  assert.ok(late.length > 0);
  for (const { linked: changed } of late) assert.deepEqual(Object.keys(changed), [link.id]);
  const local = laptop.owner.views[0].selected;
  assert.ok(local !== id && !linkedHosts(studio.owner.views)[link.id]);
});

test("a link carries one request and never a command", async (t) => {
  const project = await folder(t);
  const [studio, laptop] = await Promise.all([
    startHost(t, "studio", project),
    startHost(t, "laptop", project),
  ]);
  const code = async () => new URL(await studio.invite()).hash.split(".")[1]!;
  const name = "Desk";
  const used = await code();
  const { hello, reply } = await ask(studio.remote, {
    type: "link",
    code: used,
    name,
  });
  assert.deepEqual(Object.keys(hello!).toSorted(), ["id", "version"]);
  assert.ok(reply?.type === "linked");
  const { secret } = reply;
  assert.equal(
    (
      await ask(studio.remote, {
        type: "control",
        id: hello!.id,
        secret,
        workspace: true,
        selection: {},
      })
    ).code,
    4401,
    "A list grant must never open a control session",
  );
  assert.equal((await ask(studio.remote, { type: "link", code: used, name })).code, 4401);
  const replaced = await code();
  const current = await code();
  assert.equal((await ask(studio.remote, { type: "link", code: replaced, name })).code, 4401);
  assert.equal((await ask(studio.remote, { type: "link", code: current, name: "" })).code, 4401);
  const { pair } = await studio.owner.request({
    type: "phones",
    action: "pair",
  });
  assert.equal((await ask(studio.remote, { type: "link", code: pair, name })).code, 4401);
  const clients = studio.remote.replace("http", "ws") + "/client";
  await assert.rejects(exchange(clients, current), /4401/, "A host code cannot pair a phone");
  assert.equal((await ask(studio.remote, { type: "list", secret: current })).code, 4401);
  await assert.rejects(
    connectViewer(new WebSocket(clients, { origin: "https://localhost" }), {
      version: 1,
      device: secret,
    }),
    /4401/,
    "A link cannot sign in as a viewer",
  );
  await assert.rejects(
    ask(studio.remote, { type: "agents" }, { origin: "https://studio.example.org" }),
    /403/,
    "A web page cannot use this address",
  );

  const { selected } = studio.owner.views[0];
  for (const request of [
    { type: "thread", threadId: selected, action: { type: "deleteThread" } },
    { type: "list", secret, command: { type: "projects" } },
    { type: "agents" },
  ])
    assert.equal((await ask(studio.remote, request)).code, 4400);
  const socket = new WebSocket(studio.remote.replace("http", "ws") + "/host");
  let messages = 0;
  socket.on("message", () => {
    messages++;
    if (messages === 1) socket.send(JSON.stringify({ type: "list", secret }));
    if (messages === 2) {
      socket.send(
        JSON.stringify({
          id: 1,
          command: {
            type: "thread",
            threadId: selected,
            action: { type: "deleteThread" },
          },
        }),
      );
      // A pong proves the server read past the forbidden command.
      socket.ping();
    }
  });
  t.after(() => socket.terminate());
  const [closed] = await Promise.race([once(socket, "close"), once(socket, "pong")]);
  assert.equal(closed, 4400, "A command must end the connection");
  assert.equal(messages, 2, "No reply to a command");
  assert.ok((await studio.owner.request({ type: "projects" })).root);
  assert.ok(!studio.owner.views.some((v) => v.threads?.[selected] === null));

  await assert.rejects(
    studio.manage({ action: "link", invitation: await studio.invite() }),
    /belongs to this host/,
  );
  await assert.rejects(laptop.manage({ action: "link", invitation: "studio" }), /complete private/);
  await assert.rejects(
    laptop.owner.requestRaw({
      type: "hosts",
      action: "link",
      invitation: { code: "hidden" },
    }),
    (error: Error) => !error.message.includes("hidden"),
  );
  await laptop.manage({ action: "link", invitation: await studio.invite() });
  await assert.rejects(
    laptop.manage({ action: "link", invitation: await studio.invite() }),
    /already linked/,
  );
});

test("a fresh invitation replaces only an ended link and invalidates old controls", async (t) => {
  const project = await folder(t);
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const connect = async () => laptop.manage({ action: "link", invitation: await studio.invite() });
  const [old] = (await connect()).links;
  assert.ok(old);
  const status = () => linkedHosts(laptop.owner.views)[old.id]?.status;
  await t.waitFor(() => assert.equal(status(), "connected"), wait);
  await assert.rejects(connect(), /already linked/);
  const [grant] = (await studio.manage({ action: "list" })).grants;
  await studio.manage({ action: "revoke", id: grant!.id });
  await t.waitFor(() => assert.equal(status(), "ended"), wait);
  const { links } = await connect();
  assert.equal(links.length, 1);
  assert.equal(links[0]?.id, old.id);
  assert.notEqual(links[0]?.revision, old.revision);
  await assert.rejects(
    laptop.manage({ action: "unlink", id: old.id, revision: old.revision }),
    /changed/,
  );
  await t.waitFor(() => assert.equal(status(), "connected"), wait);
});

test("either side ends a link at once and neighbors keep working", async (t) => {
  const project = await folder(t);
  const [studio, laptop, desk] = await Promise.all([
    startHost(t, "studio", project),
    startHost(t, "laptop", project),
    startHost(t, "desk", project),
  ]);
  for (const host of [studio, desk])
    await laptop.manage({ action: "link", invitation: await host.invite() });
  await desk.manage({ action: "link", invitation: await studio.invite() });
  const { links } = await laptop.manage({ action: "list" });
  const [first, second] = [studio, desk].map((h) => links.find((l) => l.origin === h.remote)!.id);
  const status = (id: string) => linkedHosts(laptop.owner.views)[id]?.status;
  const unlink = (id: string) => ({
    action: "unlink" as const,
    id,
    revision: links.find((link) => link.id === id)!.revision,
  });
  await t.waitFor(() => {
    assert.equal(status(first!), "connected");
    assert.equal(status(second!), "connected");
    assert.equal(linkedHosts(desk.owner.views)[first!]?.status, "connected");
  }, wait);

  const { grants } = await studio.manage({ action: "list" });
  const revoked = grants.find((g) => g.name === "laptop")!;
  const after = await studio.manage({ action: "revoke", id: revoked.id });
  assert.equal(after.revoked, true);
  assert.equal((await studio.manage({ action: "revoke", id: revoked.id })).revoked, false);
  assert.deepEqual(
    after.grants.map((g) => [g.name, g.connected]),
    [["desk", true]],
  );
  await studio.manage({ action: "rename", name: "Workshop" });
  await t.waitFor(() => {
    assert.equal(linkedHosts(desk.owner.views)[first!]?.name, "Workshop");
    assert.ok(
      status(first!) === "ended" || linkedHosts(laptop.owner.views)[first!]?.name === "Workshop",
    );
  }, wait);
  assert.equal(status(first!), "ended", "Revocation must close the live connection");
  assert.equal(linkedHosts(laptop.owner.views)[first!]?.name, "studio");
  assert.deepEqual(
    linkedHosts(laptop.owner.views)[first!]?.projects,
    [],
    "Revocation clears the cached list",
  );
  assert.equal(status(second!), "connected");
  const gone = await laptop.manage(unlink(first!));
  assert.equal(gone.unreachable, undefined, "An ended link needs no goodbye");
  assert.deepEqual(
    gone.links.map((l) => l.id),
    [second],
  );
  await t.waitFor(() => assert.equal(status(first!), undefined), wait);

  assert.equal((await laptop.manage(unlink(second!))).unreachable, undefined);
  assert.deepEqual((await desk.manage({ action: "list" })).grants, []);
  const again = await laptop.manage({
    action: "link",
    invitation: await desk.invite(),
  });
  await assert.rejects(
    laptop.manage(unlink(second!)),
    /changed/,
    "A stale confirmation cannot remove the new link",
  );
  await t.waitFor(() => assert.equal(status(second!), "connected"), wait);
  await desk.stop();
  const alone = await laptop.manage({
    action: "unlink",
    id: second!,
    revision: again.links[0]!.revision,
  });
  assert.equal(alone.unreachable, true, "A host that is off still lists the grant");
  assert.deepEqual(alone.links, []);
  await desk.start();
  assert.equal((await desk.manage({ action: "list" })).grants.length, 1);
});

test("a lost reply or stalled cleanup tells the owner to check the sharing host", async (t) => {
  const laptop = await startHost(t, "laptop", await folder(t));
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
  });
  const requests: string[] = [];
  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ version: 1, id: "studio" }));
    socket.on("message", (data) => {
      const request: HostRequest = JSON.parse(String(data));
      requests.push(request.type);
      if (request.type !== "link") return; // No reply to the cleanup request.
      if (requests.length === 1) socket.terminate();
      else socket.send(JSON.stringify({ type: "linked", name: "Studio", secret: "sample" }));
    });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const link = () =>
    laptop.manage({
      action: "link",
      invitation: `http://127.0.0.1:${address.port}/#host-link=studio.sample`,
    });
  await assert.rejects(link(), /Check the other host and revoke/);
  using db = new DatabaseSync(join(laptop.profile, "phones.sqlite3"));
  db.exec(`CREATE TRIGGER fail_save BEFORE INSERT ON host_links
           BEGIN SELECT RAISE(FAIL, 'unavailable'); END`);
  const start = Date.now();
  await assert.rejects(link(), /Revoke access on the other host/);
  assert.ok(Date.now() - start < 9000, "Leave time for the CLI to receive recovery instructions");
  assert.deepEqual(requests, ["link", "link", "unlink"]);
  assert.deepEqual((await laptop.manage({ action: "list" })).links, []);
});

test("a failed grant write leaves a valid invitation usable", async (t) => {
  const project = await folder(t);
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const invitation = await studio.invite();
  using db = new DatabaseSync(join(studio.profile, "phones.sqlite3"));
  db.exec(`CREATE TRIGGER fail_grant BEFORE INSERT ON host_grants
           BEGIN SELECT RAISE(FAIL, 'unavailable'); END`);
  const link = () => laptop.manage({ action: "link", invitation });
  await assert.rejects(link(), /Could not confirm the link/);
  assert.deepEqual((await studio.manage({ action: "list" })).grants, []);
  db.exec("DROP TRIGGER fail_grant");
  assert.equal((await link()).links.length, 1);
});

test("failed link storage removes the new grant or explains how to revoke it", async (t) => {
  const project = await folder(t);
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  using local = new DatabaseSync(join(laptop.profile, "phones.sqlite3"));
  local.exec(`CREATE TRIGGER fail_save BEFORE INSERT ON host_links
              BEGIN SELECT RAISE(FAIL, 'private storage failure'); END`);
  const link = async () => laptop.manage({ action: "link", invitation: await studio.invite() });
  await assert.rejects(link(), /Could not save.*new link/);
  assert.deepEqual((await studio.manage({ action: "list" })).grants, []);
  using source = new DatabaseSync(join(studio.profile, "phones.sqlite3"));
  source.exec(`CREATE TRIGGER fail_cleanup BEFORE DELETE ON host_grants
               BEGIN SELECT RAISE(FAIL, 'unavailable'); END`);
  await assert.rejects(link(), /Revoke access on the other host/);
  assert.equal((await studio.manage({ action: "list" })).grants.length, 1);
  assert.deepEqual((await laptop.manage({ action: "list" })).links, []);
});

test("a temporary registry failure permits reconnect and later removal of the grant", async (t) => {
  const project = await folder(t);
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const invitation = await studio.invite();
  using db = new DatabaseSync(join(studio.profile, "phones.sqlite3"));
  db.exec(`CREATE TRIGGER fail_use BEFORE UPDATE OF used ON host_grants
           BEGIN SELECT RAISE(FAIL, 'unavailable'); END`);
  const [link] = (await laptop.manage({ action: "link", invitation })).links;
  const status = () => linkedHosts(laptop.owner.views)[link!.id]?.status;
  await t.waitFor(() => assert.ok(status() === "offline" || status() === "ended"), wait);
  assert.equal(status(), "offline", "A failed write must not end the grant");
  db.exec("DROP TRIGGER fail_use");
  await t.waitFor(() => assert.equal(status(), "connected"), wait);
  await laptop.manage({
    action: "unlink",
    id: link!.id,
    revision: link!.revision,
  });
  assert.deepEqual((await studio.manage({ action: "list" })).grants, []);
});

test("a link survives restarts and shows the last list while a host is off", async (t) => {
  const project = await folder(t);
  const [studio, laptop] = await Promise.all([
    startHost(t, "studio", project),
    startHost(t, "laptop", project),
  ]);
  const kept = studio.owner.views[0].selected;
  await thread(studio.owner, kept).act({ type: "submit", text: "identify" });
  await laptop.manage({ action: "link", invitation: await studio.invite() });
  const list = () => Object.values(linkedHosts(laptop.owner.views))[0];
  await t.waitFor(() => assert.equal(list()?.threads[kept]?.title, "identify"), wait);
  await studio.stop();
  await t.waitFor(() => assert.equal(list()?.status, "offline"), wait);
  assert.ok(Math.abs(Date.now() - list()!.seen!) < 60000);
  assert.equal(list()?.threads[kept]?.title, "identify", "The last list stays readable");
  await laptop.stop();
  await laptop.start();
  assert.equal(list()?.name, "studio", "The saved name shows while the host is off");
  assert.deepEqual(list()?.threads, {});
  await studio.start();
  await t.waitFor(() => assert.equal(list()?.status, "connected"), {
    timeout: 20000,
  });
  assert.equal(list()?.seen, undefined);
  assert.equal(list()?.threads[kept]?.title, "identify");

  // A backup is a copy of the workspace. It must not become this host.
  await using dir = await mkdtempDisposable(join(tmpdir(), "tuki-copy-"));
  const file = join(dir.path, "copy.json");
  backup(laptop.profile, "export", file);
  const saved = readFileSync(file, "utf8");
  const [link] = (await laptop.manage({ action: "list" })).links;
  for (const text of [link!.id, link!.origin, "studio"]) assert.ok(!saved.includes(text), text);
  const { digest } = backup(laptop.profile, "review", file);
  const { profile } = backup(laptop.profile, "restore", file, digest, project);
  t.after(() => assert.ok(!existsSync(join(profile, "phones.sqlite3"))));
});

test("a host cannot grow the list past the message limit with separate patches", async (t) => {
  const project = await folder(t);
  const laptop = await startHost(t, "laptop", project);
  const desk = await startHost(t, "desk", project);
  const [neighbor] = (await laptop.manage({ action: "link", invitation: await desk.invite() }))
    .links;
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
  });
  let attempts = 0;
  let sendNext: (() => void) | undefined;
  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ version: 1, id: "studio" }));
    socket.on("message", (data) => {
      const request: HostRequest = JSON.parse(String(data));
      if (request.type === "link") {
        socket.send(JSON.stringify({ type: "linked", secret: "sample", name: "Studio" }));
        return;
      }
      const row = {
        workspace: project,
        provider: "agent",
        title: "Recovered",
        updated: 1,
        sideChat: false,
        pinned: false,
        archived: false,
        unread: false,
        busy: false,
        waiting: false,
      };
      const send = (id: string, title: string) =>
        socket.send(
          JSON.stringify({
            type: "list",
            changes: { threads: { [id]: { ...row, title } } },
          }),
        );
      if (++attempts === 1) {
        const title = "a".repeat(9 << 20);
        send("first", title);
        sendNext = () => send("excess", title);
      } else send("fresh", row.title);
    });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await laptop.manage({
    action: "link",
    invitation: `http://127.0.0.1:${address.port}/#host-link=studio.code`,
  });
  const hosts = () => linkedHosts(laptop.owner.views);
  await t.waitFor(() => assert.ok(hosts().studio?.threads.first), wait);
  assert.ok(sendNext);
  sendNext();
  await t.waitFor(
    () => assert.ok(hosts().studio?.threads.excess || hosts().studio?.threads.fresh),
    wait,
  );
  assert.ok(!hosts().studio?.threads.excess, "An oversized list must not reach viewers");
  assert.ok(!laptop.owner.views.some((view) => view.hosts?.linked?.studio?.threads?.excess));
  assert.deepEqual(Object.keys(hosts().studio!.threads), ["fresh"]);
  assert.equal(hosts()[neighbor!.id]?.status, "connected");
});

test("a host never offers its secret to another host at the same address", async (t) => {
  const project = await folder(t);
  const laptop = await startHost(t, "laptop", project);
  const requests: HostRequest[] = [];
  let hello = { version: 1, id: "studio" };
  const linked: HostReply = {
    type: "linked",
    control: false,
    secret: "private-link-secret",
    name: "Studio",
  };
  let answer: HostReply = {
    type: "list",
    changes: {
      name: "Studio",
      projects: [],
      threads: {
        old: {
          workspace: project,
          provider: "agent",
          title: "Old thread",
          updated: 1,
          sideChat: false,
          pinned: false,
          archived: false,
          unread: false,
          busy: false,
          waiting: false,
        },
      },
    },
  };
  let server: WebSocketServer;
  let port = 0;
  async function listen() {
    server = new WebSocketServer({ host: "127.0.0.1", port });
    server.on("connection", (socket) => {
      socket.send(JSON.stringify(hello));
      socket.on("message", (data) => {
        const request: HostRequest = JSON.parse(String(data));
        requests.push(request);
        socket.send(JSON.stringify(request.type === "link" ? linked : answer));
      });
    });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    port = address.port;
  }
  async function close() {
    for (const socket of server.clients) socket.terminate();
    server.close();
    await once(server, "close");
  }
  await listen();
  t.after(close);
  const list = () => Object.values(linkedHosts(laptop.owner.views))[0];
  const status = () => list()?.status;
  const becomes = (expected: HostStatus) =>
    t.waitFor(() => assert.equal(status(), expected, "The link must become " + expected), {
      timeout: 20000,
    });
  hello = { version: 2, id: "studio" };
  const invitation = `http://127.0.0.1:${port}/#host-link=studio.code`;
  await assert.rejects(laptop.manage({ action: "link", invitation }), /Update Tuki/);
  assert.deepEqual(requests, [], "A different version receives no code");
  hello = { version: 1, id: "studio" };
  const issuer = await startHost(t, "garden", project);
  const misdirected = (await issuer.invite()).replace(issuer.remote, "http://127.0.0.1:" + port);
  await assert.rejects(
    laptop.manage({ action: "link", invitation: misdirected }),
    /different host/,
    "A replacement host must receive no invitation code",
  );
  assert.equal(requests.length, 0, "A replacement host must receive no invitation code");
  assert.deepEqual((await laptop.manage({ action: "list" })).links, []);
  await laptop.manage({ action: "link", invitation });
  await becomes("connected");
  assert.deepEqual(requests.at(-1), {
    type: "list",
    secret: "private-link-secret",
  });
  assert.ok(!JSON.stringify(laptop.owner.views).includes("private-link-secret"));
  for (const socket of server!.clients) {
    if (socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ type: "list", changes: { name: "Workshop" } }));
  }
  await t.waitFor(() => assert.equal(list()?.name, "Workshop"), wait);
  await close();
  await becomes("offline");
  assert.equal(list()?.threads.old?.title, "Old thread");
  answer = {
    type: "list",
    changes: { name: "Studio", projects: [], threads: {} },
  };
  await listen();
  await becomes("connected");
  assert.deepEqual(list()?.threads, {}, "Reconnect must replace the old list");
  await close();
  await becomes("offline");
  await laptop.stop();
  await laptop.start();
  assert.equal(list()?.name, "Studio", "Save a change back to the original name on reconnect");
  requests.length = 0;
  hello = { version: 1, id: "someone-else" };
  await listen();
  await t.waitFor(() => assert.ok(status() === "replaced" || requests.length), {
    timeout: 20000,
  });
  assert.equal(requests.length, 0, "A replacement host must receive no secret");
  assert.equal(status(), "replaced");
  const [link] = (await laptop.manage({ action: "list" })).links;
  const { unreachable } = await laptop.manage({
    action: "unlink",
    id: link!.id,
    revision: link!.revision,
  });
  assert.equal(unreachable, true);
  assert.deepEqual(requests, [], "Neither listing nor unlinking sends the secret");
});

/** A self-signed certificate for 127.0.0.1 that no computer trusts. */
function certificate() {
  const der = (tag: number, ...parts: (Buffer | number[])[]): Buffer => {
    const body = Buffer.concat(parts.map((part) => Buffer.from(part)));
    const size = body.length < 128 ? [body.length] : [0x82, body.length >> 8, body.length & 255];
    return Buffer.concat([Buffer.from([tag, ...size]), body]);
  };
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const algorithm = der(0x30, der(6, [0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2]));
  const name = der(
    0x30,
    der(0x31, der(0x30, der(6, [0x55, 4, 3]), der(12, Buffer.from("Example")))),
  );
  const time = (offset: number) => {
    const date = new Date(Date.now() + offset).toISOString().replace(/[-:T]/g, "");
    return der(0x17, Buffer.from(date.slice(2, 14) + "Z"));
  };
  const day = 24 * 60 * 60 * 1000;
  const address = der(0x30, der(0x87, [127, 0, 0, 1]));
  const body = der(
    0x30,
    der(0xa0, der(2, [2])),
    der(2, [1]),
    algorithm,
    name,
    der(0x30, time(-day), time(day)),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, der(0x30, der(0x30, der(6, [0x55, 0x1d, 0x11]), der(4, address)))),
  );
  const signature = der(3, [0], sign("sha256", body, privateKey));
  const encoded = der(0x30, body, algorithm, signature).toString("base64");
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${encoded}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
}

test("a link refuses a certificate this computer does not trust", async (t) => {
  const project = await folder(t);
  const laptop = await startHost(t, "laptop", project);
  let requests = 0;
  const refused: Error[] = [];
  const credentials = certificate();
  const server = createServer(credentials, (_, res) => {
    requests++;
    res.writeHead(404).end();
  });
  server.on("tlsClientError", (error) => refused.push(error));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "https://127.0.0.1:" + address.port;
  // The certificate itself is valid. Only trust is missing.
  const [accepted] = await once(get(origin, { ca: credentials.cert, agent: false }), "response");
  assert.equal(accepted.statusCode, 404);
  accepted.resume();
  await assert.rejects(
    laptop.manage({ action: "link", invitation: origin + "/#host-link=studio.code" }),
    /Could not reach that host/,
  );
  assert.equal(requests, 1, "Nothing is sent to an untrusted host");
  await t.waitFor(() => assert.equal(refused.length, 1));
});

test("only the owner manages links and every viewer sees the list", async (t) => {
  const project = await folder(t);
  const [studio, laptop] = await Promise.all([
    startHost(t, "studio", project),
    startHost(t, "laptop", project),
  ]);
  await laptop.manage({ action: "link", invitation: await studio.invite() });
  const url = laptop.remote.replace("http", "ws") + "/client";
  const { pair } = await laptop.owner.request({
    type: "phones",
    action: "pair",
  });
  const device = await exchange(url, pair);
  const phone = await connectViewer(new WebSocket(url, { origin: "https://localhost" }), {
    version: 1,
    device,
  });
  t.after(() => phone.close());
  const web = await connectViewer(new WebSocket(laptop.local), {
    token: laptop.clientToken,
  });
  t.after(() => web.close());
  for (const [viewer, refusal] of [
    [phone, /unavailable on a paired phone/],
    [web, /requires the profile owner/],
  ] as const) {
    await t.waitFor(() => {
      const [host] = Object.values(linkedHosts(viewer.views));
      assert.equal(host?.status, "connected");
      assert.ok(host.threads[studio.owner.views[0].selected]);
    }, wait);
    for (const action of ["list", "invite"] as const)
      await assert.rejects(viewer.request({ type: "hosts", action }), refusal);
  }
});

test("upgrading an existing list preserves both directions as view only", async (t) => {
  const project = await folder(t);
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const {
    links: [original],
  } = await laptop.manage({ action: "link", invitation: await studio.invite() });
  assert.ok(original);
  await laptop.stop();
  await studio.stop();
  for (const host of [studio, laptop]) {
    using db = new DatabaseSync(join(host.profile, "phones.sqlite3"));
    db.exec(
      "ALTER TABLE host_grants DROP COLUMN control; ALTER TABLE host_links DROP COLUMN control;",
    );
  }
  await studio.start();
  await laptop.start();
  await t.waitFor(
    () => assert.equal(linkedHosts(laptop.owner.views)[original.id]?.status, "connected"),
    wait,
  );
  const [link] = (await laptop.manage({ action: "list" })).links;
  const [grant] = (await studio.manage({ action: "list" })).grants;
  assert.ok(link && link.id === original.id && !link.control);
  assert.ok(grant && grant.connected && !grant.control);
  await assert.rejects(
    connectViewer(new WebSocket(laptop.local), {
      token: laptop.clientToken,
      target: { id: link.id, revision: link.revision },
    }),
    /4401/,
  );
});

test("a linked viewer can reopen a queue larger than a directory message", async (t) => {
  const project = await folder(t);
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const link = await linkHost(laptop, studio, { action: "inviteControl" });
  const selected = studio.owner.views[0].selected;
  const chat = thread(studio.owner, selected);
  await chat.act({ type: "submit", text: "approval" });
  await t.waitFor(
    () => assert.ok(studio.owner.views.some((v) => v.chat?.permissions.length)),
    wait,
  );
  const size = 9 << 20;
  for (const text of ["A", "B"]) {
    const before = studio.owner.views.length;
    await chat.act({
      type: "attachImages",
      images: [{ mimeType: "image/png", data: text.repeat(size) }],
    });
    const attached = () =>
      studio.owner.views.slice(before).find((v) => v.outbox?.images.length)?.outbox?.images[0];
    await t.waitFor(() => assert.ok(attached()), wait);
    await chat.act({ type: "submit", text, attachmentIds: [attached()!.id] });
  }
  const viewer = await connectViewer(new WebSocket(laptop.local), {
    token: laptop.clientToken,
    target: { id: link.id, revision: link.revision },
    selected,
  });
  t.after(() => viewer.close());
  assert.deepEqual(
    viewer.views[0].outbox.queue.map((q) => [q.text, q.images?.[0]?.data.length]),
    [
      ["A", size],
      ["B", size],
    ],
  );
});

test("a phone may arrange Home directly but never through a control link", async (t) => {
  const studio = await startHost(t, "studio", await folder(t));
  const laptop = await startHost(t, "laptop", await folder(t));
  const link = await linkHost(laptop, studio, { action: "inviteControl" });
  assert.ok(link?.control);
  const target = { id: link.id, revision: link.revision };
  const local = [{ section: "attention", hidden: true }] as const;
  const remote = [{ section: "running", hidden: true }] as const;
  for (const host of [studio, laptop])
    await host.owner.request({ type: "preferences", changes: { labHome: true } });
  await studio.owner.request({
    type: "preferences",
    changes: { homeLayout: [...remote], expectedHomeLayout: [] },
  });
  const url = laptop.remote.replace("http", "ws") + "/client";
  const { pair } = await laptop.owner.request({ type: "phones", action: "pair" });
  const device = await exchange(url, pair);
  const socket = () => new WebSocket(url, { origin: "https://localhost" });
  const direct = await connectViewer(socket(), { version: 1, device });
  t.after(() => direct.close());
  await direct.request({
    type: "preferences",
    changes: { homeLayout: [...local], expectedHomeLayout: [] },
  });
  await assert.rejects(
    direct.request({
      type: "preferences",
      changes: { homeLayout: [], expectedHomeLayout: [...local], labHome: false },
    }),
    /unavailable/,
  );
  const pairing = direct.views[0].remoteAccess?.id;
  assert.ok(pairing);
  const relay = await connectViewer(socket(), {
    version: 1,
    device,
    target: { ...target, pairing },
  });
  t.after(() => relay.close());
  const desk = await connectViewer(new WebSocket(laptop.local), {
    token: laptop.clientToken,
    target,
  });
  t.after(() => desk.close());
  for (const viewer of [relay, desk]) {
    assert.equal(viewer.views[0].remoteAccess?.host, link.id);
    assert.deepEqual(viewer.views[0].preferences.homeLayout, remote);
    await assert.rejects(
      viewer.request({
        type: "preferences",
        changes: { homeLayout: [], expectedHomeLayout: [...remote] },
      }),
      /unavailable through a linked host/,
      "A linked viewer must not arrange Home",
    );
  }
  for (const [host, expected] of [
    [laptop, local],
    [studio, remote],
  ] as const) {
    const fresh = await connectViewer(new WebSocket(host.local), { token: host.clientToken });
    t.after(() => fresh.close());
    assert.equal(fresh.views[0].preferences.labHome, true);
    assert.deepEqual(fresh.views[0].preferences.homeLayout, expected);
  }
});

test("control stays on the selected host and never exceeds the viewer grant", async (t) => {
  const project = await folder(t);
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const link = await linkHost(laptop, studio, { action: "inviteControl" });
  assert.ok(link?.control, "The sharing host must issue an explicit control grant");
  const target = { id: link.id, revision: link.revision };
  const local = laptop.owner.views[0].selected;
  const selected = studio.owner.views[0].selected;
  const remote = (revision: string) =>
    connectViewer(new WebSocket(laptop.local), {
      token: laptop.clientToken,
      target: { ...target, revision },
      selected,
    });
  await assert.rejects(remote("stale"), /4401/);
  const deskSocket = new WebSocket(laptop.local);
  const desk = await connectViewer(deskSocket, { token: laptop.clientToken, target, selected });
  t.after(() => desk.close());
  assert.equal(desk.views[0].selected, selected);
  assert.equal(desk.views[0].hosts, undefined, "A link cannot expose a third host");
  assert.equal(desk.views[0].remoteAccess?.host, link.id);
  assert.equal(desk.views[0].remoteAccess?.terminal, false);
  assert.equal(desk.views[0].remoteAccess?.workspace, true);
  await thread(desk, selected).act({ type: "setDraft", draft: "Only on Studio" });
  await t.waitFor(
    () =>
      assert.ok(studio.owner.views.some((v) => v.threads?.[selected]?.draft === "Only on Studio")),
    wait,
  );
  assert.ok(!laptop.owner.views.some((v) => v.threads?.[local]?.draft === "Only on Studio"));
  await assert.rejects(desk.request({ type: "hosts", action: "list" }), /unavailable/);
  await assert.rejects(desk.request({ type: "phones", action: "forget" }), /unavailable/);
  const url = laptop.remote.replace("http", "ws") + "/client";
  const { pair } = await laptop.owner.request({ type: "phones", action: "pair" });
  const device = await exchange(url, pair);
  const { devices } = await laptop.owner.request({ type: "phones", action: "list" });
  const pairing = devices[0]!.id;
  await assert.rejects(
    connectViewer(new WebSocket(url, { origin: "https://localhost" }), {
      version: 1,
      device,
      target,
      selected,
    }),
    /4401/,
    "A paired relay must name its original pairing",
  );
  const socket = new WebSocket(url, { origin: "https://localhost" });
  const mobile = await connectViewer(socket, {
    version: 1,
    device,
    target: { ...target, pairing },
    selected,
  });
  t.after(() => mobile.close());
  assert.equal(
    mobile.views[0].remoteAccess?.workspace,
    false,
    "A phone cannot gain workspace access",
  );
  for (const viewer of [desk, mobile]) {
    await assert.rejects(
      viewer.request({ type: "remoteChoices", threadId: selected, host: "auto" }),
      /unavailable/,
    );
    await assert.rejects(
      viewer.request({
        type: "runRemote",
        threadId: selected,
        run: {
          host: "auto",
          branch: "relay",
          title: "Review",
          message: "Check trails",
          provider: "claude",
        },
      }),
      /unavailable/,
    );
    await assert.rejects(
      viewer.request({
        type: "remoteResult",
        threadId: selected,
        host: link.id,
        taskId: "sample",
      }),
      /unavailable/,
    );
  }
  const rename = {
    type: "renameThread",
    expectedTitle: desk.views[0].threads[selected]!.title,
    newTitle: "Field notes",
  } as const;
  await assert.rejects(thread(mobile, selected).act(rename), /unavailable/);
  await thread(desk, selected).act(rename);
  await t.waitFor(
    () => assert.ok(mobile.views.some((v) => v.threads?.[selected]?.title === rename.newTitle)),
    wait,
  );
  const closed = once(socket, "close", { signal: AbortSignal.timeout(5000) });
  await laptop.owner.request({ type: "phones", action: "revoke", id: pairing });
  assert.equal((await closed)[0], 4401, "Revoking the phone closes its relay");
  const origin = "https://laptop.example.org";
  async function pairBrowser() {
    const code = await laptop.owner.request({
      type: "phones",
      action: "pairWorkspace",
      terminal: true,
    });
    const response = await fetch(laptop.remote + "/pair", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ version: 1, pair: code.pair, name: "Browser" }),
    });
    assert.equal(response.status, 204);
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    return () => new WebSocket(url, { origin, headers: { cookie } });
  }
  const first = await pairBrowser();
  const root = await connectViewer(first(), { version: 1, cookie: true });
  const original = root.views[0].remoteAccess!.id;
  root.close();
  const open = (ws: WebSocket, pairing: string) =>
    connectViewer(ws, { version: 1, cookie: true, target: { ...target, pairing }, selected });
  const previous = await open(first(), original);
  previous.close();
  await laptop.owner.request({ type: "phones", action: "revoke", id: original });
  const replacement = await pairBrowser();
  // The linked socket can reconnect before the signed-in socket detects a new cookie.
  await assert.rejects(
    open(replacement(), original),
    /4401/,
    "A replacement pairing cannot resume a linked viewer",
  );
  const next = await connectViewer(replacement(), { version: 1, cookie: true });
  const current = next.views[0].remoteAccess!.id;
  next.close();
  assert.notEqual(current, original);
  const browser = await open(replacement(), current);
  t.after(() => browser.close());
  assert.equal(browser.views[0].remoteAccess?.workspace, true);
  assert.equal(browser.views[0].remoteAccess?.terminal, false);
  await assert.rejects(
    browser.request({ type: "terminal", command: { type: "close", id: "shell" } }),
    /unavailable/,
  );
  await desk.request({ type: "projects" });
  const deskClosed = once(deskSocket, "close", { signal: AbortSignal.timeout(5000) });
  const [grant] = (await studio.manage({ action: "list" })).grants;
  assert.ok(grant?.control);
  await studio.manage({ action: "revoke", id: grant.id });
  assert.equal((await deskClosed)[0], 4401, "Revoking the grant closes its relay");
  await assert.rejects(remote(link.revision), /4401/);
  await laptop.owner.request({ type: "projects" });
});

test("a controlling viewer cannot follow a nested target", async (t) => {
  const studio = await startHost(t, "studio", await folder(t));
  const { invitation } = await studio.manage({ action: "inviteControl" });
  const code = new URL(invitation!).hash.split(".")[1]!;
  const { hello, reply } = await ask(studio.remote, { type: "link", code, name: "Desk" });
  assert.ok(reply?.type === "linked" && reply.control);
  const disabled = await ask(studio.remote, {
    type: "execution",
    id: hello!.id,
    secret: reply.secret,
    operation: {
      action: "probe",
      repository: "sample",
      provider: "claude",
      branch: "review",
      tools: [],
    },
  });
  assert.equal(disabled.code, 4401, "A control grant cannot enable remote execution");
  assert.equal(disabled.reply, undefined);
  const attempt = await ask(studio.remote, {
    type: "control",
    id: hello!.id,
    secret: reply.secret,
    workspace: true,
    selection: { target: { id: "cabin", revision: "other" } },
  });
  assert.equal(attempt.code, 4401);
  assert.equal(attempt.reply, undefined);
});

test("workspace edits and commits stay on the linked computer", async (t) => {
  const root = await folder(t);
  const local = await folder(t);
  const studio = await startHost(t, "studio", root);
  const laptop = await startHost(t, "laptop", local);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
  git("init", "-q", "-b", "main", "--template=");
  git("config", "core.hooksPath", join(root, ".git", "disabled-test-hooks"));
  git("config", "commit.gpgSign", "false");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  for (const dir of [root, local]) await writeFile(join(dir, "notes.txt"), "draft");
  await writeFile(join(root, "neighbor.txt"), "keep");
  const link = await linkHost(laptop, studio, { action: "inviteControl" });
  assert.ok(link?.control);
  const viewer = await connectViewer(new WebSocket(laptop.local), {
    token: laptop.clientToken,
    target: { id: link.id, revision: link.revision },
    selected: studio.owner.views[0].selected,
  });
  t.after(() => viewer.close());
  await assert.rejects(
    viewer.request({
      type: "terminal",
      command: { type: "open", id: crypto.randomUUID(), root, cols: 80, rows: 24 },
    }),
    /unavailable/,
  );
  await assert.rejects(viewer.request({ type: "addRoot", root: local }), /unavailable/);
  const save = {
    type: "saveDocument",
    root,
    path: "notes.txt",
    expected: "draft",
    text: "reviewed",
  } as const;
  await assert.rejects(viewer.request({ ...save, root: local }));
  await viewer.request(save);
  await assert.rejects(viewer.request({ ...save, text: "late" }), /changed/);
  const read = { type: "query", root, query: { type: "document", path: save.path } } as const;
  assert.deepEqual(await studio.owner.request(read), { ...read.query, text: save.text });
  const list = await viewer.request({
    type: "query",
    root,
    query: { type: "changes", staging: true },
  });
  const version = list.changes.find((row) => row.path === save.path)?.version;
  assert.ok(version);
  await viewer.request({
    type: "git",
    root,
    action: { type: "stage", path: save.path, version },
  });
  const { snapshot } = await viewer.request({
    type: "query",
    root,
    query: { type: "changes" },
  });
  assert.ok(snapshot);
  await viewer.request({
    type: "git",
    root,
    action: { type: "commit", snapshot, message: "Review notes" },
  });
  assert.equal(git("show", "HEAD:notes.txt"), save.text);
  assert.equal(git("ls-tree", "--name-only", "HEAD").trim(), save.path);
  assert.equal(readFileSync(join(root, "neighbor.txt"), "utf8"), "keep");
  assert.equal(readFileSync(join(local, save.path), "utf8"), "draft");
  assert.equal(existsSync(join(local, ".git")), false);
});

test("only a live control link can open a viewer after restart or replacement", async (t) => {
  const project = await folder(t);
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const open = (socket: WebSocket, id: string, revision: string) =>
    connectViewer(socket, { token: laptop.clientToken, target: { id, revision } });
  const {
    links: [first],
  } = await laptop.manage({ action: "link", invitation: await studio.invite() });
  assert.ok(first && !first.control);
  await assert.rejects(open(new WebSocket(laptop.local), first.id, first.revision), /4401/);
  await laptop.manage({ action: "unlink", id: first.id, revision: first.revision });
  await linkHost(laptop, studio, { action: "inviteControl" });
  await laptop.stop();
  await studio.stop();
  await studio.start();
  await laptop.start();
  const [link] = (await laptop.manage({ action: "list" })).links;
  assert.ok(link?.control);
  assert.equal(link.id, first.id);
  await assert.rejects(open(new WebSocket(laptop.local), first.id, first.revision), /4401/);
  const ws = new WebSocket(laptop.local);
  const active = await open(ws, link.id, link.revision);
  t.after(() => active.close());
  assert.equal(active.views[0].remoteAccess?.host, link.id);
  const closed = once(ws, "close", { signal: AbortSignal.timeout(5000) });
  await laptop.manage({ action: "unlink", id: link.id, revision: link.revision });
  assert.equal((await closed)[0], 4401);
  assert.deepEqual((await studio.manage({ action: "list" })).grants, []);
});

test("linked hosts stay off unless the server starts with the switch", async (t) => {
  const project = await folder(t);
  const [studio, laptop] = await Promise.all([
    startHost(t, "studio", project),
    startHost(t, "laptop", project),
  ]);
  await laptop.manage({ action: "link", invitation: await studio.invite() });
  for (const host of [studio, laptop]) {
    await host.stop();
    await host.start({ linked: false });
    assert.equal(host.owner.views[0].hosts, undefined, "Links stay hidden without the switch");
    await assert.rejects(host.manage({ action: "list" }), {
      code: "linkedHostsDisabled",
      message: "Linked hosts are off. Start both servers with TUKI_LINKED_HOSTS=1.",
    });
    assert.equal((await fetch(host.remote + "/host")).status, 404);
  }
  await laptop.stop();
  await laptop.start();
  const status = () => Object.values(linkedHosts(laptop.owner.views))[0]?.status;
  await t.waitFor(() => assert.equal(status(), "update"), wait);
});

async function connectWorker(
  t: TestContext,
  source: Awaited<ReturnType<typeof startHost>>,
  worker: Awaited<ReturnType<typeof startHost>>,
  action: "invite" | "inviteControl",
) {
  const link = await linkHost(source, worker, { action });
  await t.waitFor(
    () => assert.equal(linkedHosts(source.owner.views)[link.id]?.status, "connected"),
    wait,
  );
  return link;
}

async function remotePair(t: TestContext) {
  const desk = await folder(t);
  const studio = await folder(t);
  const origin = await folder(t);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git(tmpdir(), "init", "--bare", "-b", "main", origin);
  git(tmpdir(), "clone", origin, desk);
  const commit = async (text: string) => {
    await writeFile(join(desk, "note.txt"), text);
    git(desk, "add", "note.txt");
    git(desk, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", text);
    git(desk, "push", "origin", "HEAD:main");
  };
  await commit("old");
  git(tmpdir(), "clone", origin, studio);
  await commit("requested");
  const source = await startHost(t, "desk", desk, { execution: true });
  const worker = await startHost(t, "studio", studio, { execution: true });
  await source.manage({ action: "rename", name: "Desk" });

  return { desk, studio, origin, git, source, worker };
}

test("remote execution retains a blank origin while the worker is registering a thread", async (t) => {
  const { source, worker, desk, studio, git } = await remotePair(t);
  const link = await connectWorker(t, source, worker, "inviteControl");
  const empty = {
    type: "newThread",
    root: desk,
    provider: "claude",
    draft: "",
    parentId: null,
  } as const;
  const parent = await source.owner.request(empty);
  using db = new DatabaseSync(join(worker.profile, "tuki.sqlite3"), { timeout: 5000 });
  db.exec("BEGIN IMMEDIATE");
  const launch = source.owner.request({
    type: "runRemote",
    threadId: parent,
    run: {
      host: link.id,
      branch: "pending",
      provider: "claude",
      title: "Review",
      message: "approval",
    },
  });
  try {
    await t.waitFor(() => assert.ok(git(studio, "branch", "--list", "pending")), wait);
    const next = await source.owner.request(empty);
    await t.waitFor(() => assert.ok(latestChat(source.owner, next)), wait);
  } finally {
    db.exec("ROLLBACK");
  }
  const receipt = await launch;
  await source.stop();
  await source.start();
  const reopened = await source.openOwner(parent);
  try {
    assert.equal(reopened.views[0].selected, parent);
    const links = reopened.views[0].entries?.changed.flatMap(([, e]) =>
      e.type === "notice" && e.remoteThread ? [e.remoteThread] : [],
    );
    assert.deepEqual(links, [{ host: link.id, threadId: receipt.threadId }]);
  } finally {
    await reopened.close();
  }
});

test("remote execution rolls back the worker's Git branch when registration fails", async (t) => {
  const { source, worker, studio, git, desk } = await remotePair(t);
  git(studio, "config", "core.precomposeunicode", "true");
  const link = await connectWorker(t, source, worker, "inviteControl");
  const branch = "cafe\u0301/review";
  const launch = () =>
    source.owner.request({
      type: "runRemote",
      threadId: source.owner.views[0].selected,
      run: {
        host: link.id,
        branch,
        provider: "claude",
        title: "Review",
        message: "report workspace",
      },
    });
  const checkouts = () => git(studio, "worktree", "list", "--porcelain");
  const refs = () => git(studio, "for-each-ref", "--format=%(refname)", "refs/heads");
  const before = [checkouts(), refs()];
  git(
    desk,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-m",
    "Local only",
  );
  const head = git(desk, "rev-parse", "HEAD");
  await assert.rejects(launch(), new RegExp(head.slice(0, 12) + ".*pushed"));
  assert.deepEqual([checkouts(), refs()], before);
  git(desk, "push", "origin", "HEAD:main");
  using db = new DatabaseSync(join(worker.profile, "tuki.sqlite3"), { timeout: 5000 });
  db.exec(
    "CREATE TRIGGER reject_thread BEFORE INSERT ON threads BEGIN SELECT RAISE(FAIL, 'unavailable'); END",
  );
  await assert.rejects(launch(), /Could not start the task at commit/);
  assert.deepEqual(
    [checkouts(), refs()],
    before,
    "Failed registration must remove only the new checkout and branch",
  );
  db.exec("DROP TRIGGER reject_thread");
  const started = await launch();
  const effective = process.platform === "darwin" ? branch.normalize("NFC") : branch;
  assert.equal(started.branch, effective);
  assert.ok(
    refs()
      .split(/\r?\n/)
      .includes("refs/heads/" + effective),
  );
  assert.equal(git(studio, "rev-parse", effective), git(desk, "rev-parse", "HEAD"));
});

test("remote execution counts scheduled background work after the foreground reply", async (t) => {
  const { worker, studio, git } = await remotePair(t);
  const { invitation } = await worker.manage({ action: "inviteControl" });
  const code = new URL(invitation!).hash.split(".")[1]!;
  const { hello, reply } = await ask(worker.remote, { type: "link", code, name: "Desk" });
  assert.ok(reply?.type === "linked" && reply.control);
  const repository = createHash("sha256")
    .update(git(studio, "remote", "get-url", "origin"))
    .digest("base64");
  const probe = () =>
    ask(worker.remote, {
      type: "execution",
      id: hello!.id,
      secret: reply.secret,
      operation: { action: "probe", repository, provider: "claude", branch: "review", tools: [] },
    });
  const load = async () => {
    const response = await probe();
    assert.ok(response.reply?.type === "execution" && response.reply.reply.kind === "capacity");
    return response.reply.reply.capacity.busy;
  };
  using db = new DatabaseSync(join(worker.profile, "phones.sqlite3"), { timeout: 5000 });
  db.exec(
    "CREATE TRIGGER fail_use BEFORE UPDATE OF used ON host_grants BEGIN SELECT RAISE(FAIL, 'unavailable'); END",
  );
  assert.equal(
    (await probe()).code,
    1011,
    "A temporary registry failure must not report revocation",
  );
  db.exec("DROP TRIGGER fail_use");
  assert.equal(await load(), 0);
  await worker.owner.request({ type: "preferences", changes: { labScheduledTasks: true } });
  const { id, revision } = await worker.owner.request({
    type: "createSchedule",
    spec: {
      name: "Background review",
      root: studio,
      provider: "claude",
      prompt: "workflow worker",
      timing: { type: "interval", minutes: 10 },
    },
  });
  const { lastThreadId } = await worker.owner.request({ type: "runSchedule", id, revision });
  assert.ok(lastThreadId);
  await t.waitFor(
    () =>
      assert.ok(
        worker.owner.views.some((v) => v.threads?.[lastThreadId]?.scheduleStatus === "completed"),
      ),
    wait,
  );
  assert.equal(await load(), 1, "A scheduled child is still working after the foreground reply");
  const [grant] = (await worker.manage({ action: "list" })).grants;
  await worker.manage({ action: "revoke", id: grant!.id });
  assert.equal((await probe()).code, 4401);
});

test("remote execution blocks provider handoff until the worker finishes", async (t) => {
  const { source, worker } = await remotePair(t);
  const link = await connectWorker(t, source, worker, "inviteControl");
  const parent = source.owner.views[0].selected;
  const p = thread(source.owner, parent);
  await p.act({ type: "submit", text: "save parent" });
  await t.waitFor(() => assert.equal(latestChat(source.owner, parent)?.canHandoff, true), wait);
  const observer = await connectViewer(new WebSocket(source.local), {
    token: source.clientToken,
    selected: parent,
  });
  t.after(() => observer.close());
  assert.equal(observer.views[0].chat.canHandoff, true);
  const receipt = await source.owner.request({
    type: "runRemote",
    threadId: parent,
    run: {
      host: link.id,
      branch: "review",
      provider: "claude",
      title: "Review",
      message: "approval",
    },
  });
  const child = await connectViewer(new WebSocket(worker.local), {
    token: worker.clientToken,
    selected: receipt.threadId,
  });
  t.after(() => child.close());
  const approval = () => latestChat(child, receipt.threadId)?.permissions[0];
  await t.waitFor(() => assert.ok(approval()), wait);
  const handoff = { type: "handoff", from: "claude", provider: "codex" } as const;
  await assert.rejects(p.act(handoff), /Finish delegated tasks/);
  await t.waitFor(() => assert.equal(latestChat(observer, parent)?.canHandoff, false), wait);
  await thread(child, receipt.threadId).act({
    type: "respond",
    requestId: approval()!.requestId,
    optionId: "once",
  });
  await t.waitFor(() => assert.equal(latestChat(observer, parent)?.canHandoff, true), wait);
  await p.act(handoff);
  await t.waitFor(
    () => assert.ok(observer.views.some((v) => v.threads?.[parent]?.provider === "codex")),
    wait,
  );
});

test("remote execution protects an empty parent from viewer and agent provider changes", async (t) => {
  const { source, worker, desk } = await remotePair(t);
  const link = await connectWorker(t, source, worker, "inviteControl");
  const empty = {
    type: "newThread",
    root: desk,
    provider: "claude",
    draft: "",
    parentId: null,
  } as const;
  const parent = await source.owner.request(empty);
  const p = thread(source.owner, parent);
  await t.waitFor(() => assert.ok(latestChat(source.owner, parent)?.options.length), wait);
  await p.act({ type: "setDraft", draft: "Review" });
  await p.act({ type: "setDraft", draft: "" });
  await p.access(false, latestChat(source.owner, parent)!.workspaceTools!.revision);
  await p.act({ type: "setBrowserAccess", enabled: false });
  const agent = await connectViewer(new WebSocket(source.local), { token: source.clientToken });
  t.after(() => agent.close());
  const other = await agent.request(empty);
  await t.waitFor(() => assert.ok(latestChat(agent, other)?.options.length), wait);
  const caller = thread(agent, other);
  await caller.access(true, latestChat(agent, other)!.workspaceTools!.revision);
  const configure = () =>
    caller.call(t, "tuki_thread_configure", { threadId: parent, provider: "codex" });
  const receipt = await source.owner.request({
    type: "runRemote",
    threadId: parent,
    run: {
      host: link.id,
      branch: "pending",
      provider: "claude",
      title: "Review",
      message: "approval",
    },
  });
  const child = await connectViewer(new WebSocket(worker.local), {
    token: worker.clientToken,
    selected: receipt.threadId,
  });
  t.after(() => child.close());
  await t.waitFor(() => assert.ok(latestChat(child, receipt.threadId)?.permissions[0]), wait);
  const viewerChange = () => p.act({ type: "changeProvider", provider: "codex" });
  assert.match((await configure()).error, /Finish delegated tasks/);
  await assert.rejects(viewerChange(), /Finish delegated tasks/);
  const observer = await connectViewer(new WebSocket(source.local), {
    token: source.clientToken,
    selected: parent,
  });
  t.after(() => observer.close());
  assert.equal(observer.views[0].threads[parent]?.provider, "claude");
  const links = observer.views[0].entries?.changed.flatMap(([, e]) =>
    e.type === "notice" && e.remoteThread ? [e.remoteThread] : [],
  );
  assert.deepEqual(links, [{ host: link.id, threadId: receipt.threadId }]);
  const impact = () => observer.request({ type: "threadImpact", threadId: parent });
  const board = await observer.request({ type: "taskGraph", threadId: parent, root: desk });
  assert.deepEqual(board.tasks, []);
  const { review, ...summary } = await impact();
  assert.ok(review);
  assert.deepEqual(summary, {
    tasks: 0,
    unfinished: 0,
    remoteTasks: 1,
    subthreads: 0,
    checkout: null,
  });
  const remove = () => p.act({ type: "deleteThread", review });
  await assert.rejects(remove(), /remote work/i);
  const before = observer.views.length;
  await source.manage({ action: "unlink", id: link.id, revision: link.revision });
  await t.waitFor(
    () => assert.ok(observer.views.slice(before).some((v) => v.taskGraphRevision)),
    wait,
  );
  assert.equal((await impact()).remoteTasks, 0);
  await assert.rejects(remove(), /review/i);
  assert.equal((await configure()).provider, "codex");
  await t.waitFor(
    () => assert.ok(observer.views.some((v) => v.threads?.[parent]?.provider === "codex")),
    wait,
  );
});

test("remote execution shares the parent limit across workers and a source restart", async (t) => {
  const { source, worker, git, origin, studio } = await remotePair(t);
  const east = await folder(t);
  git(tmpdir(), "clone", origin, east);
  const second = await startHost(t, "east", east, { execution: true });
  const ids: string[] = [];
  for (const host of [worker, second]) {
    const { id } = await connectWorker(t, source, host, "inviteControl");
    assert.ok(!ids.includes(id));
    ids.push(id);
  }
  const parent = source.owner.views[0].selected;
  const p = thread(source.owner, parent);
  await p.act({ type: "submit", text: "save parent" });
  await t.waitFor(() => {
    assert.ok(
      source.owner.views
        .flatMap((v) => v.entries?.changed ?? [])
        .some(([, e]) => e.type === "agent" && e.text.includes("Received: save parent")),
    );
    assert.equal(latestChat(source.owner, parent)?.status, "ready");
  }, wait);
  await p.access(true, latestChat(source.owner, parent)!.workspaceTools!.revision);
  const run = (i: number) => ({
    host: ids[i % 2]!,
    provider: "claude",
    title: "Pending",
    message: "approval",
    branch: "pending-" + i,
  });
  let firstTask = "";
  for (let i = 0; i < 8; i++) {
    const start = await p.call(t, "tuki_run_remote", run(i));
    assert.equal(start.host, run(i).host);
    if (i === 0) {
      firstTask = start.taskId;
      const pending = await source.owner.request({
        type: "remoteResult",
        host: start.host,
        threadId: parent,
        taskId: start.taskId,
      });
      assert.equal(pending.taskId, start.taskId);
      assert.equal(pending.result, null);
      assert.equal(pending.truncated, false);
    }
  }
  assert.match((await p.call(t, "tuki_run_remote", run(8))).error, /eight concurrent/);
  await source.stop();
  await source.start({ execution: false });
  await t.waitFor(
    () => assert.equal(linkedHosts(source.owner.views)[ids[0]!]?.status, "connected"),
    wait,
  );
  const disabled = await connectViewer(new WebSocket(source.local), {
    token: source.clientToken,
    selected: parent,
  });
  try {
    assert.equal(
      disabled.views[0].chat.canHandoff,
      false,
      "Disabling execution must preserve confirmed reservations",
    );
    await assert.rejects(
      thread(disabled, parent).act({ type: "handoff", from: "claude", provider: "codex" }),
      /Finish delegated tasks/,
    );
    await assert.rejects(
      disabled.request({ type: "runRemote", threadId: parent, run: run(8) }),
      /No eligible computer/,
    );
    await assert.rejects(
      disabled.request({
        type: "remoteResult",
        host: ids[0]!,
        threadId: parent,
        taskId: firstTask,
      }),
      /No eligible computer/,
    );
  } finally {
    await disabled.close();
  }
  await source.stop();
  await source.start();
  for (const id of ids)
    await t.waitFor(
      () => assert.equal(linkedHosts(source.owner.views)[id]?.status, "connected"),
      wait,
    );
  const local = await connectViewer(new WebSocket(source.local), {
    token: source.clientToken,
    selected: parent,
  });
  try {
    assert.equal(local.views[0].selected, parent);
    assert.equal(local.views[0].chat.canHandoff, false, "Restored remote jobs still block handoff");
    await assert.rejects(
      local.request({ type: "runRemote", threadId: parent, run: run(8) }),
      /eight concurrent/,
    );
    assert.equal(git(studio, "branch", "--list", "pending-8"), "");
    const removed = (await source.manage({ action: "list" })).links.find((l) => l.id === ids[1])!;
    await source.manage({ action: "unlink", id: removed.id, revision: removed.revision });
    const next = await local.request({ type: "runRemote", threadId: parent, run: run(8) });
    assert.equal(next.host, ids[0]);
    assert.equal(git(studio, "branch", "--show-current"), "main");
    assert.equal(git(studio, "rev-parse", "pending-8"), next.commit);
    const [last] = (await source.manage({ action: "list" })).links;
    assert.equal(latestChat(local, parent)?.canHandoff, false);
    await source.manage({ action: "unlink", id: last!.id, revision: last!.revision });
    await t.waitFor(() => assert.equal(latestChat(local, parent)?.canHandoff, true), wait);
    await local.close();
    await source.stop();
    await source.start();
    const reopened = await source.openOwner(parent);
    try {
      const links = reopened.views[0].entries?.changed.flatMap(([, e]) =>
        e.type === "notice" && e.remoteThread ? [e.remoteThread] : [],
      );
      assert.deepEqual(links, [{ host: next.host, threadId: next.threadId }]);
    } finally {
      await reopened.close();
    }
  } finally {
    await local.close();
  }
});

test("remote execution pins a Git commit and runs once on an eligible controlled host", async (t) => {
  const { desk, studio, origin, git, source, worker } = await remotePair(t);
  const threadId = source.owner.views[0].selected;
  const launch = (host: string, branch: string, owner = threadId, os?: string) =>
    source.owner.request({
      type: "runRemote",
      threadId: owner,
      run: {
        host,
        branch,
        os,
        provider: "claude",
        title: "Remote review",
        message: "report workspace",
      },
    });
  const choices = (host: string, owner = threadId) =>
    source.owner.request({ type: "remoteChoices", threadId: owner, host });
  const readOnly = await connectWorker(t, source, worker, "invite");
  await assert.rejects(choices(readOnly.id), /eligible|control/i);
  await assert.rejects(launch(readOnly.id, "read-only"), /eligible|control/i);
  await source.manage({ action: "unlink", id: readOnly.id, revision: readOnly.revision });
  const target = await connectWorker(t, source, worker, "inviteControl");
  await assert.rejects(choices(target.id, "stale"), /Selected conversation/);
  const activeWorker = worker.owner.views[0].selected;
  await thread(worker.owner, activeWorker).act({ type: "submit", text: "list choices" });
  await t.waitFor(
    () => assert.equal(latestChat(worker.owner, activeWorker)?.status, "ready"),
    wait,
  );
  const available = await choices(target.id);
  assert.deepEqual(Object.keys(available).sort(), ["agents", "tools"]);
  assert.deepEqual(available.agents.claude, ["demo", "other"]);
  assert.ok(available.tools.includes("git"));
  assert.ok(available.tools.every((id) => /^[a-z0-9]+$/.test(id)));
  assert.deepEqual(await choices("auto"), available);
  await assert.rejects(
    launch("auto", "wrong-os", threadId, process.platform === "win32" ? "linux" : "windows"),
    /eligible/i,
    "An incompatible OS must block remote execution",
  );
  const automatic = {
    host: "auto",
    branch: "ineligible",
    provider: "claude",
    title: "Requirements",
    message: "check requirements",
  };
  const dispatch = (extra: Partial<import("@tuki/protocol").RemoteRun>) =>
    source.owner.request({ type: "runRemote", threadId, run: { ...automatic, ...extra } });
  await assert.rejects(dispatch({ title: "a".repeat(121) }), /delegation limits/);
  await assert.rejects(dispatch({ message: "a".repeat(32_001) }), /delegation limits/);
  await assert.rejects(dispatch({ model: "a".repeat(129) }), /model ID/);
  await assert.rejects(dispatch({ minMemoryMb: 4294967295 }), /eligible/);
  await assert.rejects(dispatch({ tools: ["../git"] }), /eligible/);
  await assert.rejects(dispatch({ provider: "missing" }), /eligible/);
  assert.equal(git(studio, "branch", "--list", "ineligible", "read-only", "wrong-os"), "");
  await writeFile(join(desk, "note.txt"), "uncommitted");
  const busy = await folder(t);
  git(tmpdir(), "clone", origin, busy);
  const other = await startHost(t, "busy", busy, { execution: true });
  const { id: otherId } = await linkHost(source, other, { action: "inviteControl" });
  assert.notEqual(otherId, target.id);
  const active = other.owner.views[0].selected;
  await thread(other.owner, active).act({ type: "submit", text: "approval" });
  await t.waitFor(
    () => assert.ok(linkedHosts(source.owner.views)[otherId]?.threads[active]?.waiting),
    wait,
  );
  const title = "\u754c".repeat(120);
  const message = "report workspace ".padEnd(32_000, "\u754c");
  const launching = dispatch({ branch: "review", title, message });
  assert.equal(
    await Promise.race([
      launching.then(() => "launch"),
      source.manage({ action: "list" }).then(() => "list"),
    ]),
    "list",
    "probes and Git must not stall other commands on the same socket",
  );
  const receipt = await launching;
  assert.equal(git(busy, "branch", "--list", "review"), "");
  assert.equal(receipt.host, target.id, "Automatic selection returns the eligible worker");
  assert.equal(receipt.commit, git(desk, "rev-parse", "HEAD"));
  const row = () => linkedHosts(source.owner.views)[target.id]?.threads[receipt.threadId];
  await t.waitFor(() => assert.ok(row()), wait);
  assert.equal(row()!.title, title);
  const checkout = row()!.workspace;
  assert.notEqual(checkout, studio);
  assert.equal(git(checkout, "branch", "--show-current"), "review");
  assert.equal(readFileSync(join(checkout, "note.txt"), "utf8"), "requested");
  assert.equal(readFileSync(join(studio, "note.txt"), "utf8"), "old");
  assert.equal(git(desk, "branch", "--show-current"), "main");
  await assert.rejects(launch(target.id, "review"), /eligible|start|branch/i);
  git(studio, "branch", "notes/trails");
  git(studio, "branch", "guides");
  git(busy, "branch", "guides/trails-old");
  git(busy, "branch", "notes-old");
  git(studio, "config", "core.ignorecase", "true");
  for (const existing of ["Trial", "Manual", "Routes/trails"]) git(studio, "branch", existing);
  git(busy, "branch", "TRIAL-old");
  git(busy, "config", "core.precomposeunicode", "true");
  const branches = () => git(studio, "for-each-ref", "--format=%(refname)", "refs/heads");
  git(studio, "config", "core.precomposeunicode", "true");
  git(studio, "branch", "caf\u00e9");
  const accent = process.platform === "darwin" ? "cafe\u0301" : "caf\u00e9";
  const before = branches();
  for (const branch of [
    "guides/trails",
    "notes",
    "trial",
    "manual/trails",
    "routes",
    accent + "/review",
  ]) {
    const next = await launch("auto", branch);
    assert.equal(next.host, otherId, "skip the worker with a conflicting branch path");
    assert.equal(next.branch, branch.normalize("NFC"));
    assert.equal(git(busy, "rev-parse", next.branch), receipt.commit);
    assert.equal(branches(), before, "the ineligible worker never creates a branch");
  }
  const alternate = await launch("auto", "review");
  assert.equal(alternate.host, otherId, "skip the idle worker where the branch already exists");
  assert.equal(git(busy, "rev-parse", "review"), receipt.commit);
  const result = async (taskId: string) =>
    source.owner.request({ type: "remoteResult", threadId, host: target.id, taskId });
  await t.waitFor(
    async () => assert.equal((await result(receipt.taskId)).status, "completed"),
    wait,
  );
  assert.equal(readFileSync(join(desk, "note.txt"), "utf8"), "uncommitted");
  await writeFile(join(checkout, "review.txt"), "Reviewed");
  git(checkout, "add", "review.txt");
  git(
    checkout,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-m",
    "Review",
  );
  git(checkout, "push", "origin", "HEAD:review");
  git(desk, "fetch", "origin", "review");
  assert.equal(git(desk, "show", "FETCH_HEAD:review.txt"), "Reviewed");
  assert.equal(readFileSync(join(desk, "note.txt"), "utf8"), "uncommitted");
  await assert.rejects(result(receipt.taskId + "x"));
  const reply = await result(receipt.taskId);
  assert.equal(reply.truncated, true);
  const prefix = "Received: report workspace ";
  assert.equal(reply.result, prefix + "\u754c".repeat(Math.floor((32_000 - prefix.length) / 3)));
  // Keep each group within the eight reservations per parent, even on fast hosts.
  const unicodeParent = await source.owner.request({
    type: "newThread",
    root: source.owner.views[0].threads[threadId]!.workspace,
    provider: "claude",
    draft: "",
    parentId: null,
  });
  git(studio, "branch", "Stra\u00dfe");
  git(studio, "branch", "\u039f\u03a3/review");
  for (const branch of ["STRASSE/review", "\u03bf\u03c2"]) {
    const next = await launch("auto", branch, unicodeParent);
    assert.equal(next.host, otherId, "skip case-folded branch conflicts in either direction");
    assert.equal(git(busy, "rev-parse", next.branch), receipt.commit);
  }
  if (process.platform === "darwin") {
    // APFS matches both spellings even when Git leaves the input unchanged.
    git(studio, "config", "core.precomposeunicode", "false");
    git(busy, "config", "core.precomposeunicode", "false");
    git(studio, "branch", "re\u0301sume\u0301/review");
    git(studio, "branch", "the\u0301");
    git(studio, "branch", "entr\u00e9e");
    const original = branches();
    for (const branch of ["th\u00e9", "entre\u0301e/notes", "r\u00e9sum\u00e9"]) {
      const next = await launch("auto", branch, unicodeParent);
      assert.equal(next.host, otherId, "APFS conflicts must be excluded before scheduling");
      assert.equal(next.branch, branch);
      assert.equal(git(busy, "rev-parse", branch), receipt.commit);
      assert.equal(branches(), original);
    }
    const sibling = await launch("auto", "cafe\u0301-old", unicodeParent);
    assert.equal(sibling.host, target.id);
    assert.equal(sibling.branch, "cafe\u0301-old");
    assert.equal(git(studio, "rev-parse", sibling.branch), receipt.commit);
  }
  const parent = await source.owner.request({
    type: "newThread",
    root: source.owner.views[0].threads[threadId]!.workspace,
    provider: "claude",
    draft: "",
    parentId: null,
  });
  await t.waitFor(() => assert.ok(latestChat(source.owner, parent)?.options.length), wait);
  await assert.rejects(
    source.owner.request({
      type: "remoteResult",
      threadId: parent,
      host: target.id,
      taskId: receipt.taskId,
    }),
  );
  const p = thread(source.owner, parent);
  await p.access(true, latestChat(source.owner, parent)!.workspaceTools!.revision);
  await worker.manage({ action: "rename", name: "Workshop" });
  await t.waitFor(
    () => assert.equal(linkedHosts(source.owner.views)[target.id]?.name, "Workshop"),
    wait,
  );
  const hosts = await p.call(t, "tuki_remote_hosts");
  assert.equal(hosts.length, 2);
  assert.deepEqual(
    Object.fromEntries(hosts.map((host: { id: string; name: string }) => [host.id, host.name])),
    { [target.id]: "Workshop", [otherId]: "busy" },
    "the agent and viewer see the same names and IDs after a rename",
  );
  const delegated = await p.call(t, "tuki_run_remote", {
    host: target.id,
    branch: "review-again",
    provider: "claude",
    tools: ["git"],
    title: "Second review",
    message: "inspect the note".padEnd(32000, "."),
  });
  assert.equal(delegated.host, target.id);
  const notices = () =>
    source.owner.views
      .flatMap((v) => v.entries?.changed ?? [])
      .filter(
        ([, e]) =>
          e.type === "user" &&
          e.text.startsWith("Tuki remote task finished") &&
          e.text.includes(delegated.taskId),
      );
  await t.waitFor(() => assert.equal(notices().length, 1), wait);
  await t.waitFor(() => assert.equal(latestChat(source.owner, parent)?.status, "ready"), wait);
  const delivered = await p.call(t, "tuki_remote_result", {
    host: target.id,
    taskId: delegated.taskId,
  });
  assert.match(delivered.result, /Received: inspect the note/);
  assert.equal(Buffer.byteLength(delivered.result), 32000);
  assert.equal(delivered.truncated, true);
  const wake = notices()[0]?.[1];
  assert.ok(wake && "wakeHost" in wake && "wakeChildren" in wake);
  assert.equal(wake.wakeHost, target.id);
  assert.deepEqual(wake.wakeChildren, [delegated.threadId]);
  assert.equal(notices().length, 1);
  const gate = join(desk, ".hold-follow-up");
  using db = new DatabaseSync(join(source.profile, "phones.sqlite3"), { readOnly: true });
  const tracking = db.prepare("SELECT 1 FROM remote_tasks WHERE task = ?");
  // Keep the parent busy from launch through the read or revocation. Between
  // separate prompts an idle parent can legitimately receive a completion wake.
  const holdRemote = async (branch: string, readResult: boolean) => {
    await writeFile(gate, "");
    const before = source.owner.views.length;
    const run = { ...automatic, host: target.id, branch };
    await p.act({ type: "submit", text: "hold remote:" + JSON.stringify({ run, readResult }) });
    let receipt!: { host: string; branch: string; taskId: string; threadId: string };
    await t.waitFor(() => {
      const entry = source.owner.views
        .slice(before)
        .filter((v) => v.selected === parent)
        .flatMap((v) => v.entries?.changed ?? [])
        .findLast(([, e]) => e.type === "agent")?.[1];
      assert.ok(entry?.type === "agent");
      receipt = JSON.parse(entry.text);
      assert.equal(receipt.host, target.id);
      assert.equal(receipt.branch, branch);
      assert.equal(latestChat(source.owner, parent)?.status, "working");
    }, wait);
    return receipt;
  };
  const early = await holdRemote("read-early", true);
  await t.waitFor(
    () => assert.ok(linkedHosts(source.owner.views)[target.id]?.threads[early.threadId]),
    wait,
  );
  await t.waitFor(() => assert.equal(tracking.get(early.taskId), undefined), wait);
  await unlink(gate);
  await t.waitFor(() => assert.equal(latestChat(source.owner, parent)?.status, "ready"), wait);
  assert.ok(
    source.owner.views.some((v) =>
      v.entries?.changed.some(
        ([, e]) => e.type === "agent" && e.text.includes("Read completed result " + early.taskId),
      ),
    ),
  );
  await t.waitFor(() => {
    const child = linkedHosts(source.owner.views)[target.id]?.threads[early.threadId];
    assert.ok(child && !child.unread);
  }, wait);
  const pending = await holdRemote("before-revocation", false);
  assert.ok(tracking.get(pending.taskId));
  const [grant] = (await worker.manage({ action: "list" })).grants;
  // A grant timestamp can change for unrelated requests. Wait for this exact result.
  await t.waitFor(() => assert.equal(tracking.get(pending.taskId), undefined), wait);
  await worker.manage({ action: "revoke", id: grant!.id });
  await t.waitFor(
    () => assert.equal(linkedHosts(source.owner.views)[target.id]?.status, "ended"),
    wait,
  );
  await unlink(gate);
  await t.waitFor(() => assert.equal(latestChat(source.owner, parent)?.status, "ready"), wait);
  const revoked = await p.call(t, "tuki_remote_result", {
    host: target.id,
    taskId: delegated.taskId,
  });
  assert.match(revoked.error, /eligible|start or find/);
  assert.equal(revoked.result, undefined);
  const nested = await startHost(t, "nested", join(desk, "nested"), { execution: true });
  await nested.manage({ action: "rename", name: "Nested" });
  const { id: nestedId } = await connectWorker(t, nested, other, "inviteControl");
  await assert.rejects(
    nested.owner.request({
      type: "runRemote",
      threadId: nested.owner.views[0].selected,
      run: { ...automatic, host: nestedId, branch: "outside" },
    }),
    /repository root/,
  );
  assert.equal(git(busy, "branch", "--list", "outside"), "");
  assert.ok(
    !source.owner.views.some((v) =>
      v.entries?.changed.some(
        ([, e]) => "wakeId" in e && e.wakeId === "remote:" + target.id + ":" + early.taskId,
      ),
    ),
    "Reading a completed result must suppress its deferred wake",
  );
  assert.ok(
    !source.owner.views
      .flatMap((v) => v.entries?.changed ?? [])
      .some(
        ([, e]) =>
          e.type === "user" &&
          e.text.startsWith("Tuki remote task finished") &&
          e.text.includes(pending.taskId),
      ),
    "revocation discards a deferred wake",
  );
});

test("only an authorized desktop manages clients on a directly linked host", async (t) => {
  const studio = await startHost(t, "studio", await folder(t));
  const laptop = await startHost(t, "laptop", await folder(t));
  const origin = "https://studio.example.org";
  const control = await linkHost(laptop, studio, { action: "inviteControl" });
  assert.equal(control.manageClients, undefined);
  const manage = (target: typeof control, operation: ClientOperation) =>
    laptop.owner.request({
      type: "phones",
      action: "linked",
      host: target.id,
      revision: target.revision,
      operation,
    });
  await assert.rejects(manage(control, { action: "pair" }), /unavailable/);
  await laptop.manage({ action: "unlink", id: control.id, revision: control.revision });
  const manager = await linkHost(laptop, studio, {
    action: "inviteManager",
    control: false,
  });
  assert.equal(manager.manageClients, true);
  assert.equal(manager.control, false);
  await assert.rejects(manage(control, { action: "list" }), /unavailable/);
  const local = await connectViewer(new WebSocket(laptop.local), { token: laptop.clientToken });
  t.after(() => local.close());
  await assert.rejects(
    local.request({
      type: "phones",
      action: "linked",
      host: manager.id,
      revision: manager.revision,
      operation: { action: "pair" },
    }),
  );
  const url = studio.remote.replace("http", "ws") + "/client";
  const invite = await manage(manager, { action: "pairWorkspace" });
  assert.equal(invite.origin, origin);
  await assert.rejects(exchange(url, invite.pair), /4401/);
  const result = await fetch(studio.remote + "/pair", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, pair: invite.pair, name: "Study browser" }),
  });
  assert.equal(result.status, 204);
  const [client] = (await manage(manager, { action: "list" })).devices;
  assert.ok(client?.workspace && !client.terminal);
  assert.equal(client.name, "Study browser");
  assert.deepEqual((await laptop.owner.request({ type: "phones", action: "list" })).devices, []);
  assert.equal((await manage(manager, { action: "revoke", id: client.id })).revoked, true);
  assert.deepEqual((await studio.owner.request({ type: "phones", action: "list" })).devices, []);
  const pending = await manage(manager, { action: "pair" });
  const [grant] = (await studio.manage({ action: "list" })).grants;
  assert.ok(grant?.manageClients);
  await studio.manage({ action: "revoke", id: grant.id });
  await assert.rejects(exchange(url, pending.pair), /4401/);
  await assert.rejects(manage(manager, { action: "list" }), /unavailable/);
});
