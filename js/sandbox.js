/**
 * js/sandbox.js — 「演武」：选将界面右上角的自定义对局入口（单机）。
 *
 * ── 它解决的问题 ────────────────────────────────────────────
 * 正常流程里，武将只能由玩家选一个、其余由建局代码随机 / 轮询分配；想复现
 * 「神曹操 vs 费祎」「费祎当农民对抗地主」这类对局只能反复重开碰运气。
 * 演武把「每个号位是谁、归哪一方、由谁操作」直接摆出来定好，再内置开局。
 *
 * ── 口径（全部复用规则层，不另立一套） ──────────────────────
 *   · 身份（阵营）跟着号位走，与 `SGS.teamOfSeat` / 斗地主地主位完全一致：
 *       单挑   1 号位先手，2 号位后手；
 *       组队   1/4 号位 = 队伍一，2/3 号位 = 队伍二（1 号位先手、4 号位多摸一张）；
 *       斗地主 1 号位 = 地主（体力上限 +1、初始体力 +1 + 【飞扬】【跋扈】），2/3 号位 = 农民（【共苦】）。
 *     所以「设置身份」= 把「你」放到想打的那个号位上（其余号位即对手 / 队友）。
 *     军争（身份局）另有 5 / 8 人两档：1 号位固定主公，其余号位可自由指定
 *     忠臣 / 反贼 / 内奸（默认按标准配置铺开）；身份随 roster 的 identity 下发。
 *   · 建局走 `new SGS.Game(ui, charId, { mode, roster })` —— 2v2 联机用的那条
 *     roster（座位 / 武将 / 真人）通道，单机没有网络依赖，行为与联机主机一致。
 *   · 同一局里武将不可重复（2v2 / 斗地主的将池本来就要求互不相同）。
 *   · 只允许**一个**本地真人：UI 的下方角色框、手牌区、技能区都绑定
 *     `game.human`，多个真人没有第二套界面可用。
 *
 * ── 与流程的关系 ────────────────────────────────────────────
 *   · 入口：#start-screen 右上角 `#btn-sandbox`（由 main.js 调 attach 绑定一次）。
 *   · 开场：直接建局 —— 跳过斗地主的「叫地主」询问（身份已在面板里定好），
 *     也跳过联机面板。
 *   · 重开：与普通对局一致，回到该模式的选将界面。
 *
 * 不依赖网络；面板渲染全部走字符串拼装，Node 自测里可用假 DOM 直接调纯函数。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const MODE_LABEL = { '1v1': '单挑', '2v2': '组队', ddz: '斗地主', junzheng: '军争' };
  /** 底部提示语默认文案（消息淡出后回落到这句） */
  const HINT_DEFAULT = '点角色行切换编辑号位 · 同一武将不可重复 · 「你」只能有一个号位';
  const HINT_DEFAULT_JZ = '点角色行切换编辑号位 · 点忠臣/反贼/内奸改身份 · 1 号位固定主公 · 同一武将不可重复';
  const FACTIONS = ['全', '神', '魏', '蜀', '吴', '群', '晋', '幻'];

  /* ---------------- 军争（身份局）身份口径 ---------------- */
  const JZ_ROLE_NAME = { lord: '主公', loyal: '忠臣', rebel: '反贼', renegade: '内奸' };
  /** 标准身份分配（与 SGS.Junzheng.COUNTS 同分布）：数组下标 = 号位 - 1 */
  const JZ_DEFAULT_ROLES = {
    5: ['lord', 'loyal', 'rebel', 'rebel', 'renegade'],
    8: ['lord', 'loyal', 'loyal', 'rebel', 'rebel', 'rebel', 'rebel', 'renegade']
  };
  function jzCount(v) { return Number(v) === 8 ? 8 : 5; }
  function campOfRole(role) {
    if (SGS.Junzheng && typeof SGS.Junzheng.campOf === 'function') {
      return SGS.Junzheng.campOf(role);
    }
    if (role === 'lord' || role === 'loyal') return 'lord';
    return role || '';
  }
  function hintDefault() {
    return (state && state.mode === 'junzheng') ? HINT_DEFAULT_JZ : HINT_DEFAULT;
  }

  function $(id) {
    if (typeof document === 'undefined' || !document.getElementById) return null;
    return document.getElementById(id);
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * 号位表：号位 → 阵营 / 身份 / 是否先手。与规则层同源，面板里不再另设一套。
   * @param {string} mode '1v1' | '2v2' | 'ddz'
   */
  function seatsOf(mode, count) {
    if (mode === 'junzheng') {
      const n = jzCount(count);
      const defs = JZ_DEFAULT_ROLES[n];
      const out = [];
      for (let i = 1; i <= n; i++) {
        const identity = defs[i - 1] || 'rebel';
        out.push({
          seat: i, place: i + ' 号位',
          role: JZ_ROLE_NAME[identity], identity: identity,
          side: campOfRole(identity),
          first: i === 1
        });
      }
      return out;
    }
    if (mode === '2v2') {
      return [
        { seat: 1, place: '1 号位', role: '队伍一', side: 'A', first: true },
        { seat: 2, place: '2 号位', role: '队伍二', side: 'B' },
        { seat: 3, place: '3 号位', role: '队伍二', side: 'B' },
        { seat: 4, place: '4 号位', role: '队伍一', side: 'A' }
      ];
    }
    if (mode === 'ddz') {
      return [
        { seat: 1, place: '1 号位', role: '地主', side: 'A', first: true },
        { seat: 2, place: '2 号位', role: '农民', side: 'B' },
        { seat: 3, place: '3 号位', role: '农民', side: 'B' }
      ];
    }
    return [
      { seat: 1, place: '1 号位', first: true },
      { seat: 2, place: '2 号位' }
    ];
  }

  /** 选将顺序：先势力后登场（与选将界面同一个口径） */
  function allChars() {
    const list = Object.keys(SGS.Characters || {}).map((k) => SGS.Characters[k]);
    return (typeof SGS.sortByFaction === 'function') ? SGS.sortByFaction(list) : list;
  }
  function charOf(id) { return (SGS.Characters || {})[id] || null; }
  function nameOf(c) { return (c && (c.displayName || c.name)) || ''; }
  /** 技能名一行（选将界面用 skill.titles 展示双技能，这里同源） */
  function skillLineOf(c) {
    if (!c || !c.skill) return '';
    return c.skill.titles || c.skill.name || '';
  }

  /* ---------------- 状态 ---------------- */

  /** 每个模式记住上一次的配置（面板反复开合不必每次重选） */
  let state = null;

  function defaultRows(mode, count) {
    const chars = allChars();
    return seatsOf(mode, count).map((s, i) => Object.assign({}, s, {
      charId: chars[i] ? chars[i].id : '',
      isHuman: i === 0
    }));
  }

  /** 打开面板（沿用上次同模式配置） */
  function open(ui, mode) {
    const m = (mode || (ui && ui._pickMode) || '1v1');
    if (ui && ui._pickNetInfo) {           // 联机选将中：演武是单机功能
      if (ui.showModeToast) ui.showModeToast('联机对局中不能使用演武');
      return null;
    }
    if (!state || state.mode !== m) {
      state = { mode: m, rows: defaultRows(m, 5), editing: 0, faction: '全', query: '', msg: '' };
      if (m === 'junzheng') state.count = 5;
    }
    // 每次打开都回到「全 + 空搜索」，不带着上次的关键词进面板
    state.faction = '全';
    state.query = '';
    render(ui);
    const panel = $('sandbox-panel');
    if (panel && panel.classList) panel.classList.remove('hidden');
    return state;
  }

  function close(ui) {
    const panel = $('sandbox-panel');
    if (!panel) return;
    if (panel.classList) panel.classList.add('hidden');
    panel.innerHTML = '';
  }

  function rowOf(seat) {
    if (!state) return null;
    return state.rows.find((r) => Number(r.seat) === Number(seat)) || null;
  }
  function indexOfSeat(seat) {
    if (!state) return -1;
    return state.rows.findIndex((r) => Number(r.seat) === Number(seat));
  }

  /**
   * 给某个号位换武将。同一局里不可重复 —— 返回 {ok, reason}，由界面给出提示。
   */
  function setChar(seat, charId) {
    const row = rowOf(seat);
    const c = charOf(charId);
    if (!row) return { ok: false, reason: '没有这个号位' };
    if (!c) return { ok: false, reason: '未知武将' };
    const dup = state.rows.find((r) => r !== row && r.charId === charId);
    if (dup) return { ok: false, reason: '「' + nameOf(charOf(charId)) + '」已在 ' + dup.place };
    row.charId = charId;
    return { ok: true };
  }

  /** 「你」是单选：点哪个号位，真人就在哪个号位，其余全部交给 AI */
  function setHuman(seat) {
    const row = rowOf(seat);
    if (!row) return false;
    state.rows.forEach((r) => { r.isHuman = (r === row); });
    state.editing = indexOfSeat(seat);
    return true;
  }

  /**
   * ★ 军争：切换五人局 / 八人局。
   *   已有号位保留武将 / 真人 / 自定义身份；新增号位从默认身份表补齐并
   *   从未使用的武将里续选；缩容时若「你」被裁掉，真人回到 1 号位。
   */
  function setCount(count) {
    if (!state || state.mode !== 'junzheng') return false;
    const n = jzCount(count);
    if (state.rows.length === n) { state.count = n; return true; }
    const oldBySeat = {};
    state.rows.forEach((r) => { oldBySeat[r.seat] = r; });
    const used = [];
    const rows = seatsOf('junzheng', n).map((s) => {
      const old = oldBySeat[s.seat];
      if (!old) return Object.assign({}, s, { charId: '', isHuman: false });
      const identity = JZ_ROLE_NAME[old.identity] ? old.identity : s.identity;
      if (old.charId) used.push(old.charId);
      return Object.assign({}, s, {
        charId: old.charId, isHuman: !!old.isHuman,
        identity: identity, role: JZ_ROLE_NAME[identity], side: campOfRole(identity)
      });
    });
    const pool = allChars().map((c) => c.id).filter((id) => used.indexOf(id) < 0);
    let k = 0;
    rows.forEach((r) => {
      if (!r.charId && k < pool.length) {
        r.charId = pool[k++];
        used.push(r.charId);
      }
    });
    if (!rows.some((r) => r.isHuman)) rows[0].isHuman = true;
    state.rows = rows;
    state.count = n;
    if (state.editing >= rows.length) state.editing = 0;
    return true;
  }

  /**
   * ★ 军争：设置某号位的身份。1 号位固定主公（不可改），其余号位只能在
   *   忠臣 / 反贼 / 内奸之间切换（主公只能在 1 号位）。
   */
  function setIdentity(seat, role) {
    if (!state || state.mode !== 'junzheng') {
      return { ok: false, reason: '仅军争演武可设置身份' };
    }
    const row = rowOf(seat);
    if (!row) return { ok: false, reason: '没有这个号位' };
    if (!JZ_ROLE_NAME[role]) return { ok: false, reason: '未知身份' };
    if (Number(row.seat) === 1) {
      return role === 'lord'
        ? { ok: true }
        : { ok: false, reason: '1 号位固定为主公' };
    }
    if (role === 'lord') return { ok: false, reason: '主公只能在 1 号位' };
    row.identity = role;
    row.role = JZ_ROLE_NAME[role];
    row.side = campOfRole(role);
    return { ok: true };
  }

  /** 随机 AI 武将（保留真人的选择，AI 之间不重复） */
  function randomizeAi(rng) {
    if (!state) return;
    const rand = typeof rng === 'function' ? rng : Math.random;
    const used = state.rows.filter((r) => r.isHuman).map((r) => r.charId);
    const pool = allChars().map((c) => c.id).filter((id) => used.indexOf(id) < 0);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    }
    let k = 0;
    state.rows.forEach((r) => {
      if (r.isHuman) return;
      if (k < pool.length) r.charId = pool[k++];
    });
  }

  /** 面板状态 → 建局用的 roster（{ charId, seat, isHuman }） */
  function rosterOf(st) {
    const s = st || state;
    if (!s) return [];
    return s.rows.map((r) => {
      const out = { charId: r.charId, seat: r.seat, isHuman: !!r.isHuman };
      if (s.mode === 'junzheng') out.identity = r.identity;
      return out;
    });
  }

  /** 配置是否可开局（武将齐全 + 恰好一个真人） */
  function canStart(st) {
    const s = st || state;
    if (!s || !s.rows || !s.rows.length) return false;
    if (s.mode === 'junzheng') {
      if (s.rows.length !== 5 && s.rows.length !== 8) return false;
      if (s.rows.some((r) => !JZ_ROLE_NAME[r.identity])) return false;
      const lords = s.rows.filter((r) => r.identity === 'lord');
      if (lords.length !== 1 || Number(lords[0].seat) !== 1) return false;
    }
    if (s.rows.some((r) => !charOf(r.charId))) return false;
    return s.rows.filter((r) => r.isHuman).length === 1;
  }

  /**
   * 内置开局：收起选将层 / 主界面，按 roster 建局并跑主循环。
   * @param {SGS.UI} ui
   * @param {object} [st]  面板状态（缺省用当前 state）
   * @param {object} [opts] { dryRun: true } = 只建局不 bind / run（自测用）
   * @returns {?SGS.Game}
   */
  function startWith(ui, st, opts) {
    const s = st || state;
    if (!ui || !canStart(s)) return null;
    const mode = s.mode;
    const roster = rosterOf(s);
    const human = roster.find((r) => r.isHuman) || roster[0];
    // ★ 演武从军争设置页(#jz-setup)直接开局时，取消仍挂起的设置等待：
    //   否则原 startJunzheng 流程的 Promise 永远悬着、jzBusy 一直是 true，
    //   之后「重开 → 返回主界面 → 军争」点军争会被直接忽略并露出战场残影。
    if (ui && typeof ui.cancelJunzhengSetup === 'function') {
      try { ui.cancelJunzhengSetup(); } catch (e) { /* 忽略 */ }
    }
    close(ui);
    ['start-screen', 'mode-screen', 'jz-setup', 'jz-pick'].forEach((id) => {
      const el = $(id);
      if (el && el.classList) el.classList.add('hidden');
    });
    if (!(opts && opts.dryRun)) {
      // 这次点击是真实用户手势，允许音频自动播放（缺失 / 被拒都静默处理）
      try { if (SGS.Audio && SGS.Audio.startBgm) SGS.Audio.startBgm(); }
      catch (e) { /* 音频不可用不影响开局 */ }
    }
    const game = new SGS.Game(ui, human.charId, { mode, roster });
    if (opts && opts.dryRun) return game;
    ui.bindGame(game);
    ui.render(game);
    ui.refreshActions();
    game.run();      // 内部一直循环到分出胜负
    return game;
  }

  /* ---------------- 面板渲染 ---------------- */

  function headHTML() {
    const mode = state.mode;
    return '<div class="sb-shell">' +
      '<header class="sb-head">' +
        '<div class="sb-head-main">' +
          '<div class="sb-kicker">DRILL &nbsp;/&nbsp; 演武</div>' +
          '<h2 class="sb-title">自定义对局' +
            '<span class="sb-mode">' + esc(MODE_LABEL[mode] || '单挑') + '</span></h2>' +
          '<p class="sb-sub">' + esc(modeRuleText(mode)) + '</p>' +
        '</div>' +
        '<button id="sb-close" class="sb-close" type="button" aria-label="关闭">✕</button>' +
      '</header>';
  }

  /** 各模式的「身份 / 阵营」说明：号位决定阵营，面板不另设开关 */
  function modeRuleText(mode) {
    if (mode === 'junzheng') {
      return '1 号位固定为主公（体力上限 +1、初始体力 +1，主公技生效）· 其余号位可指定忠臣 / 反贼 / 内奸 · 身份暗置，阵亡时亮出';
    }
    if (mode === '2v2') {
      return '1 / 4 号位同属队伍一，2 / 3 号位同属队伍二 · 1 号位先手，4 号位起手多摸一张';
    }
    if (mode === 'ddz') {
      return '1 号位为地主（体力上限 +1、初始体力 +1，得【飞扬】【跋扈】）· 2 / 3 号位为农民（得【共苦】）';
    }
    return '1 号位先手，2 号位后手 · 一方阵亡即分出胜负';
  }

  /**
   * 武将卡面：**复用选将界面同一个生成器**（`ui.pickHeroHTML`）—— 立绘、势力纯文字、
   * 竖排名字、体力圆点，两处外观完全一致。
   * ★ 演武只挑武将、不展示角色介绍 → 传 `noInfo`，卡面不生成 `.hero-info`
   *   浮层（也不绑长按），卡片下方不必再为介绍留空间。
   * 没有真界面（自测 / 极简环境）时退化成同结构的简版卡面，DOM 契约不变。
   */
  function cardHTML(ui, c, cls) {
    if (!c) return '';
    if (ui && typeof ui.pickHeroHTML === 'function') {
      return ui.pickHeroHTML(c, { cls: cls, noInfo: true });
    }
    const faction = c.faction || '群';
    const shown = nameOf(c);
    const form = c.form || '';
    return '<div class="hero-card pick-hero' + (cls ? ' ' + cls : '') + '"' +
      ' data-id="' + esc(c.id) + '"' +
      ' data-faction="' + esc(faction) + '"' +
      ' style="--name-scale:' + (1 / (Math.max(1, shown.length) + (form ? 1 : 0))).toFixed(4) +
      ';--hp-pips:' + Math.max(1, c.maxHp || 1) + '">' +
      '<div class="hero-faction" data-faction="' + esc(faction) + '">' + esc(faction) + '</div>' +
      '<div class="hero-name">' +
        (form ? '<span class="hero-form">' + esc(form) + '</span>' : '') +
        esc(shown) + '</div>' +
      '<div class="hero-hp">' + esc(c.maxHp || '?') + '/' + esc(c.maxHp || '?') + '</div>' +
    '</div>';
  }

  /** 军争：五人局 / 八人局切换条（仅军争演武显示） */
  function countBarHTML() {
    if (!state || state.mode !== 'junzheng') return '';
    return '<div class="sb-counts">' +
      [5, 8].map((n) =>
        '<button class="sb-count' + (state.rows.length === n ? ' active' : '') +
        '" data-count="' + n + '" type="button">' + (n === 5 ? '五人局' : '八人局') + '</button>'
      ).join('') +
    '</div>';
  }

  /** 军争：号位身份选择（1 号位固定主公；其余可切忠臣 / 反贼 / 内奸） */
  function jzIdentHTML(r) {
    if (Number(r.seat) === 1) {
      return '<div class="sb-idents" data-seat="1">' +
        '<span class="sb-ident-label">身份</span>' +
        '<span class="sb-ident on sb-ident-lord sb-ident-fixed"' +
          ' title="主公固定 1 号位">主公</span>' +
      '</div>';
    }
    const cur = r.identity || 'rebel';
    return '<div class="sb-idents" data-seat="' + r.seat + '">' +
      '<span class="sb-ident-label">身份</span>' +
      ['loyal', 'rebel', 'renegade'].map((k) =>
        '<button class="sb-ident sb-ident-' + k + (cur === k ? ' on' : '') +
        '" data-seat="' + r.seat + '" data-role="' + k + '" type="button"' +
        ' title="设为' + esc(JZ_ROLE_NAME[k]) + '">' + esc(JZ_ROLE_NAME[k]) + '</button>'
      ).join('') +
    '</div>';
  }

  function rowsHTML(ui) {
    const jz = state.mode === 'junzheng';
    return '<div class="sb-rows">' + countBarHTML() + state.rows.map((r, i) => {
      const c = charOf(r.charId);
      const skills = skillLineOf(c);
      return '<div class="sb-row' + (i === state.editing ? ' active' : '') +
          (r.isHuman ? ' mine' : '') + '" data-seat="' + r.seat + '">' +
        '<div class="sb-row-top">' +
          '<span class="sb-place">' + esc(r.place) + '</span>' +
          (!jz && r.role
            ? '<span class="sb-role sb-side-' + esc(r.side || '') + '">' + esc(r.role) + '</span>'
            : '') +
          (r.first ? '<span class="sb-first">先手</span>' : '') +
          '<button class="sb-who' + (r.isHuman ? ' me' : '') + '" data-seat="' + r.seat +
            '" type="button" title="点一下把「你」换到这个号位">' +
            (r.isHuman ? '你' : 'AI') + '</button>' +
        '</div>' +
        (jz ? jzIdentHTML(r) : '') +
        '<div class="sb-row-main">' +
          cardHTML(ui, c, 'sb-mini') +
          '<span class="sb-name">' + esc(nameOf(c) || '未选择') +
            '<i>' + esc(skills || (c ? (c.faction || '群') + ' · ' + (c.maxHp || '?') + ' 体力' : '')) +
            '</i></span>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>';
  }

  /** 当前筛选 / 搜索下的武将（关键词与选将界面同一口径：SGS.matchesCharQuery） */
  function filteredChars() {
    const q = String(state.query || '').trim();
    return allChars().filter((c) => {
      if (state.faction !== '全' && (c.faction || '群') !== state.faction) return false;
      return SGS.matchesCharQuery ? SGS.matchesCharQuery(c, q) : true;
    });
  }

  /** 武将网格的内容（筛选为空时给一张「清空筛选」的空态） */
  function slotsHTML(ui) {
    const seats = state.rows;
    const editing = seats[state.editing] || seats[0];
    const usedBy = (id) => seats.find((r) => r.charId === id);
    const chars = filteredChars();
    if (!chars.length) {
      const cond = [
        state.faction !== '全' ? '势力「' + state.faction + '」' : '',
        String(state.query || '').trim() ? '关键词「' + String(state.query).trim() + '」' : ''
      ].filter(Boolean).join(' · ');
      return '<div class="sb-empty">' +
        '<div class="sb-empty-mark">✦</div>' +
        '<p>没有符合条件的武将' + (cond ? '（' + esc(cond) + '）' : '') + '</p>' +
        '<button id="sb-reset" class="sb-empty-reset" type="button">清空筛选</button>' +
      '</div>';
    }
    return chars.map((c) => {
      const owner = usedBy(c.id);
      const on = owner && editing && owner.seat === editing.seat;
      const used = owner && !on;
      // ★ 与选将界面同款角色框（.hero-card.pick-hero）；号位角标贴在框下沿
      return '<div class="sb-slot pick-slot' + (on ? ' on' : '') + (used ? ' used' : '') +
        '" data-id="' + esc(c.id) + '">' +
        cardHTML(ui, c, 'sb-hero') +
        (owner ? '<span class="sb-badge">' + esc(owner.place) +
          (owner.isHuman ? ' · 你' : '') + '</span>' : '') +
      '</div>';
    }).join('');
  }

  /**
   * 搜索框 + 势力筛选：**直接复用选将界面的 .pick-tools / .pick-search / .pf-btn**，
   * 两处外观（含势力色圆点、active 高亮）完全一致，只是宽度撑满右栏。
   */
  function pickToolsHTML() {
    const q = String(state.query || '');
    return '<div class="pick-tools">' +
      '<label class="pick-search' + (q.trim() ? ' has-query' : '') +
        '" id="sb-search-wrap">' +
        '<span class="pick-search-ico" aria-hidden="true"></span>' +
        '<input id="sb-search" class="pick-search-input" type="search"' +
          ' placeholder="搜索武将 / 称号 / 技能" autocomplete="off" spellcheck="false"' +
          ' value="' + esc(q) + '">' +
        '<button id="sb-search-clear" class="pick-search-clear" type="button"' +
          ' aria-label="清空搜索">×</button>' +
      '</label>' +
      '<div class="pick-factions" id="sb-factions">' + FACTIONS.map((f) =>
        '<button class="pf-btn' + (state.faction === f ? ' active' : '') +
        '" data-faction="' + esc(f) + '" type="button">' + esc(f) + '</button>'
      ).join('') + '</div>' +
    '</div>';
  }

  function gridHTML(ui) {
    const editing = state.rows[state.editing] || state.rows[0];
    return '<section class="sb-pick">' +
      '<div class="sb-pick-head">' +
        '<span class="sb-pick-title">为 <b id="sb-pick-editing">' +
          esc(editing ? editing.place : '') + '</b> 选择武将</span>' +
        pickToolsHTML() +
      '</div>' +
      '<div id="sb-grid" class="sb-grid">' + slotsHTML(ui) + '</div>' +
    '</section>';
  }

  /**
   * 只重绘「武将网格」这一块：搜索框每敲一个字都全量重绘面板会把输入框
   * 整个换掉（丢焦点、光标跳位、中文输入法打断），所以打字 / 切势力时
   * 只换 `#sb-grid` 的内容，并同步标题、按钮高亮、清空按钮显隐。
   */
  function renderGrid(ui) {
    if (!state) return;
    const editing = state.rows[state.editing] || state.rows[0];
    const title = $('sb-pick-editing');
    if (title) title.textContent = editing ? editing.place : '';
    const box = $('sb-grid');
    if (box) {
      box.innerHTML = slotsHTML(ui);
      box.scrollTop = 0;
    }
    const wrap = $('sb-search-wrap');
    if (wrap && wrap.classList) {
      wrap.classList.toggle('has-query', !!String(state.query || '').trim());
    }
    const bar = $('sb-factions');
    if (bar && typeof bar.querySelectorAll === 'function') {
      Array.prototype.forEach.call(bar.querySelectorAll('.pf-btn'), (b) => {
        if (!b || !b.classList) return;
        b.classList.toggle('active',
          !!(b.dataset && b.dataset.faction === state.faction));
      });
    }
  }

  function footHTML() {
    return '<footer class="sb-foot">' +
      '<span id="sb-hint" class="sb-hint">' + esc(state.msg || hintDefault()) + '</span>' +
      '<div class="sb-foot-btns">' +
        '<button id="sb-random" class="btn tiny" type="button">随机 AI 武将</button>' +
        '<button id="sb-cancel" class="btn" type="button">取消</button>' +
        '<button id="sb-start" class="btn primary" type="button"' +
          (canStart() ? '' : ' disabled') + '>开始对局 →</button>' +
      '</div>' +
    '</footer>';
  }

  function render(ui) {
    const panel = $('sandbox-panel');
    if (!panel || !state) return;
    const grid = $('sb-grid');
    const keepTop = grid ? grid.scrollTop : 0;
    panel.innerHTML = headHTML() + '<div class="sb-body">' +
      rowsHTML(ui) + gridHTML(ui) + '</div>' + footHTML();
    const next = $('sb-grid');
    if (next) next.scrollTop = keepTop;
    // ★ 演武不展示角色介绍：卡面里没有 `.hero-info`，也就不绑长按浮层。
    // 提示语（「该武将已在 2 号位」这类）自动淡出：2.2s 后清掉并重绘一次
    if (state._msgTimer && typeof clearTimeout === 'function') clearTimeout(state._msgTimer);
    state._msgTimer = null;
    if (state.msg && typeof setTimeout === 'function') {
      state._msgTimer = setTimeout(() => {
        if (!state) return;
        state.msg = '';
        const p = $('sandbox-panel');
        if (!p || !p.classList || p.classList.contains('hidden')) return;
        // ★ 只把提示行改回默认文案：整层重绘会把搜索框整个换掉，
        //   万一用户这时正在输入（中文输入法），光标 / 候选词都会被打断。
        const hint = $('sb-hint');
        if (hint) hint.textContent = hintDefault();
      }, 2200);
    }
  }

  /* ---------------- 事件（面板内容每次重绘，一律用委托） ---------------- */

  function onClick(ui, e) {
    const t = e && e.target;
    if (!t || typeof t.closest !== 'function' || !state) return;
    if (t.closest('#sb-close') || t.closest('#sb-cancel')) { close(ui); return; }
    if (t.closest('#sb-start')) { startWith(ui); return; }
    if (t.closest('#sb-random')) { randomizeAi(); state.msg = ''; render(ui); return; }
    // 清空搜索：只重绘网格（输入框本身不动，焦点留在框里）
    if (t.closest('#sb-search-clear')) {
      state.query = '';
      const input = $('sb-search');
      if (input) input.value = '';
      renderGrid(ui);
      if (input && typeof input.focus === 'function') input.focus();
      return;
    }
    // 空态里的「清空筛选」：势力与关键词一起复位
    if (t.closest('#sb-reset')) {
      state.query = '';
      state.faction = '全';
      const input = $('sb-search');
      if (input) input.value = '';
      renderGrid(ui);
      return;
    }
    // 势力筛选：直接复用选将界面的 .pf-btn（顺序 / 样式同源）
    const fb = t.closest('.pf-btn');
    if (fb) { state.faction = fb.dataset.faction || '全'; renderGrid(ui); return; }
    // ★ 军争：人数切换 / 号位身份选择
    const cbtn = t.closest('.sb-count');
    if (cbtn) {
      setCount(Number(cbtn.dataset && cbtn.dataset.count));
      state.msg = '';
      render(ui);
      return;
    }
    const ibtn = t.closest('.sb-ident');
    if (ibtn && ibtn.dataset && ibtn.dataset.role) {
      const res = setIdentity(ibtn.dataset.seat, ibtn.dataset.role);
      state.msg = res.ok ? '' : res.reason;
      render(ui);
      return;
    }
    const who = t.closest('.sb-who');
    if (who) { setHuman(who.dataset.seat); state.msg = ''; render(ui); return; }
    const row = t.closest('.sb-row');
    if (row) {
      state.editing = Math.max(0, indexOfSeat(row.dataset.seat));
      state.msg = '';
      render(ui);
      return;
    }
    const cell = t.closest('.sb-slot');
    if (cell) {
      const editing = state.rows[state.editing] || state.rows[0];
      const res = setChar(editing.seat, cell.dataset.id);
      state.msg = res.ok ? '' : res.reason;
      render(ui);
    }
  }

  /**
   * 挂到 UI 上（只绑一次）：选将界面右上角的「演武」按钮 + 面板内的事件委托。
   * 由 main.js 在 `ui.init()` 之后调用。
   */
  /** 搜索框输入：实时筛选，只重绘网格那一块（保住焦点与光标） */
  function onInput(ui, e) {
    const t = e && e.target;
    if (!t || t.id !== 'sb-search' || !state) return;
    state.query = String(t.value || '');
    const wrap = $('sb-search-wrap');
    if (wrap && wrap.classList) {
      wrap.classList.toggle('has-query', !!state.query.trim());
    }
    renderGrid(ui);
  }

  function attach(ui) {
    const btn = $('btn-sandbox');
    if (btn && typeof btn.addEventListener === 'function' && !btn._sbBound) {
      btn._sbBound = true;
      btn.addEventListener('click', () => open(ui));
    }
    // ★ 军争设置页右上角的「演武」按钮：打开时固定按军争面板渲染
    const jzBtn = $('btn-jz-sandbox');
    if (jzBtn && typeof jzBtn.addEventListener === 'function' && !jzBtn._sbBound) {
      jzBtn._sbBound = true;
      jzBtn.addEventListener('click', () => open(ui, 'junzheng'));
    }
    const panel = $('sandbox-panel');
    if (panel && typeof panel.addEventListener === 'function' && !panel._sbBound) {
      panel._sbBound = true;
      panel.addEventListener('click', (e) => onClick(ui, e));
      // ★ 搜索框是「边打边筛」：input 事件单独挂；输入框不在每次重绘的范围内
      //   （只换 #sb-grid），所以光标 / 输入法状态不会被清掉。
      panel.addEventListener('input', (e) => onInput(ui, e));
    }
    // Esc 收起面板（面板是整层覆盖，只留一个 ✕ 不够顺手）
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' &&
        !document._sbEscBound) {
      document._sbEscBound = true;
      document.addEventListener('keydown', (e) => {
        if (!e || (e.key !== 'Escape' && e.key !== 'Esc')) return;
        const p = $('sandbox-panel');
        if (p && p.classList && !p.classList.contains('hidden')) close(ui);
      });
    }
  }

  SGS.Sandbox = {
    MODE_LABEL: MODE_LABEL,
    seatsOf: seatsOf,
    allChars: allChars,
    defaultRows: defaultRows,
    rosterOf: rosterOf,
    canStart: canStart,
    setChar: setChar,
    setHuman: setHuman,
    setCount: setCount,
    setIdentity: setIdentity,
    JZ_ROLE_NAME: JZ_ROLE_NAME,
    randomizeAi: randomizeAi,
    open: open,
    close: close,
    render: render,
    startWith: startWith,
    attach: attach,
    /** 当前面板状态（自测 / 调试用） */
    peek: function () { return state; },
    /** 直接塞一份状态（自测用，免去 DOM 操作） */
    _setState: function (st) { state = st; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
