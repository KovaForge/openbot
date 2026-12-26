import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "チーム",
  "teamPage.page.title": "チーム",
  "teamPage.page.label": "チーム: 各エージェントのモデルとクォータ",
  "teamPage.page.empty": "このサーバーにはまだエージェントがいません。",
  "teamPage.summary.label": "チームの概要",
  "teamPage.summary.members": "メンバー",
  "teamPage.summary.working": "作業中",
  "teamPage.summary.onBackup": "予備モデル使用中",
  "teamPage.summary.limited": "上限到達",
  "teamPage.summary.lowQuota": "残り 10% 未満",
  "teamPage.state.working": "作業中",
  "teamPage.state.idle": "待機中",
  "teamPage.state.limited": "使用上限",
  "teamPage.state.limitedUntil": "{time} まで使用上限",
  "teamPage.state.onBackup": "予備モデル使用中",
  "teamPage.model.returnsTo": "クォータがリセットされると {model} に戻ります",
  "teamPage.model.next": "次のターン: {model}",
  "teamPage.quota.apiKey": "API キー、従量課金",
  "teamPage.backups.automatic": "予備モデル、自動で切り替え",
  "teamPage.backups.asks": "予備モデル、確認後に切り替え",
  "teamPage.backups.none": "予備モデルなし",
} as const satisfies PartialTranslation<typeof source>;
