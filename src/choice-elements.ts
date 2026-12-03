// Chapter quizzes use separate labels and handlers for multiple choice.
// Keep extraction and native clicking on the same DOM sequence and real keys.
export const CHOICE_CONTROL_SELECTOR =
  '[onclick*="addChoice"], [onclick*="addMultipleChoice"], [role="radio"][qid], [role="checkbox"][qid]';
export const CHOICE_LABEL_SELECTOR = '.num_option, .num_option_dx';
export const CHOICE_KEY_SELECTOR = '.num_option[data], .num_option_dx[data]';

const NATIVE = 'input[type="radio"], input[type="checkbox"]';
const ARIA = '[role="radio"], [role="checkbox"]';
const GROUP = '[role="radiogroup"], [role="group"]';

/** Prefer platform handlers, then accept one unambiguous native or ARIA group. */
export function editableChoiceElements(root: Element): HTMLElement[] {
  const platform = [
    ...root.querySelectorAll<HTMLElement>(CHOICE_CONTROL_SELECTOR),
  ].filter((node) => node.querySelector(CHOICE_LABEL_SELECTOR));
  if (platform.length) return platform;
  const native = [...root.querySelectorAll<HTMLInputElement>(NATIVE)];
  if (native.length) {
    const first = native[0]!;
    const peers = [
      ...root.ownerDocument.querySelectorAll<HTMLInputElement>(NATIVE),
    ].filter(
      (input) =>
        input.type === 'radio' &&
        input.form === first.form &&
        input.name === first.name,
    );
    return native.every(
      (input) => input.type === first.type && input.form === first.form,
    ) &&
      (first.type === 'checkbox' ||
        (Boolean(first.name) &&
          peers.length === native.length &&
          peers.every((input) => root.contains(input))))
      ? native
      : [];
  }
  const aria = [...root.querySelectorAll<HTMLElement>(ARIA)];
  const first = aria[0];
  const group = first?.closest(GROUP);
  return group &&
    root.contains(group) &&
    aria.every(
      (option) =>
        option.closest(GROUP) === group &&
        option.getAttribute('role') === first?.getAttribute('role') &&
        /^(true|false)$/.test(option.getAttribute('aria-checked') ?? ''),
    )
    ? aria
    : [];
}

/** Read a stable option key from the same node used to click it. */
export function choiceKey(node: HTMLElement): string {
  if (node.matches(NATIVE)) return node.getAttribute('value') || node.id;
  const label = node.querySelector(CHOICE_LABEL_SELECTOR);
  if (label) return label.getAttribute('data') ?? '';
  return node.getAttribute('data-value') || node.id;
}

/** Locate the label element without resolving labels outside this question. */
export function choiceText(node: HTMLElement, root: Element): Element {
  if (node.matches(NATIVE)) {
    const labels = [...((node as HTMLInputElement).labels ?? [])].filter(
      (label) => root.contains(label),
    );
    return labels.length === 1 ? labels[0]! : node;
  }
  return node.querySelector('.answer_p, a.after,a') ?? node;
}

/** Read checked state directly for native inputs and standard ARIA widgets. */
export function choiceChecked(
  node: HTMLElement | undefined,
): boolean | undefined {
  if (node?.matches(NATIVE)) return (node as HTMLInputElement).checked;
  const state = node?.getAttribute('aria-checked');
  if (state === 'true') return true;
  if (state === 'false' && !node?.matches(CHOICE_CONTROL_SELECTOR))
    return false;
}

/** Disabled or hidden choices cannot serve as write evidence. */
export function choiceWritable(node: HTMLElement): boolean {
  return (
    !node.matches(':disabled, [aria-disabled="true"]') &&
    !node.closest('[hidden], [inert], [aria-disabled="true"]')
  );
}

/** Describe the role and group used by the live binding, excluding checked state. */
export function choiceBinding(node: HTMLElement): string {
  if (node.matches(NATIVE)) {
    const input = node as HTMLInputElement;
    return JSON.stringify([input.type, input.name, input.id, input.form?.id]);
  }
  const group = node.closest(GROUP);
  return JSON.stringify([
    node.tagName,
    node.getAttribute('role'),
    node.getAttribute('onclick'),
    node.getAttribute('qid'),
    group?.id,
    group?.getAttribute('role'),
  ]);
}
