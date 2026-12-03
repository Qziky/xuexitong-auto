import type { AnswerProposal, AnswerSettings, QuestionRecord } from './domain';
import { answerImages } from './image-content';

export const MAX_ANSWER_IMAGE_BYTES = 24_000_000;

/** Keep text requests independent of vision failures and cap image batches by bytes. */
function answerBatches(
  questions: QuestionRecord[],
  size: number,
  unrestricted: boolean,
): QuestionRecord[][] {
  const batches: QuestionRecord[][] = [];
  const groups = unrestricted
    ? [
        questions.filter((q) => !answerImages(q).length),
        questions.filter((q) => answerImages(q).length),
      ]
    : [questions];
  for (const group of groups) {
    let batch: QuestionRecord[] = [];
    let bytes = 0;
    for (const question of group) {
      const next = answerImages(question).reduce(
        (sum, image) => sum + (image.material?.byteLength ?? 0),
        0,
      );
      if (
        batch.length &&
        (batch.length >= size || bytes + next > MAX_ANSWER_IMAGE_BYTES)
      ) {
        batches.push(batch);
        batch = [];
        bytes = 0;
      }
      batch.push(question);
      bytes += next;
    }
    if (batch.length) batches.push(batch);
  }
  return batches;
}

/** Run bounded batches, retaining batch order and cancelling siblings on failure. */
export async function solveAnswerBatches(
  questions: QuestionRecord[],
  settings: AnswerSettings,
  signal: AbortSignal,
  execute: (
    batch: QuestionRecord[],
    signal: AbortSignal,
  ) => Promise<AnswerProposal[]>,
  onStart: (
    batch: QuestionRecord[],
    index: number,
    total: number,
    done: number,
  ) => void | Promise<void>,
  onComplete: (
    answers: AnswerProposal[],
    batch: QuestionRecord[],
    done: number,
  ) => void | Promise<void>,
  continueAfterFailure = false,
): Promise<{ answers: AnswerProposal[]; error?: unknown }> {
  if (signal.aborted) throw new Error('操作已取消');
  const batches = answerBatches(
    questions,
    settings.batchSize,
    continueAfterFailure,
  );
  const controller = new AbortController();
  const results: AnswerProposal[][] = [];
  let cursor = 0,
    done = 0,
    failure: unknown;
  let reports = Promise.resolve();
  /** Forward user cancellation to both active and queued sibling requests. */
  function cancelBatches() {
    controller.abort();
  }
  signal.addEventListener('abort', cancelBatches, { once: true });
  /** Take one batch at a time, publishing completed counts in a single sequence. */
  async function worker(): Promise<void> {
    while (!controller.signal.aborted && cursor < batches.length) {
      const index = cursor++,
        batch = batches[index]!;
      try {
        await onStart(batch, index, batches.length, done);
        if (controller.signal.aborted) break;
        const answers = await execute(batch, controller.signal);
        if (controller.signal.aborted) break;
        results[index] = answers;
        done += batch.length;
        const completed = done,
          snapshot = results.flat();
        reports = reports.then(async () => {
          if (!controller.signal.aborted)
            await onComplete(snapshot, batch, completed);
        });
        await reports;
      } catch (error) {
        if (failure === undefined) failure = error;
        if (!continueAfterFailure) controller.abort();
      }
    }
  }
  try {
    await Promise.all(
      Array.from(
        { length: Math.min(settings.concurrency, batches.length) },
        worker,
      ),
    );
    if (signal.aborted) throw new Error('操作已取消');
    return { answers: results.flat(), error: failure };
  } finally {
    signal.removeEventListener('abort', cancelBatches);
  }
}
