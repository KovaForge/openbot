import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "الفريق",
  "teamPage.page.title": "الفريق",
  "teamPage.page.label": "الفريق: نموذج كل وكيل وحصته",
  "teamPage.page.empty": "لا يوجد وكلاء على هذا الخادم بعد.",
  "teamPage.summary.label": "ملخص الفريق",
  "teamPage.summary.members": "الأعضاء",
  "teamPage.summary.working": "يعملون",
  "teamPage.summary.onBackup": "على نموذج احتياطي",
  "teamPage.summary.limited": "عند الحد",
  "teamPage.summary.lowQuota": "أقل من 10% متبقٍّ",
  "teamPage.state.working": "يعمل",
  "teamPage.state.idle": "خامل",
  "teamPage.state.limited": "حد الاستخدام",
  "teamPage.state.limitedUntil": "حد الاستخدام حتى {time}",
  "teamPage.state.onBackup": "على نموذج احتياطي",
  "teamPage.model.returnsTo": "سيعود إلى {model} عند إعادة تعيين حصته",
  "teamPage.model.next": "الدور التالي: {model}",
  "teamPage.quota.apiKey": "مفتاح API، الدفع حسب الاستخدام",
  "teamPage.backups.automatic": "نماذج احتياطية، تبديل تلقائي",
  "teamPage.backups.asks": "نماذج احتياطية، بعد السؤال",
  "teamPage.backups.none": "لا توجد نماذج احتياطية",
} as const satisfies PartialTranslation<typeof source>;
