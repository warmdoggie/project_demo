function safeBrowserStorage(browserGlobal) {
  try {
    return browserGlobal?.localStorage;
  } catch (_) {
    return undefined;
  }
}

function createInputHistoryStore({
  storage,
  storageKey = "frame-suite-input-history-v1",
  getIdentityKey = () => "guest",
  limit = 10
} = {}) {
  let entries = {};
  let loadedStorageKey = "";

  function currentStorageKey() {
    return `${storageKey}:${String(getIdentityKey() || "guest")}`;
  }

  function loadCurrentIdentity() {
    const nextStorageKey = currentStorageKey();
    if (loadedStorageKey === nextStorageKey) return;
    loadedStorageKey = nextStorageKey;
    entries = {};
    try {
      const parsed = JSON.parse(storage?.getItem(loadedStorageKey) || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) entries = parsed;
    } catch (_) {
      entries = {};
    }
  }

  function valuesFor(fieldId) {
    loadCurrentIdentity();
    return Array.isArray(entries[fieldId])
      ? entries[fieldId].filter((value) => typeof value === "string" && value.trim()).slice(0, limit)
      : [];
  }

  function persist() {
    try {
      storage?.setItem(loadedStorageKey || currentStorageKey(), JSON.stringify(entries));
    } catch (_) {
      // Browser privacy settings may block storage; in-memory history still works for this page.
    }
  }

  function list(fieldId) {
    return [...valuesFor(fieldId)];
  }

  function add(fieldId, rawValue) {
    const value = String(rawValue || "").trim();
    if (!fieldId || !value) return list(fieldId);
    const currentValues = valuesFor(fieldId);
    entries[fieldId] = [value, ...currentValues.filter((item) => item !== value)].slice(0, limit);
    persist();
    return list(fieldId);
  }

  function remove(fieldId, value) {
    const currentValues = valuesFor(fieldId);
    entries[fieldId] = currentValues.filter((item) => item !== value);
    persist();
    return list(fieldId);
  }

  return { add, list, remove };
}

function mountInputHistories(root, { fieldIds = [], storage, storageKey, getIdentityKey, limit } = {}) {
  if (!root) return null;
  const doc = root.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!doc) return null;
  const store = createInputHistoryStore({ storage, storageKey, getIdentityKey, limit });
  const controls = new Map();

  function setPanelOpen(control, open) {
    control.panel.hidden = !open;
    control.toggle.setAttribute("aria-expanded", String(open));
  }

  function closeAll(exceptFieldId = "") {
    controls.forEach((control, fieldId) => {
      if (fieldId !== exceptFieldId) setPanelOpen(control, false);
    });
  }

  function render(fieldId) {
    const control = controls.get(fieldId);
    if (!control) return;
    const values = store.list(fieldId);
    control.panel.replaceChildren();
    values.forEach((value) => {
      const row = doc.createElement("div");
      row.className = "input-history-item";
      const choose = doc.createElement("button");
      choose.type = "button";
      choose.className = "input-history-value";
      choose.textContent = value;
      choose.title = value;
      choose.addEventListener("click", () => {
        control.field.value = value;
        store.add(fieldId, value);
        render(fieldId);
        const EventConstructor = doc.defaultView?.Event || (typeof Event === "function" ? Event : null);
        if (EventConstructor) {
          control.field.dispatchEvent(new EventConstructor("input", { bubbles: true }));
          control.field.dispatchEvent(new EventConstructor("change", { bubbles: true }));
        }
        control.field.focus();
        setPanelOpen(control, false);
      });
      const remove = doc.createElement("button");
      remove.type = "button";
      remove.className = "input-history-delete";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `删除历史记录：${value}`);
      remove.title = "删除这条历史记录";
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        store.remove(fieldId, value);
        render(fieldId);
        if (store.list(fieldId).length === 0) setPanelOpen(control, false);
      });
      row.append(choose, remove);
      control.panel.append(row);
    });
    control.toggle.disabled = values.length === 0;
    control.toggle.setAttribute("aria-expanded", String(!control.panel.hidden));
  }

  fieldIds.forEach((fieldId) => {
    const field = root.querySelector(`#${fieldId}`);
    if (!field || field.dataset.inputHistoryMounted === "true" || !field.parentNode) return;
    field.dataset.inputHistoryMounted = "true";
    field.setAttribute("autocomplete", "off");
    const wrapper = doc.createElement("div");
    wrapper.className = "input-history-control";
    field.parentNode.insertBefore(wrapper, field);
    wrapper.append(field);

    const toggle = doc.createElement("button");
    toggle.type = "button";
    toggle.className = "input-history-toggle";
    toggle.textContent = "历史";
    toggle.title = "查看历史记录";
    toggle.setAttribute("aria-label", "查看历史记录");
    const panel = doc.createElement("div");
    panel.className = "input-history-panel";
    panel.hidden = true;
    wrapper.append(toggle, panel);

    const open = () => {
      render(fieldId);
      if (store.list(fieldId).length === 0) return;
      closeAll(fieldId);
      setPanelOpen(control, true);
    };
    const control = { field, panel, toggle, wrapper };
    controls.set(fieldId, control);
    field.addEventListener("focus", open);
    field.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setPanelOpen(control, false);
    });
    toggle.addEventListener("click", () => {
      if (panel.hidden) open();
      else setPanelOpen(control, false);
    });
    render(fieldId);
  });

  doc.addEventListener("click", (event) => {
    if (![...controls.values()].some((control) => control.wrapper.contains(event.target))) closeAll();
  });

  return {
    recordAll() {
      controls.forEach(({ field }, fieldId) => store.add(fieldId, field.value));
      controls.forEach((_, fieldId) => render(fieldId));
    },
    store
  };
}

if (typeof module === "object" && module.exports) {
  module.exports = { createInputHistoryStore, mountInputHistories, safeBrowserStorage };
}

if (typeof window !== "undefined") {
  window.FrameInputHistory = { createInputHistoryStore, mountInputHistories, safeBrowserStorage };
}
