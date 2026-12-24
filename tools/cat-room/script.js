/*
 * 接線：DOM、rAF 迴圈、輸入。
 *
 * 邏輯都在 world.js / cat.js / save.js / sprites.js，那四支不碰 DOM 所以測得到。
 * 這支只負責把它們接到畫面上，盡量不要在這裡放規則。
 */
(function () {
  "use strict";

  const room = document.getElementById("room");
  const catEl = document.getElementById("cat");
  const spriteEl = document.getElementById("cat-sprite");
  const bowlEl = document.getElementById("bowl");
  const noteEl = document.getElementById("note");
  // 主人才看得到的計數，住在漢堡選單抽屜的底部（待辦第 11 項）。
  // 2026-09-10 以前它是房間下面那行 #meta，那一區連同頁尾一起刪掉了。
  const statsEl = document.getElementById("menu-stats");
  /*
   * 減少動態現在**只有一顆**，在選單抽屜裡。
   * 以前有兩顆（頁尾那顆給桌機、選單這顆給手機），因為當時桌機沒有漢堡
   * 選單、打不開抽屜。2026-09-08 桌機補上角落牌子之後那個前提沒了，
   * 2026-09-10 頁尾整塊刪掉，這裡跟著收成一顆。
   */
  const motionBtnMenu = document.getElementById("motion-menu-item");
  // 窗外的天氣：雨絲／霧那一層（待辦第 6 項）。壓暗的那一層純靠 CSS，
  // 不用抓——它只跟著 data-wx 改不透明度，沒有東西要用 JS 推
  const weatherEl = document.querySelector(".room-weather");

  const MOTION_KEY = "cat-room:motion";

  /* ---------------------------------------------------------------- */
  /* 動態偏好                                                          */

  /*
   * 這是一個整個賣點就是待機動畫的遊戲，碰到 prefers-reduced-motion
   * 不能就這樣端出一隻不會動的貓。
   *
   * 拆開來看：會引起前庭不適的是「位移」——貓在房間裡走來走去。
   * 呼吸和眨眼是低振幅的原地變化，不是那個問題，而且療癒感正好來自這些。
   * 所以 reduced 模式停掉走動、保留呼吸。
   *
   * 另外給一顆按鈕可以覆寫：為了捲動而全域開 reduce 的人，
   * 未必不想看貓走路。預設尊重系統，但選擇權留給使用者。
   */
  const motionMedia = window.matchMedia("(prefers-reduced-motion: reduce)");

  function savedMotion() {
    try {
      const v = localStorage.getItem(MOTION_KEY);
      return v === "full" || v === "reduced" ? v : null;
    } catch (err) {
      return null;
    }
  }

  let motion = savedMotion() || (motionMedia.matches ? "reduced" : "full");

  /*
   * 這顆按鈕只在有意義的時候才出現，兩種情況：
   *
   *   1. 系統開了減少動畫 —— 需要一個把動態要回來的入口
   *   2. 目前正處於減少動態 —— 一定要留一條路回去
   *
   * 第 2 條不是多寫的。少了它會有這條死路：系統開著減少動畫時把貓調成不動、
   * 之後又去把系統設定關掉 —— 這時 saved 是 "reduced"、系統說不用減少，
   * 按鈕消失，貓就永遠卡在不會走動的狀態，而且沒有任何地方可以改回來。
   *
   * 兩條都不成立的話（大多數人就是這樣），這顆按鈕唯一的作用是把使用者
   * 特地來看的東西關掉，沒必要一直佔著版面。
   */
  /*
   * 顯示過就留著，不要再收回去。
   *
   * 不latch 的話會有這個畫面：使用者按下「開啟動態」，動態恢復了，
   * 但條件同時不成立，按鈕就在他手指底下消失——而且他想反悔也沒得按。
   * 控制項可以晚點出現，不該在被使用的當下蒸發。
   */
  let motionControlLatched = false;

  function applyMotion() {
    document.body.setAttribute("data-motion", motion);

    if (motionMedia.matches || motion === "reduced") motionControlLatched = true;

    const goingFull = motion === "reduced";
    const label = goingFull ? "開啟動態" : "減少動態";
    const pressed = motion === "reduced" ? "true" : "false";
    if (motionBtnMenu) {
      motionBtnMenu.hidden = !motionControlLatched;
      motionBtnMenu.textContent = label;
      motionBtnMenu.setAttribute("aria-pressed", pressed);
    }
  }

  function toggleMotion() {
    motion = motion === "reduced" ? "full" : "reduced";
    try {
      localStorage.setItem(MOTION_KEY, motion);
    } catch (err) {
      // 存不起來就只影響這次瀏覽
    }
    applyMotion();
  }

  applyMotion();
  if (motionBtnMenu) motionBtnMenu.addEventListener("click", toggleMotion);
  motionMedia.addEventListener("change", function (e) {
    // 沒自己選過就跟著系統跑。選過的話狀態不動，但按鈕該不該出現要重算
    if (!savedMotion()) motion = e.matches ? "reduced" : "full";
    applyMotion();
  });

  /* ---------------------------------------------------------------- */
  /* 主人模式                                                          */

  const OWNER_KEY = "cat-room:owner";

  /*
   * 網址帶 #me 就記住這台裝置是主人，之後直接進來也認得。
   * 照 open-now/editor.js 的 #edit，但改用 localStorage 而不是 sessionStorage——
   * 那邊要的是單次分頁的編輯權限，這邊要的是「我這台電腦」。
   *
   * **這不是安全機制，也不需要是。**
   * bond 和禮物本來就存在每個人自己的瀏覽器裡，陌生人就算翻原始碼
   * 找到 #me 解鎖，看到的也只是他自己的一排 0，沒有任何屬於明陽的東西會外流。
   * 它單純是一個顯示開關。
   */
  function readOwner() {
    try {
      if (location.hash === "#me") {
        localStorage.setItem(OWNER_KEY, "1");
        return true;
      }
      return localStorage.getItem(OWNER_KEY) === "1";
    } catch (err) {
      // storage 被擋掉的話至少讓這次的 #me 有效
      return location.hash === "#me";
    }
  }

  const isOwner = readOwner();
  document.body.setAttribute("data-role", isOwner ? "owner" : "guest");

  /* ---------------------------------------------------------------- */
  /* 存檔與回訪                                                        */

  const now = Date.now();
  const loaded = Save.load(now);
  const state = loaded.state;
  const catName = World.catName(state);

  const scene = World.returnScene(
    now - state.lastSeen,
    World.seedFrom(state.lastSeen),
    { name: catName, owner: isOwner }
  );

  // 先用舊的 lastSeen 算完場景，才可以把它更新成現在
  state.lastSeen = now;
  state.totalVisits += 1;
  state.cat.bond += scene.bondDelta;
  if (scene.gift) state.gifts.push({ id: scene.gift.id, at: now });
  Save.save(state);

  /*
   * Disi 自己出門了嗎（待辦第 8 項）。這件事跟關係層無關——
   * 房間是空的就是空的，主人跟訪客看到的是同一件事。
   * 所以它擋在 scene.message 前面：迎上來的問候句配一間空房間會很矛盾。
   */
  const startedAway = World.isAway(new Date());

  /*
   * 待辦第 7 項：桌機的提示浮在畫面下方，顯示幾秒就淡掉。
   *
   * **只有桌機會淡掉，但這裡不判斷寬度。** 手機的提示住在上面那條介面條
   * 裡，有自己保留好的兩行高度，不遮任何東西，常駐就常駐（明陽
   * 2026-09-10 明講只要處理電腦版）。桌機不一樣：它現在浮在房間**上面**，
   * 不淡掉就變成一塊永遠釘在那裡的牌子。
   *
   * 兩邊的差別**整個交給 CSS**：計時器兩邊都跑、`.is-faded` 兩邊都加，
   * 但 `.hud-note.is-faded { opacity: 0 }` 只寫在 `@media (min-width: 900px)`
   * 裡面，所以手機加了也沒有任何效果。
   *
   * 這裡本來是用 matchMedia 判斷「現在是不是桌機」，再配一個 change 監聽
   * 去處理「桌機淡掉之後把視窗縮回手機」——不然介面條裡那格會保留著兩行
   * 高度卻永遠是空的。**那個寫法整個拿掉了**：斷點寫在 CSS 裡的話，
   * 拉視窗這件事本來就會自己重算，不需要 JS 知道寬度、也不需要監聽器。
   * 少一條路徑，也少一件只有真的去拉視窗才驗得到的事。
   *
   * 淡掉的時候**只加 class、不清 textContent**。#note 是全頁唯一
   * aria-live="polite" 的節點，把字清掉會讓螢幕閱讀器再播報一次；
   * 留著字只改 opacity，視覺上消失、輔助技術那邊沒有任何新事件。
   *
   * `.is-faded`（時間到了）跟 `.is-empty`（根本沒有字）是兩個 class，
   * 不能共用一個：`.is-empty` 在手機上也要真的把那格藏起來，
   * 共用的話手機的提示會在 6 秒後跟著消失。
   *
   * 6 秒是照最長的句子挑的：22px 的中文一行約 15 個字、留了兩行，
   * 30 個字用一般的中文閱讀速度大約 5 秒，加一點反應時間。
   */
  const NOTE_HOLD_MS = 6000;
  let noteTimer = 0;

  function showNote(text) {
    if (!noteEl) return;
    // 上一句還在倒數就被下一句蓋掉時，舊的計時器會把新的這句一起淡掉
    clearTimeout(noteTimer);
    noteEl.textContent = text || "";
    noteEl.classList.toggle("is-empty", !text);
    noteEl.classList.remove("is-faded");
    if (!text) return;
    noteTimer = setTimeout(function () {
      noteEl.classList.add("is-faded");
    }, NOTE_HOLD_MS);
  }

  /*
   * 訪客沒有領養誰，不能跟他說「有一隻貓走進來決定住下」。
   * 開場白對他來說是介紹，不是宣告。
   */
  if (startedAway) {
    showNote(World.awayNote(new Date(), catName));
  } else if (loaded.isNew) {
    showNote(
      isOwner
        ? "有一隻貓自己走了進來，決定住下。"
        : "這是 " + catName + "。牠住在明陽的房間裡。"
    );
  } else if (scene.message) {
    showNote(scene.message);
  }
  // 訪客且沒有訊息時先留白，等開場狀態決定好再補一句「牠在幹嘛」（見 openingNote）

  // 訪客看的是牠此刻在做什麼——那正是他進來想看的東西
  const DOING = {
    sleep: "正在睡覺",
    groom: "正在理毛",
    walk: "在房間裡走來走去",
    play: "玩得正起勁",
    sit: "坐在地上",
    idle: "在發呆",
    approach: "正朝你走過來",
    eat: "在吃東西"
  };

  function describeDoing() {
    return catName + " " + (DOING[cat.state] || DOING.idle) + "。";
  }

  /* ---------------------------------------------------------------- */
  /* 被摸過幾次（共用計數）                                            */

  /*
   * 跟 uiia-cat 同一個服務、同一個 namespace，key 另開一個。
   * 只能加不能減，跟這個用途完美契合。
   *
   * 這是**匿名的總量計數**，跟一般的瀏覽人次計數器同一種東西：
   * 沒有 ID、沒有 IP、沒有任何可以指認個人的資料，端點本來就是公開的。
   *
   * 訪客摸摸照樣送 /hit（所以記得到），但畫面上不顯示任何數字，
   * 所以他不會意識到自己被記錄。/get 只有主人模式才打——訪客不顯示，抓了也沒用。
   *
   * **硬規則：這是 cat-room 唯一的對外連線，它掛掉不能影響遊戲。**
   * 抓不到就不顯示那一段，貓照常跑，整頁離線也要能玩。
   */
  const COUNTER_URL = "https://abacus.jasoncameron.dev";
  const COUNTER_NS = "dipo221-github-io";

  /*
   * 打計數器的兩個動作抽成共用的小函式，因為 2026-09-10 起有**兩把 key**
   * 在用（今天那把、累計那把），而它們對「服務掛掉」的處理必須一模一樣。
   * 抄成兩份的話下一次改（換服務、加逾時、改錯誤處理）就會只改到一半——
   * 跟 lampSwitch() 收成一顆是同一個理由。
   *
   * 兩支都不會 reject：連不上就回 null，由呼叫端決定不顯示。
   * 上面那條硬規則（它掛掉不能影響遊戲）就是靠這兩個 catch 撐住的。
   */
  function hitCounter(key) {
    return fetch(COUNTER_URL + "/hit/" + COUNTER_NS + "/" + key)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
  }

  function getCounter(key) {
    return fetch(COUNTER_URL + "/get/" + COUNTER_NS + "/" + key)
      /*
       * 還沒有人摸過的那把 key 是不存在的，/get 會回 404。
       * 非 2xx 一律當成 0——那不是錯誤，就是「還沒被摸過」。
       * 真的連不上才會落到 catch，那時候回 null 跟 0 是兩件事：
       * 0 要顯示「今天還沒被摸過」，null 是整段都不顯示。
       */
      .then((res) => (res.ok ? res.json() : { value: 0 }))
      .catch(() => null);
  }

  /*
   * 每天一把 key。
   *
   * Abacus 的計數器只能加、不能歸零，所以「今天被摸過幾次」不是靠重置做的——
   * 過了台北的午夜就換一把 key，新的那把自然從 0 開始，舊的留在那裡不管它。
   *
   * 還沒有人摸過的那把 key 是不存在的，/get 會回 404。
   * 底下把非 2xx 一律當成 0，所以那不是錯誤，就是「今天還沒被摸過」。
   */
  function petsKey() {
    /*
     * 前綴用 touch 而不是 pets，是為了跟開發時測出來的髒資料切開——
     * Abacus 不能減也不能刪，cat-room-pets-* 那幾把被驗證用的點擊灌過，
     * 沿用的話上線第一天會看到不是真的數字。
     */
    return "cat-room-touch-" + World.taipeiDate();
  }

  const pets = { confirmed: null, pending: 0, day: null };

  /*
   * 累計那把 key（待辦第 11 項）。**不換日、不重置**，
   * 跟今天那把是兩把各自獨立的計數器，摸一下兩把都加。
   *
   * 為什麼不是把每天那幾把加起來：Abacus 沒有「列出所有 key」的介面，
   * 要加就得從 Disi 搬進來那天開始、一天打一次 /get，住越久打越多次。
   * 一個顯示用的數字不值得那樣用人家的免費服務。
   *
   * **代價先講：這把 key 從今天才存在，所以它一開始是 0，
   * 追不回前面那些天真的被摸過幾次。** 待辦第 11 項權衡過——舊的
   * cat-room-pets-* 裡混了開發時驗證點出來的 7 次，而 Abacus 不能減
   * 也不能刪，沿用等於把測試點擊算進「有人來看過牠」。那個數字的意義
   * 比它的長度重要，所以寧可從 0 開始。看到數字很小不是壞了。
   */
  const TOTAL_KEY = "cat-room-total";
  const total = { confirmed: null, pending: 0 };

  /*
   * 收下一個回來的數字。**兩把 key 共用**，所以要把計數器傳進來，
   * 不能像以前那樣直接寫死 pets——寫死的話累計那把會安靜地更新到
   * 今天那把身上，畫面看起來只是數字怪怪的，不會有任何錯誤。
   */
  function acceptCount(counter, value) {
    if (typeof value !== "number") return;
    /*
     * 只增不減，才不會被亂序回來的回應往回拉。
     * 換日時一定要先把 confirmed 清成 null（見 syncPetsDay）——
     * 否則數字從昨天的 7 掉到今天的 0，會被這個 Math.max 擋住，
     * 畫面就一直停在 7。累計那把不會遇到這件事，它從來不歸零。
     */
    counter.confirmed = counter.confirmed === null ? value : Math.max(counter.confirmed, value);
  }

  function loadCount() {
    if (!isOwner) return;
    const key = pets.day;
    getCounter(key).then((data) => {
      if (!data) return; // 服務掛了就是不顯示那一段，其他照舊
      if (pets.day !== key) return; // 等回應的期間換日了，這筆是昨天的
      acceptCount(pets, data.value);
      renderStats();
    });
  }

  /*
   * 累計只在開頁時抓一次。它不換日，也沒有別的東西會讓它需要重抓——
   * 自己摸出來的增量在 countPet() 裡就地加上去了。
   */
  function loadTotal() {
    if (!isOwner) return;
    getCounter(TOTAL_KEY).then((data) => {
      if (!data) return;
      acceptCount(total, data.value);
      renderStats();
    });
  }

  /*
   * 換日。每分鐘跟著 syncLight 檢查一次，
   * 所以分頁掛整晚跨過台北午夜時，數字會自己歸零重算。
   */
  function syncPetsDay() {
    const key = petsKey();
    if (pets.day === key) return;

    pets.day = key;
    pets.confirmed = null;
    pets.pending = 0;
    loadCount();
    renderStats();
  }

  // 摸摸會被連點，一秒內只算一次，免得誤觸把數字灌上去
  let lastHitAt = 0;

  function countPet() {
    const t = Date.now();
    if (t - lastHitAt < 1000) return;
    lastHitAt = t;

    syncPetsDay(); // 剛好在午夜按下去的話，先換到今天那把
    const key = pets.day;

    /*
     * 兩把 key 各送一次 /hit。**分開兩條 promise 不是合成一條**：
     * 累計那把不吃換日的判斷（它永遠不換），今天那把要。綁在一起的話
     * 剛好在午夜摸的那一下，累計會被今天那把的 early return 一起跳掉，
     * 少記一次而且完全看不出來。
     */
    pets.pending += 1;
    total.pending += 1;
    renderStats();

    hitCounter(key)
      // 這一下沒記到就算了（hitCounter 已經吞掉錯誤），不要打斷使用者
      .then((data) => {
        if (data && pets.day === key) acceptCount(pets, data.value);
      })
      .finally(() => {
        if (pets.day !== key) return; // 換日了，pending 已經被歸零，不要再減
        pets.pending = Math.max(0, pets.pending - 1);
        renderStats();
      });

    hitCounter(TOTAL_KEY)
      .then((data) => {
        if (data) acceptCount(total, data.value);
      })
      .finally(() => {
        total.pending = Math.max(0, total.pending - 1);
        renderStats();
      });
  }

  /* ---------------------------------------------------------------- */

  /*
   * 小標＝牠住多久了。
   *
   * 這句講的是 Disi，不是你跟牠的關係，所以算自固定日期而不是存檔——
   * 所有人看到同一個數字，而且清掉 localStorage 牠也不會突然變回剛搬來。
   *
   * 不重複寫名字：左邊那塊木牌就是「Disi」，再寫一次會變成
   * 「Disi ／ Disi 已經在這邊生活了…」。主詞由標題提供就夠了。
   *
   * **句子縮短過**（2026-09-03）。原本是「已經在這邊生活了 N 天」，
   * 那時候它自己佔一整行；現在它跟木牌擠在介面條的同一列，
   * 而 22px 的點陣中文一個字就是 22px 寬，那句會把木牌擠出畫面。
   * 這不是文案偏好，是**版面的硬限制**——見 style.css 的 .hud-days。
   */
  function renderTagline() {
    const el = document.getElementById("tagline");
    if (!el) return;
    const days = World.daysHere(Date.now());
    el.textContent = days < 1 ? "剛搬來" : "住了 " + days + " 天";
  }

  /*
   * 抽屜底部那兩行（待辦第 11 項）。以前是房間下面那行 #meta。
   *
   * **「收到 N 件禮物」那半刪掉了**，不是搬走。紙箱面板本來就把禮物
   * 一件一件列出來，數量在那裡看得到，再寫一個總數是同一件事講兩次。
   *
   * 今天跟累計講的不是同一件事，所以並排而不是二選一：今天的數字是
   * 「牠今天過得怎樣」，累計是「牠住了這麼久，有這麼多人來看過牠」。
   */
  function renderStats() {
    if (!statsEl) return;

    /*
     * 主人限定。訪客照樣送 /hit（所以記得到），但畫面上不顯示任何數字——
     * 這是匿名的總量計數，不是給訪客看的成績單。
     */
    const lines = [];
    if (isOwner) {
      if (pets.confirmed !== null) {
        const n = pets.confirmed + pets.pending;
        // 0 次講「今天還沒被摸過」，不要寫成「今天被摸過 0 次」那麼像報表
        lines.push(n === 0 ? "今天還沒被摸過" : "今天被摸過 " + n.toLocaleString() + " 次");
      }
      if (total.confirmed !== null) {
        const n = total.confirmed + total.pending;
        // 累計是 0 就整行不出現。「總共 0 次」只是把「還沒被摸過」再講一次
        if (n > 0) lines.push("總共 " + n.toLocaleString() + " 次");
      }
    }

    // \n 交給 CSS 的 white-space: pre-line 斷行，見 .panel-body .menu-stats
    statsEl.textContent = lines.join("\n");
    // 訪客這塊是空的。留著會多出一條上緣的分隔線，直接收掉
    statsEl.hidden = lines.length === 0;
  }

  /*
   * 同一種禮物收到很多次就併成一行加數量，不要列出十片一模一樣的葉子。
   * 這排是這個遊戲唯一看得見的累積——沒有分數、沒有等級、沒有進度條。
   */
  function renderGifts() {
    const giftsEl = document.getElementById("gifts");
    const emptyEl = document.getElementById("gift-empty");
    if (!giftsEl || !emptyEl) return;

    giftsEl.textContent = "";

    /*
     * 禮物是關係層的東西，訪客沒有。**但箱子照樣打得開**——
     * 一個點得下去卻什麼都不講的東西比一個打不開的箱子更糟。
     * 講的話也不要寫成「你還沒有」，那是在暗示他該去拿。
     */
    if (!isOwner) {
      emptyEl.textContent = "這是 " + catName + " 自己收起來的東西。";
      emptyEl.hidden = false;
      return;
    }

    const counts = {};
    const order = [];
    for (let i = 0; i < state.gifts.length; i++) {
      const id = state.gifts[i].id;
      if (counts[id] === undefined) {
        counts[id] = 0;
        order.push(id);
      }
      counts[id] += 1;
    }

    /*
     * 空的箱子就是一個普通的箱子。**不可以寫成「0 件」、不可以留空格子、
     * 不可以放問號**——那些都是在說「你少了東西」，而少了東西的解法是
     * 常常來，那就是出席獎勵換了個樣子（見 TODO 最前面那一關）。
     */
    emptyEl.textContent = order.length ? "" : "還沒有東西。";
    emptyEl.hidden = order.length > 0;

    for (let i = 0; i < order.length; i++) {
      const li = document.createElement("li");
      li.className = "gift";
      // 圖示是 CSS 照這個屬性取的（art/gifts.png 那條帶子的第幾格）。
      // **不是照索引**，理由寫在 style.css 的 .gift::before
      li.setAttribute("data-gift", order[i]);
      li.textContent = World.giftLabel(order[i]) + (counts[order[i]] > 1 ? " ×" + counts[order[i]] : "");
      giftsEl.appendChild(li);
    }
  }

  function renderProgress() {
    renderTagline();
    renderStats();
    renderGifts();
  }

  renderProgress();
  syncPetsDay(); // 決定今天那把 key，順便把數字抓回來
  loadTotal(); // 累計那把不換日，開頁抓一次就夠

  /* ---------------------------------------------------------------- */
  /* 房間光線                                                          */

  /*
   * 房間跟著真實時間走，兩個主題下都是。
   *
   * 站台的深／淺主題管的是頁面外框，房間內部是遊戲自己的世界——
   * 房間是一扇看出去的窗，照片裡是夜景不會因為你切成淺色就變白天。
   * 所以這裡不讀 data-theme，只讀時鐘。
   */
  function syncLight() {
    room.setAttribute("data-tod", World.timeOfDay(new Date()));
    // 分頁掛整晚的話，這兩個都要跟著在台北的午夜換過去
    renderTagline();
    syncPetsDay();
    syncAway();
  }

  /*
   * 出門狀態的轉換（待辦第 8 項）。分頁掛在副螢幕上的時候，
   * 出門和回來都要能在使用者眼前發生，不能只在重新整理時才更新。
   *
   * `wasAway` 起始值就是 `startedAway`，所以第一次呼叫一定是「沒有變化」
   * 直接返回——這很重要：這支第一次執行是在 `catEl` / `enter` 定義**之前**
   * （跟著 `syncLight()` 的立即呼叫一起跑），真的變化只會發生在之後
   * 每分鐘的 setInterval，那時候 `cat` 早就存在了。
   */
  let wasAway = startedAway;

  function syncAway() {
    const away = World.isAway(new Date());
    if (away === wasAway) return;
    wasAway = away;
    catEl.hidden = away;

    if (away) {
      showNote(World.awayNote(new Date(), catName));
    } else {
      // 回來了。順便讓下一次摸摸不要重講一次同一句話（見 pet() 的 toldMoodThisVisit）
      enter(World.energy(new Date()) < 0.3 ? "sleep" : "sit", performance.now());
      showNote(World.dailyMood(new Date(), catName));
      toldMoodThisVisit = true;
    }
  }

  syncLight();
  setInterval(syncLight, 60 * 1000);

  /* ---------------------------------------------------------------- */
  /* 貓                                                                */

  /*
   * 行為的亂數用「時間切片」當種子，不是 Math.random——
   * 同一個 3 分鐘切片裡進來的人，起手會看到 Disi 在做同一件事，
   * 這樣「大家看到的都是一樣的畫面」才算數。
   *
   * 進來之後兩邊的狀態機各自跑、抽到的長度不同就會慢慢分岔，
   * 所以這是**近似不是保證同步**。要逐格一致得在切片內重播狀態機，
   * 那個複雜度換來的差別很小，刻意不做。
   */
  const rand = World.rng(World.behaviourSlot(now));

  /*
   * 座標。兩個都是「佔房間寬／高的比例」，但指的位置不一樣：
   *
   *   x 是貓的**中心**   y 是貓的**腳**
   *
   * 這樣定是為了對得上磚格。碗在第 16 欄，牠的中心就是 16.5/20——
   * 直接算得出來，不用再加減半隻貓的寬度。腳同理：貓站在地板上，
   * 決定牠站在哪一列的是腳不是頭。art/room.py 的 CAT_AT 用同一套定義，
   * 所以校對圖上量到的位置跟這裡的數字是同一個東西。
   *
   * 舊版的 x 是**左緣**、y 根本不存在（CSS 寫死 bottom: 24%）。
   * 換過來的原因是房間變成滿版之後貓只佔一小格，
   * 左緣那套的「上限 0.78」之類的數字全部要重算，而且怎麼算都不好記。
   */

  /*
   * 貓能走到的前後界。
   *
   * 這兩個數字以前是**照著磚號表用眼睛量出來的**（0.62 / 0.96），
   * 房間一改就默默錯掉：不會報錯，只會變成貓的頭戳進牆裡。
   * 現在改成讀 room-data.js，那支是 art/pixel.py 從磚號表直接產的，
   * 所以資料只有一份。舊的兩個數字留在 fallback 裡當「room-data.js 沒載到」
   * 的保險——那時候貓還是會走，只是走在上一版房間的範圍裡。
   */
  const RD = window.RoomData || null;
  const FLOOR = {
    back: RD ? RD.floorTop : 0.62,
    front: RD ? RD.floorBottom : 0.96
  };

  /*
   * 擋得住貓的家具，跟不准停下來的地方（待辦第 4 項）。
   *
   * 兩份都是 art/pixel.py 拿真的貓逐格量出來的，這裡一個數字都不抄。
   * room-data.js 沒載到就是兩個空的——貓照樣走，只是回到「永遠畫在最前面」，
   * 也就是這一版之前的樣子。**沒有這一層的房間是可以玩的**，
   * 所以壞掉的時候要退回那裡，不是退回一個貓走不動的房間。
   */
  const OCCLUDERS = (RD && RD.occluders) ? Object.keys(RD.occluders) : [];
  const NO_STOP = (RD && RD.noStop) || [];

  /* ---------------------------------------------------------------- */
  /* 窗外的天氣（待辦第 6 項）                                          */

  /*
   * 窗外跟著淡水真實的天氣變。兩條規矩，跟接 Abacus 那次同一套：
   *
   * 1. **服務掛掉不能影響遊戲。** 抓不到就維持晴天，貓照常跑。
   *    整頁離線也要能玩，那本來就是這個東西的優點。
   * 2. **要快取。** 每次開頁都打一次 API 是浪費也不禮貌。
   *    存 localStorage 半小時，天氣本來就不會分鐘級地變。
   *
   * 純邏輯（組網址、翻代碼、判斷過期）全在 world.js，那支測得到。
   * 這裡只有 fetch、localStorage 跟碰 DOM 這三件測不到的事。
   *
   * **這一段排在 RD 後面是必要的，不是隨手放的**：快取命中的時候
   * syncWeather() 會同步呼叫 applyWeather()，而那支要讀 WX 的格數。
   * 搬到 RD 前面的話，開頁第一下就會踩到 const 的暫時死區。
   */
  const WEATHER_KEY = "cat-room:weather";
  const WX = (RD && RD.weather) || { frames: 1, ms: 100 };
  let lastRainFrame = -1;

  function cachedWeather() {
    try {
      const raw = localStorage.getItem(WEATHER_KEY);
      if (!raw) return null;
      const c = JSON.parse(raw);
      if (!c || typeof c.at !== "number" || typeof c.kind !== "string") return null;
      return World.weatherFresh(c.at, Date.now()) ? c.kind : null;
    } catch (err) {
      return null;
    }
  }

  function rememberWeather(kind) {
    try {
      localStorage.setItem(WEATHER_KEY, JSON.stringify({ kind: kind, at: Date.now() }));
    } catch (err) {
      // 存不進去就每次重抓，功能還在，只是沒省到那一次請求
    }
  }

  function applyWeather(kind) {
    /*
     * 晴天也要寫上去，不能像以前那樣把屬性拿掉——太陽那三層是靠
     * `[data-wx="clear"]` 選出來的（見 style.css 的 .room-sun）。
     *
     * **抓不到天氣的時候屬性照樣是空的**，那是刻意的：那時候我們不知道
     * 外面是晴是雨，掛一顆太陽上去是在騙人。空的 = 退回只看時間的房間。
     */
    room.setAttribute("data-wx", kind || "clear");

    /*
     * 雨是一條 WX.frames 格的橫圖帶，霧只有一張。
     * 圖帶要先把 background-size 撐成 N 倍寬，移 position 才是在換格。
     * 霧走 CSS 原本的 100% 100%，所以這裡把行內值清掉就好。
     */
    const strip = kind === "rain" || kind === "storm";
    if (weatherEl) {
      weatherEl.style.backgroundSize = strip ? (WX.frames * 100) + "% 100%" : "";
      lastRainFrame = -1;
    }
  }

  /*
   * `?wx=storm` 之類的網址參數，強制指定天氣。
   *
   * **這是檢查用的開關，不是給訪客的功能**，但它是必要的：五種天氣裡
   * 有四種平常根本看不到——淡水大部分時候是晴天，不加這個的話以後每次
   * 動到這一層都要等真的下雨才驗得了。
   *
   * 兩條規矩：
   *
   * 1. **不寫進快取。** 強制的值進了快取，接下來半小時的正常造訪都會
   *    看到假天氣，而且清不掉（除非手動刪 localStorage）。
   * 2. **不認得的值就當沒寫。** `?wx=香蕉` 要退回真的天氣，
   *    不是退回一扇壞掉的窗。名單直接取 world.js 的那份，不另外抄一份。
   */
  function forcedWeather() {
    let want = null;
    try {
      want = new URLSearchParams(location.search).get("wx");
    } catch (err) {
      return null;
    }
    return want && World.WMO[want] ? want : null;
  }

  function syncWeather() {
    const forced = forcedWeather();
    if (forced) {
      applyWeather(forced);
      return;
    }

    const hit = cachedWeather();
    if (hit) {
      applyWeather(hit);
      return;
    }
    fetch(World.weatherUrl())
      .then(function (r) {
        if (!r.ok) throw new Error("weather " + r.status);
        return r.json();
      })
      .then(function (data) {
        const code = data && data.current && data.current.weather_code;
        if (typeof code !== "number") throw new Error("weather: no code");
        const kind = World.weatherFromCode(code);
        rememberWeather(kind);
        applyWeather(kind);
      })
      .catch(function () {
        // 沒有天氣就沒有天氣。**不要在畫面上講**——
        // 訪客沒有要求看天氣預報，一個錯誤訊息比一扇沒下雨的窗更礙眼
      });
  }

  syncWeather();
  // 分頁掛整天的話，天氣也要跟著換。跟 syncLight 同一個作風
  setInterval(syncWeather, World.WEATHER_TTL);

  /*
   * 房間與貓的**來源像素**。畫面上的位置全部是「來源像素的比例 x 現在多大」，
   * 所以視窗怎麼縮都不用重算，也不用去量 DOM。
   *
   * CAT_SRC 從 sprites.js 的 manifest 來，不是自己寫一個 16。
   * 那份 manifest 本來就是「換素材只動這一支」的那一層，
   * M2 把貓重畫成 24x24 的時候這支跟 style.css 都不用碰。
   */
  const COLS = RD ? RD.cols : 20;
  const ROWS = RD ? RD.rows : 11;
  const ROOM_W = COLS * (RD ? RD.tile : 16);
  const ROOM_H = ROWS * (RD ? RD.tile : 16);
  const CAT_SRC = Sprites.manifest.frameW;
  // CSS 也要知道貓多大。從這裡推過去，兩邊就不可能講不同的數字
  room.style.setProperty("--cat-src", String(CAT_SRC));

  /*
   * 餵食要走到哪裡。三個數字全部從碗那一格算出來：
   *
   *   BOWL_AT   碗的中心，貓抵達之後轉頭看的方向
   *   BOWL_X    貓站的地方——碗**旁邊**左一格，不是碗上面
   *   BOWL_Y    貓的腳。碗的影子畫在牠那格的最底下，所以那格的下緣就是碗的落地點，
   *             貓的腳踩在同一條線上才會看起來站在一起
   *
   * 以前這裡是三個手打的小數（0.781 / 0.93 / 0.844）。它們是照著上一版的
   * 磚號表量的，房間一改就全錯，而且錯的樣子是「貓對著空地低頭吃」——
   * 看得出來怪，但看不出來是這三個數字。
   */
  const BOWL = (RD && RD.objects.bowl) || [16, 9, 1, 1];
  const BOWL_AT = (BOWL[0] + BOWL[2] / 2) / COLS;
  const BOWL_X = (BOWL[0] - 0.5) / COLS;
  const BOWL_Y = (BOWL[1] + BOWL[3]) / ROWS;

  const cat = {
    state: "sit",
    startedAt: performance.now(),
    duration: 4000,
    x: 0.5,
    targetX: 0.5,
    y: 0.80,
    targetY: 0.80,
    facing: 1,
    faceAt: null   // 抵達之後要轉向哪裡（goThenDo 用）
  };

  // 上一幀寫進 data-behind 的值。見 render()，這是為了不要每一幀都寫屬性
  let lastBehind = null;

  const bleed = document.getElementById("room-bleed");
  let roomW = room.clientWidth;
  let roomH = room.clientHeight;
  window.addEventListener("resize", function () {
    roomW = room.clientWidth;
    roomH = room.clientHeight;
  });

  /*
   * 碗裡有沒有飼料。**倒了就一直在，直到牠把一餐吃完**——清空只有一個地方，
   * 就是 step() 裡 eat 演完的那一刻。
   *
   * 以前是「離開 eat 狀態就清空」，兩頭都會錯：還沒走到碗邊就被逗貓棒引開的話
   * 牠從來沒進過 eat，飼料永遠留在碗裡沒人理；吃到一半再餵一次則是
   * 剛倒的那碗被當成吃完收掉，牠對著空碗低頭吃。
   */
  let bowlFull = false;

  function setBowl(full) {
    bowlFull = full;
    bowlEl.classList.toggle("is-full", full);
  }

  function enter(next, at) {
    cat.state = next;
    cat.startedAt = at;
    cat.duration = Cat.durationFor(next, rand);
    cat.pending = null;
    cat.faceAt = null;
    cat.nudges = 0;   // 見 keepWalking()：一段路最多多走三次

    /*
     * x 是中心，貓寬 1/16，所以理論上限是 15.5/16 = 0.969。
     * 抓 0.06~0.94 留一點邊，貓才不會整隻貼在牆角上。
     */
    if (next === "approach") {
      // 走到房間正中間、而且走到最前面來——「迎上來」要靠這兩件事一起
      cat.targetX = 0.5;
      cat.targetY = FLOOR.front;
    } else if (Cat.moves(next)) {
      cat.targetX = 0.06 + rand() * 0.88;
      const y = FLOOR.back + rand() * (FLOOR.front - FLOOR.back);
      /*
       * 目的地不能是「停下來會看不見」的地方（紙箱後面那一塊）。
       * 夾的是**目的地**不是每一幀的位置：路過照樣會不見，
       * 那是縱深；停在裡面睡 20~90 秒才是「貓不見了」。
       */
      cat.targetY = Cat.avoidHidden(NO_STOP, cat.targetX, y, FLOOR.back, FLOOR.front);
    }

    catEl.setAttribute("data-anim", next);
  }

  /*
   * 先走過去，到了再做那件事。
   *
   * 餵食如果直接切成 eat，貓會站在原地對著空氣吃——碗在房間另一頭。
   * 所以先派牠走過去，抵達之後才進入真正的動作。
   */
  function goThenDo(targetX, targetY, then, at, faceAt) {
    enter("walk", at);
    cat.targetX = targetX;
    cat.targetY = targetY;
    cat.pending = then;
    cat.faceAt = typeof faceAt === "number" ? faceAt : null;
    cat.duration = 8000;
  }

  // 三個座標都是從 room-data.js 的碗算出來的，見上面 BOWL_* 那段
  function goEat(at) {
    goThenDo(BOWL_X, BOWL_Y, "eat", at, BOWL_AT);
  }

  /* ---------------------------------------------------------------- */
  /* 視角                                                              */

  /*
   * 房間比視窗寬的時候要有一個「鏡頭」跟著貓，不然牠走到房間另一頭就等於
   * 消失了，畫面剩一片空牆。
   *
   * **桌機從滿版那一版起也會走到這裡**（待辦第 15 項）。以前桌機整間放得下、
   * scrollWidth 等於 clientWidth，底下第一行就直接返回；現在房間吃滿高度，
   * 20/11 比螢幕扁，左右一定會溢出。這支不用改一個字——它問的一直是
   * 「有沒有溢出」而不是「是不是手機」，那個判斷從一開始就寫對了。
   *
   * 兩件事要顧：
   *
   *   1. 使用者自己滑去看房間別的地方時要讓開，不能跟他搶。
   *      分辨方法是記住自己捲到哪（camAt），對不上就是人捲的。
   *   2. 不要黏死在貓身上。中間留一段死區，貓在畫面中央附近晃的時候鏡頭不動——
   *      鏡頭每一幀都跟著微調的話，看起來會像房間在抖而不是貓在走。
   */
  const CAM_YIELD = 4000;   // 使用者自己滑過之後，鏡頭讓開多久
  let camAt = 0;
  let camUserAt = -CAM_YIELD;

  /*
   * 被摸的時候會慢眨到這個時間為止。0 表示現在沒有在慢眨。
   *
   * 貓對人**慢慢地**眨一次眼是示好，不是普通的眨眼——差別完全在長度，
   * 所以這裡存的是一個截止時間而不是一個旗標。600ms 跟 react() 那個
   * is-purring 的 600ms 是同一個數字：呼嚕跟瞇眼是同一個反應的兩半，
   * 一起開始一起結束。改一個就要改另一個。
   *
   * 另外，pet() 的文案本來就寫著「瞇起眼睛，往你的手靠過去」——
   * 那句話從 16x16 的時候就在了，只是美術一直沒做到。這裡是把它補上。
   */
  const SLOW_BLINK_MS = 600;
  let slowBlinkUntil = 0;

  if (bleed) {
    bleed.addEventListener("scroll", function () {
      // 誤差 2px 是給瀏覽器的次像素捲動留的，不是人滑的
      if (Math.abs(bleed.scrollLeft - camAt) > 2) camUserAt = performance.now();
    });
  }

  // k 是這一幀的步數（Cat.strides），鏡頭跟貓吃同一個，不然換台螢幕就跟不上
  function follow(k) {
    if (!bleed) return;
    const slack = bleed.scrollWidth - bleed.clientWidth;
    if (slack <= 0) return; // 整間看得完，沒有鏡頭這回事
    if (performance.now() - camUserAt < CAM_YIELD) return;

    const view = bleed.clientWidth;
    const want = Math.max(0, Math.min(slack, cat.x * roomW - view / 2));
    const gap = want - bleed.scrollLeft;
    // 死區：貓離畫面中心不到八分之一個視窗寬就不動鏡頭
    if (Math.abs(gap) < view / 8) return;

    // 60Hz 的一幀補 5% 的距離。這是等比逼近，所以換算要用次方不是直接乘
    camAt = bleed.scrollLeft + gap * (1 - Math.pow(0.95, k));
    bleed.scrollLeft = camAt;
  }

  /*
   * 要停下來了，但腳下這塊是看不見的——那就再走幾步。
   *
   * enter() 夾的是**目的地**，可是貓常常走不到：walk 只有 2~5 秒，
   * 橫越整片地板要 6.7 秒。時間到了牠就停在半路上，而半路可能正好
   * 是紙箱後面那一塊。接著 pickNext 抽到 sleep，畫面上就是一隻消失 20~90 秒的貓
   * ——這正是夾目的地要擋掉的那件事，只是從另一條路發生。
   *
   * 做法是延長現在這段路、把目標往房間裡面挪，不是把貓瞬移出來。
   * 看起來就是牠多走了兩步才坐下，沒有任何一格是跳的。
   *
   * 三次是**上限不是預期**：正常情況一次就夠（禁區只有 14px 深，
   * 1.5 秒走得完）。有上限是為了讓「永遠走不出去」這件事不可能發生——
   * 那會是一隻永遠不會坐下的貓，比一隻躲起來的貓糟得多。
   */
  function keepWalking(t) {
    if (motion !== "full" || !Cat.moves(cat.state)) return false;
    if ((cat.nudges || 0) >= 3) return false;
    const out = Cat.avoidHidden(NO_STOP, cat.x, cat.y, FLOOR.back, FLOOR.front);
    if (out === cat.y) return false;
    cat.nudges = (cat.nudges || 0) + 1;
    cat.targetY = out;
    cat.duration = t - cat.startedAt + 1500;
    return true;
  }

  let lastStepAt = null;

  function step(t) {
    const k = Cat.strides(lastStepAt === null ? 0 : t - lastStepAt);
    lastStepAt = t;

    if (cat.pending) {
      const arrived = Math.abs(cat.targetX - cat.x) <= 0.006;
      /*
       * 逾時也要放行：reduced-motion 模式整段不位移，
       * 光等「走到」的話牠會永遠站在那裡等一件不會發生的事。
       */
      if ((arrived || t - cat.startedAt > cat.duration) && !keepWalking(t)) {
        const next = cat.pending;
        /*
         * 抵達之後把面向轉向目的地。
         *
         * facing 只在移動中更新，所以從碗**右邊**走過來的那幾次，
         * 停下來時面向還停在「往左」，接著就變成背對著碗低頭吃地板。
         * 大約十幾次遇到一次，以前 eat 假裝成 idle 看不出來，
         * 畫了真的低頭姿勢之後就露餡了。
         */
        if (cat.faceAt !== null) cat.facing = cat.faceAt > cat.x ? 1 : -1;
        cat.pending = null;
        enter(next, t);
      }
    } else if (t - cat.startedAt > cat.duration && !keepWalking(t)) {
      if (cat.state === "eat") setBowl(false);
      if (bowlFull) {
        // 剛剛要去吃飯，半路被逗貓棒引開了。玩完記得碗裡還有東西
        goEat(t);
      } else {
        enter(Cat.pickNext(cat.state, World.energy(new Date()), state.cat.bond, rand), t);
      }
    }

    // 位移。reduced 模式整段跳過，貓留在原地但還是會呼吸、眨眼
    if (motion === "full" && Cat.moves(cat.state)) {
      // 兩個數字是 60Hz 的一幀走多遠，乘 k 才是這一幀的（見 cat.js 的 strides）
      const speed = (cat.state === "play" ? 0.0045 : 0.0022) * k;
      const dx = cat.targetX - cat.x;
      if (Math.abs(dx) > 0.005) {
        const move = Math.sign(dx) * Math.min(Math.abs(dx), speed);
        cat.x += move;
        cat.facing = move > 0 ? 1 : -1;
      }
      /*
       * 前後走。速度比左右慢一半，因為地板的縱深（4 列）比寬度（20 欄）短得多——
       * 同樣的速度會讓牠看起來一直在往前衝。
       * facing 不跟著 y 動：往前往後在側面圖上不該翻身。
       */
      /*
       * 這個 0.005 的死區是 cat.js 的 EDGE（0.012）必須比它大的原因：
       * 把貓推出禁區的目標如果落在死區裡面，牠就會停在看不見的地方不動。
       */
      const dy = cat.targetY - cat.y;
      if (Math.abs(dy) > 0.005) {
        cat.y += Math.sign(dy) * Math.min(Math.abs(dy), speed * 0.5);
      }
    }

    render(t);
    follow(k);
    requestAnimationFrame(step);
  }

  function render(t) {
    /*
     * x 是中心、y 是腳，所以往回推半隻貓的寬、整隻貓的高，才是左上角。
     *
     * 貓多大是算的不是寫死的：上一版寫 roomW/32 與 roomH/7，成立的前提是
     * 「一格貓正好等於一塊磚」。20x11 之後貓橫跨一格半，那兩個數字就錯了，
     * 而且錯的方式很難查——貓會偏半格，看起來像動畫沒對準。
     * 分母跟 style.css 的 .cat 是同一條算式，兩邊都從 manifest 的格寬來。
     */
    const px = cat.x * roomW - (roomW * CAT_SRC / ROOM_W) / 2;
    const py = cat.y * roomH - roomH * CAT_SRC / ROOM_H;
    /*
     * cat.facing 是「往哪邊移動」：1 是往右。
     * 但圖裡的貓本來就朝左，所以往右走才要翻面——facesLeft 決定正負，
     * 換一包朝右的素材時只要改 sprites.js 那個旗標。
     */
    const flip = Sprites.manifest.facesLeft ? -cat.facing : cat.facing;
    catEl.style.transform =
      "translate3d(" + px.toFixed(1) + "px, " + py.toFixed(1) + "px, 0) " +
      "scaleX(" + flip + ")";

    /*
     * 貓現在沉在哪幾件家具後面（待辦第 4 項）。
     *
     * 每件遮擋物是一個**各自獨立的布林**：貓的腳比它的落地點淺就開。
     * 不用算 x——那一層跟背景圖底下位元相同，所以在貓不在附近的時候
     * 開著是完全看不出來的。這是整件事只花一個比較的原因。
     *
     * 比對過才寫是必要的：這裡一秒跑 60 次，每次都寫屬性等於每一幀
     * 讓瀏覽器重算一次選擇器，而真正會變的大概每幾秒才一次。
     */
    let behind = "";
    for (let i = 0; i < OCCLUDERS.length; i++) {
      const n = OCCLUDERS[i];
      if (cat.y < RD.occluders[n]) behind += (behind ? " " : "") + n;
    }
    if (behind !== lastBehind) {
      lastBehind = behind;
      room.setAttribute("data-behind", behind);
    }

    if (Sprites.ready()) {
      const m = Sprites.manifest;
      const f = Sprites.frameFor(cat.state, t - cat.startedAt);
      /*
       * 眨眼：sheet 右半邊是同樣的姿勢、眼睛閉著，所以「眨」就是把欄號
       * 往右加 openCols。姿勢那邊一行都不用動——這是把眨眼做成多三欄
       * 而不是多一排的整個理由。
       *
       * 兩個來源相或：平常的節拍，加上被摸之後那段慢眨。
       * 兩者都吃絕對時間 t，跟 cat.startedAt 無關，換動作不會打斷眨到一半。
       *
       * 睡著的時候這裡照樣會切欄，但 sleep 那三格的閉眼版跟睜眼版
       * 位元相同（眼睛本來就閉著），所以是個看不見的無操作。
       * 不為牠寫特例是刻意的：少一條要跟美術同步的規則。
       */
      const shut = t < slowBlinkUntil || Sprites.blinkAt(t);
      const col = f.col + (shut ? m.openCols : 0);
      // 見 style.css：百分比的 background-position 要除以「格數 - 1」
      const fx = m.cols > 1 ? (col / (m.cols - 1)) * 100 : 0;
      const fy = m.rows > 1 ? (f.row / (m.rows - 1)) * 100 : 0;
      spriteEl.style.backgroundPosition = fx + "% " + fy + "%";
    }

    stepRain(t);
  }

  /*
   * 讓雨往下掉。播法跟貓的 sprite 一樣：一條橫的圖帶，移 background-position。
   *
   * **格數跟幀速都讀 room-data.js，不寫死。** 那兩個數字是
   * art/room.py 的 RAIN_PERIOD / RAIN_STEP 除出來的——雨滴走完一個週期
   * 剛好接回第一格，所以格數改了這裡不用動。
   *
   * 吃絕對時間 t，跟貓的狀態無關：雨不會因為貓換了動作而跳一下。
   * reduced-motion 時停在第 0 格——雨還在，只是不動。
   * 那比整個拿掉好：使用者要的是不要動的東西，不是不知道外面在下雨。
   */
  function stepRain(t) {
    if (!weatherEl || WX.frames < 2) return;
    const f = motion === "full" ? Math.floor(t / WX.ms) % WX.frames : 0;
    if (f === lastRainFrame) return;
    lastRainFrame = f;
    weatherEl.style.backgroundPosition = (f / (WX.frames - 1)) * 100 + "% 0";
  }

  /*
   * 出門的話房間裡不該有牠——`hidden` 屬性照吊燈面板那套，
   * 同時把牠從畫面、tab 順序、螢幕閱讀器裡拿掉，不是只是視覺上藏起來。
   * 底下 enter() 還是會照樣跑，但反正看不到，站在哪裡都無所謂。
   */
  catEl.hidden = startedAway;

  /*
   * 離開時牠在哪裡、在做什麼。給 5 分鐘內回來的人接著看（Cat.resume）。
   *
   * 自己一把 key、不放進 Save：存檔記的是關係，要留著；這個過 5 分鐘就沒用了。
   */
  const SPOT_KEY = "cat-room:spot";

  function rememberSpot() {
    try {
      // 牠出門了就沒有「剛才的位置」，留著舊的會讓牠回來時瞬移過去
      if (catEl.hidden) {
        localStorage.removeItem(SPOT_KEY);
        return;
      }
      localStorage.setItem(SPOT_KEY, JSON.stringify({
        at: Date.now(),
        state: cat.state,
        x: cat.x,
        y: cat.y,
        targetX: cat.targetX,
        targetY: cat.targetY,
        facing: cat.facing,
        left: Math.max(0, cat.duration - (performance.now() - cat.startedAt)),
        pending: cat.pending,
        faceAt: cat.faceAt,
        food: bowlFull
      }));
    } catch (err) {
      // 存不進去就是每次重新開場，跟以前一樣
    }
  }

  function lastSpot() {
    try {
      return Cat.resume(JSON.parse(localStorage.getItem(SPOT_KEY)),
                        now, World.JUST_LEFT, FLOOR.back, FLOOR.front);
    } catch (err) {
      return null;
    }
  }

  const spot = startedAway ? null : lastSpot();

  /*
   * 開場狀態。一定要走 enter()，直接指定 cat.state 的話
   * data-anim 和 duration 會停在初始值，跟實際狀態對不上。
   */
  if (spot) {
    enter(spot.state, performance.now());
    // enter() 會抽新的目的地和長度，接續的話要用回原本那一份
    cat.x = spot.x;
    cat.y = spot.y;
    cat.targetX = spot.targetX;
    cat.targetY = spot.targetY;
    cat.facing = spot.facing;
    cat.duration = spot.left;
    cat.pending = spot.pending;
    cat.faceAt = spot.faceAt;
    setBowl(spot.food);
  } else if (scene.greet) {
    // 離開超過兩天：從角落走過來，這樣「迎上來」才看得出來
    cat.x = 0.06;
    cat.y = FLOOR.back;
    enter("approach", performance.now());
  } else {
    /*
     * 隔了一陣子才來，牠不該每次都剛好在正中間。位置從 rand 抽，
     * 而 rand 的種子是時間切片，所以同一個切片進來的人看到牠在同一個地方。
     * 跟走路的目的地一樣要避開看不見的地方。
     */
    cat.x = 0.06 + rand() * 0.88;
    cat.y = Cat.avoidHidden(NO_STOP, cat.x,
                            FLOOR.back + rand() * (FLOOR.front - FLOOR.back),
                            FLOOR.back, FLOOR.front);
    enter(World.energy(new Date()) < 0.3 ? "sleep" : "sit", performance.now());
  }

  /*
   * 鏡頭起手要用**跳**的，不能用 follow() 那個漸進的——
   * 手機上一進來就看到房間從最左邊慢慢滑到貓身上，
   * 那是一個沒有人要求的開場動畫，而且會蓋掉「牠已經在那裡」的感覺。
   */
  if (bleed) {
    const slack0 = bleed.scrollWidth - bleed.clientWidth;
    if (slack0 > 0) {
      camAt = Math.max(0, Math.min(slack0, cat.x * roomW - bleed.clientWidth / 2));
      bleed.scrollLeft = camAt;
    }
  }

  /*
   * 訪客沒有關係層的訊息，但也不該只看到一片空白——
   * 補一句牠現在在幹嘛。要等 enter() 決定好開場狀態才知道要寫什麼，
   * 所以放在這裡而不是上面跟其他文案一起。
   */
  if (!loaded.isNew && !scene.message && !startedAway) {
    showNote(describeDoing());
  }

  // 有素材包才切過去，沒有就維持 placeholder 色塊
  if (Sprites.ready()) {
    const m = Sprites.manifest;
    document.body.setAttribute("data-art", "sprite");
    spriteEl.style.backgroundImage = 'url("' + m.sheet + '")';
    spriteEl.style.backgroundSize = m.cols * 100 + "% " + m.rows * 100 + "%";
  }

  requestAnimationFrame(step);

  /* ---------------------------------------------------------------- */
  /* 互動                                                              */

  // bond 給得太浮濫的話「牠最近比較常過來」就不再是一件事了，隔一段時間才給一次
  const BOND_COOLDOWN = 30 * 1000;
  let lastBondAt = 0;

  function grantBond(amount) {
    const t = Date.now();
    if (t - lastBondAt < BOND_COOLDOWN) return;
    lastBondAt = t;
    state.cat.bond += amount;
    Save.save(state);
  }

  function react(cls) {
    catEl.classList.add(cls);
    setTimeout(function () {
      catEl.classList.remove(cls);
    }, 600);
  }

  /*
   * 「今天過得怎樣」只在這次瀏覽的第一次摸摸講一次（待辦第 8 項）。
   * 平常摸摸的反應句每次都一樣、每次都講也不奇怪；心情句是固定的一句話，
   * 每摸一次都重講會很快變得像跳針。不進存檔——只是這次瀏覽的旗標，
   * 跟 bond 那種真的要記住的東西不一樣。
   */
  let toldMoodThisVisit = false;

  function pet() {
    // 摸摸永遠有效，睡著的貓也可以摸，牠會呼嚕。這是真的
    state.pet.count += 1;
    grantBond(1);
    react("is-purring");
    // 慢眨。睡著的時候這行照樣跑，但 sleep 的眼睛已經閉著，畫面上不會有事
    slowBlinkUntil = performance.now() + SLOW_BLINK_MS;
    // 訪客也照樣送出去，他只是看不到數字
    countPet();
    if (!toldMoodThisVisit) {
      toldMoodThisVisit = true;
      showNote(World.dailyMood(new Date(), catName));
    } else {
      showNote(
        cat.state === "sleep"
          ? catName + " 沒睜眼，但呼嚕聲變大了。"
          : catName + " 瞇起眼睛，往你的手靠過去。"
      );
    }
    Save.save(state);
    renderProgress();
  }

  function feed() {
    // 出門的貓不會聽到碗的聲音——牠根本不在房間裡
    if (World.isAway(new Date())) {
      showNote(catName + " 出門去了，晚點再說吧。");
      return;
    }
    if (!Cat.accepts(cat.state, "feed")) {
      showNote(catName + " 睡得很熟，等一下再說吧。");
      return;
    }
    state.fed.count += 1;
    state.fed.lastAt = Date.now();
    grantBond(1);
    setBowl(true);
    goEat(performance.now());
    showNote(catName + " 聽到碗的聲音就過來了。");
    Save.save(state);
  }

  function wand() {
    if (World.isAway(new Date())) {
      showNote(catName + " 出門去了，晚點再說吧。");
      return;
    }
    if (!Cat.accepts(cat.state, "wand")) {
      // 一隻會無視你的貓才像貓
      showNote("牠動了一下耳朵，然後繼續睡。");
      return;
    }
    grantBond(1);
    enter("play", performance.now());
    showNote("牠壓低身體，尾巴開始擺。");
    Save.save(state);
  }

  /*
   * 可以點的不是按鈕列，是房間裡的東西（待辦第 5 項）。
   *
   * `.actions` 那三顆整排刪掉了。摸點貓、餵點碗、玩點逗貓棒——
   * 去找東西比按按鈕更像在跟一個房間相處，而且滿版之後版面上
   * 本來也沒有地方擺一排鈕了。
   *
   * **座標一格都不手抄。** room-data.js 是 art/pixel.py 從磚號表直接產的，
   * 所以「碗在哪一格」只有一個答案；以後每加一件家具，它的可點區塊
   * 自動就有座標。手抄的那一版錯起來是安靜的：按鈕還在、點下去有反應，
   * 只是熱區跟畫面上的東西差了一格。
   */
  function hotspot(name, label, fn) {
    const box = RD && RD.objects && RD.objects[name];
    // 房間裡沒這個東西就不要生一顆點得到卻看不見的按鈕
    if (!box) return null;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hotspot";
    // 東西是畫在 room-pano.png 裡的，不是元素，所以熱區是蓋上去的一塊
    b.setAttribute("aria-label", label);
    b.style.left = (box[0] / COLS * 100) + "%";
    b.style.top = (box[1] / ROWS * 100) + "%";
    b.style.width = (box[2] / COLS * 100) + "%";
    b.style.height = (box[3] / ROWS * 100) + "%";
    b.addEventListener("click", fn);
    room.appendChild(b);
    // 回傳是給吊燈用的：它的標籤會隨著開關換，所以要拿得到那顆按鈕。
    // 房間裡沒有那個東西的時候回 null，接的人自己要擋
    return b;
  }

  hotspot("bowl", "餵食", feed);
  hotspot("wand", "拿逗貓棒逗牠", wand);

  /*
   * 燈。房間裡有兩盞（吊燈、桌燈），**兩盞共用這一個函式**——
   * 抄成兩份的話下一次改（第三盞燈、加個音效、換提示詞）就會只改到一半。
   *
   * 它們不給 bond、不打斷貓在做的事，也沒有冷卻時間。理由是 bond 只增不減，
   * 而一個可以無限按的開關配上「按一下加一點」就是一台點擊機器——
   * 那正好是這一頁整個設計在避開的東西。開燈關燈就只是開燈關燈。
   *
   * `name` 同時是四樣東西的名字，這不是巧合是刻意的：
   * room.py 的物件名、`room-<name>.png`、CSS 的 `--<name>-glow`
   * 與 `data-<name>`。所以加第三盞燈不用在這裡多寫一行邏輯。
   *
   * 狀態掛在 .room 的 data-<name> 上，CSS 靠它把那一層的不透明度歸零。
   * 畫面上會變的只有那一層——room-pano.png 裡的燈本來就是畫成「沒亮」的樣子。
   */
  function lampSwitch(name, key, onLabel, offLabel, onNote, offNote) {
    /*
     * 標籤講的是**按下去會發生什麼事**，跟碗那顆的「餵食」同一套，
     * 所以燈亮著的時候寫「關燈」。
     *
     * 刻意不加 aria-pressed：那個要配一個不會變的標籤才對
     * （「吊燈」＋已按下）。兩個一起上，螢幕閱讀器會唸成
     * 「關燈，切換按鈕，已按下」——到底現在是亮還是暗，聽的人得自己解謎。
     */
    const btn = hotspot(name, onLabel, toggle);

    function apply(on) {
      state.room[key] = on;
      room.setAttribute("data-" + name, on ? "on" : "off");
      if (btn) btn.setAttribute("aria-label", on ? onLabel : offLabel);
    }

    function toggle() {
      const on = !state.room[key];
      apply(on);
      showNote(on ? onNote : offNote);
      Save.save(state);
    }

    // 進來的時候先照存檔調成該有的樣子。**不能只在按的時候才設**：
    // 上次關著燈離開的話，這一次進來 data-<name> 會是空的，燈自己又亮了
    apply(state.room[key]);
  }

  lampSwitch("lamp", "lampOn", "關燈", "開燈",
             "你把燈打開了。", "你把燈關了，房間暗下來。");
  lampSwitch("desklamp", "deskLampOn", "關掉桌燈", "打開桌燈",
             "桌燈亮了，桌面上多了一圈光。", "你把桌燈關了。");

  /*
   * 漢堡選單（待辦第 16 項，2026-09-08 改成側邊抽屜）。內容切換的邏輯
   * 跟紙箱（下面那段）一樣：預設顯示選單列表，點列表裡的項目換成該項目的
   * 內容，用「返回選單」換回去。**開關的機制不一樣**：紙箱是 hidden
   * 屬性直接切 display: none，選單現在用 .is-open 這個 class——CSS 那邊
   * 用 visibility 延後加上 transform 做滑出動畫，屬性切換沒辦法播完
   * 動畫才消失，所以兩顆殼從這裡開始分家，見 style.css 那段的說明。
   *
   * 焦點圍欄因此不能照抄紙箱那套「只有一顆按鈕，圍起來就是一律回到它
   * 身上」——選單列表裡隨時有好幾顆可以聚焦的東西，圍欄要是真的循環：
   * Tab 在最後一個回到第一個，Shift+Tab 在第一個回到最後一個。
   */
  const menuBtn = document.getElementById("menu-btn");
  const menuPanel = document.getElementById("menu-panel");
  const panelSheet = document.getElementById("panel-sheet");
  const panelTitle = document.getElementById("panel-title");
  const panelBack = document.getElementById("panel-back");
  const panelClose = document.getElementById("panel-close");
  const panelViews = menuPanel ? Array.from(menuPanel.querySelectorAll(".panel-view")) : [];

  // 換頁：切哪個 view 沒 hidden、標題換成那個 view 的、紙／木牌換皮
  function showView(id) {
    let activeView = null;
    for (let i = 0; i < panelViews.length; i++) {
      const view = panelViews[i];
      const active = view.id === id;
      view.hidden = !active;
      if (active) activeView = view;
    }
    if (!activeView) return;
    if (panelTitle) panelTitle.textContent = activeView.dataset.title || "";
    if (panelSheet) panelSheet.classList.toggle("is-paper", activeView.dataset.paper === "true");
    if (panelBack) panelBack.hidden = id === "menu-list";
  }

  /*
   * 更新日誌（待辦第 23 項）。內容是 World.UPDATES（world.js，新到舊排），
   * 不寫死在 HTML 裡——理由跟禮物那份一樣：資料只留一份，改文案不用碰
   * 這支檔案。它不像禮物會隨互動改變，進站渲染一次就夠，不用像
   * renderGifts() 那樣每次打開面板才重畫。
   */
  function renderUpdates() {
    const el = document.getElementById("updates");
    if (!el) return;
    const list = World.UPDATES || [];
    for (let i = 0; i < list.length; i++) {
      const li = document.createElement("li");
      li.className = "update";
      const date = document.createElement("span");
      date.className = "update-date";
      date.textContent = list[i].date;
      const text = document.createElement("span");
      text.className = "update-text";
      text.textContent = list[i].text;
      li.appendChild(date);
      li.appendChild(text);
      el.appendChild(li);
    }
  }
  renderUpdates();

  // 圍欄要圈住的範圍：目前顯示的那個 view，加上永遠在下面的返回/關閉列
  function focusablesInPanel() {
    if (!menuPanel) return [];
    const activeView = menuPanel.querySelector(".panel-view:not([hidden])");
    const actions = menuPanel.querySelector(".panel-actions");
    const out = [];
    [activeView, actions].forEach((scope) => {
      if (!scope) return;
      scope
        .querySelectorAll("button:not([hidden]):not([disabled]), a[href]:not([hidden])")
        .forEach((el) => out.push(el));
    });
    return out;
  }

  function setMenuPanel(open) {
    if (!menuPanel) return;
    menuPanel.classList.toggle("is-open", open);
    if (menuBtn) menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    // 焦點要跟著走，理由跟紙箱那份一樣：少了這兩句鍵盤使用者會迷路
    if (open) {
      showView("menu-list");
      const first = focusablesInPanel()[0];
      if (first) first.focus();
    } else if (menuBtn) {
      menuBtn.focus();
    }
  }

  if (menuBtn) {
    menuBtn.addEventListener("click", () => setMenuPanel(true));
  }
  if (panelClose) {
    panelClose.addEventListener("click", () => setMenuPanel(false));
  }
  if (panelBack) {
    panelBack.addEventListener("click", () => {
      showView("menu-list");
      const first = focusablesInPanel()[0];
      if (first) first.focus();
    });
  }

  if (menuPanel) {
    menuPanel.querySelectorAll("[data-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        showView(btn.getAttribute("data-open"));
        // 焦點丟給標題（tabindex="-1"），讓螢幕閱讀器唸出換頁後的新標題
        if (panelTitle) panelTitle.focus();
      });
    });

    // 點暗掉的那一圈也關得掉，理由跟紙箱那份一樣：手機沒有 Esc
    menuPanel.addEventListener("click", (e) => {
      if (e.target === menuPanel) setMenuPanel(false);
    });

    document.addEventListener("keydown", (e) => {
      if (!menuPanel.classList.contains("is-open")) return;
      if (e.key === "Escape") {
        setMenuPanel(false);
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusablesInPanel();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
  }

  /*
   * 紙箱（待辦第 17 項）。這一頁第四個可點的東西，也是第二個跟貓無關的。
   *
   * **它不給 bond、不打斷貓在做的事、也沒有冷卻時間**，跟吊燈同一套：
   * bond 只增不減，配上一個可以無限點的東西就是一台點擊機器。
   * 打開箱子是「看一眼」，不是跟貓互動。
   *
   * 面板不是房間的一部分，它是蓋在整頁上的（style.css 的 .gift-panel），
   * 理由是房間會左右捲。
   */
  const giftPanel = document.getElementById("gift-panel");
  const giftClose = document.getElementById("gift-close");

  function setGiftPanel(open) {
    if (!giftPanel) return;
    giftPanel.hidden = !open;
    if (boxBtn) boxBtn.setAttribute("aria-expanded", open ? "true" : "false");
    /*
     * 焦點要跟著走：開的時候進面板、關的時候回到箱子。
     * 少了這兩句，鍵盤使用者按 Enter 打開面板之後焦點還留在房間裡，
     * 下一個 Tab 會跑到面板**後面**那些看不到的東西上，
     * 而畫面上完全看不出焦點在哪。
     */
    if (open) {
      if (giftClose) giftClose.focus();
    } else if (boxBtn) {
      boxBtn.focus();
    }
  }

  function openGifts() {
    renderGifts();
    setGiftPanel(true);
  }

  const boxBtn = hotspot("box", "打開紙箱", openGifts);
  if (boxBtn) {
    boxBtn.setAttribute("aria-expanded", "false");
    boxBtn.setAttribute("aria-controls", "gift-panel");
  }

  if (giftClose) {
    giftClose.addEventListener("click", () => setGiftPanel(false));
  }

  if (giftPanel) {
    // 點暗掉的那一圈也關得掉。手機沒有 Esc，而「關起來」那顆在清單的最下面
    giftPanel.addEventListener("click", (e) => {
      if (e.target === giftPanel) setGiftPanel(false);
    });
    /*
     * Esc 與 Tab 都掛在 document 上，**不是掛在面板上**。
     *
     * 掛在面板上只有焦點還在面板裡的時候才收得到事件——使用者在木牌上
     * 隨便點一下（那裡不可聚焦），焦點就掉回 body，Esc 從此按不動。
     * 那種壞法很難重現：用鍵盤走完全程的人不會遇到，用滑鼠的人天天遇到。
     *
     * Tab 這條是**焦點的圍欄**：aria-modal="true" 只管螢幕閱讀器，
     * Tab 照樣走得出去，走出去之後聚焦的是面板後面看不見的東西。
     * 面板裡只有一顆按鈕，所以「圍起來」就是「一律回到它身上」；
     * 哪天多了第二顆可以聚焦的東西，這裡要換成真的循環。
     */
    document.addEventListener("keydown", (e) => {
      if (giftPanel.hidden) return;
      if (e.key === "Escape") {
        setGiftPanel(false);
      } else if (e.key === "Tab" && giftClose) {
        e.preventDefault();
        giftClose.focus();
      }
    });
  }

  /*
   * 貓本人。牠在 HTML 裡已經是 <button> 了——牠會動，熱區沒辦法用
   * 固定的百分比蓋上去，只能是牠自己。
   */
  catEl.addEventListener("click", pet);

  /* ---------------------------------------------------------------- */
  /* 離開與回來                                                        */

  function markSeen() {
    state.lastSeen = Date.now();
    Save.save(state);
    rememberSpot();
  }

  /*
   * 分頁開著掛一整天不該算成「離開」，所以在前景時定時更新 lastSeen。
   * 切走時記一次，切回來時如果離開夠久就補一段回訪訊息。
   */
  setInterval(function () {
    if (!document.hidden) markSeen();
  }, 60 * 1000);

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      markSeen();
      return;
    }
    const away = Date.now() - state.lastSeen;
    const back = World.returnScene(away, World.seedFrom(state.lastSeen), {
      name: catName,
      owner: isOwner
    });
    if (back.tier !== "none") {
      state.cat.bond += back.bondDelta;
      if (back.gift) state.gifts.push({ id: back.gift.id, at: Date.now() });
      /*
       * 出門的話這句話不能講——「牠在椅子上睡了三小時」配一間空房間
       * 會很矛盾。bond 跟禮物照樣照給，只有這一句噤聲；
       * 空房間該講的那句由底下 syncLight() → syncAway() 顧。
       */
      if (!World.isAway(new Date())) {
        // 訪客拿不到關係層的話，改講牠現在在幹嘛
        showNote(back.message || describeDoing());
      }
      renderProgress();
    }
    markSeen();
    syncLight();
  });

  /*
   * 按「上一頁」回來時，瀏覽器會把整頁原封不動地還原（bfcache），程式不會重跑。
   * 從選單點「回首頁」離開的話，抽屜就還開著蓋在房間上，
   * 第一下點碗或逗貓棒只會關掉抽屜，看起來像貓不理人。
   */
  window.addEventListener("pageshow", function (e) {
    if (e.persisted && menuPanel && menuPanel.classList.contains("is-open")) {
      setMenuPanel(false);
    }
  });

  // pagehide 在手機上比 beforeunload 可靠
  window.addEventListener("pagehide", markSeen);
})();
