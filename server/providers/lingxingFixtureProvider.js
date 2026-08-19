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
      const paged = page(fixture.stores.data.list, body);
      return { ...clone(fixture.stores), data: { total: paged.total, list: paged.list } };
    },
    async listTemuProducts(body = {}) {
      const paged = page(fixture.temuProducts.data.list, body);
      return {
        ...clone(fixture.temuProducts),
        data: { count: paged.total, list: paged.list }
      };
    },
    async listSalesStats(body = {}) {
      const resultType = String(body.result_type || "");
      const payload = fixture.salesStatsByResultType[resultType];
      if (!payload) {
        return {
          code: 0,
          message: "success",
          request_id: `fixture-sales-${resultType || "unknown"}`,
          data: [],
          total: 0
        };
      }
      const pageNumber = Math.max(1, Number(body.page) || 1);
      const length = Math.max(1, Number(body.length) || 20);
      const offset = (pageNumber - 1) * length;
      return {
        ...clone(payload),
        data: clone(payload.data.slice(offset, offset + length)),
        total: payload.data.length
      };
    }
  };
}

module.exports = {
  createLingxingFixtureProvider
};
