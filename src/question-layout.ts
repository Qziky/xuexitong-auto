import type { EditorContent } from './messages';

export const QUESTION_LAYOUT_SELECTOR =
  '.TiMu,.questionLi,[id^="question"],[qid],[name^="answertype"],[id^="answertype"],.mark_name,.Zy_TItle,legend,[role="heading"],[contenteditable]';

export interface QuestionRoot {
  element: Element;
  id: string;
  stem?: Element;
  adapter?: 'modern' | 'legacy';
  childRoots: Element[];
  owns(node: Element): boolean;
  answers(): { node: HTMLElement; rich: boolean }[];
}

export interface QuestionLayout {
  roots: QuestionRoot[];
  byId: Map<string, QuestionRoot>;
  elementsById: Map<string, Element[]>;
}

export interface EditorTarget {
  id: string;
  questionId: string;
  value?: string;
}

export function questionLayout(doc: Document): QuestionLayout;
export function questionLayout(
  key: string,
  mode: 'read' | 'write',
  entries: EditorTarget[],
): Promise<Record<string, EditorContent>>;
/** Resolve question boundaries for extraction and for the serialized MAIN-world editor call. */
export function questionLayout(
  source: Document | string,
  mode?: 'read' | 'write',
  entries?: EditorTarget[],
): QuestionLayout | Promise<Record<string, EditorContent>> {
  // Chrome serializes this function without its module, so its runtime dependencies live here.
  const doc = typeof source === 'string' ? document : source;
  const knownRoot = '.TiMu,.questionLi';
  const container = 'div,section,article,li,fieldset,td,tr,[role="group"]';
  const choice =
    'input[type="radio"],input[type="checkbox"],[role="radio"],[role="checkbox"],[onclick*="addChoice"],[onclick*="addMultipleChoice"]';
  const textEntry =
    '[id^="answerEditor"],[id^="textarea"],script[id^="answer"][type="text/plain"],textarea,input[type="text"],input:not([type]),[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""]';
  const stemSelector = '.mark_name,.Zy_TItle';
  const heading = 'h1,h2,h3,h4,h5,h6,legend,[role="heading"]';
  const published =
    '.newAnswerBx,.myAnswerBx,.myAllAnswerBx,.correctAnswerBx,.mark_answer,.mark_letter,.Zy_ulTop,.Zy_ulBottom,[data-own-answer],[data-standard-answer]';
  const identity = '[qid],input[name^="answertype"],input[id^="answertype"]';
  const excluded = `${choice},${stemSelector},${heading},${published},.edui-editor,nav,[role="navigation"],.num_option,.num_option_dx,.answer_p,.workTitle,.workHead,.workHeader`;

  /** A title or option label may carry an ID without defining a question. */
  function canBeRoot(el: Element): boolean {
    return el.matches(`${container},${knownRoot}`) && !el.closest(excluded);
  }

  /** Match the precise platform question and answer-type ID formats. */
  function markedId(
    el: Element,
    prefix: 'question' | 'answertype',
    attribute = 'id',
  ): string {
    const value = el.getAttribute(attribute) ?? '';
    const suffix = value.slice(prefix.length);
    return value.startsWith(prefix) && /^\d+$/.test(suffix) ? suffix : '';
  }

  /** Keep actual text bindings and exclude editor chrome, headings and nested editor internals. */
  function isAnswer(node: Element): node is HTMLElement {
    return (
      node.matches(textEntry) &&
      (!!node.id || node.hasAttribute('contenteditable')) &&
      !node.id.startsWith('edui') &&
      !node.closest(excluded) &&
      !node.parentElement?.closest('[id^="answerEditor"],[id^="textarea"]')
    );
  }

  const candidates = new Map<Element, Element[]>();
  const elementsById = new Map<string, Element[]>();
  const visitedAncestors = new Set<Element>();
  for (const el of doc.querySelectorAll(`[id],${knownRoot},${identity}`)) {
    if (el.id) {
      const matches = elementsById.get(el.id);
      if (matches) matches.push(el);
      else elementsById.set(el.id, [el]);
    }
    if ((el.matches(knownRoot) || markedId(el, 'question')) && canBeRoot(el))
      candidates.set(el, []);
    if (!el.matches(identity) || el.closest('nav,[role="navigation"]'))
      continue;
    for (
      let parent: Element | null = el;
      parent && parent !== doc.body;
      parent = parent.parentElement
    ) {
      if (visitedAncestors.has(parent)) break;
      visitedAncestors.add(parent);
      if (!candidates.has(parent) && canBeRoot(parent)) candidates.set(parent, []);
    }
  }
  if (!candidates.size && typeof source !== 'string')
    return { roots: [], byId: new Map(), elementsById };

  // Index evidence once. Processing inner regions first removes their evidence from outer candidates.
  for (const node of doc.querySelectorAll(
    `${stemSelector},${heading},${choice},${textEntry},${published},${identity},[type="file"]`,
  )) {
    for (
      let parent: Element | null = node;
      parent;
      parent = parent.parentElement
    )
      candidates.get(parent)?.push(node);
  }
  const nested = new Map<Element, QuestionRoot[]>();
  const roots: QuestionRoot[] = [];
  const order = [...candidates.keys()].sort((a, b) =>
    a === b ? 0 : a.compareDocumentPosition(b) & 4 ? 1 : -1,
  );
  for (const element of order) {
    const children = nested.get(element) ?? [];
    const evidence = candidates.get(element)!;
    const childElements = new Set(children.map((child) => child.element));
    const own = childElements.size ? evidence.filter((node) => {
      for (let parent: Element | null = node; parent && parent !== element; parent = parent.parentElement)
        if (childElements.has(parent)) return false;
      return true;
    }) : evidence;
    const local = identify(element, own, children.length > 0);
    let result = children;
    const child = children.length === 1 ? children[0] : undefined;
    // A platform wrapper can own the identity and type while its inner copy owns the title/editors.
    // Do not promote arbitrary section/page ancestors just because they contain a single question.
    const selfId = markedId(element, 'question');
    const markedWrapper = Boolean(selfId || element.matches(knownRoot));
    if (
      child &&
      markedWrapper &&
      !local &&
      !own.some((n) => n.matches(stemSelector))
    ) {
      const combined = identify(element, evidence, false);
      if (
        combined &&
        (selfId || !child.id || !child.stem) &&
        (!child.id || !combined.id || combined.id === child.id)
      )
        result = [makeRoot(element, combined, child.childRoots)];
      // Conflicting identity on the wrapping question must never enable writing the inner candidate.
      else if (selfId && child.id && selfId !== child.id)
        result = [
          makeRoot(
            element,
            { id: '', stem: child.stem, adapter: child.adapter },
            child.childRoots,
          ),
        ];
    } else if (local) {
      if (child && local.id && local.id === child.id)
        result = [makeRoot(element, local, child.childRoots)];
      else
        result = [
          makeRoot(
            element,
            local,
            children.map((other) => other.element),
          ),
          ...children,
        ];
    }
    let parent = element.parentElement;
    while (parent && !candidates.has(parent)) parent = parent.parentElement;
    const bucket = parent ? (nested.get(parent) ?? []) : roots;
    bucket.push(...result);
    if (parent) nested.set(parent, bucket);
  }
  roots.sort((a, b) =>
    a.element.compareDocumentPosition(b.element) & 4 ? -1 : 1,
  );
  const byId = new Map<string, QuestionRoot>();
  const seenIds = new Set<string>();
  for (const root of roots) {
    if (!root.id) continue;
    if (seenIds.has(root.id)) byId.delete(root.id);
    else byId.set(root.id, root);
    seenIds.add(root.id);
  }
  const layout = { roots, byId, elementsById };
  return typeof source === 'string'
    ? accessEditors(source, mode!, entries!, layout)
    : layout;

  /** Confirm a title, controls and local ID markers agree about the question region. */
  function identify(element: Element, own: Element[], hasChildren: boolean) {
    const modern = element.matches('.questionLi');
    const legacy = element.matches('.TiMu');
    const explicit = modern || legacy;
    const strictId = markedId(element, 'question');
    const selfId =
      strictId || (explicit && /^\d+$/.test(element.id) ? element.id : '');
    const selfQid = element.getAttribute('qid') ?? '';
    const markers = new Set<string>();
    const typeIds = new Set<string>();
    let choices = 0;
    let hasAnswer = false;
    let invalidMarker = false;
    for (const node of own) {
      const isChoice = node.matches(choice);
      if (isChoice) choices++;
      if (
        isChoice ||
        isAnswer(node) ||
        node.matches(`${published},[type="file"]`)
      )
        hasAnswer = true;
      const qid =
        isChoice || node === element ? node.getAttribute('qid') : null;
      if (qid !== null) {
        if (/^\d+$/.test(qid)) markers.add(qid);
        else invalidMarker = true;
      }
      if (node.tagName === 'INPUT') {
        for (const attr of ['name', 'id']) {
          const id = markedId(node, 'answertype', attr);
          if (id) typeIds.add(id);
        }
      }
    }
    const preferred = own.filter((node) => node.matches(stemSelector));
    const titles = preferred.length
      ? preferred
      : own.filter(
          (node) =>
            node.matches(heading) && !node.parentElement?.closest(excluded),
        );
    const outerTitles = titles.filter(
      (node) => !titles.some((other) => other !== node && other.contains(node)),
    );
    const title = outerTitles.length === 1 ? outerTitles[0] : undefined;
    const stem = title?.matches('.Zy_TItle')
      ? (title.querySelector('.fontLabel') ?? title)
      : title;
    const data = element.getAttribute('data') ?? '';
    // 旧模板的 data 经常是题型码（包括 4），只在没有更强证据时当作题号。
    const ids = new Set([...markers, ...typeIds, selfId].filter(Boolean));
    if (explicit && /^\d+$/.test(data) && (modern || !ids.size)) ids.add(data);
    const confirmed = !invalidMarker && ids.size === 1 ? [...ids][0]! : '';
    const inferred =
      title &&
      hasAnswer &&
      (typeIds.size || (choices >= 2 && markers.size) || /^\d+$/.test(selfQid));
    if (explicit || strictId) {
      if (!titles.length && (hasChildren || !hasAnswer)) return;
    } else if (!inferred) return;
    // An outer wrapper needs local material and its own boundary once it surrounds another question.
    if (hasChildren && (!title || !hasAnswer)) return;
    const adapter =
      modern || title?.matches('.mark_name')
        ? 'modern'
        : legacy || title?.matches('.Zy_TItle')
          ? 'legacy'
          : undefined;
    return { id: confirmed, stem, adapter } as const;
  }

  /** Return owned answer nodes and associate rich fields with local declarations or editor chrome. */
  function candidateAnswers(
    element: Element,
    owns: (node: Element) => boolean,
  ) {
    const declared = new Set<string>();
    for (const script of element.querySelectorAll('script')) {
      if (!owns(script)) continue;
      for (const match of (script.textContent ?? '').matchAll(
        /\bUE\s*\.\s*getEditor\s*\(\s*(["'])((?:answer|textarea)\d+)\1/g,
      ))
        declared.add(match[2]!);
    }
    return [...element.querySelectorAll<HTMLElement>(textEntry)]
      .filter((node) => owns(node) && isAnswer(node))
      .map((node) => ({
        node,
        rich:
          node.tagName !== 'INPUT' &&
          (node.tagName === 'SCRIPT' ||
            node.id.startsWith('answerEditor') ||
            (node.tagName === 'DIV' && node.id.startsWith('textarea')) ||
            (node.tagName === 'TEXTAREA' &&
              /^(?:answer|textarea)\d+$/.test(node.id) &&
              (declared.has(node.id) ||
                ((node.hidden || node.style.display === 'none') &&
                  node.parentElement?.querySelectorAll('.edui-editor')
                    .length === 1)))),
      }));
  }

  /** Exclude independent child questions from the parent's stem, controls and editor bindings. */
  function makeRoot(
    element: Element,
    local: { id: string; stem?: Element; adapter?: QuestionRoot['adapter'] },
    childRoots: Element[],
  ): QuestionRoot {
    /** A question owns only its own nodes, even when another question is nested within it. */
    const owns = (node: Element) =>
      element.contains(node) &&
      !childRoots.some((child) => child.contains(node));
    return {
      element,
      ...local,
      childRoots,
      owns,
      answers: () => candidateAnswers(element, owns),
    };
  }

  /** Verify task and question ownership inside MAIN before accessing any UEditor instance. */
  async function accessEditors(
    key: string,
    action: 'read' | 'write',
    targets: EditorTarget[],
    layout: QuestionLayout,
  ) {
    const url = new URL(location.href);
    let parent = new URLSearchParams();
    try {
      if (doc.referrer) parent = new URL(doc.referrer).searchParams;
    } catch {
      /* The bound URL and form fields may still identify this task. */
    }
    /** Match the task URL, form or inherited frame identifiers used by the editor bridge. */
    const field = (names: string[]) =>
      names
        .map((name) => url.searchParams.get(name))
        .find((value) => value !== null) ??
      doc.querySelector<HTMLInputElement>(
        names.map((name) => `input[name="${name}"]`).join(','),
      )?.value;
    const course =
      field(['courseid', 'courseId']) ||
      parent.get('courseid') ||
      parent.get('courseId') ||
      '';
    const clazz =
      field(['clazzId', 'clazzid', 'classId']) ||
      parent.get('clazzid') ||
      parent.get('clazzId') ||
      parent.get('classId') ||
      '';
    const work = field(['workId', 'workid']);
    if (!work || `${course}:${clazz}:work:${work}` !== key)
      throw new Error('编辑器所属任务已变化');
    const ue = (window as any).UE;
    if (!ue?.getEditor || targets.length > 100)
      throw new Error('页面编辑器不可用');
    const byQuestion = new Map<string, Set<HTMLElement>>();
    const bound = targets.map((target) => {
      if (!/^(?:answerEditor|textarea|answer)\d+$/.test(target.id))
        throw new Error('编辑器 ID 无效');
      const root = layout.byId.get(target.questionId);
      const nodes = layout.elementsById.get(target.id);
      if (root && !byQuestion.has(target.questionId))
        byQuestion.set(
          target.questionId,
          new Set(
            root
              .answers()
              .filter(({ rich }) => rich)
              .map(({ node }) => node),
          ),
        );
      const node = nodes?.[0] as HTMLElement | undefined;
      if (
        !root ||
        !node ||
        nodes?.length !== 1 ||
        !byQuestion.get(target.questionId)?.has(node)
      )
        throw new Error('编辑器不属于当前题目');
      return { target, node, root };
    });
    const result: Record<string, EditorContent> = {};
    for (const { target, node, root } of bound) {
      const editor = ue.getEditor(target.id);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('编辑器初始化超时')),
          8000,
        );
        editor.ready(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (
        !node.isConnected ||
        !root.owns(node) ||
        doc.getElementById(target.id) !== node
      )
        throw new Error('编辑器不属于当前题目');
      if (action === 'write') {
        if (typeof target.value !== 'string' || target.value.length > 2000)
          throw new Error('填空内容无效');
        const escaped = target.value.replace(
          /[&<>"']/g,
          (char) =>
            ({
              '&': '&amp;',
              '<': '&lt;',
              '>': '&gt;',
              '"': '&quot;',
              "'": '&#39;',
            })[char]!,
        );
        editor.setContent(escaped.replace(/\n/g, '<br>'));
        editor.fireEvent('contentchange');
        editor.sync?.();
      }
      if (typeof editor.getContent !== 'function')
        throw new Error('无法读取编辑器正文');
      result[target.id] = {
        html: String(editor.getContent()),
        text: String(editor.getContentTxt?.() ?? '').trim(),
      };
    }
    return result;
  }
}

/** Determine the page adapter from resolved layout evidence and known page controls. */
export function questionAdapter(
  doc: Document,
  roots: QuestionRoot[],
  url: string,
): 'legacy' | 'modern' {
  const modern = doc.querySelector(
    '[onclick*="saveWork"],[onclick*="submitValidate"]',
  );
  const legacy = doc.querySelector(
    '[onclick*="noSubmit"],[onclick*="btnBlueSubmit"]',
  );
  if (modern && !legacy) return 'modern';
  if (legacy && !modern) return 'legacy';
  if (roots.some((root) => root.adapter === 'modern')) return 'modern';
  if (roots.some((root) => root.adapter === 'legacy')) return 'legacy';
  return /\/mooc2\/work\//.test(new URL(url).pathname) ? 'modern' : 'legacy';
}

/** Find descendants only inside the resolved question boundary. */
export function questionNodes<T extends Element = Element>(
  root: QuestionRoot,
  selector: string,
): T[] {
  return [...root.element.querySelectorAll<T>(selector)].filter(root.owns);
}
