import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "الفريق",
  "team.page.title": "الفريق",
  "team.page.label": "الفريق: نموذج كل وكيل وحصته",
  "team.page.empty": "لا يوجد وكلاء على هذا الخادم بعد.",
  "team.summary.label": "ملخص الفريق",
  "team.summary.members": "الأعضاء",
  "team.summary.working": "يعملون",
  "team.summary.onBackup": "على نموذج احتياطي",
  "team.summary.limited": "عند الحد",
  "team.summary.lowQuota": "أقل من 10% متبقٍّ",
  "team.state.working": "يعمل",
  "team.state.idle": "خامل",
  "team.state.limited": "حد الاستخدام",
  "team.state.limitedUntil": "حد الاستخدام حتى {time}",
  "team.state.onBackup": "على نموذج احتياطي",
  "team.model.returnsTo": "سيعود إلى {model} عند إعادة تعيين حصته",
  "team.model.next": "الدور التالي: {model}",
  "team.quota.apiKey": "مفتاح API، الدفع حسب الاستخدام",
  "team.backups.automatic": "نماذج احتياطية، تبديل تلقائي",
  "team.backups.asks": "نماذج احتياطية، بعد السؤال",
  "team.backups.none": "لا توجد نماذج احتياطية",
} as const satisfies PartialTranslation<typeof source>;
