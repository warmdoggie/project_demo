(function exposeWorkspaceRefreshCoordinator(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameWorkspaceRefreshCoordinator = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  function createWorkspaceRefreshCoordinator({ getIdentityKey, resetMetrics }) {
    let latestGeneration = 0;

    function isCurrent(request) {
      return request.generation === latestGeneration
        && request.identityKey === getIdentityKey();
    }

    function invalidate() {
      latestGeneration += 1;
      resetMetrics();
    }

    async function run({ load, onSuccess, onFailure }) {
      const request = {
        generation: ++latestGeneration,
        identityKey: getIdentityKey()
      };
      resetMetrics();

      try {
        const result = await load();
        if (!isCurrent(request)) return { status: "stale" };
        await onSuccess(result);
        return { status: "applied" };
      } catch (error) {
        if (!isCurrent(request)) return { status: "stale" };
        resetMetrics();
        await onFailure(error);
        return { status: "failed" };
      }
    }

    return { invalidate, run };
  }

  return { createWorkspaceRefreshCoordinator };
}));
