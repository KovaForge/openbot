import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Equipe",
  "team.page.title": "Equipe",
  "team.page.label": "Equipe: modelo e cota de cada agente",
  "team.page.empty": "Este servidor ainda não tem agentes.",
  "team.summary.label": "Resumo da equipe",
  "team.summary.members": "Membros",
  "team.summary.working": "Trabalhando",
  "team.summary.onBackup": "Em modelo reserva",
  "team.summary.limited": "No limite",
  "team.summary.lowQuota": "Menos de 10% restante",
  "team.state.working": "Trabalhando",
  "team.state.idle": "Ocioso",
  "team.state.limited": "Limite de uso",
  "team.state.limitedUntil": "Limite de uso até {time}",
  "team.state.onBackup": "Em modelo reserva",
  "team.model.returnsTo": "Volta para {model} quando a cota dele for renovada",
  "team.model.next": "Próximo turno: {model}",
  "team.quota.apiKey": "Chave de API, pago por uso",
  "team.backups.automatic": "Modelos reserva, troca automática",
  "team.backups.asks": "Modelos reserva, após perguntar",
  "team.backups.none": "Nenhum modelo reserva",
} as const satisfies PartialTranslation<typeof source>;
