# -*- coding: utf-8 -*-
"""
parse.py 的測試。跑法：python scripts/tamsui-line/test_parse.py

前半是手寫的小樣本，用來測邊界情況（支線、到站不發車、重複班次）。
最後一段 REAL 是 2026-12-17 第一次跑 workflow 時從 TDX 原始回應截下來的，
只把 Timetables 剪成頭尾各兩班——欄位、拼錯的 DestinationStaionID、
四國語言的站名都是 TDX 實際回的樣子。
CI 會跑這支，失敗就讓整個 workflow 停下來，不拿壞掉的 parser 去產資料。
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import parse  # noqa: E402

passed = 0
failed = 0


def check(label, actual, expected):
    global passed, failed
    if actual == expected:
        passed += 1
    else:
        failed += 1
        print("FAIL %s\n  實際：%r\n  預期：%r" % (label, actual, expected))


WEEKDAY = {"Monday": True, "Tuesday": True, "Wednesday": True, "Thursday": True,
           "Friday": True, "Saturday": False, "Sunday": False, "NationalHolidays": False}
WEEKEND = {"Monday": False, "Tuesday": False, "Wednesday": False, "Thursday": False,
           "Friday": False, "Saturday": True, "Sunday": True, "NationalHolidays": True}


def rec(station, dest, days, times, dest_name="", typo=True):
    r = {
        "StationID": station,
        "StationName": {"Zh_tw": {"R28": "淡水", "R10": "台北車站"}.get(station, station)},
        "DestinationStationName": {"Zh_tw": dest_name},
        "ServiceDay": days,
        "Timetables": [{"Sequence": i + 1, "DepartureTime": t} for i, t in enumerate(times)],
    }
    r["DestinationStaionID" if typo else "DestinationStationID"] = dest
    return r


# ---------- 小工具 ----------
check("站號", parse.station_no("R28"), 28)
check("支線不算主線", parse.station_no("R22A"), None)
check("空字串", parse.station_no(""), None)
check("白天不變", parse.service_clock("06:00"), "06:00")
check("過午夜加 24", parse.service_clock("00:05"), "24:05")
check("凌晨三點也算前一天", parse.service_clock("03:59"), "27:59")
check("四點算新的一天", parse.service_clock("04:00"), "04:00")
check("帶秒數也收", parse.service_clock("23:58:00"), "23:58")
check("格式不對", parse.service_clock("abc"), None)
check("營運日代碼", parse.service_days(WEEKEND), ["Sa", "Su", "PH"])

# ---------- 淡水往台北 ----------
records = [
    rec("R28", "R02", WEEKDAY, ["06:00", "06:08", "23:55", "00:02"], "象山"),
    rec("R28", "R05", WEEKDAY, ["06:04"], "大安", typo=False),
    rec("R28", "R02", WEEKEND, ["06:00"], "象山"),
    rec("R28", "R28", WEEKDAY, ["06:30"]),          # 到站不發車，要略過
    rec("R10", "R28", WEEKDAY, ["06:10"], "淡水"),   # 別站，要略過
]
board, dests = parse.build_board(records, "R28", "south")
check("站名", board["stationName"], "淡水")
check("平日在前、假日在後", [s["days"] for s in board["services"]],
      [["Mo", "Tu", "We", "Th", "Fr"], ["Sa", "Su", "PH"]])
check("兩個終點合併並依時間排序、末班排在最後", board["services"][0]["trains"], [
    {"t": "06:00", "dest": "R02"},
    {"t": "06:04", "dest": "R05"},
    {"t": "06:08", "dest": "R02"},
    {"t": "23:55", "dest": "R02"},
    {"t": "24:02", "dest": "R02"},
])
check("拼錯和沒拼錯的欄位都收", dests, {"R02": "象山", "R05": "大安"})

# ---------- 台北車站往淡水：只到北投的要被歸進來 ----------
records = [
    rec("R10", "R28", WEEKDAY, ["06:10", "06:22"], "淡水"),
    rec("R10", "R22", WEEKDAY, ["06:16"], "北投"),
    rec("R10", "R02", WEEKDAY, ["06:12"], "象山"),     # 反方向
    rec("R10", "R22A", WEEKDAY, ["06:20"], "新北投"),  # 支線，台北車站不會有，但有也要略過
]
board, dests = parse.build_board(records, "R10", "north")
check("往淡水含北投、不含反方向與支線", [(x["t"], x["dest"]) for x in board["services"][0]["trains"]],
      [("06:10", "R28"), ("06:16", "R22"), ("06:22", "R28")])
check("終點對照", dests, {"R22": "北投", "R28": "淡水"})

# ---------- 重複的班次只留一個 ----------
records = [rec("R28", "R02", WEEKDAY, ["06:00", "06:00"], "象山")]
board, _ = parse.build_board(records, "R28", "south")
check("去重", len(board["services"][0]["trains"]), 1)

# ---------- 健檢 ----------
full = {"station": "R28", "stationName": "淡水", "services": [
    {"days": ["Mo", "Tu", "We", "Th", "Fr"], "trains": [{"t": "06:00", "dest": "R02"}] * 3},
    {"days": ["Sa", "Su", "PH"], "trains": [{"t": "06:00", "dest": "R02"}] * 3},
]}
check("完整的表沒問題", parse.check_board(full, 3), [])
check("班次太少", len(parse.check_board(full, 4)), 2)
partial = {"station": "R28", "stationName": "淡水", "services": full["services"][:1]}
check("缺週末", parse.check_board(partial, 1), ["淡水(R28) 這幾天沒有班表：Sa,Su"])
overlap = {"station": "R28", "stationName": "淡水", "services": full["services"] + [
    {"days": ["Su"], "trains": [{"t": "06:00", "dest": "R02"}]}]}
check("同一天屬於兩張表", parse.check_board(overlap, 1),
      ["淡水(R28) 的 Su 同時屬於 2 張班表，前端會不知道用哪張"])
check("空的看板", parse.check_board({"station": "R10", "stationName": "", "services": []}, 1),
      ["?(R10) 這幾天沒有班表：Mo,Tu,We,Th,Fr,Sa,Su"])

# ---------- 真實資料：台北車站往淡水，平日 ----------
# 北投是 R-2 路線的區間車、淡水是 R-1；兩筆的 Direction 都是 0。
REAL = [
    {"RouteID": "R-2", "StationID": "R10", "StationName": {"Zh_tw": "台北車站", "En": "Taipei Main Station", "Ja": "台北駅", "Ko": "타이베이 역"}, "Direction": 0, "DestinationStaionID": "R22", "DestinationStationName": {"Zh_tw": "北投", "En": "Beitou", "Ja": "北投", "Ko": "베이터우"}, "Timetables": [{"Sequence": 1, "DepartureTime": "07:01", "TrainType": 0}, {"Sequence": 2, "DepartureTime": "07:16", "TrainType": 0}, {"Sequence": 114, "DepartureTime": "22:58", "TrainType": 0}, {"Sequence": 115, "DepartureTime": "23:08", "TrainType": 0}], "ServiceDay": {"ServiceTag": "平日", "Monday": True, "Tuesday": True, "Wednesday": True, "Thursday": True, "Friday": True, "Saturday": False, "Sunday": False, "NationalHolidays": False}},
    {"RouteID": "R-1", "StationID": "R10", "StationName": {"Zh_tw": "台北車站", "En": "Taipei Main Station", "Ja": "台北駅", "Ko": "타이베이 역"}, "Direction": 0, "DestinationStaionID": "R28", "DestinationStationName": {"Zh_tw": "淡水", "En": "Tamsui", "Ja": "淡水", "Ko": "단수이"}, "Timetables": [{"Sequence": 1, "DepartureTime": "06:00", "TrainType": 0}, {"Sequence": 2, "DepartureTime": "06:10", "TrainType": 0}, {"Sequence": 153, "DepartureTime": "00:25", "TrainType": 0}, {"Sequence": 154, "DepartureTime": "00:36", "TrainType": 0}], "ServiceDay": {"ServiceTag": "平日", "Monday": True, "Tuesday": True, "Wednesday": True, "Thursday": True, "Friday": True, "Saturday": False, "Sunday": False, "NationalHolidays": False}},
]
board, dests = parse.build_board(REAL, "R10", "north")
check("真實資料：站名", board["stationName"], "台北車站")
check("真實資料：平日一張表", [s["days"] for s in board["services"]], [["Mo", "Tu", "We", "Th", "Fr"]])
check("真實資料：北投區間車併進來、末班過午夜排最後",
      [(x["t"], x["dest"]) for x in board["services"][0]["trains"]],
      [("06:00", "R28"), ("06:10", "R28"), ("07:01", "R22"), ("07:16", "R22"),
       ("22:58", "R22"), ("23:08", "R22"), ("24:25", "R28"), ("24:36", "R28")])
check("真實資料：終點對照", dests, {"R22": "北投", "R28": "淡水"})
check("真實資料：往台北方向沒有東西", parse.build_board(REAL, "R10", "south")[0]["services"], [])

print("\n%d 通過，%d 失敗" % (passed, failed))
sys.exit(1 if failed else 0)
