// Chapter quizzes use separate labels and handlers for multiple choice.
// Keep extraction and native clicking on the same DOM sequence and real keys.
export const CHOICE_CONTROL_SELECTOR =
  '[onclick*="addChoice"], [onclick*="addMultipleChoice"], [role="radio"][qid], [role="checkbox"][qid]';
export const CHOICE_LABEL_SELECTOR = '.num_option, .num_option_dx';
export const CHOICE_KEY_SELECTOR = '.num_option[data], .num_option_dx[data]';

const NATIVE = 'input[type="radio"], input[type="checkbox"]';
const ARIA = '[role="radio"], [role="checkbox"]';
const GROUP = '[role="radiogroup"], [role="group"]';

/** Index native radio group membership once per page to detect cross-question controls. */
export function radioGroups(doc: Document) {
  const groups = new Map<HTMLFormElement | null, Map<string, HTMLInputElement[]>>();
  for (const input of doc.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
    const names = groups.get(input.form) ?? new Map<string, HTMLInputElement[]>();
    const group = names.get(input.name) ?? [];
    group.push(input);
    names.set(input.name, group);
    groups.set(input.form, names);
  }
  return groups;
}

/** Prefer platform handlers, then accept one unambiguous native or ARIA group. */
export function editableChoiceElements(
  root: Element,
  owns = (node: Element) => root.contains(node),
  groups?: ReturnType<typeof radioGroups>,
): HTMLElement[] {
  const platform = [
    ...root.querySelectorAll<HTMLElement>(CHOICE_CONTROL_SELECTOR),
  ].filter((node) => owns(node) && (
    node.matches('[onclick*="addChoice"],[onclick*="addMultipleChoice"]') || node.querySelector(CHOICE_LABEL_SELECTOR)
  ));
  const native = [...root.querySelectorAll<HTMLInputElement>(NATIVE)].filter(owns);
  const aria = [...root.querySelectorAll<HTMLElement>(ARIA)].filter(owns);
  if (platform.length) {
    const hasExtraControls = [...native, ...aria].some((node) =>
      !platform.some((option) => option.contains(node)),
    );
    if (hasExtraControls || platform.some((node) => !node.querySelector(CHOICE_LABEL_SELECTOR)))
      return [];
    return platform;
  }
  if (native.length) {
    const first = native[0]!;
    return native.every(
      (input) => input.type === first.type && input.form === first.form &&
        (first.type === 'checkbox' || input.name === first.name),
    ) &&
      aria.every((node) => native.includes(node as HTMLInputElement)) &&
      (first.type === 'checkbox' ||
        (Boolean(first.name) &&
          (groups ?? radioGroups(root.ownerDocument)).get(first.form)?.get(first.name)?.length === native.length))
      ? native
      : [];
  }
  const first = aria[0];
  const group = first?.closest(GROUP);
  return group &&
    owns(group) &&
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
export function choiceText(node: HTMLElement, root: Element, owns = (node: Element) => root.contains(node)): Element {
  if (node.matches(NATIVE)) {
    const labels = [...((node as HTMLInputElement).labels ?? [])].filter(
      owns,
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
