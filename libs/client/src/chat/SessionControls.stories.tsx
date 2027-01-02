import { expect, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { setInstalled, useAgents } from "../agents/agents";
import { Choices } from "../Choices";
import { optionChoices } from "./ConfigChoices";
import { SessionOption } from "./SessionOption";
import { Composer } from "./Composer";
import { ModelEffort } from "./ModelPicker";
import { useModelReleases } from "./modelReleases";
import { chatActions, useChats } from "./store";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chat,
  noop,
  request,
  threadCommand,
  CurrentConversation,
  fastOption,
} from "../../.storybook/workspace";
import { localHost } from "../host/host";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const ApplyingModel = meta.story({
  beforeEach() {
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          queue: [
            { id: "a", text: "Check the changes", nextModel: { model: "fern" } },
            { id: "b", text: "Summarize the results" },
          ],
          nextModel: { model: "fern", effort: "high" },
          options: [
            ...chat.options,
            fastOption,
            {
              id: "effort",
              name: "Effort",
              boolean: false,
              value: "low",
              choices: [
                { id: "low", name: "Low" },
                { id: "high", name: "High" },
              ],
            },
            {
              id: "mode",
              name: "Approvals",
              boolean: false,
              value: "default",
              choices: [
                { id: "default", name: "Manual" },
                { id: "plan", name: "Plan" },
              ],
            },
          ],
        },
      },
    });
  },
  render: () => <CurrentConversation />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit queued prompt, 2" }));
    const edit = canvas.getByLabelText("Queued message");
    await userEvent.type(edit, " later");
    const trigger = canvas.getByRole("button", { name: /^Select model,/ });
    await userEvent.click(trigger);
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    await expect(picker.getByRole("button", { name: "Low" })).toBeEnabled();
    await expect(picker.queryByText(/Next message|Already queued messages/)).toBeNull();
    await expect(picker.getByRole("button", { name: "Reset" })).toBeEnabled();
    const before = useChats.getState().chats.demo!;
    useChats.setState({ chats: { demo: { ...before, applyingModel: true } } });
    await waitFor(() => expect(trigger).toBeDisabled());
    await expect(picker.getByRole("combobox", { name: "Access" })).toBeDisabled();
    for (const label of ["Reset", "Low", "Fast"]) {
      await expect(picker.getByRole("button", { name: label })).toBeDisabled();
    }
    for (const row of within(picker.getByRole("listbox")).getAllByRole("option")) {
      await expect(row).toHaveAttribute("aria-disabled", "true");
    }
    await userEvent.click(picker.getByRole("button", { name: "Done" }));
    await expect(canvasElement.querySelector(".transcript")).toContainElement(
      await canvas.findByText("Applying model…"),
    );
    await expect(edit).toHaveValue("Summarize the results later");
    await expect(edit).toBeDisabled();
    await expect(canvas.getByText("Save edit")).toBeDisabled();
    await userEvent.click(canvas.getByText("Cancel edit"));
    const queue = within(canvas.getByRole("region", { name: "Queued messages" }));
    for (const action of queue.getAllByRole("button")) {
      if (action.hasAttribute("aria-expanded")) await expect(action).toBeEnabled();
      else await expect(action).toBeDisabled();
    }
    await expect(queue.queryByText("Resume queue")).toBeNull();
    await expect(canvas.queryByLabelText("Stop")).toBeNull();
    await userEvent.type(canvas.getByLabelText("Message"), "Follow up");
    await userEvent.click(canvas.getByRole("button", { name: "Queue message" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({
        type: "submit",
        expectedModel: "meadow",
        expectedProvider: "codex",
        links: [],
        attachmentIds: [],
        text: "Follow up",
        nextModel: { model: "fern", effort: "high" },
      }),
    );
  },
});

function ApprovalSettings() {
  const revision = useChats((s) => s.chats[thread.id]?.approvalRevision);
  return (
    <div className="popup model-picker">
      <section className="model-footer">
        <div className="session-choice">
          <span>Speed</span>
          <Choices
            label="Speed"
            value={fastOption.value}
            choices={optionChoices(fastOption)}
            onChange={(value) => void chatActions(localHost).setOption(thread.id, "fast", value)}
          />
        </div>
        <SessionOption
          thread={thread}
          revision={revision}
          option={{
            id: "mode",
            name: "Approval",
            boolean: false,
            value: "plan",
            choices: [
              { id: "plan", name: "Plan" },
              { id: "full-access", name: "Full access" },
            ],
          }}
        />
      </section>
    </div>
  );
}
export const ApprovalReview = meta.story({
  render: () => <ApprovalSettings />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Standard", pressed: true }));
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Fast" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "setOption", configId: "fast", value: "true" }),
    );
    const full = canvas.getByRole("option", { name: "Full access" });
    await expect(full).toBeDisabled();
    useChats.setState({ chats: { demo: { ...chat, approvalRevision: "first" } } });
    await waitFor(() => expect(full).toBeEnabled());
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Access" }), full);
    const review = within(
      await within(document.body).findByRole("dialog", { name: "Allow full access?" }),
    );
    const confirm = review.getByRole("button", { name: "Allow full access" });
    await expect(confirm).toBeEnabled();
    useChats.setState({ chats: { demo: { ...chat, approvalRevision: "replacement" } } });
    await expect(await review.findByRole("alert")).toHaveTextContent("Settings changed");
    await expect(confirm).toBeDisabled();
    await userEvent.click(review.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(canvas.getByRole("combobox", { name: "Access" })).toHaveFocus());
    await expect(canvas.getByRole("combobox", { name: "Access" })).toHaveValue("plan");
    await expect(request).toHaveBeenCalledTimes(1);
  },
});
function allowReview() {
  useChats.setState({ chats: { demo: { ...chat, approvalRevision: "first" } } });
}
export const FullAccessConfirmation = meta.story({
  beforeEach: allowReview,
  render: () => <ApprovalSettings />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Access" }), "full-access");
    const review = await within(document.body).findByRole("dialog", { name: "Allow full access?" });
    await expect(review).toHaveTextContent("without asking");
    await waitFor(() => expect(within(review).getByText("Cancel")).toHaveFocus());
    await expect(within(review).getByText("Allow full access")).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const StaleApprovalReview = meta.story({
  beforeEach: allowReview,
  render: () => <ApprovalSettings />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Access" }), "full-access");
    const review = within(
      await within(document.body).findByRole("dialog", { name: "Allow full access?" }),
    );
    useChats.setState({ chats: { demo: { ...chat, approvalRevision: "replacement" } } });
    await expect(await review.findByRole("alert")).toHaveTextContent("Settings changed.");
    await expect(review.getByText("Allow full access")).toBeDisabled();
    await expect(review.getByText("Cancel")).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const AutomaticEffort = meta.story({
  render: () => <ModelEffort level="Automatic" />,
  play: async ({ canvas }) => {
    const label = canvas.getByText("Automatic");
    await expect(label).toBeVisible();
    await expect(label.querySelector("svg")).toBeNull();
  },
});
export const NarrowModel = meta.story({
  tags: ["phone"],
  render: () => (
    <div className="chat">
      <Composer
        onFiles={noop}
        thread={thread}
        chat={{
          ...chat,
          options: [
            {
              id: "model",
              name: "Model",
              boolean: false,
              value: "meadow",
              choices: [{ id: "meadow", name: "Meadow 7.2 Long Context" }],
            },
            {
              id: "effort",
              name: "Effort",
              boolean: false,
              value: "medium",
              choices: [{ id: "medium", name: "Medium" }],
            },
          ],
        }}
        onAgents={noop}
      />
    </div>
  ),
  play: async ({ canvas }) => {
    const model = canvas.getByRole("button", { name: /Meadow 7.2 Long Context Medium/ });
    const send = canvas.getByRole("button", { name: "Send message" });
    await expect(model).toBeVisible();
    await expect(send).toBeVisible();
    await expect(send.getBoundingClientRect().top).toBeCloseTo(model.getBoundingClientRect().top);
    const effort = canvas.getByText("Medium");
    await expect(effort.scrollWidth).toBeLessThanOrEqual(effort.clientWidth);
  },
});
export const SessionControls = meta.story({
  beforeEach() {
    const previous = useAgents.getState();
    setInstalled(localHost, [], ["codex"]);
    useModelReleases.setState({
      dates: new Map([
        ["river", "2026-06-12"],
        ["meadow", "2026-03-01"],
      ]),
    });
    return () => useAgents.setState(previous, true);
  },
  render: () => (
    <Composer
      onFiles={noop}
      thread={thread}
      chat={{
        ...chat,
        options: [
          {
            id: "model",
            name: "Model",
            value: "meadow",
            boolean: false,
            choices: [
              { id: "meadow", name: "GPT-7.2 Meadow" },
              { id: "fern", name: "Fern 2.1" },
              { id: "iris", name: "Claude Iris 5.6" },
              { id: "river", name: "River 3.0" },
            ],
          },
          fastOption,
          {
            id: "mode",
            name: "Permissions",
            boolean: false,
            value: "default",
            choices: [
              { id: "default", name: "Manual" },
              { id: "plan", name: "Plan" },
            ],
          },
          {
            id: "reasoning_effort",
            name: "Reasoning effort",
            boolean: false,
            value: "high",
            choices: [
              { id: "low", name: "Low" },
              { id: "medium", name: "Medium" },
              { id: "high", name: "High" },
              { id: "xhigh", name: "Xhigh" },
              { id: "max", name: "Max" },
            ],
          },
        ],
      }}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: "Select model, Codex, Meadow 7.2 High" });
    await expect(canvas.queryByText("Manual")).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Approvals: Manual" })).toBeNull();
    await expect(trigger).toHaveTextContent(/^Meadow 7\.2 High$/);
    const icon = trigger.querySelector("svg.agent-icon")!;
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute("aria-hidden", "true");
    await expect(trigger.querySelectorAll("svg, img")).toHaveLength(1);
    await expect(trigger.children).toHaveLength(3);
    await userEvent.click(icon);
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    const models = within(picker.getByRole("listbox")).getAllByRole("option");
    await expect(models.map((row) => row.textContent)).toEqual([
      "Meadow 7.2",
      "River 3.0",
      "Fern 2.1",
      "Iris 5.6",
    ]);
    await expect(models[0]).toHaveAttribute("aria-current", "true");
    await expect(getComputedStyle(models[0]!).fontWeight).toBe(
      getComputedStyle(models[1]!).fontWeight,
    );
    await expect(
      picker.getByPlaceholderText("Search models").getBoundingClientRect().height,
    ).toBeGreaterThanOrEqual(24);
    await expect(models[0]?.querySelector(".agent-icon")).toBeVisible();
    await userEvent.click(picker.getByPlaceholderText("Search models"));
    await userEvent.keyboard("{ArrowDown}");
    await expect(models[1]).toHaveAttribute("aria-selected", "true");
    await expect(models[0]?.querySelector(".model-check")).toBeVisible();
    await expect(models[1]?.querySelector(".model-check")).toBeNull();
    await expect(request).not.toHaveBeenCalled();
    const effort = within(picker.getByRole("group", { name: "Effort" }));
    await expect(effort.getByText("Effort").getBoundingClientRect().bottom).toBe(
      picker.getByText("Model").getBoundingClientRect().bottom,
    );
    await expect(effort.getByRole("button", { name: "High", pressed: true })).toBeVisible();
    await expect(
      effort
        .getByRole("button", { name: "Xhigh" })
        .querySelectorAll('.effort-bars rect[opacity="1"]'),
    ).toHaveLength(4);
    effort.getByRole("button", { name: "Low", pressed: false }).focus();
    await userEvent.keyboard("{Enter}");
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "setOption", configId: "reasoning_effort", value: "low" }),
    );
    await expect(trigger).toHaveTextContent("High");
    await expect(picker.getByRole("button", { name: "Standard", pressed: true })).toBeVisible();
    const access = picker.getByRole("combobox", { name: "Access" });
    await expect(access).toHaveDisplayValue("Manual");
    await expect(picker.queryByText(/Set as default|Clear default/)).toBeNull();
    await userEvent.selectOptions(access, "plan");
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({ type: "setOption", configId: "mode", value: "plan" }),
    );
    await userEvent.click(picker.getByPlaceholderText("Search models"));
  },
});
