/**
 * mlClient.js — HTTP client duy nhất gọi sang Python ML service (ml-service/, cổng 5001).
 * Không tự ném lỗi theo status; mỗi caller tự quyết định cách xử lý.
 */
const { getDb } = require("../db/firestore");

const ML_SERVICE_URL = () => process.env.ML_SERVICE_URL || "http://localhost:5001";

// ML_SOURCE=snapshot (dùng cho bản deploy): đọc kết quả đã chấm sẵn trong Firestore (ml_snapshots, ghi bởi
// python ml-service/training/publish_snapshot.py) thay vì gọi ml-service — ~5 lượt đọc thay vì ~15k mỗi lần mở trang.
const SNAPSHOT_ROUTES = {
  "/api/intelligence/overview": "overview",
  "/api/intelligence/customers": "customers",
  "/api/intelligence/segments": "segments",
  "/api/intelligence/clv": "clv",
  "/api/intelligence/abandoned-carts": "abandoned_carts",
};

// Giống _paginate trong ml-service/api/routes.py: sắp xếp theo cột (nếu có) rồi cắt trang
function paginateCustomers(data, query) {
  const rows = Array.isArray(data.customers) ? [...data.customers] : [];
  const sortBy = query.get("sort") || "churn_score";
  const dir = query.get("order") === "asc" ? 1 : -1;
  const limit = Math.min(Number(query.get("limit")) || 50, 1000);
  const page = Math.max(Number(query.get("page")) || 1, 1);
  if (rows.length && sortBy in rows[0]) {
    rows.sort((a, b) => (a[sortBy] > b[sortBy] ? dir : a[sortBy] < b[sortBy] ? -dir : 0));
  }
  return { ...data, customers: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, limit };
}

async function readSnapshot(key, query) {
  const snap = await getDb().collection("ml_snapshots").doc(key).get();
  if (!snap.exists) {
    return {
      status: 503,
      ok: false,
      data: { message: "Chưa có dữ liệu ML. Chạy ở local: python ml-service/training/publish_snapshot.py" },
    };
  }
  const data = JSON.parse(snap.get("json"));
  // shortcut: segments/clv/abandoned-carts trả đúng bản đã chụp (trang 1, mặc định 24 giờ), bỏ qua tham số
  // lọc/phân trang; đủ cho trang Intelligence hiện tại, cần thêm thì xử lý như paginateCustomers.
  return { status: 200, ok: true, data: key === "customers" ? paginateCustomers(data, query) : data };
}

/**
 * @returns {Promise<{status: number, ok: boolean, data: any}>} data là JSON nếu parse được, ngược lại là text
 */
async function requestMl(path, { method = "GET", body, timeoutMs } = {}) {
  if (process.env.ML_SOURCE === "snapshot") {
    const [pathname, qs = ""] = path.split("?");
    if (method === "GET" && SNAPSHOT_ROUTES[pathname]) {
      return readSnapshot(SNAPSHOT_ROUTES[pathname], new URLSearchParams(qs));
    }
    // Gợi ý sản phẩm gọi theo từng lượt xem trang: không gọi ml-service để giữ hạn mức (đã có gợi ý dự phòng)
    if (pathname === "/api/intelligence/recommend") {
      return { status: 503, ok: false, data: { message: "Gợi ý ML tắt ở chế độ snapshot." } };
    }
  }

  const response = await fetch(`${ML_SERVICE_URL()}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      // ml-service trên Vercel bắt buộc khóa này (app.py check_api_key)
      ...(process.env.ML_API_KEY ? { "X-ML-Key": process.env.ML_API_KEY } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });

  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    // giữ nguyên text (vd. trang lỗi HTML)
  }

  // 401 từ ml-service = ML_API_KEY hai bên không khớp (lỗi cấu hình server), không phải phiên admin hết hạn:
  // trả 401 về trình duyệt sẽ khiến frontend tự đăng xuất admin.
  if (response.status === 401) {
    return {
      status: 503,
      ok: false,
      data: { message: "ML service từ chối khóa: ML_API_KEY của server và ml-service không khớp." },
    };
  }

  return { status: response.status, ok: response.ok, data };
}

module.exports = { requestMl };
