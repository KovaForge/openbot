import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "צוות",
  "team.page.title": "צוות",
  "team.page.label": "צוות: המודל והמכסה של כל סוכן",
  "team.page.empty": "בשרת הזה עדיין אין סוכנים.",
  "team.summary.label": "סיכום הצוות",
  "team.summary.members": "חברים",
  "team.summary.working": "עובדים",
  "team.summary.onBackup": "על מודל גיבוי",
  "team.summary.limited": "במגבלה",
  "team.summary.lowQuota": "נותרו פחות מ-10%",
  "team.state.working": "עובד",
  "team.state.idle": "פנוי",
  "team.state.limited": "מגבלת שימוש",
  "team.state.limitedUntil": "מגבלת שימוש עד {time}",
  "team.state.onBackup": "על מודל גיבוי",
  "team.model.returnsTo": "יחזור ל-{model} כשהמכסה שלו תתאפס",
  "team.model.next": "התור הבא: {model}",
  "team.quota.apiKey": "מפתח API, תשלום לפי שימוש",
  "team.backups.automatic": "מודלי גיבוי, מעבר אוטומטי",
  "team.backups.asks": "מודלי גיבוי, אחרי שאלה",
  "team.backups.none": "אין מודלי גיבוי",
} as const satisfies PartialTranslation<typeof source>;
