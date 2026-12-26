import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentReportingChange, AgentReportingLine, ServerSummary } from "@openbot/contracts/ipc";
import { AGENT_REPORTING_CAPABILITY } from "@openbot/contracts/team-protocol/agent-reporting-v1";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import type { Page } from "playwright-core";
import { argument, waitFor, writeReport } from "./channel-e2e-support";
import { connectChartFixture, fixtureId, routeChartRead } from "./team-org-chart-e2e-support";

const NAME = "team-org-chart-joined-e2e";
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

interface InstanceStart {
  profile: string;
  pid: number;
  browserPid: number;
  startedAt: number;
}

interface SavedState {
  tag: string;
  ids: Partial<Record<Key, string>>;
  serverId: string;
  username: string;
  host: InstanceStart;
  client: InstanceStart;
  completedAt: number;
}

interface Report {
  tag: string;
  phase: string;
  host: InstanceStart;
  client: InstanceStart;
  steps: string[];
  screenshots: string[];
  hostPageErrors: string[];
  clientPageErrors: string[];
  passed: boolean;
  error?: string;
}

const phase = argument("phase");
assert.ok(phase === "sync" || phase === "after-restart", "Pass --phase=sync or --phase=after-restart.");
const hostId = fixtureId("host");
const clientId = fixtureId("client");
assert.equal(hostId, clientId, "Both targets must belong to the same disposable dev stack.");
const REPORT = `obip005/slice4/${hostId}/${phase}`;
const OUT = resolve(import.meta.dirname, `../.openbot-build/${REPORT}`);
const STATE_PATH = resolve(OUT, "../state.json");

function loadSyncState(): SavedState {
  const report: Report = JSON.parse(readFileSync(resolve(OUT, "../sync/report.json"), "utf8"));
  const state: SavedState = JSON.parse(readFileSync(STATE_PATH, "utf8"));
  assert.equal(report.phase, "sync");
  assert.equal(report.passed, true);
  assert.deepEqual(report.hostPageErrors, []);
  assert.deepEqual(report.clientPageErrors, []);
  assert.match(state.tag, /^[a-f0-9]{6}$/u);
  assert.equal(report.tag, state.tag);
  assert.deepEqual(report.host, state.host);
  assert.deepEqual(report.client, state.client);
  return state;
}

if (phase === "sync") assert.ok(!existsSync(STATE_PATH), "This fixture already finished sync. Run after-restart.");
const saved = phase === "after-restart" ? loadSyncState() : null;

function makeHelpers(page: Page, nameOf: (key: Key) => string) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const teamPage = page.locator(".team-page");
  const chartList = teamPage.getByRole("list", { name: english("teamPage.chart.label") });
  const node = (key: Key) => chartList.getByRole("listitem", { name: nameOf(key), exact: true });
  const editor = () => teamPage.getByRole("group", { name: english("teamPage.chart.editor.label") });
  const picker = (key: Key) =>
    editor().getByRole("combobox", {
      name: english("teamPage.chart.editor.picker", { name: nameOf(key) }),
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
    await clickButton(english("teamPage.rail"));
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

async function waitForJoinedServer(page: Page, serverId: string): Promise<ServerSummary> {
  const remote = await waitFor(
    page,
    "joined remote server online with agent-reporting capability",
    async () => {
      const servers = await page.evaluate(() => window.openbot.servers.list());
      const remotes = servers.filter((server) => server.kind === "remote");
      assert.ok(
        remotes.every((server) => server.id === serverId),
        "Client has a server outside the fixture.",
      );
      return remotes.find(
        (server) =>
          server.state === "online" && server.compatibility?.capabilities.includes(AGENT_REPORTING_CAPABILITY) === true,
      );
    },
    (server): server is ServerSummary => server !== undefined,
    60_000,
  );
  assert.ok(remote);
  return remote;
}

async function fixtureServerId(page: Page): Promise<string> {
  const status = await waitFor(
    page,
    "isolated host online",
    () => page.evaluate(() => window.openbot.host.getStatus()),
    (value) => value.phase === "online" && value.apiOnline,
    60_000,
  );
  const servers = await page.evaluate(() => window.openbot.servers.list());
  assert.equal(servers.length, 1, "The host fixture must only have its local server.");
  assert.ok(servers[0]?.kind === "local" && servers[0].active && status.serverId);
  return status.serverId;
}

async function memberForUsername(page: Page, username: string, role: "admin" | "member") {
  const members = await page.evaluate(() => window.openbot.host.listMembers());
  const matches = members.filter((member) => member.username === username);
  assert.equal(matches.length, 1, "Expected exactly one member matching the joined desktop.");
  const member = matches[0];
  assert.ok(member?.role === role && !member.disabled, `Joined desktop member must be an enabled ${role}.`);
  return member;
}

function instanceStart(session: Awaited<ReturnType<typeof connectChartFixture>>): InstanceStart {
  const { profile, pid, startedAt } = session.instance;
  return { profile, pid, startedAt, browserPid: session.browserPid };
}

function assertRestart(name: string, now: InstanceStart, before: InstanceStart, completedAt: number): void {
  assert.equal(now.profile, before.profile, `Use the same ${name} profile.`);
  assert.ok(
    now.pid !== before.pid && now.browserPid !== before.browserPid && now.startedAt > completedAt,
    `Stop and restart the ${name} after sync before running after-restart.`,
  );
}

const hostSession = await connectChartFixture(NAME, "app", hostId, true);
const clientSession = await connectChartFixture(NAME, "test-client", clientId, true).catch(async (error) => {
  await hostSession.close();
  throw error;
});
const hostPage = hostSession.page;
const clientPage = clientSession.page;
const tag = saved?.tag ?? crypto.randomUUID().slice(0, 6);
const nameOf = (key: Key) => `${LABEL[key]} ${tag}`;

const report: Report = {
  tag,
  phase,
  host: instanceStart(hostSession),
  client: instanceStart(clientSession),
  steps: [],
  screenshots: [],
  hostPageErrors: [],
  clientPageErrors: [],
  passed: false,
};
mkdirSync(OUT, { recursive: true });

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

let nextState: SavedState | undefined;

try {
  assert.notEqual(report.host.browserPid, report.client.browserPid, "Use two separate desktop processes.");
  if (saved) {
    assertRestart("host", report.host, saved.host, saved.completedAt);
    assertRestart("client", report.client, saved.client, saved.completedAt);
  }

  const serverId = await fixtureServerId(hostPage);
  if (saved) assert.equal(serverId, saved.serverId, "Restart the original host.");
  const remote = await waitForJoinedServer(clientPage, serverId);
  const username = remote.username;
  assert.ok(username === "openbot-dev-client" && remote.role === "member", "Expected the joined fixture member.");
  if (saved) assert.equal(username, saved.username, "Reconnect the original joined member.");
  await memberForUsername(hostPage, username, "member");
  const account = await clientPage.evaluate(() => window.openbot.auth.getState());
  assert.ok(account.status === "signed_in" && account.user.email === "openbot-dev-client@example.com");
  const accountUsername = account.user.email;
  assert.ok(
    remote.apiUrl && ["localhost", "127.0.0.1"].includes(new URL(remote.apiUrl).hostname),
    "Expected the loopback test server.",
  );
  await hostPage.bringToFront();

  if (phase === "sync") {
    const ids: Partial<Record<Key, string>> = {};
    const idOf = (key: Key): string => {
      const value = ids[key];
      assert.ok(value, `No agent id for ${key}.`);
      return value;
    };
    assert.equal(
      await hostPage.evaluate(async () => (await window.openbot.agent.listAgents()).length),
      0,
      "The verified fixture must start without agents.",
    );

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

    await step("joined desktop (member): sees the exact same chart with no Edit button", async () => {
      await clientPage.bringToFront();
      await clientPage.evaluate((id) => window.openbot.servers.select(id), serverId);
      await waitFor(
        clientPage,
        "joined desktop synced all eight agents",
        async () => (await client.readLines(serverId)).length,
        (count) => count === CHART.length,
        30_000,
      );
      await client.openTeamPage();
      await client.assertEightLineTree();
      assert.equal(await client.button(english("teamPage.chart.edit")).count(), 0);
      await screenshot(clientPage, "02-joined-member-no-edit");
    });

    await step("joined desktop (admin): edits chart and host sees the move after focus refetch", async () => {
      const invite = await hostPage.evaluate(() => window.openbot.host.createInvite({ role: "admin" }));
      const joined = await clientPage.evaluate(
        (inviteUrl) => window.openbot.servers.join({ inviteUrl }),
        invite.inviteUrl,
      );
      assert.equal(joined.id, serverId);
      assert.equal(joined.username, accountUsername);
      await waitFor(
        clientPage,
        "joined desktop role updated to admin",
        async () => {
          const servers = await clientPage.evaluate(() => window.openbot.servers.list());
          return servers.find((server) => server.id === serverId && server.username === accountUsername)?.role;
        },
        (role) => role === "admin",
        20_000,
      );

      await client.clickButton(english("teamPage.chart.edit"));
      await client.editor().waitFor({ timeout: UI_WAIT_MS });
      await client
        .picker("viktor")
        .selectOption({ label: english("teamPage.chart.place.under", { name: nameOf("nadia") }) }, { force: true });
      await client.clickButton(english("teamPage.chart.save"));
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
      await host.clickButton(english("teamPage.chart.edit"));
      await host.editor().waitFor({ timeout: UI_WAIT_MS });
      await host
        .picker("viktor")
        .selectOption({ label: english("teamPage.chart.place.under", { name: nameOf("aoife") }) }, { force: true });
      await host.clickButton(english("teamPage.chart.save"));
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

    await step("switching servers closes the editor and discards an unfinished chart read", async () => {
      const servers = await clientPage.evaluate(() => window.openbot.servers.list());
      const local = servers.find((server) => server.kind === "local");
      assert.ok(local, "The joined fixture must have its own local scope.");
      const stopRouting = await routeChartRead(
        clientPage,
        `let chartGate;
function holdChart(read) {
  const gate = chartGate;
  chartGate = undefined;
  return read.then(async (lines) => {
    if (gate) {
      document.documentElement.dataset.chartRead = "held";
      await gate;
      document.documentElement.dataset.chartRead = "released";
    }
    return lines;
  });
}
document.addEventListener("fixture-hold-chart", () => {
  chartGate = new Promise((resolve) => {
    document.addEventListener("fixture-release-chart", resolve, { once: true });
  });
});`,
        "holdChart(READ_CHART)",
      );
      try {
        await clientPage.reload();
        await client.openTeamPage();
        await client.assertEightLineTree();
        await client.clickButton(english("teamPage.chart.edit"));
        await client.editor().waitFor({ timeout: UI_WAIT_MS });
        await clientPage.evaluate(() => {
          document.dispatchEvent(new Event("fixture-hold-chart"));
          window.dispatchEvent(new Event("focus"));
        });
        const readState = () => clientPage.evaluate(() => document.documentElement.dataset.chartRead);
        await waitFor(clientPage, "joined chart read in progress", readState, (state) => state === "held", UI_WAIT_MS);

        await clientPage.evaluate((id) => window.openbot.servers.select(id), local.id);
        if (!(await client.teamPage.isVisible())) await client.openTeamPage();
        await client.teamPage.getByText(english("teamPage.page.empty")).waitFor({ timeout: UI_WAIT_MS });
        assert.equal(await client.editor().count(), 0);
        assert.equal(await client.chartList.count(), 0);

        await clientPage.evaluate(() => document.dispatchEvent(new Event("fixture-release-chart")));
        await waitFor(
          clientPage,
          "original chart read resolved",
          readState,
          (state) => state === "released",
          UI_WAIT_MS,
        );
        assert.equal(await client.chartList.count(), 0);
        await clientPage.evaluate((id) => window.openbot.servers.select(id), serverId);
      } finally {
        await stopRouting();
      }
      if (!(await client.teamPage.isVisible())) await client.openTeamPage();
      await client.assertEightLineTree();
    });

    await step("demotion in live UI: re-login closes the editor and hides Edit", async () => {
      const adminMember = await memberForUsername(hostPage, accountUsername, "admin");
      await clientPage.bringToFront();
      await client.clickButton(english("teamPage.chart.edit"));
      await client.editor().waitFor({ timeout: UI_WAIT_MS });
      await hostPage.evaluate((input) => window.openbot.host.updateMember(input), {
        memberId: adminMember.id,
        role: "member" as const,
      });
      const demoted = await clientPage.evaluate((id) => window.openbot.servers.login({ serverId: id }), serverId);
      assert.equal(demoted.username, accountUsername);
      assert.equal(demoted.role, "member");
      await client.editor().waitFor({ state: "detached", timeout: UI_WAIT_MS });
      assert.equal(await client.button(english("teamPage.chart.edit")).count(), 0);
    });

    nextState = {
      tag,
      ids,
      serverId,
      username,
      host: report.host,
      client: report.client,
      completedAt: Date.now(),
    };
  } else {
    assert.ok(saved);

    await step("after restart: host and joined desktop show the exact same persisted chart", async () => {
      await hostPage.bringToFront();
      await host.openTeamPage();
      await host.assertEightLineTree();
      await screenshot(hostPage, "04-host-after-restart");

      await clientPage.bringToFront();
      await clientPage.evaluate((id) => window.openbot.servers.select(id), remote.id);
      await client.openTeamPage();
      await client.assertEightLineTree();
      assert.equal(await client.button(english("teamPage.chart.edit")).count(), 0);
      await screenshot(clientPage, "05-joined-after-restart");
    });

    await step("cleanup: remove the eight synthetic agents from the host", async () => {
      const agents = await hostPage.evaluate(() => window.openbot.agent.listAgents());
      assert.equal(agents.length, CHART.length, "The restart host must contain exactly the test roster.");
      const ids = CHART.map(({ key }) => {
        const id = saved.ids[key];
        assert.ok(
          id && agents.some((agent) => agent.id === id && agent.name === nameOf(key)),
          `Saved agent ${key} does not match the current fixture roster.`,
        );
        return id;
      });
      assert.equal(new Set(ids).size, CHART.length);
      for (const id of ids) await hostPage.evaluate((agentId) => window.openbot.agent.deleteAgent(agentId), id);
      assert.equal((await host.readLines()).length, 0);
    });
  }
  assert.deepEqual(report.hostPageErrors, []);
  assert.deepEqual(report.clientPageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await screenshot(hostPage, `failure-${phase}-host`).catch(() => undefined);
  await screenshot(clientPage, `failure-${phase}-client`).catch(() => undefined);
  throw error;
} finally {
  const path = writeReport(REPORT, report);
  logger.info(`Report: ${path}`);
  try {
    if (report.passed && nextState) {
      writeFileSync(STATE_PATH, `${JSON.stringify(nextState, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    }
  } finally {
    await Promise.all([hostSession.close(), clientSession.close()]);
  }
}

logger.info(`${NAME} (${phase}) passed: ${report.steps.length} steps, ${report.screenshots.length} screenshots.`);
process.exit(0);
