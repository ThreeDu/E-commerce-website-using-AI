"""
Ghi sẵn kết quả chấm điểm vào Firestore (collection ml_snapshots) để bản deploy không phải tự chấm.

Usage (chạy local, sau khi huấn luyện hoặc khi muốn cập nhật điểm):
    python ml-service/training/publish_snapshot.py

Gọi chính các route /api/intelligence/* qua Flask test client nên dữ liệu đúng định dạng API trả về.
Server Node đặt ML_SOURCE=snapshot sẽ đọc các document này (mỗi lần mở trang ~5 lượt đọc thay vì
~15k lượt đọc khi chấm trực tiếp trên Vercel). Mỗi lần publish tốn ~15k lượt đọc Firestore một lần.
"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app import app  # noqa: E402  (nạp model đã lưu)
from config import ML_API_KEY  # noqa: E402
from data.firestore import get_db, utcnow  # noqa: E402

COLLECTION = "ml_snapshots"
# key document -> route; customers lấy đủ danh sách để server Node tự sắp xếp/phân trang
SNAPSHOT_ROUTES = {
    "overview": "/api/intelligence/overview",
    "customers": "/api/intelligence/customers?limit=1000",
    "segments": "/api/intelligence/segments",
    "clv": "/api/intelligence/clv",
    "abandoned_carts": "/api/intelligence/abandoned-carts",
}


def publish():
    client = app.test_client()
    headers = {"X-ML-Key": ML_API_KEY} if ML_API_KEY else {}
    # Gọi hết rồi mới ghi: một route lỗi thì không ghi đè snapshot cũ bằng dữ liệu nửa vời
    payloads = {}
    for key, route in SNAPSHOT_ROUTES.items():
        res = client.get(route, headers=headers)
        if res.status_code != 200:
            raise SystemExit(f"[ERROR] {route} -> {res.status_code}: {res.get_data(as_text=True)[:300]}")
        payloads[key] = res.get_data(as_text=True)

    db = get_db()
    now = utcnow()
    for key, body in payloads.items():
        # Lưu dạng chuỗi JSON: giữ nguyên số thực/null như API, tránh giới hạn lồng nhau của Firestore
        db.collection(COLLECTION).document(key).set({"json": body, "createdAt": now})
        print(f"  [OK] {key}: {len(body)} bytes")
    # ASCII: console Windows (cp1252) không in được tiếng Việt
    print(f"[SUCCESS] Wrote {len(payloads)} snapshots to '{COLLECTION}' at {now.isoformat()}Z")


if __name__ == "__main__":
    publish()
