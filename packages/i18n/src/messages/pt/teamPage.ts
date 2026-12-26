import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Equipe",
  "teamPage.page.title": "Equipe",
  "teamPage.page.label": "Equipe: modelo e cota de cada agente",
  "teamPage.page.empty": "Este servidor ainda não tem agentes.",
  "teamPage.summary.label": "Resumo da equipe",
  "teamPage.summary.members": "Membros",
  "teamPage.summary.working": "Trabalhando",
  "teamPage.summary.onBackup": "Em modelo reserva",
  "teamPage.summary.limited": "No limite",
  "teamPage.summary.lowQuota": "Menos de 10% restante",
  "teamPage.state.working": "Trabalhando",
  "teamPage.state.idle": "Ocioso",
  "teamPage.state.limited": "Limite de uso",
  "teamPage.state.limitedUntil": "Limite de uso até {time}",
  "teamPage.state.onBackup": "Em modelo reserva",
  "teamPage.model.returnsTo": "Volta para {model} quando a cota dele for renovada",
  "teamPage.model.next": "Próximo turno: {model}",
  "teamPage.quota.apiKey": "Chave de API, pago por uso",
  "teamPage.backups.automatic": "Modelos reserva, troca automática",
  "teamPage.backups.asks": "Modelos reserva, após perguntar",
  "teamPage.backups.none": "Nenhum modelo reserva",
} as const satisfies PartialTranslation<typeof source>;
