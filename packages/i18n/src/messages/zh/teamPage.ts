import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "团队",
  "teamPage.page.title": "团队",
  "teamPage.page.label": "团队：每个智能体的模型和配额",
  "teamPage.page.empty": "此服务器还没有智能体。",
  "teamPage.summary.label": "团队概览",
  "teamPage.summary.members": "成员",
  "teamPage.summary.working": "工作中",
  "teamPage.summary.onBackup": "使用备用模型",
  "teamPage.summary.limited": "已达上限",
  "teamPage.summary.lowQuota": "剩余不足 10%",
  "teamPage.state.working": "工作中",
  "teamPage.state.idle": "空闲",
  "teamPage.state.limited": "使用上限",
  "teamPage.state.limitedUntil": "使用上限，直到 {time}",
  "teamPage.state.onBackup": "使用备用模型",
  "teamPage.model.returnsTo": "配额重置后将切回 {model}",
  "teamPage.model.next": "下一轮：{model}",
  "teamPage.quota.apiKey": "API 密钥，按用量付费",
  "teamPage.backups.automatic": "备用模型，自动切换",
  "teamPage.backups.asks": "备用模型，询问后切换",
  "teamPage.backups.none": "没有备用模型",
} as const satisfies PartialTranslation<typeof source>;
