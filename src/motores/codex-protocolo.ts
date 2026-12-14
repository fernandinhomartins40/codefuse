// Recorte do protocolo do `codex app-server` 0.166.0 (JSON-RPC por stdio, uma mensagem JSON por linha, sem o campo "jsonrpc").
// Copiado de `codex app-server generate-ts` só com os tipos e campos que o motor usa.

export interface InitializeParams {
  clientInfo: { name: string; title: string | null; version: string };
  capabilities: null;
}

export type AskForApproval = "untrusted" | "on-request" | "never";
export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export interface ThreadStartParams {
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxMode | null;
  model?: string | null;
}

export interface ThreadResumeParams extends ThreadStartParams {
  threadId: string;
}

/** Resposta de thread/start e de thread/resume (só o que usamos). */
export interface ThreadStartResponse {
  thread: { id: string; path: string | null };
}

export interface UserInputText {
  type: "text";
  text: string;
  text_elements: [];
}

export interface TurnStartParams {
  threadId: string;
  input: UserInputText[];
  model?: string | null;
  effort?: string | null;
}

export interface TurnInterruptParams {
  threadId: string;
  turnId: string;
}

export type CodexErrorInfo =
  | "usageLimitExceeded"
  | "rateLimitExceeded"
  | "unauthorized"
  | { httpConnectionFailed: { httpStatusCode: number | null } }
  | { responseStreamDisconnected: { httpStatusCode: number | null } }
  | string
  | { [chave: string]: unknown };

export interface TurnError {
  message: string;
  codexErrorInfo: CodexErrorInfo | null;
  additionalDetails: string | null;
}

export type TurnStatus = "completed" | "interrupted" | "failed" | "inProgress";

export interface Turn {
  id: string;
  status: TurnStatus;
  error: TurnError | null;
}

export interface TurnStartResponse {
  turn: Turn;
}

export interface FileUpdateChange {
  path: string;
  kind: unknown;
  diff: string;
}

export type ThreadItem =
  | { type: "agentMessage"; id: string; text: string }
  | { type: "commandExecution"; id: string; command: string; cwd: string }
  | { type: "fileChange"; id: string; changes: FileUpdateChange[] }
  | { type: "mcpToolCall"; id: string; server: string; tool: string; arguments: unknown }
  | { type: "webSearch"; id: string; query?: string }
  | { type: string; id: string };

/** item/started e item/completed */
export interface ItemNotification {
  item: ThreadItem;
  threadId: string;
  turnId: string;
}

export interface ErrorNotification {
  error: TurnError;
  willRetry: boolean;
  threadId: string;
  turnId: string;
}

export interface TurnCompletedNotification {
  threadId: string;
  turn: Turn;
}

export interface RateLimitWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null; // epoch em segundos
}

export interface RateLimitSnapshot {
  limitId: string | null;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
}

/** notificação account/rateLimits/updated */
export interface AccountRateLimitsUpdatedNotification {
  rateLimits: RateLimitSnapshot;
}

export interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number; // inclui cachedInputTokens
  cachedInputTokens: number;
  outputTokens: number;
}

/** notificação thread/tokenUsage/updated: total = conversa inteira até aqui, last = último pedido ao modelo */
export interface ThreadTokenUsageUpdatedNotification {
  threadId: string;
  turnId: string;
  tokenUsage: { total: TokenUsageBreakdown; last: TokenUsageBreakdown };
}

/** resposta de account/rateLimits/read */
export interface GetAccountRateLimitsResponse {
  rateLimits: RateLimitSnapshot;
}

/** resposta de account/read */
export interface GetAccountResponse {
  account: { type: string; email?: string; planType?: string } | null; // email e planType só na conta ChatGPT
  requiresOpenaiAuth: boolean;
}

/** pedido do servidor item/commandExecution/requestApproval */
export interface CommandExecutionRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  command?: string | null;
  cwd?: string | null;
  reason?: string | null;
}

/** pedido do servidor item/fileChange/requestApproval */
export interface FileChangeRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  reason?: string | null;
  grantRoot?: string | null;
}

/** decision das respostas de aprovação de comando e de arquivo */
export type ApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";
