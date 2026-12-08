import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Team",
  "team.page.title": "Team",
  "team.page.label": "Team: model en quotum van elke agent",
  "team.page.empty": "Deze server heeft nog geen agents.",
  "team.summary.label": "Teamoverzicht",
  "team.summary.members": "Leden",
  "team.summary.working": "Aan het werk",
  "team.summary.onBackup": "Op reservemodel",
  "team.summary.limited": "Aan de limiet",
  "team.summary.lowQuota": "Minder dan 10% over",
  "team.state.working": "Aan het werk",
  "team.state.idle": "Inactief",
  "team.state.limited": "Gebruikslimiet",
  "team.state.limitedUntil": "Gebruikslimiet tot {time}",
  "team.state.onBackup": "Op reservemodel",
  "team.model.returnsTo": "Gaat terug naar {model} zodra het quotum wordt gereset",
  "team.model.next": "Volgende beurt: {model}",
  "team.quota.apiKey": "API-sleutel, betalen per gebruik",
  "team.backups.automatic": "Reservemodellen, automatisch overschakelen",
  "team.backups.asks": "Reservemodellen, na vragen",
  "team.backups.none": "Geen reservemodellen",
} as const satisfies PartialTranslation<typeof source>;
