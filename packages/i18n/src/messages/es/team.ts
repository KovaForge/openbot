import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Equipo",
  "team.page.title": "Equipo",
  "team.page.label": "Equipo: modelo y cuota de cada agente",
  "team.page.empty": "Este servidor aún no tiene agentes.",
  "team.summary.label": "Resumen del equipo",
  "team.summary.members": "Miembros",
  "team.summary.working": "Trabajando",
  "team.summary.onBackup": "Con modelo de respaldo",
  "team.summary.limited": "En el límite",
  "team.summary.lowQuota": "Menos del 10 % restante",
  "team.state.working": "Trabajando",
  "team.state.idle": "Inactivo",
  "team.state.limited": "Límite de uso",
  "team.state.limitedUntil": "Límite de uso hasta {time}",
  "team.state.onBackup": "Con modelo de respaldo",
  "team.model.returnsTo": "Volverá a {model} cuando se restablezca su cuota",
  "team.model.next": "Próximo turno: {model}",
  "team.quota.apiKey": "Clave de API, pago por uso",
  "team.backups.automatic": "Modelos de respaldo, cambio automático",
  "team.backups.asks": "Modelos de respaldo, tras preguntar",
  "team.backups.none": "Sin modelos de respaldo",
} as const satisfies PartialTranslation<typeof source>;
