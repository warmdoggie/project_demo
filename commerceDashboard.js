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
      running: "正在同步",
      queued: "等待固定采集机",
      claimed: "固定采集机正在刷新",
      succeeded: "数据刷新成功"
    })[status] || "尚未同步";
  }

  function priceLabel(metric = {}) {
    return metric.metricDefinition === "temu_supply_price" ? "当前供货价" : "价格";
  }

  function canTriggerSync(user) {
    return user?.role === "admin";
  }

  function canRequestTrafficRefresh(user) {
    return Boolean(user);
  }

  function shouldPollTrafficRefresh(status) {
    return status === "queued" || status === "claimed";
  }

  function trafficRefreshStatusPath(requestId) {
    return `/api/commerce/traffic-refresh-requests/${encodeURIComponent(requestId)}`;
  }

  function productPerformancePath(from, to) {
    return `/api/commerce/product-performance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  }

  function normalizeSpuInput(value) {
    return [...new Set(String(value || "").split(/[\s,，;；]+/).map((item) => item.trim()).filter(Boolean))];
  }

  function filterProductPerformanceRows(rows = [], { savedSpus = [] } = {}) {
    const platformSpus = new Set(savedSpus.map((spu) => String(spu || "").trim()).filter(Boolean));
    if (!platformSpus.size) return [];
    return rows.filter((row) => platformSpus.has(String(row.platformSpu || "").trim()));
  }

  function indexSpuSubscriptions(entries = []) {
    return new Map(entries
      .filter((item) => item && item.platformSpu)
      .map((item) => [String(item.platformSpu), {
        platformSpu: String(item.platformSpu),
        visibility: item.visibility === "private" ? "private" : "shared",
        isMine: item.isMine !== false
      }]));
  }

  function resolveSpuVisibility(sharedChecked) {
    return sharedChecked === false ? "private" : "shared";
  }

  function subscriptionLabel(subscription) {
    if (!subscription) return null;
    if (!subscription.isMine) return { text: "他人共享", title: "该 SPU 由其他用户导入并共享，你无法删除" };
    if (subscription.visibility === "shared") return { text: "共享中", title: "该 SPU 已共享给所有用户，删除会同时影响其他用户" };
    return null;
  }

  function trafficRefreshRequestOptions(input) {
    if (!input) return { method: "POST", body: {} };
    const { spusText = "", from = null, to = null } = input;
    return {
      method: "POST",
      body: {
        platformSpus: normalizeSpuInput(spusText),
        requestedFrom: from,
        requestedTo: to
      }
    };
  }

  function apiRequestOptions(method, body) {
    return { method, body };
  }

  function buildProductPerformanceRows(rows = []) {
    const rate = (numerator, denominator) => (
      numerator === null || numerator === undefined || denominator === null
      || denominator === undefined || Number(denominator) === 0
        ? null
        : Number(numerator) / Number(denominator)
    );
    return rows.map((row) => ({
      ...row,
      clickThroughRate: rate(row.clicks, row.impressions),
      addToCartRate: rate(row.addToCartUsers, row.visitors),
      visitorConversionRate: rate(row.allPaidBuyers, row.visitors)
    }));
  }

  function shortProductTitle(value, limit = 10) {
    const characters = Array.from(String(value || "").trim());
    return characters.length > limit ? `${characters.slice(0, limit).join("")}…` : characters.join("");
  }

  function productPerformanceCellValues(row) {
    return [
      row.platformSpu,
      shortProductTitle(row.title) || "—",
      `${row.storeName || "—"} / ${row.siteCode || row.region || "—"}`,
      formatMetric(row.impressions),
      formatPercent(row.clickThroughRate),
      formatMetric(row.visitors),
      formatPercent(row.addToCartRate),
      formatPercent(row.visitorConversionRate),
      row.lastCapturedAt ? new Date(row.lastCapturedAt).toLocaleString("zh-CN", { hour12: false }) : "—"
    ];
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
    const paidOrders = sum(rows, "paidOrders");
    const paidUnits = sum(rows, "paidUnits");
    const detailPaidBuyers = sum(rows, "detailPaidBuyers");
    const rate = (numerator, denominator) => (
      numerator === null || denominator === null || denominator === 0
        ? null
        : numerator / denominator
    );
    return {
      impressions,
      clickThroughRate: rate(clicks, impressions),
      addToCartRate: rate(addToCartUsers, visitors),
      visitorConversionRate: rate(allPaidBuyers, visitors),
      paidUnits,
      clickOrderConversionRate: rate(paidOrders, clicks),
      exposureOrderConversionRate: rate(paidOrders, impressions),
      detailConversionRate: rate(detailPaidBuyers, visitors)
    };
  }

  function buildTrafficTrendRows(rows = [], { siteCode = null, days = 30, endDate = null } = {}) {
    const matching = rows.filter((row) => (
      row?.sourceDate && (!siteCode || row.siteCode === siteCode)
    ));
    const lastDate = endDate || matching.map((row) => row.sourceDate).sort().at(-1) || null;
    if (!lastDate) return [];
    const end = new Date(`${lastDate}T00:00:00.000Z`);
    if (Number.isNaN(end.getTime())) return [];
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - Math.max(1, Number(days) || 30) + 1);
    const startDate = start.toISOString().slice(0, 10);
    const grouped = new Map();
    for (const row of matching) {
      if (row.sourceDate < startDate || row.sourceDate > lastDate) continue;
      if (!grouped.has(row.sourceDate)) grouped.set(row.sourceDate, []);
      grouped.get(row.sourceDate).push(row);
    }
    return [...grouped.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([sourceDate, dailyRows]) => {
      const summary = calculateTrafficSummary(dailyRows);
      return {
        sourceDate,
        impressions: summary.impressions,
        clickThroughRate: summary.clickThroughRate,
        visitors: sum(dailyRows, "visitors"),
        addToCartRate: summary.addToCartRate,
        visitorConversionRate: summary.visitorConversionRate,
        paidUnits: summary.paidUnits,
        clickOrderConversionRate: summary.clickOrderConversionRate,
        exposureOrderConversionRate: summary.exposureOrderConversionRate,
        detailConversionRate: summary.detailConversionRate
      };
    });
  }

  function selectLatestProductPrices(rows = [], siteCode = null, supplyPrices = []) {
    const matching = rows
      .filter((row) => !siteCode || row.siteCode === siteCode)
      .sort((left, right) => String(right.sourceDate || "").localeCompare(String(left.sourceDate || "")));
    const latestValue = (field) => matching.find((row) => row[field] !== null && row[field] !== undefined && row[field] !== "")?.[field] ?? null;
    const latestSupplyPrice = [...supplyPrices]
      .filter((item) => item?.price !== null && item?.price !== undefined && item?.price !== "")
      .sort((left, right) => String(right.effectiveFrom || "").localeCompare(String(left.effectiveFrom || "")))[0];
    return {
      activityPrice: latestValue("activityPrice"),
      declaredPrice: latestValue("declaredPrice"),
      supplyPrice: latestValue("supplyPrice") ?? latestSupplyPrice?.price ?? null,
      priceCurrency: latestValue("priceCurrency") || "",
      supplyPriceCurrency: latestSupplyPrice?.currency || latestValue("priceCurrency") || ""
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

  const trafficTrendMetrics = {
    impressions: { label: "曝光量", percent: false },
    clickThroughRate: { label: "点击率", percent: true },
    visitors: { label: "访客数", percent: false },
    addToCartRate: { label: "加购率", percent: true },
    visitorConversionRate: { label: "支付转化率", percent: true },
    paidUnits: { label: "销量", percent: false },
    clickOrderConversionRate: { label: "点击订单转化率", percent: true },
    exposureOrderConversionRate: { label: "曝光订单转化率", percent: true },
    detailConversionRate: { label: "商详支付转化率", percent: true }
  };

  function renderTrafficTrend(svg, rows, metricKey) {
    const metric = trafficTrendMetrics[metricKey] || trafficTrendMetrics.impressions;
    svg.replaceChildren();
    svg.setAttribute("viewBox", "0 0 1120 360");
    const values = rows.map((row) => row[metricKey]).filter((value) => value !== null && value !== undefined).map(Number);
    if (!values.length) return false;

    const ns = "http://www.w3.org/2000/svg";
    const create = (name, attributes = {}) => {
      const node = document.createElementNS(ns, name);
      Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, String(value)));
      return node;
    };
    const left = 78;
    const right = 28;
    const top = 30;
    const bottom = 304;
    const width = 1120 - left - right;
    const height = bottom - top;
    const maximum = Math.max(1e-9, ...values);
    const chartMaximum = maximum * 1.12;
    const formatAxis = (value) => metric.percent ? formatPercent(value) : formatMetric(value);

    const defs = create("defs");
    const gradient = create("linearGradient", { id: "commerceTrendArea", x1: "0", y1: "0", x2: "0", y2: "1" });
    gradient.append(create("stop", { offset: "0%", "stop-color": "#657ed4", "stop-opacity": ".38" }));
    gradient.append(create("stop", { offset: "100%", "stop-color": "#657ed4", "stop-opacity": ".02" }));
    defs.append(gradient);
    svg.append(defs);

    for (let index = 0; index <= 4; index += 1) {
      const y = top + height * index / 4;
      svg.append(create("line", { x1: left, y1: y, x2: left + width, y2: y, class: "commerce-trend-gridline" }));
      const label = create("text", { x: left - 16, y: y + 5, "text-anchor": "end", class: "commerce-trend-axis-label" });
      label.textContent = formatAxis(chartMaximum * (1 - index / 4));
      svg.append(label);
    }

    const points = rows.map((row, index) => ({
      row,
      x: left + (rows.length === 1 ? width / 2 : index * width / (rows.length - 1)),
      y: row[metricKey] === null || row[metricKey] === undefined
        ? null
        : bottom - Number(row[metricKey]) / chartMaximum * height
    }));
    const visible = points.filter((point) => point.y !== null);
    const linePath = visible.map((point, index) => {
      if (index === 0) return `M ${point.x} ${point.y}`;
      const previous = visible[index - 1];
      const middle = (previous.x + point.x) / 2;
      return `C ${middle} ${previous.y}, ${middle} ${point.y}, ${point.x} ${point.y}`;
    }).join(" ");
    const areaPath = `${linePath} L ${visible.at(-1).x} ${bottom} L ${visible[0].x} ${bottom} Z`;
    svg.append(create("path", { d: areaPath, class: "commerce-traffic-area" }));
    svg.append(create("path", { d: linePath, class: "commerce-traffic-line" }));

    const labelEvery = rows.length <= 7 ? 1 : Math.ceil(rows.length / 6);
    points.forEach((point, index) => {
      if (index % labelEvery === 0 || index === points.length - 1) {
        const label = create("text", { x: point.x, y: 338, "text-anchor": "middle", class: "commerce-trend-axis-label" });
        label.textContent = point.row.sourceDate.slice(5).replace("-", "/");
        svg.append(label);
      }
      if (point.y === null) return;
      const circle = create("circle", { cx: point.x, cy: point.y, r: 5, class: "commerce-traffic-point" });
      const title = create("title");
      title.textContent = `${point.row.sourceDate} · ${metric.label} ${formatAxis(point.row[metricKey])}`;
      circle.append(title);
      svg.append(circle);
    });
    return true;
  }

  function mount({ root, request, getCurrentUser = () => null }) {
    if (!root) throw new TypeError("Commerce dashboard root is required");
    const gate = createLatestRequestGate();
    const elements = {
      fixture: root.querySelector("#commerceFixtureBanner"),
      store: root.querySelector("#commerceStoreFilter"),
      listing: root.querySelector("#commerceListingFilter"),
      spuInput: root.querySelector("#commerceSpuInput"),
      spuShare: root.querySelector("#commerceSpuShare"),
      productTableBody: root.querySelector("#commerceProductTableBody"),
      productTableSummary: root.querySelector("#commerceProductTableSummary"),
      from: root.querySelector("#commerceFromFilter"),
      to: root.querySelector("#commerceToFilter"),
      sync: root.querySelector("#commerceSyncNow"),
      status: root.querySelector("#commerceSyncStatus"),
      trendDetail: root.querySelector("#commerceTrendDetail"),
      trendTitle: root.querySelector("#commerceTrendTitle"),
      trendPrices: root.querySelector("#commerceTrendPrices"),
      trendMetric: root.querySelector("#commerceTrendMetric"),
      trend: root.querySelector("#commerceTrendChart"),
      trendEmpty: root.querySelector("#commerceTrendEmpty"),
      trendMetricButtons: [...root.querySelectorAll("[data-commerce-trend-metric]")],
      trendRangeButtons: [...root.querySelectorAll("[data-commerce-trend-days]")],
      timeline: root.querySelector("#commerceMainImageTimeline"),
      writePanel: root.querySelector("#commerceWritePanel"),
      deployForm: root.querySelector("#commerceDeploymentForm"),
      mappingForm: root.querySelector("#commerceMappingForm"),
      feedback: root.querySelector("#commerceActionFeedback")
    };
    let status = null;
    let stores = [];
    let listings = [];
    let selectedProduct = null;
    let latestDashboard = null;
    let savedSpus = [];
    let spuSubscriptions = new Map();
    let trendDays = 30;
    let trendMetricKey = "impressions";
    const pollingRefreshRequests = new Set();

    function startTrafficRefreshPolling(requestId) {
      if (pollingRefreshRequests.has(requestId)) return;
      pollingRefreshRequests.add(requestId);
      void pollTrafficRefresh(requestId);
    }

    async function pollTrafficRefresh(requestId) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      try {
        const data = await request(trafficRefreshStatusPath(requestId));
        const refreshRequest = data.refreshRequest;
        if (!refreshRequest || refreshRequest.id !== requestId) {
          pollingRefreshRequests.delete(requestId);
          return;
        }
        elements.status.textContent = statusCopy(refreshRequest.status);
        if (shouldPollTrafficRefresh(refreshRequest.status)) {
          void pollTrafficRefresh(requestId);
        } else if (refreshRequest.status === "succeeded") {
          pollingRefreshRequests.delete(requestId);
          await open();
        } else {
          pollingRefreshRequests.delete(requestId);
        }
      } catch (error) {
        elements.status.textContent = error?.message || "刷新状态读取失败";
        void pollTrafficRefresh(requestId);
      }
    }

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
        : "";
    }

    function renderSelectedTrend() {
      if (!selectedProduct || !latestDashboard) {
        elements.trendDetail.hidden = true;
        return;
      }
      const metric = trafficTrendMetrics[trendMetricKey];
      const rows = buildTrafficTrendRows(latestDashboard.traffic || [], {
        siteCode: selectedProduct.siteCode,
        days: trendDays,
        endDate: elements.to.value
      });
      elements.trendDetail.hidden = false;
      elements.trendTitle.textContent = `${selectedProduct.platformSpu} · ${shortProductTitle(selectedProduct.title) || "商品趋势"}`;
      const prices = selectLatestProductPrices(
        latestDashboard.traffic || [],
        selectedProduct.siteCode,
        latestDashboard.supplyPrices || []
      );
      elements.trendPrices.replaceChildren();
      for (const [label, field] of [["活动价", "activityPrice"], ["申报价", "declaredPrice"], ["供货价", "supplyPrice"]]) {
        const item = document.createElement("span");
        const priceCurrency = field === "supplyPrice" ? prices.supplyPriceCurrency : prices.priceCurrency;
        const currency = prices[field] === null || !priceCurrency ? "" : `${priceCurrency} `;
        item.textContent = `${label} ${currency}${formatMetric(prices[field])}`;
        elements.trendPrices.append(item);
      }
      elements.trendMetric.textContent = `${metric.label} · 近 ${trendDays} 天`;
      elements.trendMetricButtons.forEach((button) => {
        button.classList.toggle("is-active", button.dataset.commerceTrendMetric === trendMetricKey);
      });
      elements.trendRangeButtons.forEach((button) => {
        button.classList.toggle("is-active", Number(button.dataset.commerceTrendDays) === trendDays);
      });
      const rendered = renderTrafficTrend(elements.trend, rows, trendMetricKey);
      elements.trendEmpty.hidden = rendered;
      elements.trend.hidden = !rendered;
    }

    function renderDashboard(dashboard) {
      latestDashboard = dashboard;
      renderSelectedTrend();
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

    function selectProductRow(row) {
      selectedProduct = row;
      elements.store.value = row.storeId;
      renderSelectors();
      elements.listing.value = row.listingId;
      void loadDashboard().then(() => {
        elements.trendDetail.scrollIntoView?.({ behavior: "smooth", block: "center" });
      });
    }

    function setSpuSubscriptions(entries = []) {
      spuSubscriptions = indexSpuSubscriptions(entries);
      savedSpus = [...spuSubscriptions.keys()];
    }

    async function refreshSpuSubscriptions() {
      const response = await request("/api/commerce/my-spus");
      setSpuSubscriptions(response.spus || []);
    }

    function renderProductTable(sourceRows) {
      const rows = buildProductPerformanceRows(filterProductPerformanceRows(sourceRows, { savedSpus }));
      elements.productTableBody.replaceChildren();
      elements.productTableSummary.textContent = `共 ${rows.length} 个商品 · 点击行查看详情`;
      for (const row of rows) {
        const item = document.createElement("tr");
        item.tabIndex = 0;
        item.title = "点击查看该商品趋势";
        const values = productPerformanceCellValues(row);
        for (const [index, value] of values.entries()) {
          const cell = document.createElement("td");
          cell.textContent = value;
          if (index === 0) cell.className = "commerce-product-spu";
          if (index === 1) {
            cell.className = "commerce-product-title";
            cell.title = row.title || "";
          }
          if (index === 2) cell.className = "commerce-product-store";
          item.append(cell);
        }
        const actionCell = document.createElement("td");
        const subscription = spuSubscriptions.get(String(row.platformSpu));
        const label = subscriptionLabel(subscription);
        if (label) {
          const tag = document.createElement("span");
          tag.className = "commerce-product-shared";
          tag.textContent = label.text;
          tag.title = label.title;
          actionCell.append(tag);
        }
        if (!subscription || subscription.isMine) {
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "commerce-product-remove";
          remove.textContent = "删除";
          remove.addEventListener("click", async (event) => {
            event.stopPropagation();
            remove.disabled = true;
            try {
              await request(`/api/commerce/my-spus/${encodeURIComponent(row.platformSpu)}`, { method: "DELETE" });
              await refreshSpuSubscriptions();
              renderProductTable(sourceRows);
            } catch (error) {
              elements.status.textContent = error?.message || "删除 SPU 失败";
              remove.disabled = false;
            }
          });
          actionCell.append(remove);
        }
        item.append(actionCell);
        item.addEventListener("click", () => {
          for (const sibling of elements.productTableBody.children) sibling.classList.remove("is-selected");
          item.classList.add("is-selected");
          selectProductRow(row);
        });
        item.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") selectProductRow(row);
        });
        elements.productTableBody.append(item);
      }
      if (!rows.length) {
        const item = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 10;
        cell.textContent = "当前日期范围暂无商品数据，请输入 SPU 后导入";
        item.append(cell);
        elements.productTableBody.append(item);
      }
    }

    async function loadProductPerformance() {
      if (!savedSpus.length) {
        renderProductTable([]);
        return;
      }
      const response = await request(productPerformancePath(elements.from.value, elements.to.value));
      renderProductTable(response.rows || []);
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
      elements.sync.hidden = !canRequestTrafficRefresh(getCurrentUser());
      const [statusData, storeData, listingData, refreshData, savedSpuData] = await Promise.all([
        request("/api/commerce/status"),
        request("/api/commerce/stores"),
        request("/api/commerce/listings"),
        request("/api/commerce/traffic-refresh-requests/latest"),
        request("/api/commerce/my-spus")
      ]);
      status = statusData;
      stores = storeData.stores || [];
      listings = listingData.listings || [];
      setSpuSubscriptions(savedSpuData.spus || []);
      elements.spuInput.value = "";
      if (elements.spuShare) elements.spuShare.checked = true;
      elements.fixture.hidden = status.isTestData !== true;
      renderSelectors();
      await loadProductPerformance();
      elements.status.textContent = status.isTestData ? "测试数据 · 不代表真实店铺表现" : "等待选择商品";
      if (refreshData.refreshRequest) {
        elements.status.textContent = statusCopy(refreshData.refreshRequest.status);
        if (shouldPollTrafficRefresh(refreshData.refreshRequest.status)) {
          startTrafficRefreshPolling(refreshData.refreshRequest.id);
        }
      }
    }

    elements.store.addEventListener("change", () => { renderSelectors(); void loadDashboard(); });
    elements.listing.addEventListener("change", () => {
      selectedProduct = null;
      elements.trendDetail.hidden = true;
      void loadDashboard();
    });
    elements.from.addEventListener("change", () => { void loadDashboard(); void loadProductPerformance(); });
    elements.to.addEventListener("change", () => { void loadDashboard(); void loadProductPerformance(); });
    elements.trendMetricButtons.forEach((button) => button.addEventListener("click", () => {
      trendMetricKey = button.dataset.commerceTrendMetric;
      renderSelectedTrend();
    }));
    elements.trendRangeButtons.forEach((button) => button.addEventListener("click", () => {
      trendDays = Number(button.dataset.commerceTrendDays);
      renderSelectedTrend();
    }));
    elements.sync.addEventListener("click", async () => {
      if (!normalizeSpuInput(elements.spuInput.value).length) {
        elements.status.textContent = "请至少输入一个平台 SPU";
        return;
      }
      elements.sync.disabled = true;
      try {
        const spus = normalizeSpuInput(elements.spuInput.value);
        const visibility = resolveSpuVisibility(elements.spuShare ? elements.spuShare.checked : true);
        const saved = await request("/api/commerce/my-spus", apiRequestOptions("POST", { platformSpus: spus, visibility }));
        setSpuSubscriptions(saved.spus || []);
        const response = await request("/api/commerce/traffic-refresh-requests", {
          ...trafficRefreshRequestOptions({
            spusText: elements.spuInput.value,
            from: elements.from.value,
            to: elements.to.value
          })
        });
        elements.spuInput.value = "";
        elements.status.textContent = statusCopy(response.refreshRequest.status);
        if (shouldPollTrafficRefresh(response.refreshRequest.status)) {
          startTrafficRefreshPolling(response.refreshRequest.id);
        }
      } catch (error) {
        elements.status.textContent = error?.message || "刷新请求失败";
      } finally {
        elements.sync.disabled = false;
      }
    });
    elements.mappingForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = new FormData(elements.mappingForm);
      try {
        await request(`/api/commerce/listings/${encodeURIComponent(elements.listing.value)}/mapping`, apiRequestOptions("PATCH", {
          productCardId: form.get("productCardId"),
          productSkuId: form.get("productSkuId") || null
        }));
        elements.feedback.textContent = "商品映射已保存";
      } catch (error) { elements.feedback.textContent = error?.message || "商品映射失败"; }
    });
    elements.deployForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = new FormData(elements.deployForm);
      const sourceType = form.get("sourceType");
      try {
        await request(`/api/commerce/listings/${encodeURIComponent(elements.listing.value)}/main-image-deployments`, apiRequestOptions("POST", {
            sourceType,
            generatedVersionId: sourceType === "frame_generated" ? form.get("imageId") : null,
            productImageId: sourceType === "user_upload" ? form.get("imageId") : null,
            effectiveFrom: new Date(form.get("effectiveFrom")).toISOString(),
            confirmedLive: form.get("confirmedLive") === "on",
            operatorNote: form.get("operatorNote") || null
        }));
        elements.feedback.textContent = "主图使用记录已保存";
        await loadDashboard();
      } catch (error) { elements.feedback.textContent = error?.message || "主图记录保存失败"; }
    });

    return { open, loadDashboard };
  }

  const api = {
    apiRequestOptions,
    buildTrafficTrendRows,
    buildProductPerformanceRows,
    calculateTrafficSummary,
    canRequestTrafficRefresh,
    canTriggerSync,
    createLatestRequestGate,
    filterProductPerformanceRows,
    formatMetric,
    indexSpuSubscriptions,
    mount,
    normalizeSpuInput,
    priceLabel,
    productPerformanceCellValues,
    productPerformancePath,
    renderTrafficTrend,
    resolveSpuVisibility,
    selectLatestProductPrices,
    shouldPollTrafficRefresh,
    shortProductTitle,
    statusCopy,
    subscriptionLabel,
    trafficRefreshRequestOptions,
    trafficRefreshStatusPath
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (globalScope) globalScope.FrameCommerceDashboard = api;
})(typeof window !== "undefined" ? window : globalThis);
