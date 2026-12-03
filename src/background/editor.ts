import type { Binding, EditorContent } from '../messages';
import { questionLayout, type EditorTarget } from '../question-layout';
import { state } from './store';
import { assertWriteOperation } from './write-authorization';

/** 按页面绑定读写编辑器，返回 HTML 正文和旧纯文本供调用方分别还原。 */
export async function editorBridge(
  tabId: number,
  frameId: number,
  binding: Binding,
  action: 'read' | 'write',
  values: EditorTarget[],
): Promise<Record<string, EditorContent>> {
  if (action === 'write') {
    // Wait for editor initialization without performing a write. A cancel during
    // the ready callback must not leave a delayed MAIN-world write behind.
    await editorBridge(
      tabId,
      frameId,
      binding,
      'read',
      values.map(({ id, questionId }) => ({ id, questionId })),
    );
    if (binding.operationId)
      assertWriteOperation(binding, tabId, frameId, 'fill');
    const item = state.queue.items[state.queue.index];
    const queued =
      state.queue.phase === 'running' &&
      item?.stage === 'filling' &&
      item.tabId === tabId &&
      item.snapshot?.taskKey === binding.taskKey &&
      item.snapshot?.fingerprint === binding.fingerprint;
    const manual = Object.values(state.workflows).some(
      (w) =>
        w.phase === 'running' &&
        w.action === 'fill' &&
        w.stage === 'filling' &&
        w.tabId === tabId &&
        w.frameId === frameId &&
        state.preparations[w.taskId]?.taskKey === binding.taskKey &&
        state.preparations[w.taskId]?.fingerprint === binding.fingerprint,
    );
    if (!queued && !manual) throw new Error('编辑器写入已取消或页面绑定已失效');
  }
  const results = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    world: 'MAIN',
    func: questionLayout,
    args: [binding.taskKey, action, values],
  });
  const result = results[0]?.result;
  if (!result) throw new Error('无法读取页面编辑器');
  return result;
}
