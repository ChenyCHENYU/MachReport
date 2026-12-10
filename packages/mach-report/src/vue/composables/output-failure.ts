type Recovery = "reload" | "retry";
type Disposition = Recovery | "details";

interface Failure {
  name?: unknown;
  code?: unknown;
  message?: unknown;
  status?: unknown;
  statusCode?: unknown;
  response?: unknown;
  cause?: unknown;
  diagnostic?: unknown;
}

const MODULE_CODE = "output-module-load";
const MODULE_MESSAGE = /^(?:(?:failed to fetch|error loading) dynamically imported module(?:\s*:\s*\S.*)?$|importing a module script failed\.?$|loading (?:css )?chunk [\w.-]+ failed\.|unable to preload css for \S)/i;
const BROWSER_FETCH_MESSAGE = /^(?:failed to fetch|fetch failed|load failed|networkerror when attempting to fetch resource\.?)$/i;
const TERMINAL_CODES = new Set([
  "abort", "cancelled", "ABORT_ERR", "ERR_CANCELED", "closed", "config", "input", "param", "params", "validate", "budget", "capacity", "timeout",
  "output-fidelity", "asset-budget", "image-budget-exceeded", "invalid-image-data"
]);
const TRANSIENT_CODES = new Set([
  "queue-full", "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "EAI_AGAIN", "ENETDOWN", "ENETUNREACH", "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET", "ERR_INTERNET_DISCONNECTED"
]);
const TRANSIENT_STATUS = new Set([408, 429, 502, 503, 504]);
const moduleLoadFailures = new WeakSet<Failure>();

function asFailure(value: unknown): Failure | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Failure : undefined;
}

function browserFetchFailure(failure: Failure): boolean {
  return (failure.name === "TypeError" || failure.name === "NetworkError") && typeof failure.message === "string" && BROWSER_FETCH_MESSAGE.test(failure.message);
}

/** Use only at an import boundary. Safari may describe this rejection like an ordinary fetch. */
export function markOutputModuleLoadFailure(cause: unknown): unknown {
  try {
    const failure = asFailure(cause);
    if (failure && typeof failure.code !== "string" && browserFetchFailure(failure)) moduleLoadFailures.add(failure);
  } catch { /* Preserve the thrown value even if its properties cannot be inspected. */ }
  return cause;
}

export function rethrowOutputModuleLoadFailure(cause: unknown): never {
  throw markOutputModuleLoadFailure(cause);
}

function httpStatus(failure: Failure): number | undefined {
  for (const status of [asFailure(failure.response)?.status, failure.status, failure.statusCode]) {
    if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599) return status;
  }
  // The built-in font loader and request adapter currently report HTTP in these exact forms.
  const { message, name } = failure;
  if (typeof message !== "string") return undefined;
  const status = /^字体请求返回 HTTP ([45]\d{2})$/.exec(message)?.[1]
    ?? (name === "PlanLoadError" ? /^HTTP ([45]\d{2}) \S/.exec(message)?.[1] : undefined);
  if (status) return Number(status);
}

function structuredDisposition(failure: Failure): Disposition | undefined {
  const { name } = failure, code = typeof failure.code === "string" ? failure.code : "";
  const diagnosticCode = asFailure(failure.diagnostic)?.code;
  if (name === "AbortError" || name === "OutputFidelityError" || TERMINAL_CODES.has(code) || typeof diagnosticCode === "string" && TERMINAL_CODES.has(diagnosticCode)) return "details";
  if (code === MODULE_CODE || code === "CSS_CHUNK_LOAD_FAILED" || name === "ChunkLoadError" || moduleLoadFailures.has(failure)) return "reload";
  const status = httpStatus(failure);
  if (status !== undefined) return TRANSIENT_STATUS.has(status) ? "retry" : "details";
  if (TRANSIENT_CODES.has(code) || name === "TimeoutError") return "retry";
}

function messageDisposition(failure: Failure, online: boolean | undefined): Recovery | undefined {
  const { message, name, code } = failure;
  if (typeof message === "string" && MODULE_MESSAGE.test(message)) return "reload";
  // Online fetch errors share their messages with CORS and URL/configuration failures.
  if (online === false && (code === "ERR_NETWORK" || name === "NetworkError" || browserFetchFailure(failure))) return "retry";
}

/** Prefer structured failures from adapters and workers over browser message fallbacks. */
export function classifyOutputFailure(cause: unknown, online = globalThis.navigator?.onLine): Recovery | undefined {
  try {
    const chain: Failure[] = [];
    let failure = asFailure(cause);
    while (failure && chain.length < 8 && !chain.includes(failure)) {
      const disposition = structuredDisposition(failure);
      if (disposition) return disposition === "details" ? undefined : disposition;
      chain.push(failure);
      failure = asFailure(failure.cause);
    }
    for (const item of chain) {
      const disposition = messageDisposition(item, online);
      if (disposition) return disposition;
    }
  } catch { /* An unusual thrown object cannot interfere with reporting the original failure. */ }
}
