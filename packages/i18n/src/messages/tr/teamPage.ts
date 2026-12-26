import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Ekip",
  "teamPage.page.title": "Ekip",
  "teamPage.page.label": "Ekip: her ajanın modeli ve kotası",
  "teamPage.page.empty": "Bu sunucuda henüz ajan yok.",
  "teamPage.summary.label": "Ekip özeti",
  "teamPage.summary.members": "Üyeler",
  "teamPage.summary.working": "Çalışıyor",
  "teamPage.summary.onBackup": "Yedek modelde",
  "teamPage.summary.limited": "Limitte",
  "teamPage.summary.lowQuota": "%10'dan az kaldı",
  "teamPage.state.working": "Çalışıyor",
  "teamPage.state.idle": "Boşta",
  "teamPage.state.limited": "Kullanım limiti",
  "teamPage.state.limitedUntil": "{time} saatine kadar kullanım limiti",
  "teamPage.state.onBackup": "Yedek modelde",
  "teamPage.model.returnsTo": "Kotası sıfırlanınca {model} modeline döner",
  "teamPage.model.next": "Sonraki tur: {model}",
  "teamPage.quota.apiKey": "API anahtarı, kullandıkça öde",
  "teamPage.backups.automatic": "Yedek modeller, otomatik geçiş",
  "teamPage.backups.asks": "Yedek modeller, sorduktan sonra",
  "teamPage.backups.none": "Yedek model yok",
} as const satisfies PartialTranslation<typeof source>;
