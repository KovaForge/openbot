import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Team",
  "team.page.title": "Team",
  "team.page.label": "Team: modello e quota di ogni agente",
  "team.page.empty": "Questo server non ha ancora agenti.",
  "team.summary.label": "Riepilogo del team",
  "team.summary.members": "Membri",
  "team.summary.working": "Al lavoro",
  "team.summary.onBackup": "Su modello di riserva",
  "team.summary.limited": "Al limite",
  "team.summary.lowQuota": "Meno del 10% rimasto",
  "team.state.working": "Al lavoro",
  "team.state.idle": "Inattivo",
  "team.state.limited": "Limite di utilizzo",
  "team.state.limitedUntil": "Limite di utilizzo fino a {time}",
  "team.state.onBackup": "Su modello di riserva",
  "team.model.returnsTo": "Tornerà a {model} quando la sua quota si azzera",
  "team.model.next": "Prossimo turno: {model}",
  "team.quota.apiKey": "Chiave API, a consumo",
  "team.backups.automatic": "Modelli di riserva, cambio automatico",
  "team.backups.asks": "Modelli di riserva, dopo conferma",
  "team.backups.none": "Nessun modello di riserva",
} as const satisfies PartialTranslation<typeof source>;
