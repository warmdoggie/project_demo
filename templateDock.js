(function exposeTemplateDock(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameTemplateDock = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  // ?v 用于绕开浏览器对旧数据的 immutable 缓存；数据更新时同步递增
  const SOURCE = "/assets/templates.json?v=3";
  const DOWNLOAD_URL = "/api/template-library/download";
  const REGION_URL = "/api/template-library/regions";
  const CATEGORY_URL = "/api/template-library/categories";
  const IMAGE_URL = "/api/template-library/images";
  const DELETE_URL = (id) => `${IMAGE_URL}/${encodeURIComponent(id)}`;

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
    let actionMessage = "";
    let actionError = false;
    let busyAction = "";
    let latestLoad = 0;
    let manifestSnapshot = "";
    let fetching = false;

    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    }

    function index(data, catalog = []) {
      const map = new Map();
      catalog.forEach((item) => {
        if (!item?.name) return;
        map.set(item.name, {
          name: item.name,
          count: 0,
          cats: new Map((item.categories || []).filter((category) => category?.name).map((category) => [category.name, {
            name: category.name,
            count: 0,
            row: category.row
          }]))
        });
      });
      data.forEach((t) => {
        if (!map.has(t.region)) map.set(t.region, { name: t.region, count: 0, cats: new Map() });
        const region = map.get(t.region);
        region.count += 1;
        const category = region.cats.get(t.category) || { name: t.category, count: 0 };
        category.count += 1;
        region.cats.set(t.category, category);
      });
      regions = Array.from(map.values()).map((r) => ({
        name: r.name, count: r.count,
        categories: Array.from(r.cats.values())
      }));
      if (!regions.some((region) => region.name === activeRegion)) activeRegion = regions[0]?.name || null;
      if (!currentRegion()?.categories.some((category) => category.name === activeCategory)) {
        activeCategory = currentRegion()?.categories[0]?.name || null;
      }
    }

    function currentRegion() { return regions.find((r) => r.name === activeRegion) || null; }
    function currentTemplates() {
      return templates.filter((t) => t.region === activeRegion && t.category === activeCategory);
    }

    async function loadTemplates({ region = activeRegion, category = activeCategory, quiet = false } = {}) {
      const requestId = ++latestLoad;
      let changed = false;
      fetching = true;
      if (!quiet) {
        loading = true;
        loadError = "";
        render();
      }
      try {
        const response = await fetch(`${SOURCE}&refresh=${Date.now()}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`模板库加载失败（${response.status}）`);
        const payload = await response.json();
        if (requestId !== latestLoad) return;
        const snapshot = JSON.stringify(payload);
        changed = snapshot !== manifestSnapshot || Boolean(loadError);
        manifestSnapshot = snapshot;
        loadError = "";
        templates = Array.isArray(payload?.templates) ? payload.templates : [];
        if (!quiet) {
          activeRegion = region;
          activeCategory = category;
        }
        index(templates, payload?.regions);
      } catch (error) {
        if (requestId === latestLoad && !quiet) loadError = error.message || String(error);
      } finally {
        if (requestId === latestLoad) {
          fetching = false;
          loading = false;
          if (!quiet || changed) {
            const scrollTop = container.querySelector(".single-conversation-dock-grid")?.scrollTop || 0;
            render();
            const grid = container.querySelector(".single-conversation-dock-grid");
            if (quiet && grid) grid.scrollTop = scrollTop;
          }
        }
      }
    }

    function syncLibrary() {
      if (document.hidden || busyAction || fetching || !container.getClientRects().length) return;
      void loadTemplates({ quiet: true });
    }

    async function requestJson(url, options) {
      const response = await fetch(url, options);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) {
        throw new Error(payload.error?.message || `操作失败（${response.status}）`);
      }
      return payload.data || {};
    }

    async function addRegion() {
      const name = window.prompt("请输入新的部位名称，例如：颈部");
      if (!name?.trim()) return;
      busyAction = "catalog";
      actionMessage = `正在新增部位“${name.trim()}”…`;
      actionError = false;
      render();
      try {
        await requestJson(REGION_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim() }) });
        await loadTemplates({ region: name.trim(), category: null });
        actionMessage = `已新增部位“${name.trim()}”`;
      } catch (error) {
        actionMessage = error.message || String(error);
        actionError = true;
      } finally {
        busyAction = "";
        render();
      }
    }

    async function addCategory() {
      if (!activeRegion) return;
      const name = window.prompt(`请输入“${activeRegion}”下的新品类名称，例如：唇膜`);
      if (!name?.trim()) return;
      busyAction = "catalog";
      actionMessage = `正在新增品类“${name.trim()}”…`;
      actionError = false;
      render();
      try {
        await requestJson(CATEGORY_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ region: activeRegion, name: name.trim() }) });
        await loadTemplates({ region: activeRegion, category: name.trim() });
        actionMessage = `已新增品类“${name.trim()}”`;
      } catch (error) {
        actionMessage = error.message || String(error);
        actionError = true;
      } finally {
        busyAction = "";
        render();
      }
    }

    async function uploadImages(files) {
      if (files.length > 8) {
        actionMessage = "一次最多上传 8 张图片，请分批选择";
        actionError = true;
        render();
        return;
      }
      if (!activeRegion || !activeCategory) {
        actionMessage = "请先选择或新增一个品类";
        actionError = true;
        render();
        return;
      }
      busyAction = "images";
      actionMessage = `正在向“${activeRegion} / ${activeCategory}”上传 ${files.length} 张图片…`;
      actionError = false;
      render();
      try {
        const body = new FormData();
        body.append("region", activeRegion);
        body.append("category", activeCategory);
        files.forEach((file) => body.append("files", file, file.name));
        const result = await requestJson(IMAGE_URL, { method: "POST", body });
        pickedIds.clear();
        await loadTemplates({ region: activeRegion, category: activeCategory });
        actionMessage = `已追加 ${result.added || files.length} 张，当前品类共 ${result.count || 0} 张`;
      } catch (error) {
        actionMessage = error.message || String(error);
        actionError = true;
      } finally {
        busyAction = "";
        render();
      }
    }

    async function deleteImage(template) {
      if (!window.confirm(`确定删除模板 #${template.id} 吗？删除后会同步移除原图、缩略图和 Excel 中的记录。`)) return;
      busyAction = "delete";
      actionMessage = `正在删除模板 #${template.id}…`;
      actionError = false;
      render();
      try {
        await requestJson(DELETE_URL(template.id), { method: "DELETE" });
        if (pickedIds.has(template.id)) {
          try { await onPick?.(template, false); } catch { /* library deletion still succeeds */ }
          pickedIds.delete(template.id);
        }
        await loadTemplates({ region: activeRegion, category: activeCategory });
        actionMessage = `已删除模板 #${template.id}`;
      } catch (error) {
        actionMessage = error.message || String(error);
        actionError = true;
      } finally {
        busyAction = "";
        render();
      }
    }

    function setExpanded(next) {
      if (expanded === next) return;
      expanded = next;
      render();
      if (expanded) syncLibrary();
    }

    function render() {
      container.innerHTML = "";
      container.className = "single-conversation-dock" + (expanded ? " is-expanded" : " is-collapsed");

      const head = el("header", "single-conversation-dock-head");
      head.addEventListener("click", () => setExpanded(!expanded));
      const grip = el("i", "single-conversation-dock-grip");
      grip.setAttribute("aria-hidden", "true");
      const title = el("strong", null, "公共垫图模板库");
      const sub = el("small", null, loading ? "加载中…" : (expanded
        ? `${templates.length} 张 · 全员共享维护 · 点击加入本次对话 · 上滚收起`
        : `${templates.length} 张 · 向下滚动或点击展开`));
      head.append(grip, title, sub);
      container.append(head);

      if (!expanded) return;

      const body = el("div", "single-conversation-dock-body");
      const toolbar = el("div", "single-conversation-dock-toolbar");
      const download = el("a", "single-conversation-dock-action", "下载完整 Excel");
      download.href = DOWNLOAD_URL;
      download.download = "垫图爆款素材.xlsx";
      download.addEventListener("click", (event) => event.stopPropagation());
      const addRegionButton = el("button", "single-conversation-dock-action", "新增部位");
      addRegionButton.type = "button";
      addRegionButton.disabled = Boolean(busyAction);
      addRegionButton.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!busyAction) void addRegion();
      });
      const addCategoryButton = el("button", "single-conversation-dock-action", "新增品类");
      addCategoryButton.type = "button";
      addCategoryButton.disabled = Boolean(busyAction) || !activeRegion;
      addCategoryButton.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!busyAction) void addCategory();
      });
      const uploadButton = el("button", "single-conversation-dock-action is-primary", busyAction === "images" ? "上传中…" : "上传当前品类图片");
      uploadButton.type = "button";
      uploadButton.disabled = Boolean(busyAction) || !activeCategory;
      uploadButton.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!busyAction) imageInput.click();
      });
      const imageInput = el("input", "single-conversation-dock-file");
      imageInput.type = "file";
      imageInput.multiple = true;
      imageInput.accept = "image/png,image/jpeg,image/webp,image/gif";
      imageInput.addEventListener("click", (event) => event.stopPropagation());
      imageInput.addEventListener("change", () => {
        const files = [...(imageInput.files || [])];
        imageInput.value = "";
        if (files.length) void uploadImages(files);
      });
      toolbar.append(download, addRegionButton, addCategoryButton, uploadButton, imageInput);
      if (actionMessage) toolbar.append(el("small", `single-conversation-dock-action-status${actionError ? " is-error" : ""}`, actionMessage));
      body.append(toolbar);

      if (loadError) {
        body.append(el("div", "single-conversation-dock-error", loadError));
        container.append(body);
        return;
      }
      if (loading) {
        body.append(el("div", "single-conversation-dock-empty", "正在读取模板索引…"));
        container.append(body);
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
        const card = el("article", "single-conversation-dock-card" + (pickedIds.has(t.id) ? " is-picked" : ""));
        const select = el("button", "single-conversation-dock-card-select");
        select.type = "button";
        card.title = `${t.region} / ${t.category} · 模板 ${t.seq}（#${t.id}）`;
        const img = el("img");
        img.src = t.thumbUrl || t.url;
        img.alt = card.title;
        img.loading = "lazy";
        select.append(img, el("span", "single-conversation-dock-card-id", `#${t.id}`), el("span", "single-conversation-dock-card-tick", "✓"));
        const deleteButton = el("button", "single-conversation-dock-card-delete", "×");
        deleteButton.type = "button";
        deleteButton.title = `删除模板 #${t.id}`;
        deleteButton.setAttribute("aria-label", deleteButton.title);
        deleteButton.disabled = Boolean(busyAction);
        deleteButton.addEventListener("click", (event) => {
          event.stopPropagation();
          if (!busyAction) void deleteImage(t);
        });
        card.append(select, deleteButton);
        select.addEventListener("click", async () => {
          select.disabled = true;
          card.classList.add("is-busy");
          try {
            const ok = await onPick?.(t, !pickedIds.has(t.id));
            if (ok !== false) {
              if (pickedIds.has(t.id)) pickedIds.delete(t.id); else pickedIds.add(t.id);
            }
          } catch (error) {
            // 失败时不改选中态，错误由调用方提示
          } finally {
            select.disabled = false;
            card.classList.remove("is-busy");
            card.classList.toggle("is-picked", pickedIds.has(t.id));
          }
        });
        grid.append(card);
      });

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

    render();
    void loadTemplates();
    window.addEventListener("focus", syncLibrary);
    document.addEventListener("visibilitychange", syncLibrary);
    setInterval(() => { if (expanded) syncLibrary(); }, 15000);

    return {
      refresh: () => loadTemplates({ quiet: true }),
      expand: () => setExpanded(true),
      collapse: () => setExpanded(false),
      syncPicked(ids) { pickedIds = new Set(ids); if (expanded) render(); }
    };
  }

  return { mount };
}));
