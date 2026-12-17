/*
 * 下一班淡水線的排班邏輯。不碰 DOM，純邏輯，方便用 test.html 單獨測。
 *
 * 資料是 timetable.json（scripts/tamsui-line/fetch.py 產生）。
 * 時間在那邊已經轉成「營運日時鐘」：凌晨 04:00 以前的班次加 24 小時，
 * 00:36 寫成 24:36，所以字串排序就是發車順序，末班車永遠排在最後。
 *
 * 這裡的「現在」也要換成同一套時鐘才比得起來：凌晨 01:00 屬於前一個營運日，
 * 時鐘是 25:00。不換的話，半夜打開頁面會拿「今天」的表去比 01:00，
 * 得到一整天的車都還沒開——其實是末班已經走了。
 */

const Schedule = (function () {
  "use strict";

  const DAY_START_HOUR = 4; // 跟 parse.py 的 DAY_START_HOUR 一致
  const DOW_CODES = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

  /* ---------- 時間 ---------- */

  /*
   * 捷運在台北，班表當然是台北時間，跟看的人在哪無關。
   * 做法跟 open-now 的 hours.js 一樣：用 Intl 換算到 Asia/Taipei，不碰本地時區。
   */
  function taipeiParts(date) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date || new Date())
      .reduce(function (acc, p) {
        acc[p.type] = p.value;
        return acc;
      }, {});
    return {
      y: Number(parts.year),
      m: Number(parts.month),
      d: Number(parts.day),
      h: Number(parts.hour),
      mi: Number(parts.minute),
      s: Number(parts.second),
    };
  }

  // 用 UTC 當算盤做日曆加減，跟時區無關
  function shiftDate(y, m, d, days) {
    const t = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay() };
  }

  function isoDate(day) {
    const pad = function (n) { return String(n).padStart(2, "0"); };
    return day.y + "-" + pad(day.m) + "-" + pad(day.d);
  }

  /*
   * 台北時間的某一刻 -> 它屬於哪個營運日、在那天的時鐘上是第幾秒。
   * 04:00 以前算前一天，秒數加 24 小時。
   */
  function serviceMoment(parts) {
    let sec = parts.h * 3600 + parts.mi * 60 + parts.s;
    let back = 0;
    if (parts.h < DAY_START_HOUR) {
      back = -1;
      sec += 86400;
    }
    const day = shiftDate(parts.y, parts.m, parts.d, back);
    return { date: isoDate(day), day: day, sec: sec };
  }

  function clockToSec(t) {
    return Number(t.slice(0, 2)) * 3600 + Number(t.slice(3, 5)) * 60;
  }

  // 24:36 -> 00:36。只給畫面用，比較一律用秒數
  function displayTime(t) {
    const h = Number(t.slice(0, 2)) % 24;
    return String(h).padStart(2, "0") + t.slice(2, 5);
  }

  /* ---------- 選哪張表 ---------- */

  /*
   * 國定假日用 PH 那張（TDX 把它跟週日放在同一張表）。
   * holidays 是 {"2026-12-25": "行憲紀念日", ...}，只收真的有名字的假日，
   * 一般的週末不在裡面。週六碰上國定假日一樣算 PH，照 TDX 的 NationalHolidays 語意。
   */
  function dayCode(day, holidays) {
    const key = isoDate(day);
    if (holidays && holidays[key]) return "PH";
    return DOW_CODES[day.dow];
  }

  function serviceFor(board, code) {
    const find = function (c) {
      return board.services.find(function (s) { return s.days.indexOf(c) !== -1; }) || null;
    };
    // 萬一哪天 TDX 沒給假日表，退回週日的，總比顯示「今天沒車」好
    return find(code) || (code === "PH" ? find("Su") : null);
  }

  /* ---------- 主角：現在該看哪幾班 ---------- */

  /*
   * board   timetable.json 裡的一張看板
   * now     Date（預設現在）
   * opts.holidays  國定假日表
   * opts.target    要到的站（例如 "R28" 淡水）。給了的話，開不到那裡的車
   *                （只到北投的區間車）會標 short: true，而且不會被當成「下一班」或「末班」
   * opts.count     列出幾班
   *
   * 回傳：
   *   code       今天用哪張表（Mo..Su / PH）
   *   holiday    假日名稱（不是假日就是 null）
   *   upcoming   接下來的 count 班，每班 {t, time, dest, short, wait}，wait 是還要等幾秒
   *   next       下一班開得到目的地的車（沒有就 null）
   *   last       今天開得到目的地的末班車，已經開走也照樣回傳，給畫面判斷
   *   tomorrow   今天的車都走了的時候才有：{code, holiday, first}
   */
  function plan(board, now, opts) {
    opts = opts || {};
    const count = opts.count || 6;
    const target = opts.target || null;
    const holidays = opts.holidays || {};

    const moment = serviceMoment(taipeiParts(now));
    const code = dayCode(moment.day, holidays);
    const service = serviceFor(board, code);
    const trains = service ? service.trains : [];

    const reaches = function (tr) { return !target || tr.dest === target; };
    const decorate = function (tr, offsetSec) {
      return {
        t: tr.t,
        time: displayTime(tr.t),
        dest: tr.dest,
        short: !reaches(tr),
        wait: clockToSec(tr.t) + offsetSec - moment.sec,
      };
    };

    // 「剛好這一分鐘發車」的那班還算在內：時刻表只到分鐘，車可能還在月台上
    const nowMinuteStart = moment.sec - (moment.sec % 60);
    const left = trains.filter(function (tr) { return clockToSec(tr.t) >= nowMinuteStart; });

    const upcoming = left.slice(0, count).map(function (tr) { return decorate(tr, 0); });
    const nextRaw = left.find(reaches);
    const reachable = trains.filter(reaches);
    const lastRaw = reachable[reachable.length - 1];

    const result = {
      date: moment.date,
      code: code,
      holiday: holidays[moment.date] || null,
      upcoming: upcoming,
      next: nextRaw ? decorate(nextRaw, 0) : null,
      last: lastRaw ? decorate(lastRaw, 0) : null,
      tomorrow: null,
    };

    if (!nextRaw) {
      const d = moment.day;
      const nextDay = shiftDate(d.y, d.m, d.d, 1);
      const nextCode = dayCode(nextDay, holidays);
      const nextService = serviceFor(board, nextCode);
      const firstRaw = nextService ? nextService.trains.find(reaches) : null;
      result.tomorrow = {
        date: isoDate(nextDay),
        code: nextCode,
        holiday: holidays[isoDate(nextDay)] || null,
        // 隔天的車要多等一整天的秒數
        first: firstRaw ? decorate(firstRaw, 86400) : null,
      };
    }

    return result;
  }

  return {
    taipeiParts: taipeiParts,
    serviceMoment: serviceMoment,
    dayCode: dayCode,
    serviceFor: serviceFor,
    displayTime: displayTime,
    plan: plan,
  };
})();

if (typeof window !== "undefined") window.Schedule = Schedule;
