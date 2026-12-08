import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Ekip",
  "team.page.title": "Ekip",
  "team.page.label": "Ekip: her ajanın modeli ve kotası",
  "team.page.empty": "Bu sunucuda henüz ajan yok.",
  "team.summary.label": "Ekip özeti",
  "team.summary.members": "Üyeler",
  "team.summary.working": "Çalışıyor",
  "team.summary.onBackup": "Yedek modelde",
  "team.summary.limited": "Limitte",
  "team.summary.lowQuota": "%10'dan az kaldı",
  "team.state.working": "Çalışıyor",
  "team.state.idle": "Boşta",
  "team.state.limited": "Kullanım limiti",
  "team.state.limitedUntil": "{time} saatine kadar kullanım limiti",
  "team.state.onBackup": "Yedek modelde",
  "team.model.returnsTo": "Kotası sıfırlanınca {model} modeline döner",
  "team.model.next": "Sonraki tur: {model}",
  "team.quota.apiKey": "API anahtarı, kullandıkça öde",
  "team.backups.automatic": "Yedek modeller, otomatik geçiş",
  "team.backups.asks": "Yedek modeller, sorduktan sonra",
  "team.backups.none": "Yedek model yok",
} as const satisfies PartialTranslation<typeof source>;
