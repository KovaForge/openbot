import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "ทีม",
  "team.page.title": "ทีม",
  "team.page.label": "ทีม: โมเดลและโควตาของเอเจนต์แต่ละตัว",
  "team.page.empty": "เซิร์ฟเวอร์นี้ยังไม่มีเอเจนต์",
  "team.summary.label": "สรุปทีม",
  "team.summary.members": "สมาชิก",
  "team.summary.working": "กำลังทำงาน",
  "team.summary.onBackup": "ใช้โมเดลสำรอง",
  "team.summary.limited": "ถึงขีดจำกัด",
  "team.summary.lowQuota": "เหลือไม่ถึง 10%",
  "team.state.working": "กำลังทำงาน",
  "team.state.idle": "ว่าง",
  "team.state.limited": "ขีดจำกัดการใช้งาน",
  "team.state.limitedUntil": "ขีดจำกัดการใช้งานถึง {time}",
  "team.state.onBackup": "ใช้โมเดลสำรอง",
  "team.model.returnsTo": "จะกลับไปใช้ {model} เมื่อโควตารีเซ็ต",
  "team.model.next": "รอบถัดไป: {model}",
  "team.quota.apiKey": "คีย์ API จ่ายตามการใช้งาน",
  "team.backups.automatic": "โมเดลสำรอง สลับอัตโนมัติ",
  "team.backups.asks": "โมเดลสำรอง สลับหลังถาม",
  "team.backups.none": "ไม่มีโมเดลสำรอง",
} as const satisfies PartialTranslation<typeof source>;
