import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Team",
  "teamPage.page.title": "Team",
  "teamPage.page.label": "Team: modello e quota di ogni agente",
  "teamPage.page.empty": "Questo server non ha ancora agenti.",
  "teamPage.summary.label": "Riepilogo del team",
  "teamPage.summary.members": "Membri",
  "teamPage.summary.working": "Al lavoro",
  "teamPage.summary.onBackup": "Su modello di riserva",
  "teamPage.summary.limited": "Al limite",
  "teamPage.summary.lowQuota": "Meno del 10% rimasto",
  "teamPage.state.working": "Al lavoro",
  "teamPage.state.idle": "Inattivo",
  "teamPage.state.limited": "Limite di utilizzo",
  "teamPage.state.limitedUntil": "Limite di utilizzo fino a {time}",
  "teamPage.state.onBackup": "Su modello di riserva",
  "teamPage.model.returnsTo": "Tornerà a {model} quando la sua quota si azzera",
  "teamPage.model.next": "Prossimo turno: {model}",
  "teamPage.quota.apiKey": "Chiave API, a consumo",
  "teamPage.backups.automatic": "Modelli di riserva, cambio automatico",
  "teamPage.backups.asks": "Modelli di riserva, dopo conferma",
  "teamPage.backups.none": "Nessun modello di riserva",
} as const satisfies PartialTranslation<typeof source>;
