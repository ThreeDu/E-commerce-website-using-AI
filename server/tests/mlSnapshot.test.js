const test = require("node:test");
const assert = require("node:assert");

// Cần Firestore Emulator (CI chạy qua emulators:exec); bỏ qua khi không có
const skip = !process.env.FIRESTORE_EMULATOR_HOST;

test("ML_SOURCE=snapshot: đọc ml_snapshots, sắp xếp + phân trang customers", { skip }, async () => {
  const { getDb } = require("../db/firestore");
  const { requestMl } = require("../services/mlClient");
  const col = getDb().collection("ml_snapshots");
  process.env.ML_SOURCE = "snapshot";
  try {
    await col.doc("customers").delete();
    const missing = await requestMl("/api/intelligence/customers");
    assert.strictEqual(missing.status, 503, "chưa publish thì báo 503");

    const customers = [
      { _id: "a", churn_score: 10, clv_score: 90 },
      { _id: "b", churn_score: 80, clv_score: 20 },
      { _id: "c", churn_score: 50, clv_score: 50 },
    ];
    await col.doc("customers").set({ json: JSON.stringify({ models_ready: true, customers, total: 3 }) });
    await col.doc("overview").set({ json: JSON.stringify({ models_ready: true, overview: { total_customers: 3 } }) });

    const byChurn = await requestMl("/api/intelligence/customers?sort=churn_score&order=desc&limit=2");
    assert.strictEqual(byChurn.status, 200);
    assert.deepStrictEqual(byChurn.data.customers.map((c) => c._id), ["b", "c"]);
    assert.strictEqual(byChurn.data.total, 3);

    const page2 = await requestMl("/api/intelligence/customers?sort=clv_score&order=asc&limit=2&page=2");
    assert.deepStrictEqual(page2.data.customers.map((c) => c._id), ["a"]);

    const overview = await requestMl("/api/intelligence/overview");
    assert.strictEqual(overview.data.overview.total_customers, 3);

    const reco = await requestMl("/api/intelligence/recommend", { method: "POST", body: {} });
    assert.strictEqual(reco.status, 503, "gợi ý ML tắt ở chế độ snapshot");
  } finally {
    delete process.env.ML_SOURCE;
    await col.doc("customers").delete();
    await col.doc("overview").delete();
  }
});
