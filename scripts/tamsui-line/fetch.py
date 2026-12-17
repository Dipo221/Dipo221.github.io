# -*- coding: utf-8 -*-
"""
進入點：抓 → 整理 → 健檢 → 寫檔。

跑法（要先設好 TDX_CLIENT_ID、TDX_CLIENT_SECRET 環境變數）：
  python scripts/tamsui-line/fetch.py
  python scripts/tamsui-line/fetch.py --raw raw.json   # 順便存一份 TDX 原始回應

輸出 tools/tamsui-line/timetable.json，機器產生，不要手改。

只抓三張看板，對應實際會搭的方向：
  淡水 → 台北、紅樹林 → 台北、台北車站 → 淡水
要加站就改 BOARDS，不用動別的。

一輪只打一次 API（一個 $filter 把三站一起撈），時刻表一年動不了幾次，
所以 workflow 一週跑一次就很夠了。內容沒變就不重寫檔案，workflow 用 git diff 判斷要不要 commit。
"""

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import parse  # noqa: E402
import tdx  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(HERE))
OUT_PATH = os.path.join(ROOT, "tools", "tamsui-line", "timetable.json")

# (看板 id, 站號, 方向)。south = 往台北，north = 往淡水
BOARDS = [
    ("tamsui", "R28", "south"),
    ("hongshulin", "R27", "south"),
    ("taipei-main", "R10", "north"),
]

# 一張營運日班表至少要有幾班才算正常。淡水站平日實際上一天兩百多班，
# 門檻設低一點，只是要擋「抓到殘缺資料」，不是要驗班距。
MIN_TRAINS = 80


def log(msg):
    print(msg, flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", help="把 TDX 原始回應另存到這個路徑（給人看格式用，不進版控）")
    args = ap.parse_args()

    station_ids = sorted({sid for _, sid, _ in BOARDS})
    flt = " or ".join("StationID eq '%s'" % sid for sid in station_ids)

    log("換 TDX token")
    access = tdx.token()
    log("抓 StationTimeTable：%s" % ", ".join(station_ids))
    records = tdx.get("/v2/Rail/Metro/StationTimeTable/TRTC", access, filter=flt)

    if args.raw:
        with open(args.raw, "w", encoding="utf-8") as f:
            json.dump(records, f, ensure_ascii=False, indent=1)
        log("原始回應存到 %s" % args.raw)

    if not isinstance(records, list) or not records:
        raise SystemExit("TDX 回的不是非空陣列：%r" % (type(records),))
    log("拿到 %d 筆紀錄，第一筆的欄位：%s" % (len(records), ", ".join(sorted(records[0]))))

    boards = {}
    destinations = {}
    problems = []
    for board_id, sid, toward in BOARDS:
        board, dests = parse.build_board(records, sid, toward)
        board["toward"] = toward
        boards[board_id] = board
        destinations.update(dests)
        problems += parse.check_board(board, MIN_TRAINS)
        log("  %s：%s" % (board_id, "、".join(
            "%s %d 班" % ("/".join(s["days"]), len(s["trains"])) for s in board["services"]
        ) or "沒有資料"))

    if problems:
        for p in problems:
            log("健檢失敗：" + p)
        raise SystemExit("時刻表看起來不完整，這輪不寫檔，保留上一份")

    # TDX 每筆都帶來源更新時間；取最新的一個。只在班表真的改版時才會變，
    # 不像「抓取時間」每輪都變——那會讓每週都多一個空 commit。
    src_updated = max((r.get("SrcUpdateTime") or "" for r in records), default="")

    out = {
        "source": "交通部 TDX 運輸資料流通服務（臺北捷運）",
        "srcUpdated": src_updated,
        "destinations": dict(sorted(destinations.items())),
        "boards": boards,
    }
    text = json.dumps(out, ensure_ascii=False, indent=1) + "\n"

    old = None
    if os.path.exists(OUT_PATH):
        with open(OUT_PATH, encoding="utf-8") as f:
            old = f.read()
    if old == text:
        log("時刻表沒有變動，不寫檔")
        return

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    log("寫入 %s" % os.path.relpath(OUT_PATH, ROOT))


if __name__ == "__main__":
    main()
