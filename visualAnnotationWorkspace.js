(function expose(root, factory) {
  const stateApi = typeof module === "object" && module.exports
    ? require("./visualAnnotationState")
    : root?.FrameVisualAnnotationState;
  const api = factory(stateApi);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameVisualAnnotationWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, (stateApi) => {
  const sectionNames = new Set(["project", "import", "prefill", "workbench", "adjudication"]);
  const participantFields = ["annotatorAId", "annotatorBId", "adjudicatorId"];
  const participantLabels = {
    annotatorAId: "Annotator A",
    annotatorBId: "Annotator B",
    adjudicatorId: "Adjudicator"
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function chunks(items, size) {
    const result = [];
    for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
    return result;
  }

  function isStrictModeAllowed(user) {
    return user?.role === "admin";
  }

  function create(options = {}) {
    if (typeof options.request !== "function") throw new Error("request is required");
    if (typeof options.getCurrentUser !== "function") throw new Error("getCurrentUser is required");
    if (!stateApi) throw new Error("visual annotation state is required");

    const request = options.request;
    const documentRef = options.document || globalThis.document;
    const root = options.root || documentRef?.querySelector("#visualAnnotationView") || null;
    const sections = root ? [...root.querySelectorAll("[data-visual-annotation-section]")] : [];
    const hosts = {
      project: root?.querySelector?.("#visualAnnotationProjectHost") || null,
      import: root?.querySelector?.("#visualAnnotationImportHost") || null,
      prefill: root?.querySelector?.("#visualAnnotationPrefillHost") || null,
      adjudication: root?.querySelector?.("#visualAnnotationAdjudicationHost") || null
    };
    const admin = {
      users: [],
      projectName: "",
      projectCreateToken: 0,
      projectCreatePending: false,
      roles: { annotatorAId: "", annotatorBId: "", adjudicatorId: "" },
      participantErrors: {},
      projectNotice: "",
      projects: [],
      metrics: new Map(),
      projectId: "",
      metadataFileName: "",
      previewPending: false,
      previewRows: [],
      previewErrors: [],
      selectedFiles: [],
      matching: stateApi.matchImageFiles([], []),
      uploadedByFilename: new Map(),
      activationResult: null,
      activationSignature: "",
      importEpoch: 0,
      uploadOperations: new Map(),
      sampleSet: "",
      estimate: null,
      estimateEpoch: 0,
      approvalAccepted: false,
      approvalInFlight: false,
      approvalToken: null,
      recoveryItems: [],
      committedReturns: new Set(),
      committedReturnResults: new Map(),
      operationErrors: { import: "", prefill: "" },
      returnInFlight: new Map()
    };
    const annotation = {
      projectId: "",
      queue: [],
      sample: null,
      input: null,
      draft: null,
      fields: [],
      values: {},
      confirmedFieldIds: new Set(),
      expandedDomainId: "D01",
      selectedFieldId: "",
      save: { status: "idle", stale: false, message: "尚未修改" },
      unsentSnapshot: null,
      errors: {},
      imageStatus: "idle",
      autosaveTimer: null,
      savePromise: null,
      contextEpoch: 0,
      editEpoch: 0,
      evidenceStart: null
    };
    const adjudication = { projectId: "", items: [], canonicalValues: {}, status: "idle", resolved: false, contextEpoch: 0 };
    const participant = { projects: [], metrics: new Map() };
    const developmentPrefill = {
      projectId: "", batch: null, report: null,
      selectedSampleId: "", showAll: false,
      pending: new Set(), error: "", pollTimer: null,
      capability: "unknown", requestVersion: 0,
      reconcileAfterMutations: false
    };
    let activeSection = null;
    let currentIdentityKey = null;
    let identityEpoch = 0;
    let initializePromise = null;

    function clone(value) {
      return value == null ? value : JSON.parse(JSON.stringify(value));
    }

    function annotationPath(...segments) {
      return ["", "api", "visual-annotations", "projects", encodeURIComponent(annotation.projectId), ...segments].join("/");
    }

    function participantPath(...segments) {
      return ["", "api", "visual-annotations", ...segments].join("/");
    }

    function annotationSamplePath(sampleId, ...segments) {
      return annotationPath("samples", encodeURIComponent(sampleId), ...segments);
    }

    function valuesArray() {
      return annotation.fields.map((field) => clone(annotation.values[field.fieldId] || {
        fieldId: field.fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [], note: ""
      }));
    }

    function setDraft(draft, input) {
      annotation.input = input || annotation.input;
      annotation.draft = clone(draft);
      annotation.fields = [...(annotation.input?.applicableFields || [])];
      annotation.values = Object.fromEntries((draft?.values || []).map((entry) => [entry.fieldId, clone(entry)]));
      annotation.confirmedFieldIds = new Set(draft?.confirmedFieldIds || []);
      annotation.editEpoch = 0;
      annotation.unsentSnapshot = null;
      annotation.expandedDomainId = annotation.fields.some((field) => field.domainId === annotation.expandedDomainId)
        ? annotation.expandedDomainId : annotation.fields[0]?.domainId || "D01";
      annotation.errors = {};
    }

    function annotationDiffs() {
      const prefill = new Map((annotation.draft?.prefillValues || []).map((entry) => [entry.fieldId, entry]));
      return annotation.fields.filter((field) => stateApi.fieldWasModified(prefill.get(field.fieldId) || null, annotation.values[field.fieldId]))
        .map((field) => field.fieldId);
    }

    function annotationProgress() {
      return stateApi.annotationProgress(annotation.queue, annotation.fields, annotation.values, annotation.confirmedFieldIds);
    }

    function currentSnapshot() {
      return { values: valuesArray(), openDescription: annotation.draft?.openDescription || "", confirmedFieldIds: [...annotation.confirmedFieldIds] };
    }

    function setAutosaveStatus(status, message, stale = false) {
      annotation.save = { status, stale, message };
      const element = root?.querySelector?.("#visualAnnotationAutosaveStatus");
      if (element) element.textContent = message;
    }

    function displayValue(value) {
      return Array.isArray(value) ? value.join(", ") : String(value ?? "");
    }

    function fieldValueMarkup(field, entry, namespace = "annotation", forceDisabled = false) {
      const escapedId = escapeHtml(field.fieldId);
      const value = entry?.value;
      const disabled = entry?.state === "observed" && !forceDisabled ? "" : " disabled";
      const valueAttribute = namespace === "annotation" ? "data-annotation-field-value" : "data-development-prefill-field-value";
      const arrayAttribute = namespace === "annotation" ? "data-annotation-field-array" : "data-development-prefill-field-array";
      if (stateApi.fieldControlType(field) === "select") {
        return `<select class="visual-annotation-field-value" ${valueAttribute}="${escapedId}"${disabled}><option value="">请选择</option>${field.allowedValues.map((item) => `<option value="${escapeHtml(item)}"${value === item ? " selected" : ""}>${escapeHtml(item)}</option>`).join("")}</select>`;
      }
      if (stateApi.fieldControlType(field) === "number") return `<input class="visual-annotation-field-value" ${valueAttribute}="${escapedId}" type="number" value="${escapeHtml(value ?? "")}"${disabled}>`;
      if (stateApi.fieldControlType(field) === "checkboxes") {
        const selected = new Set(Array.isArray(value) ? value : []);
        return `<span class="visual-annotation-checkboxes">${field.allowedValues.map((item) => `<label><input ${arrayAttribute}="${escapedId}" type="checkbox" value="${escapeHtml(item)}"${selected.has(item) ? " checked" : ""}${disabled}>${escapeHtml(item)}</label>`).join("")}</span>`;
      }
      return `<input class="visual-annotation-field-value" ${valueAttribute}="${escapedId}" type="text" value="${escapeHtml(value ?? "")}"${disabled}>`;
    }

    function renderAnnotation() {
      const accordion = root?.querySelector?.(".visual-annotation-domain-accordion");
      if (!accordion || !annotation.fields.length) return;
      const domains = [...new Set(annotation.fields.map((field) => field.domainId))];
      const prefill = new Map((annotation.draft?.prefillValues || []).map((entry) => [entry.fieldId, entry]));
      const progress = annotationProgress();
      accordion.innerHTML = domains.map((domainId) => {
        const fields = annotation.fields.filter((field) => field.domainId === domainId);
        const expanded = domainId === annotation.expandedDomainId;
        const domain = progress.domains[domainId] || { confirmed: 0, total: fields.length };
        return `<section class="visual-annotation-domain"><h3 class="visual-annotation-domain-heading"><button type="button" class="visual-annotation-domain-toggle" data-annotation-domain="${escapeHtml(domainId)}" aria-expanded="${expanded}" aria-controls="annotation-${escapeHtml(domainId)}"><span><b>${escapeHtml(domainId)}</b></span><small>${domain.confirmed} / ${domain.total}</small></button></h3><div class="visual-annotation-domain-fields" id="annotation-${escapeHtml(domainId)}"${expanded ? "" : " hidden"}>${fields.map((field) => {
          const entry = annotation.values[field.fieldId];
          const original = prefill.get(field.fieldId);
          const changed = stateApi.fieldWasModified(original || null, entry);
          const confirmed = annotation.confirmedFieldIds.has(field.fieldId);
          return `<article class="visual-annotation-field" data-annotation-field="${escapeHtml(field.fieldId)}"><label>${escapeHtml(field.nameZh || field.fieldId)}</label><select class="visual-annotation-field-state" data-annotation-field-state="${escapeHtml(field.fieldId)}"><option value="" disabled${confirmed ? "" : " selected"}>请选择状态</option><option value="observed"${confirmed && entry?.state === "observed" ? " selected" : ""}>已观察</option><option value="not_applicable"${confirmed && entry?.state === "not_applicable" ? " selected" : ""}>不适用</option><option value="not_observable"${confirmed && entry?.state === "not_observable" ? " selected" : ""}>不可观察</option><option value="unknown"${confirmed && entry?.state === "unknown" ? " selected" : ""}>未知</option></select>${fieldValueMarkup(field, entry)}${changed ? `<p class="visual-annotation-diff">${escapeHtml(displayValue(original?.value))} → ${escapeHtml(displayValue(entry?.value))}</p>` : ""}${annotation.errors[field.fieldId] ? `<p class="visual-annotation-error" role="alert">${escapeHtml(annotation.errors[field.fieldId])}</p>` : ""}</article>`;
        }).join("")}</div></section>`;
      }).join("");
      const overlay = root?.querySelector?.(".visual-annotation-evidence-overlay");
      if (overlay) overlay.innerHTML = (annotation.values[annotation.selectedFieldId]?.evidenceRegions || []).map((region, index) => `<rect data-annotation-evidence-remove="${index}" x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}"></rect>`).join("");
      const image = root?.querySelector?.("#visualAnnotationImage");
      const imageUrl = annotation.input?.imageUrl || "";
      if (image && imageUrl) {
        const currentSource = image.getAttribute?.("src") || image.src || "";
        if (currentSource !== imageUrl && !currentSource.endsWith(imageUrl)) image.src = imageUrl;
        image.hidden = annotation.imageStatus !== "loaded";
      }
      const placeholder = root?.querySelector?.(".visual-annotation-image-placeholder");
      if (placeholder) {
        placeholder.hidden = Boolean(imageUrl) && annotation.imageStatus === "loaded";
        placeholder.textContent = !imageUrl
          ? "选择样本后显示商品图"
          : annotation.imageStatus === "failed" ? "图片加载失败，请刷新页面后重试。" : "图片加载中…";
      }
      const caption = root?.querySelector?.(".visual-annotation-evidence-stage figcaption");
      if (caption) caption.innerHTML = `框选支持证据的区域。<label>开放描述<textarea data-annotation-open-description>${escapeHtml(annotation.draft?.openDescription || "")}</textarea></label>`;
      const complete = root?.querySelector?.("#visualAnnotationCompleteNext");
      if (complete) complete.disabled = annotation.imageStatus !== "loaded" || annotation.save.status === "saving";
      const footer = root?.querySelector?.(".visual-annotation-progress");
      if (footer) footer.innerHTML = `<label>样本<select data-annotation-queue-sample>${annotation.queue.map((sample) => `<option value="${escapeHtml(sample.id)}"${sample.id === annotation.sample?.id ? " selected" : ""}>${escapeHtml(sample.sampleId || sample.id)} · ${escapeHtml(sample.status)}</option>`).join("")}</select></label><div class="visual-annotation-progress-item"><span>当前图片 <b>${progress.image.confirmed} / ${progress.image.total}</b></span><progress value="${progress.image.confirmed}" max="${Math.max(1, progress.image.total)}"></progress></div><div class="visual-annotation-progress-item"><span>当前批次 <b>${progress.batch.confirmed} / ${progress.batch.total}</b></span><progress value="${progress.batch.confirmed}" max="${Math.max(1, progress.batch.total)}"></progress></div>${annotation.save.stale ? '<button type="button" data-annotation-reload>重新加载服务器版本</button>' : ""}<button type="button" class="primary-button visual-annotation-complete" id="visualAnnotationCompleteNext"${annotation.imageStatus !== "loaded" || annotation.save.status === "saving" || annotation.save.status === "pending" ? " disabled" : ""}>完成并下一张</button>`;
    }

    function scheduleAutosave() {
      if (annotation.autosaveTimer) clearTimeout(annotation.autosaveTimer);
      if (annotation.save.stale) return;
      setAutosaveStatus("pending", "待保存");
      annotation.unsentSnapshot = currentSnapshot();
      annotation.autosaveTimer = setTimeout(() => { flushAutosave(); }, 600);
    }

    async function flushAutosave() {
      if (annotation.autosaveTimer) clearTimeout(annotation.autosaveTimer);
      annotation.autosaveTimer = null;
      if (!annotation.draft || annotation.save.stale) return null;
      if (annotation.savePromise) {
        await annotation.savePromise;
        return annotation.unsentSnapshot && !annotation.save.stale ? flushAutosave() : annotation.draft;
      }
      const snapshot = currentSnapshot();
      const saveContext = {
        identityEpoch,
        contextEpoch: annotation.contextEpoch,
        editEpoch: annotation.editEpoch,
        sampleId: annotation.sample?.id,
        input: annotation.input
      };
      setAutosaveStatus("saving", "保存中");
      renderAnnotation();
      const operation = (async () => {
        try {
          const result = await request(annotationSamplePath(saveContext.sampleId, "draft"), {
            method: "PATCH",
            body: { expectedRevision: annotation.draft.revision, ...snapshot }
          });
          if (saveContext.identityEpoch !== identityEpoch || saveContext.contextEpoch !== annotation.contextEpoch
            || saveContext.sampleId !== annotation.sample?.id) return null;
          if (saveContext.editEpoch === annotation.editEpoch) {
            setDraft(result.draft, saveContext.input);
            setAutosaveStatus("saved", "已保存");
          } else {
            annotation.draft = {
              ...clone(result.draft),
              values: valuesArray(),
              openDescription: annotation.draft.openDescription || "",
              confirmedFieldIds: [...annotation.confirmedFieldIds]
            };
            annotation.unsentSnapshot = currentSnapshot();
            setAutosaveStatus("pending", "待保存");
          }
          renderAnnotation();
          return result.draft;
        } catch (error) {
          if (saveContext.identityEpoch !== identityEpoch || saveContext.contextEpoch !== annotation.contextEpoch
            || saveContext.sampleId !== annotation.sample?.id) return null;
          annotation.unsentSnapshot = snapshot;
          const stale = error?.status === 409 || error?.code === "VISUAL_ANNOTATION_DRAFT_STALE";
          setAutosaveStatus("failed", stale ? "保存失败：请重新加载服务器版本" : "保存失败", stale);
          renderAnnotation();
          return null;
        }
      })();
      annotation.savePromise = operation;
      try {
        return await operation;
      } finally {
        if (annotation.savePromise === operation) annotation.savePromise = null;
      }
    }

    async function loadAnnotationQueue(projectId) {
      const requestIdentityEpoch = identityEpoch;
      const requestContextEpoch = ++annotation.contextEpoch;
      annotation.projectId = String(projectId || "").trim();
      const result = await request(annotationPath("queue"), { method: "GET" });
      if (requestIdentityEpoch !== identityEpoch || requestContextEpoch !== annotation.contextEpoch) return [];
      annotation.queue = Array.isArray(result?.samples) ? result.samples : [];
      return annotation.queue;
    }

    async function openAnnotationSample(sampleId) {
      if (annotation.sample && annotation.sample.id !== sampleId && annotation.unsentSnapshot) {
        await flushAutosave();
        if (annotation.save.status === "failed") throw new Error("Draft save failed; sample switch is blocked");
      }
      const requestIdentityEpoch = identityEpoch;
      const requestContextEpoch = ++annotation.contextEpoch;
      const result = await request(annotationSamplePath(sampleId), { method: "GET" });
      if (requestIdentityEpoch !== identityEpoch || requestContextEpoch !== annotation.contextEpoch) return null;
      annotation.sample = result.sample;
      setDraft(result.draft, result.annotationInput);
      annotation.imageStatus = "loading";
      setAutosaveStatus("idle", "尚未修改");
      renderAnnotation();
      return result;
    }

    async function reloadServerDraft() {
      if (!annotation.sample) throw new Error("Sample is required");
      return openAnnotationSample(annotation.sample.id);
    }

    function setExpandedDomain(domainId) {
      if (annotation.fields.some((field) => field.domainId === domainId)) annotation.expandedDomainId = domainId;
      renderAnnotation();
      return annotation.expandedDomainId;
    }

    function setFieldValue(fieldId, patch = {}) {
      const current = annotation.values[fieldId];
      if (!current) throw new Error("Unknown annotation field");
      const next = { ...current, ...clone(patch), fieldId };
      if (next.state !== "observed") next.value = null;
      annotation.values[fieldId] = next;
      if (next.state === "observed" && next.value == null) annotation.confirmedFieldIds.delete(fieldId);
      else annotation.confirmedFieldIds.add(fieldId);
      annotation.editEpoch += 1;
      annotation.selectedFieldId = fieldId;
      scheduleAutosave();
      renderAnnotation();
      return clone(next);
    }

    function setOpenDescription(openDescription) {
      if (!annotation.draft) throw new Error("Sample is required");
      annotation.draft = { ...annotation.draft, openDescription: String(openDescription || "") };
      annotation.editEpoch += 1;
      scheduleAutosave();
      renderAnnotation();
      return annotation.draft.openDescription;
    }

    function addEvidence(fieldId, start, end, bounds) {
      const current = annotation.values[fieldId];
      if (!current) throw new Error("Unknown annotation field");
      const rectangle = stateApi.normalizeEvidenceRectangle(start, end, bounds);
      if (!rectangle || rectangle.width === 0 || rectangle.height === 0) return null;
      annotation.selectedFieldId = fieldId;
      annotation.values[fieldId] = { ...current, evidenceRegions: [...current.evidenceRegions, rectangle] };
      annotation.confirmedFieldIds.add(fieldId);
      annotation.editEpoch += 1;
      scheduleAutosave();
      renderAnnotation();
      return rectangle;
    }

    function removeEvidence(fieldId, index) {
      const current = annotation.values[fieldId];
      if (!current) return;
      annotation.values[fieldId] = { ...current, evidenceRegions: current.evidenceRegions.filter((_, itemIndex) => itemIndex !== Number(index)) };
      annotation.editEpoch += 1;
      scheduleAutosave();
      renderAnnotation();
    }

    function markImageFailed() {
      annotation.imageStatus = "failed";
      renderAnnotation();
    }

    function markImageLoaded() {
      annotation.imageStatus = "loaded";
      renderAnnotation();
    }

    function validationFieldIds(error) {
      const ids = error?.details?.fieldIds || (error?.details?.fieldId ? [error.details.fieldId] : []);
      return Array.isArray(ids) ? ids : [];
    }

    async function completeAnnotation() {
      if (annotation.imageStatus === "failed") throw new Error("Image load failed; completion is blocked");
      if (!annotation.sample || !annotation.draft) throw new Error("Sample is required");
      if (annotation.save.status === "pending" || annotation.save.status === "saving" || annotation.savePromise) await flushAutosave();
      if (annotation.save.stale) throw new Error("Draft is stale; reload the server version before completion");
      if (annotation.save.status === "failed") throw new Error("Draft save failed; completion is blocked");
      const submitContext = {
        identityEpoch,
        contextEpoch: annotation.contextEpoch,
        projectId: annotation.projectId,
        sampleId: annotation.sample.id
      };
      try {
        const result = await request(annotationSamplePath(submitContext.sampleId, "submit"), {
          method: "POST", body: { expectedRevision: annotation.draft.revision }
        });
        if (submitContext.identityEpoch !== identityEpoch || submitContext.contextEpoch !== annotation.contextEpoch
          || submitContext.projectId !== annotation.projectId || submitContext.sampleId !== annotation.sample?.id) return result.submission;
        annotation.draft.status = "submitted";
        annotation.queue = annotation.queue.map((sample) => sample.id === annotation.sample.id ? { ...sample, status: "submitted" } : sample);
        renderAnnotation();
        const nextSample = annotation.queue.find((sample) => sample.status !== "submitted");
        if (nextSample) {
          try {
            await openAnnotationSample(nextSample.id);
          } catch {
            setAutosaveStatus("failed", "下一张样本加载失败");
          }
        }
        return result.submission;
      } catch (error) {
        if (submitContext.identityEpoch !== identityEpoch || submitContext.contextEpoch !== annotation.contextEpoch
          || submitContext.projectId !== annotation.projectId || submitContext.sampleId !== annotation.sample?.id) throw error;
        const ids = validationFieldIds(error);
        annotation.errors = Object.fromEntries(ids.map((fieldId) => [fieldId, error.message]));
        const firstField = annotation.fields.find((field) => ids.includes(field.fieldId));
        if (firstField) {
          annotation.expandedDomainId = firstField.domainId;
          renderAnnotation();
          root?.querySelector?.(`[data-annotation-field="${firstField.fieldId}"]`)?.scrollIntoView?.({ block: "center" });
        }
        renderAnnotation();
        throw error;
      }
    }

    function getAnnotationState() {
      return {
        projectId: annotation.projectId,
        queue: clone(annotation.queue),
        sample: clone(annotation.sample),
        openDescription: annotation.draft?.openDescription || "",
        values: valuesArray(),
        confirmedFieldIds: [...annotation.confirmedFieldIds],
        expandedDomainId: annotation.expandedDomainId,
        diffs: annotationDiffs(),
        progress: annotationProgress(),
        save: { ...annotation.save },
        imageStatus: annotation.imageStatus,
        unsentSnapshot: clone(annotation.unsentSnapshot)
      };
    }

    function adjudicationPath(...segments) {
      return ["", "api", "visual-annotations", "projects", encodeURIComponent(adjudication.projectId), ...segments].join("/");
    }

    function evidenceMarkup(imageUrl, regions = []) {
      return `<figure class="visual-annotation-adjudication-evidence">${imageUrl ? `<img src="${escapeHtml(imageUrl)}" alt="裁决证据图片">` : ""}<svg viewBox="0 0 1 1" preserveAspectRatio="none">${regions.map((region) => `<rect x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}"></rect>`).join("")}</svg></figure>`;
    }

    function renderAdjudication() {
      if (!hosts.adjudication) return;
      hosts.adjudication.innerHTML = `<div class="visual-annotation-adjudication-list">${adjudication.items.map((item) => `<article class="visual-annotation-adjudication-item"><h3>${escapeHtml(item.sampleId)} · ${escapeHtml(item.fieldId)}</h3><div class="visual-annotation-adjudication-values"><section><h4>A</h4><p>${escapeHtml(JSON.stringify(item.left?.value))}</p><p>置信度 ${escapeHtml(item.left?.confidence)}</p><p>${escapeHtml(item.left?.note || "")}</p>${evidenceMarkup(item.imageUrl, item.left?.evidenceRegions)}</section><section><h4>B</h4><p>${escapeHtml(JSON.stringify(item.right?.value))}</p><p>置信度 ${escapeHtml(item.right?.confidence)}</p><p>${escapeHtml(item.right?.note || "")}</p>${evidenceMarkup(item.imageUrl, item.right?.evidenceRegions)}</section></div><div class="visual-annotation-adjudication-actions"><button type="button" data-adjudication-select="left" data-adjudication-id="${escapeHtml(item.id)}"${item.resolution ? " disabled" : ""}>采用 A</button><button type="button" data-adjudication-select="right" data-adjudication-id="${escapeHtml(item.id)}"${item.resolution ? " disabled" : ""}>采用 B</button><label>规范值<textarea data-adjudication-canonical="${escapeHtml(item.id)}"${item.resolution ? " disabled" : ""}>${escapeHtml(JSON.stringify(adjudication.canonicalValues[item.id] || item.left))}</textarea></label><button type="button" data-adjudication-select="canonical" data-adjudication-id="${escapeHtml(item.id)}"${item.resolution ? " disabled" : ""}>设为规范值</button>${item.resolution ? `<p>已保存：${escapeHtml(item.resolution.selection)}</p>` : ""}</div></article>`).join("")}</div><button type="button" data-adjudication-resolve${getAdjudicationState().canResolve ? "" : " disabled"}>完成裁决</button>`;
    }

    async function loadAdjudications(projectId) {
      const requestIdentityEpoch = identityEpoch;
      const requestContextEpoch = ++adjudication.contextEpoch;
      adjudication.projectId = String(projectId || "").trim();
      const result = await request(adjudicationPath("adjudications"), { method: "GET" });
      if (requestIdentityEpoch !== identityEpoch || requestContextEpoch !== adjudication.contextEpoch) return [];
      adjudication.items = Array.isArray(result?.adjudications) ? result.adjudications : [];
      adjudication.canonicalValues = {};
      adjudication.resolved = false;
      renderAdjudication();
      return adjudication.items;
    }

    async function saveAdjudication(adjudicationId, selection, canonicalValue) {
      if (!["left", "right", "canonical"].includes(selection)) throw new Error("Resolution selection is required");
      const item = adjudication.items.find((candidate) => candidate.id === adjudicationId);
      if (!item) throw new Error("Unknown adjudication");
      const selectedCanonicalValue = selection === "canonical" ? canonicalValue || adjudication.canonicalValues[adjudicationId] : undefined;
      const requestIdentityEpoch = identityEpoch;
      const requestContextEpoch = adjudication.contextEpoch;
      const requestProjectId = adjudication.projectId;
      const result = await request(adjudicationPath("adjudications", encodeURIComponent(adjudicationId)), {
        method: "PATCH",
        body: { expectedRevision: item.revision, selection, canonicalValue: selectedCanonicalValue, leftAnnotationDigest: item.leftAnnotationDigest, rightAnnotationDigest: item.rightAnnotationDigest }
      });
      if (requestIdentityEpoch !== identityEpoch || requestContextEpoch !== adjudication.contextEpoch
        || requestProjectId !== adjudication.projectId) return null;
      const saved = result?.adjudication || { ...item, resolution: { selection, canonicalValue: selectedCanonicalValue } };
      adjudication.items = adjudication.items.map((candidate) => candidate.id === adjudicationId ? { ...candidate, ...saved, resolution: saved.resolution || { selection, canonicalValue: selectedCanonicalValue } } : candidate);
      renderAdjudication();
      return saved;
    }

    function setCanonicalValue(adjudicationId, canonicalValue) {
      if (!adjudication.items.some((item) => item.id === adjudicationId)) throw new Error("Unknown adjudication");
      adjudication.canonicalValues[adjudicationId] = clone(canonicalValue);
      renderAdjudication();
      return clone(adjudication.canonicalValues[adjudicationId]);
    }

    function getAdjudicationState() {
      return { items: clone(adjudication.items), canResolve: !adjudication.resolved && adjudication.items.every((item) => item.resolution), resolved: adjudication.resolved };
    }

    async function resolveAdjudications() {
      if (!getAdjudicationState().canResolve) throw new Error("Every disagreement requires a saved resolution");
      const requestIdentityEpoch = identityEpoch;
      const requestContextEpoch = adjudication.contextEpoch;
      const requestProjectId = adjudication.projectId;
      const result = await request(adjudicationPath("resolve"), { method: "POST", body: {} });
      if (requestIdentityEpoch !== identityEpoch || requestContextEpoch !== adjudication.contextEpoch
        || requestProjectId !== adjudication.projectId) return null;
      adjudication.resolved = true;
      renderAdjudication();
      return result.resolvedAnnotation;
    }

    async function defaultUpload(path, files, fieldName = "files") {
      if (typeof FormData === "undefined") throw new Error("upload is required when FormData is unavailable");
      const body = new FormData();
      files.forEach((file) => body.append(fieldName, file));
      return request(path, { method: "POST", body });
    }
    const upload = typeof options.upload === "function" ? options.upload : defaultUpload;
    const readForm = typeof options.readForm === "function"
      ? options.readForm
      : (form) => Object.fromEntries(new FormData(form).entries());

    function showSection(name) {
      if (!sectionNames.has(name)) throw new Error(`Unknown visual annotation section: ${name}`);
      sections.forEach((section) => {
        section.hidden = section.dataset.visualAnnotationSection !== name;
      });
      activeSection = name;
      if (name !== "project" && name !== "prefill") cancelDevelopmentPolling();
      else scheduleDevelopmentPolling();
      return name;
    }

    function duplicateValidation() {
      return stateApi.validateDistinctParticipants(admin.roles);
    }

    function renderProject() {
      if (!hosts.project) return;
      const duplicateFields = new Set(duplicateValidation().duplicateFields);
      const selectedIds = Object.values(admin.roles).filter(Boolean);
      const selectors = participantFields.map((field) => {
        const optionsHtml = ["<option value=\"\">Select an active user</option>", ...admin.users.map((user) => {
          const selected = admin.roles[field] === user.id;
          const usedElsewhere = !selected && selectedIds.includes(user.id);
          return `<option value="${escapeHtml(user.id)}"${selected ? " selected" : ""}${usedElsewhere ? " disabled" : ""}>${escapeHtml(user.name || user.id)}</option>`;
        })].join("");
        const error = admin.participantErrors[field] || (duplicateFields.has(field) ? "Duplicate participant selection" : "");
        return `<label>${participantLabels[field]}<select data-visual-participant="${field}">${optionsHtml}</select></label><small data-participant-error="${field}" role="alert">${escapeHtml(error)}</small>`;
      }).join("");
      const summaries = admin.projects.map((project) => projectMetricsMarkup(project, admin.metrics.get(project.id), false, true)).join("");
      const notice = admin.projectNotice ? `<section data-visual-project-notice role="status"><p>${escapeHtml(admin.projectNotice)}</p></section>` : "";
      const recovery = admin.projectId ? `<section class="visual-annotation-admin-recovery"><h3>当前提交</h3>${admin.recoveryItems.length
        ? admin.recoveryItems.map((item) => `<article><p>${escapeHtml(item.sourceSampleId || item.sampleId)} · ${escapeHtml(item.annotationSide)} · v${escapeHtml(item.version)}</p><label>退回原因<input data-visual-return-reason="${escapeHtml(item.submissionId)}"></label><button type="button" data-visual-return-submission-id="${escapeHtml(item.submissionId)}" data-visual-return-project-id="${escapeHtml(item.projectId)}" data-visual-return-sample-id="${escapeHtml(item.sampleId)}">退回返工</button></article>`).join("")
        : "<p>当前没有可退回的已提交标注。</p>"}</section>` : "";
      setDevelopmentHostHtml(hosts.project, `<form data-visual-project-form><label>Project name<input name="name" value="${escapeHtml(admin.projectName)}" required></label>${selectors}<button type="submit"${admin.projectCreatePending ? " disabled" : ""}>Create project</button></form>${notice}${summaries}${recovery}${developmentPrefillMarkup("project")}`);
    }

    function projectMetricsMarkup(project, metrics, interactive = true, adminInteractive = false) {
      const batches = (metrics?.progress?.batch || []).map((batch) => {
        const label = batch.annotationSide === "annotator_a" ? "Annotator A" : "Annotator B";
        return `<p>${label}: ${escapeHtml(batch.submitted)} / ${escapeHtml(batch.total)}</p>`;
      }).join("");
      const disagreement = metrics?.abDisagreementRate
        ? `<p>Disagreements: ${escapeHtml(metrics.abDisagreementRate.disagreements)} / ${escapeHtml(metrics.abDisagreementRate.comparedFields)}</p>`
        : "";
      const heading = adminInteractive
        ? `<button type="button" data-visual-admin-project-id="${escapeHtml(project.id)}">管理 ${escapeHtml(project.name || project.id)}</button>`
        : interactive
        ? `<button type="button" data-annotation-project-id="${escapeHtml(project.id)}">打开 ${escapeHtml(project.name || project.id)}</button>`
        : `<h3>${escapeHtml(project.name || project.id)}</h3>`;
      return `<section data-visual-project-metrics="${escapeHtml(project.id)}">${heading}${batches}${disagreement}</section>`;
    }

    function renderParticipantProjects() {
      if (!hosts.project) return;
      hosts.project.innerHTML = participant.projects.length
        ? `<div class="visual-annotation-participant-projects">${participant.projects.map((project) => projectMetricsMarkup(project, participant.metrics.get(project.id))).join("")}</div>`
        : "<p>暂无可访问的标注项目。</p>";
    }

    function listMarkup(label, items) {
      return `<p><b>${label}:</b> ${items.length ? items.map(escapeHtml).join(", ") : "None"}</p>`;
    }

    const developmentReasonLabels = {
      low_confidence: "低置信度",
      unknown: "未知状态",
      not_observable: "不可观察",
      critical: "关键字段",
      contract_repaired: "结构已修复",
      missing_evidence: "缺少证据"
    };
    const scheduleDevelopmentPoll = typeof options.setTimeout === "function" ? options.setTimeout : setTimeout;
    const cancelDevelopmentPollTimer = typeof options.clearTimeout === "function" ? options.clearTimeout : clearTimeout;

    function captureDevelopmentFocus(host) {
      const activeElement = host?.ownerDocument?.activeElement || root?.ownerDocument?.activeElement || documentRef?.activeElement;
      if (!activeElement || typeof host?.contains !== "function" || !host.contains(activeElement)) return null;
      const attribute = activeElement.getAttributeNames?.().find((name) => name.startsWith("data-development-prefill-"));
      return attribute ? {
        attribute,
        value: activeElement.getAttribute?.(attribute) || "",
        checkboxValue: activeElement.type === "checkbox" ? activeElement.value : undefined
      } : null;
    }

    function restoreDevelopmentFocus(host, descriptor) {
      if (!descriptor) return;
      const candidates = [...(host?.querySelectorAll?.(`[${descriptor.attribute}]`) || [])];
      const matching = candidates.filter((candidate) => (candidate.getAttribute?.(descriptor.attribute) || "") === descriptor.value);
      const target = (descriptor.checkboxValue === undefined
        ? matching[0]
        : matching.find((candidate) => candidate.type === "checkbox" && candidate.value === descriptor.checkboxValue) || matching[0])
        || host?.querySelector?.("[data-development-prefill-review-region]");
      if (!target?.focus) return;
      try { target.focus({ preventScroll: true }); } catch { target.focus(); }
    }

    function setDevelopmentHostHtml(host, markup) {
      const focus = captureDevelopmentFocus(host);
      host.innerHTML = markup;
      restoreDevelopmentFocus(host, focus);
    }

    function developmentPath(...segments) {
      return ["", "api", "visual-annotations", "projects", encodeURIComponent(developmentPrefill.projectId), "development-prefill", ...segments].join("/");
    }

    function cancelDevelopmentPolling() {
      if (developmentPrefill.pollTimer !== null) cancelDevelopmentPollTimer(developmentPrefill.pollTimer);
      developmentPrefill.pollTimer = null;
    }

    function developmentViewIsActive() {
      const rootIsActive = !root?.classList || root.classList.contains("active");
      return rootIsActive && (activeSection === "prefill" || activeSection === "project");
    }

    function developmentContextMatches(projectId, expectedIdentityEpoch) {
      return projectId === developmentPrefill.projectId
        && projectId === admin.projectId
        && expectedIdentityEpoch === identityEpoch
        && options.getCurrentUser()?.role === "admin";
    }

    function developmentRequestMatches(projectId, expectedIdentityEpoch, requestVersion) {
      return developmentContextMatches(projectId, expectedIdentityEpoch)
        && requestVersion === developmentPrefill.requestVersion;
    }

    function developmentHasWork(batch = developmentPrefill.batch) {
      return (batch?.samples || []).some((sample) => sample.state === "pending" || sample.state === "running");
    }

    function developmentMutationInFlight() {
      return [...developmentPrefill.pending].some((key) => key !== "reload");
    }

    function scheduleDevelopmentPolling() {
      cancelDevelopmentPolling();
      if (!developmentHasWork() || developmentMutationInFlight() || !developmentViewIsActive()) return;
      const projectId = developmentPrefill.projectId;
      const expectedIdentityEpoch = identityEpoch;
      const callback = async () => {
        developmentPrefill.pollTimer = null;
        if (!developmentContextMatches(projectId, expectedIdentityEpoch)
          || developmentMutationInFlight() || !developmentViewIsActive()) return null;
        return reloadDevelopmentPrefill({ polling: true });
      };
      developmentPrefill.pollTimer = scheduleDevelopmentPoll(callback, 1500);
      developmentPrefill.pollTimer?.unref?.();
    }

    function developmentSampleValues(sample) {
      if (!sample) return [];
      if (!Array.isArray(sample.reviewValues)) {
        sample.reviewValues = clone(sample.finalValues || sample.modelResult?.values || []);
      }
      return sample.reviewValues;
    }

    function selectDevelopmentSample() {
      const samples = developmentPrefill.batch?.samples || [];
      const current = samples.find((sample) => sample.sampleId === developmentPrefill.selectedSampleId);
      if (current && ["ready", "confirmed"].includes(current.state)) return current;
      const next = samples.find((sample) => sample.state === "ready" && sample.reviewFlags?.length)
        || samples.find((sample) => ["ready", "confirmed"].includes(sample.state))
        || null;
      developmentPrefill.selectedSampleId = next?.sampleId || "";
      developmentPrefill.showAll = false;
      return next;
    }

    function setDevelopmentBatch(batch) {
      const prior = new Map((developmentPrefill.batch?.samples || []).map((sample) => [sample.sampleId, sample.reviewValues]));
      developmentPrefill.batch = batch ? clone(batch) : null;
      (developmentPrefill.batch?.samples || []).forEach((sample) => {
        if (prior.has(sample.sampleId) && sample.state === "ready") sample.reviewValues = prior.get(sample.sampleId);
      });
      if (developmentPrefill.batch?.report) developmentPrefill.report = clone(developmentPrefill.batch.report);
      selectDevelopmentSample();
      renderProject();
      renderPrefill();
      scheduleDevelopmentPolling();
      return developmentPrefill.batch;
    }

    function developmentCounts() {
      const samples = developmentPrefill.batch?.samples || [];
      return Object.fromEntries(["pending", "running", "ready", "failed", "confirmed"]
        .map((state) => [state, samples.filter((sample) => sample.state === state).length]));
    }

    function developmentFieldMarkup(sample, field, entry, flag) {
      const reasons = flag?.reasons || [];
      const critical = reasons.includes("critical") || field.errorSeverity === "critical";
      const reasonMarkup = reasons.map((reason) => `<span class="development-visual-prefill-reason">${escapeHtml(developmentReasonLabels[reason] || reason)}</span>`).join("");
      const evidence = (entry?.evidenceRegions || []).map((region, index) => `<span>${index + 1}: ${escapeHtml([region.x, region.y, region.width, region.height].join(", "))}</span>`).join("");
      const confirmed = sample.state === "confirmed" ? " disabled" : "";
      return `<article class="development-visual-prefill-field${critical ? " development-visual-prefill-field-critical" : ""}" data-development-prefill-field="${escapeHtml(field.fieldId)}">
        <header><b>${escapeHtml(field.nameZh || field.fieldId)}</b><small>${escapeHtml(field.fieldId)}</small></header>
        <div class="development-visual-prefill-reasons">${reasonMarkup}</div>
        <label>状态<select data-development-prefill-field-state="${escapeHtml(field.fieldId)}"${confirmed}><option value="observed"${entry?.state === "observed" ? " selected" : ""}>已观察</option><option value="not_applicable"${entry?.state === "not_applicable" ? " selected" : ""}>不适用</option><option value="not_observable"${entry?.state === "not_observable" ? " selected" : ""}>不可观察</option><option value="unknown"${entry?.state === "unknown" ? " selected" : ""}>未知</option></select></label>
        <label>值${fieldValueMarkup(field, entry, "development-prefill", sample.state === "confirmed")}</label>
        <label>备注<input type="text" data-development-prefill-field-note="${escapeHtml(field.fieldId)}" value="${escapeHtml(entry?.note || "")}"${confirmed}></label>
        <p>置信度 ${escapeHtml(entry?.confidence ?? "-")}</p>
        ${evidence ? `<div class="development-visual-prefill-evidence"><b>证据区域</b>${evidence}</div>` : ""}
      </article>`;
    }

    function developmentReviewMarkup(hostKey) {
      const sample = selectDevelopmentSample();
      if (!sample) return "";
      const values = new Map(developmentSampleValues(sample).map((entry) => [entry.fieldId, entry]));
      const flags = new Map((sample.reviewFlags || []).map((flag) => [flag.fieldId, flag]));
      const fields = (sample.applicableFields || []).filter((field) => developmentPrefill.showAll || flags.has(field.fieldId));
      const selectable = (developmentPrefill.batch?.samples || []).filter((item) => ["ready", "confirmed"].includes(item.state) && (item.reviewFlags?.length || item.sampleId === sample.sampleId));
      const fieldRegionId = `development-visual-prefill-fields-${hostKey}`;
      return `<section class="development-visual-prefill-review" data-development-prefill-review-region tabindex="-1">
        <header><div><h4>异常优先复核</h4><p>${escapeHtml(sample.sampleId)} · ${escapeHtml(sample.state)}</p></div><div>${selectable.map((item) => `<button type="button" data-development-prefill-select-sample="${escapeHtml(item.sampleId)}"${item.sampleId === sample.sampleId ? " disabled" : ""}>${escapeHtml(item.sampleId)}</button>`).join("")}</div></header>
        <div class="development-visual-prefill-review-grid">
          <figure><img src="/api/visual-annotations/projects/${encodeURIComponent(developmentPrefill.projectId)}/samples/${encodeURIComponent(sample.sampleId)}/image" alt="${escapeHtml(sample.sampleId)}"><figcaption>受保护的项目样本图</figcaption></figure>
          <div class="development-visual-prefill-fields" id="${fieldRegionId}">${fields.length ? fields.map((field) => developmentFieldMarkup(sample, field, values.get(field.fieldId), flags.get(field.fieldId))).join("") : "<p>此图没有异常字段。</p>"}</div>
        </div>
        <footer><button type="button" data-development-prefill-view-all aria-expanded="${developmentPrefill.showAll}" aria-controls="${fieldRegionId}">${developmentPrefill.showAll ? "仅看异常" : "查看全部"}</button>${sample.state === "ready" && flags.size ? `<button type="button" class="primary-button" data-development-prefill-confirm-sample="${escapeHtml(sample.sampleId)}">确认整张并下一张</button>` : ""}</footer>
      </section>`;
    }

    function developmentReportMarkup(report) {
      const labels = report?.labels || ["Development validation", "AI prefill", "Single human review", "Not a blind A/B experiment"];
      const metrics = report ? `<p>成功 ${escapeHtml(report.successfulImageCount)} · 失败 ${escapeHtml(report.failedImageCount)} · 复核比例 ${escapeHtml(report.reviewRatio)} · 修改率 ${escapeHtml(report.modificationRate)}</p>` : "";
      return `<section class="development-visual-prefill-report"><h4>开发验证报告</h4><div>${labels.map((label) => `<span>${escapeHtml(label)}</span>`).join("")}</div>${metrics}</section>`;
    }

    function developmentFailureDiagnosticsMarkup(failure = {}) {
      const details = [];
      if (failure.code) details.push(failure.code);
      if (failure.finishReason !== undefined && failure.finishReason !== null) details.push(`finish: ${failure.finishReason}`);
      if (failure.providerRequestId) details.push(`request: ${failure.providerRequestId}`);
      if (Number.isInteger(failure.providerCallCount)) details.push(`calls: ${failure.providerCallCount}`);
      if (Array.isArray(failure.responseKeys) && failure.responseKeys.length) details.push(`keys: ${failure.responseKeys.join(", ")}`);
      return details.length ? `<small>${details.map(escapeHtml).join(" · ")}</small>` : "";
    }

    function developmentPrefillMarkup(hostKey) {
      if (options.getCurrentUser()?.role !== "admin" || developmentPrefill.capability !== "allowed"
        || !developmentPrefill.projectId || developmentPrefill.projectId !== admin.projectId) return "";
      const batch = developmentPrefill.batch;
      const counts = developmentCounts();
      const samples = batch?.samples || [];
      const smoke = samples.find((sample) => sample.sampleId === batch?.smokeSampleId) || samples[0];
      const provenance = smoke?.modelResult?.provenance || {};
      const usage = provenance.usage || {};
      const maxCompletionCountPerImage = batch?.maxProviderCallsPerImage || 2;
      const projectedRemainingImageCount = batch?.projectedRemainingImageCount ?? Math.max(Number(batch?.totalImageCount || 0) - 1, 0);
      const projectedRemainingCompletionCount = batch?.projectedRemainingProviderCallCount ?? projectedRemainingImageCount * maxCompletionCountPerImage;
      const cleanIds = samples.filter((sample) => sample.state === "ready" && !(sample.reviewFlags || []).length).map((sample) => sample.sampleId);
      const reportReady = samples.length && samples.every((sample) => sample.state === "confirmed" || sample.state === "failed");
      const pending = developmentPrefill.pending;
      const progress = batch ? `<div class="development-visual-prefill-progress" role="status" aria-live="polite" aria-atomic="true"><span>待处理 ${counts.pending}</span><span>运行中 ${counts.running}</span><span>就绪 ${counts.ready}</span><span>失败 ${counts.failed}</span><span>已确认 ${counts.confirmed}</span><button type="button" data-development-prefill-reload${pending.has("reload") || developmentMutationInFlight() ? " disabled" : ""}>刷新进度</button></div>` : "";
      const smokeDetails = smoke?.modelResult ? `<dl class="development-visual-prefill-smoke-details"><div><dt>提供商 / 模型</dt><dd>${escapeHtml(provenance.provider || batch.provider || "-")} / ${escapeHtml(provenance.resolvedModel || batch.resolvedModel || provenance.requestedModel || batch.requestedModel || "-")}</dd></div><div><dt>验证</dt><dd>${smoke.modelResult.repaired ? "修复后通过" : "通过"}</dd></div><div><dt>延迟</dt><dd>${escapeHtml(provenance.providerLatencyMs ?? "-")} ms</dd></div><div><dt>令牌</dt><dd>${usage.available ? escapeHtml(usage.totalTokens ?? "-") : "不可用"}</dd></div><div><dt>实际提供商调用</dt><dd>${escapeHtml(provenance.providerCallCount ?? "-")}</dd></div><div><dt>剩余图片 / 最大调用</dt><dd>${escapeHtml(projectedRemainingImageCount)} / ${escapeHtml(projectedRemainingCompletionCount)}</dd></div></dl>` : "";
      const approval = batch && ["ready", "confirmed"].includes(smoke?.state) && !batch.remainingApprovedAt
        ? `<button type="button" data-development-prefill-approve-remaining${pending.has("approve") ? " disabled" : ""}>批准剩余 ${escapeHtml(projectedRemainingImageCount)} 张图片（最多 ${escapeHtml(projectedRemainingCompletionCount)} 次提供商调用）</button>` : "";
      const failures = samples.filter((sample) => sample.state === "failed").map((sample) => `<article class="development-visual-prefill-failure"><span>${escapeHtml(sample.sampleId)} · ${escapeHtml(sample.failure?.category || "unknown")}</span>${developmentFailureDiagnosticsMarkup(sample.failure)}${sample.failure?.retryable ? `<button type="button" data-development-prefill-retry="${escapeHtml(sample.sampleId)}">重试（最多 ${escapeHtml(maxCompletionCountPerImage)} 次提供商调用，可能产生费用）</button>` : ""}</article>`).join("");
      return `<section class="development-visual-prefill-panel">
        <header><div><p class="eyebrow">Development only</p><h3>测试真实预标注</h3><p>与正式 A/B 标注和裁决完全分离。</p></div>${batch ? "" : `<button type="button" data-development-prefill-smoke${pending.has("smoke") ? " disabled" : ""}>确认费用并测试 1 张图片（最多 2 次提供商调用）</button>`}</header>
        ${progress}${smokeDetails}${approval}${failures}
        ${developmentPrefill.error ? `<p class="development-visual-prefill-error" role="alert">${escapeHtml(developmentPrefill.error)}</p>` : ""}
        ${developmentReviewMarkup(hostKey)}
        ${cleanIds.length ? `<button type="button" data-development-prefill-bulk-confirm>批量确认 ${cleanIds.length} 张无异常图片</button><small>${cleanIds.map(escapeHtml).join(", ")}</small>` : ""}
        ${batch ? `<button type="button" data-development-prefill-report${reportReady && !pending.has("report") ? "" : " disabled"}>生成开发验证报告</button>` : ""}
        ${developmentReportMarkup(developmentPrefill.report)}
      </section>`;
    }

    function renderImportStatus() {
      const status = hosts.import?.querySelector?.("[data-visual-import-status]");
      if (!status) return;
      status.innerHTML = `
        <p>Metadata file: ${admin.metadataFileName ? escapeHtml(admin.metadataFileName) : "None"}</p>
        ${admin.previewPending ? '<p role="status">Reading metadata...</p>' : ""}
        <p>Preview rows: ${admin.previewRows.length}</p>
        ${listMarkup("Missing", admin.matching.missing)}
        ${listMarkup("Extra", admin.matching.extra)}
        ${listMarkup("Duplicate", admin.matching.duplicates)}
        ${admin.previewErrors.map((message) => `<p role="alert">${escapeHtml(message)}</p>`).join("")}
        ${admin.operationErrors.import ? `<p role="alert">${escapeHtml(admin.operationErrors.import)}</p>` : ""}
        <p>Uploaded: ${admin.uploadedByFilename.size} / ${admin.previewRows.length}</p>
        <button type="button" data-visual-upload-activate${admin.previewPending || !admin.matching.valid || admin.previewErrors.length || admin.uploadOperations.has(importContextKey()) ? " disabled" : ""}>Upload and activate</button>`;
    }

    function renderImport() {
      if (!hosts.import) return;
      hosts.import.innerHTML = `<div data-visual-import-controls>
        <label>CSV or XLSX metadata<input type="file" data-visual-metadata accept=".csv,.xlsx"></label>
        <label>Sample images<input type="file" data-visual-images accept="image/*" multiple></label>
        <div data-visual-import-status></div>
      </div>`;
      renderImportStatus();
    }

    function renderPrefill() {
      if (!hosts.prefill) return;
      const estimate = admin.estimate;
      setDevelopmentHostHtml(hosts.prefill, `<section data-prefill-mode="simulation">
        <h3>Simulation mode</h3>
        <p>Image count: ${escapeHtml(estimate?.imageCount ?? 0)}</p>
        <p>Model: ${escapeHtml(estimate?.model || "-")}</p>
        <p>Estimated calls: ${escapeHtml(estimate?.estimatedCalls ?? 0)}</p>
        <p>Estimated cost: ¥0.00</p>
        <p>Assisted count: ${escapeHtml(estimate?.assistedCount ?? 0)}</p>
        <p>Manual count: ${escapeHtml(estimate?.manualCount ?? 0)}</p>
        ${admin.operationErrors.prefill ? `<p role="alert">${escapeHtml(admin.operationErrors.prefill)}</p>` : ""}
        <button type="button" data-visual-estimate${admin.approvalAccepted || admin.approvalInFlight ? " disabled" : ""}>Estimate</button>
        <button type="button" data-visual-approve${!estimate || admin.approvalAccepted || admin.approvalInFlight ? " disabled" : ""}>Approve simulation</button>
      </section>${developmentPrefillMarkup("prefill")}`);
    }

    function resetDevelopmentPrefill(projectId = "") {
      cancelDevelopmentPolling();
      developmentPrefill.requestVersion += 1;
      developmentPrefill.projectId = String(projectId || "").trim();
      developmentPrefill.batch = null;
      developmentPrefill.report = null;
      developmentPrefill.selectedSampleId = "";
      developmentPrefill.showAll = false;
      developmentPrefill.pending = new Set();
      developmentPrefill.error = "";
      developmentPrefill.capability = "unknown";
      developmentPrefill.reconcileAfterMutations = false;
    }

    async function reloadDevelopmentPrefill({ polling = false } = {}) {
      const projectId = developmentPrefill.projectId;
      if (!projectId || developmentPrefill.pending.has("reload") || developmentMutationInFlight()) return developmentPrefill.batch;
      const expectedIdentityEpoch = identityEpoch;
      const requestVersion = ++developmentPrefill.requestVersion;
      const pending = developmentPrefill.pending;
      pending.add("reload");
      if (!polling) { renderProject(); renderPrefill(); }
      try {
        const result = await request(developmentPath(""), { method: "GET" });
        if (!developmentRequestMatches(projectId, expectedIdentityEpoch, requestVersion) || !developmentViewIsActive()) return null;
        developmentPrefill.capability = "allowed";
        developmentPrefill.error = "";
        return setDevelopmentBatch(result?.batch || null);
      } catch (error) {
        if (!developmentRequestMatches(projectId, expectedIdentityEpoch, requestVersion)) return null;
        if (polling && !developmentViewIsActive()) return null;
        if (error?.status === 404 && error?.code === "DEVELOPMENT_VISUAL_BATCH_NOT_FOUND") {
          developmentPrefill.capability = "allowed";
          developmentPrefill.error = "";
          return setDevelopmentBatch(null);
        }
        if (error?.status === 403) {
          cancelDevelopmentPolling();
          developmentPrefill.capability = "denied";
          developmentPrefill.batch = null;
          developmentPrefill.report = null;
          developmentPrefill.selectedSampleId = "";
          developmentPrefill.error = "";
        }
        else developmentPrefill.error = error.message;
        renderProject();
        renderPrefill();
        return null;
      } finally {
        pending.delete("reload");
        if (developmentRequestMatches(projectId, expectedIdentityEpoch, requestVersion)
          && (!polling || developmentViewIsActive())) {
          renderProject();
          renderPrefill();
          scheduleDevelopmentPolling();
        }
      }
    }

    function confirmDevelopmentAction(message) {
      const confirm = typeof options.confirm === "function" ? options.confirm : globalThis.confirm;
      return typeof confirm === "function" && confirm(message) === true;
    }

    async function developmentMutation(key, segments, requestOptions, responseKey = "batch", advanceFromSampleId = "") {
      if (developmentPrefill.pending.has(key)) return null;
      const projectId = developmentPrefill.projectId;
      const expectedIdentityEpoch = identityEpoch;
      const requestVersion = ++developmentPrefill.requestVersion;
      const pending = developmentPrefill.pending;
      if (developmentMutationInFlight()) developmentPrefill.reconcileAfterMutations = true;
      pending.add(key);
      cancelDevelopmentPolling();
      developmentPrefill.error = "";
      renderProject();
      renderPrefill();
      try {
        const result = await request(developmentPath(...segments), requestOptions);
        if (!developmentRequestMatches(projectId, expectedIdentityEpoch, requestVersion)) return null;
        if (responseKey === "report") {
          developmentPrefill.report = clone(result?.report || null);
          renderProject();
          renderPrefill();
          return developmentPrefill.report;
        }
        const batch = setDevelopmentBatch(result?.batch || null);
        if (advanceFromSampleId) advanceDevelopmentSample(advanceFromSampleId);
        return batch;
      } catch (error) {
        if (developmentRequestMatches(projectId, expectedIdentityEpoch, requestVersion)) {
          developmentPrefill.error = error.message;
          renderProject();
          renderPrefill();
        }
        return null;
      } finally {
        pending.delete(key);
        if (developmentRequestMatches(projectId, expectedIdentityEpoch, requestVersion)) {
          renderProject();
          renderPrefill();
        }
        if (pending === developmentPrefill.pending
          && developmentContextMatches(projectId, expectedIdentityEpoch)
          && !developmentMutationInFlight()) {
          if (developmentPrefill.reconcileAfterMutations) {
            developmentPrefill.reconcileAfterMutations = false;
            await reloadDevelopmentPrefill();
          } else scheduleDevelopmentPolling();
        }
      }
    }

    function startDevelopmentSmoke() {
      if (!confirmDevelopmentAction("确认测试 1 张图片；最多 2 次提供商调用（1 次分析及最多 1 次结构修复），此操作可能产生费用。")) return Promise.resolve(null);
      return developmentMutation("smoke", ["smoke"], { method: "POST", body: { confirmPaidCall: true } });
    }

    function approveDevelopmentRemaining() {
      const imageCount = developmentPrefill.batch?.projectedRemainingImageCount || 0;
      const maximumCompletionCount = developmentPrefill.batch?.projectedRemainingProviderCallCount || 0;
      if (!confirmDevelopmentAction(`确认批准剩余 ${imageCount} 张图片，最多 ${maximumCompletionCount} 次提供商调用；此操作可能产生费用。`)) return Promise.resolve(null);
      return developmentMutation("approve", ["approve-remaining"], { method: "POST", body: { confirmRemainingCalls: true } });
    }

    function retryDevelopmentSample(sampleId) {
      const maximumCompletionCount = developmentPrefill.batch?.maxProviderCallsPerImage || 2;
      if (!confirmDevelopmentAction(`确认重试 ${sampleId}；最多 ${maximumCompletionCount} 次提供商调用，此操作可能再次产生费用。`)) return Promise.resolve(null);
      return developmentMutation(`retry:${sampleId}`, ["samples", encodeURIComponent(sampleId), "retry"], { method: "POST", body: {} });
    }

    function setDevelopmentSelectedSample(sampleId) {
      const sample = (developmentPrefill.batch?.samples || []).find((item) => item.sampleId === sampleId && ["ready", "confirmed"].includes(item.state));
      if (!sample) return null;
      developmentPrefill.selectedSampleId = sample.sampleId;
      developmentPrefill.showAll = false;
      developmentSampleValues(sample);
      renderProject();
      renderPrefill();
      return sample;
    }

    function setDevelopmentReviewShowAll(showAll) {
      developmentPrefill.showAll = Boolean(showAll);
      renderProject();
      renderPrefill();
      return developmentPrefill.showAll;
    }

    function advanceDevelopmentSample(confirmedSampleId) {
      const next = (developmentPrefill.batch?.samples || []).find((sample) => sample.sampleId !== confirmedSampleId
        && sample.state === "ready" && sample.reviewFlags?.length);
      if (!next) return selectDevelopmentSample();
      developmentPrefill.selectedSampleId = next.sampleId;
      developmentPrefill.showAll = false;
      developmentSampleValues(next);
      renderProject();
      renderPrefill();
      return next;
    }

    function setDevelopmentFieldValue(fieldId, patch = {}) {
      const sample = selectDevelopmentSample();
      if (!sample || sample.state !== "ready") throw new Error("A ready development sample is required");
      const values = developmentSampleValues(sample);
      const index = values.findIndex((entry) => entry.fieldId === fieldId);
      if (index < 0) throw new Error("Unknown development prefill field");
      const next = { ...values[index], ...clone(patch), fieldId };
      if (next.state !== "observed") next.value = null;
      values[index] = next;
      renderProject();
      renderPrefill();
      return clone(next);
    }

    function confirmDevelopmentSample(sampleId) {
      const sample = (developmentPrefill.batch?.samples || []).find((item) => item.sampleId === sampleId);
      if (!sample || sample.state !== "ready") return Promise.resolve(null);
      const resolvedFieldIds = (sample.reviewFlags || []).map((flag) => flag.fieldId);
      return developmentMutation(`confirm:${sampleId}`, ["samples", encodeURIComponent(sampleId), "confirm"], {
        method: "PATCH",
        body: { values: clone(developmentSampleValues(sample)), resolvedFieldIds }
      }, "batch", sampleId);
    }

    function bulkConfirmDevelopmentSamples() {
      const sampleIds = (developmentPrefill.batch?.samples || [])
        .filter((sample) => sample.state === "ready" && !(sample.reviewFlags || []).length)
        .map((sample) => sample.sampleId);
      if (!sampleIds.length) return Promise.resolve(null);
      if (!confirmDevelopmentAction(`确认批量确认 ${sampleIds.length} 张无异常图片：${sampleIds.join(", ")}`)) return Promise.resolve(null);
      return developmentMutation("bulk", ["bulk-confirm"], { method: "POST", body: { confirm: true, sampleIds } });
    }

    function createDevelopmentReport() {
      return developmentMutation("report", ["report"], { method: "POST", body: {} }, "report");
    }

    function invalidateEstimate() {
      admin.estimateEpoch += 1;
      admin.estimate = null;
      admin.approvalAccepted = false;
      admin.approvalInFlight = false;
      admin.approvalToken = null;
      renderPrefill();
    }

    function setParticipant(field, userId) {
      if (!participantFields.includes(field)) throw new Error("Unknown participant role");
      admin.roles[field] = String(userId || "").trim();
      admin.participantErrors = {};
      renderProject();
      return duplicateValidation();
    }

    function resetForIdentityChange() {
      if (annotation.autosaveTimer) clearTimeout(annotation.autosaveTimer);
      annotation.autosaveTimer = null;
      annotation.savePromise = null;
      annotation.contextEpoch += 1;
      annotation.editEpoch = 0;
      admin.users = [];
      admin.projectName = "";
      admin.projectCreateToken += 1;
      admin.projectCreatePending = false;
      admin.roles = { annotatorAId: "", annotatorBId: "", adjudicatorId: "" };
      admin.participantErrors = {};
      admin.projectNotice = "";
      admin.projects = [];
      admin.metrics = new Map();
      admin.projectId = "";
      admin.sampleSet = "";
      admin.recoveryItems = [];
      admin.committedReturns = new Set();
      admin.committedReturnResults = new Map();
      admin.returnInFlight = new Map();
      participant.projects = [];
      participant.metrics = new Map();
      annotation.projectId = "";
      annotation.queue = [];
      annotation.sample = null;
      annotation.input = null;
      annotation.draft = null;
      annotation.fields = [];
      annotation.values = {};
      annotation.confirmedFieldIds = new Set();
      annotation.selectedFieldId = "";
      annotation.unsentSnapshot = null;
      annotation.errors = {};
      annotation.imageStatus = "idle";
      annotation.evidenceStart = null;
      annotation.save = { status: "idle", stale: false, message: "尚未修改" };
      adjudication.projectId = "";
      adjudication.contextEpoch += 1;
      adjudication.items = [];
      adjudication.canonicalValues = {};
      adjudication.status = "idle";
      adjudication.resolved = false;
      resetDevelopmentPrefill();
      resetImport();
      invalidateEstimate();
      renderProject();
      const accordion = root?.querySelector?.(".visual-annotation-domain-accordion");
      if (accordion) accordion.innerHTML = "";
      const overlay = root?.querySelector?.(".visual-annotation-evidence-overlay");
      if (overlay) overlay.innerHTML = "";
      const image = root?.querySelector?.("#visualAnnotationImage");
      if (image) { image.src = ""; image.hidden = true; }
      const placeholder = root?.querySelector?.(".visual-annotation-image-placeholder");
      if (placeholder) placeholder.hidden = false;
      const caption = root?.querySelector?.(".visual-annotation-evidence-stage figcaption");
      if (caption) caption.innerHTML = "";
      const footer = root?.querySelector?.(".visual-annotation-progress");
      if (footer) footer.innerHTML = "";
      if (hosts.adjudication) hosts.adjudication.innerHTML = "";
      sections.forEach((section) => { section.hidden = true; });
      activeSection = null;
    }

    function userIdentityKey(user) {
      return user?.id && user?.role ? `${user.id}:${user.role}` : "guest";
    }

    function onCurrentUserChanged(user = options.getCurrentUser()) {
      const nextIdentityKey = userIdentityKey(user);
      if (nextIdentityKey !== currentIdentityKey) {
        currentIdentityKey = nextIdentityKey;
        identityEpoch += 1;
        initializePromise = null;
        resetForIdentityChange();
      }
      if (user?.role !== "admin") return Promise.resolve([]);
      if (initializePromise) return initializePromise;
      const expectedIdentityKey = currentIdentityKey;
      const expectedIdentityEpoch = identityEpoch;
      let loaded = false;
      let operation;
      operation = (async () => {
        try {
          const result = await request("/api/auth/users", { method: "GET" });
          if (expectedIdentityKey !== currentIdentityKey || expectedIdentityEpoch !== identityEpoch) return [];
          admin.users = (Array.isArray(result?.users) ? result.users : []).filter((user) => user?.status === "active");
          let projects = [];
          try {
            const projectResult = await request(`${participantPath("projects")}?summary=true`, { method: "GET" });
            if (expectedIdentityKey !== currentIdentityKey || expectedIdentityEpoch !== identityEpoch) return [];
            projects = Array.isArray(projectResult?.projects) ? projectResult.projects : [];
          } catch {
            projects = [];
          }
          const metricEntries = await Promise.all(projects.map(async (project) => {
            try {
              const metricResult = await request(participantPath("projects", encodeURIComponent(project.id), "metrics"), { method: "GET" });
              return [project.id, metricResult?.metrics || null];
            } catch {
              return [project.id, null];
            }
          }));
          if (expectedIdentityKey !== currentIdentityKey || expectedIdentityEpoch !== identityEpoch) return [];
          admin.projects = projects;
          admin.metrics = new Map(metricEntries);
          loaded = true;
          renderProject();
          return admin.users;
        } catch (error) {
          if (expectedIdentityKey === currentIdentityKey && expectedIdentityEpoch === identityEpoch) {
            admin.participantErrors = Object.fromEntries(participantFields.map((field) => [field, error.message]));
            renderProject();
          }
          return [];
        } finally {
          if (!loaded && initializePromise === operation
            && expectedIdentityKey === currentIdentityKey && expectedIdentityEpoch === identityEpoch) initializePromise = null;
        }
      })();
      initializePromise = operation;
      return initializePromise;
    }

    function initializeAdmin() {
      return onCurrentUserChanged(options.getCurrentUser());
    }

    function activate() {
      const user = options.getCurrentUser();
      if (user?.role === "admin") {
        onCurrentUserChanged(user);
        showSection("project");
        return initializeAdmin();
      }
      onCurrentUserChanged(user);
      return user?.id ? loadParticipantProjects() : Promise.resolve([]);
    }

    async function loadParticipantProjects() {
      const expectedIdentityKey = currentIdentityKey;
      const expectedIdentityEpoch = identityEpoch;
      const result = await request(participantPath("projects"), { method: "GET" });
      if (expectedIdentityKey !== currentIdentityKey || expectedIdentityEpoch !== identityEpoch) return [];
      const projects = Array.isArray(result?.projects) ? result.projects : [];
      const metricEntries = await Promise.all(projects.map(async (project) => {
        try {
          const result = await request(participantPath("projects", encodeURIComponent(project.id), "metrics"), { method: "GET" });
          return [project.id, result?.metrics || null];
        } catch {
          return [project.id, null];
        }
      }));
      if (expectedIdentityKey !== currentIdentityKey || expectedIdentityEpoch !== identityEpoch) return [];
      participant.projects = projects;
      participant.metrics = new Map(metricEntries);
      renderParticipantProjects();
      if (participant.projects.length === 1) await openParticipantProject(participant.projects[0].id);
      else showSection("project");
      return participant.projects;
    }

    async function openParticipantProject(projectId) {
      const project = participant.projects.find((item) => item.id === projectId);
      if (!project) throw new Error("Unknown visual annotation project");
      if (project.projectRole === "adjudicator") {
        showSection("adjudication");
        await loadAdjudications(project.id);
        return project;
      }
      showSection("workbench");
      await loadAnnotationQueue(project.id);
      const sample = annotation.queue.find((item) => item.status !== "submitted") || annotation.queue[0];
      if (sample) await openAnnotationSample(sample.id);
      return project;
    }

    async function loadAdminRecovery(projectId) {
      const normalized = String(projectId || "").trim();
      const result = await request(`/api/visual-annotations/projects/${encodeURIComponent(normalized)}/submissions/current`, { method: "GET" });
      if (admin.projectId !== normalized) return [];
      admin.recoveryItems = Array.isArray(result?.submissions) ? result.submissions : [];
      renderProject();
      return admin.recoveryItems;
    }

    async function openAdminProject(projectId) {
      const project = admin.projects.find((item) => item.id === projectId);
      if (!project) throw new Error("Unknown visual annotation project");
      selectProject(project.id);
      admin.projectNotice = "";
      if (project.status === "draft") {
        showSection("import");
        return project;
      }
      admin.estimate = [...(project.prefillEstimates || [])].at(-1) || null;
      admin.approvalAccepted = Boolean(project.activePrefillBatchId);
      if (!admin.approvalAccepted) showSection("prefill");
      await reloadDevelopmentPrefill();
      if (!admin.approvalAccepted) {
        renderPrefill();
        return project;
      }
      const assignedEmail = (roleId) => {
        const userId = project.roles?.[roleId];
        const user = admin.users.find((item) => item.id === userId);
        return user?.email || user?.name || userId || "unassigned";
      };
      admin.projectNotice = `Simulation approved. Sign in as Annotator A (${assignedEmail("annotatorAId")}) or Annotator B (${assignedEmail("annotatorBId")}) to begin annotation.`;
      await loadAdminRecovery(project.id);
      showSection("project");
      return project;
    }

    async function createProject(input = {}) {
      const createToken = ++admin.projectCreateToken;
      admin.projectCreatePending = true;
      admin.projectName = String(input.name || "");
      participantFields.forEach((field) => {
        if (Object.prototype.hasOwnProperty.call(input, field)) admin.roles[field] = String(input[field] || "").trim();
      });
      const validation = duplicateValidation();
      if (!String(input.name || "").trim() || !validation.valid) {
        const message = validation.duplicateFields.length ? "Duplicate participant selection" : "Project name and three participants are required";
        if (createToken === admin.projectCreateToken) {
          admin.projectCreatePending = false;
          admin.participantErrors = Object.fromEntries(participantFields.map((field) => [field, message]));
          renderProject();
        }
        throw new Error(message);
      }
      admin.participantErrors = {};
      renderProject();
      try {
        const result = await request("/api/visual-annotations/projects", {
          method: "POST",
          body: { name: String(input.name).trim(), ...admin.roles }
        });
        if (createToken === admin.projectCreateToken) {
          selectProject(result?.project?.id);
          showSection("import");
        }
        return result?.project;
      } catch (error) {
        if (createToken === admin.projectCreateToken) {
          admin.participantErrors = Object.fromEntries(participantFields.map((field) => [field, error.message]));
          renderProject();
        }
        throw error;
      } finally {
        if (createToken === admin.projectCreateToken) {
          admin.projectCreatePending = false;
          renderProject();
        }
      }
    }

    function resetImport({ rebuildControls = true, metadataFileName = "", previewPending = false } = {}) {
      admin.importEpoch += 1;
      admin.metadataFileName = metadataFileName;
      admin.previewPending = previewPending;
      admin.previewRows = [];
      admin.previewErrors = [];
      admin.selectedFiles = [];
      admin.matching = stateApi.matchImageFiles([], []);
      admin.uploadedByFilename = new Map();
      admin.activationResult = null;
      admin.activationSignature = "";
      admin.operationErrors.import = "";
      if (rebuildControls) renderImport();
      else renderImportStatus();
    }

    function selectProject(projectId) {
      const normalized = String(projectId || "").trim();
      if (normalized !== admin.projectId) {
        admin.projectId = normalized;
        resetDevelopmentPrefill(normalized);
        admin.projectNotice = "";
        admin.recoveryItems = [];
        resetImport();
        invalidateEstimate();
      }
      return admin.projectId;
    }

    async function previewImport(metadataFile) {
      if (!admin.projectId) throw new Error("Project is required");
      resetImport({ rebuildControls: false, metadataFileName: metadataFile?.name || "", previewPending: true });
      const projectId = admin.projectId;
      const importEpoch = admin.importEpoch;
      try {
        const result = await upload(
          `/api/visual-annotations/projects/${encodeURIComponent(projectId)}/import-preview`,
          [metadataFile],
          "metadata"
        );
        if (projectId !== admin.projectId || importEpoch !== admin.importEpoch) throw new Error("Import context changed");
        admin.previewRows = Array.isArray(result?.rows) ? result.rows : [];
        admin.previewErrors = Array.isArray(result?.errors) ? result.errors.map((error) => error?.message || String(error)) : [];
        admin.previewPending = false;
        if (!admin.previewRows.length && !admin.previewErrors.length) admin.previewErrors = ["Metadata preview returned no rows"];
        admin.matching = stateApi.matchImageFiles(admin.previewRows, admin.selectedFiles);
        setSampleSet(admin.previewRows.map((row) => `${row.sampleId}:${row.imageFileName}`).join("|"));
        renderImportStatus();
        return admin.previewRows;
      } catch (error) {
        if (projectId === admin.projectId && importEpoch === admin.importEpoch) {
          admin.previewPending = false;
          admin.previewErrors = [error.message];
          renderImportStatus();
        }
        throw error;
      }
    }

    function selectImages(files) {
      const selectedFiles = [...(files || [])];
      const previous = admin.selectedFiles.map((file) => stateApi.normalizeFilename(file.name)).join("|");
      const next = selectedFiles.map((file) => stateApi.normalizeFilename(file.name)).join("|");
      admin.selectedFiles = selectedFiles;
      admin.matching = stateApi.matchImageFiles(admin.previewRows, admin.selectedFiles);
      if (previous !== next) {
        admin.importEpoch += 1;
        admin.uploadedByFilename = new Map();
        admin.activationResult = null;
        admin.activationSignature = "";
      }
      renderImportStatus();
      return admin.matching;
    }

    function importContextKey(projectId = admin.projectId, importEpoch = admin.importEpoch) {
      return `${projectId}:${importEpoch}`;
    }

    function uploadAndActivate() {
      const operationKey = importContextKey();
      if (admin.uploadOperations.has(operationKey)) return admin.uploadOperations.get(operationKey);
      if (admin.previewErrors.length) return Promise.reject(new Error("Metadata preview has errors"));
      if (!admin.matching.valid) return Promise.reject(new Error("Image files do not match the metadata preview"));
      const projectId = admin.projectId;
      const importEpoch = admin.importEpoch;
      const matching = admin.matching;
      const assertCurrent = () => {
        if (projectId !== admin.projectId || importEpoch !== admin.importEpoch) throw new Error("Import context changed");
      };
      const operation = (async () => {
        const pending = matching.bindings.filter((binding) => !admin.uploadedByFilename.has(binding.name));
        for (const chunk of chunks(pending, 8)) {
          const result = await upload("/api/reference-assets/upload", chunk.map((binding) => binding.file), "files");
          assertCurrent();
          const assets = Array.isArray(result?.assets) ? result.assets : [];
          const assetsByName = new Map();
          assets.forEach((asset) => {
            const name = stateApi.normalizeFilename(asset?.fileName);
            assetsByName.set(name, [...(assetsByName.get(name) || []), asset]);
          });
          const validChunk = assets.length === chunk.length && chunk.every((binding) => {
            const matches = assetsByName.get(binding.name);
            return matches?.length === 1 && String(matches[0]?.id || "").trim();
          });
          if (!validChunk) throw new Error("Uploaded assets did not align with filenames");
          chunk.forEach((binding) => admin.uploadedByFilename.set(binding.name, assetsByName.get(binding.name)[0].id));
          renderImportStatus();
        }
        assertCurrent();
        const bindings = matching.bindings.map((binding) => ({
          row: binding.row,
          referenceAssetId: admin.uploadedByFilename.get(binding.name)
        }));
        const assetIds = bindings.map((binding) => binding.referenceAssetId).filter(Boolean);
        if (bindings.length !== matching.bindings.length || assetIds.length !== bindings.length || new Set(assetIds).size !== assetIds.length) {
          throw new Error("Every expected filename must map to exactly one uploaded reference asset");
        }
        const signature = bindings.map((binding) => `${binding.row.imageFileName}:${binding.referenceAssetId}`).join("|");
        if (admin.activationResult && admin.activationSignature === signature) return admin.activationResult;
        const result = await request(
          `/api/visual-annotations/projects/${encodeURIComponent(projectId)}/samples/activate`,
          { method: "POST", body: { rows: bindings } }
        );
        assertCurrent();
        admin.activationResult = result;
        admin.activationSignature = signature;
        showSection("prefill");
        renderImportStatus();
        return result;
      })();
      admin.uploadOperations.set(operationKey, operation);
      renderImportStatus();
      operation.then(
        () => {
          if (admin.uploadOperations.get(operationKey) === operation) admin.uploadOperations.delete(operationKey);
          if (operationKey === importContextKey()) renderImportStatus();
        },
        () => {
          if (admin.uploadOperations.get(operationKey) === operation) admin.uploadOperations.delete(operationKey);
          if (operationKey === importContextKey()) renderImportStatus();
        }
      );
      return operation;
    }

    function setSampleSet(sampleSet) {
      const normalized = String(sampleSet || "");
      if (normalized !== admin.sampleSet) {
        if (admin.approvalAccepted) throw new Error("Prefill assignment was already approved");
        admin.sampleSet = normalized;
        invalidateEstimate();
      }
      return admin.sampleSet;
    }

    async function estimatePrefill(sampleSet = admin.sampleSet) {
      if (!admin.projectId) throw new Error("Project is required");
      if (admin.approvalAccepted) throw new Error("Prefill assignment was already approved");
      if (String(sampleSet) !== admin.sampleSet) setSampleSet(sampleSet);
      invalidateEstimate();
      const epoch = admin.estimateEpoch;
      const projectId = admin.projectId;
      const expectedSampleSet = admin.sampleSet;
      const result = await request(
        `/api/visual-annotations/projects/${encodeURIComponent(projectId)}/prefill/estimate`,
        { method: "POST", body: { mode: "simulation" } }
      );
      if (epoch !== admin.estimateEpoch || projectId !== admin.projectId || expectedSampleSet !== admin.sampleSet) {
        throw new Error("Estimate context changed");
      }
      if (!result?.estimate?.id || result.estimate.mode !== "simulation") throw new Error("A simulation estimate is required");
      admin.estimate = result.estimate;
      renderPrefill();
      return admin.estimate;
    }

    async function approvePrefill(estimateId) {
      if (!admin.estimate?.id || estimateId !== admin.estimate.id) throw new Error("Approval requires the latest estimate ID");
      if (admin.approvalAccepted) throw new Error("Estimate was already approved");
      if (admin.approvalInFlight) throw new Error("Estimate approval is already in progress");
      admin.approvalInFlight = true;
      const approvalToken = {};
      const projectId = admin.projectId;
      const estimateEpoch = admin.estimateEpoch;
      admin.approvalToken = approvalToken;
      renderPrefill();
      try {
        const result = await request(
          `/api/visual-annotations/projects/${encodeURIComponent(projectId)}/prefill/approve`,
          { method: "POST", body: { estimateId: admin.estimate.id } }
        );
        if (admin.approvalToken === approvalToken && admin.projectId === projectId
          && admin.estimateEpoch === estimateEpoch && admin.estimate?.id === estimateId) {
          admin.approvalAccepted = true;
          renderPrefill();
        }
        return result?.estimate;
      } finally {
        if (admin.approvalToken === approvalToken) {
          admin.approvalInFlight = false;
          admin.approvalToken = null;
          renderPrefill();
        }
      }
    }

    function returnForRework({ projectId, sampleId, submissionId, reason, refresh } = {}) {
      const normalizedReason = String(reason || "").trim();
      if (!normalizedReason) return Promise.reject(new Error("Return reason is required"));
      const key = [projectId, sampleId, submissionId].map((value) => String(value || "").trim()).join(":");
      if (admin.returnInFlight.has(key)) return admin.returnInFlight.get(key);
      const operation = (async () => {
        let mutationResult = admin.committedReturnResults.get(key);
        if (!admin.committedReturns.has(key)) {
          mutationResult = await request(
            `/api/visual-annotations/projects/${encodeURIComponent(projectId)}/samples/${encodeURIComponent(sampleId)}/return`,
            { method: "POST", body: { submissionId, reason: normalizedReason } }
          );
          admin.committedReturns.add(key);
          admin.committedReturnResults.set(key, mutationResult);
        }
        return typeof refresh === "function"
          ? refresh(mutationResult)
          : mutationResult;
      })();
      admin.returnInFlight.set(key, operation);
      operation.then(
        () => admin.returnInFlight.delete(key),
        () => admin.returnInFlight.delete(key)
      );
      return operation;
    }

    function getAdminState() {
      return {
        projectId: admin.projectId,
        previewRows: [...admin.previewRows],
        metadataFileName: admin.metadataFileName,
        previewPending: admin.previewPending,
        previewErrors: [...admin.previewErrors],
        matching: admin.matching,
        uploadedAssets: [...admin.uploadedByFilename].map(([fileName, referenceAssetId]) => ({ fileName, referenceAssetId })),
        estimate: admin.estimate ? { ...admin.estimate } : null,
        approvalAccepted: admin.approvalAccepted
      };
    }

    if (typeof root?.addEventListener === "function") {
      root.addEventListener("change", (event) => {
        const participantField = event.target?.dataset?.visualParticipant;
        if (participantField) {
          admin.projectName = root.querySelector?.('[data-visual-project-form] [name="name"]')?.value || admin.projectName;
          setParticipant(participantField, event.target.value);
        }
        if (event.target?.matches?.("[data-visual-metadata]") && event.target.files?.[0]) previewImport(event.target.files[0]).catch(() => {});
        if (event.target?.matches?.("[data-visual-images]")) selectImages(event.target.files);
        if (event.target?.matches?.("[data-annotation-queue-sample]")) openAnnotationSample(event.target.value).catch(() => {});
        const fieldId = event.target?.dataset?.annotationFieldState;
        if (fieldId) setFieldValue(fieldId, { state: event.target.value });
        const valueFieldId = event.target?.dataset?.annotationFieldValue;
        if (valueFieldId) {
          const field = annotation.fields.find((item) => item.fieldId === valueFieldId);
          const rawValue = String(event.target.value ?? "");
          setFieldValue(valueFieldId, {
            state: "observed",
            value: field?.dataType === "number" ? (rawValue.trim() === "" ? null : Number(rawValue)) : event.target.value
          });
        }
        const arrayFieldId = event.target?.dataset?.annotationFieldArray;
        if (arrayFieldId) {
          const current = annotation.values[arrayFieldId];
          const selected = new Set(current?.value || []);
          if (event.target.checked) selected.add(event.target.value);
          else selected.delete(event.target.value);
          setFieldValue(arrayFieldId, { state: "observed", value: [...selected] });
        }
        if (event.target?.dataset?.annotationOpenDescription !== undefined) setOpenDescription(event.target.value);
        const developmentStateFieldId = event.target?.dataset?.developmentPrefillFieldState;
        if (developmentStateFieldId) setDevelopmentFieldValue(developmentStateFieldId, { state: event.target.value });
        const developmentValueFieldId = event.target?.dataset?.developmentPrefillFieldValue;
        if (developmentValueFieldId) {
          const sample = selectDevelopmentSample();
          const field = sample?.applicableFields?.find((item) => item.fieldId === developmentValueFieldId);
          const rawValue = String(event.target.value ?? "");
          setDevelopmentFieldValue(developmentValueFieldId, {
            state: "observed",
            value: field?.dataType === "number" ? (rawValue.trim() === "" ? null : Number(rawValue)) : event.target.value
          });
        }
        const developmentArrayFieldId = event.target?.dataset?.developmentPrefillFieldArray;
        if (developmentArrayFieldId) {
          const sample = selectDevelopmentSample();
          const current = developmentSampleValues(sample).find((entry) => entry.fieldId === developmentArrayFieldId);
          const selected = new Set(Array.isArray(current?.value) ? current.value : []);
          if (event.target.checked) selected.add(event.target.value);
          else selected.delete(event.target.value);
          setDevelopmentFieldValue(developmentArrayFieldId, { state: "observed", value: [...selected] });
        }
        const developmentNoteFieldId = event.target?.dataset?.developmentPrefillFieldNote;
        if (developmentNoteFieldId) setDevelopmentFieldValue(developmentNoteFieldId, { note: String(event.target.value || "") });
        const canonicalId = event.target?.dataset?.adjudicationCanonical;
        if (canonicalId) {
          try { setCanonicalValue(canonicalId, JSON.parse(event.target.value)); } catch { /* retain the last valid canonical value */ }
        }
      });
      root.addEventListener("submit", (event) => {
        if (!event.target?.matches?.("[data-visual-project-form]")) return;
        event.preventDefault();
        const values = readForm(event.target);
        createProject({ ...values, ...admin.roles }).catch(() => {});
      });
      root.addEventListener("click", (event) => {
        if (event.target?.matches?.("[data-visual-upload-activate]")) {
          const operationKey = importContextKey();
          uploadAndActivate().catch((error) => {
            if (operationKey === importContextKey()) {
              admin.operationErrors.import = error.message;
              renderImportStatus();
            }
          });
        }
        if (event.target?.matches?.("[data-visual-estimate]")) estimatePrefill().catch((error) => { admin.operationErrors.prefill = error.message; renderPrefill(); });
        if (event.target?.matches?.("[data-visual-approve]") && admin.estimate) approvePrefill(admin.estimate.id).catch((error) => { admin.operationErrors.prefill = error.message; renderPrefill(); });
        if (event.target?.matches?.("[data-development-prefill-smoke]")) startDevelopmentSmoke();
        if (event.target?.matches?.("[data-development-prefill-approve-remaining]")) approveDevelopmentRemaining();
        if (event.target?.matches?.("[data-development-prefill-reload]")) reloadDevelopmentPrefill();
        if (event.target?.matches?.("[data-development-prefill-view-all]")) setDevelopmentReviewShowAll(!developmentPrefill.showAll);
        if (event.target?.matches?.("[data-development-prefill-bulk-confirm]")) bulkConfirmDevelopmentSamples();
        if (event.target?.matches?.("[data-development-prefill-report]")) createDevelopmentReport();
        const developmentRetryId = event.target?.dataset?.developmentPrefillRetry;
        if (developmentRetryId) retryDevelopmentSample(developmentRetryId);
        const developmentSampleId = event.target?.dataset?.developmentPrefillSelectSample;
        if (developmentSampleId) setDevelopmentSelectedSample(developmentSampleId);
        const developmentConfirmSampleId = event.target?.dataset?.developmentPrefillConfirmSample;
        if (developmentConfirmSampleId) confirmDevelopmentSample(developmentConfirmSampleId);
        const domainId = event.target?.dataset?.annotationDomain;
        if (domainId) setExpandedDomain(domainId);
        if (event.target?.id === "visualAnnotationCompleteNext") completeAnnotation().catch(() => {});
        if (event.target?.matches?.("[data-annotation-reload]")) reloadServerDraft().catch(() => {});
        const participantProjectId = event.target?.dataset?.annotationProjectId;
        if (participantProjectId) openParticipantProject(participantProjectId).catch(() => {});
        const adminProjectId = event.target?.dataset?.visualAdminProjectId;
        if (adminProjectId) openAdminProject(adminProjectId).catch(() => {});
        const returnSubmissionId = event.target?.dataset?.visualReturnSubmissionId;
        if (returnSubmissionId) {
          const reason = root.querySelector?.(`[data-visual-return-reason="${returnSubmissionId}"]`)?.value || "";
          returnForRework({
            projectId: event.target.dataset.visualReturnProjectId,
            sampleId: event.target.dataset.visualReturnSampleId,
            submissionId: returnSubmissionId,
            reason,
            refresh: () => loadAdminRecovery(event.target.dataset.visualReturnProjectId)
          }).catch(() => {});
        }
        const evidenceIndex = event.target?.dataset?.annotationEvidenceRemove;
        if (evidenceIndex !== undefined && annotation.selectedFieldId) removeEvidence(annotation.selectedFieldId, evidenceIndex);
        const adjudicationId = event.target?.dataset?.adjudicationId;
        const selection = event.target?.dataset?.adjudicationSelect;
        if (adjudicationId && selection) {
          saveAdjudication(adjudicationId, selection).catch(() => {});
        }
        if (event.target?.matches?.("[data-adjudication-resolve]")) resolveAdjudications().catch(() => {});
      });
      root.addEventListener("pointerdown", (event) => {
        if (!event.target?.matches?.(".visual-annotation-evidence-overlay") || !annotation.selectedFieldId) return;
        annotation.evidenceStart = { x: event.clientX, y: event.clientY, bounds: event.target.getBoundingClientRect?.() };
      });
      root.addEventListener("pointerup", (event) => {
        if (!annotation.evidenceStart || !event.target?.matches?.(".visual-annotation-evidence-overlay")) return;
        const { x, y, bounds } = annotation.evidenceStart;
        annotation.evidenceStart = null;
        addEvidence(annotation.selectedFieldId, { x, y }, { x: event.clientX, y: event.clientY }, bounds);
      });
      root.addEventListener("error", (event) => {
        if (event.target?.id === "visualAnnotationImage") markImageFailed();
      }, true);
      root.addEventListener("load", (event) => {
        if (event.target?.id === "visualAnnotationImage") markImageLoaded();
      }, true);
    }

    showSection(options.initialSection || "project");
    renderProject();
    renderImport();
    renderPrefill();

    return {
      addEvidence,
      activate,
      approvePrefill,
      completeAnnotation,
      createProject,
      estimatePrefill,
      getActiveSection: () => activeSection,
      getAdminState,
      getDevelopmentPrefillState: () => ({
        projectId: developmentPrefill.projectId,
        batch: clone(developmentPrefill.batch),
        report: clone(developmentPrefill.report),
        selectedSampleId: developmentPrefill.selectedSampleId,
        showAll: developmentPrefill.showAll,
        error: developmentPrefill.error,
        capability: developmentPrefill.capability,
        requestVersion: developmentPrefill.requestVersion,
        polling: developmentPrefill.pollTimer !== null
      }),
      getAdjudicationState,
      getAnnotationState,
      getCurrentUser: options.getCurrentUser,
      initializeAdmin,
      loadAdjudications,
      loadAdminRecovery,
      loadAnnotationQueue,
      markImageFailed,
      markImageLoaded,
      onCurrentUserChanged,
      openAnnotationSample,
      openAdminProject,
      openParticipantProject,
      previewImport,
      reloadServerDraft,
      reloadDevelopmentPrefill,
      removeEvidence,
      returnForRework,
      resolveAdjudications,
      saveAdjudication,
      selectImages,
      selectProject,
      setExpandedDomain,
      setDevelopmentReviewShowAll,
      setCanonicalValue,
      setFieldValue,
      setParticipant,
      setOpenDescription,
      setSampleSet,
      showSection,
      uploadAndActivate,
      flushAutosave
    };
  }

  return { chunks, create, isStrictModeAllowed };
}));
