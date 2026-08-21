(function commerceDashboardModule(globalScope) {
  function formatMetric(value) {
    if (value === null || value === undefined || value === "") return "—";
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return String(value);
    return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(numeric);
  }

  function statusCopy(status) {
    return ({
      permission_missing: "缺少接口权限",
      success: "同步成功",
      partial: "部分指标同步失败",
      failed: "同步失败",
      running: "正在同步"
    })[status] || "尚未同步";
  }

  function priceLabel(metric = {}) {
    return metric.metricDefinition === "temu_supply_price" ? "当前供货价" : "价格";
  }

  function canTriggerSync(user) {
    return user?.role === "admin";
  }

  function canWrite(user) {
    return ["admin", "operator"].includes(user?.role);
  }

  function createLatestRequestGate() {
    let current = 0;
    return {
      next() { current += 1; return current; },
      isCurrent(id) { return id === current; }
    };
  }

  function option(select, value, label) {
    const item = document.createElement("option");
    item.value = value;
    item.textContent = label;
    select.append(item);
  }

  function sum(rows, field) {
    const values = rows.map((row) => row[field]).filter((value) => value !== null && value !== undefined);
    return values.length ? values.reduce((total, value) => total + Number(value), 0) : null;
  }

  function calculateTrafficSummary(rows = []) {
    const impressions = sum(rows, "impressions");
    const clicks = sum(rows, "clicks");
    const visitors = sum(rows, "visitors");
    const addToCartUsers = sum(rows, "addToCartUsers");
    const allPaidBuyers = sum(rows, "allPaidBuyers");
    const rate = (numerator, denominator) => (
      numerator === null || denominator === null || denominator === 0
        ? null
        : numerator / denominator
    );
    return {
      impressions,
      clickThroughRate: rate(clicks, impressions),
      addToCartRate: rate(addToCartUsers, visitors),
      visitorConversionRate: rate(allPaidBuyers, visitors)
    };
  }

  function formatPercent(value) {
    return value === null || value === undefined
      ? "—"
      : new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 }).format(value);
  }

  function currentPrice(prices, today) {
    return [...(prices || [])].reverse().find((price) => (
      price.effectiveFrom <= today && (!price.effectiveTo || price.effectiveTo >= today)
    )) || null;
  }

  function renderTrend(svg, rows) {
    svg.replaceChildren();
    svg.setAttribute("viewBox", "0 0 760 240");
    const values = rows.map((row) => row.unitSales).filter((value) => value !== null && value !== undefined);
    if (!values.length) {
      const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
      text.setAttribute("x", "380"); text.setAttribute("y", "120"); text.setAttribute("text-anchor", "middle");
      text.textContent = "当前日期范围没有销量数据";
      svg.append(text);
      return;
    }
    const maximum = Math.max(1, ...values.map(Number));
    const points = rows.map((row, index) => {
      const x = 35 + (rows.length === 1 ? 0 : index * 690 / (rows.length - 1));
      const y = row.unitSales === null || row.unitSales === undefined ? null : 205 - Number(row.unitSales) / maximum * 165;
      return { ...row, x, y };
    });
    const path = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    path.setAttribute("points", points.filter((point) => point.y !== null).map((point) => `${point.x},${point.y}`).join(" "));
    path.setAttribute("class", "commerce-trend-line");
    path.setAttribute("fill", "none");
    svg.append(path);
    for (const point of points) {
      if (point.y === null) continue;
      const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      circle.setAttribute("cx", String(point.x)); circle.setAttribute("cy", String(point.y));
      circle.setAttribute("r", point.mainImageChanged ? "7" : "4");
      circle.setAttribute("class", point.mainImageChanged ? "commerce-change-point" : "commerce-data-point");
      circle.setAttribute("aria-label", `${point.sourceDate}，销量 ${point.unitSales}${point.mainImageChanged ? "，主图已切换" : ""}`);
      svg.append(circle);
    }
  }

  function mount({ root, request, getCurrentUser = () => null }) {
    if (!root) throw new TypeError("Commerce dashboard root is required");
    const gate = createLatestRequestGate();
    const elements = {
      fixture: root.querySelector("#commerceFixtureBanner"),
      store: root.querySelector("#commerceStoreFilter"),
      listing: root.querySelector("#commerceListingFilter"),
      from: root.querySelector("#commerceFromFilter"),
      to: root.querySelector("#commerceToFilter"),
      sync: root.querySelector("#commerceSyncNow"),
      status: root.querySelector("#commerceSyncStatus"),
      price: root.querySelector("#commerceKpiPrice"),
      units: root.querySelector("#commerceKpiUnits"),
      orders: root.querySelector("#commerceKpiOrders"),
      amount: root.querySelector("#commerceKpiAmount"),
      impressions: root.querySelector("#commerceKpiImpressions"),
      clickRate: root.querySelector("#commerceKpiClickRate"),
      cartRate: root.querySelector("#commerceKpiCartRate"),
      conversionRate: root.querySelector("#commerceKpiConversionRate"),
      trend: root.querySelector("#commerceTrendChart"),
      timeline: root.querySelector("#commerceMainImageTimeline"),
      writePanel: root.querySelector("#commerceWritePanel"),
      deployForm: root.querySelector("#commerceDeploymentForm"),
      mappingForm: root.querySelector("#commerceMappingForm"),
      feedback: root.querySelector("#commerceActionFeedback")
    };
    let status = null;
    let stores = [];
    let listings = [];

    function setDefaults() {
      const today = new Date();
      const to = today.toISOString().slice(0, 10);
      const fromDate = new Date(today.getTime());
      fromDate.setUTCDate(fromDate.getUTCDate() - 29);
      if (!elements.to.value) elements.to.value = to;
      if (!elements.from.value) elements.from.value = fromDate.toISOString().slice(0, 10);
    }

    function renderSelectors() {
      const storeValue = elements.store.value;
      elements.store.replaceChildren();
      option(elements.store, "", "全部店铺");
      stores.forEach((store) => option(elements.store, store.id, store.name));
      elements.store.value = stores.some((store) => store.id === storeValue) ? storeValue : "";

      const listingValue = elements.listing.value;
      const visible = listings.filter((listing) => !elements.store.value || listing.storeId === elements.store.value);
      elements.listing.replaceChildren();
      option(elements.listing, "", "选择 Temu SPU");
      visible.forEach((listing) => option(
        elements.listing,
        listing.id,
        `${listing.platformSpu} · ${listing.title}`
      ));
      elements.listing.value = visible.some((listing) => listing.id === listingValue)
        ? listingValue
        : (visible[0]?.id || "");
    }

    function renderDashboard(dashboard) {
      const today = elements.to.value;
      const price = currentPrice(dashboard.supplyPrices, today);
      elements.price.textContent = price ? `${formatMetric(price.price)} ${price.currency}` : "—";
      elements.units.textContent = formatMetric(sum(dashboard.daily, "unitSales"));
      elements.orders.textContent = formatMetric(sum(dashboard.daily, "orderCount"));
      const amount = sum(dashboard.daily, "salesAmount");
      elements.amount.textContent = amount === null ? "—" : `${formatMetric(amount)} ${dashboard.daily.find((row) => row.currency)?.currency || ""}`.trim();
      const traffic = calculateTrafficSummary(dashboard.traffic || []);
      elements.impressions.textContent = formatMetric(traffic.impressions);
      elements.clickRate.textContent = formatPercent(traffic.clickThroughRate);
      elements.cartRate.textContent = formatPercent(traffic.addToCartRate);
      elements.conversionRate.textContent = formatPercent(traffic.visitorConversionRate);
      renderTrend(elements.trend, dashboard.daily || []);
      elements.timeline.replaceChildren();
      for (const deployment of dashboard.deployments || []) {
        const item = document.createElement("li");
        const source = deployment.sourceType === "frame_generated" ? "系统生成图" : "自行上传图";
        item.textContent = `${deployment.effectiveFrom.slice(0, 16).replace("T", " ")} · ${source}${deployment.effectiveTo ? `（至 ${deployment.effectiveTo.slice(0, 10)}）` : "（当前）"}`;
        elements.timeline.append(item);
      }
      if (!elements.timeline.children.length) {
        const empty = document.createElement("li"); empty.textContent = "尚未登记主图使用记录"; elements.timeline.append(empty);
      }
    }

    async function loadDashboard() {
      const listingId = elements.listing.value;
      if (!listingId) return;
      const requestId = gate.next();
      elements.status.textContent = "加载经营数据…";
      try {
        const response = await request(`/api/commerce/listings/${encodeURIComponent(listingId)}/dashboard?from=${encodeURIComponent(elements.from.value)}&to=${encodeURIComponent(elements.to.value)}`);
        if (!gate.isCurrent(requestId)) return;
        renderDashboard(response.dashboard);
        elements.status.textContent = statusCopy("success");
      } catch (error) {
        if (!gate.isCurrent(requestId)) return;
        elements.status.textContent = error?.message || "经营数据加载失败";
      }
    }

    async function open() {
      setDefaults();
      elements.writePanel.hidden = !canWrite(getCurrentUser());
      elements.sync.hidden = !canTriggerSync(getCurrentUser());
      const [statusData, storeData, listingData] = await Promise.all([
        request("/api/commerce/status"),
        request("/api/commerce/stores"),
        request("/api/commerce/listings")
      ]);
      status = statusData;
      stores = storeData.stores || [];
      listings = listingData.listings || [];
      elements.fixture.hidden = status.isTestData !== true;
      renderSelectors();
      elements.status.textContent = status.isTestData ? "测试数据 · 不代表真实店铺表现" : "等待选择商品";
      await loadDashboard();
    }

    elements.store.addEventListener("change", () => { renderSelectors(); void loadDashboard(); });
    elements.listing.addEventListener("change", () => void loadDashboard());
    elements.from.addEventListener("change", () => void loadDashboard());
    elements.to.addEventListener("change", () => void loadDashboard());
    elements.sync.addEventListener("click", async () => {
      elements.sync.disabled = true;
      try {
        await request("/api/commerce/sync-runs", {
          method: "POST",
          body: JSON.stringify({ scope: "all", from: elements.from.value, to: elements.to.value })
        });
        elements.status.textContent = "同步完成";
        await open();
      } catch (error) {
        elements.status.textContent = error?.message || "同步失败";
      } finally {
        elements.sync.disabled = false;
      }
    });
    elements.mappingForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = new FormData(elements.mappingForm);
      try {
        await request(`/api/commerce/listings/${encodeURIComponent(elements.listing.value)}/mapping`, {
          method: "PATCH",
          body: JSON.stringify({ productCardId: form.get("productCardId"), productSkuId: form.get("productSkuId") || null })
        });
        elements.feedback.textContent = "商品映射已保存";
      } catch (error) { elements.feedback.textContent = error?.message || "商品映射失败"; }
    });
    elements.deployForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = new FormData(elements.deployForm);
      const sourceType = form.get("sourceType");
      try {
        await request(`/api/commerce/listings/${encodeURIComponent(elements.listing.value)}/main-image-deployments`, {
          method: "POST",
          body: JSON.stringify({
            sourceType,
            generatedVersionId: sourceType === "frame_generated" ? form.get("imageId") : null,
            productImageId: sourceType === "user_upload" ? form.get("imageId") : null,
            effectiveFrom: new Date(form.get("effectiveFrom")).toISOString(),
            confirmedLive: form.get("confirmedLive") === "on",
            operatorNote: form.get("operatorNote") || null
          })
        });
        elements.feedback.textContent = "主图使用记录已保存";
        await loadDashboard();
      } catch (error) { elements.feedback.textContent = error?.message || "主图记录保存失败"; }
    });

    return { open, loadDashboard };
  }

  const api = { calculateTrafficSummary, canTriggerSync, createLatestRequestGate, formatMetric, mount, priceLabel, statusCopy };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (globalScope) globalScope.FrameCommerceDashboard = api;
})(typeof window !== "undefined" ? window : globalThis);
