const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const sharp = require("sharp");
const { addTemplateRegion, addTemplateCategory, appendTemplateImages, removeTemplateImage } = require("../services/templateLibraryService");

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "template-shared-"));
  const assetsDir = path.join(root, "assets");
  try {
    await fs.mkdir(path.join(assetsDir, "templates", "thumbs"), { recursive: true });
    await fs.writeFile(path.join(assetsDir, "templates.json"), JSON.stringify({ templates: [], regions: [] }));
    await Promise.all(["唇部", "眼部"].map((name) => addTemplateRegion({ name, assetsDir })));
    const read = async () => JSON.parse(await fs.readFile(path.join(assetsDir, "templates.json"), "utf8"));
    assert.deepEqual((await read()).regions.map((item) => item.name).sort(), ["唇部", "眼部"].sort(), "two users' category updates must both survive");
    await addTemplateCategory({ region: "唇部", name: "口红", assetsDir });
    const buffer = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
    const upload = (originalname) => appendTemplateImages({ region: "唇部", category: "口红", files: [{ buffer, originalname }], assetsDir });
    await Promise.all([upload("alice.png"), upload("bob.png")]);
    let manifest = await read();
    assert.equal(manifest.total, 2);
    assert.equal(new Set(manifest.templates.map((item) => item.id)).size, 2, "concurrent uploads keep distinct IDs");
    assert.deepEqual(manifest.templates.map((item) => item.imgName).sort(), ["alice.png", "bob.png"]);
    await Promise.all([removeTemplateImage({ id: manifest.templates[0].id, assetsDir }), upload("carol.png")]);
    manifest = await read();
    assert.deepEqual(manifest.templates.map((item) => item.imgName).sort(), ["bob.png", "carol.png"], "deleting and uploading concurrently must not resurrect or lose images");
    await assert.rejects(addTemplateRegion({ name: "唇部", assetsDir }));
    await addTemplateRegion({ name: "面部", assetsDir });
    assert.equal((await read()).regions.length, 3, "a rejected write must not block later maintenance");
    console.log(JSON.stringify({ ok: true, checks: 5 }));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
