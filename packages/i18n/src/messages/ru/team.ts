import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/team";

export const messages = {
  "team.rail": "Команда",
  "team.page.title": "Команда",
  "team.page.label": "Команда: модель и квота каждого агента",
  "team.page.empty": "На этом сервере пока нет агентов.",
  "team.summary.label": "Сводка по команде",
  "team.summary.members": "Участники",
  "team.summary.working": "Работают",
  "team.summary.onBackup": "На резервной модели",
  "team.summary.limited": "На лимите",
  "team.summary.lowQuota": "Осталось меньше 10%",
  "team.state.working": "Работает",
  "team.state.idle": "Свободен",
  "team.state.limited": "Лимит использования",
  "team.state.limitedUntil": "Лимит использования до {time}",
  "team.state.onBackup": "На резервной модели",
  "team.model.returnsTo": "Вернётся к {model}, когда её квота обновится",
  "team.model.next": "Следующий ход: {model}",
  "team.quota.apiKey": "Ключ API, оплата за использование",
  "team.backups.automatic": "Резервные модели, переключение автоматически",
  "team.backups.asks": "Резервные модели, после вопроса",
  "team.backups.none": "Нет резервных моделей",
} as const satisfies PartialTranslation<typeof source>;
