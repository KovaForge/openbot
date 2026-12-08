import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Team",
  "team.page.title": "Team",
  "team.page.label": "Team: Modell und Kontingent jedes Agenten",
  "team.page.empty": "Dieser Server hat noch keine Agenten.",
  "team.summary.label": "Team-Übersicht",
  "team.summary.members": "Mitglieder",
  "team.summary.working": "Arbeiten",
  "team.summary.onBackup": "Auf Ersatzmodell",
  "team.summary.limited": "Am Limit",
  "team.summary.lowQuota": "Unter 10 % übrig",
  "team.state.working": "Arbeitet",
  "team.state.idle": "Bereit",
  "team.state.limited": "Nutzungslimit",
  "team.state.limitedUntil": "Nutzungslimit bis {time}",
  "team.state.onBackup": "Auf Ersatzmodell",
  "team.model.returnsTo": "Wechselt zurück zu {model}, wenn dessen Kontingent zurückgesetzt wird",
  "team.model.next": "Nächster Zug: {model}",
  "team.quota.apiKey": "API-Schlüssel, Abrechnung nach Nutzung",
  "team.backups.automatic": "Ersatzmodelle, automatischer Wechsel",
  "team.backups.asks": "Ersatzmodelle, nach Rückfrage",
  "team.backups.none": "Keine Ersatzmodelle",
} as const satisfies PartialTranslation<typeof source>;
