const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { resizePromptInput } = require("../../singleConversationWorkspace.js");
const workspace = fs.readFileSync(path.join(__dirname, "../../singleConversationWorkspace.js"), "utf8");

function createPromptInput(scrollHeight) {
  return {
    scrollHeight,
    style: {},
    ownerDocument: {
      defaultView: {
        getComputedStyle() {
          return { maxHeight: "266px" };
        }
      }
    }
  };
}

assert.equal(typeof resizePromptInput, "function",
  "The conversation workspace must expose the prompt auto-resize behavior");

{
  const input = createPromptInput(180);
  resizePromptInput(input);
  assert.equal(input.style.height, "180px",
    "A prompt shorter than twelve lines should grow to its content height");
  assert.equal(input.style.overflowY, "hidden",
    "A prompt within the twelve-line limit should not show a scrollbar");
}

{
  const input = createPromptInput(320);
  resizePromptInput(input);
  assert.equal(input.style.height, "266px",
    "A prompt beyond twelve lines should stop growing at the twelve-line height");
  assert.equal(input.style.overflowY, "auto",
    "A prompt beyond twelve lines should scroll inside the fixed-height field");
}

const styles = fs.readFileSync(path.join(__dirname, "../../styles.css"), "utf8");
assert.match(workspace, /event\.shiftKey[\s\S]*event\.key !== "Enter"[\s\S]*event\.preventDefault\(\)[\s\S]*form\.requestSubmit\(\)/,
  "Pressing Enter in the prompt must submit, while Shift+Enter remains available for line breaks");
assert.match(styles, /\.single-conversation-composer textarea[^\{]*\{[^}]*max-height:\s*calc\(1\.45em \* 12 \+ 26px\)/s,
  "The conversation prompt CSS must cap the field at twelve lines");
assert.match(styles, /\.single-conversation-composer textarea[^\{]*\{[^}]*resize:\s*none/s,
  "The conversation prompt CSS must keep the twelve-line height fixed");
assert.match(styles, /\.single-conversation-message\.result\s*>\s*div\s*\{[^}]*min-width:\s*0/s,
  "A single-image result card must let its content shrink beside the avatar");
assert.match(styles, /\.single-conversation-result-primary img[^\{]*\{[^}]*max-width:\s*100%/s,
  "A single-image preview must not grow beyond its result card");

console.log(JSON.stringify({ ok: true, cases: 2 }, null, 2));
