export const ownedTabs = new Set<number>();

// Only actual creations by a learning or task queue grant permission to close.
export const queueOpenedTabs = new Set<number>();
const retiringTabs = new Set<number>();
const RETIREABLE_STAGES = new Set(['submitted', 'draft-saved']);

/** Only retire task tabs whose answers were verified submitted or draft-saved. */
export function canRetireTaskTab(item: {
  ownedTab?: boolean;
  tabId?: number;
  stage: string;
}): boolean {
  return Boolean(
    item.ownedTab &&
    item.tabId !== undefined &&
    RETIREABLE_STAGES.has(item.stage),
  );
}

/** Retire a queue-created tab after its replacement or final check is ready. */
export async function retireQueueTab(tabId: number): Promise<void> {
  if (!queueOpenedTabs.delete(tabId)) return;
  retiringTabs.add(tabId);
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // The tab may have been closed manually before the remove call.
    retiringTabs.delete(tabId);
  } finally {
    ownedTabs.delete(tabId);
  }
}

/** Clear tab ownership and report whether the queue requested the removal. */
export function forgetRemovedTab(tabId: number): boolean {
  ownedTabs.delete(tabId);
  queueOpenedTabs.delete(tabId);
  return retiringTabs.delete(tabId);
}
