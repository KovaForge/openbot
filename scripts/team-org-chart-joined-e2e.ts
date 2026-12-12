import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentReportingChange, AgentReportingLine, ServerSummary } from "@openbot/contracts/ipc";
import { AGENT_REPORTING_CAPABILITY } from "@openbot/contracts/team-protocol/agent-reporting-v1";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import type { Page } from "playwright-core";
import { argument, type ChannelE2e, waitFor, writeReport } from "./channel-e2e-support";
import { assertMutationAllowed, connectToDevApp } from "./dev-automation/cdp-client";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";

const NAME = "team-org-chart-joined-e2e";
const REPORT = "obip005/slice4";
const OUT = resolve(import.meta.dirname, `../.openbot-build/${REPORT}`);
const STATE_PATH = resolve(OUT, "state.json");
mkdirSync(OUT, { recursive: true });
const english = translateFor("en");
const logger = createOpenBotLogger(NAME);
const UI_WAIT_MS = 20_000;

const CHART = [
  { key: "vladislava", title: "COO", manager: null },
  { key: "aoife", title: "Lead", manager: "vladislava" },
  { key: "nadia", title: "Security", manager: "vladislava" },
  { key: "mikhail", title: "Builder", manager: "aoife" },
  { key: "milena", title: "Designer", manager: "aoife" },
  { key: "sofia", title: "Tester", manager: "aoife" },
  { key: "viktor", title: "Operations", manager: "aoife" },
  { key: "declan", title: "Reviewer", manager: "nadia" },
] as const;
type Key = (typeof CHART)[number]["key"];
const LABEL: Record<Key, string> = {
  vladislava: "Vladislava",
  aoife: "Aoife",
  nadia: "Nadia",
  mikhail: "Mikhail",
  milena: "Milena",
  sofia: "Sofia",
  viktor: "Viktor",
  declan: "Declan",
};

interface SavedState {
  tag: string;
  ids: Partial<Record<Key, string>>;
  remoteServerId: string;
  steps: string[];
  screenshots: string[];
}

interface Report {
  tag: string;
  phase: string;
  steps: string[];
  screenshots: string[];
  hostPageErrors: string[];
  clientPageErrors: string[];
  passed: boolean;
  error?: string;
}

const phase = argument("phase") ?? "sync";
assert.ok(phase === "sync" || phase === "after-restart", `Unknown phase: ${phase}`);

async function connectService(service: "app" | "test-client"): Promise<ChannelE2e> {
  const instances = readDevInstanceRecords().filter(
    (record) => record.service === service && resolve(record.projectRoot) === resolve(process.cwd()),
  );
  assert.equal(instances.length, 1, `Start one ${service} dev instance for this worktree first.`);
  const instance = instances[0];
  assert.ok(instance);
  assertMutationAllowed({
    command: NAME,
    allowMutations: process.argv.includes("--allow-mutations"),
    instanceNamed: true,
    target: instance.instanceId,
  });
  const session = await connectToDevApp(instance.remoteDebuggingPort, logger, {
    expectedRendererPort: instance.rendererPort,
    ownerPid: instance.pid,
  });
  return { page: session.page, instance, close: session.close };
}

function makeHelpers(page: Page, nameOf: (key: Key) => string) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const teamPage = page.locator(".team-page");
  const chartList = teamPage.getByRole("list", { name: english("team.chart.label") });
  const node = (key: Key) => chartList.getByRole("listitem", { name: nameOf(key), exact: true });
  const editor = () => teamPage.getByRole("group", { name: english("team.chart.editor.label") });
  const picker = (key: Key) =>
    editor().getByRole("combobox", {
      name: english("team.chart.editor.picker", { name: nameOf(key) }),
      exact: true,
    });
  const readLines = (serverId?: string): Promise<AgentReportingLine[]> =>
    page.evaluate(async (id) => (await window.openbot.agent.readReportingLines(id)).lines, serverId);
  const directReports = (key: Key): Promise<string[]> =>
    node(key)
      .locator(":scope > ul > li")
      .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
  const clickButton = async (name: string): Promise<void> => {
    const target = button(name);
    await target.waitFor({ state: "visible", timeout: UI_WAIT_MS });
    await target.dispatchEvent("click");
  };
  const openTeamPage = async (): Promise<void> => {
    const whatsNew = page.getByRole("dialog", { name: english("update.whatsNew.title") });
    if (await whatsNew.isVisible().catch(() => false)) await page.keyboard.press("Escape");
    await clickButton(english("team.rail"));
    await teamPage.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  };
  const assertEightLineTree = async (): Promise<void> => {
    await node("vladislava").waitFor({ timeout: UI_WAIT_MS });
    assert.deepEqual(await directReports("vladislava"), [nameOf("aoife"), nameOf("nadia")]);
    assert.deepEqual(await directReports("aoife"), [
      nameOf("mikhail"),
      nameOf("milena"),
      nameOf("sofia"),
      nameOf("viktor"),
    ]);
    assert.deepEqual(await directReports("nadia"), [nameOf("declan")]);
  };
  const focusRefetch = async (): Promise<void> => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  };
  return {
    button,
    clickButton,
    teamPage,
    chartList,
    node,
    editor,
    picker,
    readLines,
    directReports,
    openTeamPage,
    assertEightLineTree,
    focusRefetch,
  };
}

async function waitForJoinedServer(page: Page): Promise<ServerSummary> {
  const remote = await waitFor(
    page,
    "joined remote server online with agent-reporting capability",
    async () => {
      const servers = await page.evaluate(() => window.openbot.servers.list());
      return servers.find(
        (server) =>
          server.kind === "remote" &&
          server.state === "online" &&
          server.compatibility?.capabilities.includes(AGENT_REPORTING_CAPABILITY) === true,
      );
    },
    (server): server is ServerSummary => server !== undefined,
    60_000,
  );
  assert.ok(remote);
  return remote;
}

const hostSession = await connectService("app");
const clientSession = await connectService("test-client");
const hostPage = hostSession.page;
const clientPage = clientSession.page;

const saved: SavedState | null = phase === "after-restart" ? JSON.parse(readFileSync(STATE_PATH, "utf8")) : null;
const tag = saved?.tag ?? crypto.randomUUID().slice(0, 6);
const nameOf = (key: Key) => `${LABEL[key]} ${tag}`;

const report: Report = {
  tag,
  phase,
  steps: saved ? [...saved.steps] : [],
  screenshots: saved ? [...saved.screenshots] : [],
  hostPageErrors: [],
  clientPageErrors: [],
  passed: false,
};

hostPage.on("pageerror", (error) => report.hostPageErrors.push(error.stack ?? error.message));
clientPage.on("pageerror", (error) => report.clientPageErrors.push(error.stack ?? error.message));

const host = makeHelpers(hostPage, nameOf);
const client = makeHelpers(clientPage, nameOf);

async function step(label: string, action: () => Promise<void>): Promise<void> {
  await action();
  report.steps.push(label);
}

async function screenshot(page: Page, name: string): Promise<void> {
  const path = resolve(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
}

try {
  await hostPage.bringToFront();

  if (phase === "sync") {
    const ids: Partial<Record<Key, string>> = {};
    const idOf = (key: Key): string => {
      const value = ids[key];
      assert.ok(value, `No agent id for ${key}.`);
      return value;
    };
    assert.equal((await host.readLines()).length, 0, "Use an empty development profile with fake Codex.");

    await step("host: seed eight synthetic agents and save the eight-line org chart", async () => {
      for (const entry of CHART) {
        const created = await hostPage.evaluate((input) => window.openbot.agent.createAgent(input), {
          name: nameOf(entry.key),
          description: "Synthetic agent for the joined two-desktop org chart end to end test.",
          avatarSeed: `${entry.key}-${tag}`,
          avatarHue: null,
          initialMessage: "Say ready.",
          provider: "codex" as const,
        });
        ids[entry.key] = created.id;
        await hostPage.evaluate((input) => window.openbot.agent.updateAgent(input), {
          agentId: created.id,
          title: entry.title,
        });
      }
      const changes: AgentReportingChange[] = CHART.map((entry) => ({
        agentId: idOf(entry.key),
        expected: { kind: "unplaced" },
        next: entry.manager ? { kind: "under", managerId: idOf(entry.manager) } : { kind: "top" },
      }));
      const result = await hostPage.evaluate((input) => window.openbot.agent.saveReportingLines(input), { changes });
      assert.equal(result.status, "saved");
      await host.openTeamPage();
      await host.assertEightLineTree();
      await screenshot(hostPage, "01-host-chart");
    });

    let remoteServerId = "";
    let adminMemberId = "";

    await step("joined desktop (member): sees the exact same chart with no Edit button", async () => {
      await clientPage.bringToFront();
      const remote = await waitForJoinedServer(clientPage);
      remoteServerId = remote.id;
      assert.equal(remote.role, "member", `Expected joined test-client to start as member, got ${remote.role}.`);
      await clientPage.evaluate((id) => window.openbot.servers.select(id), remoteServerId);
      await waitFor(
        clientPage,
        "joined desktop synced all eight agents",
        async () => (await client.readLines(remoteServerId)).length,
        (count) => count === CHART.length,
        30_000,
      );
      await client.openTeamPage();
      await client.assertEightLineTree();
      assert.equal(await client.button(english("team.chart.edit")).count(), 0);
      await screenshot(clientPage, "02-joined-member-no-edit");
    });

    await step("joined desktop (admin): edits chart and host sees the move after focus refetch", async () => {
      const invite = await hostPage.evaluate(() => window.openbot.host.createInvite({ role: "admin" }));
      await clientPage.evaluate((inviteUrl) => window.openbot.servers.join({ inviteUrl }), invite.inviteUrl);
      await waitFor(
        clientPage,
        "joined desktop role updated to admin",
        async () => {
          const servers = await clientPage.evaluate(() => window.openbot.servers.list());
          return servers.find((server) => server.id === remoteServerId)?.role;
        },
        (role) => role === "admin",
        20_000,
      );
      const members = await hostPage.evaluate(() => window.openbot.host.listMembers());
      const adminMember = members.find((member) => member.role === "admin");
      assert.ok(adminMember, "No joined admin member found on host.");
      adminMemberId = adminMember.id;

      await client.clickButton(english("team.chart.edit"));
      await client.editor().waitFor({ timeout: UI_WAIT_MS });
      await client
        .picker("viktor")
        .selectOption({ label: english("team.chart.place.under", { name: nameOf("nadia") }) }, { force: true });
      await client.clickButton(english("team.chart.save"));
      await client.editor().waitFor({ state: "detached", timeout: UI_WAIT_MS });
      assert.deepEqual(await client.directReports("nadia"), [nameOf("declan"), nameOf("viktor")]);
      await screenshot(clientPage, "03-joined-admin-moved");

      await host.focusRefetch();
      await waitFor(
        hostPage,
        "host reflects Viktor under Nadia after focus refetch",
        () => host.directReports("nadia"),
        (reports) => reports.includes(nameOf("viktor")),
        20_000,
      );
      assert.deepEqual(await host.directReports("nadia"), [nameOf("declan"), nameOf("viktor")]);
      assert.deepEqual(await host.directReports("aoife"), [nameOf("mikhail"), nameOf("milena"), nameOf("sofia")]);
    });

    await step("host edit: moves Viktor back under Aoife and joined desktop sees it after focus refetch", async () => {
      await hostPage.bringToFront();
      await host.clickButton(english("team.chart.edit"));
      await host.editor().waitFor({ timeout: UI_WAIT_MS });
      await host
        .picker("viktor")
        .selectOption({ label: english("team.chart.place.under", { name: nameOf("aoife") }) }, { force: true });
      await host.clickButton(english("team.chart.save"));
      await host.editor().waitFor({ state: "detached", timeout: UI_WAIT_MS });
      await host.assertEightLineTree();

      await clientPage.bringToFront();
      await client.focusRefetch();
      await waitFor(
        clientPage,
        "joined desktop reflects Viktor back under Aoife after focus refetch",
        () => client.directReports("aoife"),
        (reports) => reports.includes(nameOf("viktor")),
        20_000,
      );
      await client.assertEightLineTree();
    });

    await step("demotion in live UI: demoting admin closes open editor and hides Edit button", async () => {
      assert.ok(adminMemberId);
      await clientPage.bringToFront();
      await client.clickButton(english("team.chart.edit"));
      await client.editor().waitFor({ timeout: UI_WAIT_MS });
      await hostPage.evaluate((input) => window.openbot.host.updateMember(input), {
        memberId: adminMemberId,
        role: "member" as const,
      });
      await clientPage.evaluate((serverId) => window.openbot.servers.login({ serverId }), remoteServerId);
      await client.editor().waitFor({ state: "detached", timeout: UI_WAIT_MS });
      assert.equal(await client.button(english("team.chart.edit")).count(), 0);
    });

    const nextState: SavedState = {
      tag,
      ids,
      remoteServerId,
      steps: report.steps,
      screenshots: report.screenshots,
    };
    writeFileSync(STATE_PATH, `${JSON.stringify(nextState, null, 2)}\n`);
    assert.deepEqual(report.hostPageErrors, []);
    assert.deepEqual(report.clientPageErrors, []);
    report.passed = true;
  } else {
    assert.ok(saved, `Run --phase=sync before --phase=after-restart (${STATE_PATH} missing).`);

    await step("after restart: host and joined desktop show the exact same persisted chart", async () => {
      await hostPage.bringToFront();
      await host.openTeamPage();
      await host.assertEightLineTree();
      await screenshot(hostPage, "04-host-after-restart");

      await clientPage.bringToFront();
      const remote = await waitForJoinedServer(clientPage);
      assert.equal(remote.id, saved.remoteServerId);
      await clientPage.evaluate((id) => window.openbot.servers.select(id), remote.id);
      await client.openTeamPage();
      await client.assertEightLineTree();
      assert.equal(await client.button(english("team.chart.edit")).count(), 0);
      await screenshot(clientPage, "05-joined-after-restart");
    });

    await step("cleanup: remove the eight synthetic agents from the host", async () => {
      for (const entry of CHART) {
        const agentId = saved.ids[entry.key];
        assert.ok(agentId, `Missing saved agent id for ${entry.key}.`);
        await hostPage.evaluate((id) => window.openbot.agent.deleteAgent(id), agentId);
      }
      assert.equal((await host.readLines()).length, 0);
    });

    assert.deepEqual(report.hostPageErrors, []);
    assert.deepEqual(report.clientPageErrors, []);
    report.passed = true;
  }
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await screenshot(hostPage, `failure-${phase}-host`).catch(() => undefined);
  await screenshot(clientPage, `failure-${phase}-client`).catch(() => undefined);
  throw error;
} finally {
  const path = writeReport(REPORT, report);
  logger.info(`Report: ${path}`);
  await hostSession.close();
  await clientSession.close();
}

logger.info(`${NAME} (${phase}) passed: ${report.steps.length} steps, ${report.screenshots.length} screenshots.`);
process.exit(0);
