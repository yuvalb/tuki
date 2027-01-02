// Optional, standalone process. Only the relay has access to the sender SDKs and keys.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { isAbsolute } from "node:path";

const lifetime = 60_000;

interface PushEvent {
  platform: "ios" | "android";
  token: string;
  approval: boolean;
  threadId: string;
}

type Sender = (
  token: string,
  alert: { title: string; body: string },
  data: { threadId: string },
) => unknown;
type Senders = Partial<Record<PushEvent["platform"], Sender>>;
type ModuleName = "apns2" | "firebase-admin/app" | "firebase-admin/messaging";

export async function providers(env: NodeJS.ProcessEnv, load = (name: ModuleName) => import(name)) {
  const senders: Senders = {};
  if (env.APNS_KEY_FILE) {
    if (
      !isAbsolute(env.APNS_KEY_FILE) ||
      !env.APNS_KEY_ID ||
      !env.APNS_TEAM_ID ||
      !env.APNS_TOPIC ||
      !(env.APNS_ENVIRONMENT === "sandbox" || env.APNS_ENVIRONMENT === "production")
    ) {
      throw new Error("Incomplete APNs configuration");
    }
    const { ApnsClient, Notification } = await load("apns2");
    const client = new ApnsClient({
      host:
        env.APNS_ENVIRONMENT === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com",
      team: env.APNS_TEAM_ID,
      keyId: env.APNS_KEY_ID,
      signingKey: readFileSync(env.APNS_KEY_FILE),
      defaultTopic: env.APNS_TOPIC,
      requestTimeout: 8000,
    });
    senders.ios = (token, alert, data) =>
      client.send(
        new Notification(token, {
          alert,
          data,
          expiration: new Date(Date.now() + lifetime),
        }),
      );
  }
  if (env.FCM_PROJECT_ID) {
    const { initializeApp, applicationDefault } = await load("firebase-admin/app");
    const { getMessaging } = await load("firebase-admin/messaging");
    const app = initializeApp({
      credential: applicationDefault(),
      projectId: env.FCM_PROJECT_ID,
    });
    const messaging = getMessaging(app);
    senders.android = (token, notification, data) =>
      messaging.send({
        token,
        notification,
        data,
        android: { priority: "high", ttl: lifetime },
      });
  }
  if (!senders.ios && !senders.android) throw new Error("No sender configured");
  return senders;
}

function valid(event: unknown): event is PushEvent {
  if (!event || typeof event !== "object" || Object.keys(event).length !== 4) return false;
  const { platform, token, threadId, approval } = event as Partial<PushEvent>;
  if (
    typeof approval !== "boolean" ||
    typeof threadId !== "string" ||
    !/^[\w-]{1,128}$/.test(threadId)
  )
    return false;
  if (typeof token !== "string" || token.length > 4096) return false;
  if (platform === "ios") return /^(?:[\da-f]{2})+$/i.test(token);
  return platform === "android" && /^[\w.:=-]+$/.test(token);
}

async function handle(request: IncomingMessage, authorization: Buffer, senders: Senders) {
  if (request.method !== "POST" || request.url !== "/push") return 404;
  const provided = Buffer.from(request.headers.authorization ?? "");
  if (provided.length !== authorization.length || !timingSafeEqual(provided, authorization))
    return 401;
  if (request.headers["content-type"] !== "application/json") return 415;
  const length = Number(request.headers["content-length"]);
  if (!length || length > 8192) return 413;
  let event: unknown;
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    event = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    return 400;
  }
  if (!valid(event)) return 400;
  const send = senders[event.platform];
  if (!send) return 503;
  const alert = {
    title: "Tuki",
    body: event.approval ? "A thread needs your input." : "A turn finished.",
  };
  await send(event.token, alert, { threadId: event.threadId });
  return 204;
}

export async function listen(file: string, senders: Senders) {
  if (!isAbsolute(file)) throw new Error("Use an absolute path for the relay file");
  const secret = randomBytes(32).toString("hex");
  const authorization = Buffer.from(`Bearer ${secret}`);
  const server = createServer({ requestTimeout: 10_000 }, async (request, response) => {
    // SDK errors may contain keys, tokens or the entire notification.
    const status = await handle(request, authorization, senders).catch(() => 502);
    response.writeHead(status).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Missing loopback address");
  }
  const descriptor = JSON.stringify({ port: address.port, secret });
  try {
    writeFileSync(file, descriptor, { flag: "wx", mode: 0o600 });
  } catch (error) {
    server.close();
    throw error;
  }
  server.once("close", () => {
    try {
      if (readFileSync(file, "utf8") === descriptor) unlinkSync(file);
    } catch {
      console.error("Check the private relay file after shutdown.");
    }
  });
  return server;
}

if (import.meta.main) {
  try {
    const server = await listen(
      process.env.TUKI_PUSH_RELAY_FILE ?? "",
      await providers(process.env),
    );
    console.log("Phone relay listening on loopback.");
    const stop = () => server.close(() => process.exit(0));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch {
    console.error("Cannot start the phone relay. Check sender settings, packages and relay file.");
    process.exit(1);
  }
}
