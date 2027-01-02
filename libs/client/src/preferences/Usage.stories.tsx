import { expect, fireEvent, fn } from "storybook/test";
import type { LimitMeter, LimitSnapshot } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { Usage } from "./Usage";
import { PreferencesPage } from "./PreferencesPage";
import { period } from "./aggregate";

const hour = 3600000;
const weekly: LimitMeter = {
  id: "weekly",
  pool: "plan",
  label: "Weekly limit",
  status: null,
  percent: 62,
  remaining: null,
  unit: null,
  resetsAt: new Date(Date.now() + 76 * hour).toISOString(),
};
const session: LimitMeter = {
  ...weekly,
  id: "session",
  label: "5-hour limit",
  percent: 18,
  resetsAt: new Date(Date.now() + 130 * 60000).toISOString(),
};
function reports(values: (number | null)[]): LimitSnapshot[] {
  const { dates } = period("7d", Date.now());
  return values.flatMap((percent, i) =>
    percent === null
      ? []
      : [
          {
            provider: "codex",
            time: i === 6 ? Date.now() : +dates[i]!,
            meters: [{ ...weekly, percent }, session],
          },
        ],
  );
}
const records = reports([0, 8, 22, 29, 43, 51, 62]);
const meta = preview.meta({
  title: "Preferences/Usage",
  component: Usage,
  parameters: { layout: "fullscreen" },
  args: { records, onRefresh: fn(), onClose: fn() },
  decorators: [
    (Story) => (
      <div style={{ height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
});

export const Limits = meta.story({
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText("62% used")).toBeVisible();
    await expect(canvas.getByText(/Resets in 2h 10m/)).toBeVisible();
    await expect(canvas.queryByRole("table")).toBeNull();
    await expect(canvas.queryByText(/Thread|Project|Tokens|Cost|Breakdown/i)).toBeNull();
    await expect(canvasElement.querySelector(".usage-lines path:last-child")).toHaveAttribute(
      "d",
      expect.stringMatching(/^M0 100H.*V38H100$/),
    );
  },
});
export const PhoneLimits = meta.story({
  tags: ["phone"],
  play: async ({ canvas, userEvent }) => {
    const select = canvas.getByLabelText("Limit history");
    await userEvent.selectOptions(select, "5-hour limit");
    await expect(canvas.getByRole("slider")).toHaveAttribute(
      "aria-valuetext",
      expect.stringContaining("18% used"),
    );
    await userEvent.click(canvas.getByText("24h"));
    await expect(canvas.getByRole("slider")).toHaveAttribute("max", "23");
  },
});
export const MissingReports = meta.story({
  args: { records: reports([null, 0, null, 37, 42, null, null]) },
  play: async ({ canvas, canvasElement }) => {
    const slider = canvas.getByRole("slider");
    await fireEvent.change(slider, { target: { value: "1" } });
    await expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("0% used"));
    await fireEvent.change(slider, { target: { value: "2" } });
    await expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("No report"));
    await expect(canvasElement.querySelector(".usage-point")).toBeVisible();
    await expect(canvasElement.querySelector(".usage-lines path:last-child")).toHaveAttribute(
      "d",
      expect.stringMatching(/^M41.* 63H58.*V58H75$/),
    );
  },
});
export const Zero = meta.story({
  args: { records: reports([0, 0, 0, 0, 0, 0, 0]) },
  play: async ({ canvasElement, canvas }) => {
    await expect(canvas.getByText("0% used")).toBeVisible();
    const line = canvasElement.querySelector<SVGPathElement>(".usage-lines path:last-child")!;
    await expect(line.getTotalLength()).toBeCloseTo(100);
    await expect(line.getBBox().height).toBe(0);
    await expect(line.getBBox().y).toBe(100);
    await expect(canvasElement.querySelectorAll(".usage-lines path")).toHaveLength(2);
  },
});
export const EmptyRange = meta.story({
  args: { records: reports([39]) },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByText("24h"));
    await expect(canvas.getByText("No reports in this range")).toBeVisible();
    await expect(canvas.getByText("39% used")).toBeVisible();
    await expect(canvasElement.querySelectorAll(".usage-lines path")).toHaveLength(1);
    await expect(canvasElement.querySelector(".usage-lines path")).toHaveAttribute(
      "d",
      "M0 100H100",
    );
    await expect(canvas.getByRole("slider")).toHaveAttribute(
      "aria-valuetext",
      expect.stringContaining("No report"),
    );
  },
});
export const SingleReport = meta.story({
  args: { records: reports([null, null, null, 37]) },
  play: async ({ canvasElement, canvas }) => {
    await expect(canvasElement.querySelector(".usage-point")).toHaveAttribute(
      "style",
      expect.stringContaining("left: 50%; top: 63%"),
    );
    await expect(canvasElement.querySelector(".usage-lines path")).toHaveAttribute(
      "d",
      "M0 100H100",
    );
    await expect(canvas.getByText("37% used")).toBeVisible();
  },
});
export const SwitchAccount = meta.story({
  args: {
    records: [
      ...records,
      {
        provider: "claude",
        time: Date.now(),
        meters: [{ ...weekly, percent: 71, resetsAt: new Date(Date.now() - hour).toISOString() }],
      },
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(canvas.getByLabelText("Provider account"), "claude");
    await expect(canvas.getByText("71% used")).toBeVisible();
    await expect(canvas.getByText(/Awaiting update/)).toBeVisible();
    await expect(canvas.queryByText("62% used")).toBeNull();
    await expect(canvas.getByRole("slider")).toHaveAttribute(
      "aria-valuetext",
      expect.stringContaining("71% used"),
    );
  },
});
export const Unavailable = meta.story({
  args: { records: [...records, { provider: "codex", time: Date.now(), meters: [] }] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/Showing the last report/)).toBeVisible();
    await expect(canvas.getByText("62% used")).toBeVisible();
    await expect(canvas.getByRole("slider")).toHaveAttribute(
      "aria-valuetext",
      expect.stringContaining("62% used"),
    );
  },
});
export const Unknown = meta.story({
  args: {
    records: [
      {
        provider: "codex",
        time: Date.now(),
        meters: [
          { ...weekly, percent: null, resetsAt: null },
          { ...session, percent: null, status: "unavailable" },
          {
            ...weekly,
            pool: "balance",
            label: "Monthly limit",
            percent: null,
            status: "exhausted",
            resetsAt: null,
          },
        ],
      },
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Limit unknown")).toBeVisible();
    await expect(canvas.getByText("Unavailable")).toBeVisible();
    await expect(canvas.getByText(/Limit reached/)).toBeVisible();
    await expect(canvas.getAllByText("Reset time unavailable")).toHaveLength(2);
    await expect(canvas.queryByRole("slider")).toBeNull();
  },
});
export const NoReports = meta.story({
  args: { records: [] },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("Limits unavailable")).toBeVisible();
    await expect(canvas.queryByRole("slider")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh usage" }));
    await expect(args.onRefresh).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Close usage" }));
    await expect(args.onClose).toHaveBeenCalled();
  },
});
export const Loading = meta.story({
  args: { records: [], loading: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Loading limits");
    await expect(canvas.getByRole("button", { name: "Refresh usage" })).toBeDisabled();
  },
});
const request = fn(async () => records);
function setup() {
  request.mockReset();
  const original = window.tuki;
  Object.assign(window, { tuki: { remote: { request } } });
  return () => {
    window.tuki = original;
  };
}
export const RetryLoad = meta.story({
  beforeEach() {
    const restore = setup();
    request.mockRejectedValueOnce(new Error("Offline"));
    return restore;
  },
  render: () => <PreferencesPage page="usage" onPage={fn()} onClose={fn()} />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh usage" }));
    await expect(await canvas.findByText("62% used")).toBeVisible();
    await expect(request).toHaveBeenCalledWith({ type: "usageLimits" });
  },
});
export const RefreshFailed = meta.story({
  beforeEach: setup,
  render: () => <PreferencesPage page="usage" onPage={fn()} onClose={fn()} />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("62% used")).toBeVisible();
    request.mockRejectedValueOnce(new Error("Offline"));
    await userEvent.click(canvas.getByRole("button", { name: "Refresh usage" }));
    await expect(await canvas.findByRole("alert")).toBeVisible();
    await expect(canvas.getByText("62% used")).toBeVisible();
  },
});
