import type { BloodMissionApi, BloodMissionState } from "@openbot/contracts/blood-chat";
import type { AgentEvent, AgentTask, ChannelSideThread, ClientAgentModelOption } from "@openbot/contracts/ipc";
import { el, required } from "./dom";
import { icon } from "./icons";
import { elapsed, STATUS_WORD, type Target } from "./model";
import { spaced } from "./spaced";

interface HeadOptions {
  agent: (agentId: string) => string;
  channel: (channelId: string) => string;
  show: (target: Target) => void;
  changed: () => void;
  say: (text: string) => void;
  find: () => void;
  doing: (agentId: string) => string;
}

function option(value: string, label: string): HTMLOptionElement {
  return el("option", { value }, label);
}

function fill(select: HTMLSelectElement, items: [string, string][], chosen: string, fewest = 2): void {
  const signature = JSON.stringify(items);
  if (select.dataset.items !== signature) {
    select.dataset.items = signature;
    select.replaceChildren(...items.map(([value, label]) => option(value, label)));
  }
  select.value = chosen;
  select.hidden = items.length < fewest;
}

export function createHead(api: BloodMissionApi, options: HeadOptions) {
  const title = el("h1");
  const sub = el("p", { class: "sub" });
  const threads = el("select", { "aria-label": "Thread" });
  const models = el("select", { "aria-label": "Model" });
  const efforts = el("select", { "aria-label": "Reasoning effort" });
  const avatar = el("span", { class: "ava", "aria-hidden": "true" });
  const find = el(
    "button",
    { type: "button", class: "tool", "aria-label": "Find in this chat", title: "Find in this chat (Ctrl+F)" },
    icon("search"),
  );
  find.addEventListener("click", options.find);
  // Nothing to choose from is shown as nothing, not as an empty box.
  for (const control of [avatar, find, threads, models, efforts]) control.hidden = true;
  required("[data-head]").replaceChildren(avatar, el("div", { class: "ti" }, title, sub), threads, find);
  required("[data-picker]").replaceChildren(models, efforts);

  let target: Target | null = null;
  let state: BloodMissionState | null = null;
  let tasks: AgentTask[] = [];
  let sideThreads: ChannelSideThread[] = [];
  let available: ClientAgentModelOption[] | null = null;
  let loadedFor = "";

  function load(next: Target): void {
    const owner = next.kind === "agent" ? next.agentId : (next.parentId ?? next.channelId);
    if (owner === loadedFor) return;
    loadedFor = owner;
    tasks = [];
    sideThreads = [];
    const done = () => {
      draw();
      options.changed();
    };
    if (next.kind === "agent") {
      api.listTasks(next.agentId).then(
        (list) => {
          if (loadedFor !== owner) return;
          tasks = list;
          done();
        },
        () => undefined,
      );
      return;
    }
    void readSideThreads().catch(() => undefined);
  }

  const readSideThreads = spaced(async () => {
    const owner = loadedFor;
    const list = await api.listSideThreads();
    if (target?.kind !== "channel" || loadedFor !== owner) return true;
    sideThreads = list.filter((thread) => thread.parentChannelId === owner && !thread.archived);
    draw();
    options.changed();
    return true;
  });

  function draw(): void {
    if (!target) return;
    const current = target;
    const agentId = current.agentId;
    const agent = state?.agents.find((item) => item.id === agentId);
    const parentId = current.kind === "channel" ? (current.parentId ?? current.channelId) : "";
    const channel = state?.channels.find((item) => item.id === parentId);
    const task = current.kind === "agent" && current.taskId ? tasks.find((item) => item.id === current.taskId) : null;
    const work =
      current.kind === "agent" ? agent?.direct : (channel?.agents.find((item) => item.id === agentId) ?? channel);
    title.textContent =
      current.kind === "agent"
        ? options.agent(current.agentId)
        : [agentId && options.agent(agentId), options.channel(parentId)].filter(Boolean).join(" in ");
    avatar.hidden = find.hidden = false;
    required<HTMLTextAreaElement>("textarea").placeholder =
      `Message ${agentId ? options.agent(agentId) : options.channel(parentId)}`;
    if (agentId) avatar.textContent = options.agent(agentId).slice(0, 1).toUpperCase();
    else avatar.replaceChildren(icon("messages-square"));
    const status =
      work && !task
        ? `${STATUS_WORD[work.status]}${work.startedAt ? ` ${elapsed(work.startedAt)}` : ""}${work.reason ? `: ${work.reason}` : ""}`
        : "";
    const doing = task?.title ?? (work?.status === "working" && agentId ? options.doing(agentId) : "");
    sub.textContent = [status, doing].filter(Boolean).join(" · ");
    sub.hidden = sub.textContent === "";

    if (current.kind === "agent") {
      const open = tasks.filter((item) => item.state !== "closed" || item.id === current.taskId);
      fill(
        threads,
        [["", "Main chat"], ...open.map((item): [string, string] => [item.id, item.title])],
        current.taskId ?? "",
      );
    } else {
      fill(
        threads,
        [[parentId, "Channel"], ...sideThreads.map((item): [string, string] => [item.id, item.title])],
        current.channelId,
      );
    }
    if (current.kind === "agent" && current.taskId) models.hidden = efforts.hidden = true;
    else drawModels(agent?.provider, agent?.model, agent?.effort);
  }

  function drawModels(provider?: string, model?: string, effort?: string): void {
    const chosen = available?.find((item) => item.provider === provider && item.id === model);
    models.hidden = efforts.hidden = !chosen;
    if (!chosen) return;
    fill(
      models,
      (available ?? []).map((item): [string, string] => [`${item.provider} ${item.id}`, item.name]),
      `${chosen.provider} ${chosen.id}`,
      1,
    );
    fill(
      efforts,
      chosen.supportedReasoningEfforts.map((value): [string, string] => [
        value,
        value.charAt(0).toUpperCase() + value.slice(1),
      ]),
      effort ?? chosen.defaultReasoningEffort,
      1,
    );
  }

  function save(): void {
    const agentId = target?.agentId;
    const model = available?.find((item) => `${item.provider} ${item.id}` === models.value);
    if (!agentId || !model || (target?.kind === "agent" && target.taskId)) return;
    const effort =
      model.supportedReasoningEfforts.find((value) => value === efforts.value) ?? model.defaultReasoningEffort;
    api.setModel(agentId, model, effort).catch(() => options.say("The model could not be changed."));
  }

  models.addEventListener("change", save);
  efforts.addEventListener("change", save);
  threads.addEventListener("change", () => {
    if (!target) return;
    if (target.kind === "agent") {
      options.show({ kind: "agent", agentId: target.agentId, taskId: threads.value || undefined });
      return;
    }
    const parentId = target.parentId ?? target.channelId;
    options.show({
      kind: "channel",
      channelId: threads.value,
      agentId: null,
      parentId: threads.value === parentId ? undefined : parentId,
    });
  });
  api.listModels().then(
    (list) => {
      available = list;
      draw();
    },
    () => undefined,
  );

  return {
    render(next: Target, nextState: BloodMissionState | null): void {
      target = next;
      state = nextState;
      load(next);
      draw();
    },
    onEvent(event: AgentEvent): void {
      if (event.type === "agent-tasks-changed" && event.snapshot.agentId === loadedFor) {
        tasks = event.snapshot.tasks;
        draw();
        options.changed();
      } else if (event.type === "channels-changed" && target?.kind === "channel") {
        void readSideThreads().catch(() => undefined);
      }
    },
    task: (taskId: string) => tasks.find((item) => item.id === taskId),
    ticking: () => sub.textContent?.startsWith("Working ") === true,
  };
}
