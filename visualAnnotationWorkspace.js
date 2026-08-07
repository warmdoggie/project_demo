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
      projectId: "",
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
      committedReturns: new Set(),
      committedReturnResults: new Map(),
      operationErrors: { import: "", prefill: "" },
      returnInFlight: new Map()
    };
    let activeSection = null;
    let currentIdentityKey = null;
    let identityEpoch = 0;
    let initializePromise = null;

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
      hosts.project.innerHTML = `<form data-visual-project-form><label>Project name<input name="name" value="${escapeHtml(admin.projectName)}" required></label>${selectors}<button type="submit"${admin.projectCreatePending ? " disabled" : ""}>Create project</button></form>`;
    }

    function listMarkup(label, items) {
      return `<p><b>${label}:</b> ${items.length ? items.map(escapeHtml).join(", ") : "None"}</p>`;
    }

    function renderImport() {
      if (!hosts.import) return;
      hosts.import.innerHTML = `<div data-visual-import-controls>
        <label>CSV or XLSX metadata<input type="file" data-visual-metadata accept=".csv,.xlsx"></label>
        <label>Sample images<input type="file" data-visual-images accept="image/*" multiple></label>
        <p>Preview rows: ${admin.previewRows.length}</p>
        ${listMarkup("Missing", admin.matching.missing)}
        ${listMarkup("Extra", admin.matching.extra)}
        ${listMarkup("Duplicate", admin.matching.duplicates)}
        ${admin.previewErrors.map((message) => `<p role="alert">${escapeHtml(message)}</p>`).join("")}
        ${admin.operationErrors.import ? `<p role="alert">${escapeHtml(admin.operationErrors.import)}</p>` : ""}
        <p>Uploaded: ${admin.uploadedByFilename.size} / ${admin.previewRows.length}</p>
        <button type="button" data-visual-upload-activate${admin.matching.valid && !admin.previewErrors.length && !admin.uploadOperations.has(importContextKey()) ? "" : " disabled"}>Upload and activate</button>
      </div>`;
    }

    function renderPrefill() {
      if (!hosts.prefill) return;
      const estimate = admin.estimate;
      hosts.prefill.innerHTML = `<section data-prefill-mode="simulation">
        <h3>Simulation mode</h3>
        <p>Image count: ${escapeHtml(estimate?.imageCount ?? 0)}</p>
        <p>Model: ${escapeHtml(estimate?.model || "-")}</p>
        <p>Estimated calls: ${escapeHtml(estimate?.estimatedCalls ?? 0)}</p>
        <p>Estimated cost: ¥0.00</p>
        <p>Assisted count: ${escapeHtml(estimate?.assistedCount ?? 0)}</p>
        <p>Manual count: ${escapeHtml(estimate?.manualCount ?? 0)}</p>
        ${admin.operationErrors.prefill ? `<p role="alert">${escapeHtml(admin.operationErrors.prefill)}</p>` : ""}
        <button type="button" data-visual-estimate>Estimate</button>
        <button type="button" data-visual-approve${!estimate || admin.approvalAccepted || admin.approvalInFlight ? " disabled" : ""}>Approve simulation</button>
      </section>`;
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
      admin.users = [];
      admin.projectName = "";
      admin.projectCreateToken += 1;
      admin.projectCreatePending = false;
      admin.roles = { annotatorAId: "", annotatorBId: "", adjudicatorId: "" };
      admin.participantErrors = {};
      admin.projectId = "";
      admin.sampleSet = "";
      admin.committedReturns = new Set();
      admin.committedReturnResults = new Map();
      admin.returnInFlight = new Map();
      resetImport();
      invalidateEstimate();
      renderProject();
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
      return onCurrentUserChanged(options.getCurrentUser());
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

    function resetImport() {
      admin.importEpoch += 1;
      admin.previewRows = [];
      admin.previewErrors = [];
      admin.selectedFiles = [];
      admin.matching = stateApi.matchImageFiles([], []);
      admin.uploadedByFilename = new Map();
      admin.activationResult = null;
      admin.activationSignature = "";
      admin.operationErrors.import = "";
      renderImport();
    }

    function selectProject(projectId) {
      const normalized = String(projectId || "").trim();
      if (normalized !== admin.projectId) {
        admin.projectId = normalized;
        resetImport();
        invalidateEstimate();
      }
      return admin.projectId;
    }

    async function previewImport(metadataFile) {
      if (!admin.projectId) throw new Error("Project is required");
      resetImport();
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
        if (!admin.previewRows.length && !admin.previewErrors.length) admin.previewErrors = ["Metadata preview returned no rows"];
        admin.matching = stateApi.matchImageFiles(admin.previewRows, admin.selectedFiles);
        setSampleSet(admin.previewRows.map((row) => `${row.sampleId}:${row.imageFileName}`).join("|"));
        renderImport();
        return admin.previewRows;
      } catch (error) {
        if (projectId === admin.projectId && importEpoch === admin.importEpoch) {
          admin.previewErrors = [error.message];
          renderImport();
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
      renderImport();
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
          renderImport();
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
        renderImport();
        return result;
      })();
      admin.uploadOperations.set(operationKey, operation);
      renderImport();
      operation.then(
        () => {
          if (admin.uploadOperations.get(operationKey) === operation) admin.uploadOperations.delete(operationKey);
          if (operationKey === importContextKey()) renderImport();
        },
        () => {
          if (admin.uploadOperations.get(operationKey) === operation) admin.uploadOperations.delete(operationKey);
          if (operationKey === importContextKey()) renderImport();
        }
      );
      return operation;
    }

    function setSampleSet(sampleSet) {
      const normalized = String(sampleSet || "");
      if (normalized !== admin.sampleSet) {
        admin.sampleSet = normalized;
        invalidateEstimate();
      }
      return admin.sampleSet;
    }

    async function estimatePrefill(sampleSet = admin.sampleSet) {
      if (!admin.projectId) throw new Error("Project is required");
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
              renderImport();
            }
          });
        }
        if (event.target?.matches?.("[data-visual-estimate]")) estimatePrefill().catch((error) => { admin.operationErrors.prefill = error.message; renderPrefill(); });
        if (event.target?.matches?.("[data-visual-approve]") && admin.estimate) approvePrefill(admin.estimate.id).catch((error) => { admin.operationErrors.prefill = error.message; renderPrefill(); });
      });
    }

    showSection(options.initialSection || "project");
    renderProject();
    renderImport();
    renderPrefill();
    activate();

    return {
      activate,
      approvePrefill,
      createProject,
      estimatePrefill,
      getActiveSection: () => activeSection,
      getAdminState,
      getCurrentUser: options.getCurrentUser,
      initializeAdmin,
      onCurrentUserChanged,
      previewImport,
      returnForRework,
      selectImages,
      selectProject,
      setParticipant,
      setSampleSet,
      showSection,
      uploadAndActivate
    };
  }

  return { chunks, create };
}));
