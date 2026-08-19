const fixture = require("../fixtures/lingxing-temu-public-openapi-v1.json");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function page(items, body = {}) {
  const offset = Math.max(0, Number(body.offset) || 0);
  const length = Math.max(1, Number(body.length) || 20);
  return {
    total: items.length,
    list: clone(items.slice(offset, offset + length))
  };
}

function createLingxingFixtureProvider() {
  return {
    mode: "fixture",
    isTestData: true,
    async listStores(body = {}) {
      const paged = page(fixture.stores.data, body);
      return { ...clone(fixture.stores), data: paged.list, total: paged.total };
    },
    async listTemuProducts(body = {}) {
      return {
        ...clone(fixture.temuProducts),
        data: page(fixture.temuProducts.data.list, body)
      };
    },
    async listSalesStats(body = {}) {
      const resultType = String(body.result_type || "");
      const payload = fixture.salesStats.find((item) => String(item.result_type) === resultType);
      if (!payload) {
        return {
          code: 0,
          message: "success",
          request_id: `fixture-sales-${resultType || "unknown"}`,
          data: { total: 0, list: [] }
        };
      }
      return { ...clone(payload), data: page(payload.data.list, body) };
    }
  };
}

module.exports = {
  createLingxingFixtureProvider
};
