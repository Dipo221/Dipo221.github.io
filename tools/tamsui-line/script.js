/*
 * 讀 timetable.json 和 holidays.json，算出下一班，畫出來。
 * 該看哪張表、哪班算下一班的邏輯全部在 schedule.js，這支只負責畫面。
 */

(function () {
  "use strict";

  const REFRESH_MS = 5 * 1000; // 倒數只顯示到分鐘，5 秒重畫一次就跟得上
  const URGENT_LAST_SEC = 60 * 60; // 末班車剩一小時內才特別提醒
  const LIST_COUNT = 8;
  const STORE_KEY = "tamsui-line:board"; // 記住上次看哪一站

  /*
   * 三張看板。target 只有回淡水那張有：從台北車站往北的車有四成只開到北投，
   * 給了 target，那些車會被標出來，而且不會被當成「下一班」或「末班」。
   */
  const BOARDS = [
    { id: "tamsui", label: "淡水", toward: "往台北" },
    { id: "hongshulin", label: "紅樹林", toward: "往台北" },
    { id: "taipei-main", label: "台北車站", toward: "往淡水", target: "R28" },
  ];

  const DOW_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

  const el = {
    service: document.getElementById("service"),
    stations: document.getElementById("stations"),
    next: document.getElementById("next"),
    last: document.getElementById("last"),
    later: document.getElementById("later"),
    list: document.getElementById("list"),
    source: document.getElementById("source"),
  };

  let timetable = null;
  let holidays = {};
  let current = loadChoice();

  /* ---------- 小工具 ---------- */

  function loadChoice() {
    try {
      const saved = localStorage.getItem(STORE_KEY);
      if (BOARDS.some(function (b) { return b.id === saved; })) return saved;
    } catch (e) {
      // 無痕模式或擋了 storage：當作沒選過
    }
    return BOARDS[0].id;
  }

  function saveChoice(id) {
    try {
      localStorage.setItem(STORE_KEY, id);
    } catch (e) {
      // 存不了就算了，下次回到預設那站
    }
  }

  function h(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // 秒數 -> 「6 分」「1 小時 5 分」。無條件捨去：說「還有 6 分」而實際只剩 5 分半，會害人趕不上
  function humanizeWait(sec) {
    const min = Math.floor(sec / 60);
    if (min < 60) return min + " 分";
    const hr = Math.floor(min / 60);
    const rest = min % 60;
    return rest ? hr + " 小時 " + rest + " 分" : hr + " 小時";
  }

  function destName(id) {
    return (timetable.destinations && timetable.destinations[id]) || id;
  }

  // 今天用的是哪張表，給 tagline 用
  function serviceLabel(code, holiday) {
    if (code === "PH") return (holiday || "國定假日") + " · 假日時刻表";
    if (code === "Sa") return "週六時刻表";
    if (code === "Su") return "週日時刻表";
    return "平日時刻表";
  }

  /* ---------- 畫面 ---------- */

  function renderStations() {
    el.stations.replaceChildren();
    BOARDS.forEach(function (b) {
      const btn = h("button", "station", b.label);
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(b.id === current));
      btn.addEventListener("click", function () {
        if (current === b.id) return;
        current = b.id;
        saveChoice(b.id);
        renderStations();
        render();
      });
      el.stations.appendChild(btn);
    });
  }

  function renderNext(cfg, p) {
    el.next.replaceChildren();
    el.next.hidden = false;

    // 今天的車都走了：換成明天首班
    if (!p.next) {
      el.next.classList.add("is-over");
      el.next.appendChild(h("p", "next-label", "今天的車都開走了"));
      const first = p.tomorrow && p.tomorrow.first;
      if (!first) {
        el.next.appendChild(h("p", "next-meta", "查不到明天的班表"));
        return;
      }
      const big = h("p", "next-wait");
      big.appendChild(h("span", "next-num", first.time));
      el.next.appendChild(big);
      // 凌晨 00:40 看的話，首班是「今天」早上，不是明天；用台北的日曆日判斷
      const t = Schedule.taipeiParts(new Date());
      const today = t.y + "-" + String(t.m).padStart(2, "0") + "-" + String(t.d).padStart(2, "0");
      const when = p.tomorrow.date === today ? "今天首班" : "明天首班";
      el.next.appendChild(h("p", "next-meta",
        when + " · " + serviceLabel(p.tomorrow.code, p.tomorrow.holiday) + " · 還要 " + humanizeWait(first.wait)));
      return;
    }

    el.next.classList.remove("is-over");
    const n = p.next;
    el.next.appendChild(h("p", "next-label", "下一班 · " + cfg.toward));

    const big = h("p", "next-wait");
    if (n.wait < 60) {
      big.appendChild(h("span", "next-num is-now", "即將發車"));
    } else {
      const parts = humanizeWait(n.wait).split(" ");
      // 「1 小時 5 分」拆成數字和單位，數字放大、單位縮小
      for (let i = 0; i < parts.length; i += 2) {
        big.appendChild(h("span", "next-num", parts[i]));
        big.appendChild(h("span", "next-unit", parts[i + 1]));
      }
    }
    el.next.appendChild(big);

    el.next.appendChild(h("p", "next-meta", n.time + " 發車 · 終點 " + destName(n.dest)));

    // 回淡水時，最先進站的那班只到北投的話要提醒一句：月台上第一班車不能直接上
    const first = p.upcoming[0];
    if (cfg.target && first && first.short) {
      el.next.appendChild(h("p", "next-warn",
        "先進站的 " + first.time + " 只到" + destName(first.dest) + "，不要上錯"));
    }
  }

  function renderLast(cfg, p) {
    const last = p.last;
    el.last.classList.remove("is-urgent");
    if (!last || !p.next) {
      el.last.hidden = true;
      return;
    }
    el.last.hidden = false;
    const to = cfg.target ? "（往" + destName(cfg.target) + "）" : "";
    if (p.next.t === last.t) {
      el.last.textContent = "這是今天的末班車" + to;
      el.last.classList.add("is-urgent");
    } else if (last.wait <= URGENT_LAST_SEC) {
      el.last.textContent = "末班 " + last.time + to + "，還有 " + humanizeWait(last.wait);
      el.last.classList.add("is-urgent");
    } else {
      el.last.textContent = "末班 " + last.time + to;
    }
  }

  function renderList(cfg, p) {
    el.list.replaceChildren();
    /*
     * 照發車順序全部列，上面大字那班在這裡加強調。
     * 不把它從列表拿掉：回淡水時它前面常常夾著一班北投車，
     * 拿掉的話列表會從比大字還早的時間開始，看起來像排錯。
     */
    const rows = p.upcoming;
    el.later.hidden = rows.length === 0;
    rows.forEach(function (x) {
      const isNext = p.next && x.t === p.next.t && x.dest === p.next.dest;
      const li = h("li", "dep" + (x.short ? " is-short" : "") + (isNext ? " is-next" : ""));
      li.appendChild(h("span", "dep-time", x.time));
      if (x.short) {
        li.appendChild(h("span", "dep-dest badge", "只到" + destName(x.dest)));
      } else {
        li.appendChild(h("span", "dep-dest", destName(x.dest)));
      }
      li.appendChild(h("span", "dep-wait", x.wait < 60 ? "即將發車" : humanizeWait(x.wait)));
      el.list.appendChild(li);
    });
  }

  function render() {
    if (!timetable) return;
    const cfg = BOARDS.find(function (b) { return b.id === current; });
    const board = timetable.boards[cfg.id];
    const now = new Date();
    const p = Schedule.plan(board, now, { holidays: holidays, target: cfg.target, count: LIST_COUNT });

    const t = Schedule.taipeiParts(now);
    const pad = function (v) { return String(v).padStart(2, "0"); };
    // 星期用台北的日曆日。凌晨一點會顯示「週五 01:00 · 平日時刻表」，
    // 其實用的是週四那張的尾巴，但對看的人來說兩者沒有差別，不另外解釋
    const dow = new Date(Date.UTC(t.y, t.m - 1, t.d)).getUTCDay();
    el.service.textContent = "週" + DOW_LABELS[dow] + " " + pad(t.h) + ":" + pad(t.mi) + " · " +
      serviceLabel(p.code, p.holiday);

    renderNext(cfg, p);
    renderLast(cfg, p);
    renderList(cfg, p);
  }

  function fail(msg) {
    el.service.textContent = msg;
    el.next.hidden = true;
    el.last.hidden = true;
    el.later.hidden = true;
  }

  /* ---------- 啟動 ---------- */

  renderStations();

  Promise.all([
    fetch("timetable.json").then(function (r) {
      if (!r.ok) throw new Error("timetable " + r.status);
      return r.json();
    }),
    // 假日清單拿不到不致命：只是國定假日那幾天會用錯表，其他天都對
    fetch("holidays.json").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
  ])
    .then(function (res) {
      timetable = res[0];
      holidays = (res[1] && res[1].dates) || {};
      if (timetable.srcUpdated) {
        el.source.textContent = "時刻表來自交通部 TDX（臺北捷運），班表版本 " +
          timetable.srcUpdated.slice(0, 10) + "，每週自動檢查。實際發車以站內公告為準。";
      }
      render();
      setInterval(render, REFRESH_MS);
      // 手機切回這個分頁時馬上重算，不要等下一個 5 秒
      document.addEventListener("visibilitychange", function () {
        if (!document.hidden) render();
      });
    })
    .catch(function () {
      fail("時刻表載入失敗，重新整理看看");
    });
})();
