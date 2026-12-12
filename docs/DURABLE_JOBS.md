# 可恢复的报表任务

`/server` 的 `createReportJobService` 把任务提交、幂等、租约、进度、取消、失败与显式重试放到包内；项目提供处理函数和存储适配器。调度由宿主调用 `runNext`，包不隐式启动定时器、HTTP服务或数据库迁移。

```ts
import { createReportJobService } from '@agile-team/mach-report/server';
import { openFileReportJobStore } from '@agile-team/mach-report/server/node';

const store = await openFileReportJobStore({ directory: './report-jobs' });
const jobs = createReportJobService({
  store, concurrency: 1,
  handlers: {
    export: async (payload, context) => {
      const file = await runtime.export({ ...validatedRequest(payload), signal: context.signal });
      // 按 scope+taskId 幂等归档；返回文件引用，不把整个文件塞进任务JSON。
      const artifactId = await archive(context.scope, context.taskId, file);
      await context.reportProgress(1, 1);
      return { artifactId, bytes: file.bytes.byteLength };
    }
  }
});
await jobs.submit({ scope: 'plant:YTS0', id: 'export-20261019', kind: 'export', payload: request });
await jobs.runNext('worker-1');
const task = await jobs.get('plant:YTS0', 'export-20261019');
await jobs.close(); // 发取消信号并等待实际处理函数结束
await store.close();
```

`validatedRequest`、`archive`、业务Runtime由宿主提供。`scope` 必须由认证上下文确定，不能直接信任客户端传入租户或厂别；读取、取消和重试均需项目权限校验。

## 一致性与恢复

- 相同 `scope + id`、相同规范化JSON请求重复提交，返回同一任务；不同内容复用ID返回 `conflict`。
- 存储器必须提供跨实例原子CAS；候选扫描只用于发现任务，最终由CAS领取。默认租约30秒、心跳10秒、并发1。
- 过期租约允许再次领取，`owner + attempt` 阻止旧进程或同名旧worker写回迟到结果。这是**至少一次执行**；外部归档或其他副作用必须按任务身份幂等。
- 取消先保存意图；执行函数响应signal后完成取消。忽略signal的函数仍占真实并发槽位，不能假称资源已释放。多实例取消会在下一次心跳获知。
- 失败进入 `failed`，不会自动循环重试毒丸。`retry(scope,id,expectedRevision)` 仅重试当前修订的失败任务；业务决定退避、重试次数和是否允许重试。
- 心跳存储故障属于失败；不会伪装成用户取消。结果与请求组合超过JSON预算时保存明确失败，而不是不断重新执行大结果。

## Node文件适配器

文件适配器供**单个进程持有目录**的本地持久任务使用，采用目录写锁、0600临时文件、文件fsync、原子rename和目录fsync。任务记录可在关闭再打开后恢复。默认最多1万个记录、64MiB（含控制状态预留），满额在准入时返回 `capacity`；通过下文包内 `prune` 显式治理终态保留。

持有独占写锁后，会清理本适配器UUID命名的崩溃临时文件，避免未提交文件绕过容量账本。目录应专用于此适配器，容量预算针对托管的任务记录，不包含宿主另行存放的文件。

默认拒绝已有写锁。指定 `recoverDeadOwner: true` 后，可接管已确认退出的写入进程和恢复进程，独占恢复锁防止并发接管时移除其他进程的新锁。支持硬链接的文件系统会在发布锁前完整写入持有者身份。活动 PID（包括操作系统重用的 PID）、旧版或兼容写入可能留下的不完整锁，以及无法确认所有者已退出的锁都会保留，打开操作返回冲突。

调用 `store.close()` 会立即停止接收新操作，再等待在途写入、关闭文件句柄并释放本进程的目录锁。并发或重复调用都等待同一次实际关闭，不会提前返回后造成重开冲突；释放失败会向所有调用方保留同一错误，不能把之后的重复调用当成成功恢复。旧实例关闭完成后再调用不会影响新实例的目录锁。

多实例、共享文件系统或跨机器任务应使用数据库实现 `ReportJobStore`：读取、候选列表和原子 `compareAndSwap` 三个方法。任务状态和修订一并CAS，不能先读后无条件更新。库不捆绑SQL方言或业务表。

请求和结果只接受有限纯JSON：拒绝访问器、危险键、循环、稀疏数组、非有限数值，最多32层。记录上限2万个节点/100万个序列化字符；请求另限1.9万个节点/75万个字符，为状态和错误保留空间。大数据和文件应保存引用。文件适配器有总容量上限，进程中的内存示例适配器仅用于演示和测试。

进度归属于单次执行。当租约过期、其他执行器接管任务时，新的 `attempt` 从空进度开始，直到处理函数首次调用 `reportProgress`。

## 容量准入、结果与终态保留

内存示例和 Node 文件适配器使用同一容量规则：`maxRecords` 默认 10,000，`maxBytes` 默认 64MiB。每个任务在**提交时**计入“请求基线 + 4096 字节控制状态预留”，普通租约、进度、取消和有界错误会使用这份预留；不能容纳预留的小预算会直接拒绝提交，不会接受随后无法启动或取消的任务。`controlReserveBytes` 可扩大，不能小于 4096。容量是托管记录和控制预留的逻辑账本，可能高于当前磁盘文件字节。

结果默认另限 `maxResultBytes: 256 * 1024`，同时受存储总容量及整条 JSON 预算约束。可在服务和适配器按需调整；任一预算超限，任务会持久化为 `failed` / `result-budget` 并释放租约，不会停留为可反复领取的工作。大结果应保留文件或对象存储引用。

完成后的结果不会自动删除。可以显式清理：

```ts
const removed = await jobs.prune({
  terminalBefore: Date.now() - 24 * 60 * 60 * 1000, // 仅处理此前已结束的任务
  tombstoneRetentionMs: 7 * 24 * 60 * 60 * 1000,  // 从归档时起保留幂等摘要
  limit: 100,
});
// { archived, expired }；queued / running 永远不归档。
```

归档会原子释放原记录的请求、结果、错误和记录配额，替换为单独受限的 tombstone（默认最多 10,000 个、16MiB，可用 `maxTombstones` / `maxTombstoneBytes` 调整）。摘要只保存身份、终态、修订、时间和规范请求的 SHA-256，不保存业务 payload。保留期间相同内容再提交返回 `archived: true` 的终态摘要，结果内容已不在存储中；不同内容复用 ID 仍返回 `conflict`。`get` 只返回尚未归档的完整任务。摘要达到 `expiresAt` 后，在下一次显式 `prune` 中释放；没有后台隐式清理或自动复用 ID。单条摘要超过剩余容量时，清理会保留该任务，并继续归档本批次中能放下的其他记录。

文件适配器以同一个文件的原子替换保存摘要，重开后仍保留幂等保证；清理、提交、CAS 复用同一串行写入账本。内存适配器也在异步哈希期间保持原子顺序。指纹使用标准 SHA-256：具备 Web Crypto 时使用原生实现；Node 18 文件脚本或无 Web Crypto 的浏览器使用包内零依赖实现，摘要与 Node crypto 逐字节一致。`/server` 不引入 Node 专属模块，只有 `/server/node` 文件适配器使用 Node API。

`ReportJobStore` 的 `readTombstone` / `prune` 是可选增强。已有数据库适配器的三个方法保持兼容；未实现增强时调用 `jobs.prune` 会返回明确诊断，日常提交和执行不受影响。多实例数据库实现需把“原任务替换摘要”和容量计数放入同一原子事务，不能先删除记录再保存摘要。
