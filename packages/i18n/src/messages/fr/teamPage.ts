import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Équipe",
  "teamPage.page.title": "Équipe",
  "teamPage.page.label": "Équipe : modèle et quota de chaque agent",
  "teamPage.page.empty": "Ce serveur n'a pas encore d'agents.",
  "teamPage.summary.label": "Résumé de l'équipe",
  "teamPage.summary.members": "Membres",
  "teamPage.summary.working": "Au travail",
  "teamPage.summary.onBackup": "Sur un modèle de secours",
  "teamPage.summary.limited": "À la limite",
  "teamPage.summary.lowQuota": "Moins de 10 % restant",
  "teamPage.state.working": "Au travail",
  "teamPage.state.idle": "Inactif",
  "teamPage.state.limited": "Limite d'utilisation",
  "teamPage.state.limitedUntil": "Limite d'utilisation jusqu'à {time}",
  "teamPage.state.onBackup": "Sur un modèle de secours",
  "teamPage.model.returnsTo": "Reviendra à {model} quand son quota sera réinitialisé",
  "teamPage.model.next": "Prochain tour : {model}",
  "teamPage.quota.apiKey": "Clé API, paiement à l'usage",
  "teamPage.backups.automatic": "Modèles de secours, bascule automatique",
  "teamPage.backups.asks": "Modèles de secours, après demande",
  "teamPage.backups.none": "Aucun modèle de secours",
} as const satisfies PartialTranslation<typeof source>;
