import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/approvals";

export const messages = {} as const satisfies PartialTranslation<typeof source>;
