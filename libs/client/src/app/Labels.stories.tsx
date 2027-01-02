import { useState } from "react";
import { expect, within, fireEvent } from "storybook/test";
import preview from "../../.storybook/preview";
import { setupWorkspace, workspaceFrame, thread, noop } from "../../.storybook/workspace";
import { useChats } from "../chat/store";
import { usePreferences } from "../preferences/store";
import { LabelSettings } from "../preferences/LabelSettings";
import { Dot, LabelDots, LabelFilters, LabelPicker } from "./Labels";

const ci = {
  id: "build",
  revision: "one",
  name: "CI",
  description: "Builds and tests",
  color: "#9771ee",
};
const labels = [
  ci,
  { ...ci, id: "review", name: "Audit", description: "Review findings", color: "#e69d34" },
];
const meta = preview.meta({
  title: "Workspace/Labels",
  decorators: [workspaceFrame],
  beforeEach() {
    const cleanup = setupWorkspace();
    const before = usePreferences.getState();
    usePreferences.setState({ threadLabels: labels });
    useChats.setState({
      threads: { demo: { ...thread, title: "Review release checks", labelIds: ["build"] } },
    });
    return () => {
      usePreferences.setState(before, true);
      cleanup?.();
    };
  },
});
export const Assign = meta.story({
  render: () => <LabelPicker threadId="demo" close={noop} />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole("checkbox", { name: /CI/ })).toBeChecked();
  },
});
export const Phone = meta.story({
  tags: ["phone"],
  render: () => <LabelPicker phone threadId="demo" close={noop} />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole("checkbox", { name: /CI/ })).toBeChecked();
    await expect(body.queryByText(/Choose more threads/)).not.toBeInTheDocument();
  },
});
export const Catalog = meta.story({
  render: () => <LabelSettings onClose={noop} />,
  play: async ({ canvas }) => {
    await fireEvent.click(canvas.getByRole("button", { name: "Edit CI" }));
    await expect(canvas.getByRole("textbox", { name: "Description" })).toHaveValue(
      "Builds and tests",
    );
  },
});
function Filters() {
  const [query, setQuery] = useState("label:CI");
  const [any, setAny] = useState(false);
  return (
    <div>
      <div className="row">
        <Dot label={ci} />
        CI · Review release checks <LabelDots ids={["build", "review"]} />
      </div>
      <LabelFilters query={query} setQuery={setQuery} any={any} setAny={setAny} />
    </div>
  );
}
export const Filter = meta.story({
  render: () => <Filters />,
  play: async ({ canvas }) => {
    await fireEvent.click(canvas.getByRole("button", { name: "Labels" }));
    await fireEvent.click(canvas.getByRole("button", { name: "Audit" }));
    await expect(canvas.getByRole("button", { name: /Audit/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
});
