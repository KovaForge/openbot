import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "팀",
  "team.page.title": "팀",
  "team.page.label": "팀: 각 에이전트의 모델과 할당량",
  "team.page.empty": "이 서버에는 아직 에이전트가 없습니다.",
  "team.summary.label": "팀 요약",
  "team.summary.members": "멤버",
  "team.summary.working": "작업 중",
  "team.summary.onBackup": "예비 모델 사용 중",
  "team.summary.limited": "한도 도달",
  "team.summary.lowQuota": "10% 미만 남음",
  "team.state.working": "작업 중",
  "team.state.idle": "대기 중",
  "team.state.limited": "사용 한도",
  "team.state.limitedUntil": "{time}까지 사용 한도",
  "team.state.onBackup": "예비 모델 사용 중",
  "team.model.returnsTo": "할당량이 초기화되면 {model}(으)로 돌아갑니다",
  "team.model.next": "다음 턴: {model}",
  "team.quota.apiKey": "API 키, 사용량 기반 결제",
  "team.backups.automatic": "예비 모델, 자동 전환",
  "team.backups.asks": "예비 모델, 확인 후 전환",
  "team.backups.none": "예비 모델 없음",
} as const satisfies PartialTranslation<typeof source>;
