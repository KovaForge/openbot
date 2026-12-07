import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { QueueDeliveryStatus, WorkflowGraph, WorkflowRunDetail } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { WorkflowGitHubStore } from "../src/backend/workflows/workflow-github-store";
import { AUTO_RETRY_DELAYS_MS, AUTO_RETRY_REQUEST_PREFIX } from "../src/backend/workflows/workflow-retry";
import { type StoredWorkflowStep, WorkflowRunStore } from "../src/backend/workflows/workflow-run-store";
import { WorkflowStore } from "../src/backend/workflows/workflow-store";
import { workflowScheduleDueAt } from "../src/backend/workflows/workflow-triggers";
import { createWorkflows, type WorkflowsHandle } from "../src/backend/workflows/workflows";

const OUT = resolve(import.meta.dirname, "../.openbot-build/workflow-resume-retry-e2e");
const WAIT_MS = 30_000;
const AGENT_ID = "agent-retry";

interface Report {
  checks: string[];
  passed: boolean;
  failure?: string;
}

const report: Report = { checks: [], passed: false };
const check = (name: string, ok: boolean, detail?: unknown) => {
  assert.ok(ok, `${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  report.checks.push(name);
};

let clock = Date.parse("2026-12-07T08:00:00.000Z");
const advanceClock = (ms: number) => {
  clock += ms;
};

const calls = new Map<string, number>();
const failuresLeft = new Map<string, number>();
const hung = new Set<string>();
const handoffFailuresLeft = { count: 0 };
const deliveries = new Map<string, { status: QueueDeliveryStatus; turnId: string | null; error: string | null }>();
const ended: { runId: string; status: string }[] = [];

const markerOf = (prompt: string) => (prompt.match(/MARK-[A-Z]+/u) ?? ["MARK-NONE"])[0];

const generateText = (request: { prompt: string }) =>
  Effect.suspend(() => {
    const marker = markerOf(request.prompt);
    calls.set(marker, (calls.get(marker) ?? 0) + 1);
    if (hung.has(marker)) return Effect.never;
    if (marker === "MARK-BILLING") return Effect.fail({ message: sourceText("error.workflow.providerBilling") });
    const left = failuresLeft.get(marker) ?? 0;
    if (left > 0) {
      failuresLeft.set(marker, left - 1);
      return Effect.fail({ message: sourceText("error.workflow.providerBusy") });
    }
    return Effect.succeed(`answer for ${marker}`);
  });

const directory = await mkdtemp(join(tmpdir(), "openbot-workflow-resume-retry-"));
let database = new OpenBotDatabase(directory);
let service: WorkflowsHandle | null = null;

const dependenciesFor = (database: OpenBotDatabase) =>
  ({
    store: new WorkflowStore({ database, nextDueAt: workflowScheduleDueAt(() => "UTC") }),
    runs: new WorkflowRunStore({ database }),
    github: new WorkflowGitHubStore({ database }),
    githubApp: () => null,
    delivery: (deliveryId) => deliveries.get(deliveryId) ?? null,
    turnAnswer: () => "The agent answer.",
    sendHandoff: (input) =>
      Effect.suspend(() => {
        if (handoffFailuresLeft.count > 0) {
          handoffFailuresLeft.count -= 1;
          return Effect.fail({ cause: new Error("The agent is not reachable.") });
        }
        const deliveryId = `delivery-${input.idempotencyKey}`;
        deliveries.set(deliveryId, { status: "running", turnId: null, error: null });
        return Effect.succeed(deliveryId);
      }),
    stopDelivery: () => Effect.void,
    generateText,
    mediaCatalog: () => Effect.succeed({ models: [] }),
    notify: () => {},
    connectionOn: () => false,
    post: () => Effect.die(new Error("No post runs in this test.")),
    changed: () => {},
    rearm: () => {},
    timezone: () => "UTC",
    runEnded: (end: { runId: string; status: string }) => {
      ended.push({ runId: end.runId, status: end.status });
    },
  }) satisfies Parameters<typeof createWorkflows>[0];

async function open() {
  database = new OpenBotDatabase(directory);
  await Effect.runPromise(database.initialize());
  const workflows = await Effect.runPromise(
    createWorkflows({ ...dependenciesFor(database), now: () => new Date(clock) }),
  );
  service = workflows;
  return workflows;
}

async function close() {
  if (service) await Effect.runPromise(service.close()).catch(() => {});
  service = null;
  database.close();
}

const runs = () => new WorkflowRunStore({ database });

async function until<T>(
  what: string,
  read: () => T | null | undefined | false | Promise<T | null | undefined | false>,
) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}.`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

const modelGraph = (marker: string): WorkflowGraph => ({
  nodes: [{ id: "write", kind: "llm", at: { x: 0, y: 0 }, fields: { prompt: `Write a note. ${marker}` } }],
  edges: [],
  strokes: [],
});

const agentGraph: WorkflowGraph = {
  nodes: [{ id: "agent", kind: "agent", at: { x: 0, y: 0 }, fields: { agentId: AGENT_ID, task: "Check the build." } }],
  edges: [],
  strokes: [],
};

async function workflowWith(workflows: WorkflowsHandle, title: string, graph: WorkflowGraph) {
  const created = await runCauseEffect(workflows.create({ title }));
  const saved = await runCauseEffect(
    workflows.saveGraph({ workflowId: created.summary.id, baseRevision: created.revision, graph }),
  );
  if (!saved.ok) throw new Error(`The graph of ${title} did not save.`);
  return created.summary.id;
}

const stepsOf = (runId: string, nodeId: string): StoredWorkflowStep[] =>
  runs()
    .steps(runId)
    .filter((step) => step.nodeId === nodeId)
    .sort((left, right) => left.attempt - right.attempt);

const latestOf = (runId: string, nodeId: string) => stepsOf(runId, nodeId).at(-1);

async function detail(workflows: WorkflowsHandle, runId: string): Promise<WorkflowRunDetail> {
  return runCauseEffect(workflows.run(runId));
}

async function settled(workflows: WorkflowsHandle, runId: string, nodeId: string, attempt: number) {
  return until(`attempt ${attempt} of ${nodeId} settles`, () => {
    const step = latestOf(runId, nodeId);
    return step && step.attempt === attempt && step.status !== "running" ? step : null;
  }).then(async (step) => ({ step, shown: await detail(workflows, runId) }));
}

async function runEnded(workflows: WorkflowsHandle, runId: string) {
  return until("the run ends", async () => {
    const shown = await detail(workflows, runId);
    return ["running", "approval", "stopping"].includes(shown.run.status) ? null : shown;
  });
}

const shownStep = (shown: WorkflowRunDetail, stepId: string) => shown.steps.find((step) => step.id === stepId);

try {
  let workflows = await open();

  failuresLeft.set("MARK-FLAKY", 1);
  const flakyId = await workflowWith(workflows, "Flaky model", modelGraph("MARK-FLAKY"));
  const flakyRun = (await runCauseEffect(workflows.startRun({ workflowId: flakyId, requestId: "flaky" }))).run;
  const flakyFirst = await settled(workflows, flakyRun.id, "write", 1);
  check(
    "a model step that fails for a passing reason keeps its run open",
    flakyFirst.step.status === "failed" && flakyFirst.shown.run.status === "running",
    { step: flakyFirst.step.status, run: flakyFirst.shown.run.status },
  );
  const firstRetryAt = shownStep(flakyFirst.shown, flakyFirst.step.id)?.retryAt;
  check(
    "the failed step shows the time of the next try, 5 minutes after it failed",
    firstRetryAt !== undefined &&
      flakyFirst.step.endedAt !== null &&
      Date.parse(firstRetryAt) - Date.parse(flakyFirst.step.endedAt) === AUTO_RETRY_DELAYS_MS[0],
    { retryAt: firstRetryAt, endedAt: flakyFirst.step.endedAt },
  );
  check("the run does not report an end while a try waits", !ended.some((end) => end.runId === flakyRun.id));
  advanceClock(AUTO_RETRY_DELAYS_MS[0] - 1_000);
  await runCauseEffect(workflows.sweep());
  check("no new try starts before it is due", stepsOf(flakyRun.id, "write").length === 1);
  advanceClock(1_000);
  await runCauseEffect(workflows.sweep());
  const flakyDone = await runEnded(workflows, flakyRun.id);
  const flakySecond = latestOf(flakyRun.id, "write");
  check(
    "when it is due, a new try runs and the run ends done",
    flakyDone.run.status === "done" &&
      flakySecond?.attempt === 2 &&
      flakySecond.status === "done" &&
      flakySecond.requestId.startsWith(AUTO_RETRY_REQUEST_PREFIX) &&
      flakySecond.output === "answer for MARK-FLAKY",
    { run: flakyDone.run.status, step: flakySecond },
  );
  check(
    "the run reports one end, after the try",
    ended.filter((end) => end.runId === flakyRun.id).length === 1,
    ended.filter((end) => end.runId === flakyRun.id),
  );

  failuresLeft.set("MARK-DOWN", 99);
  const downId = await workflowWith(workflows, "Model down", modelGraph("MARK-DOWN"));
  const downRun = (await runCauseEffect(workflows.startRun({ workflowId: downId, requestId: "down" }))).run;
  await settled(workflows, downRun.id, "write", 1);
  for (const [index, delay] of AUTO_RETRY_DELAYS_MS.entries()) {
    const before = latestOf(downRun.id, "write");
    const shown = await detail(workflows, downRun.id);
    const retryAt = before ? shownStep(shown, before.id)?.retryAt : undefined;
    check(
      `try ${index + 2} waits ${delay / 60_000} minutes`,
      before?.endedAt !== null &&
        before?.endedAt !== undefined &&
        retryAt !== undefined &&
        Date.parse(retryAt) - Date.parse(before.endedAt) === delay,
      { retryAt, endedAt: before?.endedAt },
    );
    advanceClock(delay);
    await runCauseEffect(workflows.sweep());
    await settled(workflows, downRun.id, "write", index + 2);
  }
  const downEnd = await runEnded(workflows, downRun.id);
  const downLast = latestOf(downRun.id, "write");
  check(
    "after 3 automatic tries the run fails and shows no next try",
    downEnd.run.status === "failed" &&
      stepsOf(downRun.id, "write").length === 4 &&
      downLast !== undefined &&
      shownStep(downEnd, downLast.id)?.retryAt === undefined,
    { run: downEnd.run.status, attempts: stepsOf(downRun.id, "write").length },
  );
  advanceClock(24 * 60 * 60_000);
  await runCauseEffect(workflows.sweep());
  check("a failed run gets no more tries", stepsOf(downRun.id, "write").length === 4);

  const billingId = await workflowWith(workflows, "No credit", modelGraph("MARK-BILLING"));
  const billingRun = (await runCauseEffect(workflows.startRun({ workflowId: billingId, requestId: "billing" }))).run;
  const billingEnd = await runEnded(workflows, billingRun.id);
  check(
    "a failure that a new try cannot fix ends the run at once",
    billingEnd.run.status === "failed" &&
      stepsOf(billingRun.id, "write").length === 1 &&
      billingEnd.steps.every((step) => step.retryAt === undefined),
    { run: billingEnd.run.status, steps: billingEnd.steps },
  );

  failuresLeft.set("MARK-STOP", 99);
  const stopId = await workflowWith(workflows, "Stopped while waiting", modelGraph("MARK-STOP"));
  const stopRun = (await runCauseEffect(workflows.startRun({ workflowId: stopId, requestId: "stop" }))).run;
  await settled(workflows, stopRun.id, "write", 1);
  await runCauseEffect(workflows.stopRun(stopRun.id));
  const stopEnd = await runEnded(workflows, stopRun.id);
  advanceClock(AUTO_RETRY_DELAYS_MS[0]);
  await runCauseEffect(workflows.sweep());
  check(
    "a stop cancels the waiting try",
    stopEnd.run.status === "stopped" && stepsOf(stopRun.id, "write").length === 1,
    { run: stopEnd.run.status, attempts: stepsOf(stopRun.id, "write").length },
  );

  failuresLeft.set("MARK-MANUAL", 1);
  const manualId = await workflowWith(workflows, "Manual try", modelGraph("MARK-MANUAL"));
  const manualRun = (await runCauseEffect(workflows.startRun({ workflowId: manualId, requestId: "manual" }))).run;
  const manualFirst = await settled(workflows, manualRun.id, "write", 1);
  await runCauseEffect(workflows.retryStep({ stepId: manualFirst.step.id, requestId: "manual-try" }));
  const manualEnd = await runEnded(workflows, manualRun.id);
  advanceClock(AUTO_RETRY_DELAYS_MS[0]);
  await runCauseEffect(workflows.sweep());
  check(
    "a manual try replaces the waiting automatic try",
    manualEnd.run.status === "done" &&
      stepsOf(manualRun.id, "write").length === 2 &&
      !stepsOf(manualRun.id, "write").some((step) => step.requestId.startsWith(AUTO_RETRY_REQUEST_PREFIX)),
    { run: manualEnd.run.status, steps: stepsOf(manualRun.id, "write").map((step) => step.requestId) },
  );

  handoffFailuresLeft.count = 1;
  const agentId = await workflowWith(workflows, "Agent not reachable", agentGraph);
  const agentRun = (await runCauseEffect(workflows.startRun({ workflowId: agentId, requestId: "agent" }))).run;
  const agentFirst = await settled(workflows, agentRun.id, "agent", 1);
  check(
    "an agent step that could not reach its agent waits for a new try",
    agentFirst.step.status === "failed" &&
      agentFirst.step.error === sourceText("error.workflow.handoffFailed") &&
      agentFirst.shown.run.status === "running" &&
      shownStep(agentFirst.shown, agentFirst.step.id)?.retryAt !== undefined,
    { step: agentFirst.step, run: agentFirst.shown.run.status },
  );
  advanceClock(AUTO_RETRY_DELAYS_MS[0]);
  await runCauseEffect(workflows.sweep());
  const agentSecond = await until("the agent try is sent", () => {
    const step = latestOf(agentRun.id, "agent");
    return step?.attempt === 2 && step.deliveryId ? step : null;
  });
  const agentDelivery = agentSecond.deliveryId ?? "";
  deliveries.set(agentDelivery, { status: "failed", turnId: null, error: "The agent gave up." });
  await runCauseEffect(workflows.sweep());
  const agentEnd = await runEnded(workflows, agentRun.id);
  check(
    "an agent step that ran and failed is not tried again by itself",
    agentEnd.run.status === "failed" && stepsOf(agentRun.id, "agent").length === 2,
    { run: agentEnd.run.status, attempts: stepsOf(agentRun.id, "agent").length },
  );

  hung.add("MARK-RESTART");
  const restartId = await workflowWith(workflows, "Restart", modelGraph("MARK-RESTART"));
  const restartRun = (await runCauseEffect(workflows.startRun({ workflowId: restartId, requestId: "restart" }))).run;
  await until("the model step starts", () => (calls.get("MARK-RESTART") ?? 0) >= 1);
  const restartStep = latestOf(restartRun.id, "write");
  await close();
  hung.delete("MARK-RESTART");
  workflows = await open();
  check(
    "closing the app leaves the model step open",
    restartStep !== undefined && runs().step(restartStep.id)?.status === "running",
  );
  await runCauseEffect(workflows.sweep());
  const restartEnd = await runEnded(workflows, restartRun.id);
  const restartAfter = restartStep ? runs().step(restartStep.id) : null;
  check(
    "after a restart the same model step runs again and the run ends done",
    restartEnd.run.status === "done" &&
      restartAfter?.status === "done" &&
      restartAfter.output === "answer for MARK-RESTART" &&
      stepsOf(restartRun.id, "write").length === 1 &&
      calls.get("MARK-RESTART") === 2,
    { run: restartEnd.run.status, step: restartAfter?.status, calls: calls.get("MARK-RESTART") },
  );

  failuresLeft.set("MARK-LATER", 1);
  const laterId = await workflowWith(workflows, "Try after restart", modelGraph("MARK-LATER"));
  const laterRun = (await runCauseEffect(workflows.startRun({ workflowId: laterId, requestId: "later" }))).run;
  await settled(workflows, laterRun.id, "write", 1);
  await close();
  advanceClock(AUTO_RETRY_DELAYS_MS[0]);
  workflows = await open();
  await runCauseEffect(workflows.sweep());
  const laterEnd = await runEnded(workflows, laterRun.id);
  check(
    "a try that was due while the app was closed runs at the next start",
    laterEnd.run.status === "done" && stepsOf(laterRun.id, "write").length === 2,
    { run: laterEnd.run.status, attempts: stepsOf(laterRun.id, "write").length },
  );

  await close();
  const liveDirectory = await mkdtemp(join(tmpdir(), "openbot-workflow-resume-retry-live-"));
  const liveDatabase = new OpenBotDatabase(liveDirectory);
  await Effect.runPromise(liveDatabase.initialize());
  const live = await Effect.runPromise(
    createWorkflows({ ...dependenciesFor(liveDatabase), autoRetryDelaysMs: [300, 300, 300] }),
  );
  try {
    handoffFailuresLeft.count = 1;
    const liveAgentId = await workflowWith(live, "Agent not reachable, real timer", agentGraph);
    const liveRun = (await runCauseEffect(live.startRun({ workflowId: liveAgentId, requestId: "live-agent" }))).run;
    const liveRuns = new WorkflowRunStore({ database: liveDatabase });
    const liveSecond = await until("the waiting try starts by itself", () =>
      liveRuns.steps(liveRun.id).find((step) => step.nodeId === "agent" && step.attempt === 2 && step.deliveryId),
    );
    check(
      "a hand-off that fails while the run starts wakes the next try with no other event",
      liveSecond.requestId.startsWith(AUTO_RETRY_REQUEST_PREFIX),
      liveSecond,
    );
    handoffFailuresLeft.count = 1;
    const approvalGraph: WorkflowGraph = {
      nodes: [
        { id: "ask", kind: "approval", at: { x: 0, y: 0 }, fields: { question: "Go on?" } },
        { id: "agent", kind: "agent", at: { x: 300, y: 0 }, fields: { agentId: AGENT_ID, task: "Check the build." } },
      ],
      edges: [{ id: "ask-agent", from: "ask", to: "agent", type: "text" }],
      strokes: [],
    };
    const approvalId = await workflowWith(live, "Approval then agent, real timer", approvalGraph);
    const approvalRun = (await runCauseEffect(live.startRun({ workflowId: approvalId, requestId: "live-approval" })))
      .run;
    const asked = await until("the run waits for approval", () =>
      liveRuns.steps(approvalRun.id).find((step) => step.nodeId === "ask" && step.status === "approval"),
    );
    await runCauseEffect(live.decide({ stepId: asked.id, approved: true }));
    const approvedSecond = await until("the waiting try after approval starts by itself", () =>
      liveRuns.steps(approvalRun.id).find((step) => step.nodeId === "agent" && step.attempt === 2 && step.deliveryId),
    );
    check(
      "a hand-off that fails right after an approval wakes the next try with no other event",
      approvedSecond.requestId.startsWith(AUTO_RETRY_REQUEST_PREFIX),
      approvedSecond,
    );

    failuresLeft.set("MARK-LIVE", 99);
    const liveModelId = await workflowWith(live, "Stopped live wait", modelGraph("MARK-LIVE"));
    const liveModelRun = (await runCauseEffect(live.startRun({ workflowId: liveModelId, requestId: "live-model" })))
      .run;
    await until("the live model step fails", () =>
      liveRuns.steps(liveModelRun.id).some((step) => step.status === "failed"),
    );
    await runCauseEffect(live.stopRun(liveModelRun.id));
    await new Promise((done) => setTimeout(done, 1_800));
    check(
      "a stopped run starts no try when its old wake time passes",
      liveRuns.steps(liveModelRun.id).length === 1 && liveRuns.run(liveModelRun.id)?.status === "stopped",
      { steps: liveRuns.steps(liveModelRun.id).length, run: liveRuns.run(liveModelRun.id)?.status },
    );
  } finally {
    await Effect.runPromise(live.close()).catch(() => {});
    liveDatabase.close();
    await rm(liveDirectory, { recursive: true, force: true });
  }

  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await close();
  await rm(directory, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  for (const name of report.checks) process.stdout.write(`ok ${name}\n`);
  if (report.failure) process.stdout.write(`${report.failure}\n`);
}
