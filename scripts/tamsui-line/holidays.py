# -*- coding: utf-8 -*-
"""
國定假日清單：決定哪天要用 TDX 的「NationalHolidays」那張時刻表。

跑法：python scripts/tamsui-line/holidays.py
輸出 tools/tamsui-line/holidays.json，機器產生，不要手改。

來源是 ruyut/TaiwanCalendar（GitHub，經 jsDelivr），它把人事行政總處每年公布的
「政府行政機關辦公日曆表」轉成 JSON。官方的開放資料是每年換一個網址的 CSV，
沒有固定位置可以抓；這份是同一份資料、網址固定。不需要金鑰。

只收「放假、而且有名字」的日子：一般週末也是 isHoliday，但 description 是空的，
那些照星期幾選表就好，不需要列進來。週六碰上國定假日（例如 2026 國慶日）
會被收進來，前端一樣當 PH，照 TDX NationalHolidays 的語意。

補班日目前兩年都沒有（2026、2027 都查過）。真的出現的話捷運怎麼開沒有定論，先不處理。

抓今年和明年。明年的日曆要到年中才公布，抓不到不算錯；今年的抓不到才算。
"""

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT_PATH = os.path.join(ROOT, "tools", "tamsui-line", "holidays.json")

URL = "https://cdn.jsdelivr.net/gh/ruyut/TaiwanCalendar/data/%d.json"
USER_AGENT = "dipo221.github.io tamsui-line (personal timetable page)"
TAIPEI = timezone(timedelta(hours=8))

# 一年有名字的假日（含補假、落在週末的）2026 是 22 天、2027 是 24 天。
# 少於這個數字多半是抓到殘缺的檔，不寫。
MIN_PER_YEAR = 8


def log(msg):
    print(msg, flush=True)


def fetch_year(year):
    req = urllib.request.Request(URL % year, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        if err.code == 404:
            return None
        raise


def extract(days):
    out = {}
    for d in days:
        if d.get("isHoliday") and (d.get("description") or "").strip():
            raw = d["date"]  # 20261225
            out["%s-%s-%s" % (raw[:4], raw[4:6], raw[6:])] = d["description"].strip()
    return out


def main():
    this_year = datetime.now(TAIPEI).year
    dates = {}
    for year in (this_year, this_year + 1):
        days = fetch_year(year)
        if days is None:
            if year == this_year:
                raise SystemExit("抓不到 %d 年的日曆，這輪不寫檔" % year)
            log("%d 年的日曆還沒公布，先略過" % year)
            continue
        got = extract(days)
        if len(days) < 365 or len(got) < MIN_PER_YEAR:
            raise SystemExit("%d 年的日曆看起來不完整（%d 天、%d 個假日），這輪不寫檔" % (year, len(days), len(got)))
        log("%d 年：%d 個國定假日" % (year, len(got)))
        dates.update(got)

    out = {
        "source": "人事行政總處 政府行政機關辦公日曆表（經 ruyut/TaiwanCalendar）",
        "dates": dict(sorted(dates.items())),
    }
    text = json.dumps(out, ensure_ascii=False, indent=1) + "\n"

    old = None
    if os.path.exists(OUT_PATH):
        with open(OUT_PATH, encoding="utf-8") as f:
            old = f.read()
    if old == text:
        log("假日清單沒有變動，不寫檔")
        return
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    log("寫入 %s" % os.path.relpath(OUT_PATH, ROOT))


if __name__ == "__main__":
    sys.exit(main())
