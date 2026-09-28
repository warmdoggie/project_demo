(function exposeTemplateDock(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameTemplateDock = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  // ?v 用于绕开浏览器对旧数据的 immutable 缓存；数据更新时同步递增
  const SOURCE = "/assets/templates.json?v=3";

  function mount({ containerId = "singleConversationTemplateDock", onPick } = {}) {
    const container = document.getElementById(containerId);
    if (!container) return { refresh: () => {} };

    let templates = [];
    let regions = [];           // [{name, count, categories:[{name,count}]}]
    let activeRegion = null;
    let activeCategory = null;
    let pickedIds = new Set();
    let expanded = false;       // 默认收起：只留一条细柄，不占对话区空间
    let loading = true;
    let loadError = "";

    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    }

    function index(data) {
      const map = new Map();
      data.forEach((t) => {
        if (!map.has(t.region)) map.set(t.region, { name: t.region, count: 0, cats: new Map() });
        const region = map.get(t.region);
        region.count += 1;
        region.cats.set(t.category, (region.cats.get(t.category) || 0) + 1);
      });
      regions = Array.from(map.values()).map((r) => ({
        name: r.name, count: r.count,
        categories: Array.from(r.cats, ([name, count]) => ({ name, count }))
      }));
      activeRegion = regions[0]?.name || null;
    }

    function currentRegion() { return regions.find((r) => r.name === activeRegion) || null; }
    function currentTemplates() {
      return templates.filter((t) => t.region === activeRegion && t.category === activeCategory);
    }

    function setExpanded(next) {
      if (expanded === next) return;
      expanded = next;
      render();
    }

    function render() {
      container.innerHTML = "";
      container.className = "single-conversation-dock" + (expanded ? " is-expanded" : " is-collapsed");

      const head = el("header", "single-conversation-dock-head");
      head.addEventListener("click", () => setExpanded(!expanded));
      const grip = el("i", "single-conversation-dock-grip");
      grip.setAttribute("aria-hidden", "true");
      const title = el("strong", null, "垫图模板库");
      const sub = el("small", null, loading ? "加载中…" : (expanded
        ? `${templates.length} 张爆款参考 · 点击加入本次对话 · 上滚收起`
        : `${templates.length} 张 · 向下滚动或点击展开`));
      head.append(grip, title, sub);
      container.append(head);

      if (!expanded) return;

      if (loadError) {
        container.append(el("div", "single-conversation-dock-error", loadError));
        return;
      }

      const tabs = el("nav", "single-conversation-dock-regions");
      tabs.setAttribute("aria-label", "部位");
      regions.forEach((r) => {
        const tab = el("button", "single-conversation-dock-region" + (r.name === activeRegion ? " is-active" : ""));
        tab.type = "button";
        tab.append(el("span", null, r.name));
        tab.append(el("em", null, String(r.count)));
        tab.addEventListener("click", () => {
          activeRegion = r.name;
          activeCategory = r.categories[0]?.name || null;
          render();
        });
        tabs.append(tab);
      });

      const region = currentRegion();
      const chips = el("div", "single-conversation-dock-cats");
      chips.setAttribute("aria-label", "品类");
      (region?.categories || []).forEach((c) => {
        const chip = el("button", "single-conversation-dock-cat" + (c.name === activeCategory ? " is-active" : ""));
        chip.type = "button";
        chip.append(el("span", null, c.name));
        chip.append(el("em", null, String(c.count)));
        chip.addEventListener("click", () => { activeCategory = c.name; render(); });
        chips.append(chip);
      });

      const grid = el("div", "single-conversation-dock-grid");
      const list = currentTemplates();
      if (!list.length) {
        grid.append(el("p", "single-conversation-dock-empty", "该品类还没有可用素材，先挑别的品类试试。"));
      }
      list.forEach((t) => {
        const card = el("button", "single-conversation-dock-card" + (pickedIds.has(t.id) ? " is-picked" : ""));
        card.type = "button";
        card.title = `${t.region} / ${t.category} · 模板 ${t.seq}（#${t.id}）`;
        const img = el("img");
        img.src = t.thumbUrl || t.url;
        img.alt = card.title;
        img.loading = "lazy";
        card.append(img, el("span", "single-conversation-dock-card-id", `#${t.id}`), el("span", "single-conversation-dock-card-tick", "✓"));
        card.addEventListener("click", async () => {
          card.disabled = true;
          card.classList.add("is-busy");
          try {
            const ok = await onPick?.(t, !pickedIds.has(t.id));
            if (ok !== false) {
              if (pickedIds.has(t.id)) pickedIds.delete(t.id); else pickedIds.add(t.id);
            }
          } catch (error) {
            // 失败时不改选中态，错误由调用方提示
          } finally {
            card.disabled = false;
            card.classList.remove("is-busy");
            card.classList.toggle("is-picked", pickedIds.has(t.id));
          }
        });
        grid.append(card);
      });

      const body = el("div", "single-conversation-dock-body");
      body.append(tabs, chips, grid);
      container.append(body);

      // 品类 chip 条：滚轮纵向滚动转横向
      chips.addEventListener("wheel", (event) => {
        if (!event.deltaY) return;
        event.preventDefault();
        chips.scrollLeft += event.deltaY;
      }, { passive: false });
    }

    // 展开状态下，在模板库任意区域向上滚（网格已滚到顶时）→ 收起，把空间还给对话区。
    // 用捕获阶段统一处理，避免鼠标停在 tab/chip 上时收不起来。
    container.addEventListener("wheel", (event) => {
      if (!expanded || event.deltaY >= 0) return;
      const grid = container.querySelector(".single-conversation-dock-grid");
      const chips = container.querySelector(".single-conversation-dock-cats");
      if (grid && event.target !== chips && !chips?.contains(event.target) && grid.scrollTop > 0) return;
      if (chips && chips.contains(event.target) && chips.scrollLeft > 0) return;
      event.preventDefault();
      setExpanded(false);
    }, { passive: false });

    // 对话框/页面区域往下滚 → 展开模板库（不需要先点到细柄）
    const view = container.closest(".single-conversation-view") || document;
    view.addEventListener("wheel", (event) => {
      if (expanded || event.deltaY <= 0 || loadError) return;
      const thread = view.querySelector?.("#singleConversationThread");
      const atBottom = !thread || thread.scrollTop + thread.clientHeight >= thread.scrollHeight - 4;
      if (atBottom) { event.preventDefault(); setExpanded(true); }
    }, { passive: false });

    // 对话框侧删除某张垫图后（点 ×），同步取消卡片选中态
    document.addEventListener("conversationcontextchange", (event) => {
      const names = new Set(event.detail?.names || []);
      let changed = false;
      pickedIds.forEach((id) => {
        if (!names.has(`垫图模板-${id}.webp`)) { pickedIds.delete(id); changed = true; }
      });
      if (changed && expanded) render();
    });

    fetch(SOURCE)
      .then((res) => { if (!res.ok) throw new Error(`模板库加载失败（${res.status}）`); return res.json(); })
      .then((payload) => {
        templates = Array.isArray(payload?.templates) ? payload.templates : [];
        index(templates);
        activeCategory = currentRegion()?.categories[0]?.name || null;
        loading = false;
        render();
      })
      .catch((error) => {
        loading = false;
        loadError = error.message || String(error);
        render();
      });

    return {
      refresh: render,
      expand: () => setExpanded(true),
      collapse: () => setExpanded(false),
      syncPicked(ids) { pickedIds = new Set(ids); if (expanded) render(); }
    };
  }

  return { mount };
}));
