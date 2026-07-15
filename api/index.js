const { app, ready } = require("../server/index");

module.exports = async function handler(req, res) {
  await ready;
  return app(req, res);
};
