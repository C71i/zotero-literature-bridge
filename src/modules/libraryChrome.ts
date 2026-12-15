/** Small, reversible additions to Zotero's main library window. */
const windows = new Map<Window, () => void>();
const refreshActions = new Map<Window, () => void>();
let notifierID: string | undefined;

function topLevelIDs(ids: number[]) {
  return ids.filter((id) => Zotero.Items.get(id)?.isTopLevelItem());
}

function collectionCounts(libraryID: number) {
  const collections = Zotero.Collections.getByLibrary(libraryID, true);
  const byParent = new Map<number, Zotero.Collection[]>();
  for (const collection of collections) {
    const siblings = byParent.get(collection.parentID) || [];
    siblings.push(collection);
    byParent.set(collection.parentID, siblings);
  }
  const counts = new Map<number, number>();
  const visit = (collection: Zotero.Collection): Set<number> => {
    const ids = new Set(topLevelIDs(collection.getChildItems(true)));
    for (const child of byParent.get(collection.id) || []) {
      for (const id of visit(child)) ids.add(id);
    }
    counts.set(collection.id, ids.size);
    return ids;
  };
  for (const collection of collections) {
    if (!collection.parentID) visit(collection);
  }
  return counts;
}

export function installLibraryChrome(win: Window) {
  if (windows.has(win)) return;
  const doc = win.document;
  const tree = doc.getElementById("zotero-collections-tree");
  const toolbar = doc.getElementById("zotero-tabs-toolbar");
  if (!tree || !toolbar) return;

  const button = doc.createElementNS("http://www.w3.org/1999/xhtml", "button") as HTMLButtonElement;
  button.id = "literaturebridge-theme-toggle";
  button.type = "button";
  button.style.cssText = "margin:0 8px;padding:3px 7px;border:0;border-radius:6px;background:transparent;color:var(--fill-primary);font-size:21px;line-height:1;cursor:pointer;";
  const themePref = "browser.theme.toolbar-theme";
  const updateThemeButton = () => {
    const dark = Services.prefs.getIntPref(themePref, 2) === 0;
    button.textContent = dark ? "☀" : "☾";
    button.title = dark ? "切换为浅色模式" : "切换为深色模式";
    button.setAttribute("aria-label", button.title);
  };
  button.addEventListener("click", () => {
    Services.prefs.setIntPref(themePref, Services.prefs.getIntPref(themePref, 2) === 0 ? 1 : 0);
  });
  const prefObserver = { observe: updateThemeButton };
  Services.prefs.addObserver(themePref, prefObserver);
  updateThemeButton();
  toolbar.appendChild(button);

  const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.id = "literaturebridge-count-style";
  style.textContent = `
    #zotero-collections-tree .row.literaturebridge-counted { position: relative; }
    #zotero-collections-tree .row.literaturebridge-counted .cell.primary { padding-inline-end: 38px; }
    #zotero-collections-tree .literaturebridge-item-count {
      position: absolute; inset-inline-end: 10px; top: 50%; transform: translateY(-50%);
      color: var(--fill-secondary); font-variant-numeric: tabular-nums;
      pointer-events: none;
    }
  `;
  doc.documentElement?.appendChild(style);

  let refreshTimer: number | undefined;
  let needsRefresh = true;
  let countsByLibrary = new Map<number, Map<number, number>>();
  let libraryTotals = new Map<number, number>();
  const otherCounts = new Map<string, number>();
  const draw = async () => {
    if (!windows.has(win)) return;
    const view = (win as _ZoteroTypes.MainWindow).ZoteroPane?.collectionsView;
    if (!view) return;
    const rows = Array.from(tree.querySelectorAll('.row[id^="collection-tree-row-"]')) as HTMLElement[];
    const libraryIDs = new Set<number>();
    for (const element of rows) {
      const index = Number(element.id.slice("collection-tree-row-".length));
      const row = view.getRow(index);
      if ((row?.isCollection() || row?.isLibrary()) && row.ref?.libraryID) libraryIDs.add(row.ref.libraryID);
    }
    if ([...libraryIDs].some((id) => !countsByLibrary.has(id) || !libraryTotals.has(id))) needsRefresh = true;
    if (needsRefresh) {
      const nextCounts = new Map<number, Map<number, number>>();
      const nextTotals = new Map<number, number>();
      for (const libraryID of libraryIDs) {
        nextCounts.set(libraryID, collectionCounts(libraryID));
        nextTotals.set(libraryID, (await Zotero.Items.getAll(libraryID, true, false, true)).length);
      }
      countsByLibrary = nextCounts;
      libraryTotals = nextTotals;
      otherCounts.clear();
      needsRefresh = false;
    }
    if (!windows.has(win)) return;
    for (const element of rows) {
      const index = Number(element.id.slice("collection-tree-row-".length));
      const row = view.getRow(index);
      let count: number | undefined;
      if (row?.isCollection()) count = countsByLibrary.get(row.ref.libraryID)?.get(row.ref.id);
      else if (row?.isLibrary()) count = libraryTotals.get(row.ref.libraryID);
      else if (row && (row.isSearch() || row.isDuplicates() || row.isUnfiled() || row.isRetracted() || row.isPublications() || row.isTrash())) {
        count = otherCounts.get(row.id);
        if (count === undefined) {
          try {
            const items = await row.getItems();
            count = items.filter((item) => typeof item === "object" && item !== null && typeof (item as Zotero.Item).isTopLevelItem === "function" && (item as Zotero.Item).isTopLevelItem()).length;
            otherCounts.set(row.id, count);
          } catch (error) {
            Zotero.debug(`Literature Bridge: couldn't count ${row.id}: ${String(error)}`);
          }
        }
      }
      const badge = element.querySelector<HTMLElement>(".literaturebridge-item-count");
      if (count === undefined || element.classList.contains("editing")) {
        badge?.remove();
        element.classList.remove("literaturebridge-counted");
      } else {
        if (!badge) {
          const span = doc.createElementNS("http://www.w3.org/1999/xhtml", "span");
          span.className = "literaturebridge-item-count";
          element.appendChild(span);
        }
        element.classList.add("literaturebridge-counted");
        const current = element.querySelector<HTMLElement>(".literaturebridge-item-count");
        if (current && current.textContent !== String(count)) current.textContent = String(count);
      }
    }
  };
  const schedule = () => {
    win.clearTimeout(refreshTimer);
    refreshTimer = win.setTimeout(() => void draw().catch((e) => Zotero.logError(e)), 100);
  };
  refreshActions.set(win, () => { needsRefresh = true; schedule(); });
  const observer = new win.MutationObserver(schedule);
  observer.observe(tree, { childList: true, subtree: true });
  tree.addEventListener("literaturebridge-refresh", schedule);
  windows.set(win, () => {
    observer.disconnect();
    win.clearTimeout(refreshTimer);
    refreshActions.delete(win);
    Services.prefs.removeObserver(themePref, prefObserver);
    tree.removeEventListener("literaturebridge-refresh", schedule);
    button.remove();
    style.remove();
    tree.querySelectorAll(".literaturebridge-item-count").forEach((node: Element) => node.remove());
    tree.querySelectorAll(".literaturebridge-counted").forEach((node: Element) => node.classList.remove("literaturebridge-counted"));
  });
  if (!notifierID) notifierID = Zotero.Notifier.registerObserver({ notify: () => {
    for (const refresh of refreshActions.values()) refresh();
  } }, ["item", "collection", "collection-item"]);
  schedule();
}

export function uninstallLibraryChrome(win?: Window) {
  for (const [window, cleanup] of windows) {
    if (win && window !== win) continue;
    cleanup();
    windows.delete(window);
  }
  if (!windows.size && notifierID) {
    Zotero.Notifier.unregisterObserver(notifierID);
    notifierID = undefined;
  }
}
