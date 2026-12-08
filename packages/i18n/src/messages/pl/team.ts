import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Zespół",
  "team.page.title": "Zespół",
  "team.page.label": "Zespół: model i limit każdego agenta",
  "team.page.empty": "Ten serwer nie ma jeszcze agentów.",
  "team.summary.label": "Podsumowanie zespołu",
  "team.summary.members": "Członkowie",
  "team.summary.working": "Pracują",
  "team.summary.onBackup": "Na modelu zapasowym",
  "team.summary.limited": "Na limicie",
  "team.summary.lowQuota": "Poniżej 10% pozostało",
  "team.state.working": "Pracuje",
  "team.state.idle": "Bezczynny",
  "team.state.limited": "Limit użycia",
  "team.state.limitedUntil": "Limit użycia do {time}",
  "team.state.onBackup": "Na modelu zapasowym",
  "team.model.returnsTo": "Wróci do {model}, gdy jego limit się odnowi",
  "team.model.next": "Następna tura: {model}",
  "team.quota.apiKey": "Klucz API, płatność za użycie",
  "team.backups.automatic": "Modele zapasowe, przełączanie automatyczne",
  "team.backups.asks": "Modele zapasowe, po zapytaniu",
  "team.backups.none": "Brak modeli zapasowych",
} as const satisfies PartialTranslation<typeof source>;
