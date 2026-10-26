const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.resolve(__dirname, '../../assets/mint-ui/boot.js');
const source = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
function load(search, saved, blocked = false) {
  const root = { dataset: {} };
  const links = [];
  const storage = new Map(saved ? [['frame.ui.version', saved]] : []);
  vm.runInNewContext(source, {
    URLSearchParams, location: { search },
    localStorage: {
      getItem(key) { if (blocked) throw new Error('Storage unavailable'); return storage.get(key); },
      setItem(key, value) { if (blocked) throw new Error('Storage unavailable'); storage.set(key, value); }
    },
    document: { documentElement: root, createElement: () => ({}), head: { append: link => links.push(link) } }
  });
  return { version: root.dataset.ui, links, saved: storage.get('frame.ui.version') };
}
assert.equal(load('').version, 'mint', 'A fresh browser must get the approved UI');
const rollback = load('?ui=classic', 'mint');
assert.equal(rollback.version, 'classic', 'Explicit rollback must override the saved new UI');
assert.equal(rollback.links.length, 0, 'Rollback must not load new styles');
assert.equal(load('', rollback.saved).version, 'classic', 'Rollback must survive a page reload');
assert.equal(load('?ui=mint', 'classic').version, 'mint', 'The new UI must be restorable');
assert.equal(load('?ui=unexpected', 'classic').version, 'classic');
assert.equal(load('?ui=classic', undefined, true).version, 'classic', 'Rollback must also work with storage blocked');
assert.equal(load('', undefined, true).version, 'mint');
assert.equal(load('').links[0].rel, 'stylesheet');
console.log('UI version switch: 8 checks passed');
