import type { SessionSecrets } from "@t3tools/provider-core/server/sessionTranscript";

import { toolOutputRule, withoutToolInputSecrets } from "../mcp/toolInputSecrets.ts";
import { WITHHELD, withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";

export const sessionSecrets: SessionSecrets = {
  withheld: WITHHELD,
  toolInput: withoutToolInputSecrets,
  toolOutput: toolOutputRule,
  text: withoutWebhookUrlToken,
};
