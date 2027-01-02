import { observeRequest } from "../observeRequest";
import { useEffect, useState } from "react";
import type { NotificationOptions, WebPushState, WebSubscription } from "@tuki/protocol";
import { onMac } from "../platform/keys";
import { useHost } from "../host/host";
import { defaultOptions } from "./notificationOptions";
import { EventChoices, PreviewChoice, Toggle } from "./NotificationControls";

function matchesServer(subscription: PushSubscription, key: string) {
  const bytes = subscription.options.applicationServerKey;
  return (
    !!bytes &&
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "") === key
  );
}

export function BrowserAlerts() {
  const { platform } = useHost();
  const [current, setCurrent] = useState<WebPushState>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [active, setActive] = useState(false);
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (onMac && navigator.maxTouchPoints > 1);
  const install = ios && !window.matchMedia("(display-mode: standalone)").matches;
  const supported =
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;
  const remote = platform.remote;
  useEffect(() => {
    if (install || !supported) return;
    return observeRequest(
      Promise.all([
        remote.request({ type: "webPush", action: "status" }),
        navigator.serviceWorker.getRegistration().then((r) => r?.pushManager.getSubscription()),
      ]),
      ([state, subscription]) => {
        setCurrent(state);
        setActive(
          !!state.choices &&
            !!subscription &&
            matchesServer(subscription, state.publicKey) &&
            Notification.permission === "granted",
        );
      },
      () => setError("Could not check browser notifications. Reopen settings to try again."),
    );
  }, [remote, install, supported]);

  async function update(choices?: NotificationOptions) {
    if (!current || pending) return;
    setPending(true);
    setError("");
    try {
      if (
        choices &&
        Notification.permission !== "granted" &&
        (await Notification.requestPermission()) !== "granted"
      ) {
        setError("Allow notifications in your browser or system settings first.");
        return;
      }
      await navigator.locks.request("tuki-web-push", async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        if (!choices) {
          if (current.revision) {
            setCurrent(
              await remote.request({
                type: "webPush",
                action: "disable",
                revision: current.revision,
              }),
            );
          }
          setActive(false);
          const subscription = await registration?.pushManager.getSubscription();
          if (subscription && matchesServer(subscription, current.publicKey))
            await subscription.unsubscribe();
          return;
        }
        if (!registration?.active) throw new Error();
        const manager = registration.pushManager;
        let subscription = await manager.getSubscription();
        if (subscription && !matchesServer(subscription, current.publicKey)) {
          await subscription.unsubscribe();
          subscription = null;
        }
        if (!subscription)
          subscription = await manager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: current.publicKey,
          });
        const { endpoint, keys } = subscription.toJSON();
        if (!endpoint || !keys?.auth || !keys.p256dh) throw new Error();
        const address: WebSubscription = { endpoint, auth: keys.auth, p256dh: keys.p256dh };
        const saved = await remote.request({
          type: "webPush",
          action: "subscribe",
          revision: current.revision,
          subscription: address,
          choices,
        });
        setCurrent(saved);
        setActive(true);
      });
    } catch {
      setError("Could not save browser notifications. Check the connection and reopen settings.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="prefs-section browser-alerts">
      <h2>Notifications</h2>
      {install ? (
        <p>
          In Safari, tap Share, then Add to Home Screen. Open Tuki from its icon, pair there if
          asked, then turn on notifications.
        </p>
      ) : !supported ? (
        <p>Web Push is unavailable in this browser. Open Tuki over HTTPS in a supported browser.</p>
      ) : (
        <>
          <Toggle
            label="Notify this browser"
            value={active}
            disabled={pending || !current}
            change={(on) =>
              void update(on ? (current?.choices ?? defaultOptions("off", "private")) : undefined)
            }
          />
          <p>
            Your computer sends encrypted alerts through your browser’s push service. The service
            sees your server address. Keep Tuki running on your computer.
          </p>
          {current?.choices && !active && (
            <>
              <p>Notifications need permission or a new subscription.</p>
              <button onClick={() => void update()} disabled={pending}>
                Remove registration
              </button>
            </>
          )}
          {active && current?.choices && (
            <>
              <EventChoices options={current.choices} pending={pending} change={update} />
              <PreviewChoice options={current.choices} pending={pending} change={update} />
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
