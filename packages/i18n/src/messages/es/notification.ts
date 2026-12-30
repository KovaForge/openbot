import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/notification";

export const messages = {
  "notification.needsInput": "Necesita tu respuesta.",
  "notification.needsApproval": "Necesita tu aprobación.",
  "notification.needsBrowserStep": "Necesita que completes un paso en el navegador.",
  "notification.waitsForSignIn": "Espera a que inicies sesión en {provider}.",
  "notification.requestReminder.one": "Te sigue esperando: {request}",
  "notification.requestReminder.many": {
    one: "{count} solicitud te sigue esperando.",
    other: "{count} solicitudes te siguen esperando.",
  },
  "notification.requestReminder.agents": {
    one: "{count} agente te espera",
    other: "{count} agentes te esperan",
  },
  "notification.needsApprovalFor": "Necesita tu aprobación: {action}",
  "notification.finished": "Ha terminado de trabajar.",
  "notification.workflowApproval": "Un paso espera tu aprobación.",
  "notification.workflowOutput": "Un flujo de trabajo tiene un resultado nuevo.",
  "notification.boardStarted": "Iniciada en {channel}",
  "notification.boardDone": "Terminada en {channel}",
  "notification.boardFailed": "Te necesita en {channel}: el trabajo falló",
  "notification.boardStopped": "Te necesita en {channel}: el trabajo se detuvo",
  "notification.boardChannelUnavailable": "Te necesita en {channel}: el canal no está disponible",
  "notification.workflowFailed": "El flujo de trabajo falló. Ábrelo para ver el motivo.",
  "notification.failed": "Se detuvo con un error.",
  "notification.workStopped": "El trabajo se detuvo antes de terminar. Continúalo o reasígnalo.",
  "notification.subagentFailed": "Un subagente se detuvo con un error.",
  "notification.subagentFailedFor": "Un subagente se detuvo con un error: {task}",
  "notification.channelTitle": "{agent} en {channel}",
  "notification.channelMessage": "Envió un mensaje.",
  "notification.usageLimit.title": "La cuenta de {provider} alcanzó su límite",
  "notification.usageLimit.body": {
    one: "{count} agente espera. OpenBot lo intentará de nuevo más tarde.",
    other: "{count} agentes esperan. OpenBot lo intentará de nuevo más tarde.",
  },
  "notification.usageLimit.bodyResets": {
    one: "{count} agente espera. Se restablece {reset}.",
    other: "{count} agentes esperan. Se restablece {reset}.",
  },
  "notification.machineAlert.disk": "{server}: disco lleno al {percent}",
  "notification.machineAlert.memory": "{server}: memoria usada al {percent}",
  "notification.machineAlert.cpu": "{server}: CPU ocupada al {percent}",
  "notification.machineAlert.body":
    "Superó el nivel de alerta del {level}. Consulta Ajustes del servidor > Almacenamiento.",
  "notification.configSync.failedTitle": "La copia de seguridad de ajustes necesita atención",
  "notification.configSync.failedBody":
    "{reason} Arréglalo en Ajustes del servidor > General > Copia de seguridad de configuración.",
  "notification.configSync.recoveredTitle": "La copia de seguridad de ajustes funciona de nuevo",
  "notification.configSync.recoveredBody": "Tus ajustes se vuelven a copiar en GitHub.",
  "notification.test": "Las notificaciones funcionan.",
  "notification.welcome": "OpenBot te avisará aquí cuando un agente te necesite.",
  "notification.toast.region": "Notificaciones",
  "notification.toast.close": "Cerrar notificación",
} as const satisfies PartialTranslation<typeof source>;
