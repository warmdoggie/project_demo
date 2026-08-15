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

  const downloadRecords = [
    records[0],
    records[1],
    { id: "revision-1", imageUrl: "/uploads/revision-1.png" }
  ];
  const fetched = [];
  const saved = [];
  const result = await downloadSequential(downloadRecords, {
    fetchDownload: async (record) => {
      fetched.push(record.id);
      return { blob: { id: record.id }, fileName: `${record.id}.png` };
    },
    saveBlob: async (blob, fileName) => {
      saved.push(`${blob.id}:${fileName}`);
    },
    wait: async () => undefined
  });
  expect(fetched.join(",") === "suite-1,single-1,revision-1", "Every selected record is fetched independently");
  expect(
    saved.join(",") === "suite-1:suite-1.png,single-1:single-1.png,revision-1:revision-1.png",
    "Every fetched response creates an independent save"
  );
  expect(result.succeeded.join(",") === "suite-1,single-1,revision-1", "All independently saved records succeed");

  const partialSaved = [];
  const partial = await downloadSequential(downloadRecords, {
    fetchDownload: async (record) => {
      if (record.id === "single-1") throw Object.assign(new Error("upstream failed"), { status: 502 });
      return { blob: { id: record.id }, fileName: `${record.id}.png` };
    },
    saveBlob: async (blob) => partialSaved.push(blob.id),
    wait: async () => undefined
  });
  expect(partialSaved.join(",") === "suite-1,revision-1", "A failed record does not prevent later saves");
  expect(
    partial.succeeded.join(",") === "suite-1,revision-1" && partial.failed.length === 1 && partial.failed[0].id === "single-1",
    "Partial failure is reported without aborting later records"
  );

  let fetchCalls = 0;
  let saveCalls = 0;
  const unauthorized = await downloadSequential(downloadRecords, {
    fetchDownload: async () => {
      fetchCalls += 1;
      throw Object.assign(new Error("login required"), { status: 401 });
    },
    saveBlob: async () => {
      saveCalls += 1;
    },
    wait: async () => undefined
  });
  expect(fetchCalls === 1 && saveCalls === 0 && unauthorized.unauthorized, "Authentication failure stops before remaining fetches or saves");

  console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
