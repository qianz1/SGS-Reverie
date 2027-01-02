/**
 * characters/xunyu-zu.js
 * 【群·族】荀彧 —— 体力 3，男，族「颍川荀氏」，称号「宏汉公衡」，
 * 技能「定安 / 抚宁 / 蹈节」。
 *
 * ★「（族）」是形态不是名字：角色名照常写「荀彧」；族属性写在 char.clan，
 *   立绘 / 语音前缀为 QUN-ZU-XunYu。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   定安（锁定技）
 *     · 触发：**任何角色**使用一张牌结算完毕后（Game.settleUsedCard →
 *       onAnyUseCardSettled 全场广播），若该牌名在本回合是**第二次**被使用
 *       （info.count === 2），且本回合还没有角色进入过濒死状态
 *       （game.turnBrink === false，Game.brink 置位、每回合清）。
 *       ★ 只算「使用」：响应南蛮 / 决斗打出的【杀】、打出的【闪】不算。
 *       ★ 牌名 = 实际使用的牌名（转化牌按当作的牌名，装备牌按装备名）。
 *     · ① 你与一名**非目标角色**各摸一张牌（目标 = 这张牌指定的角色；
 *       装备牌的目标是使用者自己）。★ **非目标角色可以是荀彧自己**（用户口径）：
 *       此时「你」与所选角色同为荀彧 → 自己一次摸两张。
 *       ★ **【闪】的目标是即将抵消的【杀】、【无懈可击】的目标是即将抵消的
 *       锦囊牌**（都是一张「牌」而不是角色 —— 用户口径 2026-12-28）→ 这两张牌
 *       没有目标角色（game.js 传 targets: []，牌本身放 info.targetCard），
 *       用闪 / 无懈的人不算目标角色，全体存活角色都是可选的「非目标角色」。
 *       **每回合每名角色限一次**：已经摸过的角色不再摸，也不作为「非目标角色」
 *       候选；技能本身可以再触发（用户口径：某人已摸过 → 他不再摸，别人照摸，
 *       伤害段照常结算）。
 *     · ② 然后你对手牌最多的**其他角色**造成 1 点伤害，或令其弃置手牌中
 *       数量最多的同名牌（全部同名张数）。「其」= 手牌最多的那名其他角色
 *       （用户口径，可以不是 ① 里选中的非目标角色，也可以是这张牌的目标）。
 *       手牌并列最多 / 同名牌并列最多时由对应选择者定：并列最多 → 荀彧选；
 *       并列同名 → 被弃牌的角色选（AI 只在**并列的那几组**里挑弃牌价值最低的
 *       一组，不会拿全手牌最该丢的单张来定组 —— 见 pickSameNameCards）。
 *       ★ AI 选择（2027-01-01，见 SGS.XunYuZuAI）：
 *         · ①非目标角色 = 按「多出来的 1 张给谁更值」打分（自己 / 队友 / 敌人）；
 *         · ②伤害 or 弃牌 = 统一打分（护甲、卖血表、队友代价、同名牌组卡值）；
 *         · ②并列手牌最多 = 按同一打分取收益最大者（同分偏敌人）。
 *     · 状态：player.dinganGotSeats = { 座位: true }（resetTurnScoped 每回合清）。
 *     · ★ 与【蹈节】在同一张牌上同时触发时（例：自己使用的【无懈可击】正好是
 *       本回合第二次），与荀采 / 荀攸同款：**由玩家选择先发动哪个**，AI 默认
 *       定安先（见 settleUse）；两个技能执行前都会重新判定一次。
 *
 *   抚宁
 *     · 触发：每轮你的体力值**首次变化后**（Game.damage / loseHp / healPlayer
 *       → onHpChanged；已阵亡、对局结束时不给机会）。
 *       ★ 伤害事件流程（2026-12-29）：体力变化后在**濒死结算之前** —— 受伤 /
 *         失去体力即使把自己打到 0 点也照常先触发抚宁（交给同色牌回复的
 *         1 点体力可能直接把自己拉回 1 点、免于进入濒死）；回复体力（如求桃
 *         被救）时 hp 仍 ≤ 0（还在濒死抢救中途）不触发。
 *       ★ 「每轮」= game.round；每轮只有第一次变化给机会，选择不发动也算
 *         用过（player.funingRound 记轮次）。
 *     · 你可将**至少 X 张牌**交给一名其他角色（X = 已损失体力值 = 体力上限 -
 *       当前体力；X = 0 时不能发动 —— 用户口径）。「牌」= **手牌 + 装备区**
 *       （用户口径），上限不限（有多少给多少）。
 *     · 若交给的牌：
 *       ① 颜色均相同（全红 / 全黑）→ 你回复 1 点体力；
 *       ② 数量 > 本回合受到过伤害的角色数（game.turnDamagedSeats 去重计数，
 *          含自己；绝情这类「失去体力」不算受到伤害）→ 你将手牌**调整**
 *          至体力上限（不足则摸至，超出则弃至 —— 用户口径）。
 *     · 「一名其他角色」不含自己（交给自己的口径不成立）。
 *     · ★ AI 给牌（2027-01-01 优化，见 SGS.XunYuZuAI.funingPlan；取代 12-28 的
 *       「颜色最多的一色全给」硬编码）：交给谁 / 给多少 / 给哪一色 / 发不发动
 *       全部按净收益（量纲 1 血 = 2.0、1 张未知牌 = 0.6，2027-01-02 随卖血表统一 ×2）枚举取最优 ——
 *       自己放弃的牌 vs 对队友的用处 / 对敌人的卡值、手牌调整补回的牌、
 *       同色回血、以及「喂成手牌最多」与定安② 的联动（敌人 +0.90 / 队友 −0.80）。
 *
 *   蹈节（宗族技，锁定技）
 *     · 每回合（所有角色每回合，resetTurnScoped 清 daoJieUsed）首次使用
 *       非伤害、非延时锦囊牌**完整结算完毕后**（onUseCardSettled）：
 *       失去 1 点体力 或 永久失去一个锁定技（【定安】/【蹈节】），然后令一名
 *       同族角色（char.clan 相同，含自己）获得此牌。
 *     · 统一实现在 js/clanskills/daojie.js（SGS.DaoJie），与荀采 / 荀攸同源。
 *
 * 立绘 assets/characters/QUN-ZU-XunYu.webp；
 * 语音 QUN-ZU-XunYu_DingAn0 / _FuNing0 / _DaoJie0 / _ZhenWang
 * （素材后补自动生效：Audio 探测失败静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** 自己的锁定技（【蹈节】失去的对象，按界面展示顺序） */
  const LOCK_SKILLS = ['定安', '蹈节'];

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /* ── 小工具 ─────────────────────────────────────────────── */

  function hasSkill(player, name) {
    return !!(player && typeof player.hasSkill === 'function' && player.hasSkill(name));
  }

  /** 其他存活角色（不含自己） */
  function aliveOthers(game, player) {
    return ((game && game.players) || []).filter((p) => p && p !== player &&
      !p.dead && !(typeof p.isDead === 'function' && p.isDead()));
  }

  /** 手牌 + 装备区（用户口径：【抚宁】的「牌」） */
  function cardCount(player) {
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

  /**
   * 牌名（转化牌用当作的牌名；实体牌用 card.name / 牌型兜底）。
   * ★「同名」口径（2026-12-29）：杀 / 火杀 / 雷杀算同名牌 —— 与张华【剑合】
   *   一致，走 SGS.Cards.sameNameOf。（【定安】的「手牌中最多的同名牌」分组
   *   与【杀】家族使用次数计数都按它。）
   */
  function cardNameOf(card) {
    if (!card) return '';
    if (SGS.Cards && typeof SGS.Cards.sameNameOf === 'function') {
      const k = SGS.Cards.sameNameOf(card);
      if (k) return k;
    }
    if (card.asName) return card.asName;
    const type = card.asType || card.type;
    const n = (SGS.Cards && typeof SGS.Cards.nameOf === 'function')
      ? SGS.Cards.nameOf(type) : '';
    return card.name || n || type || '';
  }

  /** 牌的颜色：'red' / 'black'（♥♦ 为红；无花色 → null） */
  function colorOf(card) {
    if (!card || !card.suit) return null;
    return (card.suit === '\u2665' || card.suit === '\u2666') ? 'red' : 'black';
  }

  /** 技能用的虚拟牌（选目标 / 面板标题用，不参与结算） */
  function stub(skillName) {
    return {
      id: SGS.uid('skill'), name: skillName, type: 'skill',
      suit: '', rank: '', color: null
    };
  }

  /* ── 定安 ───────────────────────────────────────────────── */

  /** 本回合该角色是否已经因【定安】摸过牌 */
  function dinganGot(player, seat) {
    const got = player.dinganGotSeats || (player.dinganGotSeats = {});
    return !!got[seat];
  }

  function markDinganGot(player, seat) {
    const got = player.dinganGotSeats || (player.dinganGotSeats = {});
    got[seat] = true;
  }

  /**
   * 选一名「非目标角色」：不在目标里、本回合还没因定安摸过。
   * ★ 候选里**包括荀彧自己**（用户口径：非目标角色可以是自己 → 自己摸两张）。
   * 真人从候选里点一名（只有一名则直接用）。
   * ★ AI（2027-01-01 优化，取代旧「优先队友、无队友选自己」的硬编码）：
   *   按「多出来的这 1 张给谁更值」打分 —— 见 SGS.XunYuZuAI.mateScore。
   */
  async function pickDinganMate(game, player, targets) {
    const pool = (game.players || []).filter((p) =>
      p && !p.dead && targets.indexOf(p) < 0 && !dinganGot(player, p.seat));
    if (!pool.length) return null;
    if (pool.length === 1) return pool[0];
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitTarget === 'function') {
      const pick = await game.selectTarget(player, stub('定安'), pool, {
        hint: '【定安】：请选择一名非目标角色，与你各摸一张牌（可以选自己，选自己则摸两张）。',
        noCancel: true
      });
      if (pick) return pick;
    }
    if (SGS.XunYuZuAI && typeof SGS.XunYuZuAI.pickDinganMate === 'function') {
      const picked = SGS.XunYuZuAI.pickDinganMate(game, player, pool);
      if (picked) return picked;
    }
    return pool.indexOf(player) >= 0 ? player : pool[0];
  }

  /** 手牌最多的其他角色（并列最多时由荀彧选；AI 按 SGS.XunYuZuAI.dinganValue 取收益最大） */
  async function pickDinganVictim(game, player) {
    const others = aliveOthers(game, player);
    if (!others.length) return null;
    const max = Math.max.apply(null, others.map((p) => (p.hand || []).length));
    const pool = others.filter((p) => (p.hand || []).length === max);
    if (pool.length === 1) return pool[0];
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitTarget === 'function') {
      const pick = await game.selectTarget(player, stub('定安'), pool, {
        hint: '【定安】：请选择一名手牌最多的其他角色（' + max + ' 张）。',
        noCancel: true
      });
      if (pick) return pick;
    }
    if (SGS.XunYuZuAI && typeof SGS.XunYuZuAI.pickDinganVictim === 'function') {
      const picked = SGS.XunYuZuAI.pickDinganVictim(game, player, pool);
      if (picked) return picked;
    }
    const foe = pool.find((p) => !isAlly(game, player, p));
    return foe || pool[0];
  }

  /** 手牌里数量最多的同名牌（返回 { name, cards }；并列时由该角色选 / AI 兜底） */
  async function pickSameNameCards(game, victim) {
    const hand = (victim && victim.hand) || [];
    if (!hand.length) return null;
    const buckets = Object.create(null);
    hand.forEach((c) => {
      const n = cardNameOf(c);
      if (!n) return;
      (buckets[n] || (buckets[n] = [])).push(c);
    });
    const names = Object.keys(buckets);
    if (!names.length) return null;
    const max = Math.max.apply(null, names.map((n) => buckets[n].length));
    const pool = names.filter((n) => buckets[n].length === max);
    let picked = pool[0];
    if (pool.length > 1) {
      // ★ 并列最多：由被弃牌的角色自己定（「令其弃置」的语义下，选哪一组
      //   同名牌属于他手里的选择）；AI 按弃牌价值取一组。
      if (SGS.isDecider(victim) && game.askChoice) {
        const v = await game.askChoice(victim, {
          name: '定安',
          desc: '【定安】：你的手牌中有多组同名牌一样多（各 ' + max +
            ' 张），请选择弃置哪一组。',
          choices: pool.map((n) => ({
            label: '弃置 ' + max + ' 张【' + n + '】', value: n
          }))
        });
        if (v) picked = v;
      } else {
        // ★ AI：只在「并列最多的那几组」里挑一组（弃牌价值最低的那张所在组）。
        //   不能拿 game.ai.pickDiscards(victim, 1) 取的**全手牌**最该丢那张来
        //   定组 —— 那张常常根本不在并列组里（例：手里 2 桃 2 闪 1 闪电，全手
        //   牌最该丢的是闪电），结果就弃成了单张闪电，而「数量最多的同名牌」
        //   只在 桃 / 闪 之间二选一（用户报过的 bug）。
        const tied = [];
        pool.forEach((n) => tied.push.apply(tied, buckets[n]));
        let chosen = null;
        if (game.ai && typeof game.ai.pickDiscards === 'function') {
          const ids = game.ai.pickDiscards(victim, hand.length) || [];
          for (const id of ids) {
            const c = tied.find((x) => String(x.id) === String(id));
            if (c) { chosen = c; break; }
          }
        }
        if (chosen) picked = cardNameOf(chosen) || picked;
      }
    }
    return { name: picked, cards: buckets[picked] || [] };
  }

  /** 令目标弃置手牌中数量最多的同名牌 */
  async function discardSameName(game, victim) {
    const res = await pickSameNameCards(game, victim);
    if (!res || !res.cards.length) return 0;
    await game.presentCards(res.cards, victim, {
      dest: 'showcase', note: '弃置',
      from: victim.isHuman ? undefined : 'hero'
    });
    for (const card of res.cards) {
      await game.discardConsumed(victim, card, { discard: true });
    }
    log('【定安】：' + victim.name + ' 弃置了 ' + res.cards.length +
      ' 张【' + res.name + '】。', 'sys');
    return res.cards.length;
  }

  /**
   * AI：伤害还是弃牌？（2027-01-01 优化：统一打分，见 SGS.XunYuZuAI.dinganValue）
   *   —— 伤害分 = 削血 / 击杀 / 打队友的代价 / 护甲抵扣 / 卖血表；
   *      弃牌分 = 被弃那组同名牌的卡值（队友取负）。
   *   旧的「敌方手牌≥2 就弃牌、队友一律弃牌」硬编码已移除（弃 1 张换 1 点伤害血亏）。
   */
  function aiDinganChoice(game, player, victim) {
    if (!victim) return 'damage';
    if (SGS.XunYuZuAI && typeof SGS.XunYuZuAI.dinganValue === 'function') {
      return SGS.XunYuZuAI.dinganValue(game, player, victim).mode;
    }
    return (victim.hand || []).length ? 'discard' : 'damage';
  }

  async function dingan(player, game, user, card, info) {
    if (!player || player.dead || !game || game.over || game.aborted) return;
    if (!hasSkill(player, '定安')) return;
    if (!info || info.count !== 2) return;      // 只认「本回合第二次被使用」
    if (game.turnBrink) {
      log('【定安】：本回合已有角色进入过濒死状态，不发动。', 'sys');
      return;
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '定安');
    log('【定安】：【' + (info.name || cardNameOf(card)) + '】本回合第二次被' +
      (user ? user.name : '某角色') + '使用，' + player.name + ' 发动定安。', 'sys');

    // ① 你 + 一名非目标角色，各摸一张（每回合每名角色限一次）
    //    ★ 非目标角色可以是自己 → 自己一次摸两张
    //    ★ 非目标角色 = 这张牌的目标角色之外的人。★【闪】的目标是即将抵消的
    //      【杀】、【无懈可击】的目标是即将抵消的锦囊牌（都是「一张牌」而不是
    //      角色，用户口径 2026-12-28）→ 这两张牌的目标方传 targets: []（牌本身
    //      在 info.targetCard 里），所以用闪 / 无懈的人**不算目标角色**，
    //      全体存活角色（含荀彧自己、牌的使用者）都是可选的「非目标角色」。
    const targets = (info.targets || []).filter(Boolean);
    const selfCanDraw = !dinganGot(player, player.seat);
    const mate = await pickDinganMate(game, player, targets);
    const draws = [];                        // [{ p, n }]
    if (selfCanDraw) draws.push({ p: player, n: 1 });
    if (mate === player) {
      if (selfCanDraw) draws[0].n = 2;       // 你与非目标角色同为荀彧
    } else if (mate && !dinganGot(player, mate.seat)) {
      draws.push({ p: mate, n: 1 });
    }
    if (draws.length) {
      draws.forEach((d) => markDinganGot(player, d.p.seat));
      if (draws.length === 1 && draws[0].n > 1) {
        log('【定安】：' + draws[0].p.name + ' 摸' +
          (draws[0].n === 2 ? '两' : draws[0].n) + '张牌。', 'sys');
      } else {
        const who = draws.map((d) => d.p.name).join('、');
        log('【定安】：' + who + (draws.length > 1 ? ' 各摸一张牌。' : ' 摸一张牌。'), 'sys');
      }
      for (const d of draws) {
        if (game.aborted || game.over) break;
        await game.drawCards(d.p, d.n);
      }
    } else {
      log('【定安】：本回合你已经摸过，且没有可选的未摸过角色。', 'sys');
    }
    if (game.aborted || game.over) return;

    // ② 对手牌最多的其他角色：1 点伤害 或 弃置最多的同名牌
    const victim = await pickDinganVictim(game, player);
    if (!victim) return;
    let mode;
    if (!(victim.hand || []).length) {
      mode = 'damage';       // 没牌可弃
    } else if (SGS.isDecider(player)) {
      mode = await game.askChoice(player, {
        name: '定安',
        desc: '【定安】：' + victim.name + ' 手牌最多（' + victim.hand.length +
          ' 张）。请选择：对其造成 1 点伤害，或令其弃置手牌中数量最多的同名牌。',
        choices: [
          { label: '造成1点伤害', value: 'damage' },
          { label: '令其弃置同名牌', value: 'discard' }
        ]
      });
      if (!mode) mode = 'damage';
    } else {
      mode = aiDinganChoice(game, player, victim);
    }

    if (mode === 'discard') {
      const n = await discardSameName(game, victim);
      if (!n && !victim.dead) {
        // 兜底：一组同名牌都没取到（手牌刚被清空）→ 改为伤害
        await game.damage(victim, player, 1, 'normal', { reason: '定安' });
      }
    } else {
      log('【定安】：' + player.name + ' 对 ' + victim.name + ' 造成 1 点伤害。', 'sys');
      await game.damage(victim, player, 1, 'normal', { reason: '定安' });
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /* ── 抚宁 ───────────────────────────────────────────────── */

  /**
   * ★ AI 抚宁（2027-01-01 优化，取代 2026-12-28 的「颜色最多的一色全给」硬编码）：
   *   「交给谁 / 给多少 / 给哪一色 / 发不发动」全部由 SGS.XunYuZuAI.funingPlan
   *   按统一净收益决定（量纲：1 点体力 = 2.0，1 张未知牌 = 0.6）：
   *     · 手牌调整（给 > 本回合受伤角色数）：自己手牌补回体力上限 → 每补 1 张 +0.6；
   *     · 同色回血：按当前体力 0 / 1 / 2 / ≥3 分别值 7.0 / 4.0 / 2.4 / 1.6；
   *     · 队友：看「这张牌对队友的用处 − 自己舍不得」；
   *     · 敌人：看「喂低价值牌换定安② 落到他头上」的联动，扣掉牌值；
   *     · 把队友喂成「唯一手牌最多」要扣定安反噬分。
   *   旧函数（aiWantsFuning / pickAiFuningCards / byDiscardValue）已删除。
   */
  function aiWantsFuning(game, player, X) {
    const plan = (SGS.XunYuZuAI && typeof SGS.XunYuZuAI.funingPlan === 'function')
      ? SGS.XunYuZuAI.funingPlan(game, player, X) : null;
    return !!(plan && plan.net > 0 && plan.target && plan.cards &&
      plan.cards.length >= X);
  }

  /** 把手牌弃至 / 摸至目标张数 */
  async function adjustHandTo(game, player, target) {
    const hand = (player.hand || []).length;
    if (hand === target) return;
    if (hand < target) {
      await game.drawCards(player, target - hand);
      return;
    }
    const need = hand - target;
    let ids = null;
    if (SGS.isDecider(player) && game.ui && typeof game.ui.waitDiscard === 'function') {
      ids = await game.ui.waitDiscard(player, need, game);
    } else if (game.ai && typeof game.ai.pickDiscards === 'function') {
      ids = game.ai.pickDiscards(player, need);
      await SGS.sleep(280);
    }
    const cards = (ids || [])
      .map((id) => (player.hand || []).find((c) => String(c.id) === String(id)))
      .filter(Boolean);
    if (!cards.length) return;
    await game.presentCards(cards, player, {
      dest: 'showcase', note: '弃置',
      from: player.isHuman ? undefined : 'hero'
    });
    for (const card of cards) {
      await game.discardConsumed(player, card, { discard: true });
    }
    log('【抚宁】：' + player.name + ' 弃置 ' + cards.length + ' 张手牌。', 'sys');
  }

  async function funing(player, game, delta, reason) {
    if (!player || player.dead || !game || game.over || game.aborted) return;
    if (!hasSkill(player, '抚宁')) return;
    if (!delta) return;
    // ★ 每轮只有「体力值首次变化」这一次机会（选择不发动也算用过）
    if (player.funingRound === game.round) return;
    player.funingRound = game.round;
    const X = Math.max(0, (player.maxHp || 3) - Math.max(0, player.hp));
    if (X < 1) {
      log('【抚宁】：' + player.name + ' 体力值已满（已损失体力 0），不能发动。', 'sys');
      return;
    }
    if (cardCount(player) < X) {
      log('【抚宁】：' + player.name + ' 的牌不足 ' + X + ' 张，不能发动。', 'sys');
      return;
    }

    let yes = false;
    let plan = null;                 // AI：交给谁 / 给什么牌 / 净收益（SGS.XunYuZuAI.funingPlan）
    if (SGS.isDecider(player)) {
      yes = await game.askOptional(player, {
        name: '抚宁', context: 'funing',
        desc: '【抚宁】：你本轮体力值首次变化，可将至少 ' + X + ' 张牌（手牌 / 装备）' +
          '交给一名其他角色。交给的牌颜色均相同则你回复 1 点体力；' +
          '张数大于本回合受到过伤害的角色数则你把手牌调整至体力上限。',
        yes: '发动', no: '不发动'
      });
    } else if (SGS.XunYuZuAI && typeof SGS.XunYuZuAI.funingPlan === 'function') {
      plan = SGS.XunYuZuAI.funingPlan(game, player, X);
      yes = !!(plan && plan.net > 0 && plan.target && plan.cards &&
        plan.cards.length >= X);
    } else {
      yes = aiWantsFuning(game, player, X);
    }
    if (!yes || game.aborted || game.over || player.dead) return;

    // ① 选目标：一名其他角色（真人点选；AI 用 funingPlan 选出的 target）
    const others = aliveOthers(game, player);
    if (!others.length) {
      log('【抚宁】：没有其他角色可以接收。', 'sys');
      return;
    }
    let target = null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitTarget === 'function') {
      target = await game.selectTarget(player, stub('抚宁'), others, {
        hint: '【抚宁】：请选择接收这 ' + X + ' 张以上牌的角色。',
        noCancel: true
      });
    }
    if (!target) target = (plan && plan.target) || others[0];
    if (!target) return;

    // ② 选牌：至少 X 张，可含装备区（上限 = 手里 + 装备的全部）
    const total = cardCount(player);
    const cards = [];
    if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
      const res = await game.ui.waitPick(player, game, {
        need: X, minPick: X, maxPick: total, allowEquip: true,
        confirmLabel: '交给', cancelLabel: '取消',
        hint: '【抚宁】：请点选至少 ' + X + ' 张牌交给 ' + target.name +
          '（你共有 ' + (player.hand || []).length +
          ' 张手牌、' + ((SGS.Equipment && SGS.Equipment.count)
            ? SGS.Equipment.count(player) : 0) + ' 张装备）。'
      });
      const ids = Array.isArray(res) ? res : (res ? [res] : []);
      const hand = player.hand || [];
      const equips = (SGS.Equipment && typeof SGS.Equipment.allCards === 'function')
        ? (SGS.Equipment.allCards(player) || []) : [];
      ids.forEach((id) => {
        const c = hand.concat(equips).find((x) => String(x.id) === String(id));
        if (c && cards.indexOf(c) < 0) cards.push(c);
      });
    } else {
      // ★ AI（2027-01-01 优化）：给哪些牌由 funingPlan 统一按净收益选好
      //   （同一目标下同色 / 混色 / 含装备 的批次全枚举，含队友牌值 / 定安联动）
      const pick = (plan && plan.target === target && plan.cards)
        ? plan.cards
        : ((SGS.XunYuZuAI && typeof SGS.XunYuZuAI.funingPlan === 'function')
          ? ((SGS.XunYuZuAI.funingPlan(game, player, X, target) || {}).cards || [])
          : []);
      pick.forEach((c) => {
        if (c && cards.indexOf(c) < 0) cards.push(c);
      });
    }
    if (cards.length < X) {
      log('【抚宁】：没有选出足够（' + X + ' 张）的牌，取消发动。', 'warn');
      return;
    }

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '抚宁');
    // 记录来源区域（装备牌离场要结算「失去装备」：白银狮子 / 枭姬）
    const fromEquip = cards.filter((c) => {
      const entry = (SGS.Zones && typeof SGS.Zones.find === 'function')
        ? SGS.Zones.find(player, c.id) : null;
      return !!(entry && entry.zone === 'equip');
    });

    log(player.name + ' 发动【抚宁】（已损失体力 ' + X + '），将 ' + cards.length +
      ' 张牌交给 ' + target.name + '。', 'sys');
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
    // 装备区的牌交出去了 = 自己失去装备（白银狮子回血 / 枭姬摸牌照常结算）
    for (const card of fromEquip) {
      if (typeof game.onEquipmentLost === 'function') {
        await game.onEquipmentLost(player, card);
      }
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);

    // ③ 颜色均相同 → 回复 1 点体力
    const colors = cards.map(colorOf);
    const same = colors.length > 0 && colors[0] &&
      colors.every((c) => c === colors[0]);
    if (same) {
      log('【抚宁】：交给的牌颜色均相同（' +
        (colors[0] === 'red' ? '红色' : '黑色') + '），' + player.name + ' 回复 1 点体力。', 'sys');
      await game.healPlayer(player, 1);
    }

    // ④ 张数 > 本回合受到过伤害的角色数 → 手牌调整至体力上限
    const damaged = (game.turnDamagedSeats && game.turnDamagedSeats.size) || 0;
    if (cards.length > damaged) {
      const cap = player.maxHp || 3;
      log('【抚宁】：交给的牌 ' + cards.length + ' 张 > 本回合受到过伤害的角色数 ' +
        damaged + '，' + player.name + ' 将手牌调整至体力上限（' + cap + ' 张）。', 'sys');
      await adjustHandTo(game, player, cap);
    }
    if (typeof game.waitHandBelowXSettled === 'function') {
      await game.waitHandBelowXSettled();
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /* ── 蹈节（宗族技，锁定技） ─────────────────────────────── */

  function canDaojie(player, card, info) {
    return SGS.DaoJie.can(player, card, info);
  }

  async function daojie(game, player, card, info) {
    return await SGS.DaoJie.run(game, player, card, info, {
      locks: LOCK_SKILLS,
      // AI 要失去锁定技时，宁可先丢【蹈节】保住【定安】
      aiLose: ['蹈节', '定安']
    });
  }

  /* ── 「使用牌后」同点触发：【定安】+【蹈节】 ─────────────── */

  /**
   * 这张牌本回合结算完毕后会用到的牌名（转化牌按当作的牌名）。
   * ★ 同名口径（2026-12-29）：杀 / 火杀 / 雷杀算同一个牌名「杀」—— 与
   *   Game.settleUsedCard 的 turnNameUse 计数同源（都走 SGS.Cards.sameNameOf）。
   */
  function usedNameOf(card, info) {
    const asType = (info && info.asType) || null;
    if (SGS.Cards && typeof SGS.Cards.sameNameOf === 'function') {
      const k = SGS.Cards.sameNameOf(card, asType);
      if (k) return k;
    }
    const type = asType || (card && card.type) || '';
    const n = (SGS.Cards && typeof SGS.Cards.nameOf === 'function')
      ? SGS.Cards.nameOf(type) : '';
    return n || cardNameOf(card) || '';
  }

  /**
   * 预判【定安】**这一手**会不会触发。
   * 用在 onUseCardSettled 阶段：此时 game.turnNameUse 还没累加（累加在随后的
   * 全场广播之前），所以「这一次用完之后正好是第二次」= 当前次数 + 1 === 2。
   */
  function dinganWillTrigger(player, game, card, info) {
    if (!player || player.dead || !game || game.over || game.aborted) return false;
    if (!hasSkill(player, '定安')) return false;
    if (game.turnBrink) return false;
    const name = usedNameOf(card, info);
    if (!name) return false;
    const used = (game.turnNameUse && game.turnNameUse[name]) || 0;
    return used + 1 === 2;
  }

  /**
   * 同一张牌结算完毕后，【定安】与【蹈节】可能同时触发（例：荀彧使用的
   * 【无懈可击】正好是本回合第二次）—— 与荀采 / 荀攸同款：由**玩家选择先
   * 发动哪个**；AI 默认定安先。两个技能在真正执行前都重新判定一次
   * （先发动的那个可能让后一个不再成立：蹈节选了永久失去【定安】、
   * 或蹈节失血把自己送进濒死后本回合不能再触发定安）。
   */
  async function settleUse(game, player, card, info) {
    const canDing = dinganWillTrigger(player, game, card, info);
    const canDj = canDaojie(player, card, info);
    if (!canDing || !canDj) return false;   // 只有一个能触发 → 各走自己的默认路径
    info = info || {};
    const name = usedNameOf(card, info);
    // ★ 这一张牌的定安在本函数里处理，随后 settleUsedCard 的全场广播不再重复触发
    player._dinganHandledId = String(card && card.id != null ? card.id : '');
    let order = ['定安', '蹈节'];
    if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
      const first = await game.askChoice(player, {
        name: '使用牌后',
        desc: '【定安】与【蹈节】同时触发，请选择先发动哪个。',
        choices: [
          { label: '先发动【定安】', value: '定安' },
          { label: '先发动【蹈节】', value: '蹈节' }
        ]
      });
      if (first === '蹈节') order = ['蹈节', '定安'];
    }
    for (const n of order) {
      if (!player || player.dead || game.over || game.aborted) return true;
      if (n === '定安') {
        // dingan 内部会再查 技能是否还在 / 本回合是否已濒死 / count
        await dingan(player, game, player, card,
          Object.assign({}, info, { name: name, count: 2 }));
      } else if (canDaojie(player, card, info)) {
        await daojie(game, player, card, info);
      }
    }
    return true;
  }

  /* ======================================================================
   * 族荀彧专属 AI：SGS.XunYuZuAI（2027-01-01）
   *   定安① 选「非目标角色」（多出来的 1 张给谁）
   *   定安② 手牌最多者：伤害 or 弃同名牌；并列最多时挑谁
   *   抚宁   交给谁 / 给多少 / 给哪一色 / 发不发动（全部按净收益）
   *   （蹈节在 js/clanskills/daojie.js 统一实现，AI 口径未改）
   *
   * ★ 量纲（与 data/sellblood-values.js 的卖血表同源；2027-01-02 用户口径修订后整体 ×2）：
   *   1 点体力 = 2.0；本模块 1 张未知牌 = 0.6（旧口径 1.0 / 0.3 的 ×2 —— 卡价相对体力的
   *   比例保持 2027-01-01 标定不变，卖血表数值同步 ×2，两边加减时量级一致）；
   *   卖血表里称象 2.6 / 筹策 2.4 高于单张，是因为它们附带选牌 / 天妒判红给先辅角色两张等
   *   额外收益。下面的卡值、代价、收益全部用同一套量纲，返回的都是「我方（荀彧一方）的
   *   收益」：正 = 赚、负 = 亏。
   *
   * ① 定安②（dinganValue）：伤害分 vs 弃牌分，取大者
   *    伤害分（敌方） = 扣护甲后的 hpLoss × 2.0 + 打进濒死/击杀 +3.0 − own(卖血表)
   *                    （own = 对方受伤自身能赚的：曹操技能伤害无牌可拿、只摸 1 张 = 1.0
   *                      → 打敌曹操 2.0 − 1.0 = 1.0；定安的伤害是技能伤害、无牌可拿 → 传 noCard: true；
   *                      护甲全挡 → hpLoss 0，只剩 −own；张华穿屋等按表扣）
   *    伤害分（队友） = own − hpLoss × 代价（1 血 2.0 / 2 血 2.8 / 1 血 5.2 /
   *                    主公 6.0 / 致死 80）→ 队友曹操便宜，队友残血很贵
   *    弃牌分         = 被弃那组同名牌的 Σ 卡值（并列组按「被弃者会挑最低的一组」估）；
   *                    敌方取正、队友取负。→ 弃 1 张(0.6) 换 1 点伤害(2.0) 不再发生；
   *                    弃 4 杀(2.4) / 3 桃(2.7) 才值得弃牌。
   *    弃牌分 ≥ 伤害分 → 弃牌（并列偏向弃牌：不触发卖血 / 受伤后技能）。
   *
   * ② 定安② 受害者（pickDinganVictim）：并列手牌最多时按「① 的最佳收益」取最大，
   *    同分偏敌人。
   *
   * ③ 定安①（mateScore）：多出来的 1 张给谁 ——
   *    自己：手牌 < 体力上限 0.84 / 刚好 = 上限 0.64 / 溢出 0.40；
   *    队友：0.60 +（手牌 < 体力 0.16）−（给了就成唯一手牌最多 0.50 定安反噬）；
   *    敌人：−3.0。
   *
   * ④ 抚宁（funingPlan）：对每个候选目标 × 每套候选批次（红 / 黑 / 全部含装备）
   *    按净收益挑最优（给 n 张，n 从 X 枚举到池子全满）：
   *      · 自己失去的牌：卡值（队友视角换成「这张牌对队友的用处」）
   *      · 队友：+（对队友用处 − 自己舍不得）；队友手牌+1 ≤ 体力 → 拿得住 +0.12，
   *        否则 −0.16；队友技能额外加成（强识同类别 +0.3 / 龙魂♥ +0.3 /
   *        咆哮的杀 +0.12 / 奇策 +0.1）
   *      · 敌人：−（自己舍不得 + 对敌人的卡值）→ 只剩低价值牌（闪电 0.10、
   *        借刀 0.28、铁索 0.36、多余装备 0.48…）才可能送
   *      · 手牌调整（给牌数 > 本回合受伤角色数）：自己手牌补回体力上限 →
   *        每补 1 张 +0.6（「给越多越赚」的来源；给得少但会触发调整时更明显）
   *      · 同色回血：hp 0 / 1 / 2 / ≥3 时分别值 7.0 / 4.0 / 2.4 / 1.6
   *      · 定安联动（topInfo，比较对象 = 除荀彧和目标外的存活者手牌最多者）：
   *        敌人「喂」成手牌最多（并列也算，并列时定安② 会挑敌人）+0.90；
   *        队友被喂成唯一手牌最多（给之前不是）−0.80
   *    净收益 > 0 才发动。军争按「T 是队友的后验概率 q」做期望加权：
   *      q × 队友口径净收益 + (1 − q) × 敌人口径净收益（同一批牌分别按两种口径算，
   *      候选批次 = 两种口径各自排好序的前缀；非军争 q ∈ {0, 1} → 退化成纯分支）。
   *      开局主忠后验只有 0.25 这种「大概率不是队友」的猜测期，不会满额兑现队友
   *      加成 / 定安联动，只有回血 / 补到上限这种硬收益才给；q ≥ 0.6 记 ally 供日志。
   * ====================================================================== */
  const XY_AI = (function () {
    const CFG = {
      hp: 2.0,                  // 1 点体力
      card: 0.6,                // 1 张未知牌（本模块标定值 = 旧 0.3 × 2；与卖血表同为 1 体力 = 2.0 量纲）
      enemyKill: 3.0,           // 敌方被打进濒死 / 击杀
      allyKill: 80,
      allyHit: { hp: 2.0, low2: 2.8, low1: 5.2, lord: 6.0 },
      healAt: [7.0, 4.0, 2.4, 1.6],   // 回复 1 点体力的价值：hp 0 / 1 / 2 / ≥3
      mate: {
        self: 0.64, selfNeed: 0.84, selfFull: 0.40,
        ally: 0.60, allyRoom: 0.16, allyTop: 0.50, enemy: -3.0
      },
      funing: {
        allyTop: 0.80,          // 把队友喂成唯一手牌最多 → 定安② 反噬
        enemyTop: 0.90,         // 把敌人喂成手牌最多 → 定安② 落到他头上
        allyRoom: 0.12,         // 队友拿得住（手牌 +1 ≤ 体力）
        allyOverflow: -0.16,    // 队友拿了要弃
        blend: true             // 军争按「队友概率 q」期望加权（见 funingPlan）
      },
      allyProb: 0.6             // 军争：主忠后验 ≥ 0.6 才当队友（概率，不随量纲变）
    };
    /* 卡值（与 CFG.card 同量纲，1 张未知牌 = 0.6）：好牌略高于 0.6，废牌远低于 0.6 */
    const CARD_VAL = {
      tao: 0.90, wuzhong: 0.90, shunshou: 0.76, guohe: 0.76,
      juedou: 0.72, wanjian: 0.68, nanman: 0.68, taoyuan: 0.68,
      huogong: 0.68, chubuyi: 0.68,
      shan: 0.66, jiu: 0.64, sha: 0.60, huosha: 0.60, leisha: 0.60,
      wuxiekeji: 0.60, wugufengdeng: 0.60,
      lebusishu: 0.44, bingliangcunduan: 0.44,
      tiesuolianhuan: 0.36, jiedaosharen: 0.28,
      shandian: 0.10
    };
    const EQUIP_VAL = 0.48;

    function cardVal(c) {
      if (!c) return 0;
      const C = SGS.Cards || {};
      const t = c.type;
      if (typeof C.isEquip === 'function' && C.isEquip(t)) return EQUIP_VAL;
      if (Object.prototype.hasOwnProperty.call(CARD_VAL, t)) return CARD_VAL[t];
      if (typeof C.isDelayed === 'function' && C.isDelayed(t)) return 0.4;
      return CFG.card;
    }

    /** 这张牌对角色 T 的「技能额外用处」（队友加、敌人同样加 → 送给敌人更亏） */
    function skillCardBonus(T, card) {
      if (!T || !card || typeof T.hasSkill !== 'function') return 0;
      const C = SGS.Cards || {};
      let b = 0;
      if (T.hasSkill('强识') && T.qiangshiCategory && typeof C.categoryOf === 'function' &&
          C.categoryOf(card.type) === T.qiangshiCategory) b += 0.3;
      if (T.hasSkill('龙魂') && card.suit === '\u2665') b += 0.3;
      if (T.hasSkill('咆哮') && /sha$/.test(String(card.type || ''))) b += 0.12;
      if (T.hasSkill('奇策')) b += 0.1;
      return b;
    }

    /** 这张牌交到队友 T 手里值多少（卡值 + 技能加成 + 拿不拿得住） */
    function allyCardVal(T, card) {
      let v = cardVal(card);
      if (!T || !card) return v;
      v += skillCardBonus(T, card);
      const handN = (T.hand || []).length;
      const cap = Math.max(0, T.hp || 0);
      if (handN + 1 <= cap) v += CFG.funing.allyRoom;
      else v += CFG.funing.allyOverflow;
      return v;
    }

    /** 军争按身份后验、其他模式按公开阵营：T 是队友的概率（0~1） */
    function allyProb(game, player, other) {
      if (!other || other === player) return 1;
      if (!game || !game.identityMode) return isAlly(game, player, other) ? 1 : 0;
      const ai = game.ai;
      const JZ = SGS.Junzheng;
      const campOf = (r) => (JZ && typeof JZ.campOf === 'function') ? JZ.campOf(r) : r;
      const myCamp = campOf(player.identity || '');
      if (myCamp === 'renegade') return 0;
      let known = null;
      if (other.identity === 'lord' || other.isLord) known = 'lord';
      else if (other.identityRevealed && other.identity) known = other.identity;
      else if (other.dead) known = other.identity || null;
      if (!known && ai && typeof ai.knownRole === 'function') known = ai.knownRole(player, other);
      if (known) return campOf(known) === myCamp ? 1 : 0;
      const p = (ai && typeof ai.beliefProbs === 'function') ? ai.beliefProbs(player, other) : null;
      if (!p) return 0;
      if (myCamp === 'lord') return (p.lord || 0) + (p.loyal || 0);
      if (myCamp === 'rebel') return p.rebel || 0;
      return 0;
    }

    /** 给对方 T 喂 addHandN 张手牌后，T 在定安②（手牌最多的其他角色）里的位置 */
    function topInfo(game, player, T, addHandN) {
      const rest = ((game && game.players) || []).filter((p) =>
        p && !p.dead && p !== player && p !== T);
      if (!rest.length) {
        // 只有荀彧和 T 两人（1v1）：定安② 只能落到 T 头上，给牌不改变目标
        return { before: false, after: false, geBefore: false, geAfter: false, maxOther: 0 };
      }
      let mx = 0;
      rest.forEach((p) => { mx = Math.max(mx, (p.hand || []).length); });
      const before = (T.hand || []).length;
      const after = before + Math.max(0, addHandN || 0);
      return {
        before: before > mx, after: after > mx,
        geBefore: before >= mx, geAfter: after >= mx,
        maxOther: mx
      };
    }

    /**
     * 卖血表：受害者 t 自己受伤 1 点能赚多少（量纲与卡值一致；无表/无技能 → 0）。
     * ★ 定安的伤害是技能伤害（没有「造成伤害的牌」）→ 传 noCard: true：
     *   曹操【奸雄】只能摸 1 张（1.0）而拿不到牌（有牌时表里是 2.2 - 1.0 = 1.2 额外），
     *   否则会把「打曹操」估得比实际便宜（队友曹操被多打、敌人曹操被少打）。
     */
    function sellOwn(game, player, victim) {
      try {
        if (SGS.SellBloodValues && typeof SGS.SellBloodValues.own === 'function') {
          const v = Number(SGS.SellBloodValues.own(victim, 1, false,
            { game: game, player: player, ai: game && game.ai, noCard: true }));
          return isFinite(v) ? v : 0;
        }
      } catch (e) { /* 卖血表异常不影响定安决策 */ }
      return 0;
    }

    /* ── ① 定安②：伤害 vs 弃牌 ─────────────────────────────── */

    /** 手牌里「最多的同名牌」分组；并列时按被弃者会挑的最低卡值组估 */
    function bestSameNameValue(hand) {
      const buckets = Object.create(null);
      (hand || []).forEach((c) => {
        const n = cardNameOf(c);
        if (!n) return;
        (buckets[n] || (buckets[n] = [])).push(c);
      });
      const names = Object.keys(buckets);
      if (!names.length) return null;
      const max = Math.max.apply(null, names.map((n) => buckets[n].length));
      let minSum = Infinity;
      names.forEach((n) => {
        if (buckets[n].length !== max) return;
        let s = 0;
        buckets[n].forEach((c) => { s += cardVal(c); });
        if (s < minSum) minSum = s;
      });
      if (!isFinite(minSum)) return null;
      return { max: max, value: minSum };
    }

    /**
     * 定安② 对 victim 的两种处理打分（我方视角收益）。
     * @returns { mode:'damage'|'discard', dmg:number, disc:number, best:number }
     */
    function dinganValue(game, player, victim) {
      const out = { mode: 'damage', dmg: 0, disc: 0, best: 0 };
      if (!victim) return out;
      const ally = isAlly(game, player, victim);
      const hand = victim.hand || [];
      const own = sellOwn(game, player, victim);
      const hp = victim.hp || 0;
      const armor = Math.max(0, victim.armor || 0);
      const hpLoss = Math.max(0, 1 - Math.min(armor, 1));
      if (ally) {
        let coef = CFG.allyHit.hp;
        if (hpLoss > 0 && hp - hpLoss <= 0) coef = CFG.allyKill;
        else if (hp <= 1) coef = CFG.allyHit.low1;
        else if (victim.isLord || victim.identity === 'lord') coef = CFG.allyHit.lord;
        else if (hp <= 2) coef = CFG.allyHit.low2;
        out.dmg = own - hpLoss * coef;
      } else {
        let s = hpLoss * CFG.hp - own;
        if (hpLoss > 0 && hp - hpLoss <= 0) s += CFG.enemyKill;
        out.dmg = s;
      }
      const grp = hand.length ? bestSameNameValue(hand) : null;
      if (grp) out.disc = ally ? -grp.value : grp.value;
      out.best = grp ? Math.max(out.dmg, out.disc) : out.dmg;
      // 没牌可弃 → 只能伤害；弃牌分 ≥ 伤害分 → 弃牌（并列时躲开卖血 / 受伤后技能）
      //   （1e-9 容差：1.0 − 0.7 = 0.30000000000000004 这种浮点误差按并列处理）
      out.mode = (grp && out.disc >= out.dmg - 1e-9) ? 'discard' : 'damage';
      return out;
    }

    /** 定安② 手牌并列最多：按 dinganValue 的最佳收益挑；同分偏敌人 */
    function pickDinganVictim(game, player, pool) {
      let best = null, bs = -Infinity;
      (pool || []).forEach((p) => {
        const r = dinganValue(game, player, p);
        let s = r.best;
        if (s === bs && best && !isAlly(game, player, p) && isAlly(game, player, best)) {
          s += 1e-6;
        }
        if (s > bs) { bs = s; best = p; }
      });
      return best;
    }

    /* ── ② 定安①：选非目标角色（多出来的 1 张给谁）────────────── */

    function mateScore(game, player, p) {
      if (!p) return -Infinity;
      if (p === player) {
        const hand = (player.hand || []).length;
        const maxHp = player.maxHp || 3;
        if (hand < maxHp) return CFG.mate.selfNeed;
        if (hand >= maxHp + 1) return CFG.mate.selfFull;
        return CFG.mate.self;
      }
      if (isAlly(game, player, p)) {
        let v = CFG.mate.ally;
        if ((p.hand || []).length < (p.hp || 0)) v += CFG.mate.allyRoom;
        const t = topInfo(game, player, p, 1);
        if (t.after && !t.before) v -= CFG.mate.allyTop;
        return v;
      }
      return CFG.mate.enemy;
    }

    function pickDinganMate(game, player, pool) {
      let best = null, bs = -Infinity;
      (pool || []).forEach((p) => {
        const s = mateScore(game, player, p);
        if (s > bs) { bs = s; best = p; }
      });
      return best;
    }

    /* ── ③ 抚宁：给谁 / 给多少 / 给哪一色 ───────────────────── */

    function healWorth(player) {
      const hp = (player && player.hp) || 0;
      if (hp <= 0) return CFG.healAt[0];
      if (hp === 1) return CFG.healAt[1];
      if (hp === 2) return CFG.healAt[2];
      return CFG.healAt[3];
    }

    /** 单张牌的「给牌代价」：队友 = 自己舍不得 − 队友用处；敌人 = 自己舍不得 + 对方得益 */
    function giveCost(T, c, ally) {
      const ov = cardVal(c);
      if (ally) return ov - allyCardVal(T, c);
      return ov + cardVal(c) + skillCardBonus(T, c);
    }

    /** 给 T 这组牌的净收益（我方视角） */
    function planNet(game, player, T, ally, cards, hand, damaged, heal, maxHp) {
      const n = cards.length;
      const handCount = hand.length;
      let handN = 0;
      cards.forEach((c) => { if (hand.indexOf(c) >= 0) handN++; });
      const adjust = n > damaged;
      let net = 0;
      cards.forEach((c) => {
        const ov = cardVal(c);
        if (ally) net += allyCardVal(T, c) - ov;
        else net -= (ov + cardVal(c) + skillCardBonus(T, c));
      });
      // 手牌调整（给牌数 > 本回合受伤角色数）→ 手牌恰好调到体力上限
      if (adjust) {
        const after = handCount - handN;
        if (after < maxHp) net += (maxHp - after) * CFG.card;
      }
      // 同色 → 回 1 点体力（自己回，与交给谁无关）
      const colors = cards.map(colorOf);
      const same = colors.length > 0 && colors[0] &&
        colors.every((x) => x === colors[0]);
      if (same) net += heal;
      // 定安② 联动（手牌最多）
      const t = topInfo(game, player, T, handN);
      let top = 0;
      if (ally) {
        if (t.after && !t.before) top = -CFG.funing.allyTop;
      } else {
        if (t.geAfter && !t.geBefore) top = CFG.funing.enemyTop;
      }
      net += top;
      return { net: net, handN: handN, adjust: adjust, same: same, top: top };
    }

    /**
     * 抚宁的 AI 总决策：对每个候选目标 × 每套候选批次（红 / 黑 / 全部含装备）
     * × 每个给牌数 n（从 X 到池子全满）算净收益，返回最优方案。
     * @param {object} onlyTarget 可选：只评这一个目标（真人已选定目标时的兜底）
     * @returns { target, ally, prob, cards, net, adjust, same, top } | null
     */
    function funingPlan(game, player, X, onlyTarget) {
      if (!game || !player || player.dead || !(X >= 1)) return null;
      const hand = (player.hand || []).slice();
      const equips = (SGS.Equipment && typeof SGS.Equipment.allCards === 'function')
        ? (SGS.Equipment.allCards(player) || []) : [];
      if (hand.length + equips.length < X) return null;
      const maxHp = player.maxHp || 3;
      const damaged = (game.turnDamagedSeats && game.turnDamagedSeats.size) || 0;
      const heal = healWorth(player);
      let targets = aliveOthers(game, player);
      if (onlyTarget) targets = targets.filter((p) => p === onlyTarget);
      let best = null;
      const pools = [
        hand.filter((c) => colorOf(c) === 'red'),
        hand.filter((c) => colorOf(c) === 'black'),
        hand.concat(equips)
      ];
      targets.forEach((T) => {
        const prob = allyProb(game, player, T);
        const ally = prob >= CFG.allyProb;
        // ★ 军争期望值口径：把牌交给 T 的净收益按「T 是队友的概率 q」加权：
        //   q × 队友口径收益 + (1 − q) × 敌人口径收益（同样的牌、同样的回血 /
        //   调整 / 定安联动项，只换「这张牌给对方值多少」的算法）。
        //   非军争 q ∈ {0, 1} → 退化成纯队友 / 纯敌人分支，与逐张排序完全等价；
        //   军争开局 q = 0.25 这类「多数可能是敌人」的猜测期，就不会满额兑现
        //   队友加成 / 敌人联动，只有收益足够硬（残血回血、补到上限）才给。
        const q = CFG.funing.blend ? Math.max(0, Math.min(1, prob)) : (ally ? 1 : 0);
        const cand = [];
        const seen = new Set();
        [true, false].forEach((mode) => {
          pools.forEach((list) => {
            if (list.length < X) return;
            const ranked = list.map((c) => ({ c: c, cost: giveCost(T, c, mode) }));
            ranked.sort((a, b) => a.cost - b.cost);
            for (let n = X; n <= ranked.length; n++) {
              const key = ranked.slice(0, n).map((x) => String(x.c.id)).join(',');
              if (seen.has(key)) continue;
              seen.add(key);
              cand.push(ranked.slice(0, n).map((x) => x.c));
            }
          });
        });
        // 兜底：若两种口径的排序在「同价并列」上出现差异，候选里至少各有其一
        pools.forEach((list) => {
          if (list.length < X) return;
          for (let n = X; n <= list.length; n++) {
            const key = list.slice(0, n).map((x) => String(x.id)).join(',');
            if (seen.has(key)) continue;
            seen.add(key);
            cand.push(list.slice(0, n));
          }
        });
        cand.forEach((cards) => {
          const rA = planNet(game, player, T, true, cards, hand, damaged, heal, maxHp);
          const rE = planNet(game, player, T, false, cards, hand, damaged, heal, maxHp);
          const net = q === 1 ? rA.net : (q === 0 ? rE.net : q * rA.net + (1 - q) * rE.net);
          const r = ally ? rA : rE;
          if (!best || net > best.net + 1e-9) {
            best = {
              target: T, ally: ally, prob: prob, cards: cards,
              net: net, adjust: r.adjust, same: r.same, top: r.top
            };
          }
        });
      });
      return best;
    }

    return {
      CFG: CFG,
      CARD_VAL: CARD_VAL,
      cardVal: cardVal,
      skillCardBonus: skillCardBonus,
      allyCardVal: allyCardVal,
      allyProb: allyProb,
      bestSameNameValue: bestSameNameValue,
      dinganValue: dinganValue,
      pickDinganVictim: pickDinganVictim,
      mateScore: mateScore,
      pickDinganMate: pickDinganMate,
      funingPlan: funingPlan,
      healWorth: healWorth
    };
  })();
  SGS.XunYuZuAI = XY_AI;

  /* ── 角色数据 ───────────────────────────────────────────── */

  const data = {
    id: 'xunyu-zu',
    name: '荀彧',
    displayName: '荀彧',
    form: '族',              // ★ 形态名：角色框内写在「荀彧」前面
    title: '宏汉公衡',
    faction: '群',
    clan: '颍川荀氏',
    image: 'QUN-ZU-XunYu.webp',
    maxHp: 3,
    avatar: '彧',
    gender: 'male'
  };

  /** —— 基础技能 —— */
  const skill = {
    name: '定安',
    titles: '定安 · 抚宁 · 蹈节',
    desc: '定安（锁定技）：当一个牌名的牌每回合第二次被使用后，若本回合未有角色' +
      '进入过濒死状态，你与一名非目标角色各摸一张牌（每回合每名角色限一次），' +
      '然后你对手牌最多的其他角色造成1点伤害，或令其弃置手牌中最多的同名牌。｜' +
      '抚宁：每轮你的体力值首次变化后，你可将至少X张牌交给一名角色（X为你已损失' +
      '体力值）。若交给的牌：颜色均相同，你回复1点体力；数量大于本回合受到过伤害' +
      '的角色数，你将手牌调整至体力上限。｜' +
      '蹈节（宗族技，锁定技）：当你每回合首次使用非伤害锦囊牌后，你失去1点体力' +
      '或一个锁定技令一名同族角色获得此牌。',
    active: false,

    /** ★ 定安：全场「使用一张牌结算完毕后」广播（任何角色使用都算） */
    async onAnyUseCardSettled(player, game, user, card, info) {
      // ★ 自己使用的那张牌若已在 onUseCardSettled 里和【蹈节】排过先后，
      //   这里不再重复触发（详见 settleUse）
      const cid = String(card && card.id != null ? card.id : '');
      if (player && player._dinganHandledId !== undefined &&
          player._dinganHandledId !== null &&
          player._dinganHandledId === cid) {
        player._dinganHandledId = null;
        return;
      }
      await dingan(player, game, user, card, info);
    },

    /** ★ 抚宁：自己的体力值变化后（伤害 / 失去体力 / 回复都算） */
    async onHpChanged(player, game, delta, reason) {
      await funing(player, game, delta, reason);
    },

    /** ★ 蹈节：自己的「使用一张锦囊牌完整结算完毕后」 */
    async onUseCardSettled(player, game, card, info) {
      // ★ 与【定安】同时触发时先让玩家选先后（settleUse 内部处理两个技能）
      if (await settleUse(game, player, card, info)) return;
      if (canDaojie(player, card, info)) await daojie(game, player, card, info);
    },

    /** 【蹈节】永久失去的锁定技（定安 / 蹈节）：UI 直接隐藏对应技能按钮 */
    lost(player, name) {
      return SGS.DaoJie.isLost(player, name);
    }
  };

  Characters[data.id] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
