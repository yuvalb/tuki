import { expect, type Page } from "@playwright/test";
import { createServer } from "node:tls";
import { createServer as tcp, connect, type AddressInfo, type Socket } from "node:net";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { test as base, type ScriptedWorkspace } from "./scripted-workspace.ts";
import { peer } from "@tuki/testing/paths";

// The test proxy terminates TLS just like a private HTTPS reverse proxy.
// Generate and discard its certificate outside both the workspace and profile.
export async function proxyTo(port: number) {
  const tmp = await mkdtemp(join(tmpdir(), "tuki-https-"));
  const key = join(tmp, "key.pem"),
    cert = join(tmp, "cert.pem");
  try {
    const openssl =
      process.platform === "win32"
        ? join(
            execFileSync("git", ["--exec-path"], { windowsHide: true, encoding: "utf8" }).trim(),
            "../../../usr/bin/openssl.exe",
          )
        : "openssl";
    execFileSync(
      openssl,
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-subj",
        "/CN=localhost",
        "-days",
        "1",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "pipe", windowsHide: true },
    );
    const server = createServer({ key: await readFile(key), cert: await readFile(cert) });
    const sockets = new Set<Socket>();
    server.on("connection", (s) => {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    });
    server.on("secureConnection", (client) => {
      const host = connect(port, "127.0.0.1");
      client.on("error", () => host.destroy()).on("close", () => host.destroy());
      host.on("error", () => client.destroy()).on("close", () => client.destroy());
      client.pipe(host).pipe(client);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return {
      origin: "https://127.0.0.1:" + (server.address() as AddressInfo).port,
      close: async () => {
        const done = once(server, "close");
        server.close();
        for (const s of sockets) s.destroy();
        await done;
      },
    };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
type HostOptions = { script?: `${string}.ts`; env?: Record<string, string> };

export async function openPairingHost(
  workspace: Pick<ScriptedWorkspace, "open">,
  { script = peer, env }: HostOptions = {},
) {
  const listener = tcp().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = (listener.address() as AddressInfo).port;
  listener.close();
  await once(listener, "close");
  const { origin, close } = await proxyTo(port);
  try {
    const desktop = await workspace.open(script, {
      ...env,
      TUKI_REMOTE_PORT: String(port),
      TUKI_REMOTE_ORIGIN: origin,
    });
    return { desktop, origin, close };
  } catch (e) {
    await close();
    throw e;
  }
}
export async function openPhone(
  workspace: Pick<ScriptedWorkspace, "open">,
  phone: Page,
  options?: HostOptions,
) {
  const { desktop, origin, close } = await openPairingHost(workspace, options);
  try {
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await button(desktop, "Pair a phone").click();
    const code = desktop.getByRole("img", { name: "Private phone pairing code" });
    await expect(code).toBeVisible();
    // Read CSS dimensions in the renderer. Subtracting scaled screen coordinates
    // in the automation protocol introduces rounding at fractional display scales.
    expect(
      await code.evaluate((element) => {
        const { width, height } = element.getBoundingClientRect();
        return { width, height };
      }),
    ).toEqual({ width: 208, height: 208 });
    const url = await copyPairingLink(desktop);
    await phone.goto(url);
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await expect(phone).toHaveURL(origin + "/");
    await button(phone, "Pair device").click();
    await expect(button(phone, "Threads")).toBeVisible();
    await button(desktop, "Close settings").click();
    return { desktop, origin, close };
  } catch (e) {
    await close();
    throw e;
  }
}

// Register teardown before the scenario runs. A failed pairing closes its own proxy.
export const test = base.extend<{
  isolatedPhone: Page;
  pairPhone: (page: Page, options?: HostOptions) => Promise<{ desktop: Page; origin: string }>;
}>({
  isolatedPhone: async ({ browser }, use) => {
    const phone = await browser.newPage({
      ignoreHTTPSErrors: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    });
    try {
      await use(phone);
    } finally {
      await phone.close();
    }
  },
  pairPhone: async ({ workspace }, use) => {
    let host: Awaited<ReturnType<typeof openPhone>> | undefined;
    try {
      await use(async (phone, options) => {
        if (host) throw new Error("This workspace already has a paired phone host.");
        host = await openPhone(workspace, phone, options);
        return { desktop: host.desktop, origin: host.origin };
      });
    } finally {
      await host?.close();
    }
  },
});

export async function copyPairingLink(desktop: Page) {
  // Don't put even a short-lived fixture link on the OS clipboard.
  const copied = await desktop.evaluateHandle(() => {
    const link = { url: "" };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          link.url = value;
        },
      },
    });
    return link;
  });
  await button(desktop, "Copy private link").click();
  const { url } = await copied.jsonValue();
  await copied.dispose();
  return url;
}
