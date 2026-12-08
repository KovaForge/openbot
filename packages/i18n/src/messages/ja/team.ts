import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "チーム",
  "team.page.title": "チーム",
  "team.page.label": "チーム: 各エージェントのモデルとクォータ",
  "team.page.empty": "このサーバーにはまだエージェントがいません。",
  "team.summary.label": "チームの概要",
  "team.summary.members": "メンバー",
  "team.summary.working": "作業中",
  "team.summary.onBackup": "予備モデル使用中",
  "team.summary.limited": "上限到達",
  "team.summary.lowQuota": "残り 10% 未満",
  "team.state.working": "作業中",
  "team.state.idle": "待機中",
  "team.state.limited": "使用上限",
  "team.state.limitedUntil": "{time} まで使用上限",
  "team.state.onBackup": "予備モデル使用中",
  "team.model.returnsTo": "クォータがリセットされると {model} に戻ります",
  "team.model.next": "次のターン: {model}",
  "team.quota.apiKey": "API キー、従量課金",
  "team.backups.automatic": "予備モデル、自動で切り替え",
  "team.backups.asks": "予備モデル、確認後に切り替え",
  "team.backups.none": "予備モデルなし",
} as const satisfies PartialTranslation<typeof source>;
