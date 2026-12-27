/**
 * characters/lusu.js
 * 【吴】鲁肃 —— 体力 3，男，称号「独断的外交家」，技能「好施 / 缔盟」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   好施（摸牌阶段，你可以）
 *     · 摸牌阶段**开始时**问一次「是否多摸两张」：真人按顶栏「好施自动发动」
 *       决定问不问；AI 按「值不值」自己判断（见 aiWantsHaoshi）。
 *       接入点：Game.phaseDraw 在本阶段摸牌前直接调 skill.onDrawPhase(game,p,need)，
 *       返回值 = 本阶段实际要摸的张数（need + 2）。
 *     · 摸完牌后若手牌数 > 5，**必须**把「一半（向下取整）」交给手牌最少的
 *       一名其他角色（并列最少时由鲁肃点一名；AI 优先队友）。
 *       接入点：Game.phaseDraw 在 drawCards 之后直接调 skill.onDrawPhaseEnd。
 *     · 交牌之后，直到**鲁肃的下回合开始**：每当鲁肃成为【杀】或普通锦囊牌的
 *       目标，该角色可以交给鲁肃一张手牌（自己选牌，可拒绝）。
 *       接入点：Game.useSha（流离转移之后、询问【闪】之前）/ Tricks.use（无懈之前）
 *       向每个目标广播 onBecomeTarget 钩子。
 *     · 状态：player.haoshiSeat = 受绑定角色的座位；受绑定角色身上挂
 *       「好施」玉牌标记（跨回合显示，鲁肃的下回合开始 / 鲁肃阵亡时清掉）。
 *       player.haoshiActive = 本摸牌阶段是否发动了好施（阶段内临时）。
 *
 *   缔盟（出牌阶段限一次）
 *     · 令**两名其他角色**交换手牌；两名角色手牌数之差必须 ≤ 鲁肃的
 *       「牌数」（手牌 + 装备区，用户口径）。
 *     · 交换之后，**出牌阶段结束时**鲁肃弃置 X 张牌，X = 两名角色**届时**的
 *       手牌数之差（结束时重算，用户口径）；牌不足 X 就弃光所有能弃的牌
 *       （手牌 + 装备区，用户口径）。
 *     · 选目标用【铁索连环】那套多人点选界面（ui.waitChainTargets，一次点两人
 *       → 点【确认】）；两人差值超出自己的牌数时提示并重新弹出，点【取消】不发动。
 *     · 接入点：Game.phasePlay 结束（任何出口，含乐不思蜀跳过）统一调
 *       skill.onPlayPhaseEnd；待弃状态记在 player.dimengPending = { seats:[a,b] }。
 *     · 结束时已阵亡的一方**按 0 张计**（用户口径）：差值照算、X 张照弃。
 *     · 交换手牌不是「获得 / 弃置」：不触发法箓类，但要补做「手牌数变为 1」
 *       与「手牌数 < 已损体力」（和衷 / 伤逝）的复查。
 *
 * 立绘 assets/characters/WU-LuSu.webp（素材后补自动生效）；
 * 语音 WU-LuSu_HaoShi0 / _DiMeng0 / _ZhenWang（探测失败静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const FACTION = '吴';
  const MARK = '好施';
  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /** 其他存活角色（不含自己；濒死中的不算） */
  function aliveOthers(game, player) {
    return ((game && game.players) || []).filter((p) => p && p !== player &&
      !p.dead && !(typeof p.isDead === 'function' && p.isDead()));
  }

  /** 手牌 + 装备区（用户口径：「你的牌数量」） */
  function myCardCount(player) {
    if (!player) return 0;
    const hand = (player.hand || []).length;
    const eq = (SGS.Equipment && typeof SGS.Equipment.count === 'function')
      ? SGS.Equipment.count(player) : 0;
    return hand + eq;
  }

  /** 友方判定：军争按 AI 的身份推断，其他模式按公开阵营 */
  function isAlly(game, player, other) {
    if (!other) return false;
    if (other === player) return true;
    if (typeof SGS.aiAlly === 'function') return !!SGS.aiAlly(game, player, other);
    if (game && game.ai && typeof game.ai.isTeammate === 'function') {
      return !!game.ai.isTeammate(player, other);
    }
    return !!(game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(player, other));
  }

  function isFoe(game, player, other) {
    if (!other || other === player) return false;
    if (game && game.ai && typeof game.ai.isEnemy === 'function') {
      return !!game.ai.isEnemy(player, other);
    }
    return !isAlly(game, player, other);
  }

  /* ── 好施 ─────────────────────────────────────────────────── */

  /**
   * AI：这一摸牌阶段要不要发动好施？
   *   · 手牌 ≤ 3：摸两张后仍 ≤ 5，白赚两张 → 一定发动；
   *   · 手牌 ≥ 4：摸完必然要交出一半，只有「手牌最少的那位是队友」才划算
   *     （交给敌人 = 资敌）。保护效果只当添头，不单独构成理由。
   */
  function aiWantsHaoshi(game, player) {
    const hand = (player.hand || []).length;
    if (hand <= 3) return true;
    const others = aliveOthers(game, player);
    if (!others.length) return false;
    const min = Math.min.apply(null, others.map((p) => (p.hand || []).length));
    const pool = others.filter((p) => (p.hand || []).length === min);
    return pool.some((p) => isAlly(game, player, p));
  }

  /** 清掉「好施」绑定（鲁肃的下回合开始 / 鲁肃阵亡 / 重新绑定时） */
  function clearHaoshi(player, game, opts) {
    if (!player) return;
    const seat = player.haoshiSeat;
    player.haoshiSeat = null;
    const owner = (seat != null && game && Array.isArray(game.players))
      ? game.players.find((p) => p && String(p.seat) === String(seat))
      : null;
    if (owner && owner.marks && owner.marks[MARK]) {
      delete owner.marks[MARK];
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    }
    if (opts && opts.log && seat != null) {
      log('【好施】：保护效果结束。', 'sys');
    }
  }

  /** 绑定「好施」保护：受绑定角色挂玉牌标记，客机靠快照里的 marks 显示 */
  function bindHaoshi(player, target, game) {
    clearHaoshi(player, game);
    player.haoshiSeat = target.seat;
    if (!target.marks) target.marks = {};
    target.marks[MARK] = {
      suit: '施',
      tone: 'haoshi',
      prefix: '好施',
      desc: '好施：' + player.name + ' 成为【杀】或普通锦囊牌的目标后，' +
        '你可以交给其一张手牌（直到其下回合开始）'
    };
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /**
   * 摸牌阶段「多摸两张」（Game.phaseDraw 直接调）。
   * @returns {number} 本阶段实际摸牌数
   */
  async function drawPhaseHook(game, player, need) {
    if (!player || player.dead || !game || game.aborted || game.over) return need;
    player.haoshiActive = false;
    let yes = false;
    if (!SGS.isDecider(player)) {
      yes = aiWantsHaoshi(game, player);
    } else if (typeof SGS.skillAutoEnabled === 'function' &&
               SGS.skillAutoEnabled('好施')) {
      yes = true;
    } else {
      yes = await game.askOptional(player, {
        name: '好施', context: 'haoshi',
        desc: '【好施】：是否多摸两张牌？（摸完后若手牌 > 5，' +
          '你要把一半（向下取整）交给手牌最少的一名其他角色）',
        yes: '多摸两张', no: '不发动'
      });
    }
    if (!yes) return need;
    player.haoshiActive = true;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '好施');
    log(player.name + ' 发动【好施】，摸牌阶段多摸两张牌。', 'sys');
    return need + 2;
  }

  /**
   * 摸牌阶段结束（摸完牌之后）：手牌 > 5 → 交出一半。
   * Game.phaseDraw 在 drawCards 之后直接调。
   */
  async function drawPhaseEndHook(game, player) {
    if (!player) return;
    const active = !!player.haoshiActive;
    player.haoshiActive = false;
    if (!active || player.dead || !game || game.aborted || game.over) return;
    const hand = (player.hand || []).length;
    if (hand <= 5) {
      log('【好施】：' + player.name + ' 的手牌数为 ' + hand + '（不大于 5），不交牌。', 'sys');
      return;
    }
    const others = aliveOthers(game, player);
    if (!others.length) {
      log('【好施】：没有其他角色可以接收手牌。', 'warn');
      return;
    }
    const min = Math.min.apply(null, others.map((p) => (p.hand || []).length));
    const pool = others.filter((p) => (p.hand || []).length === min);
    const n = Math.floor(hand / 2);

    // ① 选接收者：并列最少时由鲁肃点一名（用户口径）
    let target = null;
    if (pool.length === 1) {
      target = pool[0];
    } else if (SGS.isDecider(player) && game.ui && typeof game.ui.waitTarget === 'function') {
      target = await game.selectTarget(player,
        { id: SGS.uid('haoshi'), name: '好施', type: 'skill', suit: '', rank: '', color: null },
        pool, {
          hint: '【好施】：请选择手牌最少的角色（' + min + ' 张）接收你一半的手牌（' +
            n + ' 张）。',
          noCancel: true
        });
    }
    if (!target) {
      // AI / 兜底：并列最少时优先队友
      target = pool.find((p) => isAlly(game, player, p)) || pool[0];
    }
    if (!target) return;

    // ② 选手牌：恰好 n 张（手牌的一半，向下取整）
    const cards = [];
    if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
      const res = await game.ui.waitPick(player, game, {
        need: n, minPick: n, maxPick: n,
        confirmLabel: '交给',
        hint: '【好施】：请点选 ' + n + ' 张手牌交给 ' + target.name +
          '（你共有 ' + hand + ' 张手牌）。'
      });
      const ids = Array.isArray(res) ? res : (res ? [res] : []);
      ids.forEach((id) => {
        const c = (player.hand || []).find((x) => String(x.id) === String(id));
        if (c && cards.indexOf(c) < 0) cards.push(c);
      });
    } else {
      const pick = (game.ai && typeof game.ai.pickDiscards === 'function')
        ? game.ai.pickDiscards(player, n) : [];
      (Array.isArray(pick) ? pick : []).forEach((id) => {
        const c = (player.hand || []).find((x) => String(x.id) === String(id));
        if (c && cards.indexOf(c) < 0 && cards.length < n) cards.push(c);
      });
      // 兜底补齐（AI 的弃牌估价可能少于 n 张）
      for (const c of (player.hand || [])) {
        if (cards.length >= n) break;
        if (cards.indexOf(c) < 0) cards.push(c);
      }
    }
    if (!cards.length) return;

    // ③ 一次性交给接收者（背面朝上、多张部分重叠，同时起飞同时落地）
    log(player.name + ' 发动【好施】（手牌 ' + hand + ' 张），将 ' + cards.length +
      ' 张手牌交给 ' + target.name + '。', 'sys');
    if (typeof game.presentHandBatch === 'function') {
      await game.presentHandBatch(player, target, cards);
    } else {
      for (const card of cards) {
        await game.presentCard(card, player, {
          dest: target.isHuman ? 'hand' : 'ai-hero',
          toPlayer: target,
          faceDown: !target.isHuman,
          stackIndex: cards.indexOf(card), stackCount: cards.length,
          onArrive: () => {
            player.removeCard(card.id);
            target.hand.push(card);
            if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
          }
        });
      }
    }
    if (typeof game.noteHandGained === 'function') game.noteHandGained(target);

    // ④ 绑定「直到你的下回合开始」的保护
    bindHaoshi(player, target, game);
    log('【好施】：直到 ' + player.name + ' 的下回合开始，' + target.name +
      ' 可以交给其一张手牌（当鲁肃成为【杀】/普通锦囊牌的目标后）。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    if (typeof game.waitHandBelowXSettled === 'function') {
      await game.waitHandBelowXSettled();
    }
  }

  /**
   * 鲁肃成为【杀】/ 普通锦囊牌的目标后（Game.useSha / Tricks.use 广播）。
   * 由「好施」绑定的那名角色决定是否交给鲁肃一张手牌。
   */
  async function becomeTargetHook(player, game, user, card, info) {
    if (!player || player.dead || !game || game.over || game.aborted) return;
    const seat = player.haoshiSeat;
    if (seat == null) return;
    const giver = (game.players || []).find((p) => p && String(p.seat) === String(seat));
    if (!giver || giver.dead || giver === player) return;
    if (!(giver.hand || []).length) return;
    const cardName = (info && info.cardName) || (card && card.name) || '牌';

    let yes = false;
    if (SGS.isDecider(giver)) {
      yes = await game.askOptional(giver, {
        name: '好施', context: 'haoshi-give',
        desc: '【好施】：' + player.name + ' 成为【' + cardName +
          '】的目标，是否交给其一张手牌？',
        yes: '交给一张手牌', no: '不交'
      });
    } else {
      // AI：队友才给；手牌只剩一张时留着自保
      yes = (giver.hand || []).length >= 2 && isAlly(game, giver, player);
    }
    if (!yes || game.aborted || game.over) return;

    // 由给出的一方选牌
    let card2 = null;
    if (SGS.isDecider(giver) && game.ui && typeof game.ui.waitPick === 'function') {
      const res = await game.ui.waitPick(giver, game, {
        need: 1, minPick: 1, maxPick: 1,
        confirmLabel: '交给', cancelLabel: '不交',
        hint: '【好施】：请点选一张手牌交给 ' + player.name + '。'
      });
      const ids = Array.isArray(res) ? res : (res ? [res] : []);
      if (ids.length) {
        card2 = (giver.hand || []).find((x) => String(x.id) === String(ids[0])) || null;
      }
    } else {
      const pick = (game.ai && typeof game.ai.pickDiscards === 'function')
        ? game.ai.pickDiscards(giver, 1) : [];
      if (pick && pick.length) {
        card2 = (giver.hand || []).find((x) => String(x.id) === String(pick[0])) || null;
      }
      if (!card2) card2 = (giver.hand || [])[0] || null;
    }
    if (!card2) return;

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '好施');
    log(giver.name + ' 发动【好施】效果，交给 ' + player.name + ' 一张手牌。', 'sys');
    await game.presentCard(card2, giver, {
      dest: player.isHuman ? 'hand' : 'ai-hero',
      toPlayer: player,
      faceDown: !player.isHuman,
      onArrive: () => {
        giver.removeCard(card2.id);
        player.hand.push(card2);
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      }
    });
    if (typeof game.noteHandGained === 'function') game.noteHandGained(player);
    if (typeof game.waitHandBelowXSettled === 'function') {
      await game.waitHandBelowXSettled();
    }
  }

  /* ── 缔盟 ─────────────────────────────────────────────────── */

  /** 手牌数：已阵亡者按 0 张计（缔盟 / 好施 结算统一口径） */
  function handCount(p) {
    if (!p || p.dead || !Array.isArray(p.hand)) return 0;
    return p.hand.length;
  }

  /** 两名角色手牌数之差是否合法（≤ 鲁肃的牌数） */
  function pairDiffOk(player, a, b) {
    if (!a || !b || a === b) return false;
    return Math.abs(handCount(a) - handCount(b)) <= myCardCount(player);
  }

  /** 可作第一目标的角色（至少还有一个能与之配对的人） */
  function firstPool(game, player) {
    const others = aliveOthers(game, player);
    return others.filter((x) => others.some((y) => y !== x && pairDiffOk(player, x, y)));
  }

  /**
   * AI 的缔盟方案：把「手牌多的敌人」和「手牌少的队友」对调。
   * 要求差值 ≥ 2；差值不能超过自己的牌数。差值等于自己的牌数时
   * 阶段末会把牌弃光（规则允许，但风险大）—— 只有差值 ≥ 3 才接受，
   * 并在打分上扣一分，让「留得住牌」的方案优先。
   */
  function aiDimengPlan(game, player) {
    if (!player || player.dead || player.dimengUsed || !game || game.over) return null;
    const others = aliveOthers(game, player);
    if (others.length < 2) return null;
    const mine = myCardCount(player);
    let best = null;
    others.forEach((high) => {
      if (!isFoe(game, player, high)) return;
      others.forEach((low) => {
        if (low === high || !isAlly(game, player, low)) return;
        const diff = (high.hand || []).length - (low.hand || []).length;
        if (diff < 2 || diff > mine) return;
        const allIn = diff >= mine;          // 阶段末要把自己的牌弃光
        if (allIn && diff < 3) return;
        const score = diff - (allIn ? 1 : 0);
        if (!best || score > best.score) {
          best = { high: high, low: low, diff: diff, score: score };
        }
      });
    });
    return best;
  }

  /** 交换两个角色的整副手牌（不是获得 / 弃置，但要补做手牌相关复查） */
  async function swapHands(game, a, b) {
    const ha = (a.hand || []).slice();
    const hb = (b.hand || []).slice();
    // ★ 飞牌：两个人的牌**同时**起飞 —— 背面朝上、多张部分重叠（每张露 1/3、
    //   后一张压住前一张），落地时才真正换手，落地后统一重绘一次。
    if (typeof game.presentHandBatch === 'function') {
      const jobs = [];
      if (ha.length) jobs.push(game.presentHandBatch(a, b, ha, { deferRender: true }));
      if (hb.length) jobs.push(game.presentHandBatch(b, a, hb, { deferRender: true }));
      if (jobs.length) await Promise.all(jobs);
    } else {
      a.hand = hb;
      b.hand = ha;
    }
    [a, b].forEach((p) => {
      if (!p || p.dead) return;
      if (typeof game.noteHandGained === 'function') game.noteHandGained(p);
      else if ((p.hand || []).length === 1 && typeof game.queueHandOne === 'function') {
        game.queueHandOne(p);
      }
    });
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    if (typeof game.waitHandBelowXSettled === 'function') {
      await game.waitHandBelowXSettled();
    }
    // 交换可能让某一方的手牌数掉到「已损体力」以下（【伤逝】）
    for (const p of [a, b]) {
      if (p && !p.dead && typeof game.checkHandBelowX === 'function') {
        await game.checkHandBelowX(p, { direct: true });
      }
    }
  }

  async function runDimeng(game, player) {
    if (!player || player.dead || !game || game.over || player.dimengUsed) return false;
    const others = aliveOthers(game, player);
    if (others.length < 2) {
      log('场上不足两名其他角色，【缔盟】无法发动。', 'warn');
      return false;
    }
    const mine = myCardCount(player);
    let first = null;
    let second = null;
    const probe = { id: SGS.uid('dimeng'), name: '缔盟', type: 'skill', suit: '', rank: '', color: null };

    if (SGS.isDecider(player) && game.ui && typeof game.ui.waitChainTargets === 'function') {
      // ★ 与【铁索连环】同一套多人点选界面：一次点两名 → 点【确认】；
      //   点【取消】= 不发动。若两人手牌数之差大于自己的牌数，提示后重新弹出，
      //   换一对即可，不必从头点技能。
      const hint = '【缔盟】：请点选两名其他角色交换手牌 —— 两人手牌数之差须不大于你的牌数（' +
        mine + ' 张），点【确认】生效。';
      for (let attempt = 0; attempt < 8; attempt++) {
        const picks = await game.ui.waitChainTargets(player, probe, others, game, 2, 2, hint);
        if (!picks || !Array.isArray(picks) || picks.length < 2) return false;
        const p1 = picks[0];
        const p2 = picks[1];
        if (!p1 || !p2 || p1.dead || p2.dead) continue;
        const diff = Math.abs(handCount(p1) - handCount(p2));
        if (diff <= mine) { first = p1; second = p2; break; }
        log('【缔盟】：' + p1.name + '（' + handCount(p1) + ' 张）与 ' + p2.name + '（' +
          handCount(p2) + ' 张）的手牌数之差为 ' + diff + '，大于你的牌数（' +
          mine + '），请重新选择。', 'warn');
        await SGS.sleep(260);
      }
      if (!first || !second) return false;
    } else if (SGS.isDecider(player) && game.ui && typeof game.ui.waitTarget === 'function') {
      // 兜底（旧界面没有多人点选）：分两步点人，取消即不发动
      const pool1 = firstPool(game, player);
      if (!pool1.length) {
        log('【缔盟】：没有手牌数之差不超过你牌数（' + mine + '）的两名其他角色。', 'warn');
        return false;
      }
      first = await game.selectTarget(player, probe, pool1, {
        hint: '【缔盟】：请选择第一名角色（将与另一名角色交换手牌）。',
        cancelLabel: '取消'
      });
      if (!first || first.dead) return false;
      const pool2 = others.filter((p) => p !== first && pairDiffOk(player, first, p));
      if (!pool2.length) {
        log('【缔盟】：没有与 ' + first.name + ' 手牌数之差不超过 ' + mine +
          ' 的其他角色。', 'warn');
        return false;
      }
      second = await game.selectTarget(player, probe, pool2, {
        hint: '【缔盟】：请选择第二名角色 —— 两人手牌数之差须不大于你的牌数（' +
          mine + '）。',
        cancelLabel: '取消'
      });
      if (!second || second.dead) return false;
    } else {
      const plan = aiDimengPlan(game, player);
      if (!plan) return false;
      first = plan.high;
      second = plan.low;
      await SGS.sleep(80);
    }

    if (!pairDiffOk(player, first, second)) {
      log('【缔盟】：两名角色的手牌数之差大于你的牌数（' + mine + '），无法发动。', 'warn');
      return false;
    }

    player.dimengUsed = true;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '缔盟');
    // 从鲁肃向两名角色各拉一条黄线（这两人才是交换手牌的人）
    if (game.ui && typeof game.ui.showTargetLines === 'function') {
      game.ui.showTargetLines(player, [first, second]);
      await SGS.sleep(player.isHuman ? 300 : 120);
    }
    const ca = (first.hand || []).length;
    const cb = (second.hand || []).length;
    log(player.name + ' 发动【缔盟】，令 ' + first.name + '（' + ca + ' 张）与 ' +
      second.name + '（' + cb + ' 张）交换手牌。', 'sys');
    await swapHands(game, first, second);
    player.dimengPending = { seats: [first.seat, second.seat] };
    log('【缔盟】：出牌阶段结束时 ' + player.name + ' 须弃置 X 张牌（X = 两人届时的手牌数之差）。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /** 出牌阶段结束：结算缔盟的 X 张弃牌（结束时重算，牌不足则弃光） */
  async function playPhaseEndHook(game, player) {
    if (!player) return;
    const pend = player.dimengPending || null;
    player.dimengPending = null;
    if (!pend || !game || game.aborted || game.over || player.dead) return;
    const find = (seat) => (game.players || []).find((p) => p && String(p.seat) === String(seat));
    const a = find((pend.seats || [])[0]);
    const b = find((pend.seats || [])[1]);
    if (!a || !b) return;
    // ★ 结算时已阵亡的一方按 0 张计（用户口径）：差值照算、照弃
    const deadNames = [a, b].filter((p) => p && p.dead).map((p) => p.name);
    const deadNote = deadNames.length
      ? '（' + deadNames.join('、') + ' 已阵亡，手牌按 0 张计）' : '';
    const x = Math.abs(handCount(a) - handCount(b));
    if (x <= 0) {
      log('【缔盟】：两名角色手牌数相同（X = 0），无需弃牌' + deadNote + '。', 'sys');
      return;
    }
    log('【缔盟】：' + a.name + '（' + handCount(a) + ' 张）与 ' + b.name + '（' +
      handCount(b) + ' 张）结算，X = ' + x + deadNote + '，' + player.name +
      ' 需弃置 ' + x + ' 张牌。', 'sys');
    const entries = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
      ? SGS.Zones.disposable(player) : [];
    if (!entries.length) {
      log('【缔盟】：' + player.name + ' 没有可弃置的牌（X = ' + x + '）。', 'warn');
      return;
    }
    const take = Math.min(x, entries.length);
    const picked = [];
    if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
      const res = await game.ui.waitPick(player, game, {
        need: take, minPick: take, maxPick: take,
        allowEquip: true,
        confirmLabel: '弃置',
        hint: '【缔盟】：出牌阶段结束，请弃置 ' + take + ' 张牌（手牌或装备牌，X = ' +
          x + '）。'
      });
      const ids = Array.isArray(res) ? res : (res ? [res] : []);
      ids.forEach((id) => {
        const e = entries.find((en) => String(en.id) === String(id));
        if (e && picked.indexOf(e) < 0) picked.push(e);
      });
    } else {
      // AI：先弃价值最低的手牌，不够再按「坐骑 → 防具 → 武器」弃装备
      const pick = (game.ai && typeof game.ai.pickDiscards === 'function')
        ? game.ai.pickDiscards(player, take) : [];
      (Array.isArray(pick) ? pick : []).forEach((id) => {
        const e = entries.find((en) => String(en.id) === String(id));
        if (e && picked.indexOf(e) < 0 && picked.length < take) picked.push(e);
      });
      ['horseMinus', 'horsePlus', 'armor', 'weapon'].forEach((key) => {
        if (picked.length >= take) return;
        const e = entries.find((en) => en.zone === 'equip' && en.zoneKey === key &&
          picked.indexOf(en) < 0);
        if (e) picked.push(e);
      });
      for (const e of entries) {
        if (picked.length >= take) break;
        if (picked.indexOf(e) < 0) picked.push(e);
      }
    }
    if (!picked.length) {
      log('【缔盟】：没有选择要弃置的牌（X = ' + x + '）。', 'warn');
      return;
    }
    const cards = picked.map((e) => e.card);
    await game.presentCards(cards, player, {
      dest: 'showcase', note: '缔盟弃置',
      from: player.isHuman ? undefined : 'hero'
    });
    for (const e of picked) {
      await game.discardConsumed(player, e.card, { discard: true });
    }
    log('【缔盟】：' + player.name + ' 弃置 ' + picked.length + ' 张牌（X = ' + x + '）' +
      (x > entries.length ? '，牌不足 X 张，弃光所有能弃的牌' : '') + '。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /* ── 角色数据 ────────────────────────────────────────────── */

  const data = {
    id: 'lusu',
    name: '鲁肃',
    displayName: '鲁肃',
    title: '独断的外交家',
    faction: '吴',
    image: 'LuSu.webp',       // → WU-LuSu.webp
    maxHp: 3,
    avatar: '肃',
    gender: 'male'
  };

  const skill = {
    name: '好施',
    titles: '好施 · 缔盟',
    desc: '好施：摸牌阶段，你可以多摸两张牌，然后若你的手牌数大于5，' +
      '你将一半的手牌（向下取整）交给手牌最少的一名其他角色，' +
      '然后直到你的下回合开始，当你成为【杀】或普通锦囊牌的目标后，其可以交给你一张手牌。｜' +
      '缔盟：出牌阶段限一次，你可以令两名其他角色交换手牌' +
      '（两者手牌数之差不大于你的牌数量），若如此做，' +
      '出牌阶段结束时，你弃置X张牌（X为这两名角色手牌数之差）。',
    active: true,

    /** 【好施】摸牌阶段多摸两张（Game.phaseDraw 直接调，返回实际摸牌数） */
    async onDrawPhase(game, player, need) {
      return await drawPhaseHook(game, player, need);
    },

    /** 【好施】摸完牌后交出一半（Game.phaseDraw 直接调） */
    async onDrawPhaseEnd(game, player) {
      await drawPhaseEndHook(game, player);
    },

    /** 【好施】成为【杀】/ 普通锦囊牌的目标后（Game.useSha / Tricks.use 广播） */
    async onBecomeTarget(player, game, user, card, info) {
      await becomeTargetHook(player, game, user, card, info);
    },

    /** 【好施】保护到期（鲁肃的下回合开始） */
    async onTurnStart(player, game) {
      if (!player) return;
      if (player.haoshiSeat != null) clearHaoshi(player, game, { log: true });
    },

    /** 【好施】鲁肃阵亡：保护随之消失 */
    async onSelfDeath(player, game) {
      if (!player) return;
      clearHaoshi(player, game);
      player.dimengPending = null;
    },

    /** 【缔盟】出牌阶段结束：弃置 X 张（Game.phasePlay 结束统一调） */
    async onPlayPhaseEnd(game, player) {
      await playPhaseEndHook(game, player);
    },

    actions: [
      {
        name: '缔盟',
        scenes: ['play'],
        announce: false,     // 选完两名目标后再播一次（取消不计）
        once: false,         // 「出牌阶段限一次」由 dimengUsed 自己记账
        usable(player, scene, game) {
          if (!player || player.dead || player.dimengUsed) return false;
          if (!game || !Array.isArray(game.players)) return false;
          return firstPool(game, player).length > 0;
        },
        aiChoice(game, player) {
          return aiDimengPlan(game, player) ? '缔盟' : null;
        },
        async run(game, player) {
          return await runDimeng(game, player);
        }
      }
    ]
  };

  Characters.lusu = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);