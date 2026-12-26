import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Team",
  "teamPage.page.title": "Team",
  "teamPage.page.label": "Team: model en quotum van elke agent",
  "teamPage.page.empty": "Deze server heeft nog geen agents.",
  "teamPage.summary.label": "Teamoverzicht",
  "teamPage.summary.members": "Leden",
  "teamPage.summary.working": "Aan het werk",
  "teamPage.summary.onBackup": "Op reservemodel",
  "teamPage.summary.limited": "Aan de limiet",
  "teamPage.summary.lowQuota": "Minder dan 10% over",
  "teamPage.state.working": "Aan het werk",
  "teamPage.state.idle": "Inactief",
  "teamPage.state.limited": "Gebruikslimiet",
  "teamPage.state.limitedUntil": "Gebruikslimiet tot {time}",
  "teamPage.state.onBackup": "Op reservemodel",
  "teamPage.model.returnsTo": "Gaat terug naar {model} zodra het quotum wordt gereset",
  "teamPage.model.next": "Volgende beurt: {model}",
  "teamPage.quota.apiKey": "API-sleutel, betalen per gebruik",
  "teamPage.backups.automatic": "Reservemodellen, automatisch overschakelen",
  "teamPage.backups.asks": "Reservemodellen, na vragen",
  "teamPage.backups.none": "Geen reservemodellen",
} as const satisfies PartialTranslation<typeof source>;
