# -*- coding: utf-8 -*-
"""
把 TDX 的 StationTimeTable 整理成前端要的形狀。純函式，不碰網路，
方便用 test_parse.py 單獨測。

TDX 的一筆紀錄是「某站、往某終點、某種營運日」的一整天班表。
前端不在乎終點分幾筆，它要的是「某站往某個方向，今天這種日子有哪幾班、各開到哪」，
所以這裡做兩件事：

1. 方向用「終點站編號比本站大還是小」判斷，不靠 TDX 的 Direction 0/1。
   淡水信義線從 R02 象山編到 R28 淡水，終點編號比本站小就是往台北，
   比本站大就是往淡水。這個判斷不需要知道 TDX 的 0/1 各代表哪邊，
   而且只開到北投（R22）的車自然會被歸到「往淡水」——那正是要標出來的那批。

2. 同一站、同方向、同一種營運日的幾筆（往淡水的、只到北投的）合併成一張按時間排序的表。

時間一律轉成「營運日時鐘」：凌晨 04:00 以前的班次加 24 小時，00:05 寫成 24:05。
末班車常常過午夜，照字面排序會被排到第一班前面；這樣寫字串排序就是發車順序，
前端判斷「今天的末班」也不用另外處理跨日。
"""

import re

# 營運日的分界。台北捷運首班 06:00，末班過午夜不到 01:00，04:00 兩邊都留足餘裕。
DAY_START_HOUR = 4

DAY_FIELDS = [
    ("Monday", "Mo"),
    ("Tuesday", "Tu"),
    ("Wednesday", "We"),
    ("Thursday", "Th"),
    ("Friday", "Fr"),
    ("Saturday", "Sa"),
    ("Sunday", "Su"),
    ("NationalHolidays", "PH"),
]
WEEK = [code for _, code in DAY_FIELDS if code != "PH"]

# 主線站號：R02、R28。新北投支線是 R22A，不在主線上，比大小沒有意義。
MAIN_LINE_ID = re.compile(r"^R(\d+)$")
TIME = re.compile(r"^(\d{1,2}):(\d{2})")


def station_no(station_id):
    m = MAIN_LINE_ID.match(station_id or "")
    return int(m.group(1)) if m else None


def service_clock(hhmm):
    """'00:05' -> '24:05'；'06:00' -> '06:00'。格式不對回 None。"""
    m = TIME.match(hhmm or "")
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2))
    if h < DAY_START_HOUR:
        h += 24
    return "%02d:%s" % (h, m.group(2))


def zh(name_obj):
    if isinstance(name_obj, dict):
        return name_obj.get("Zh_tw") or name_obj.get("En") or ""
    return name_obj or ""


def destination_id(rec):
    # TDX 的欄位名真的拼錯成 DestinationStaionID。兩種都收，哪天修正了也不會壞。
    return rec.get("DestinationStationID") or rec.get("DestinationStaionID") or ""


def service_days(service_day):
    """ServiceDay 物件 -> ['Mo', ..., 'PH'] 這種代碼清單，照固定順序。"""
    if not isinstance(service_day, dict):
        raise ValueError("ServiceDay 不是物件：%r" % (service_day,))
    return [code for field, code in DAY_FIELDS if service_day.get(field)]


def build_board(records, station_id, toward):
    """
    把屬於某站的 TDX 紀錄整理成一張「看板」。

    toward 是 'south'（往台北，終點編號比本站小）或 'north'（往淡水）。
    回傳：
      {
        "station": "R28", "stationName": "淡水",
        "services": [ {"days": [...], "trains": [{"t": "06:00", "dest": "R02"}, ...]} ],
      }
      destinations 另外回傳，給呼叫端彙整成全站共用的對照表。
    """
    here = station_no(station_id)
    if here is None:
        raise ValueError("不是主線站號：%s" % station_id)

    by_days = {}
    station_name = ""
    destinations = {}

    for rec in records:
        if rec.get("StationID") != station_id:
            continue
        dest = destination_id(rec)
        there = station_no(dest)
        if there is None or there == here:
            continue  # 支線或終點就是本站（到站不發車），不是要的方向
        if (there < here) != (toward == "south"):
            continue

        station_name = station_name or zh(rec.get("StationName"))
        destinations[dest] = zh(rec.get("DestinationStationName")) or destinations.get(dest, "")

        days = tuple(service_days(rec.get("ServiceDay")))
        if not days:
            continue
        bucket = by_days.setdefault(days, [])
        for row in rec.get("Timetables") or []:
            t = service_clock(row.get("DepartureTime") or row.get("ArrivalTime"))
            if t:
                bucket.append({"t": t, "dest": dest})

    services = []
    # 依營運日在一週裡最早出現的那天排序：平日表在前、假日表在後，輸出穩定才不會每輪都 diff
    order = {code: i for i, (_, code) in enumerate(DAY_FIELDS)}
    for days in sorted(by_days, key=lambda ds: [order[d] for d in ds]):
        trains = sorted(by_days[days], key=lambda x: (x["t"], x["dest"]))
        # 同一班車在兩筆紀錄裡重複出現的話只留一個
        dedup = []
        for tr in trains:
            if not dedup or dedup[-1] != tr:
                dedup.append(tr)
        services.append({"days": list(days), "trains": dedup})

    return {"station": station_id, "stationName": station_name, "services": services}, destinations


def check_board(board, min_trains):
    """
    健檢，有問題回錯誤訊息清單，沒問題回空清單。

    抓到殘缺的資料時寧可整輪失敗、保留上一份好的，也不要把空表 commit 上去——
    前端拿到空表會顯示「今天沒有車」，那比顯示舊資料糟得多。
    """
    problems = []
    name = "%s(%s)" % (board.get("stationName") or "?", board["station"])
    covered = set()
    for svc in board["services"]:
        covered.update(svc["days"])
        if len(svc["trains"]) < min_trains:
            problems.append("%s %s 只有 %d 班" % (name, "/".join(svc["days"]), len(svc["trains"])))
    missing = [d for d in WEEK if d not in covered]
    if missing:
        problems.append("%s 這幾天沒有班表：%s" % (name, ",".join(missing)))
    for d in WEEK:
        n = sum(1 for svc in board["services"] if d in svc["days"])
        if n > 1:
            problems.append("%s 的 %s 同時屬於 %d 張班表，前端會不知道用哪張" % (name, d, n))
    return problems
