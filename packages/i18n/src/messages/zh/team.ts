import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "团队",
  "team.page.title": "团队",
  "team.page.label": "团队：每个智能体的模型和配额",
  "team.page.empty": "此服务器还没有智能体。",
  "team.summary.label": "团队概览",
  "team.summary.members": "成员",
  "team.summary.working": "工作中",
  "team.summary.onBackup": "使用备用模型",
  "team.summary.limited": "已达上限",
  "team.summary.lowQuota": "剩余不足 10%",
  "team.state.working": "工作中",
  "team.state.idle": "空闲",
  "team.state.limited": "使用上限",
  "team.state.limitedUntil": "使用上限，直到 {time}",
  "team.state.onBackup": "使用备用模型",
  "team.model.returnsTo": "配额重置后将切回 {model}",
  "team.model.next": "下一轮：{model}",
  "team.quota.apiKey": "API 密钥，按用量付费",
  "team.backups.automatic": "备用模型，自动切换",
  "team.backups.asks": "备用模型，询问后切换",
  "team.backups.none": "没有备用模型",
} as const satisfies PartialTranslation<typeof source>;
