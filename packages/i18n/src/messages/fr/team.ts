import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Équipe",
  "team.page.title": "Équipe",
  "team.page.label": "Équipe : modèle et quota de chaque agent",
  "team.page.empty": "Ce serveur n'a pas encore d'agents.",
  "team.summary.label": "Résumé de l'équipe",
  "team.summary.members": "Membres",
  "team.summary.working": "Au travail",
  "team.summary.onBackup": "Sur un modèle de secours",
  "team.summary.limited": "À la limite",
  "team.summary.lowQuota": "Moins de 10 % restant",
  "team.state.working": "Au travail",
  "team.state.idle": "Inactif",
  "team.state.limited": "Limite d'utilisation",
  "team.state.limitedUntil": "Limite d'utilisation jusqu'à {time}",
  "team.state.onBackup": "Sur un modèle de secours",
  "team.model.returnsTo": "Reviendra à {model} quand son quota sera réinitialisé",
  "team.model.next": "Prochain tour : {model}",
  "team.quota.apiKey": "Clé API, paiement à l'usage",
  "team.backups.automatic": "Modèles de secours, bascule automatique",
  "team.backups.asks": "Modèles de secours, après demande",
  "team.backups.none": "Aucun modèle de secours",
} as const satisfies PartialTranslation<typeof source>;
