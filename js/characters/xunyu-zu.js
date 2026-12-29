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
 *     · ★ AI 给牌（用户口径 2026-12-28）：交给**队友**时把「颜色最多的那一色」牌
 *       **全部**交出去 —— 同色白回 1 点体力，且张数一旦大于本回合受伤角色数，
 *       手牌会被调整回体力上限（多交不多亏，能给的全给）；这一色凑不满 X 张、
 *       或交出后不会触发手牌调整（多交纯白送）时，只交最该丢的那 X 张。
 *       1v1 这类没有队友的局，只交最该丢的 X 张，不多送。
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
   * 真人从候选里点一名（只有一名则直接用）；AI 优先队友，没有队友时选自己。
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
    const ally = pool.find((p) => p !== player && isAlly(game, player, p));
    if (ally) return ally;
    return pool.indexOf(player) >= 0 ? player : pool[0];
  }

  /** 手牌最多的其他角色（并列最多时由荀彧选；AI 优先敌人） */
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

  /** AI：伤害还是弃牌？（敌方先砍，队友则只拆牌） */
  function aiDinganChoice(game, player, victim) {
    if (!victim) return 'damage';
    const ally = isAlly(game, player, victim);
    const hand = (victim.hand || []).length;
    if (ally) return 'discard';
    // 手牌很少 / 没牌可弃 → 直接砍
    if (hand < 2) return 'damage';
    // 残血敌人优先补刀，否则拆掉他最多的同名牌
    if (victim.hp <= 1) return 'damage';
    return 'discard';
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

  /** AI：这一轮要不要发动抚宁？ */
  function aiWantsFuning(game, player, X) {
    const total = cardCount(player);
    if (total < X) return false;
    const hand = (player.hand || []).length;
    const maxHp = player.maxHp || 3;
    const damaged = (game.turnDamagedSeats && game.turnDamagedSeats.size) || 0;
    // ① 能凑出同色 X 张 → 白回 1 点体力，值得
    const pool = (player.hand || []).slice();
    const reds = pool.filter((c) => colorOf(c) === 'red').length;
    const blacks = pool.length - reds;
    if (reds >= X || blacks >= X) return true;
    // ② 交的牌数能超过「本回合受伤角色数」且手牌偏低 → 换一次调整
    if (X > damaged && hand <= maxHp) return true;
    // ③ 手牌明显超出体力上限 → 顺手甩出去
    if (hand > maxHp + 1) return true;
    return false;
  }

  /** 按 AI 弃牌估值排序：最该丢的排在最前（与弃牌阶段同一口径） */
  function byDiscardValue(game, player, pool) {
    const out = pool.slice();
    if (!out.length || !game || !game.ai ||
        typeof game.ai.pickDiscards !== 'function') return out;
    const ids = game.ai.pickDiscards(player, (player.hand || []).length) || [];
    const rank = new Map();
    ids.forEach((id, i) => rank.set(String(id), i));
    const rankOf = (c) => {
      const k = String(c && c.id);
      return rank.has(k) ? rank.get(k) : 999;    // 装备牌不在弃牌序列里 → 排最后
    };
    out.sort((a, b) => rankOf(a) - rankOf(b));
    return out;
  }

  /**
   * AI 选【抚宁】要交的牌（用户口径 2026-12-28）。
   * ★ 交给**队友**：取手牌里「颜色最多的那一色」，把这一色**全部**交出去
   *   —— 同色 → 白回 1 点体力；张数大于本回合受伤角色数时还会把手牌调整回
   *   体力上限（调整是「恰好调到上限」，所以这一色交多少都不影响自己最后的
   *   手牌数，能给的全给）。
   *   · 这一色凑不满 X 张 → 换另外一色试；两色都不够 → 走兜底。
   *   · 这一色张数 ≤ 受伤角色数（交出后不会触发手牌调整）→ 只交最该丢的 X 张，
   *     剩下的留在手里，多交纯白送。
   * ★ 交给敌人（1v1 之类没有队友的局）：只交最该丢的 X 张，不多送。
   * ★ 兜底（凑不出同色 X 张）：手牌按弃牌价值从低到高取 X 张，不够再动装备。
   */
  function pickAiFuningCards(game, player, X, toAlly) {
    const hand = (player.hand || []).slice();
    const equips = (SGS.Equipment && typeof SGS.Equipment.allCards === 'function')
      ? (SGS.Equipment.allCards(player) || []) : [];
    if (toAlly) {
      const damaged = (game.turnDamagedSeats && game.turnDamagedSeats.size) || 0;
      const tally = { red: [], black: [] };
      hand.forEach((c) => {
        const k = colorOf(c);
        if (k) tally[k].push(c);
      });
      // 颜色最多的一色（并列时优先红：红牌更耐打，交给队友不算亏）
      const order = tally.red.length >= tally.black.length
        ? ['red', 'black'] : ['black', 'red'];
      for (const color of order) {
        const batch = byDiscardValue(game, player, tally[color]);
        if (batch.length < X) continue;              // 这一色凑不满，换另一色
        // 张数 > 受伤角色数 → 手牌会调整回体力上限，交多少都不亏 → 全给
        if (batch.length > damaged) return batch.slice();
        return batch.slice(0, X);                    // 不触发调整 → 只交够数
      }
    }
    // 兜底：手牌挑最该丢的 X 张（凑不出同色 → 回不了血，尽量少亏），不够再动装备
    const out = byDiscardValue(game, player, hand).slice(0, X);
    if (out.length < X) out.push.apply(out, equips.slice(0, X - out.length));
    return out;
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
    if (SGS.isDecider(player)) {
      yes = await game.askOptional(player, {
        name: '抚宁', context: 'funing',
        desc: '【抚宁】：你本轮体力值首次变化，可将至少 ' + X + ' 张牌（手牌 / 装备）' +
          '交给一名其他角色。交给的牌颜色均相同则你回复 1 点体力；' +
          '张数大于本回合受到过伤害的角色数则你把手牌调整至体力上限。',
        yes: '发动', no: '不发动'
      });
    } else {
      yes = aiWantsFuning(game, player, X);
    }
    if (!yes || game.aborted || game.over || player.dead) return;

    // ① 选目标：一名其他角色（真人点选；AI 优先队友）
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
    if (!target) target = others.find((p) => isAlly(game, player, p)) || others[0];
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
      // AI：交给队友时把「颜色最多的那一色」全部交出去（同色白回 1 血；
      //     张数超过本回合受伤角色数还会把手牌摸回体力上限 → 多交不多亏）
      const toAlly = target !== player && isAlly(game, player, target);
      const pick = pickAiFuningCards(game, player, X, toAlly);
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