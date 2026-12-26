import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Team",
  "teamPage.page.title": "Team",
  "teamPage.page.label": "Team: Modell und Kontingent jedes Agenten",
  "teamPage.page.empty": "Dieser Server hat noch keine Agenten.",
  "teamPage.summary.label": "Team-Übersicht",
  "teamPage.summary.members": "Mitglieder",
  "teamPage.summary.working": "Arbeiten",
  "teamPage.summary.onBackup": "Auf Ersatzmodell",
  "teamPage.summary.limited": "Am Limit",
  "teamPage.summary.lowQuota": "Unter 10 % übrig",
  "teamPage.state.working": "Arbeitet",
  "teamPage.state.idle": "Bereit",
  "teamPage.state.limited": "Nutzungslimit",
  "teamPage.state.limitedUntil": "Nutzungslimit bis {time}",
  "teamPage.state.onBackup": "Auf Ersatzmodell",
  "teamPage.model.returnsTo": "Wechselt zurück zu {model}, wenn dessen Kontingent zurückgesetzt wird",
  "teamPage.model.next": "Nächster Zug: {model}",
  "teamPage.quota.apiKey": "API-Schlüssel, Abrechnung nach Nutzung",
  "teamPage.backups.automatic": "Ersatzmodelle, automatischer Wechsel",
  "teamPage.backups.asks": "Ersatzmodelle, nach Rückfrage",
  "teamPage.backups.none": "Keine Ersatzmodelle",
} as const satisfies PartialTranslation<typeof source>;
