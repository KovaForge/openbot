import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Equipo",
  "teamPage.page.title": "Equipo",
  "teamPage.page.label": "Equipo: modelo y cuota de cada agente",
  "teamPage.page.empty": "Este servidor aún no tiene agentes.",
  "teamPage.summary.label": "Resumen del equipo",
  "teamPage.summary.members": "Miembros",
  "teamPage.summary.working": "Trabajando",
  "teamPage.summary.onBackup": "Con modelo de respaldo",
  "teamPage.summary.limited": "En el límite",
  "teamPage.summary.lowQuota": "Menos del 10 % restante",
  "teamPage.state.working": "Trabajando",
  "teamPage.state.idle": "Inactivo",
  "teamPage.state.limited": "Límite de uso",
  "teamPage.state.limitedUntil": "Límite de uso hasta {time}",
  "teamPage.state.onBackup": "Con modelo de respaldo",
  "teamPage.model.returnsTo": "Volverá a {model} cuando se restablezca su cuota",
  "teamPage.model.next": "Próximo turno: {model}",
  "teamPage.quota.apiKey": "Clave de API, pago por uso",
  "teamPage.backups.automatic": "Modelos de respaldo, cambio automático",
  "teamPage.backups.asks": "Modelos de respaldo, tras preguntar",
  "teamPage.backups.none": "Sin modelos de respaldo",
} as const satisfies PartialTranslation<typeof source>;
