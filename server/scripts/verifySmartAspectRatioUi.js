const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");

const suiteStudio = fs.readFileSync(path.join(__dirname, "../../suiteStudio.js"), "utf8");
const indexHtml = fs.readFileSync(path.join(__dirname, "../../index.html"), "utf8");

assert.match(suiteStudio, /IMAGE_RATIOS = Object\.freeze\(\["auto",/,
  "The suite studio ratio options should include smart aspect ratio");
assert.match(indexHtml, /<select id="singleConversationRatio"[\s\S]*<option value="auto">auto<\/option>/,
  "The single conversation ratio selector should display the smart ratio as auto");
assert.match(indexHtml, /<select id="temuSuiteRatio"[\s\S]*<option value="auto">auto<\/option>/,
  "The prompt optimization ratio selector should display the smart ratio as auto");
assert.match(suiteStudio, /auto: "auto"/,
  "The suite studio should display the smart ratio as auto");

console.log("Smart aspect ratio UI verification passed");
