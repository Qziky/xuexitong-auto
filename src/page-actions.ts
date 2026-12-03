import type { AnswerProposal, PageSnapshot } from './domain';
import { isTextEntryType } from './domain';
import type { Binding, EditorContent } from './messages';
import {
  answerInputId,
  answerInputWritable,
  extractPage,
} from './page-parser';
import { questionLayout, type EditorTarget } from './question-layout';
import { rpc } from './messages';
import { existingAnswersDigest } from './preparation';
import {
  choiceKey,
  choiceWritable,
  editableChoiceElements,
} from './choice-elements';
import { textAnswerContent } from './published-answer';
import { canWriteQuestion, completeAnswer } from './answers';

export function visible(el: Element | null | undefined): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const s = getComputedStyle(el);
  return (
    s.display !== 'none' &&
    s.visibility !== 'hidden' &&
    s.opacity !== '0' &&
    el.getClientRects().length > 0
  );
}
/** 正文从惰性 HTML 模板还原换行，与服务端快照一致；填空沿用原纯文本。 */
export async function liveSnapshot(): Promise<PageSnapshot | undefined> {
  const page = extractPage(document, location.href, document.cookie);
  if (!page) return undefined;
  // An unbound question stays in review without preventing reads on its neighbours.
  const editors = page.questions.filter((q) => !q.blockers?.binding).flatMap((q) =>
    q.blanks.filter((b) => b.kind === 'ueditor').map((b) => ({ id: b.id, questionId: q.id })),
  );
  if (editors.length) {
    const values: Record<string, EditorContent> = {};
    for (let start = 0; start < editors.length; start += 100)
      Object.assign(
        values,
        await rpc<Record<string, EditorContent>>({
          target: 'background',
          kind: 'editor',
          action: 'read',
          binding: { taskKey: page.taskKey, fingerprint: page.fingerprint },
          values: editors.slice(start, start + 100),
        }),
      );
    page.questions.forEach((q) => {
      if (q.blockers?.binding) return;
      q.blanks.forEach((b) => {
        if (b.kind !== 'ueditor') return;
        const content = values[b.id];
        if (
          !content ||
          typeof content.html !== 'string' ||
          typeof content.text !== 'string'
        )
          throw new Error('无法读取编辑器正文，请重新加载扩展和课程页');
        if (q.type === 'text') {
          const template = document.createElement('template');
          template.innerHTML = content.html;
          b.value = textAnswerContent(template.content);
        } else b.value = content.text;
      });
      if (isTextEntryType(q.type)) q.existing = q.blanks.map((b) => b.value);
    });
  }
  return page;
}
export function assertBinding(
  page: PageSnapshot | undefined,
  binding: Binding,
): asserts page is PageSnapshot {
  if (
    !page ||
    !binding.taskKey ||
    page.taskKey !== binding.taskKey ||
    page.fingerprint !== binding.fingerprint
  )
    throw new Error('题目或页面已变化，请重新提取');
  if (page.status === 'submitted' || page.status === 'complete')
    throw new Error('任务已经提交，禁止修改');
  if (page.pageMode === 'preview')
    throw new Error('当前页面仅供预览，禁止填写、保存或提交');
  if (binding.accountId && page.status !== 'pending')
    throw new Error('平台任务状态无法确认，禁止写入');
  if (binding.accountId && page.accountId !== binding.accountId)
    throw new Error('页面登录账号已变化');
  if (
    binding.existingDigest &&
    existingAnswersDigest(page) !== binding.existingDigest
  )
    throw new Error('已有答案已变化，请重新核对');
}
export async function authorizeWrite(
  binding: Binding | undefined,
  action: 'fill' | 'draft' | 'submit' | 'confirm',
): Promise<void> {
  if (!binding?.operationId) return;
  await rpc({ target: 'background', kind: 'authorize-write', binding, action });
}
/** 在绑定与授权核验后，按真实输入位置填写并重新读取答案。 */
export async function fillPage(
  binding: Binding,
  proposals: AnswerProposal[],
  unrestricted = false,
): Promise<PageSnapshot> {
  const page = await liveSnapshot();
  assertBinding(page, binding);
  for (const proposal of proposals) {
    // Page identity is checked between editor writes as well as at entry/exit.
    const current = extractPage(document, location.href, document.cookie);
    assertBinding(current, {
      ...binding,
      existingDigest: undefined,
    });
    // A snapshot may wait for UEditor initialization. Recheck the operation after
    // that await so a cancelled command cannot resume with a late native click.
    await authorizeWrite(binding, 'fill');
    const q = page.questions.find((q) => q.id === proposal.questionId);
    // The background selects only decoded, confirmed questions. Re-extraction
    // here checks image identity, but cannot reproduce that recognition result.
    const structuralIssues = q?.issues.filter(
      (issue) => issue !== '题目文字识别需检查（图片待识别）',
    );
    if (
      !q ||
      !canWriteQuestion(
        { ...q, issues: structuralIssues ?? [] },
        unrestricted,
      ) ||
      (unrestricted && !completeAnswer(q, proposal, true, true))
    )
      throw new Error('填写目标无法确认');
    const root = questionLayout(document).byId.get(q.id);
    if (!root) throw new Error('题目节点已变化');
    if (isTextEntryType(q.type)) {
      if (
        !proposal.blanks ||
        proposal.blanks.length !== q.blanks.length ||
        proposal.blanks.some(
          (value) => typeof value !== 'string' || value.length > 2000,
        )
      )
        throw new Error('文本答案数量或内容无效');
      const editorValues: EditorTarget[] = [];
      const inputs = root.answers().map(({ node }) => node);
      for (let i = 0; i < q.blanks.length; i++) {
        const b = q.blanks[i]!;
        const value = proposal.blanks[i]!;
        if (!value.trim() && proposal.needsReview) continue;
        if (b.value === value) continue;
        if (b.kind === 'ueditor') {
          editorValues.push({ id: b.id, questionId: q.id, value });
          continue;
        }
        const matches = inputs.filter(
          (node) => answerInputId(node, inputs) === b.id,
        );
        const input = matches.length === 1 ? matches[0] : undefined;
        if (b.kind === 'contenteditable') {
          if (
            !input ||
            !answerInputWritable(input) ||
            getComputedStyle(input).display === 'none'
          )
            throw new Error('正文位置不可编辑，请重新识别');
          input.replaceChildren(
            ...value
              .split(/\r?\n/)
              .flatMap((line, index) =>
                index
                  ? [
                      document.createElement('br'),
                      document.createTextNode(line),
                    ]
                  : [document.createTextNode(line)],
              ),
          );
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          continue;
        }
        if (
          !(
            input instanceof HTMLInputElement ||
            input instanceof HTMLTextAreaElement
          ) ||
          !root.owns(input) ||
          input.disabled ||
          input.readOnly ||
          !answerInputWritable(input, false) ||
          getComputedStyle(input).display === 'none'
        )
          throw new Error('文本位置不可编辑或是隐藏同步字段，请重新识别编辑器');
        const proto =
          input instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      for (let start = 0; start < editorValues.length; start += 100)
        await rpc({
          target: 'background',
          kind: 'editor',
          action: 'write',
          binding,
          values: editorValues.slice(start, start + 100),
        });
    } else {
      const ids = proposal.optionIds ?? [];
      if (!ids.length && proposal.needsReview) continue;
      if (
        ids.some((id) => !q.options.some((o) => o.id === id)) ||
        (q.type !== 'multiple' && ids.length !== 1)
      )
        throw new Error('选项答案无效');
      const choices = editableChoiceElements(root.element, root.owns);
      if (
        choices.length !== q.options.length ||
        choices.some(
          (choice, index) =>
            choiceKey(choice) !== q.options[index]?.key ||
            !choiceWritable(choice),
        )
      )
        throw new Error('选项节点已变化，请重新提取');
      if (q.type === 'multiple') {
        for (const option of q.options) {
          const want = ids.includes(option.id);
          const selected = q.existing.includes(option.id);
          if (want !== selected) choices[q.options.indexOf(option)]!.click();
        }
      } else if (q.existing[0] !== ids[0]) {
        const i = q.options.findIndex((o) => o.id === ids[0]);
        if (!choices[i]) throw new Error('答案节点不存在');
        choices[i]!.click();
      }
    }
  }
  const after = await liveSnapshot();
  assertBinding(after, { ...binding, existingDigest: undefined });
  return after;
}
export async function pageButton(
  binding: Binding,
  kind: 'draft' | 'submit',
): Promise<{ clicked: boolean }> {
  const page = await liveSnapshot();
  assertBinding(page, binding);
  await authorizeWrite(binding, kind);
  const selector =
    page.adapter === 'modern'
      ? kind === 'draft'
        ? '[onclick*="saveWork"]'
        : '[onclick*="submitValidate"]'
      : kind === 'draft'
        ? '[onclick*="noSubmit"]'
        : '[onclick*="btnBlueSubmit"]';
  const button = [...document.querySelectorAll(selector)].find(visible);
  if (!button)
    throw new Error(
      kind === 'draft' ? '未找到可见的保存草稿按钮' : '未找到可见的提交按钮',
    );
  button.click();
  return { clicked: true };
}
export function confirmVisible(
  taskKey: string,
  binding?: Binding,
): { confirmed: boolean; pending: boolean; message?: string } {
  const own = extractPage(document, location.href, document.cookie);
  if (
    own &&
    (!binding ||
      own.taskKey !== taskKey ||
      own.fingerprint !== binding.fingerprint ||
      (binding.accountId !== undefined &&
        own.accountId !== binding.accountId) ||
      (binding.existingDigest !== undefined &&
        existingAnswersDigest(own) !== binding.existingDigest))
  )
    throw new Error('确认框所属任务已变化');
  // Only known submission dialogs. Never accept unrelated site prompts.
  const legacy = [
    ...document.querySelectorAll('#workpop, #confirmSubWin'),
  ].find(visible);
  const modern = [
    ...document.querySelectorAll(
      '.layui-layer, .popDiv, .popWindow, .confirmBox, [role="dialog"]',
    ),
  ].find((n) => visible(n) && /提交/.test(n.textContent ?? ''));
  const dialog = visible(legacy) ? legacy : modern;
  if (!dialog || !visible(dialog)) return { confirmed: false, pending: true };
  if (!/提交/.test(dialog.textContent ?? '') || !taskKey)
    return { confirmed: false, pending: true };
  const button =
    dialog.querySelector('#popok, .layui-layer-btn0, .sure, .confirm') ??
    [...dialog.querySelectorAll('a,button,[role="button"]')].find((n) =>
      /^(?:确定|确认|提交|确认提交)$/.test((n.textContent ?? '').trim()),
    );
  if (!visible(button)) return { confirmed: false, pending: true };
  button.click();
  return { confirmed: true, pending: false };
}
