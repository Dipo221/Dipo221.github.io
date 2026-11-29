# -*- coding: utf-8 -*-
"""
進入點：抓 → 組 → 健檢 → 寫檔。

跑法：python scripts/mlb/fetch.py

輸出三個檔，全部是機器產生的，不要手改：
  tools/mlb/data.json               前端主要讀的
  tools/mlb/players.json            全聯盟 40 人名單索引（守備位置、球隊）
  tools/mlb/data/hardhit-cache.json 增量快取，不進版控

球員索引獨立成一個檔而不是塞進 data.json，是因為 data.json 每小時比對、
一有變動就 commit；索引約 40KB，混進去會讓每個 commit 都胖一截。

設計上是無狀態的：除了強擊球快取（純粹是省流量），每輪都從 API 重新推導。
整季 transactions 一次抓只要 3.8 秒，比維護增量狀態檔簡單，而且能自我修復。
"""

import json
import os
import sys
from datetime import date, datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import feeds  # noqa: E402
import hardhit  # noqa: E402
import hitstreaks  # noqa: E402
import parse  # noqa: E402
import statsapi  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(HERE))
OUT_PATH = os.path.join(ROOT, "tools", "mlb", "data.json")
PLAYERS_PATH = os.path.join(ROOT, "tools", "mlb", "players.json")
CACHE_PATH = os.path.join(ROOT, "tools", "mlb", "data", "hardhit-cache.json")

MOVE_DAYS = 7        # 傷兵異動看近 7 天
HARDHIT_DAYS = 14    # 強擊球與成績排行看近 14 天
CALLUP_DAYS = 14     # 新秀登板看近 14 天

# IL 相關的名單狀態碼（roster 快照用）
IL_CODES = ("D7", "D10", "D15", "D60")

# 例行賽開打多久以後才開始檢查連續場次的榜。
# 門檻是 5 場與 10 場，開季頭幾天全聯盟都還沒打到 10 場，那時候空的是對的。
# 30 天以後每隊都打了快 30 場，兩個榜都空就是真的壞了。
STREAK_GRACE_DAYS = 30


def log(msg):
    print(msg, flush=True)


def iso(d):
    return d.isoformat() if d else None


def phase_of(cal, today):
    """
    今天落在球季的哪一段：off／spring／regular／post。

    這個值取代原本「月份在 4 到 10 之間就算球季中」的判斷。那個寫法在十月是錯的：
    例行賽九月底就打完了，季後賽只剩八隊在打，連續安打與連續上壘的榜
    必然是空的（榜只算例行賽，理由見 hitstreaks.py），健檢卻還當成故障讓整輪失敗。

    春訓單獨切一段，因為休賽期停更之後是從春訓開打那天恢復的（見 UPDATING）。

    行事曆查不到就回 None，那是「不知道現在算哪一段」而不是「現在沒有比賽」，
    下游一律選最保守的那條路：照常更新、健檢放寬。
    """
    if not cal:
        return None
    t = iso(today)
    # 季後賽結束到隔年春訓開打之間都是休賽期。跨年所以不能只比日期字串：
    # 11 月時 postEnd 是今年的，隔年 1 月時 springStart 已經換成新一季的。
    if cal.get("postEnd") and t > cal["postEnd"]:
        return "off"
    if cal.get("springStart") and t < cal["springStart"]:
        return "off"
    if cal.get("regularStart") and t < cal["regularStart"]:
        return "spring"
    if cal.get("regularEnd") and t <= cal["regularEnd"]:
        return "regular"
    return "post"


"""
每個階段這一輪要更新哪幾組資料。

休賽期（季後賽結束到春訓開打）停更，是因為那時候更新也沒有東西會變，
但新聞與異動照跑——MLB 最熱鬧的交易與自由球員就是在冬天。

  batting    強擊球、barrel、近期成績排行。整輪最貴的部分（逐場 playByPlay），
             春訓到例行賽結束之間才抓。
  streaks    連續安打與連續上壘。只採計例行賽場次，所以也只在例行賽更新——
             春訓就開始算的話會把春訓的比賽混進連續場次裡。
  standings  連勝連敗。讀的是 regularSeason standings，例行賽一結束就凍住，
             繼續更新只會顯示九月底的舊數字裝成現在的。

沒列在這裡的（球隊、球員索引、傷兵名單、名單異動、新聞）每一輪都更新。
"""
UPDATING = {
    "off":     {"batting": False, "streaks": False, "standings": False},
    "spring":  {"batting": True,  "streaks": False, "standings": False},
    "regular": {"batting": True,  "streaks": True,  "standings": True},
    "post":    {"batting": False, "streaks": False, "standings": False},
}

# 行事曆查不到的時候照常全部更新：寧可多做一輪，不要在不確定的時候悄悄停更
UPDATING_ALL = {"batting": True, "streaks": True, "standings": True}


def resume_dates(api, cal, phase, season, today):
    """
    停更的組別什麼時候恢復，回 {"spring": ..., "regular": ...}。

    不能直接拿 cal 裡的日期：season 是 today.year，所以季後賽到十二月之間
    查到的是今年的行事曆，而今年的春訓與開幕戰早就過去了。
    照抄的話畫面上會寫「2026-02-20 春訓開打後恢復」——一個去年的日期，
    比不寫還糟。那段期間要問的是下一季。

    隔年一月 season 自己就會翻成新的一年，那時候 cal 已經是對的，不用多問。
    下一季還沒公佈就回 None（2028 在 2026 年底查就是空的），
    前端只會少掉「X/X 恢復」那半句，不會壞掉。
    """
    nxt = cal
    if phase in ("post", "off") and (not cal or (cal.get("springStart") or "") <= iso(today)):
        nxt = api.season_dates(season + 1)
    return {
        "spring": (nxt or {}).get("springStart"),
        "regular": (nxt or {}).get("regularStart"),
    }


def build(today=None):
    api = statsapi
    today = today or date.today()
    season = today.year

    log("MLB 追蹤器：開始（%s）" % today)

    log("  球季行事曆…")
    cal = api.season_dates(season)
    phase = phase_of(cal, today)
    updating = UPDATING.get(phase, UPDATING_ALL)
    resume = resume_dates(api, cal, phase, season, today)
    log("    %s 年是 %s（例行賽 %s ~ %s）"
        % (season, phase or "不知道（行事曆還沒公佈）",
           (cal or {}).get("regularStart") or "?", (cal or {}).get("regularEnd") or "?"))
    paused = [k for k, v in sorted(updating.items()) if not v]
    if paused:
        log("    這輪停更：%s（春訓 %s 恢復，開幕戰 %s 恢復）"
            % ("、".join(paused), resume["spring"] or "?", resume["regular"] or "?"))

    log("  球隊…")
    teams = api.teams()

    if updating["standings"]:
        log("  戰績與連勝連敗…")
        standings = api.standings(season)
    else:
        # 例行賽結束就凍住了，繼續抓只會把九月底的數字裝成現在的
        log("  戰績與連勝連敗…停更")
        standings = []

    log("  整季異動…")
    season_start = date(season, 2, 1)
    txs = api.transactions(iso(season_start), iso(today))
    log("    %d 筆" % len(txs))

    # ---- IL 期間索引：球員 -> 最近一次「進入 IL」的起算日與傷勢 ----
    # roster 快照只說「現在在 IL」，不說「什麼時候進去的」，
    # 沒有起算日就算不出最快可回歸日，所以要靠異動記錄補。
    il_start = {}
    moves = []
    move_cutoff = today - timedelta(days=MOVE_DAYS)

    # 依日期由舊到新處理，這樣「進 IL → 啟動 → 又進 IL」才會留下最後那一次。
    # API 目前就是照日期排的，但不要靠它的順序，自己排一次比較保險。
    for t in sorted(txs, key=lambda x: x.get("date") or ""):
        if t.get("typeCode") != "SC":
            continue
        m = parse.parse_move(t.get("description"), t.get("date"))
        if not m:
            continue
        pid = (t.get("person") or {}).get("id")
        if not pid:
            continue

        if m["list_kind"] == "injured":
            if m["action"] in ("placed", "transferred"):
                il_start[pid] = {
                    "start": m["start_date"],
                    "days": m["days"],
                    "injury": m["injury"],
                }
            elif m["action"] == "activated":
                il_start.pop(pid, None)

        tx_date = parse.parse_iso(t.get("date"))
        if tx_date and tx_date >= move_cutoff:
            earliest = (
                parse.earliest_return(m["start_date"], m["days"])
                if m["action"] in ("placed", "transferred")
                else None
            )
            moves.append(
                {
                    "date": iso(tx_date),
                    "playerId": pid,
                    "name": (t.get("person") or {}).get("fullName", ""),
                    "teamId": (t.get("toTeam") or t.get("fromTeam") or {}).get("id"),
                    "action": m["action"],
                    "listKind": m["list_kind"],
                    "days": m["days"],
                    "injury": m["injury"],
                    "startDate": iso(m["start_date"]),
                    "earliestReturn": iso(earliest),
                    "description": t.get("description", ""),
                }
            )

    moves.sort(key=lambda x: x["date"], reverse=True)
    log("    近 %d 天名單異動 %d 筆" % (MOVE_DAYS, len(moves)))

    # ---- 目前傷兵名單：以 roster 快照為準 ----
    # 同一趟順便把每一隊的全部球員留下來當索引。前端的打者／投手篩選、
    # 我的球員的搜尋、強擊球卡上的守備位置都要用，而這裡本來就已經走過每個人了，
    # 一個額外的請求都不用發。
    log("  30 隊名單…")
    il_board = []
    players = []
    for team_id in sorted(teams):
        for p in api.roster(team_id):
            person = p.get("person") or {}
            pid = person.get("id")
            if not pid:
                continue
            players.append(
                [pid, person.get("fullName", ""),
                 (p.get("position") or {}).get("abbreviation", ""), team_id]
            )

            code = (p.get("status") or {}).get("code", "")
            if code not in IL_CODES:
                continue
            hist = il_start.get(pid) or {}
            start = hist.get("start")
            days = hist.get("days")
            earliest = parse.earliest_return(start, days)
            il_board.append(
                {
                    "playerId": pid,
                    "name": person.get("fullName", ""),
                    "pos": (p.get("position") or {}).get("abbreviation", ""),
                    "teamId": team_id,
                    "status": code,
                    "statusDesc": (p.get("status") or {}).get("description", ""),
                    # roster 的 note 是最即時的傷勢，沒有才退回異動記錄裡的
                    "injury": (p.get("note") or "").strip() or hist.get("injury"),
                    "startDate": iso(start),
                    "earliestReturn": iso(earliest),
                    "daysUntil": parse.days_until(earliest, today),
                }
            )

    il_board.sort(key=lambda x: (x["earliestReturn"] is None, x["earliestReturn"] or ""))
    log("    目前傷兵 %d 人，球員索引 %d 人" % (len(il_board), len(players)))

    # ---- 強擊球與 barrel（增量）----
    # 快取抓的是最長的那個窗（14 天），三個榜都從同一份快取算，不用多抓任何一場。
    #
    # 這一段是整輪最貴的部分：逐場打 playByPlay，首次回填要抓一百多場。
    # 休賽期停更省下的幾乎全是這裡——不是為了省 CI 時間，是沒有比賽可以抓。
    hh_start = today - timedelta(days=HARDHIT_DAYS)
    hard_hits = {}
    barrels = {}
    hit_streaks = {"hit": [], "onBase": []}
    hot = []

    if updating["batting"]:
        log("  強擊球與 barrel…")
        games = api.schedule(iso(hh_start), iso(today))
        cache = hardhit.load_cache(CACHE_PATH)
        fetched = hardhit.refresh(api, games, cache, log=log)
        hardhit.save_cache(CACHE_PATH, cache)
        hard_hits = hardhit.boards(cache, today, "hh")
        barrels = hardhit.boards(cache, today, "br")
        log("    強擊球 %s，barrel %s（這輪抓了 %d 場）"
            % ("／".join("%s %d 人" % (k, len(v)) for k, v in sorted(hard_hits.items())),
               "／".join("%s %d 人" % (k, len(v)) for k, v in sorted(barrels.items())),
               fetched))

        # ---- 連續安打與連續上壘 ----
        # 也是吃同一份快取，但多打一到兩個請求：窗只有 14 天，
        # 一路數到窗頭還沒斷的人可能有更長的連續場次，那些人要用整季逐場補。
        # 候選人通常 30 出頭，一個批次請求就問完了，理由寫在 hitstreaks 的 docstring。
        #
        # 春訓有比賽但這兩個榜不更新：它們只採計例行賽場次，而候選人是從快取挑的，
        # 快取在春訓期間裝的全是春訓場次——算下去就是把春訓的連續安打印在畫面上。
        if updating["streaks"]:
            log("  連續安打與連續上壘…")
            cands = hitstreaks.candidates(cache)
            logs = api.game_logs(cands, season) if cands else {}
            hit_streaks = hitstreaks.boards(cache, logs, today)
            log("    候選 %d 人（補了 %d 人的整季）；連續安打 %d 人、連續上壘 %d 人"
                % (len(cands), len(logs),
                   len(hit_streaks["hit"]), len(hit_streaks["onBase"])))
        else:
            log("  連續安打與連續上壘…停更")

        # ---- 成績排行（次要視圖）----
        log("  近期成績排行…")
        for split in api.date_range_leaders(
            "hitting", iso(hh_start), iso(today), "homeRuns", 25
        ):
            st = split.get("stat", {})
            hot.append(
                {
                    "playerId": split.get("player", {}).get("id"),
                    "name": split.get("player", {}).get("fullName", ""),
                    "teamId": split.get("team", {}).get("id"),
                    "hr": st.get("homeRuns"),
                    "avg": st.get("avg"),
                    "ops": st.get("ops"),
                    "rbi": st.get("rbi"),
                }
            )
    else:
        log("  強擊球、barrel、連續場次、成績排行…停更（沒有例行賽場次可以抓）")

    # ---- 新秀登板 ----
    log("  新秀登板…")
    callup_cutoff = today - timedelta(days=CALLUP_DAYS)
    raw_callups = []
    for t in txs:
        if t.get("typeCode") not in ("CU", "SE"):
            continue
        tx_date = parse.parse_iso(t.get("date"))
        if not tx_date or tx_date < callup_cutoff:
            continue
        pid = (t.get("person") or {}).get("id")
        if not pid:
            continue
        raw_callups.append((pid, tx_date, t))

    debut_info = api.people({pid for pid, _, _ in raw_callups}) if raw_callups else {}
    callups = []
    for pid, tx_date, t in raw_callups:
        person = debut_info.get(pid, {})
        debut = parse.parse_iso(person.get("mlbDebutDate"))
        # 初登板日就在這次異動前後 → 這是真的第一次上大聯盟
        is_debut = bool(debut and abs((debut - tx_date).days) <= 3)
        callups.append(
            {
                "playerId": pid,
                "name": (t.get("person") or {}).get("fullName", ""),
                "pos": (person.get("primaryPosition") or {}).get("abbreviation", ""),
                "teamId": (t.get("toTeam") or {}).get("id"),
                "date": iso(tx_date),
                "type": t.get("typeCode"),
                "typeDesc": t.get("typeDesc"),
                "debutDate": person.get("mlbDebutDate"),
                "isDebut": is_debut,
                "age": person.get("currentAge"),
            }
        )

    # 先照日期新到舊，再靠穩定排序把初登板頂到最前、其次是合約被選上
    #（SE 是被加進 40 人名單，比例行升降的 CU 重要）
    callups.sort(key=lambda c: c["date"], reverse=True)
    callups.sort(key=lambda c: (not c["isDebut"], c["type"] != "SE"))
    log("    近 %d 天 %d 筆，其中初登板 %d 人"
        % (CALLUP_DAYS, len(callups), sum(1 for c in callups if c["isDebut"])))

    # ---- 新聞 ----
    log("  新聞…")
    news = feeds.collect(days=CALLUP_DAYS, log=log)
    log("    共 %d 篇" % len(news))

    wins = sorted(
        [s for s in standings if s["type"] == "wins" and s["n"] >= 2],
        key=lambda s: -s["n"],
    )[:8]
    losses = sorted(
        [s for s in standings if s["type"] == "losses" and s["n"] >= 2],
        key=lambda s: -s["n"],
    )[:8]

    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    payload = {
        "generatedAt": now,
        "season": season,
        # 球季階段與行事曆。健檢靠它判斷哪些榜現在空著是正常的，
        # 前端靠它把「目前沒有人達到 5 場」換成「例行賽已經結束」——
        # 同一句話在九月是對的，在十月就是在騙人。
        "phase": phase,
        "seasonDates": cal,
        # 哪幾組這輪有更新。停更的榜在前端要寫「暫停更新」而不是空榜：
        # 空榜的意思是「有在算，剛好沒人上榜」，跟「這段時間不算」是兩件事。
        # 這份旗標跟著資料一起送，政策才只有一個出處——前端自己照月份再判一次
        # 就是等著跟 UPDATING 走鐘。
        "updating": updating,
        # 停更的組別什麼時候恢復。不能讓前端自己從 seasonDates 推：
        # 季後賽到十二月之間那份行事曆是今年的，春訓日期已經過去了，見 resume_dates。
        "resume": resume,
        "windows": {
            "moves": MOVE_DAYS,
            "hardHit": HARDHIT_DAYS,
            "callups": CALLUP_DAYS,
            "streakActive": hitstreaks.ACTIVE_DAYS,
        },
        "teams": [teams[k] for k in sorted(teams)],
        "ilMoves": moves,
        "ilBoard": il_board,
        "hardHits": hard_hits,
        "barrels": barrels,
        "hotStats": hot,
        "callups": callups,
        "streaks": {"wins": wins, "losses": losses},
        # 不叫 streaks 是因為那個名字已經被球隊的連勝連敗佔走了。
        # 兩個都是「連續」但一個是球隊一個是打者，混在同一個 key 底下
        # 前端會分不出來。
        "hitStreaks": hit_streaks,
        # 門檻跟著資料一起送，前端才不用自己抄一份 5 跟 10——
        # 榜空的時候要跟使用者說「目前沒有人達到 N 場」，那個 N 只能有一個出處
        "hitStreakMin": hitstreaks.MIN_GAMES,
        "news": news,
        "source": {
            "name": "MLB Stats API",
            "url": "https://statsapi.mlb.com/",
            "copyright": statsapi.COPYRIGHT_URL,
        },
    }

    # 用陣列不用物件是為了體積：1200 人差了將近 30KB，而 fields 就在檔案裡寫著，
    # 打開來看還是知道每一欄是什麼。
    players_payload = {
        "generatedAt": now,
        "fields": ["id", "name", "pos", "teamId"],
        "players": sorted(players, key=lambda r: r[0]),
    }

    return payload, players_payload


def health_check(payload, players_payload):
    """
    寫檔前的健檢。API 掛掉或改格式時，寧可整輪失敗保留上一份好資料，
    也不要 commit 一份半空的檔案上去把畫面洗掉。

    要守住的分界是「空的因為壞了」跟「空的因為本來就沒有」。
    分錯的兩種代價不一樣，但都是真的壞：
      判太嚴 → 季後賽與季外每小時寄一封失敗通知，久了就不會再看通知
      判太鬆 → 真的壞掉時悄悄 commit 一份空檔案，畫面被洗掉卻沒人知道
    所以除了球隊數與球員索引是無條件檢查，其餘都問過 payload["phase"] 才決定要不要守。
    """
    problems = []
    if len(payload.get("teams", [])) != 30:
        problems.append("球隊數不是 30（%d）" % len(payload.get("teams", [])))

    # 30 隊各 40 人，扣掉空缺怎麼樣都有 1000 以上。少於這個數字表示
    # roster 迴圈中間有隊失敗了，索引缺一塊會讓前端的位置篩選悄悄漏人。
    n_players = len(players_payload.get("players", []))
    if n_players < 1000:
        problems.append("球員索引只有 %d 人，太少了" % n_players)

    """
    剩下的幾條都是「榜不該是空的」，而那只對「這輪真的有更新」的組別成立。
    停更的組別本來就會是空的，那是設定，不是故障。

    刻意讀 payload["updating"] 而不是自己照 phase 再推一次：
    停更政策的正本是 UPDATING，健檢再推一次就等著兩邊走鐘——
    真正危險的是走鐘的方向剛好是「健檢以為該有資料、build 卻沒抓」，
    那會變成每小時一封失敗通知，也就是這整件事一開始的病灶。
    """
    updating = payload.get("updating") or UPDATING_ALL

    # 傷兵名單每一輪都更新。50 人是球季中的保守下限，季後賽與春訓只要不是整個空掉就好。
    #
    # 休賽期下限是 0：60 天 IL 的人規定要在休賽期移回 40 人名單，
    # 十一月底整個聯盟真的是 0 個傷兵（2026-11-27 起實測，健檢因此連紅了兩天）。
    # 這不會放掉「roster 抓壞了」——傷兵跟球員索引是同一個迴圈抓的，
    # 上面 1000 人的檢查已經守住那一條。休賽期唯一看不出來的是 IL 狀態碼改格式，
    # 那個春訓一開打、下限回到 1 就會被抓到。
    il = len(payload.get("ilBoard", []))
    if updating.get("batting"):
        floor = 50
    elif payload.get("phase") == "off":
        floor = 0
    else:
        floor = 1
    if il < floor:
        problems.append("傷兵只有 %d 人，太少了（下限 %d）" % (il, floor))

    # 14 天窗裡有比賽就一定有人上榜；空的表示快取壞了或 playByPlay 全數失敗
    if updating.get("batting") and not payload.get("hardHits", {}).get("d14"):
        problems.append("強擊球 14 天榜是空的")

    if updating.get("standings") and not payload.get("streaks", {}).get("wins") \
            and not payload.get("streaks", {}).get("losses"):
        problems.append("連勝連敗兩邊都空的")

    streaks = payload.get("hitStreaks") or {}
    """
    連續場次的榜還要多一個條件：開季頭幾天全聯盟都還沒人打滿 10 場，
    那時候空的是對的（門檻見 hitstreaks.MIN_GAMES）。
    """
    start = parse.parse_iso((payload.get("seasonDates") or {}).get("regularStart"))
    today = parse.parse_iso(payload["generatedAt"][:10])
    warmed = bool(start and today and (today - start).days >= STREAK_GRACE_DAYS)
    if updating.get("streaks") and warmed \
            and not streaks.get("hit") and not streaks.get("onBase"):
        problems.append("例行賽中連續安打與連續上壘兩個榜都是空的")

    """
    反過來也要守：停更的組別不該留著資料。

    漏掉這個方向的話，build 裡少關一個分支就會把上一輪的資料留在檔案裡，
    畫面上看起來是正常的榜，實際上沒人知道那是哪一天抓的。
    停更期間「空榜」是唯一正確的狀態，前端才有辦法標示成暫停更新。
    """
    wl = payload.get("streaks") or {}
    stale = {
        "batting": payload.get("hardHits") or payload.get("barrels") or payload.get("hotStats"),
        "streaks": streaks.get("hit") or streaks.get("onBase"),
        "standings": wl.get("wins") or wl.get("losses"),
    }
    for key, leftover in sorted(stale.items()):
        if not updating.get(key) and leftover:
            problems.append("%s 停更了，卻還是有資料跑進去" % key)

    # 每一場都要有安打（上壘）才算連續，所以總數不可能少於場次。
    # 少了就表示兩個榜的欄位串了，或是窗內與整季兩份資料在接縫上重複算了場次。
    for kind, num in (("hit", "hits"), ("onBase", "onBase")):
        for row in streaks.get(kind) or []:
            if (row.get(num) or 0) < row.get("games", 0):
                problems.append(
                    "%s 榜的 %s：%d 場但只有 %d 次"
                    % (kind, row.get("name", "?"), row.get("games", 0), row.get(num) or 0)
                )
                break
    return problems


def stable_view(payload):
    """
    去掉每輪都會變的欄位，用來判斷「內容有沒有真的變」。
    沒有這個判斷的話每小時都會產生一個空 commit，一年近 9000 個。
    """
    clone = dict(payload)
    clone.pop("generatedAt", None)
    return json.dumps(clone, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def write_if_changed(path, payload):
    """
    內容有變才寫。兩個檔各自比對——球員索引通常整天不動，
    沒必要跟著每小時都在變的 data.json 一起被重寫。
    """
    name = os.path.relpath(path, ROOT)
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                old = json.load(f)
            if stable_view(old) == stable_view(payload):
                log("  %s 沒變" % name)
                return False
        except (ValueError, OSError):
            pass  # 讀不動就當它需要重寫

    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    os.replace(tmp, path)
    log("  寫入 %s（%.1f KB）" % (name, os.path.getsize(path) / 1024.0))
    return True


def main():
    payload, players_payload = build()

    problems = health_check(payload, players_payload)
    if problems:
        log("\n健檢沒過，這輪不寫檔：")
        for p in problems:
            log("  - " + p)
        return 1

    log("")
    wrote = write_if_changed(OUT_PATH, payload)
    wrote |= write_if_changed(PLAYERS_PATH, players_payload)
    if not wrote:
        log("  兩個檔都跟上一輪一樣（避免空 commit）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
