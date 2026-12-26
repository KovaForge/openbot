import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "צוות",
  "teamPage.page.title": "צוות",
  "teamPage.page.label": "צוות: המודל והמכסה של כל סוכן",
  "teamPage.page.empty": "בשרת הזה עדיין אין סוכנים.",
  "teamPage.summary.label": "סיכום הצוות",
  "teamPage.summary.members": "חברים",
  "teamPage.summary.working": "עובדים",
  "teamPage.summary.onBackup": "על מודל גיבוי",
  "teamPage.summary.limited": "במגבלה",
  "teamPage.summary.lowQuota": "נותרו פחות מ-10%",
  "teamPage.state.working": "עובד",
  "teamPage.state.idle": "פנוי",
  "teamPage.state.limited": "מגבלת שימוש",
  "teamPage.state.limitedUntil": "מגבלת שימוש עד {time}",
  "teamPage.state.onBackup": "על מודל גיבוי",
  "teamPage.model.returnsTo": "יחזור ל-{model} כשהמכסה שלו תתאפס",
  "teamPage.model.next": "התור הבא: {model}",
  "teamPage.quota.apiKey": "מפתח API, תשלום לפי שימוש",
  "teamPage.backups.automatic": "מודלי גיבוי, מעבר אוטומטי",
  "teamPage.backups.asks": "מודלי גיבוי, אחרי שאלה",
  "teamPage.backups.none": "אין מודלי גיבוי",
} as const satisfies PartialTranslation<typeof source>;
