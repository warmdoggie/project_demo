const { createState, downloadSequential } = require("../../historySelection");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const state = createState();
  const records = [
    { id: "suite-1", imageUrl: "/uploads/suite-1.png" },
    { id: "single-1", imageUrl: "/uploads/single-1.png" },
    { id: "legacy-1", imageUrl: "" }
  ];

  state.toggleVisible(records.slice(0, 2));
  expect(state.snapshot().join(",") === "suite-1,single-1", "Visible downloadable records are selected");
  state.toggleVisible(records.slice(0, 1));
  expect(state.snapshot().join(",") === "single-1", "A fully selected visible group toggles off only that group");
  state.reconcile([records[0], records[2]]);
  expect(state.snapshot().length === 0, "Missing and non-downloadable records are removed during reconciliation");

  const saved = [];
  const result = await downloadSequential(records.slice(0, 2), {
    fetchDownload: async (record) => {
      if (record.id === "single-1") throw Object.assign(new Error("upstream failed"), { status: 502 });
      return { blob: new Blob(["png"], { type: "image/png" }), fileName: "suite-1.png" };
    },
    saveBlob: async (_blob, fileName) => saved.push(fileName),
    wait: async () => undefined
  });
  expect(saved.join(",") === "suite-1.png", "Successful files are saved independently");
  expect(
    result.succeeded.join(",") === "suite-1" && result.failed[0].id === "single-1",
    "Partial failure is reported without aborting later records"
  );

  let calls = 0;
  const unauthorized = await downloadSequential(records.slice(0, 2), {
    fetchDownload: async () => {
      calls += 1;
      throw Object.assign(new Error("login required"), { status: 401 });
    },
    saveBlob: async () => undefined,
    wait: async () => undefined
  });
  expect(calls === 1 && unauthorized.unauthorized, "Authentication failure stops the remaining batch");

  console.log(JSON.stringify({ ok: true, cases: 6 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
