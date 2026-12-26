import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/teamPage";

export const messages = {
  "teamPage.rail": "Команда",
  "teamPage.page.title": "Команда",
  "teamPage.page.label": "Команда: модель и квота каждого агента",
  "teamPage.page.empty": "На этом сервере пока нет агентов.",
  "teamPage.summary.label": "Сводка по команде",
  "teamPage.summary.members": "Участники",
  "teamPage.summary.working": "Работают",
  "teamPage.summary.onBackup": "На резервной модели",
  "teamPage.summary.limited": "На лимите",
  "teamPage.summary.lowQuota": "Осталось меньше 10%",
  "teamPage.state.working": "Работает",
  "teamPage.state.idle": "Свободен",
  "teamPage.state.limited": "Лимит использования",
  "teamPage.state.limitedUntil": "Лимит использования до {time}",
  "teamPage.state.onBackup": "На резервной модели",
  "teamPage.model.returnsTo": "Вернётся к {model}, когда её квота обновится",
  "teamPage.model.next": "Следующий ход: {model}",
  "teamPage.quota.apiKey": "Ключ API, оплата за использование",
  "teamPage.backups.automatic": "Резервные модели, переключение автоматически",
  "teamPage.backups.asks": "Резервные модели, после вопроса",
  "teamPage.backups.none": "Нет резервных моделей",
} as const satisfies PartialTranslation<typeof source>;
