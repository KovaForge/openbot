import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "ทีม",
  "teamPage.page.title": "ทีม",
  "teamPage.page.label": "ทีม: โมเดลและโควตาของเอเจนต์แต่ละตัว",
  "teamPage.page.empty": "เซิร์ฟเวอร์นี้ยังไม่มีเอเจนต์",
  "teamPage.summary.label": "สรุปทีม",
  "teamPage.summary.members": "สมาชิก",
  "teamPage.summary.working": "กำลังทำงาน",
  "teamPage.summary.onBackup": "ใช้โมเดลสำรอง",
  "teamPage.summary.limited": "ถึงขีดจำกัด",
  "teamPage.summary.lowQuota": "เหลือไม่ถึง 10%",
  "teamPage.state.working": "กำลังทำงาน",
  "teamPage.state.idle": "ว่าง",
  "teamPage.state.limited": "ขีดจำกัดการใช้งาน",
  "teamPage.state.limitedUntil": "ขีดจำกัดการใช้งานถึง {time}",
  "teamPage.state.onBackup": "ใช้โมเดลสำรอง",
  "teamPage.model.returnsTo": "จะกลับไปใช้ {model} เมื่อโควตารีเซ็ต",
  "teamPage.model.next": "รอบถัดไป: {model}",
  "teamPage.quota.apiKey": "คีย์ API จ่ายตามการใช้งาน",
  "teamPage.backups.automatic": "โมเดลสำรอง สลับอัตโนมัติ",
  "teamPage.backups.asks": "โมเดลสำรอง สลับหลังถาม",
  "teamPage.backups.none": "ไม่มีโมเดลสำรอง",
} as const satisfies PartialTranslation<typeof source>;
