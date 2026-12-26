import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Zespół",
  "teamPage.page.title": "Zespół",
  "teamPage.page.label": "Zespół: model i limit każdego agenta",
  "teamPage.page.empty": "Ten serwer nie ma jeszcze agentów.",
  "teamPage.summary.label": "Podsumowanie zespołu",
  "teamPage.summary.members": "Członkowie",
  "teamPage.summary.working": "Pracują",
  "teamPage.summary.onBackup": "Na modelu zapasowym",
  "teamPage.summary.limited": "Na limicie",
  "teamPage.summary.lowQuota": "Poniżej 10% pozostało",
  "teamPage.state.working": "Pracuje",
  "teamPage.state.idle": "Bezczynny",
  "teamPage.state.limited": "Limit użycia",
  "teamPage.state.limitedUntil": "Limit użycia do {time}",
  "teamPage.state.onBackup": "Na modelu zapasowym",
  "teamPage.model.returnsTo": "Wróci do {model}, gdy jego limit się odnowi",
  "teamPage.model.next": "Następna tura: {model}",
  "teamPage.quota.apiKey": "Klucz API, płatność za użycie",
  "teamPage.backups.automatic": "Modele zapasowe, przełączanie automatyczne",
  "teamPage.backups.asks": "Modele zapasowe, po zapytaniu",
  "teamPage.backups.none": "Brak modeli zapasowych",
} as const satisfies PartialTranslation<typeof source>;
