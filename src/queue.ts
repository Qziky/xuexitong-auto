import type {
  AppState,
  ExecutionQueue,
  QueueItem,
  DraftPolicy,
  TaskRecord,
  RunStrategy,
  RecognitionSettings,
} from './domain';

export const TERMINAL = new Set([
  'submitted',
  'draft-saved',
  'review',
  'failed',
  'skipped',
]);
/** Resolve all overrides once, without changing the saved preferences. */
export function runStrategy(
  recognition: RecognitionSettings,
  unrestricted: boolean,
  policy: DraftPolicy,
  goal: 'submit' | 'draft',
): RunStrategy {
  return {
    unrestricted,
    policy: unrestricted ? 'overwrite' : policy,
    forceFreshAnswers: unrestricted,
    allowBestCandidate: unrestricted,
    goal: unrestricted ? 'submit' : goal,
    recognition: {
      ...recognition,
      unrestricted,
      ...(unrestricted && {
        strategy:
          recognition.strategy === 'ocr-only'
            ? 'ocr-first'
            : recognition.strategy === 'vision-only'
              ? 'vision-first'
              : recognition.strategy,
        imageStrategy:
          recognition.imageStrategy === 'ocr-only'
            ? 'ocr-first'
            : recognition.imageStrategy === 'vision-only' ||
                recognition.imageStrategy === 'manual'
              ? 'vision-first'
              : recognition.imageStrategy,
      }),
    },
  };
}
/** Build a queue from the tasks already validated against the current account. */
export function createQueue(
  tasks: TaskRecord[],
  accountId: string,
  policy: DraftPolicy,
  goal: 'submit' | 'draft' = 'submit',
  strategy?: RunStrategy,
): ExecutionQueue {
  const selected = tasks.filter(
    (t) =>
      t.accountId === accountId &&
      t.type !== 'video' &&
      (t.type !== 'quiz' || t.discovery === 'opened') &&
      !t.analysisOnly &&
      (t.listed !== false || (t.type === 'quiz' && t.discovery === 'opened')) &&
      ['pending', 'unknown', 'review'].includes(t.status),
  );
  if (!selected.length) throw new Error('请选择尚未提交的测验或作业');
  return {
    id: crypto.randomUUID(),
    accountId,
    policy: strategy?.policy ?? policy,
    goal: strategy?.goal ?? goal,
    strategy,
    phase: 'running',
    items: selected.map((t) => ({ taskId: t.id, stage: 'waiting' })),
    index: 0,
    startedAt: Date.now(),
  };
}
export function recoverQueue(queue: ExecutionQueue): ExecutionQueue {
  if (queue.phase !== 'running') return queue;
  const items = queue.items.map((item) => {
    if (TERMINAL.has(item.stage)) return item;
    if (item.draftAttempted && item.draftSnapshot)
      return {
        ...item,
        stage: 'verifying' as const,
        note: '恢复后先核验上次草稿，不重复保存',
      };
    if (
      item.submitAttempted ||
      ['submitting', 'verifying'].includes(item.stage)
    )
      return {
        ...item,
        stage: 'verifying' as const,
        submitAttempted: true,
        note: '恢复后先核验上次提交结果',
      };
    return {
      ...item,
      stage: 'waiting' as const,
      snapshot: undefined,
      proposals: undefined,
      note: '恢复后重新读取题目及草稿',
    };
  });
  return {
    ...queue,
    items,
    phase: 'paused',
    note: '执行已中断，请检查登录账号后点击继续',
  };
}
export function canSubmit(item: QueueItem): boolean {
  return !item.submitAttempted && item.stage === 'readback';
}
export function accountGuard(
  state: AppState,
  actualAccount: string | undefined,
): void {
  if (!actualAccount)
    throw new Error('无法确认当前账号，请回到个人中心重新扫描');
  if (
    state.queue.accountId !== actualAccount ||
    state.accountId !== actualAccount
  )
    throw new Error('登录账号已变化，执行已暂停');
}
