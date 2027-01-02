export type { BrowserTab } from "@tuki/protocol";

export type BrowserShortcut =
  | "location"
  | "new"
  | "close"
  | "next"
  | "previous"
  | "back"
  | "forward"
  | "reload"
  | "find"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset";

export function browserShortcut(
  code: string,
  command: boolean,
  alt: boolean,
  shift: boolean,
  workspace?: import("./keys").CommandId,
): BrowserShortcut | undefined {
  if (alt && code === "ArrowLeft") return "back";
  if (alt && code === "ArrowRight") return "forward";
  if (!command || alt) return;
  switch (code) {
    case "Equal":
    case "NumpadAdd":
      return "zoomIn";
    case "Minus":
    case "NumpadSubtract":
      return "zoomOut";
    case "Digit0":
    case "Numpad0":
      return "zoomReset";
    case "KeyL":
      return shift ? undefined : "location";
    case "KeyW":
      return "close";
    case "KeyR":
      return "reload";
    case "KeyF":
      // A reassigned Ctrl+F follows its new action even inside a page.
      return workspace && workspace !== "find" ? undefined : "find";
    case "Tab":
      return shift ? "previous" : "next";
  }
}

/** Keys the Mac app leaves to its menu: Close Window, Quit, Hide, Minimize and full screen. */
export function macMenuKey(
  event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
) {
  if (!event.metaKey) return false;
  // The menu matches letters, which move between layouts. Option replaces the letter.
  const letter = /^[a-z]$/i.test(event.key) ? event.key.toUpperCase() : event.code.slice(3);
  if (event.ctrlKey) return letter === "F";
  if (event.altKey) return letter === "H";
  return event.shiftKey ? letter === "W" : ["Q", "H", "M"].includes(letter);
}

export interface BrowserBounds {
  zoom: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const maxWebUrlLength = 16_384;

/** Reject credentials and any scheme that could invoke the OS or read local files. */
export function webUrl(input: string): string | null {
  if (input.length > maxWebUrlLength || !/^https?:\/\//i.test(input)) return null;
  const url = URL.parse(input);
  // The encoded address must still pass validation when reopened from storage.
  if (!url || url.username || url.password || url.href.length > maxWebUrlLength) return null;
  return url.href;
}

/** Match the loopback preview targets accepted by project actions. */
export function projectUrl(input: string): string | null {
  const address = addressUrl(input);
  if (!address || address.length > 2048 || /[?#]/.test(address)) return null;
  const url = new URL(address);
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && Number(url.port) > 0
    ? address
    : null;
}

/** Only the user's address bar accepts shorthand, including bare localhost ports. */
export function addressUrl(input: string, completion?: "com"): string | null {
  const value = input.trim();
  if (!value || value.length > maxWebUrlLength || value.includes("\\") || /[\r\n\t]/.test(value))
    return null;
  if (/^\d+$/.test(value)) {
    const port = Number(value);
    return port > 0 && port <= 65535 ? webUrl("http://localhost:" + port) : null;
  }
  if (
    completion === "com" &&
    value.toLowerCase() !== "localhost" &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(value)
  )
    return webUrl("https://www." + value + ".com");
  // Chromium accepts spaces in the host where Node's URL parser rejects them.
  const [authority] = value.replace(/^https?:\/\//i, "").split(/[/?#]/, 1);
  if (!authority || /\s/.test(authority)) return null;
  if (/^https?:\/\//i.test(value)) return webUrl(value);
  if (/^[a-z][\w+.-]*:/i.test(value) && !/^[\w.-]+:\d+(?:[/?#]|$)/.test(value)) return null;
  const host = URL.parse("https://" + value)?.hostname;
  if (!host) return null;
  const local =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    (/^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(host) &&
      /^\d+\.\d+\.\d+\.\d+$/.test(host)) ||
    /^\[f[cd][a-f0-9]{2}:/.test(host);
  return webUrl((local ? "http://" : "https://") + value);
}
