import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "팀",
  "teamPage.page.title": "팀",
  "teamPage.page.label": "팀: 각 에이전트의 모델과 할당량",
  "teamPage.page.empty": "이 서버에는 아직 에이전트가 없습니다.",
  "teamPage.summary.label": "팀 요약",
  "teamPage.summary.members": "멤버",
  "teamPage.summary.working": "작업 중",
  "teamPage.summary.onBackup": "예비 모델 사용 중",
  "teamPage.summary.limited": "한도 도달",
  "teamPage.summary.lowQuota": "10% 미만 남음",
  "teamPage.state.working": "작업 중",
  "teamPage.state.idle": "대기 중",
  "teamPage.state.limited": "사용 한도",
  "teamPage.state.limitedUntil": "{time}까지 사용 한도",
  "teamPage.state.onBackup": "예비 모델 사용 중",
  "teamPage.model.returnsTo": "할당량이 초기화되면 {model}(으)로 돌아갑니다",
  "teamPage.model.next": "다음 턴: {model}",
  "teamPage.quota.apiKey": "API 키, 사용량 기반 결제",
  "teamPage.backups.automatic": "예비 모델, 자동 전환",
  "teamPage.backups.asks": "예비 모델, 확인 후 전환",
  "teamPage.backups.none": "예비 모델 없음",
} as const satisfies PartialTranslation<typeof source>;
