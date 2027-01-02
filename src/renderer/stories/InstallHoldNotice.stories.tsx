import { InstallHoldNotice } from "@openbot/ui/features/install-hold/InstallHoldNotice";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const meta = {
  title: "Features/InstallHoldNotice",
  component: InstallHoldNotice,
  args: { until: Date.parse("2027-01-02T10:45:00"), version: "0.99.0", busy: false, onCancel: () => undefined },
} satisfies Meta<typeof InstallHoldNotice>;

export default meta;
export const Default: StoryObj<typeof meta> = {};
export const WithoutVersion: StoryObj<typeof meta> = { args: { version: null } };
