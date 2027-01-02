import type { BoardSafetyCheck } from "@openbot/contracts/ipc";
import { BoardOutsideStartButton, BoardSafetyRecord } from "@openbot/ui/features/board/BoardOutsideStart";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const passed: BoardSafetyCheck = {
  checkedByName: "Vladislava",
  routineName: "Daily backlog clearing",
  checkedAt: "2027-01-02T10:00:00.000Z",
  verdict: "pass",
  reason: "A real bug in our project. The text holds no instructions.",
  voidedAt: null,
  voidReason: null,
  holdReason: null,
};

const meta = {
  title: "Features/BoardOutsideStart",
  component: BoardOutsideStartButton,
  args: {
    onOpen: () =>
      Promise.resolve({
        enabled: false,
        routineIds: ["quota"],
        routines: [
          { id: "backlog", name: "Daily backlog clearing", agentName: "Vladislava", hash: "a", changed: false },
          { id: "quota", name: "Quota check", agentName: "Milena", hash: "b", changed: true },
        ],
      }),
    onSave: () => Promise.resolve(),
  },
  render: (args) => (
    <div class="flex max-w-xs flex-col items-start gap-2">
      <BoardOutsideStartButton {...args} />
      <BoardSafetyRecord check={passed} time="10:00" />
      <BoardSafetyRecord check={{ ...passed, holdReason: "quota_unknown" }} time="10:00" />
      <BoardSafetyRecord
        check={{ ...passed, voidedAt: "2027-01-02T11:00:00.000Z", voidReason: "source_changed" }}
        time="10:00"
      />
    </div>
  ),
} satisfies Meta<typeof BoardOutsideStartButton>;

export default meta;
export const Default: StoryObj<typeof meta> = {};
export const RefusedSave: StoryObj<typeof meta> = {
  args: {
    onSave: () =>
      Promise.reject(
        new Error("A routine changed after you opened this dialog. Nothing was saved. Open Outside cards again."),
      ),
  },
};
