/**
 * characters/wuxian-zu.js
 * 【蜀·族】吴苋 —— 体力 3，女，族「陈留吴氏」，称号「庄姝晏晏」，
 * 技能「移荣 / 贵相 / 穆荫」。
 *
 * ★「（族）」是形态不是名字：角色名照常写「吴苋」；族属性写在 char.clan，
 *   立绘 assets/characters/SHU-ZU-WuXian.webp，语音前缀 SHU-ZU-WuXian。
 *
 * 技能契约（与用户逐条确认口径）：
 *
 *   移荣（出牌阶段限两次，主动技）
 *     · 「出牌阶段限两次」= **每个出牌阶段**各限两次（【贵相】改出的额外
 *       出牌阶段同样走 Game.phasePlay → onPlayPhaseStart 清 yirongCount）。
 *     · 发动条件：本出牌阶段未用满 2 次，且**当前手牌数 ≠ 当前手牌上限**
 *       （恰好相等时不能发动）。
 *     · 方向按手牌多少自动定，方向与上限变化**一一对应**：
 *         手牌 < 上限 → 将手牌摸至**原**手牌上限，然后你手牌上限 -1；
 *         手牌 > 上限 → 将手牌弃至**原**手牌上限（真人自选弃哪几张手牌），
 *                       然后你手牌上限 +1。
 *     · 先摸/弃至旧上限，再改上限；上限修正**永久保留**（跨回合有效，
 *       记在 player.handLimitExtra，与穆荫的 +1 同一池子叠加，最低 0）。
 *     · 每用一次方向自然翻转：摸后手牌 = 旧上限、上限 -1（手牌比上限多 1 张）；
 *       弃后手牌 = 旧上限、上限 +1（手牌比上限少 1 张）。同阶段连用两次上限
 *       回到原位：「先摸后弃 1 张」净赚（上限-手牌-1）张；「先弃溢出再摸 1 张」
 *       把溢出的牌滤成一张新牌。
 *     · 角色介绍（desc）保持原稿不变。
 *
 *   贵相（锁定技）
 *     · 你回合内第 X 个阶段改为出牌阶段（X 为**进入该阶段前那一刻**的实时
 *       手牌上限）。
 *     · 「第 X 个阶段」按**本回合实际依次出现、进行的阶段**计数（用户确认）：
 *         被跳过的阶段**不计入**（兵粮寸断跳过的摸牌阶段、乐不思蜀跳过的
 *         出牌阶段既不占序号、也不再被贵相替换）；
 *         额外阶段**计入**（如魔吕布【夺炁】的额外出牌阶段就是其回合第 1 个
 *         阶段，且那一回合只有这一个阶段）。
 *       Game.runTurn 只在阶段真正执行时递增实际阶段计数；Game.extraPlayTurn
 *       以「第 1 个阶段（出牌阶段）」参与 replacePhaseKey 询问。
 *     · X 在 1~6 内且该序号原阶段不是出牌阶段时：原阶段**完全不执行**
 *       （准备/判定/摸牌/弃牌/结束被替换则不触发其阶段钩子、不结算判定区、
 *       不摸牌、不弃牌、不结束），直接执行 Game.phasePlay（正常清出牌
 *       阶段限次、触发 onPlayPhaseStart，this.phase = 'play'）。
 *     · X < 1 或 X > 6 时不替换任何阶段（不额外追加第 7 个阶段）。
 *     · 常驻档位（无跳过时）：上限 1→准备 / 2→判定 / 3→摸牌 / 5→弃牌 /
 *       6→结束 改为出牌阶段；上限 4（就是出牌阶段本身，或 0、≥7）不替换。
 *     · 乐 / 兵口径：判定阶段被替换 → 乐不思蜀 / 兵粮寸断 / 闪电不判定；
 *       兵粮寸断的 skipDraw 跳过的摸牌阶段不计序、也不被替换（上限等于其
 *       序号时不会再把摸牌阶段改成出牌阶段）；乐不思蜀的 skipPlay 跳过遇到
 *       的第一个出牌阶段并消耗（包括贵相改出的出牌阶段，被跳过的同样不计序）。
 *     · 回合内移荣改上限只影响之后未进入的阶段。
 *
 *   穆荫（宗族技，独立模块 js/clanskills/muyin.js → SGS.MuYin）
 *     · 吴苋**自己回合开始时**（runTurn 翻面跳过判断之后、六个阶段之前，
 *       故即使第 1 阶段被贵相改成出牌阶段也照常触发；翻面跳过回合不触发）
 *       可发动一次。
 *     · 目标：一名**手牌上限严格小于全场存活角色最大手牌上限**的同族
 *       （char.clan 相同）存活角色，**含吴苋自己**；并列最大也算「为全场
 *       最大」不能选。没有合法目标时不询问。
 *     · 效果：目标手牌上限永久 +1（累加进 target.handLimitExtra）。
 *
 * 移荣 AI（与贵相联动的上限规划，详见下方 planYirong 注释）：
 *     · 长期目标：把上限稳在 5（贵相把弃牌阶段改成出牌阶段：不弃牌 + 第二个
 *       出牌阶段）；6 次之（结束阶段改出牌）；4 = 白板；3 = 摸牌阶段被改成
 *       出牌的「无摸牌陷阱」；≥7 不再触发贵相。
 *     · 成对引擎：连用两次上限回原位，手牌补到上限-1（或换掉最差 1 张）；
 *       单次只用于爬升 / 离开坏档（5→6、6→5、4→5、3→4、2→3、1→2、≥7 降档）。
 *     · 5 档正在「第 5 阶段（原弃牌）」的出牌阶段且手牌 > 5：单弃 1 张升 6，
 *       让紧随其后的第 6 阶段（原结束）也被贵相改成出牌阶段（白赚一个阶段）；
 *       6 档手牌 < 6 时单摸回 5（补满手牌）。第 5 阶段的出牌阶段里若已是 6 档
 *       先不摸回来，等第 6 阶段（出牌）再摸。
 *     · L < 4 一律升档（不再看穆荫能不能接力）：手牌 > 上限就单弃 +1；
 *       手牌不够就成对补到上限-1 原地攒着，不再单摸降档。
 *     · 用牌前（通用 step 0 主动技循环）只发单次改上限；弃牌方向手牌 > 上限+1
 *       时先不发动，由 aiHandFloor 保留线（上限+1）交 AI.useCards 先把牌用到
 *       上限+1 张，再弃 1 张；成对补牌留到用牌后（AI.useWuxianYirong 带
 *       `{afterCards:true}`，两发连打不插用牌）。
 *     · 穆荫 AI（SGS.MuYin.aiPickTarget）：上限 ≥5 不再给自己 +1；上限 2 且
 *       全场最大上限 ≤3 也不给自己（升 3 会卡进无摸牌陷阱）；其余优先自己。
 *
 * 语音预设（assets/voices/，登记 SKILL_PINYIN 后放进文件即自动探测生效，
 * 编号从 0 连续，多段随机；当前未放素材，探测失败静默跳过）：
 *   SHU-ZU-WuXian_YiRong0.webm / _GuiXiang0.webm / _MuYin0.webm /
 *   SHU-ZU-WuXian_ZhenWang.webm
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  const data = {
    id: 'wuxian-zu',
    name: '吴苋',
    displayName: '吴苋',
    form: '族',               // ★ 形态名：角色框内写在「吴苋」前面
    title: '庄姝晏晏',
    faction: '蜀',
    clan: '陈留吴氏',
    image: 'SHU-ZU-WuXian.webp',   // 全前缀立绘（语音 voiceBase 同源 → SHU-ZU-WuXian）
    maxHp: 3,
    avatar: '苋',
    gender: 'female'
  };

  /* ── 移荣 ─────────────────────────────────────────────────── */

  function yirongUsable(player) {
    if (!player || player.dead) return false;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('移荣')) return false;
    if ((player.yirongCount || 0) >= 2) return false;
    return (player.hand || []).length !== player.handLimit;
  }

  async function runYirong(game, player) {
    if (!player || player.dead || game.over || !yirongUsable(player)) return false;
    const limitBefore = player.handLimit;
    const handBefore = (player.hand || []).length;
    // ★ 一一对应：摸牌（手牌 < 上限）→ 上限 -1；弃牌（手牌 > 上限）→ 上限 +1
    const dir = handBefore < limitBefore ? 'draw' : 'discard';
    const delta = dir === 'draw' ? -1 : 1;
    const moveN = Math.abs(handBefore - limitBefore);

    // ① 弃至上限：先选好要弃的手牌（真人取消 = 不发动、不扣次数、不播报）
    let discardCards = [];
    if (dir === 'discard') {
      const hand = (player.hand || []).slice();
      let ids = null;
      if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
        const res = await game.ui.waitPick(player, game, {
          need: moveN,
          minPick: moveN,
          maxPick: moveN,
          allowEquip: false,
          confirmLabel: '弃置',
          cancelLabel: '不发动',
          hint: '【移荣】：请点选 ' + moveN + ' 张手牌弃置（弃至手牌上限 ' +
            limitBefore + ' 张），再点下方操作区的【弃置】确认。'
        });
        ids = Array.isArray(res) ? res.slice() : (res ? [res] : []);
        ids = ids.filter((id) => hand.some((c) => c.id === id));
        if (ids.length < moveN) return false;   // 玩家取消：不发动
      } else {
        const raw = (game.ai && typeof game.ai.pickDiscards === 'function')
          ? game.ai.pickDiscards(player, moveN) : [];
        ids = (Array.isArray(raw) ? raw : []).filter(
          (id) => hand.some((c) => c.id === id));
        hand.forEach((c) => {
          if (ids.length < moveN && ids.indexOf(c.id) < 0) ids.push(c.id);
        });
        ids = ids.slice(0, moveN);
      }
      discardCards = ids.map((id) => hand.find((c) => c.id === id)).filter(Boolean);
      if (discardCards.length < moveN) return false;
    }

    // ② 正式发动：计次、播报、先摸/弃至旧上限
    player.yirongCount = (player.yirongCount || 0) + 1;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '移荣');

    if (dir === 'draw') {
      if (moveN > 0) await game.drawCards(player, moveN);
      log(player.name + ' 发动【移荣】，将手牌摸至手牌上限（摸 ' + moveN + ' 张）。', 'sys');
    } else {
      if (discardCards.length && typeof game.presentCards === 'function') {
        await game.presentCards(discardCards, player, {
          dest: 'showcase', note: '移荣弃置',
          from: player.isHuman ? undefined : 'hero'
        });
      }
      for (const card of discardCards) {
        if (game.aborted || game.over) return false;
        await game.discardConsumed(player, card, { discard: true });
      }
      log(player.name + ' 发动【移荣】，将手牌弃至手牌上限（弃置 ' +
        discardCards.length + ' 张手牌）。', 'sys');
      // 弃牌可能触发【伤逝】等手牌数钩子：先等延后队列结算完再改上限收尾
      if (typeof game.handBelowXSettled === 'function') {
        await game.handBelowXSettled();
      }
    }

    // ③ 再改上限：摸 → -1 / 弃 → +1（永久，最低 0 由 handLimit getter 统一钳制）
    if (!player.dead && !game.over) {
      player.handLimitExtra = (player.handLimitExtra || 0) + delta;
      log('【移荣】：' + player.name + ' 的手牌上限 ' + (delta > 0 ? '+1' : '-1') +
        '，当前手牌上限为 ' + player.handLimit + '。', 'sys');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      if (game.ui && typeof game.ui.refreshActions === 'function') {
        game.ui.refreshActions();
      }
    }
    return true;
  }

  /* ── 移荣 AI：手牌上限规划（与贵相联动）───────────────────────
   * 长期目标：把上限稳定在 **5**（贵相把第 5 个阶段=弃牌阶段改成出牌阶段：
   * 本回合不弃牌 + 多一个出牌阶段；6 次之=结束阶段改出牌；4=白板；≥7 不再
   * 触发贵相；3 会把摸牌阶段改成出牌阶段=没有摸牌的陷阱）。
   *
   * ★ 成对引擎：同一出牌阶段连用两次【移荣】会回到原上限 L，只动 1 张牌：
   *     h < L：① 摸到 L（上限 L-1） ② 手牌 L > L-1，弃 1 张回 L
   *            → 净赚 (L-1-h) 张（上限不变）
   *     h = L+1：① 弃 1 张回 L（上限 L+1） ② 摸 1 张回 L → 换掉最差 1 张
   *   上限 5 每回合有两个出牌阶段（第 4、5 阶段）→ 每个阶段一次成对补回 4 张，
   *   且 5 档没有弃牌阶段（手牌可无限累积）——这是 5 档强的原因。
   *
   * ★ 单次发动 = 上限 ±1：
   *     · 5→6（12-26 追加）：正在第 5 个实际阶段（原弃牌、被贵相改成出牌：
   *       game.turnPhaseSlot === 4 && turnPhaseOrdinal === 4，即没被兵/乐
   *       跳掉阶段）且手牌 > 5 时单弃 1 张升到 6 档 —— 紧随其后的第 6 阶段
   *       （原结束）于是也被改成出牌阶段，白赚一个出牌阶段；到第 6 阶段
   *       （出牌）再单摸回 5。第 4 阶段（常驻出牌）里不这么升（会把第 5
   *       阶段的弃牌替换弄丢，反而要多弃一次牌）。
   *     · 6→5：手牌 < 6 时单摸到 6 再令上限 -1（补满手牌还升级）；刚由 5
   *       升上来的那个第 5 阶段出牌阶段里先不摸（等第 6 阶段再摸）。
   *     · 4→5：手牌 > 4 时单弃到 4 再令上限 +1（这些牌弃牌阶段本来也要弃）；
   *       手牌还 ≤4（弃不了牌）时「存牌」：保留线 3，出牌阶段至少留 3 张别
   *       打空 —— 下回合摸 2 张到 5 张，就能弃 1 张（或先出牌用到 5 张）
   *       稳稳升到 5 档；
   *     · L < 4 一律升档（12-26 追加，不再看【穆荫】能不能接力）：
   *       手牌 > 上限就单弃 +1（1→2 / 2→3 / 3→4）；手牌不够就成对补到
   *       上限-1 原地攒着（3 档补到 2 张），不再单摸降回 2 档；
   *     · ≥7：不再触发贵相 —— 手牌不满时单摸降回 6/5。
   *
   * ★ 时机（AI.playPhase）：
   *     · 用牌前（通用 step 0 主动技循环，aiChoice 不带 opts.afterCards）：
   *       只发「单次改上限 / 换牌」；弃牌方向手牌 > 上限+1 时先不发动，交给
   *       aiHandFloor 保留线（上限+1）让 AI.useCards 先用到上限+1 张，再只
   *       弃 1 张；成对补牌（第一步是摸牌、要连发两次）也留到用牌后。
   *     · 用牌后（AI.useWuxianYirong，opts.afterCards = true）：所有档位照常
   *       判断，成对补牌在这里把打空的手牌补回来（两发连打不插用牌）。
   *
   * ★【穆荫】AI（js/clanskills/muyin.js aiPickTarget）：上限 ≥5 不再给自己
   *   +1（5→6 走上面第 5 阶段的单弃即可，不靠穆荫）；上限 2 且全场最大上限
   *   ≤3 也不给自己（升 3 会卡进无摸牌陷阱）；其余照旧（优先自己，其次给
   *   候选里上限最低的同族）。
   */

  /**
   * 【移荣】决策：按当前「上限 L / 手牌 h / 本阶段剩余次数 left」返回现在要
   * 连发几次（0~2）；每次方向仍由当时的 h 与 L 自动决定（摸牌或弃牌）。
   * 口径见上方头注释（5 档成对 + 第 5 阶段单弃升 6、6 档单摸、4 档存牌、
   * L < 4 一律升档、≥7 回落）。
   */
  function planYirong(game, player, L, h, left) {
    if (!left || left <= 0 || h === L) return 0;
    const pair = left >= 2;
    // 贵相阶段计数（runTurn 维护）：slot = 标准六阶段槽位（4 = 原弃牌阶段），
    // ord = 本阶段之前「实际进行」的阶段数（0 基，本阶段实际序号 = ord + 1）
    const slot = game && typeof game.turnPhaseSlot === 'number' ? game.turnPhaseSlot : -1;
    const ord = game && typeof game.turnPhaseOrdinal === 'number' ? game.turnPhaseOrdinal : -1;
    // ★ 5 档正在「第 5 个阶段（原弃牌、被贵相改成出牌）」的出牌阶段
    const onFifth = slot === 4 && ord === 4;

    if (L === 5) {
      // ★ 能上 6 直接上：单弃 1 张升 6 → 第 6 阶段（原结束）也被改成出牌阶段
      if (onFifth && h > 5) return 1;
      // 核心档位：其余只成对（补到 4 / 换 1 张）；手牌 ≥7 成对会净亏牌
      return (pair && (h <= 4 || h === 6)) ? 2 : 0;
    }
    if (L === 6) {
      if (onFifth) return 0;                     // 刚由 5 升上的 6：等第 6 阶段再摸
      return h < 6 ? 1 : 0;                      // 6 档单摸 → 5（补满手牌）
    }
    if (L === 4) {
      if (h > 4) return 1;                       // 单弃 1 张 → 5
      return pair ? 2 : 0;                       // 成对补到 3
    }
    // ★ L < 4：一律升档（不依赖穆荫）—— 手牌 > 上限就单弃 +1，否则成对补着
    if (L === 3) return h > 3 ? 1 : (pair ? 2 : 0);
    if (L === 2) return h > 2 ? 1 : (pair ? 2 : 0);
    if (L === 1) return h > 1 ? 1 : 0;           // 单弃 → 2
    if (L === 0) return h > 0 ? 1 : 0;           // 单弃 → 1
    if (L >= 7) return h < L ? 1 : 0;            // 单摸降回 6 / 5
    return 0;
  }

  /**
   * 【移荣】AI 是否发动（与 aiChoice 共用，每次调用重新规划）。
   * opts.afterCards = true：由 AI.useWuxianYirong 在 useCards 之后调用。
   * ★ 用牌前（没带 afterCards）的时机控制：
   *   · 弃牌方向且手牌 > 上限+1：先不发动，让 AI.useCards 按 aiHandFloor
   *     的保留线把牌用到上限+1 张，再只弃 1 张（用牌后才发）；
   *   · 摸牌方向但要连发两次（成对补牌）：先出牌，打空了在 useCards 之后补。
   */
  function aiWantYirong(game, player, opts) {
    if (!game || !player || player.dead || game.over) return false;
    if (!yirongUsable(player)) return false;
    const L = player.handLimit;
    const h = (player.hand || []).length;
    const left = Math.max(0, 2 - (player.yirongCount || 0));
    const n = planYirong(game, player, L, h, left);
    if (n <= 0) return false;
    if (opts && opts.afterCards) return true;
    if (h > L && h > L + 1) return false;
    if (h < L && n >= 2) return false;
    return true;
  }

  /**
   * 【移荣】用牌保留线（AI.useCards 经 action.aiHandFloor 读取）：
   *   · 4 档「存牌上 5」：手牌 ≤4（还弃不了牌）时至少留 3 张别打空 ——
   *     下回合摸 2 张到 5 张就能弃 1 张升 5（5 档是长期引擎）；
   *   · 弃牌方向、手牌 > 上限+1 且计划只弃 1 张（升一档）：返回「上限+1」，
   *     useCards 用到只剩这么多就收手，留给移荣只弃 1 张；
   *   · 其余返回 0（不保留，照常把牌用完）。
   * ★ 吃【桃】不受保留线限制（AI.useCards 的第 1 / 3.2 步不吃 canUse）。
   */
  function yirongHandFloor(game, player) {
    if (!game || !player || player.dead || game.over) return 0;
    const L = player.handLimit;
    const h = (player.hand || []).length;
    const yirong = typeof player.hasSkill === 'function'
      ? player.hasSkill('移荣') : false;
    if (yirong && L === 4 && h <= 4) return 3;   // 存牌上 5
    if (!yirongUsable(player)) return 0;
    if (h <= L + 1 || h <= L) return 0;
    const left = Math.max(0, 2 - (player.yirongCount || 0));
    if (planYirong(game, player, L, h, left) <= 0) return 0;
    return L + 1;
  }

  /* 穆荫（宗族技）：统一实现在 js/clanskills/muyin.js（SGS.MuYin） */

  const skill = {
    name: '移荣',
    titles: '移荣 · 贵相 · 穆荫',
    desc: '移荣：出牌阶段限两次，你可以将手牌摸/弃至手牌上限并令你手牌上限-1/+1。｜' +
      '贵相（锁定技）：你回合内第X个阶段改为出牌阶段（X为你的手牌上限）。｜' +
      '穆荫（宗族技）：回合开始时，你可以令一名手牌上限不为全场最大的同族角色手牌上限+1。',
    active: true,

    actions: [
      {
        name: '移荣',
        scenes: ['play'],
        once: false,            // 「出牌阶段限两次」由 player.yirongCount 管
        announce: false,        // 弃牌选完后再播（取消不响）
        // ★ AI 时机：本项不带 aiAfterCards（出牌前由通用 step 0 主动技循环经
        //   aiChoice 触发），用牌后由 AI.useWuxianYirong 再问一次；两次共用
        //   aiWantYirong 决策，每阶段最多两次由 yirongCount 兜底。成对补牌
        //   （连发两发）由 useWuxianYirong 连着打完，不插用牌。
        usable(player) {
          return yirongUsable(player);
        },
        aiChoice(game, player, scene, opts) {
          if (!game || !player) return null;
          if (!SGS.canUseSkillAction(player, '移荣', scene || 'play', game)) return null;
          return aiWantYirong(game, player, opts) ? '移荣' : null;
        },
        /** ★（AI）用牌保留线：弃牌方向先把牌用到手牌上限+1 张再发动移荣 */
        aiHandFloor(game, player) {
          return yirongHandFloor(game, player);
        },
        async run(game, player) {
          return await runYirong(game, player);
        }
      }
    ],

    /** 每次进入出牌阶段（含贵相改出的出牌阶段）重置为限两次 */
    onPlayPhaseStart(game, player) {
      if (player) player.yirongCount = 0;
    },

    /** 贵相（锁定技）：A 类钩子（player.hook），返回该序号实际要执行的阶段 key */
    replacePhaseKey(player, game, key, index) {
      if (!player || player.dead || !game || game.over) return key;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('贵相')) return key;
      if (key === 'play') return key;           // 本来就是出牌阶段（如 X=4）
      const x = player.handLimit;              // 实时读当前手牌上限
      // index = 本回合在本阶段之前「实际进行」的阶段数（被跳过的不计、额外阶段计入）
      if (x >= 1 && x <= 6 && (index + 1) === x) {
        log(player.name + ' 发动【贵相】：第 ' + (index + 1) + ' 个阶段改为出牌阶段。', 'sys');
        if (typeof game.announceSkill === 'function') game.announceSkill(player, '贵相');
        return 'play';
      }
      return key;
    },

    /** 穆荫（宗族技）：回合开始时委托给独立宗族技模块 SGS.MuYin（clanskills/muyin.js） */
    async onTurnStart(player, game) {
      if (!SGS.MuYin || typeof SGS.MuYin.run !== 'function') return false;
      return await SGS.MuYin.run(game, player);
    }
  };

  Characters['wuxian-zu'] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
