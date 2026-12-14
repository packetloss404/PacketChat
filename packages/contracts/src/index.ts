import { z } from "zod";

export const providerIdSchema = z.enum([
  "openai-compatible",
  "openai",
  "azure-openai",
  "anthropic",
  "google",
  "xai",
  "sugar",
  "opencode-go",
  "ollama-cloud",
  "cline-pass",
  "perplexity",
  "minimax"
]);

export type ProviderId = z.infer<typeof providerIdSchema>;

export const contentPartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() })
]);

export type ContentPart = z.infer<typeof contentPartSchema>;

export const normalizedMessageSchema = z.object({
  role: z.enum(["system", "developer", "user", "assistant", "tool"]),
  content: z.array(contentPartSchema),
  toolCallId: z.string().optional(),
  name: z.string().optional()
});

export type NormalizedMessage = z.infer<typeof normalizedMessageSchema>;

export const normalizedChatRequestSchema = z.object({
  provider: providerIdSchema,
  model: z.string().min(1),
  messages: z.array(normalizedMessageSchema),
  stream: z.boolean().default(true),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  providerHints: z.record(z.string(), z.unknown()).optional()
});

export type NormalizedChatRequest = z.infer<typeof normalizedChatRequestSchema>;

/**
 * App-level control fields accepted by `POST /api/chat` alongside a normalized
 * model request. They are kept out of `normalizedChatRequestSchema` so the
 * provider adapters only ever see the provider-facing shape.
 */
/**
 * Matches the 8-4-4-4-12 hex form Postgres accepts for a `uuid` column. Ids that
 * reach a query without this check make Postgres raise `22P02`, which surfaces
 * as an unhandled 500 instead of a 400/404.
 */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/** Any 8-4-4-4-12 hex id (not limited to RFC variant bits, unlike `z.uuid()`). */
const idSchema = z.guid();

export const chatRequestControlsSchema = z.object({
  conversationId: idSchema.nullable().optional(),
  parentMessageId: idSchema.nullable().optional(),
  editMessageId: idSchema.optional(),
  regenerate: z.boolean().optional(),
  /** Project whose instructions are injected for this turn and, for a new chat, which owns it. */
  projectId: idSchema.nullable().optional(),
  /** Chat-scoped attachment ids whose extracted text is injected for this turn. */
  attachmentIds: z.array(idSchema).max(20).optional()
});

export type ChatRequestControls = z.infer<typeof chatRequestControlsSchema>;

export type StreamEvent =
  | { type: "message_start"; responseId: string; messageId?: string }
  | { type: "text_delta"; text: string }
  | { type: "message_end"; finishReason: string; usage?: NormalizedUsage; messageId?: string }
  | { type: "error"; error: NormalizedProviderError };

/** First SSE event of a chat response, naming the persisted tree nodes. */
export type ConversationStreamEvent = {
  type: "conversation";
  conversationId: string;
  runId: string;
  userMessageId: string;
  assistantMessageId: string;
  parentMessageId: string | null;
};

/** Terminal SSE event emitted after the assistant message is persisted. */
export type ConversationUpdatedStreamEvent = {
  type: "conversation_updated";
  conversationId: string;
  activeLeafMessageId: string | null;
  assistantMessageId: string | null;
};

export type ChatStreamEvent = StreamEvent | ConversationStreamEvent | ConversationUpdatedStreamEvent;

export * from "./chat-tree";
export * from "./packet-agent";
export * from "./share";

export type NormalizedUsage = {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  searchQueries?: number;
};

export type NormalizedProviderError = {
  code: string;
  message: string;
  retryable: boolean;
  status?: number;
};
