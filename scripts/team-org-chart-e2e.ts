import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentPlacement, AgentReportingChange, AgentReportingLine } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import { waitFor, writeReport } from "./channel-e2e-support";
import { connectChartFixture, fixtureId, routeChartRead } from "./team-org-chart-e2e-support";

const NAME = "team-org-chart-e2e";
const instanceId = fixtureId("instance");
const REPORT = `obip005/slice3/${instanceId}`;
const OUT = resolve(import.meta.dirname, `../.openbot-build/${REPORT}`);
mkdirSync(OUT, { recursive: true });
const english = translateFor("en");
const logger = createOpenBotLogger(NAME);
const UI_WAIT_MS = 15_000;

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
const tag = crypto.randomUUID().slice(0, 6);
const nameOf = (key: Key) => `${LABEL[key]} ${tag}`;

interface Report {
  tag: string;
  steps: string[];
  screenshots: string[];
  pageErrors: string[];
  passed: boolean;
  error?: string;
}

const report: Report = { tag, steps: [], screenshots: [], pageErrors: [], passed: false };
const session = await connectChartFixture(NAME, "app", instanceId, false);
const { page } = session;
page.on("pageerror", (error) => report.pageErrors.push(error.stack ?? error.message));

const ids = new Map<Key, string>();
const idOf = (key: Key): string => {
  const id = ids.get(key);
  assert.ok(id, `No agent id for ${key}.`);
  return id;
};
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

async function step(label: string, action: () => Promise<void>): Promise<void> {
  await action();
  report.steps.push(label);
}

async function useColorScheme(scheme: "light" | "dark"): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.dataset.openbotColorScheme = value;
  }, scheme);
  await page.waitForFunction((value) => document.documentElement.dataset.openbotColorScheme === value, scheme, {
    timeout: UI_WAIT_MS,
  });
}

async function screenshot(name: string): Promise<void> {
  const path = resolve(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
}

function readLines(): Promise<AgentReportingLine[]> {
  return page.evaluate(async () => (await window.openbot.agent.readReportingLines()).lines);
}

function placementOf(lines: readonly AgentReportingLine[], key: Key): AgentPlacement | undefined {
  return lines.find((line) => line.agentId === idOf(key))?.placement;
}

async function directReports(key: Key): Promise<string[]> {
  return node(key)
    .locator(":scope > ul > li")
    .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
}

async function verifyLocalFixture(): Promise<void> {
  const servers = await page.evaluate(() => window.openbot.servers.list());
  assert.equal(servers.length, 1, "The fixture must have only its local server.");
  assert.ok(servers[0]?.kind === "local" && servers[0].active);
}

async function deleteSyntheticAgents(keys: readonly Key[]): Promise<void> {
  await verifyLocalFixture();
  const agents = await page.evaluate(() => window.openbot.agent.listAgents());
  const selected = keys.map((key) => {
    const id = idOf(key);
    assert.ok(
      agents.some((agent) => agent.id === id && agent.name === nameOf(key)),
      `Agent ${key} no longer matches.`,
    );
    return { key, id };
  });
  for (const { key, id } of selected) {
    await page.evaluate((agentId) => window.openbot.agent.deleteAgent(agentId), id);
    ids.delete(key);
  }
}

async function openTeamPage(): Promise<void> {
  const whatsNew = page.getByRole("dialog", { name: english("update.whatsNew.title") });
  if (await whatsNew.isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await button(english("teamPage.rail")).click();
  await teamPage.waitFor({ state: "visible", timeout: UI_WAIT_MS });
}

async function setViewport(width: number, height: number): Promise<boolean> {
  try {
    await page.setViewportSize({ width, height });
    return true;
  } catch {
    return false;
  }
}

try {
  await page.bringToFront();
  await page.reload();
  await verifyLocalFixture();
  assert.equal(
    await page.evaluate(async () => (await window.openbot.agent.listAgents()).length),
    0,
    "The verified fixture must start without agents.",
  );

  await step("seed eight synthetic agents with titles", async () => {
    for (const entry of CHART) {
      const created = await page.evaluate((input) => window.openbot.agent.createAgent(input), {
        name: nameOf(entry.key),
        description: "Synthetic agent for the org chart end to end test.",
        avatarSeed: `${entry.key}-${tag}`,
        avatarHue: null,
        initialMessage: "Say ready.",
        provider: "codex" as const,
      });
      ids.set(entry.key, created.id);
      await page.evaluate((input) => window.openbot.agent.updateAgent(input), {
        agentId: created.id,
        title: entry.title,
      });
    }
    assert.equal(ids.size, CHART.length);
  });

  await step("a new profile starts with no reporting lines and the Team page shows the list", async () => {
    const lines = await readLines();
    for (const entry of CHART) assert.deepEqual(placementOf(lines, entry.key), { kind: "unplaced" });
    await openTeamPage();
    await teamPage.getByRole("heading", { name: nameOf("viktor"), exact: true }).waitFor({ timeout: UI_WAIT_MS });
    assert.equal(await chartList.count(), 0);
    await teamPage.getByText(english("teamPage.chart.noLinesEdit")).waitFor({ timeout: UI_WAIT_MS });
    await screenshot("01-list-no-lines");
  });

  await step("save the eight lines through the host and read them back", async () => {
    const changes: AgentReportingChange[] = CHART.map((entry) => ({
      agentId: idOf(entry.key),
      expected: { kind: "unplaced" },
      next: entry.manager ? { kind: "under", managerId: idOf(entry.manager) } : { kind: "top" },
    }));
    const result = await page.evaluate((input) => window.openbot.agent.saveReportingLines(input), { changes });
    assert.equal(result.status, "saved");
    const lines = await readLines();
    assert.deepEqual(placementOf(lines, "vladislava"), { kind: "top" });
    assert.deepEqual(placementOf(lines, "declan"), { kind: "under", managerId: idOf("nadia") });
  });

  await step("the chart shows one top, seven links and the reading order", async () => {
    await page.reload();
    await openTeamPage();
    await node("vladislava").waitFor({ timeout: UI_WAIT_MS });
    assert.deepEqual(await directReports("vladislava"), [nameOf("aoife"), nameOf("nadia")]);
    assert.deepEqual(await directReports("aoife"), [
      nameOf("mikhail"),
      nameOf("milena"),
      nameOf("sofia"),
      nameOf("viktor"),
    ]);
    assert.deepEqual(await directReports("nadia"), [nameOf("declan")]);
    const text = (await teamPage.textContent()) ?? "";
    for (const id of ids.values()) assert.ok(!text.includes(id), "The page must not show an agent id.");
    await screenshot("02-chart-wide");
  });

  await step("the full eight-person chart fits in three rows on a desktop", async () => {
    for (const [width, height] of [
      [960, 640],
      [1280, 720],
      [1366, 768],
      [1920, 1080],
    ] as const) {
      assert.ok(await setViewport(width, height));
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const layout = await chartList.evaluate((chart) => {
        const cards = Array.from(chart.querySelectorAll(".team-chart-card"), (card) => {
          const { left, right, top, bottom } = card.getBoundingClientRect();
          return { left, right, top: Math.round(top), bottom };
        });
        const arrows = Array.from(chart.querySelectorAll(".team-chart-branch > li > .team-chart-card")).filter(
          (card) =>
            getComputedStyle(card, "::before").content !== "none" &&
            getComputedStyle(card, "::before").display !== "none",
        );
        return { cards, arrows: arrows.length, overflow: chart.scrollWidth - chart.clientWidth };
      });
      const { cards } = layout;
      const levels = [...new Set(cards.map((card) => card.top))].sort((a, b) => a - b);
      assert.deepEqual(
        levels.map((y) => cards.filter((card) => card.top === y).length),
        [1, 2, 5],
      );
      assert.equal(layout.arrows, 7);
      assert.equal(layout.overflow, 0);
      assert.equal(await teamPage.locator(".team-body").evaluate((body) => body.scrollHeight - body.clientHeight), 0);
      for (const [index, card] of cards.entries()) {
        assert.ok(card.left >= 0 && card.right <= width && card.top >= 0 && card.bottom <= height);
        for (const other of cards.slice(index + 1)) {
          assert.ok(
            card.right <= other.left ||
              other.right <= card.left ||
              card.bottom <= other.top ||
              other.bottom <= card.top,
          );
        }
      }
      if (width === 1280 || width === 960) await screenshot(`02-chart-${width}`);
      if (width === 1280) {
        const path = resolve(OUT, "02-chart-detail.png");
        await chartList.screenshot({ path });
        report.screenshots.push(path);
      }
    }
    assert.ok(await setViewport(721, 720));
    const manager = node("viktor").getByText(english("teamPage.chart.reportsTo", { name: nameOf("aoife") }));
    assert.equal(await manager.evaluate((label) => getComputedStyle(label).clipPath), "none");
    assert.equal(await chartList.evaluate((chart) => chart.scrollWidth - chart.clientWidth), 0);
    await setViewport(1280, 800);
  });

  await step("a card shows the title and who it reports to, and the chart is a labelled list", async () => {
    const card = node("viktor").locator(":scope > .team-chart-card");
    await card.getByText("Operations", { exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await card.getByText(english("teamPage.state.idle"), { exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await page.evaluate((agentId) => window.openbot.agent.updateAgent({ agentId, title: "" }), idOf("viktor"));
    await card.getByText(english("teamPage.chart.titleNotSet"), { exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await card
      .getByText(english("teamPage.chart.reportsTo", { name: nameOf("aoife") }), { exact: true })
      .waitFor({ state: "attached", timeout: UI_WAIT_MS });
  });

  await step("keyboard: Enter on a fold button folds and unfolds its branch", async () => {
    const hide = (key: Key, count: number) => english("teamPage.chart.fold.hide", { name: nameOf(key), count });
    const aoifeFold = node("aoife")
      .locator(":scope > .team-chart-card")
      .getByRole("button", { name: hide("aoife", 4), exact: true });
    await chartList.getByRole("button", { name: hide("vladislava", 2), exact: true }).focus();
    await page.keyboard.press("Tab");
    assert.ok(await aoifeFold.evaluate((button) => button === document.activeElement));
    assert.ok(
      await aoifeFold.evaluate(
        (button, name) => button.ariaControlsElements?.[0]?.textContent?.includes(name),
        nameOf("mikhail"),
      ),
    );
    await page.keyboard.press("Enter");
    await node("mikhail").waitFor({ state: "detached", timeout: UI_WAIT_MS });
    const show = node("aoife")
      .locator(":scope > .team-chart-card")
      .getByRole("button", {
        name: english("teamPage.chart.fold.show", { name: nameOf("aoife"), count: 4 }),
        exact: true,
      });
    assert.equal(await show.getAttribute("aria-expanded"), "false");
    assert.equal(await show.getAttribute("aria-controls"), null);
    await page.keyboard.press("Enter");
    await node("mikhail").waitFor({ timeout: UI_WAIT_MS });
    const nadiaFold = chartList.getByRole("button", { name: hide("nadia", 1), exact: true });
    const topFold = chartList.getByRole("button", { name: hide("vladislava", 2), exact: true });
    await nadiaFold.focus();
    await topFold.dispatchEvent("click");
    await nadiaFold.waitFor({ state: "detached", timeout: UI_WAIT_MS });
    assert.ok(
      await chartList
        .getByRole("button", {
          name: english("teamPage.chart.fold.show", { name: nameOf("vladislava"), count: 2 }),
          exact: true,
        })
        .evaluate((button) => button === document.activeElement),
    );
    await page.keyboard.press("Space");
    await nadiaFold.waitFor({ timeout: UI_WAIT_MS });
  });

  await step("the List button shows the old view and the choice stays after a reload", async () => {
    await button(english("teamPage.chart.view.list")).click();
    assert.equal(await button(english("teamPage.chart.view.list")).getAttribute("aria-pressed"), "true");
    await chartList.waitFor({ state: "detached", timeout: UI_WAIT_MS });
    await teamPage.getByRole("heading", { name: nameOf("viktor"), exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await screenshot("03-list-view");
    await page.reload();
    await openTeamPage();
    await teamPage.getByRole("heading", { name: nameOf("viktor"), exact: true }).waitFor({ timeout: UI_WAIT_MS });
    assert.equal(await chartList.count(), 0);
    await button(english("teamPage.chart.view.chart")).click();
    assert.equal(await button(english("teamPage.chart.view.chart")).getAttribute("aria-pressed"), "true");
    await node("vladislava").waitFor({ timeout: UI_WAIT_MS });
  });

  await step("a failed chart read shows the list and Retry restores the chart", async () => {
    const stopRouting = await routeChartRead(
      page,
      "let failFirstChartRead = true;",
      'failFirstChartRead ? (failFirstChartRead = false, Promise.reject(new Error("Fixture read failure"))) : READ_CHART',
    );
    try {
      await page.reload();
      await openTeamPage();
      await teamPage.getByText(english("teamPage.chart.loadFailed")).waitFor({ timeout: UI_WAIT_MS });
      await teamPage.getByRole("heading", { name: nameOf("viktor"), exact: true }).waitFor({ timeout: UI_WAIT_MS });
      assert.equal(await chartList.count(), 0);
      await button(english("teamPage.chart.retry")).click();
      await node("vladislava").waitFor({ timeout: UI_WAIT_MS });
    } finally {
      await stopRouting();
    }
    await page.reload();
    await openTeamPage();
    await node("vladislava").waitFor({ timeout: UI_WAIT_MS });
  });

  await step("legacy and offline remote server views show List without trying a chart read", async () => {
    const stopRouting = await routeChartRead(
      page,
      `function fixtureServer() {
  const state = sessionStorage.getItem("fixture-remote-state");
  return {
    id: "fixture-remote",
    kind: "remote",
    role: "admin",
    state,
    compatibility: { capabilities: state === "online" ? [] : ["agent-reporting"] },
  };
}`,
      'Promise.reject(new Error(document.documentElement.dataset.chartRead = "unexpected read"))',
      "fixtureServer",
    );
    try {
      for (const state of ["online", "offline"]) {
        await page.evaluate((value) => sessionStorage.setItem("fixture-remote-state", value), state);
        await page.reload();
        await openTeamPage();
        await teamPage.getByRole("heading", { name: nameOf("viktor"), exact: true }).waitFor({ timeout: UI_WAIT_MS });
        assert.equal(await button(english("teamPage.chart.edit")).count(), 0);
        assert.equal(await button(english("teamPage.chart.view.chart")).count(), 0);
        assert.equal(await button(english("teamPage.chart.retry")).count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.chartRead), undefined);
      }
    } finally {
      await page.evaluate(() => sessionStorage.removeItem("fixture-remote-state"));
      await stopRouting();
    }
    await page.reload();
    await openTeamPage();
    await node("vladislava").waitFor({ timeout: UI_WAIT_MS });
  });

  await step("Edit: move Viktor under Nadia, see one preview row, Save, and the chart and host agree", async () => {
    await button(english("teamPage.chart.edit")).click();
    await editor().waitFor({ timeout: UI_WAIT_MS });
    assert.ok(
      await button(english("teamPage.chart.edit")).evaluate((button) => button.ariaControlsElements?.length === 1),
    );
    assert.equal(
      await button(english("teamPage.chart.edit")).getAttribute("aria-controls"),
      await editor().getAttribute("id"),
    );
    assert.ok(await button(english("teamPage.chart.save")).isDisabled());
    await picker("viktor").selectOption({ label: english("teamPage.chart.place.under", { name: nameOf("nadia") }) });
    const preview = editor().getByRole("region", { name: english("teamPage.chart.preview.title") });
    const rows = await preview.getByRole("listitem").allTextContents();
    assert.deepEqual(rows, [
      english("teamPage.chart.preview.row", {
        name: nameOf("viktor"),
        from: english("teamPage.chart.place.under", { name: nameOf("aoife") }),
        to: english("teamPage.chart.place.under", { name: nameOf("nadia") }),
      }),
    ]);
    await screenshot("04-editor-preview");
    await button(english("teamPage.chart.save")).click();
    await editor().waitFor({ state: "detached", timeout: UI_WAIT_MS });
    await node("viktor").waitFor({ timeout: UI_WAIT_MS });
    assert.deepEqual(await directReports("nadia"), [nameOf("declan"), nameOf("viktor")]);
    assert.deepEqual(placementOf(await readLines(), "viktor"), { kind: "under", managerId: idOf("nadia") });
    const focused = await page.evaluate(() => document.activeElement?.textContent ?? "");
    assert.equal(focused, english("teamPage.chart.edit"));
  });

  await step("the editor offers no loop: Aoife cannot sit under herself or her own reports", async () => {
    await button(english("teamPage.chart.edit")).click();
    await editor().waitFor({ timeout: UI_WAIT_MS });
    const options = await picker("aoife").getByRole("option").allTextContents();
    assert.ok(!options.includes(english("teamPage.chart.place.under", { name: nameOf("aoife") })));
    for (const key of ["mikhail", "milena", "sofia"] as const) {
      assert.ok(!options.includes(english("teamPage.chart.place.under", { name: nameOf(key) })));
    }
    assert.ok(options.includes(english("teamPage.chart.place.under", { name: nameOf("nadia") })));
    await page.keyboard.press("Escape");
    await editor().waitFor({ state: "detached", timeout: UI_WAIT_MS });
    const focused = await page.evaluate(() => document.activeElement?.textContent ?? "");
    assert.equal(focused, english("teamPage.chart.edit"));
  });

  await step(
    "a conflict shows now against your change, nothing is saved, and Start again reloads the chart",
    async () => {
      await button(english("teamPage.chart.edit")).click();
      await editor().waitFor({ timeout: UI_WAIT_MS });
      await picker("sofia").selectOption({ label: english("teamPage.chart.place.under", { name: nameOf("nadia") }) });
      const other = await page.evaluate((input) => window.openbot.agent.saveReportingLines(input), {
        changes: [
          {
            agentId: idOf("sofia"),
            expected: { kind: "under", managerId: idOf("aoife") },
            next: { kind: "under", managerId: idOf("milena") },
          },
        ],
      } satisfies { changes: AgentReportingChange[] });
      assert.equal(other.status, "saved");
      await button(english("teamPage.chart.save")).click();
      const alert = teamPage.getByRole("alert").filter({ hasText: english("teamPage.chart.conflict.title") });
      await alert.waitFor({ timeout: UI_WAIT_MS });
      const row = english("teamPage.chart.conflict.row", {
        name: nameOf("sofia"),
        current: english("teamPage.chart.place.under", { name: nameOf("milena") }),
        proposed: english("teamPage.chart.place.under", { name: nameOf("nadia") }),
      });
      await alert.getByText(row, { exact: true }).waitFor({ timeout: UI_WAIT_MS });
      await screenshot("05-conflict");
      assert.deepEqual(placementOf(await readLines(), "sofia"), { kind: "under", managerId: idOf("milena") });
      await button(english("teamPage.chart.conflict.restart")).click();
      const selected = await picker("sofia").evaluate((select) =>
        select instanceof HTMLSelectElement ? (select.selectedOptions[0]?.textContent ?? "") : "",
      );
      assert.equal(selected, english("teamPage.chart.place.under", { name: nameOf("milena") }));
      await page.keyboard.press("Escape");
      await editor().waitFor({ state: "detached", timeout: UI_WAIT_MS });
      await waitFor(
        page,
        "Sofia under Milena in the chart",
        () => directReports("milena"),
        (reports) => reports.length === 1 && reports[0] === nameOf("sofia"),
        UI_WAIT_MS,
      );
    },
  );

  await step("hiding an agent from the sidebar keeps it in the chart", async () => {
    await page.evaluate((input) => window.openbot.agent.setAgentHidden(input), {
      agentId: idOf("nadia"),
      hidden: true,
    });
    await node("nadia").waitFor({ timeout: UI_WAIT_MS });
    assert.deepEqual(await directReports("nadia"), [nameOf("declan"), nameOf("viktor")]);
    await page.evaluate((input) => window.openbot.agent.setAgentHidden(input), {
      agentId: idOf("nadia"),
      hidden: false,
    });
  });

  await step("a deleted manager leaves Unplaced reports and a stale save displays an error", async () => {
    await button(english("teamPage.chart.edit")).click();
    await picker("viktor").selectOption({ label: english("teamPage.chart.place.top") });
    await deleteSyntheticAgents(["nadia"]);
    await button(english("teamPage.chart.save")).click();
    await editor()
      .getByRole("alert")
      .filter({ hasText: english("teamPage.chart.saveFailed") })
      .waitFor({ timeout: UI_WAIT_MS });
    await page.keyboard.press("Escape");
    await editor().waitFor({ state: "detached", timeout: UI_WAIT_MS });
    const unplaced = teamPage.getByRole("region", { name: english("teamPage.chart.unplaced"), exact: true });
    await unplaced.waitFor({ timeout: UI_WAIT_MS });
    await unplaced.getByRole("listitem", { name: nameOf("declan"), exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await unplaced.getByRole("listitem", { name: nameOf("viktor"), exact: true }).waitFor({ timeout: UI_WAIT_MS });
    assert.equal(await chartList.getByRole("listitem", { name: nameOf("nadia"), exact: true }).count(), 0);
    await screenshot("06-unplaced-after-delete");
  });

  await step("screenshots: dark colours and a 360 pixel wide window", async () => {
    await useColorScheme("dark");
    await screenshot("07-chart-dark");
    await useColorScheme("light");
    await screenshot("07-chart-light");
    const resized = await setViewport(360, 800);
    if (resized) {
      await node("vladislava").waitFor({ timeout: UI_WAIT_MS });
      await screenshot("08-chart-360");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      assert.ok(overflow <= 0, `The page scrolls sideways by ${overflow} pixels at 360 wide.`);
      await setViewport(1280, 800);
    }
    report.steps.push(resized ? "narrow viewport checked" : "narrow viewport not available");
  });

  await step("three agents show one branch with one direct report at each level", async () => {
    await deleteSyntheticAgents(["declan", "milena", "sofia", "viktor"]);
    await page.reload();
    await openTeamPage();
    await node("mikhail").waitFor({ timeout: UI_WAIT_MS });
    assert.deepEqual(await directReports("vladislava"), [nameOf("aoife")]);
    assert.deepEqual(await directReports("aoife"), [nameOf("mikhail")]);
    await screenshot("09-chart-three");
  });

  await step("the empty server shows the empty message after the last agent leaves", async () => {
    await deleteSyntheticAgents([...ids.keys()]);
    assert.equal((await readLines()).length, 0, "Run this check in an empty, isolated development profile.");
    await teamPage.getByText(english("teamPage.page.empty")).waitFor({ timeout: UI_WAIT_MS });
    await screenshot("10-chart-empty");
  });

  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await screenshot("failure").catch(() => undefined);
} finally {
  if (ids.size) {
    await deleteSyntheticAgents([...ids.keys()]).catch((error) => {
      logger.error("Could not clean up the synthetic fixture roster.", error);
    });
  }
  logger.info(`Report: ${writeReport(REPORT, report)}`);
  await session.close();
}

if (!report.passed) {
  logger.error(report.error ?? "The end to end test failed.");
  process.exit(1);
}
logger.info(`${NAME} passed: ${report.steps.length} steps, ${report.screenshots.length} screenshots.`);
