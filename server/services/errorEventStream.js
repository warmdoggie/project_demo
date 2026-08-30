const { EventEmitter } = require("node:events");

const errorEvents = new EventEmitter();
errorEvents.setMaxListeners(0);

function publishErrorEvent(event) {
  for (const listener of errorEvents.listeners("error-event")) {
    try {
      listener(event);
    } catch {
      // Diagnostics must never turn a successful durable write into an application failure.
    }
  }
}

function subscribeErrorEvents(listener) {
  errorEvents.on("error-event", listener);
  return () => errorEvents.off("error-event", listener);
}

module.exports = {
  publishErrorEvent,
  subscribeErrorEvents
};
