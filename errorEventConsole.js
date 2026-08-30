(function installErrorEventConsole(global) {
  "use strict";

  function eventTime(event) {
    const parsed = Date.parse(event?.createdAt || "");
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function createErrorEventConsoleController({ loadEvents, connect, render }) {
    let user = null;
    let opened = false;
    let connected = false;
    let loading = false;
    let error = "";
    let source = "all";
    let query = "";
    let paused = false;
    let events = [];
    let disconnect = null;
    let openEpoch = 0;
    let hasConnectedOnce = false;

    function visibleEvents() {
      const needle = query.trim().toLowerCase();
      return events.filter((event) => {
        if (source !== "all" && event.source !== source) return false;
        if (!needle) return true;
        return [
          event.message, event.errorCode, event.source, event.taskId, event.jobId,
          event.slotId, event.upstreamTaskId, event.provider, event.model, event.fingerprint
        ].some((value) => String(value || "").toLowerCase().includes(needle));
      });
    }

    function emit() {
      render({
        available: user?.role === "admin",
        open: opened,
        connected,
        loading,
        error,
        source,
        query,
        paused,
        autoScroll: !paused,
        total: events.length,
        visibleEvents: visibleEvents()
      });
    }

    function replaceEvents(nextEvents) {
      const unique = new Map();
      for (const event of nextEvents) {
        if (event?.id && !unique.has(event.id)) unique.set(event.id, event);
      }
      events = [...unique.values()].sort((left, right) => eventTime(right) - eventTime(left)).slice(0, 200);
    }

    function addEvent(event) {
      if (!event?.id || events.some((candidate) => candidate.id === event.id)) return;
      replaceEvents([event, ...events]);
      emit();
    }

    function close() {
      openEpoch += 1;
      disconnect?.();
      disconnect = null;
      connected = false;
      loading = false;
      opened = false;
      hasConnectedOnce = false;
      emit();
    }

    return {
      setUser(nextUser) {
        user = nextUser || null;
        if (user?.role !== "admin") close();
        else emit();
      },
      async open() {
        if (user?.role !== "admin" || opened) return;
        opened = true;
        loading = true;
        error = "";
        const requestEpoch = ++openEpoch;
        emit();
        try {
          disconnect = connect({
            onOpen() {
              const reconnecting = hasConnectedOnce;
              hasConnectedOnce = true;
              connected = true;
              error = "";
              emit();
              if (reconnecting) {
                void loadEvents().then((reconnectedEvents) => {
                  if (!opened || requestEpoch !== openEpoch) return;
                  replaceEvents([...events, ...reconnectedEvents]);
                  emit();
                }).catch((reconnectError) => {
                  if (!opened || requestEpoch !== openEpoch) return;
                  error = reconnectError?.message || "重连后的错误日志同步失败";
                  emit();
                });
              }
            },
            onEvent: addEvent,
            onError() {
              connected = false;
              error = "实时连接已断开，正在自动重连";
              emit();
            }
          });
          const loadedEvents = await loadEvents();
          if (!opened || requestEpoch !== openEpoch) return;
          replaceEvents([...events, ...loadedEvents]);
        } catch (loadError) {
          if (requestEpoch !== openEpoch) return;
          error = loadError?.message || "错误日志加载失败";
        } finally {
          if (requestEpoch === openEpoch) {
            loading = false;
            emit();
          }
        }
      },
      close,
      setSource(nextSource) {
        source = nextSource || "all";
        emit();
      },
      setQuery(nextQuery) {
        query = String(nextQuery || "");
        emit();
      },
      setPaused(nextPaused) {
        paused = Boolean(nextPaused);
        emit();
      }
    };
  }

  const api = { createErrorEventConsoleController };
  global.FrameErrorEventConsole = Object.freeze(api);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
