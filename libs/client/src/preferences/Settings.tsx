import { SettingHelp } from "./SettingHelp";
import { Monitor, Moon, RotateCcw, Sun } from "lucide-react";
import { AnnouncementSettings } from "./AnnouncementSettings";
import { EventChoices, PreviewChoice, Toggle } from "./NotificationControls";
import {
  badgeKey,
  localOptions,
  optionsKey,
  preferenceChange,
  readOption,
} from "./notificationOptions";
import { alertKey, alertMode, previewKey, previewMode } from "../transport/notifications";
import { zoomSteps } from "../platform/zoom";
import { useState, useEffect, useSyncExternalStore } from "react";
import { usePreferences } from "./store";
import { StreamingMode } from "./StreamingMode";
import { ProjectSettings } from "./ProjectSettings";
import { AccountAccessDefaults } from "./AccessDefault";
import { DefaultModel } from "./DefaultModel";
import type { SettingsPage } from "./settingsPages";
import { useChats } from "../chat/state";
import { deliveryKeys } from "../chat/deliveryKeys";
import { keyLabel } from "../platform/keys";
import { UpdateSettings } from "../app/DesktopUpdates";
import { Backups } from "./Backups";
import { Phones } from "./Phones";
import { LinkedHosts } from "./LinkedHosts";
import { ContextUnifier } from "./ContextUnifier";
import { DictationSettings } from "./DictationSettings";
import { SuggestionSettings } from "./SuggestionSettings";
import { Choices } from "../Choices";
import { labFeatures } from "./lab";
import { useHost } from "../host/host";

const labScope =
  "Save edits first. Turning a feature off closes it for everyone on this server and pauses related tasks and triggers. Saved items stay. Resume each task or trigger individually.";

const themes = [
  { value: "tuki", label: "Tuki", Icon: Moon },
  { value: "light", label: "Light", Icon: Sun },
  { value: "system", label: "System", Icon: Monitor },
] as const;

const modifiedEnter = keyLabel("Ctrl+Enter").replace("+", " + ");

function Alerts() {
  const host = useHost();
  const native = host.platform?.notifications;
  const [supported, setSupported] = useState(
    !native && window.isSecureContext && typeof Notification !== "undefined",
  );
  const [mode, setMode] = useState(alertMode);
  const [options, setOptions] = useState(() => localOptions(mode, previewMode()));
  const [badge, setBadge] = useState(() => readOption(badgeKey) !== "false");
  function refresh() {
    const current = alertMode();
    setMode(current);
    setOptions(localOptions(current, previewMode()));
    setBadge(readOption(badgeKey) !== "false");
  }
  useEffect(() => {
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  function update(next: typeof options) {
    // A storage event can be queued behind this click in a second tab.
    const current = alertMode();
    const latest = localOptions(current, previewMode());
    if (current !== mode || JSON.stringify(latest) !== JSON.stringify(options)) {
      refresh();
      setError("Notifications changed in another window. Check your choices and try again.");
      return;
    }
    try {
      if (next.preview !== options.preview) localStorage.setItem(previewKey, next.preview);
      localStorage.setItem(optionsKey, JSON.stringify(next));
      const enabled = next.finished ? "all" : "attention";
      localStorage.setItem(alertKey, enabled);
      setMode(enabled);
      setOptions(next);
      setError("");
    } catch {
      setError("Could not save notification details on this device.");
    }
  }
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (native)
      void native
        .supported()
        .then(setSupported)
        .catch(() => setSupported(false));
  }, [native]);
  async function change(value: string) {
    setPending(true);
    setError("");
    try {
      if (value !== "off" && !native && (await Notification.requestPermission()) !== "granted") {
        setError("Allow notifications in your browser to receive alerts.");
        value = "off";
      }
      if (value !== "off") {
        const next = {
          ...localOptions(alertMode(), previewMode()),
          approvals: true,
          questions: true,
          finished: value === "all",
        };
        localStorage.setItem(optionsKey, JSON.stringify(next));
        setOptions(next);
      }
      localStorage.setItem(alertKey, value);
      setMode(value);
    } catch {
      setError("Could not enable notifications here. Check your system settings.");
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <section className="prefs-section">
        <h2>
          Notifications <small>This device</small>
        </h2>
        <div className="prefs-field">
          <span>Send alerts</span>
          <Choices
            label="On this device"
            value={mode}
            disabled={!supported || pending}
            onChange={(value) => void change(value)}
            choices={[
              { id: "off", name: "Off" },
              { id: "attention", name: "Needs attention" },
              { id: "all", name: "Attention and finished turns" },
            ]}
          />
        </div>
        {native?.badge && (
          <Toggle
            label="Waiting thread badge"
            value={badge}
            change={(on) => {
              try {
                localStorage.setItem(badgeKey, String(on));
                setBadge(on);
                window.dispatchEvent(new Event(preferenceChange));
              } catch {
                setError("Could not save badge settings on this device.");
              }
            }}
          />
        )}
        {!supported && <p>Notifications are unavailable here.</p>}
        {error && <p role="alert">{error}</p>}
      </section>
      {supported && mode !== "off" && (
        <section className="prefs-section">
          <h2>Lock screen privacy</h2>
          <PreviewChoice options={options} pending={pending} change={update} />
        </section>
      )}
      {supported && mode !== "off" && (
        <section className="prefs-section">
          <h2>Events</h2>
          <EventChoices options={options} pending={pending} change={update} />
        </section>
      )}
    </>
  );
}

function watchZoom(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

export function Settings({
  page,
  project,
  defaults,
  initialRoot,
}: {
  defaults?: (root: string) => void;
  initialRoot?: string;
  page: Exclude<SettingsPage, "permissions" | "shortcuts">;
  project?: string;
}) {
  const host = useHost();
  const linking = useChats((s) => !!s.hosts);
  const preferences = usePreferences();
  const zoom = host.platform?.zoom;
  const percent = useSyncExternalStore(watchZoom, () => zoom?.get() ?? 100);
  const phoneInput =
    host.platform?.phone &&
    (!host.platform.pairedHost || window.matchMedia("(pointer: coarse)").matches);
  const {
    theme,
    customThemes,
    fontSize,
    autoResume,
    openLinksExternally,
    sendKey,
    steerWhileBusy,
    update,
    reset,
  } = preferences;
  const keys = deliveryKeys(!!phoneInput, sendKey, steerWhileBusy);
  const [confirm, setConfirm] = useState(false);
  const [failure, setFailure] = useState<{ field: string; message: string }>();
  function chooseTheme(theme: string) {
    setFailure(undefined);
    update({ theme }, (error) => setFailure({ field: "theme", message: error.message }));
  }

  switch (page) {
    case "general":
      return (
        <>
          <section className="prefs-section" data-setting="appearance">
            <h2>
              Appearance <small>Shared</small>
            </h2>
            {zoom && (
              <div data-setting="zoom" className="prefs-field">
                <label htmlFor="app-zoom">
                  App zoom <small>This device</small>
                </label>
                <div className="row">
                  <select
                    id="app-zoom"
                    aria-label="App zoom"
                    value={percent}
                    onChange={(e) => zoom.set(Number(e.target.value))}
                  >
                    {zoomSteps.map((value) => (
                      <option key={value} value={value}>
                        {value}%
                      </option>
                    ))}
                  </select>
                  <button
                    className="text-action"
                    disabled={percent === 100}
                    onClick={() => zoom.set(100)}
                  >
                    Reset zoom
                  </button>
                </div>
              </div>
            )}
            <div data-setting="theme" className="prefs-field prefs-themes">
              <span>Theme</span>
              <div className="prefs-choice" role="radiogroup" aria-label="Theme">
                {themes.map(({ value, label, Icon }) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name="theme"
                      value={value}
                      checked={value === theme}
                      onChange={() => chooseTheme(value)}
                    />
                    <Icon />
                    {label}
                  </label>
                ))}
                {Object.entries(customThemes).map(([name, { colors }]) => (
                  <label key={name}>
                    <input
                      type="radio"
                      name="theme"
                      value={name}
                      checked={name === theme}
                      onChange={() => chooseTheme(name)}
                    />
                    <i aria-hidden="true" style={{ backgroundColor: colors.accent }} />
                    {name}
                  </label>
                ))}
              </div>
            </div>
            {failure?.field === "theme" && <p role="alert">{failure.message}</p>}
            <div data-setting="size" className="prefs-field">
              <label htmlFor="chat-size">Chat font size</label>
              <div className="prefs-size">
                <input
                  id="chat-size"
                  type="range"
                  min={12}
                  max={22}
                  value={fontSize}
                  onChange={(event) => update({ fontSize: event.target.valueAsNumber })}
                />
                <output htmlFor="chat-size">{fontSize} px</output>
              </div>
            </div>
            <div className="prefs-preview" style={{ fontSize }}>
              <span aria-hidden="true">›</span>
              <span>
                Run <code>cargo test</code> in this project.
              </span>
            </div>
          </section>
          <StreamingMode />
          {(!host.platform || host.platform.capabilities.openLinks) && (
            <section className="prefs-section" data-setting="links">
              <h2>
                Links <small>Shared</small>
              </h2>
              <div className="prefs-field">
                <span>Open web links in</span>
                <Choices
                  label="Open web links in"
                  value={openLinksExternally ? "external" : "sidebar"}
                  onChange={(value) => update({ openLinksExternally: value === "external" })}
                  choices={[
                    { id: "sidebar", name: "Sidebar browser" },
                    { id: "external", name: "External browser" },
                  ]}
                />
              </div>
            </section>
          )}
          <div data-setting="alerts">
            <Alerts />
            <AnnouncementSettings />
          </div>
        </>
      );
    case "chat":
      return (
        <>
          <section className="prefs-section" data-setting="composer">
            <h2>
              Composer <small>Shared</small>
            </h2>
            <div data-setting="send" className="prefs-field">
              <span>
                Send message{" "}
                <SettingHelp label="send message" text="Shift + Enter always adds a new line." />
              </span>
              <Choices
                label="Send message"
                value={sendKey}
                onChange={(value) => update({ sendKey: value === "enter" ? "enter" : "mod-enter" })}
                choices={[
                  { id: "enter", name: "Enter" },
                  { id: "mod-enter", name: modifiedEnter },
                ]}
              />
            </div>
            <div data-setting="delivery" className="prefs-field">
              <span>
                While the agent works
                <SettingHelp
                  label="delivery shortcuts"
                  text={
                    steerWhileBusy
                      ? `Press ${keys.primary} or use the button to steer when available. Press ${keys.alternate} to queue instead.`
                      : `Press ${keys.primary} to queue. Use ${keys.alternate} or the button to steer when available.`
                  }
                />
              </span>
              <Choices
                label="While the agent works"
                value={steerWhileBusy ? "steer" : "queue"}
                onChange={(value) => update({ steerWhileBusy: value === "steer" })}
                choices={[
                  { id: "queue", name: "Queue" },
                  { id: "steer", name: "Steer" },
                ]}
              />
            </div>
            <SuggestionSettings />
          </section>
          <div data-setting="dictation">
            <DictationSettings />
          </div>
        </>
      );
    case "threads":
      return (
        <>
          <DefaultModel initialRoot={initialRoot} />
          {host.platform?.capabilities.configureAgents && <AccountAccessDefaults />}
          <section className="prefs-section" data-setting="threads">
            <h2>Recovery</h2>
            <div className="prefs-field">
              <span>
                <label htmlFor="auto-resume">Automatically resume interrupted threads</label>
                <SettingHelp
                  label="automatic recovery"
                  text="After restart the same agent checks progress and continues, using tokens."
                />
              </span>
              <input
                type="checkbox"
                id="auto-resume"
                checked={autoResume}
                onChange={(event) => update({ autoResume: event.target.checked })}
              />
            </div>
          </section>
          <section className="prefs-section" data-setting="settlement">
            <h2>Automatic settlement</h2>
            <div className="prefs-field">
              <span>
                <label htmlFor="settle-idle">Settle idle threads automatically</label>
                <SettingHelp
                  label="idle threads"
                  text="Only finished work qualifies. Pinned and snoozed threads stay active."
                />
              </span>
              <input
                type="checkbox"
                id="settle-idle"
                checked={!!preferences.settleIdleDays}
                onChange={(e) => update({ settleIdleDays: e.target.checked ? 14 : 0 })}
              />
            </div>
            {!!preferences.settleIdleDays && (
              <div className="prefs-field">
                <label htmlFor="idle-days">Days without activity</label>
                <input
                  key={preferences.settleIdleDays}
                  id="idle-days"
                  type="number"
                  min="1"
                  max="3650"
                  required
                  defaultValue={preferences.settleIdleDays}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  onBlur={(e) => {
                    const input = e.currentTarget;
                    if (input.validity.valid && input.valueAsNumber !== preferences.settleIdleDays)
                      update({ settleIdleDays: input.valueAsNumber });
                    else input.value = String(preferences.settleIdleDays);
                  }}
                />
              </div>
            )}
            <div className="prefs-field">
              <span>
                <label htmlFor="settle-pr">Settle after a pull request merges or closes</label>
                <SettingHelp
                  label="pull request checks"
                  text="Checks at startup and every five minutes. Unfinished work stays active."
                />
              </span>
              <input
                type="checkbox"
                id="settle-pr"
                checked={preferences.settleClosedPulls}
                onChange={(e) => update({ settleClosedPulls: e.target.checked })}
              />
            </div>
          </section>
        </>
      );
    case "projects":
      return <ProjectSettings initialProject={project} defaults={defaults} />;
    case "providers":
      return null;
    case "sharing":
      return <ContextUnifier />;
    case "devices":
      return (
        <>
          {host.platform?.managePhones && (
            <div data-setting="phones">
              <Phones manage={host.platform.managePhones} />
            </div>
          )}
          {linking && host.platform?.manageHosts && (
            <div data-setting="hosts">
              <LinkedHosts
                manage={host.platform.manageHosts}
                clients={host.platform.managePhones}
              />
            </div>
          )}
        </>
      );
    case "updates":
      return host.platform?.updates && <UpdateSettings updates={host.platform.updates} />;
    case "lab":
      return (
        <section className="prefs-section prefs-lab" aria-label="Lab" aria-describedby="lab-scope">
          <h2>
            Experimental features <small>Shared</small>
            <SettingHelp label="experimental features" text={labScope} />
          </h2>
          <span hidden id="lab-scope">
            {labScope}
          </span>
          {labFeatures.map(({ setting, title, description, details }) => (
            <div data-setting={setting} key={setting} className="prefs-field">
              <span>
                <label htmlFor={setting + "-switch"}>{title}</label>
                <SettingHelp
                  label={title}
                  text={details}
                  warning={setting === "labWorkflows" || setting === "labScheduledTasks"}
                />
                <small id={setting}>{description}</small>
                <span hidden id={setting + "-details"}>
                  {details}
                </span>
                {failure?.field === setting && <small role="alert">{failure.message}</small>}
              </span>
              <input
                type="checkbox"
                role="switch"
                id={setting + "-switch"}
                aria-describedby={setting + " " + setting + "-details"}
                checked={preferences[setting]}
                onChange={(event) => {
                  setFailure(undefined);
                  update({ [setting]: event.target.checked }, (error) =>
                    setFailure({ field: setting, message: error.message }),
                  );
                }}
              />
            </div>
          ))}
        </section>
      );
    case "backups":
      return (
        <>
          <div data-setting="backup">
            <Backups api={host.platform?.backups} />
          </div>
          <section className="prefs-section" data-setting="reset">
            <h2>
              Reset shared settings <small>This server</small>
            </h2>
            <div className="prefs-reset">
              {confirm ? (
                <>
                  <span>
                    Reset shared settings and project model overrides? This turns off all Lab
                    features, restores the original Home layout, pauses scheduled tasks and workflow
                    triggers, and turns on browser control and workspace tools for new threads.
                  </span>
                  <button onClick={() => setConfirm(false)}>Cancel</button>
                  <button
                    className="prefs-confirm"
                    onClick={() => {
                      setFailure(undefined);
                      reset((error) => setFailure({ field: "reset", message: error.message }));

                      setConfirm(false);
                    }}
                  >
                    Reset settings
                  </button>
                </>
              ) : (
                <button
                  onClick={() => {
                    setFailure(undefined);
                    setConfirm(true);
                  }}
                >
                  <RotateCcw />
                  Restore defaults
                </button>
              )}
              {failure?.field === "reset" && <p role="alert">{failure.message}</p>}
            </div>
          </section>
        </>
      );
  }
}
