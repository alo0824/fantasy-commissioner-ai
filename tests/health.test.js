const test = require("node:test");
const assert = require("node:assert/strict");

test("project declares a supported Node runtime", () => {
  const pkg = require("../package.json");
  assert.equal(pkg.engines.node, ">=20");
  assert.equal(pkg.scripts.start, "node server.js");
});
