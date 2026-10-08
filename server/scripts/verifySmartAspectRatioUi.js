const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");

const suiteStudio = fs.readFileSync(path.join(__dirname, "../../suiteStudio.js"), "utf8");

assert.match(suiteStudio, /IMAGE_RATIOS = Object\.freeze\(\["auto",/,
  "The suite studio ratio options should include smart aspect ratio");
assert.match(suiteStudio, /auto: "智能比例"/,
  "The suite studio should label the auto ratio as smart aspect ratio");

console.log("Smart aspect ratio UI verification passed");
