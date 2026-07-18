const { getSlotSkill } = require("./temuSlotSkills");

function routeSlots(slotIds = []) {
  const routes = { planner: [], deterministic: [], hybrid: [] };
  for (const slotId of slotIds) {
    routes[getSlotSkill(slotId).executorType].push(slotId);
  }
  return routes;
}

module.exports = {
  routeSlots
};
