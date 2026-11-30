import { paginateTemplate, paginateTemplateAsync, type DatasetRows, type PaginateOptions, type PaginateResult, type ReportParamDef, type ReportTemplate } from "../layout/paginate";
import { RENDER_PLAN_SCHEMA_VERSION, type RenderPlan } from "../schema/render-plan";
import { validateRenderPlan } from "../schema/validate";
import { getReportParamDefs } from "./report-params";
import { ReportTemplateError, validateReportTemplate } from "./template-registry";
import { templateRequiresRecalculation } from "../layout/template-calculations";
import { assertReportParams } from "./param-validation";
import { registerOwnedReportEditSession } from "../editing/session";
import { reflowReportTemplateResult } from "../editing/session-pagination";
import type { ReportEditSessionPart } from "../editing/session-data";
import { captureOwnedValue } from "../editing/session-snapshot";
import { createReportTaskReporter, type ReportTaskMonitoring } from "./task-events";
import type { ReportProvider, ReportQueryResult } from "./provider";
import { hasValidDataExplanation } from "./data-explanation";
import { iterateDatasetValidation, type DatasetContract, type DatasetValidationOptions } from "../schema/dataset";
import { templateValidationDatasets } from "./template-tree-data";
import { reportOccurrenceScope, reportSourceScope } from "./report-identity";
import { scopePlanComponents } from "./source-scope";
import { accountSourcePagination, createSourcePaginationBudget, sourcePagination, sourcePaginationError, type SourcePaginationBudget, type SourcePaginationLimits } from "./source-pagination-budget";
import { createReflowPartCache } from "./reflow-cache";
import { drainCooperatively } from "../processing/cooperative";
import { prepareOwnedLists, registerListPreparation } from "../layout/list-preparation";
import { notifyOwnedSource } from "./owned-inspection";

/** 取数与排版共同使用的请求上下文；取消只影响本次调用。 */
export interface ReportLoadContext {
  reportId: string;
  params: Record<string, string>;
  signal?: AbortSignal;
}

export interface ReportFetchInput extends ReportTaskMonitoring {
  reportIds: string[];
  params: Record<string, string>;
  signal?: AbortSignal;
  /** 本次分页与计划告警；未提供时使用数据源配置的告警通道。 */
  onWarning?: (message: string) => void;
  /** Index scopes diagnostics when reports share datasets or a report ID is repeated. */
  onQueryResult?: (reportId: string, result: ReportQueryResult, reportIndex?: number) => void;
  /** Effective parameters after resolving template defaults, keyed by occurrence. */
  onQueryParams?: (reportIndex: number, params: Readonly<Record<string, string>>) => void;
  /** Replay accepted parameters per occurrence, including reports that share an ID. */
  reportParams?: readonly (Readonly<Record<string, string>> | undefined)[];
}

/** 保持 Promise<RenderPlan> 契约；元数据为可选，旧业务 fetcher 无需改造。 */
export interface ReportFetcher {
  (input: ReportFetchInput): Promise<RenderPlan>;
  getParamDefs?: (reportIds: string[]) => ReportParamDef[];
}

export interface ReportSource extends ReportFetcher {
  getParamDefs(reportIds: string[]): ReportParamDef[];
}

export type ReportTemplateLoader = (context: ReportLoadContext) => ReportTemplate | Promise<ReportTemplate>;

export interface ReportDefinition {
  /** Explicitly shared editable data identity. Omit to isolate each report occurrence. */
  sourceScope?: string;
  /** 静态模板或宿主提供的异步模板加载器；动态模板默认每次重新读取，不缓存版本。 */
  template: ReportTemplate | ReportTemplateLoader;
  /** 静态数据；load 存在时优先使用 load 的结果。 */
  datasets?: DatasetRows;
  load?: (context: ReportLoadContext) => DatasetRows | Promise<DatasetRows>;
  /** 可选统一适配器；load 存在时仍优先 load，兼容已有定义。 */
  provider?: ReportProvider;
  /** 可选业务数据契约；声明的数据集缺失或字段不合法时，在分页前给出结构化错误。 */
  dataSchema?: Record<string, DatasetContract>;
  dataValidation?: Pick<DatasetValidationOptions, "maxRows" | "maxCells" | "maxIssues">;
  /** 覆盖模板参数定义；动态模板应在此声明查询面板元数据，避免查询前先请求模板。 */
  params?: ReportParamDef[];
  pagination?: PaginateOptions;
}

export type ReportRegistry = Record<string, ReportDefinition>;

export interface ReportDefinitionOptions<TData> extends Omit<ReportDefinition, "load" | "datasets"> {
  load: (context: ReportLoadContext) => TData | Promise<TData>;
  mapData: (data: TData, context: ReportLoadContext) => DatasetRows;
}

/** 类型推导业务接口的响应，包内完成字段映射后交给同一分页流程。 */
export function defineReport<TData>(definition: ReportDefinitionOptions<TData>): ReportDefinition;
export function defineReport(definition: ReportDefinition): ReportDefinition;
export function defineReport<TData>(definition: ReportDefinition | ReportDefinitionOptions<TData>): ReportDefinition {
  if (!("mapData" in definition)) return definition;
  const { load, mapData, ...rest } = definition;
  return { ...rest, load: async (context) => {
    const data = await load(context);
    checkAbort(context.signal);
    try {
      return mapData(data, context);
    } catch (error) {
      throw new ReportSourceError("validate", `报表 ${context.reportId} 数据映射失败`, error);
    }
  } };
}

export class ReportSourceError extends Error {
  readonly code: "config" | "fetch" | "validate";
  readonly cause?: unknown;

  constructor(code: ReportSourceError["code"], message: string, cause?: unknown) {
    super(message);
    this.name = "ReportSourceError";
    this.code = code;
    this.cause = cause;
  }
}

function abortError(signal: AbortSignal): Error {
  const error = new Error("报表加载已取消");
  error.name = "AbortError";
  Object.defineProperty(error, "cause", { value: signal.reason });
  return error;
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

/** 未消费 signal 的业务 loader 也不会在取消后继续排版或保持调用挂起。 */
function cancellable<T>(value: T | Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return Promise.resolve(value);
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => { cleanup(); reject(abortError(signal)); };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    Promise.resolve(value).then(
      (result) => { cleanup(); resolve(result); },
      (error) => { cleanup(); reject(error); }
    );
  });
}

function validateDatasets(value: unknown, reportId: string): asserts value is DatasetRows {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ReportSourceError("validate", `报表 ${reportId} 的数据集应为对象`);
  }
  for (const [name, rows] of Object.entries(value)) {
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
      throw new ReportSourceError("validate", `报表 ${reportId} 的数据集 ${name} 应为对象数组`);
    }
  }
}

async function loadTemplate(loader: ReportTemplateLoader, context: ReportLoadContext, warnings: string[]): Promise<ReportTemplate> {
  const { reportId, signal } = context;
  try {
    const template = await cancellable(loader(context), signal);
    checkAbort(signal);
    const validation = validateReportTemplate(template);
    if (!validation.ok) {
      throw new ReportSourceError("validate", `报表 ${reportId} 模板校验失败：${validation.errors.slice(0, 3).map((error) => `${error.path}: ${error.message}`).join("; ")}`);
    }
    warnings.push(...validation.warnings.map((warning) => `${reportId}: ${warning.path}: ${warning.message}`));
    return template;
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    if (error instanceof ReportSourceError) throw error;
    if (error instanceof ReportTemplateError) throw new ReportSourceError("validate", `报表 ${reportId} 模板校验失败：${error.message}`, error);
    throw new ReportSourceError("fetch", `报表 ${reportId} 模板加载失败：${error instanceof Error ? error.message : String(error)}`, error);
  }
}

async function loadDatasets(definition: ReportDefinition, context: ReportLoadContext, reportId: string, onResult?: ReportFetchInput["onQueryResult"]): Promise<DatasetRows> {
  const signal = context.signal;
  let data: DatasetRows;
  try {
    if (definition.load) data = await cancellable(definition.load(context), signal);
    else if (definition.provider) {
      const result = await cancellable(definition.provider.query(context), signal);
      checkAbort(signal);
      validateProviderResult(result, reportId);
      data = result.datasets;
      onResult?.(reportId, result);
    } else data = definition.datasets ?? {};
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    if (error instanceof ReportSourceError) throw error;
    throw new ReportSourceError("fetch", `报表 ${reportId} 取数失败：${error instanceof Error ? error.message : String(error)}`, error);
  }
  checkAbort(signal);
  return data;
}

function validateProviderResult(result: ReportQueryResult, reportId: string): void {
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new ReportSourceError("validate", `报表 ${reportId} Provider 应返回 datasets 结果对象`);
  for (const key of ["revision", "sourceToken"] as const) {
    if (result[key] !== undefined && typeof result[key] !== "string") throw new ReportSourceError("validate", `报表 ${reportId} Provider ${key} 应为字符串`);
  }
  if (result.diagnostics !== undefined && (!Array.isArray(result.diagnostics) || result.diagnostics.some((entry) => !entry || typeof entry.code !== "string" || typeof entry.message !== "string" || !["info", "warning", "error"].includes(entry.severity)))) {
    throw new ReportSourceError("validate", `报表 ${reportId} Provider diagnostics 不符合结构化诊断契约`);
  }
  if (result.diagnostics?.some(entry => !hasValidDataExplanation(entry))) {
    throw new ReportSourceError("validate", `报表 ${reportId} Provider 数据说明缺少有效的字段身份或值状态`);
  }
}

function* validateDataContract(definition: ReportDefinition, data: DatasetRows, reportId: string, template: ReportTemplate, signal?: AbortSignal, checkpoints = true): Generator<void, void> {
  try { data = templateValidationDatasets(template, data, { maxRows: definition.dataValidation?.maxRows, signal }); }
  catch (error) { throw new ReportSourceError("validate", `报表 ${reportId} 树形数据无效：${error instanceof Error ? error.message : String(error)}`, error); }
  for (const [name, contract] of Object.entries(definition.dataSchema ?? {})) {
    const input = Object.prototype.hasOwnProperty.call(data, name) ? data[name] : undefined;
    const options = { ...definition.dataValidation, path: `$.datasets.${name}` };
    try {
      const validation = yield* iterateDatasetValidation(input, contract, options, checkpoints);
      if (!validation.ok) throw new ReportSourceError("validate", `报表 ${reportId} 数据集 ${name} 不符合字段契约：${validation.issues[0]?.message}`, { issues: validation.issues });
    } catch (error) {
      checkAbort(signal); if (error instanceof ReportSourceError) throw error;
      throw new ReportSourceError("config", `报表 ${reportId} 数据集 ${name} 字段契约配置无效`, error);
    }
  }
}

interface SourcePreparation { part: ReportEditSessionPart; owned: boolean; release(): void }
interface CapturedSource { part: ReportEditSessionPart; validation: Pick<ReportDefinition, "dataSchema" | "dataValidation"> }
function prepareSourceLayout(part: ReportEditSessionPart, definition: ReportDefinition, reportId: string, options: object, signal?: AbortSignal): SourcePreparation | Promise<SourcePreparation> {
  let work: Generator<void, CapturedSource>;
  try { work = captureOwnedValue({ part, validation: { dataSchema: definition.dataSchema, dataValidation: definition.dataValidation } }); }
  catch {
    checkAbort(signal);
    // No await here: contract checks and the following synchronous layout must
    // observe the same exotic host data, including across queued microtasks.
    for (const _checkpoint of validateDataContract(definition, part.datasets, reportId, part.template, signal, false)) { /* synchronous compatibility path */ }
    notifyOwnedSource(options, reportId, part.datasets, part.template);
    return { part, owned: false, release: () => {} };
  }
  return prepareOwnedSourceLayout(work, definition, reportId, options, signal);
}
async function prepareOwnedSourceLayout(work: Generator<void, CapturedSource>, definition: ReportDefinition, reportId: string, options: object, signal?: AbortSignal): Promise<SourcePreparation> {
  const { part, validation } = await drainCooperatively(work, signal);
  await drainCooperatively(validateDataContract({ ...definition, ...validation }, part.datasets, reportId, part.template, signal), signal);
  const release = registerListPreparation(part.datasets);
  try {
    try { await prepareOwnedLists(part.template, part.datasets, { ...definition.pagination, signal: signal ?? definition.pagination?.signal }); }
    catch (error) { checkAbort(signal); throw new ReportSourceError("validate", `报表 ${reportId} 排版失败：${error instanceof Error ? error.message : String(error)}`, error); }
    notifyOwnedSource(options, reportId, part.datasets, part.template);
    return { part, owned: true, release };
  } catch (error) { release(); throw error; }
}

async function paginateReport(input: ReportEditSessionPart, owned: boolean, definition: ReportDefinition, reportId: string, budget: SourcePaginationBudget, signal?: AbortSignal): Promise<PaginateResult> {
  try {
    const pagination = sourcePagination(definition.pagination, budget, input.template, input.datasets, signal);
    // Arbitrary accessors/functions cannot be snapshotted without changing their
    // semantics. Keep their previous synchronous boundary, rather than mixing
    // host changes into a partly completed async plan.
    const result = owned ? await paginateTemplateAsync(input.template, input.datasets, pagination)
      : paginateTemplate(input.template, input.datasets, pagination);
    accountSourcePagination(budget, result);
    return result;
  } catch (error) {
    checkAbort(signal);
    const cause = sourcePaginationError(error, budget);
    throw new ReportSourceError("validate", `报表 ${reportId} 排版失败：${cause instanceof Error ? cause.message : String(cause)}`, cause);
  }
}

/** 同一模板可被多个报表或重复 ID 使用；只克隆带来源组件，不改宿主模板或数据。 */
function appendTablePages(pages: RenderPlan["pages"], plan: RenderPlan, reportIndex: number, reportId: string, sourceScope?: string): void {
  const tableIds = new Map<string, string>();
  const scopedTableId = (id: string): string => {
    let scoped = tableIds.get(id);
    if (scoped === undefined) { scoped = JSON.stringify([reportIndex, reportId, id]); tableIds.set(id, scoped); }
    return scoped;
  };
  for (const page of plan.pages) pages.push({
    ...page,
    meta: { ...page.meta, reportScope: reportOccurrenceScope(reportIndex, reportId) },
    components: scopePlanComponents(page.components, sourceScope ?? reportSourceScope(reportIndex, reportId), scopedTableId)
  });
}

type ReflowResult = Pick<PaginateResult, "plan" | "chartComponents">;
interface ReflowPart { index: number; part: ReportEditSessionPart; pagination: PaginateOptions }

/** Both receipt reflow paths use the completed query's limits and report namespaces. */
function* reflowSourceParts(parts: readonly ReportEditSessionPart[], definitions: readonly ReportDefinition[], reportIds: readonly string[], limits: SourcePaginationLimits, signal?: AbortSignal): Generator<ReflowPart, RenderPlan, ReflowResult> {
  const pages: RenderPlan["pages"] = [];
  const budget = createSourcePaginationBudget(limits);
  for (const [index, part] of parts.entries()) {
    checkAbort(signal);
    try {
      const pagination = sourcePagination(definitions[index]?.pagination, budget, part.template, part.datasets, signal);
      checkAbort(pagination.signal);
      const result = yield { index, part, pagination };
      accountSourcePagination(budget, result);
      appendTablePages(pages, result.plan, index, reportIds[index]!, part.sourceScope);
    } catch (error) { throw sourcePaginationError(error, budget); }
  }
  const plan = { schemaVersion: RENDER_PLAN_SCHEMA_VERSION, ...(parts.some((part) => templateRequiresRecalculation(part.template)) ? { requiresRecalculation: true } : {}), pages };
  const validation = validateRenderPlan(plan);
  if (!validation.ok) throw new ReportSourceError("validate", `重算渲染计划校验失败：${validation.errors[0]?.message}`);
  return plan;
}

async function reflowSource(parts: readonly ReportEditSessionPart[], definitions: readonly ReportDefinition[], reportIds: readonly string[], limits: SourcePaginationLimits, cached: ReturnType<typeof createReflowPartCache>, signal?: AbortSignal): Promise<RenderPlan> {
  const work = reflowSourceParts(parts, definitions, reportIds, limits, signal);
  let step = work.next();
  while (!step.done) {
    const { index, part, pagination } = step.value;
    try {
      const result = await cached(index, part, pagination, () => reflowReportTemplateResult(part.template, part.datasets, pagination));
      step = work.next(result);
    } catch (error) { step = work.throw(error); }
  }
  return step.value;
}

function reflowSourceSync(parts: readonly ReportEditSessionPart[], definitions: readonly ReportDefinition[], reportIds: readonly string[], limits: SourcePaginationLimits, signal?: AbortSignal): RenderPlan {
  const work = reflowSourceParts(parts, definitions, reportIds, limits, signal);
  let step = work.next();
  while (!step.done) {
    const { part, pagination } = step.value;
    try {
      const result = paginateTemplate(part.template, part.datasets, { ...pagination, knownTotalPages: undefined });
      step = work.next(result);
    } catch (error) { step = work.throw(error); }
  }
  return step.value;
}

/**
 * 框架无关的报表数据源：注册一次模板与取数，包内完成分页、校验、按 ID 顺序合并。
 * 不缓存业务结果、不推断接口包装、不自动重试；鉴权与完整数据范围由宿主决定。
 */
export function createReportSource(
  reports: ReportRegistry,
  options: { onWarning?: (message: string) => void; onDatasets?: (reportId: string, datasets: DatasetRows, template: ReportTemplate) => void; maxPages?: number; maxCells?: number; maxChartComponents?: number } = {}
): ReportSource {
  if (options.maxPages !== undefined && (!Number.isSafeInteger(options.maxPages) || options.maxPages < 1)) throw new ReportSourceError("config", "maxPages 应为正安全整数");
  if (options.maxCells !== undefined && (!Number.isSafeInteger(options.maxCells) || options.maxCells < 1)) throw new ReportSourceError("config", "maxCells 应为正安全整数");
  try { createSourcePaginationBudget(options); } catch (error) { throw new ReportSourceError("config", "maxChartComponents 应为 1..1000000 的安全整数", error); }
  function definitionFor(id: string): ReportDefinition {
    const definition = Object.prototype.hasOwnProperty.call(reports, id) ? reports[id] : undefined;
    if (!definition) throw new ReportSourceError("config", `未注册报表 ${id}`);
    if (definition.sourceScope !== undefined && (typeof definition.sourceScope !== "string" || !definition.sourceScope.trim() || definition.sourceScope.length > 512)) throw new ReportSourceError("config", "sourceScope 应为不超过 512 字符的非空字符串");
    return definition;
  }

  const source: ReportFetcher = async ({ reportIds, params, reportParams, signal, onWarning, onQueryResult, onQueryParams, ...monitoring }) => {
    checkAbort(signal);
    const reporter = createReportTaskReporter({ ...monitoring, signal });
    // 请求发起时锁定 IDs 与参数，异步加载期间宿主的响应式对象变化不改变本次报表口径。
    const requestedIds = [...reportIds];
    const requestedParams = { ...params };
    const replayedParams = reportParams && requestedIds.map((_, index) => {
      const value = reportParams[index];
      return value && { ...value };
    });
    if (requestedIds.length === 0) throw new ReportSourceError("config", "缺少报表 ID");
    // 先检查所有 ID，避免到中途才发现未注册而发出不必要的业务请求。
    const definitions = requestedIds.map(id => {
      const definition = definitionFor(id);
      return { ...definition, pagination: { ...definition.pagination } };
    });
    // 所有静态参数先校验；后一个报表参数非法时，也不会发出前一个数据请求。
    const declaredParams = reporter.runSync("validate", () => definitions.map(definition => assertReportParams(
      definition.params ?? (typeof definition.template === "function" ? [] : definition.template.params) ?? [], requestedParams
    )));
    const pages: RenderPlan["pages"] = [];
    const editParts: ReportEditSessionPart[] = [];
    const paginationBudget = createSourcePaginationBudget(options);
    const warnings: string[] = [];
    for (const [index, definition] of definitions.entries()) {
      checkAbort(signal);
      const reportId = requestedIds[index]!;
      const context: ReportLoadContext = { reportId, params: declaredParams[index]!, signal };
      const template = typeof definition.template === "function"
        ? await reporter.run("query", () => loadTemplate(definition.template as ReportTemplateLoader, context, warnings), reportId)
        : definition.template;
      context.params = reporter.runSync("validate", () => assertReportParams(definition.params ?? template.params ?? [], replayedParams?.[index] ?? context.params), reportId);
      if (onQueryParams) onQueryParams(index, Object.freeze({ ...context.params }));
      const data = await reporter.run("query", () => loadDatasets(definition, context, reportId, (id, result) => onQueryResult?.(id, result, index)), reportId);
      const sourceScope = reportSourceScope(index, reportId, definition.sourceScope);
      const preparation = reporter.runMaybeAsync("validate", () => {
        validateDatasets(data, reportId);
        options.onDatasets?.(reportId, data, template);
        return prepareSourceLayout({ template, datasets: data, sourceScope }, definition, reportId, options, signal);
      }, reportId);
      const { part, owned, release } = preparation instanceof Promise ? await preparation : preparation;
      let result: PaginateResult;
      try {
        checkAbort(signal);
        result = await reporter.run("layout", () => paginateReport(part, owned, definition, reportId, paginationBudget, signal), reportId);
      } finally { release(); }
      editParts.push(part);
      appendTablePages(pages, result.plan, index, reportId, sourceScope);
      warnings.push(...result.warnings.map((message) => `${reportId}: ${message}`));
    }
    checkAbort(signal);
    const plan: RenderPlan = { schemaVersion: RENDER_PLAN_SCHEMA_VERSION, ...(editParts.some((part) => templateRequiresRecalculation(part.template)) ? { requiresRecalculation: true } : {}), pages };
    const validation = reporter.runSync("validate", () => {
      const result = validateRenderPlan(plan);
      if (!result.ok) throw new ReportSourceError("validate", `渲染计划校验失败：${result.errors.slice(0, 3).map((error) => `${error.path}: ${error.message}`).join("; ")}`);
      return result;
    });
    warnings.push(...validation.warnings.map((warning) => `${warning.path}: ${warning.message}`));
    const reflowDefinitions = definitions.map((definition) => ({ ...definition, pagination: { ...definition.pagination } }));
    const reflowLimits = { maxPages: options.maxPages, maxCells: options.maxCells, maxChartComponents: options.maxChartComponents };
    const cached = createReflowPartCache();
    try {
      registerOwnedReportEditSession(plan, {
        parts: editParts,
        validationFormulas: reflowDefinitions.map(definition => definition.pagination?.formula),
        rebuild: (parts, editSignal) => reflowSource(parts, reflowDefinitions, requestedIds, reflowLimits, cached, editSignal),
        rebuildSync: (parts, editSignal) => reflowSourceSync(parts, reflowDefinitions, requestedIds, reflowLimits, editSignal)
      }, reflowDefinitions.map(definition => definition.pagination));
    }
    catch { warnings.push("来源数据无法建立本地重算口径；当前预览仅支持计划内编辑，请使用可序列化模板数据启用规则重算"); }
    const warn = onWarning ?? options.onWarning ?? ((message: string) => console.warn("[mach-report]", message));
    for (const message of warnings) {
      checkAbort(signal);
      warn(message);
    }
    checkAbort(signal);
    return plan;
  };
  // 多报表参数取有序并集；同名参数由首个报表定义，prop 可显式覆写。
  return Object.assign(source, {
    getParamDefs: (ids: string[]) => getReportParamDefs(reports, ids)
  });
}
