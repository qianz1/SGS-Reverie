/**
 * characters/guijinyang.js
 * 【幻】鬼金羊 —— 体力 3，男，称号「宿影暗渡」，三技能「影渡 / 长星 / 谜夜」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   影渡（锁定技）
 *     · 游戏开始时没有初始「宿影阵」（player.suyingCount = 0，无 onGameStart 开局获得；
 *       2027-01-02 改动移除原「游戏开始时获得 2 枚」）。
 *     · 每轮限 X 次（X = 当前存活角色数）：当一名**其他角色**使用牌结算完毕后
 *       （hook.onAnyUseCardSettled，Game.settleUsedCard 全场广播），鬼金羊获得
 *       1 枚「宿影阵」（使用者 `user === player` 时即自己使用的牌不获得）；本轮已获得次数记在 player.suyingGainedRound（resetRound
 *       清零）。
 *     · 当「宿影阵」数 ≥ 3 时：弃置全部「宿影阵」（计数归零、标记移除），
 *       获得一名其他角色的一张牌（手牌 / 装备区，走 Game.gainCardFrom），
 *       然后重铸至多两张自己的牌（手牌 / 装备区均可，可选 0~2 张）。
 *     · 重铸口径（用户 2027-01-02）：多张重铸是**统一的一次性重铸** —— 先把
 *       选中的 N 张牌一次性全部置入弃牌堆（装备区牌照常结算失去装备），再一次性
 *       摸 N 张；不再一张一张地重铸 / 逐张摸牌。
 *
 *   长星（主动技，出牌阶段，每两轮限一次）
 *     · 弃置所有黑色手牌（至少要有 1 张才能发动）→ 令一名**未以此法选择过的
 *       角色**翻面（含自己；每名角色整局只能被长星选择一次，记在
 *       player.longxingUsedSeats 座位数组，跨轮保留）→ 然后你与其各摸两张牌
 *       （指定自己时共摸 4 张：分两次各摸 2 张）。
 *     · 每两轮限一次（用户 2027-01-02 改动）：player.longxingLastRound 记上次
 *       发动时的 game.round；无记录或 game.round - longxingLastRound >= 2 时
 *       才可发动（例：第 1 轮发动 → 第 2 轮不可 → 第 3 轮可）。跨轮保留，不随
 *       回合 / 轮次重置。
 *
 *   谜夜（每轮限一次）
 *     · 当你成为一张【锦囊牌】的唯一目标时，可以取消之（用户 2027-01-02 改动：
 *       只对锦囊牌生效，基本牌 / 装备牌不再能取消）。
 *     · 顶栏左上角「不自谜夜」勾选（player.skipSelfMiYe，默认勾选）：勾选时
 *       自己使用的、以自己为唯一目标的锦囊（如无中生有 / 单目标铁索）不问、
 *       不发动谜夜；取消勾选后才可以取消自己的锦囊。
 *     · 引擎钩子 hook.cancelSoleTarget(player, game, user, card, info) 返回 true
 *       = 取消；由 Game.tryCancelSoleTarget 统一在杀 / 锦囊 / 桃 / 酒 / 装备的
 *       结算前调用，本技能内部再按牌型过滤，只接受锦囊牌。
 *       被取消的牌**仍算使用过**（进入弃牌堆并走 settleUsedCard，影渡等
 *       「使用牌后」技能照常触发）。
 *     · 记账 player.miyeUsed（resetRound 清零）。
 *
 * 立绘 assets/characters/HUAN-GuiJinYang.webp；
 * 语音 HUAN-GuiJinYang_YingDu0 / _ChangXing0 / _MiYe0 / _ZhenWang（后补自动生效）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /* ── 角色数据 ───────────────────────────────────────────────── */

  const data = {
    id: 'guijinyang',
    name: '鬼金羊',
    displayName: '鬼金羊',
    title: '宿影暗渡',
    faction: '幻',
    image: 'GuiJinYang.webp',   // → HUAN-GuiJinYang.webp
    maxHp: 3,
    avatar: '羊',
    gender: 'male'
  };

  const SUYING = '宿影阵';

  function isAlive(p) {
    return !!(p && !p.dead && !(typeof p.isDead === 'function' && p.isDead()));
  }

  /** 牌的颜色：'red' / 'black' / ''（以 card.color 为准，缺省按花色推断） */
  function colorOf(card) {
    if (!card) return '';
    if (card.color) return card.color;
    const s = card.suit;
    if (s === '\u2665' || s === '\u2666') return 'red';
    return s ? 'black' : '';
  }

  const isAlly = (game, me, who) => {
    if (!who) return false;
    if (who === me) return true;
    if (typeof SGS.aiAlly === 'function') return !!SGS.aiAlly(game, me, who);
    return !!(game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(me, who));
  };

  /** 自己的全部牌 = 手牌 + 装备区（技能描述里的「牌」统一口径） */
  function ownCards(player) {
    const out = [];
    const push = (c) => { if (c && out.indexOf(c) < 0) out.push(c); };
    ((player && player.hand) || []).forEach(push);
    if (SGS.Equipment && typeof SGS.Equipment.allCards === 'function') {
      (SGS.Equipment.allCards(player) || []).forEach(push);
    }
    return out;
  }

  function render(game) {
    if (game && game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /** 同步「宿影阵」标记到角色框（数量 0 时移除标记） */
  function syncSuyingMark(player) {
    if (!player) return;
    if (!player.marks || typeof player.marks !== 'object') player.marks = {};
    const n = player.suyingCount || 0;
    if (n > 0) {
      player.marks[SUYING] = {
        suit: String(n),
        tone: 'suying',
        prefix: '影渡',
        desc: '锁定技：每轮限X次（X为存活角色数），当一名其他角色使用牌后获得1枚；' +
          '当「宿影阵」数不小于3时，弃置所有「宿影阵」，' +
          '获得一名其他角色的一张牌，并重铸至多两张牌。'
      };
    } else {
      delete player.marks[SUYING];
    }
  }

  /* ── 影渡：一次性重铸（多张统一一次性置入弃牌堆，再一次性摸等量牌） ── */

  async function reforgeCards(game, player, cards) {
    const list = [];
    for (const c of (cards || [])) {
      if (!c) continue;
      const entry = (SGS.Zones && typeof SGS.Zones.findConversionCard === 'function')
        ? SGS.Zones.findConversionCard(player, c.id) : null;
      if (entry && entry.card && list.indexOf(entry.card) < 0) list.push(entry.card);
    }
    if (!list.length) return 0;

    // ① 同时展示选中的 N 张牌
    if (typeof game.presentCards === 'function') {
      await game.presentCards(list, player, {
        dest: 'showcase', note: '影渡重铸',
        from: player.isHuman ? undefined : 'hero'
      });
    } else {
      for (const c of list) {
        if (typeof game.presentCard === 'function') {
          await game.presentCard(c, player, { dest: 'showcase', note: '影渡重铸' });
        }
      }
    }

    // ② 一次性全部置入弃牌堆（先全部离场，再统一摸牌）
    const done = [];
    const lostEquips = [];
    for (const c of list) {
      const entry = (SGS.Zones && typeof SGS.Zones.findConversionCard === 'function')
        ? SGS.Zones.findConversionCard(player, c.id) : null;
      if (!entry) continue;
      const removed = (typeof player.removeCard === 'function') ? player.removeCard(c.id) : null;
      const zoneInfo = (typeof player.lastRemovedZone === 'function') ? player.lastRemovedZone() : null;
      if (typeof player.clearRemovedZone === 'function') player.clearRemovedZone();
      if (!removed) continue;
      if (game.deck && typeof game.deck.discard === 'function') game.deck.discard(removed);
      done.push(removed);
      if (zoneInfo && zoneInfo.zone === 'equip') lostEquips.push(removed);
    }
    if (!done.length) return 0;

    // 装备区的牌离场 → 结算失去装备（白银狮子回血等）
    for (const real of lostEquips) {
      if (typeof game.onEquipmentLost === 'function') await game.onEquipmentLost(player, real);
    }
    // 手牌离手后的「手牌数小于 X」复查（伤逝等）
    if (typeof game.settleHandBelowX === 'function') await game.settleHandBelowX();
    if (game.over || game.aborted || player.dead) return done.length;

    // ③ 再一次性摸等量的牌
    const got = await game.drawCards(player, done.length);
    log(player.name + ' 重铸 ' + done.length + ' 张牌（一次性置入弃牌堆），摸了 ' +
      got.length + ' 张牌。', 'sys');
    return done.length;
  }

  /* ── 影渡：旧占位 AI（SGS.GuiJinYangAI 关闭 / 异常时回退基线） ── */

  function disposableCount(p) {
    if (!p) return 0;
    if (SGS.Zones && typeof SGS.Zones.disposable === 'function') {
      return (SGS.Zones.disposable(p) || []).length;
    }
    return ownCards(p).length;
  }

  function legacyPickSuyingTarget(game, player, pool) {
    const list = (pool || []).filter((p) => p && p !== player && disposableCount(p) > 0);
    if (!list.length) return null;
    const enemies = list.filter((p) => !isAlly(game, player, p));
    const cand = enemies.length ? enemies : list;
    // 优先拿牌更多的敌人（手牌/装备都算），同数量按体力高者
    return cand.slice().sort((a, b) => {
      const d = disposableCount(b) - disposableCount(a);
      if (d) return d;
      return (b.hp || 0) - (a.hp || 0);
    })[0];
  }

  function legacyPickReforge(game, player, own) {
    const hand = ((player && player.hand) || []).slice();
    const ordered = [];
    const push = (c) => { if (c && ordered.indexOf(c) < 0) ordered.push(c); };
    // 先把「最不值钱的手牌」按弃牌序排好（pickDiscards 返回最该弃的在前）
    if (game && game.ai && typeof game.ai.pickDiscards === 'function' && hand.length) {
      try {
        const ids = game.ai.pickDiscards(player, hand.length) || [];
        for (const id of ids) push(hand.find((c) => String(c.id) === String(id)));
      } catch (e) { /* 忽略，退回原始顺序 */ }
    }
    hand.forEach(push);
    // 装备排在后面：手里够两张时就不动装备
    (own || []).forEach((c) => { if (hand.indexOf(c) < 0) push(c); });
    return ordered.slice(0, 2);
  }

  /* ── 长星：可选择的角色（排除已以此法选择过的角色） ──────────── */

  function longxingUsedSeats(player) {
    return (player && Array.isArray(player.longxingUsedSeats)) ? player.longxingUsedSeats : [];
  }

  function longxingSeatUsed(player, seat) {
    if (seat === null || seat === undefined) return false;
    return longxingUsedSeats(player).some((s) => String(s) === String(seat));
  }

  /** 长星候选目标池：存活且整局未被长星选择过的角色（含自己） */
  function longxingTargets(game, player) {
    return ((game && game.players) || []).filter((p) =>
      isAlive(p) && !longxingSeatUsed(player, p.seat));
  }

  function recordLongxingSeat(player, seat) {
    if (seat === null || seat === undefined) return;
    if (!Array.isArray(player.longxingUsedSeats)) player.longxingUsedSeats = [];
    if (!longxingSeatUsed(player, seat)) player.longxingUsedSeats.push(seat);
  }

  /* ── 长星：旧占位 AI 目标选择（回退基线） ───────────────────── */

  function legacyPickLongxingTarget(game, player, pool) {
    const list = (pool || []).filter(isAlive);
    if (!list.length) return null;
    // ① 敌方且未翻面（翻过去 = 跳过其下个回合）：优先；按手牌/体力挑威胁大的
    const foes = list.filter((p) => p !== player && !isAlly(game, player, p) && !p.flipped);
    if (foes.length) {
      return foes.slice().sort((a, b) => {
        const d = ((b.hand || []).length + (b.hp || 0)) - ((a.hand || []).length + (a.hp || 0));
        return d;
      })[0];
    }
    // ② 已翻面的友方（含自己）：翻回正面 = 取消其跳过回合，是帮忙
    const mates = list.filter((p) => isAlly(game, player, p) && p.flipped);
    if (mates.length) {
      return mates.slice().sort((a, b) => (a.hp || 0) - (b.hp || 0))[0];
    }
    return null;
  }

  /* ── 三个技能的 AI 入口：统一委托给文件末尾的 SGS.GuiJinYangAI ── */

  function aiPickSuyingTarget(game, player, pool) {
    const AI = SGS.GuiJinYangAI;
    if (AI && AI.enabled('suyingTarget')) return AI.pickSuyingTarget(game, player, pool);
    return legacyPickSuyingTarget(game, player, pool);
  }

  function aiPickReforge(game, player, own) {
    const AI = SGS.GuiJinYangAI;
    if (AI && AI.enabled('reforge')) return AI.pickReforge(game, player, own);
    return legacyPickReforge(game, player, own);
  }

  function aiPickLongxingTarget(game, player, pool) {
    const AI = SGS.GuiJinYangAI;
    if (AI && AI.enabled('longxing')) return AI.pickLongxingTarget(game, player, pool);
    return legacyPickLongxingTarget(game, player, pool);
  }

  /* ── 长星：主动技执行 ─────────────────────────────────────── */

  async function runChangxing(game, player) {
    if (!game || !player || player.dead || game.over || game.aborted) return false;
    const rd = game.round || 1;
    if (player.longxingLastRound != null && rd - player.longxingLastRound < 2) return false;
    const blacks0 = (player.hand || []).filter((c) => colorOf(c) === 'black');
    if (!blacks0.length) return false;

    const pool = longxingTargets(game, player);
    if (!pool.length) return false;

    let target = null;
    if (!SGS.isDecider(player)) {
      target = aiPickLongxingTarget(game, player, pool);
      if (!target) return false;
      if (typeof SGS.sleep === 'function') await SGS.sleep(60);
    } else {
      const probe = { name: '长星', type: 'skill', id: SGS.uid('changxing') };
      target = await game.selectTarget(player, probe, pool, {
        hint: '【长星】：弃置所有黑色手牌，令一名未以此法选择过的角色翻面，然后你与其各摸两张牌。每两轮限一次。',
        cancelLabel: '取消'
      });
      if (!target) return false;
    }
    if (!isAlive(target) || game.over || game.aborted) return false;
    if (longxingSeatUsed(player, target.seat)) return false;

    // 已确定发动：记账（每两轮限一次：记下本次发动的轮数；记录被选择过的角色座位）
    player.longxingLastRound = rd;
    recordLongxingSeat(player, target.seat);
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '长星');

    const blacks = (player.hand || []).filter((c) => colorOf(c) === 'black');
    log('【长星】：' + player.name + ' 弃置所有黑色手牌（' + blacks.length + ' 张），' +
      '令 ' + target.name + ' 翻面，然后' + (target === player ? '自己摸四张牌' :
        '自己与 ' + target.name + ' 各摸两张牌') + '。', 'sys');

    // ① 弃置所有黑色手牌（走「弃置」，法箓 / 伤逝等照常结算）
    if (blacks.length) {
      if (typeof game.presentCards === 'function') {
        await game.presentCards(blacks, player, {
          dest: 'showcase', note: '长星弃置',
          from: player.isHuman ? undefined : 'hero'
        });
      } else {
        for (const c of blacks) {
          if (typeof game.presentCard === 'function') {
            await game.presentCard(c, player, { dest: 'showcase', note: '长星弃置' });
          }
        }
      }
      for (const c of blacks) {
        if ((player.hand || []).indexOf(c) >= 0 && !game.over && !game.aborted) {
          await game.discardConsumed(player, c, { discard: true });
        }
      }
      if (typeof game.settleHandBelowX === 'function') await game.settleHandBelowX();
    }
    render(game);
    if (game.over || game.aborted || player.dead) return true;

    // ② 令目标翻面
    if (isAlive(target)) {
      const flipped = (typeof target.flip === 'function')
        ? !!target.flip() : !!(target.flipped = !target.flipped);
      log(target.name + ' 翻面（' + (flipped ? '背面朝上' : '正面朝上') + '）。', 'sys');
    }
    render(game);

    // ③ 你与其各摸两张牌（指定自己时 = 分两次各摸 2 张，共摸 4 张）
    if (!game.over && !game.aborted) {
      if (!player.dead) await game.drawCards(player, 2);
      if (!game.over && !game.aborted && isAlive(target)) await game.drawCards(target, 2);
    }
    render(game);
    return true;
  }

  /* ── 影渡：宿影阵达到 3 枚后的结算 ─────────────────────────── */

  async function triggerSuyingArray(game, player) {
    const n = player.suyingCount || 0;
    player.suyingCount = 0;
    syncSuyingMark(player);
    // ★ 技能发动文字（2027-01-02）：格式「角色名 发动【影渡】」供 UI 日志兜底
    //   识别并播放【影渡】技能大字 / 语音（HUAN-GuiJinYang_YingDu0）；同时显式
    //   announceSkill 作为双保险（skillFX 自带 700ms 去重，不会重复播）。
    log(player.name + ' 发动【影渡】，弃置所有「宿影阵」（' + n +
      ' 枚），获得一名其他角色的一张牌，并重铸至多两张牌。', 'sys');
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '影渡');
    render(game);

    // ① 获得一名其他角色的一张牌
    const pool = (game.players || []).filter((p) => p && p !== player && isAlive(p) &&
      disposableCount(p) > 0);
    if (pool.length && !game.over && !game.aborted && !player.dead) {
      let target = null;
      if (!SGS.isDecider(player)) {
        target = aiPickSuyingTarget(game, player, pool);
        if (target && typeof game.gainCardFrom === 'function') {
          const gainOpts = { name: '影渡' };
          const AI = SGS.GuiJinYangAI;
          // 选哪张牌（敌人：最值钱的一张；队友：代价最小的一张）经 pickEntry 注入；
          // 关闭 suyingCard 或 AI 不在时回退旧的随机拿牌
          if (AI && AI.enabled('suyingCard')) {
            gainOpts.pickEntry = (t) => AI.pickSuyingCard(game, player, t);
          }
          await game.gainCardFrom(player, target, gainOpts);
        }
      } else {
        const probe = { name: '影渡', type: 'skill', id: SGS.uid('yingdu') };
        target = await game.selectTarget(player, probe, pool, {
          hint: '【影渡】：请选择一名其他角色，获得其一张牌。',
          noCancel: true
        });
        if (target && typeof game.gainCardFrom === 'function') {
          await game.gainCardFrom(player, target, { name: '影渡' });
        }
      }
    } else if (!pool.length) {
      log('【影渡】：没有其他角色有牌可被获得，跳过「获得一张牌」。', 'sys');
    }
    render(game);
    if (game.over || game.aborted || player.dead) return;

    // ② 重铸至多两张牌（手牌 + 装备区，0~2 张；一次性重铸）
    const own = ownCards(player);
    if (!own.length) return;
    let picked = [];
    if (!SGS.isDecider(player)) {
      picked = aiPickReforge(game, player, own);
      if (typeof SGS.sleep === 'function') await SGS.sleep(60);
    } else if (game.ui && typeof game.ui.waitPick === 'function') {
      const got = await game.ui.waitPick(player, game, {
        minPick: 1,
        maxPick: Math.min(2, own.length),
        allowEquip: true,
        confirmLabel: '重铸',
        cancelLabel: '不重铸',
        hint: '【影渡】：请选择至多两张牌重铸（手牌或装备区均可）；选 1~2 张后点【重铸】，不重铸请点【不重铸】。'
      });
      if (Array.isArray(got)) {
        for (const item of got) {
          const card = (item && typeof item === 'object') ? item
            : own.find((c) => String(c.id) === String(item));
          if (card) picked.push(card);
        }
      } else if (got) {
        const card = (typeof got === 'object') ? got
          : own.find((c) => String(c.id) === String(got));
        if (card) picked.push(card);
      }
    }
    picked = picked.filter((c) => c && own.indexOf(c) >= 0).slice(0, 2);
    if (picked.length) await reforgeCards(game, player, picked);
    render(game);
  }

  /* ── 技能对象 ───────────────────────────────────────────────── */

  const skill = {
    name: '影渡',
    titles: '影渡 · 长星 · 谜夜',
    desc: '影渡（锁定技）：每轮限X次（X为存活角色数），当一名其他角色使用牌后，你获得1枚“宿影阵”。' +
          '当“宿影阵”数不小于3时，你弃置所有“宿影阵”，' +
          '获得一名其他角色的一张牌，并重铸至多两张牌。｜' +
          '长星：每两轮限一次，出牌阶段，你可以弃置所有黑色手牌，令一名未以此法选择过的角色翻面，然后你与其各摸两张牌。｜' +
          '谜夜：每轮限一次，当你成为一张锦囊牌的唯一目标时，你可以取消之。',
    active: true,

    /* ── 影渡：一名其他角色使用牌结算完毕后获得宿影阵 ─────────── */
    async onAnyUseCardSettled(player, game, user, card, info) {
      if (!player || player.dead || !game || game.over || game.aborted) return;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('影渡')) return;
      // ★ 2027-01-02 改动：仅「其他角色」使用牌后获得；自己使用的牌不触发
      if (!user || user === player) return;
      const alive = Math.max(1, (game.players || []).filter(isAlive).length);
      if ((player.suyingGainedRound || 0) >= alive) return;

      player.suyingGainedRound = (player.suyingGainedRound || 0) + 1;
      player.suyingCount = (player.suyingCount || 0) + 1;
      syncSuyingMark(player);
      const userNm = (user && user.name) || '一名角色';
      const nm = (info && info.name) || (card && card.name) || '牌';
      log('【影渡】：' + userNm + ' 使用【' + nm + '】后，' + player.name +
        ' 获得 1 枚「宿影阵」（当前 ' + player.suyingCount + ' 枚；本轮已获得 ' +
        player.suyingGainedRound + '/' + alive + ' 次）。', 'sys');
      render(game);
      if (game.over || game.aborted) return;

      if ((player.suyingCount || 0) >= 3) {
        await triggerSuyingArray(game, player);
      }
    },

    actions: [
      {
        name: '长星',
        scenes: ['play'],
        once: false,       // 每两轮限一次由 player.longxingLastRound（跨轮保留）记账
        announce: false,   // 选完目标后由 run 自己播一次（取消选择不播）
        usable(player, scene, game) {
          if (!player || player.dead) return false;
          if (scene !== 'play') return false;
          if (!game || game.over || game.aborted) return false;
          if (typeof player.hasSkill === 'function' && !player.hasSkill('长星')) return false;
          const rd = game.round || 1;
          if (player.longxingLastRound != null && rd - player.longxingLastRound < 2) return false;
          if (!(player.hand || []).some((c) => colorOf(c) === 'black')) return false;
          const pool = longxingTargets(game, player);
          if (!pool.length) return false;
          if (!SGS.isDecider(player)) return !!aiPickLongxingTarget(game, player, pool);
          return true;
        },
        aiChoice(game, player, scene) {
          if (!player || player.dead || scene !== 'play') return null;
          const rd = (game && game.round) || 1;
          if (player.longxingLastRound != null && rd - player.longxingLastRound < 2) return null;
          if (!(player.hand || []).some((c) => colorOf(c) === 'black')) return null;
          const pool = longxingTargets(game, player);
          return aiPickLongxingTarget(game, player, pool) ? '长星' : null;
        },
        async run(game, player) {
          return runChangxing(game, player);
        }
      }
    ],

    /* ── 谜夜：成为一张锦囊牌的唯一目标时取消之 ─────────────── */
    async cancelSoleTarget(player, game, user, card, info) {
      if (!player || player.dead || !game || game.over || game.aborted) return false;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('谜夜')) return false;
      if (player.miyeUsed) return false;
      // ★ 仅限锦囊牌（2027-01-02 改动）：杀 / 桃 / 酒 / 装备等非锦囊牌直接不发动
      const effType = (info && info.asType) || (card && (card.asType || card.type)) || '';
      if (typeof SGS.Cards.isTrick === 'function' && !SGS.Cards.isTrick(effType)) return false;
      // ★ 顶栏「不自谜夜」（默认勾选）：不对自己使用、以自己为唯一目标的锦囊发动
      if (user === player && player.skipSelfMiYe !== false) return false;
      const nm = (info && info.cardName) || (card && card.name) || '牌';

      if (!SGS.isDecider(player)) {
        // AI：委托 SGS.GuiJinYangAI.shouldMiye（只取消敌方有害锦囊；火攻没牌可弃不浪费；
        // 铁索只在未连环且有敌方火焰威胁时取消）；关闭开关时回退旧的固定清单
        const AI = SGS.GuiJinYangAI;
        if (AI && AI.enabled('miye')) {
          if (!AI.shouldMiye(game, player, user, card, info, nm)) return false;
        } else {
          if (!user || user === player) return false;
          if (isAlly(game, player, user)) return false;
          const harmful = ['决斗', '火攻', '出其不意', '借刀杀人', '顺手牵羊', '过河拆桥',
            '乐不思蜀', '兵粮寸断', '铁索连环'];
          if (harmful.indexOf(nm) < 0) return false;
        }
      } else {
        const yes = await game.askOptional(player, {
          name: '谜夜', context: 'miye', target: user || undefined,
          desc: '【谜夜】：你成为' + (user && user !== player ? user.name + ' 使用的' : '') +
            '【' + nm + '】这张锦囊牌的唯一目标，是否发动【谜夜】取消之？',
          yes: '发动【谜夜】', no: '不发动'
        });
        if (!yes) return false;
      }

      player.miyeUsed = true;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '谜夜');
      log('【谜夜】：' + player.name + ' 取消了' +
        (user && user !== player ? user.name + ' 使用的' : '') + '【' + nm + '】。', 'sys');
      render(game);
      return true;
    }
  };

  /* ══════════════════════════════════════════════════════════════════
   * 鬼金羊专属 AI：SGS.GuiJinYangAI
   *
   * 设计目标：把「影渡 / 长星 / 谜夜」三个技能的取舍统一成一套可解释的
   * 价值口径（1 ≈ 一张普通牌），全部是同步纯函数（不弹窗、不异步）；执行
   * 仍走角色文件与 ai.js 的原入口，本对象只回答「选谁 / 选哪张 / 发不发 /
   * 何时发」。长星时机由 ai.js 的 playGuijinyang 控制器落实。
   *
   *   1) pickSuyingTarget(game, player, pool) → 角色 | null
   *      影渡「获得一名其他角色的一张牌」选谁：
   *        敌方 = 能拿到的最高单牌价值（手牌按期望 0.9；仅剩 1 张手牌 +0.35；
   *               目标残血 +0.15；可见装备按装备价值表，残血敌人的白银狮子
   *               只值 0.2 —— 拿走反而帮他回血；连弩按对方手里的杀加权）
   *               + 手牌 / 装备 / 体力带来的威胁项 + 军争目标优先级；
   *        只剩队友可选时 = 挑「拿走代价最小」的那张（手牌代价最高；残血
   *               队友的白银狮子是正收益：拆掉给他回 1 血，自己白拿防具）。
   *   2) pickSuyingCard(game, player, target) → SGS.Zones 条目 | null
   *      影渡具体拿哪张（经 gainCardFrom 的 opts.pickEntry 注入，仅 AI）：
   *      与 pickSuyingTarget 共用同一张评分表 suyingCardScore；不透视手牌内容，
   *      只按「手牌期望」与明面装备比较。
   *   3) pickReforge(game, player, own) → 牌[]
   *      影渡「重铸至多两张」：给每张牌评 keepScore，只重铸低于阈值
   *      （GJY_S.reforgeThreshold = 0.9，牌堆均值约 1.09）的最多 2 张，可 0 张：
   *        · 低价值牌（闪电 / 借刀 / 铁索 / 桃园 / 坐骑 / 五谷 / 酒 / 寒冰…）；
   *        · 自己回合出牌阶段「用不出去」的牌按 0.62 折（死杀、卡距离的杀等）；
   *        · 同槽已有更好装备的手牌装备按 0.35 折（重复件最该换掉）；
   *        · 装备区的【白银狮子】且自己已受伤：失去即回 1 血 + 重铸摸 1 张，
   *          评分 −1.4 以下，优先重铸；
   *        · 若某张黑牌是「唯一黑手牌」且长星冷却已好、有可翻目标 → 留作长星
   *          燃料，本轮不重铸它。
   *   4) longxingPlan(game, player) / pickLongxingTarget(game, player, pool)
   *      长星总账：收益 − 成本。
   *        收益：敌方未翻面 = 跳过其下个回合（基础 2.5，按目标手牌 / 装备 /
   *              体力 / 军争优先级 / 是否下家加权；残血 −0.55；手牌溢出扣减，
   *              因为跳过弃牌阶段便宜了他）+ 自己摸 2 张；
   *              友方 / 自己已翻面 = 救回被跳过的回合 + 双方摸牌（自己为目标
   *              共摸 4 张），几乎无条件立即发动；已翻面的敌人绝不选。
   *        成本：弃掉全部黑色手牌的价值 —— 自己回合里能打出去的按用牌收益
   *              （杀 0.95 / 酒 0.5 / 装备 0.3~0.85 / 锦囊按价值表 / AOE 看
   *              aoeWorthForTeam），打不出去的按保留价值，取大者。
   *        时机（longxingPlan）：now（救友方 / 自己；或敌方目标收益已覆盖当前
   *              成本，先发再出牌，新摸的 2 张还能接着用）→ defer（黑牌此刻
   *              还有用牌价值：先 useCards 把价值兑现，再用剩下的黑牌重评；
   *              多数为死牌 / 超出杀次数的杀，成本低，够赚就发）→ null。
   *        每名角色整局只能被长星选一次：选当前收益最高的那个威胁。
   *   5) shouldMiye(game, player, user, card, info, nm) → boolean
   *      谜夜：只取消敌方指向自己的有害锦囊（决斗 / 火攻 / 出其不意 / 借刀 /
   *      顺手 / 过河 / 乐 / 兵粮）；火攻方手牌用光不浪费；借刀自己没武器不浪费；
   *      铁索连环：自己已连环 → 对方是帮自己解链，不取消；未连环 → 只在
   *      场上有敌方火焰威胁（火杀 / 火攻 / 朱雀羽扇）时取消，否则把每轮一次
   *      的谜夜留给本轮的乐 / 兵 / 决斗。
   *
   * 配置 GJY_S：enabled=false 整体回退旧占位 AI；子开关单独关闭做消融对照。
   * ══════════════════════════════════════════════════════════════════ */

  const GJY_S = {
    enabled: true,
    suyingTarget: true,
    suyingCard: true,
    reforge: true,
    reforgeThreshold: 0.9,
    reforgeMax: 2,
    longxing: true,
    // 默认「先出牌、后长星」：先兑现手里黑牌（杀 / 锦囊 / 装备）的价值，再用剩下的
    // 黑色死牌做燃料收尾。置 true 时若敌方净收益已达 margin 会在出牌阶段开头直接发动
    // （仅保留作消融对照；A/B 显示早发会浪费黑牌节奏，明显更差）。
    longxingEarly: false,
    longxingMargin: 0.45,
    longxingRescueMargin: 0.1,
    miye: true,
    drawValue: 0.75,
    enemyFlipBase: 2.5,
    allyRescueBase: 2.7,
    selfRescueBase: 3.3,
    allyDrawValue: 1.4
  };

  const GJY_VAL = {
    // 基本牌
    tao: 2.0, shan: 1.3, wuxiekeji: 1.15, jiu: 0.8,
    sha: 0.95, huosha: 1.0, leisha: 1.0,
    // 锦囊
    wuzhong: 1.55, shunshou: 1.3, guohe: 1.2, juedou: 1.0,
    huogong: 0.95, chubuyi: 1.0,
    nanman: 1.0, wanjian: 1.05, wugufengdeng: 0.75, taoyuan: 0.65,
    jiedaosharen: 0.55, tiesuolianhuan: 0.55, shandian: 0.35,
    lebusishu: 1.05, bingliangcunduan: 1.0,
    // 装备
    zhugeliannu: 1.3, guanshifu: 1.05, qinggangjian: 0.95, qinglongyanyuedao: 0.9,
    fangtianhuaji: 0.9, zhangbashemao: 0.85, qilingong: 0.85, cixiongshuanggujian: 0.8,
    gudingdao: 0.85, hanbingjian: 0.75, zhuqueyushan: 0.75,
    baguazhen: 1.1, renwangdun: 1.0, tengjia: 0.9, baiyinshizi: 0.95,
    jueying: 0.7, dilu: 0.65, zhuahuangfeidian: 0.65, chitu: 0.7,
    dayuan: 0.65, hualiu: 0.65, zixing: 0.65
  };
  const GJY_DEFAULT_VAL = 0.8;

  function gjyVal(card) {
    if (!card) return 0;
    const t = card.type;
    if (Object.prototype.hasOwnProperty.call(GJY_VAL, t)) return GJY_VAL[t];
    const eff = (SGS.Cards && typeof SGS.Cards.effType === 'function')
      ? SGS.Cards.effType(card) : null;
    if (eff && Object.prototype.hasOwnProperty.call(GJY_VAL, eff)) return GJY_VAL[eff];
    return GJY_DEFAULT_VAL;
  }

  function gjyEquipCount(p) {
    if (!p) return 0;
    if (SGS.Equipment && typeof SGS.Equipment.allCards === 'function') {
      return (SGS.Equipment.allCards(p) || []).length;
    }
    const eq = p.equips || {};
    return Object.keys(eq).filter((k) => eq[k]).length;
  }

  function gjyOwnTurnPlay(game, player) {
    return !!(game && game.actor === player && game.phase === 'play');
  }

  /** 军争模式：按目标优先级给一点加权（1 最优；没把握 / 非军争 0） */
  function gjyPriorityBonus(game, player, t) {
    if (!game || !game.identityMode || !game.ai ||
        typeof game.ai.targetPriority !== 'function') return 0;
    let pr = 0;
    try { pr = game.ai.targetPriority(player, t); } catch (e) { pr = 0; }
    if (!(pr > 0) || pr >= 90) return 0;
    return Math.max(0, 3.4 - pr) * 0.35;
  }

  /* ── 影渡：单张牌的「拿走价值」评分（目标 / 选牌共用） ─────────── */

  function gjyEquipTakeValue(card, owner) {
    if (!card) return 0;
    let v = gjyVal(card);
    if (card.type === 'baiyinshizi') {
      // 拿走残血敌人的白银狮子 = 帮他回 1 血：价值大打折扣；满血时是纯赚
      if (owner && (owner.hp || 0) < (owner.maxHp || 0)) return 0.2;
      v += 0.1;
    }
    if (card.type === 'zhugeliannu' && owner) {
      const shaN = ((owner.hand) || []).filter((c) =>
        c && SGS.Cards && SGS.Cards.isSha(c.type)).length;
      v += Math.min(shaN, 3) * 0.12;
    }
    return v;
  }

  function gjySuyingCardScore(entry, ally, target, poolLen) {
    if (!entry) return -Infinity;
    const handN = ((target && target.hand) || []).length;
    if (entry.zone === 'hand') {
      if (ally) {
        // 队友：抽手牌等于拆队友的防御，代价最高；只剩 1 张时更伤
        return -1.0 - (handN <= 1 ? 0.5 : 0);
      }
      let sc = 0.9;                          // 一张未知手牌的期望价值
      if (handN === 1) sc += 0.35;           // 扒掉最后一张手牌 → 断其防御
      if ((target.hp || 0) <= 1) sc += 0.15; // 残血目标：断闪 / 断桃更致命
      if (handN >= 4) sc -= (handN - 3) * 0.05;  // 手牌多时拿 1 张边际略小
      return sc;
    }
    // 装备区（明牌）
    const card = entry.card;
    if (ally) {
      if (card && card.type === 'baiyinshizi' &&
          (target.hp || 0) < (target.maxHp || 0)) {
        return 1.4;                          // 拆队友白银狮子：给他回 1 血，自己白拿防具
      }
      let cost = -(gjyVal(card) * 0.85);
      if (handN === 0 && poolLen === 1) cost -= 0.2;
      return cost;
    }
    let sc = gjyEquipTakeValue(card, target);
    if (poolLen === 1) sc += 0.2;            // 扒掉对方最后一张牌
    if ((target.hp || 0) <= 1 && card &&
        (card.type === 'baguazhen' || card.type === 'renwangdun' || card.type === 'tengjia')) {
      sc += 0.15;                            // 残血敌人拆防具 = 破防
    }
    return sc;
  }

  function gjySuyingEntries(target) {
    if (SGS.Zones && typeof SGS.Zones.disposable === 'function') {
      return SGS.Zones.disposable(target) || [];
    }
    return [];
  }

  function gjyPickSuyingCard(game, player, target) {
    const entries = gjySuyingEntries(target);
    if (!entries.length) return null;
    const ally = isAlly(game, player, target);
    let bestScore = -Infinity;
    let ties = [];
    for (const e of entries) {
      const sc = gjySuyingCardScore(e, ally, target, entries.length);
      if (sc > bestScore + 1e-9) { bestScore = sc; ties = [e]; }
      else if (Math.abs(sc - bestScore) <= 1e-9) ties.push(e);
    }
    // 手牌是暗牌：同分（同为手牌）时等概率随机拿一张，不按牌序 / 牌面挑牌
    // （按牌面价值挑「最好的手牌」等于透视，且实测会留给对手更多进攻牌，胜率反而更低）。
    return ties.length > 1 ? ties[Math.floor(Math.random() * ties.length)] : ties[0];
  }

  function gjyPickSuyingTarget(game, player, pool) {
    const list = (pool || []).filter((p) =>
      p && p !== player && isAlive(p) && disposableCount(p) > 0);
    if (!list.length) return null;
    const foes = list.filter((p) => !isAlly(game, player, p));
    const cand = foes.length ? foes : list;
    let best = null;
    let bestScore = -Infinity;
    for (const t of cand) {
      const ally = isAlly(game, player, t);
      const entries = gjySuyingEntries(t);
      let cardScore = -Infinity;
      for (const e of entries) {
        const sc = gjySuyingCardScore(e, ally, t, entries.length);
        if (sc > cardScore) cardScore = sc;
      }
      let sc = cardScore;
      if (!ally) {
        sc += Math.min(((t.hand) || []).length, 5) * 0.10;  // 手牌越多，拿走一张越伤
        sc += Math.min(gjyEquipCount(t), 4) * 0.08;
        sc += Math.min(t.hp || 0, 4) * 0.05;
        sc += gjyPriorityBonus(game, player, t);
      }
      if (sc > bestScore) { bestScore = sc; best = t; }
    }
    return best;
  }

  /* ── 影渡：重铸选牌 ───────────────────────────────────────────── */

  function gjyReforgeKeepValue(game, player, card, inEquip) {
    if (!card) return 0;
    let v = gjyVal(card);
    if (inEquip) {
      v += 0.25;   // 已装备的牌有场面价值，默认不轻易重铸
      if (card.type === 'baiyinshizi' && (player.hp || 0) < (player.maxHp || 0)) {
        // 失去白银狮子回 1 血，重铸再摸 1 张：评分压到阈值以下，优先重铸
        v -= 1.4;
      }
    } else {
      // 手牌里的装备：同槽已有不比自己差的装备 → 重复件，重铸优先级最高
      if (SGS.Cards && typeof SGS.Cards.isEquip === 'function' &&
          SGS.Cards.isEquip(card.type) && SGS.Equipment &&
          typeof SGS.Equipment.slotOf === 'function') {
        const slot = SGS.Equipment.slotOf(card);
        const cur = slot && player.equips ? player.equips[slot] : null;
        if (cur && gjyVal(cur) >= v) v *= 0.35;
      }
      // 自己回合出牌阶段：此刻用不出去的「主动牌」（死杀 / 卡距离的锦囊 / 溢出酒）折价。
      // 桃 / 闪 / 无懈是响应牌，出牌阶段本来就「用不出去」，但都是好牌，不折价。
      const reactive = (card.type === 'tao' || card.type === 'shan' ||
        card.type === 'wuxiekeji');
      if (!reactive && gjyOwnTurnPlay(game, player) && game.ai &&
          typeof game.ai.cardWastedInPlay === 'function') {
        let wasted = false;
        try { wasted = !!game.ai.cardWastedInPlay(game, player, card); } catch (e) { wasted = false; }
        if (wasted) v *= 0.62;
      }
    }
    return v;
  }

  function gjyPickReforge(game, player, own) {
    const list = (own || []).filter(Boolean);
    if (!list.length || !player) return [];
    const hand = (player.hand || []);
    const handIds = {};
    hand.forEach((c) => { if (c) handIds[String(c.id)] = true; });
    // 唯一黑手牌 + 长星冷却已好 + 存在可翻的目标 → 留作长星燃料，不重铸
    const blackHand = hand.filter((c) => c && colorOf(c) === 'black');
    let fuelId = null;
    if (blackHand.length === 1 && gjyLongxingReady(game, player)) {
      const pool = longxingTargets(game, player);
      const hasCand = pool.some((p) => (p === player) ? !!player.flipped
        : isAlly(game, player, p) ? !!p.flipped : !p.flipped);
      if (hasCand) fuelId = String(blackHand[0].id);
    }
    const scored = [];
    for (const c of list) {
      const inEquip = !handIds[String(c.id)];
      if (!inEquip && fuelId && String(c.id) === fuelId) continue;
      const kv = gjyReforgeKeepValue(game, player, c, inEquip);
      if (kv < GJY_S.reforgeThreshold) scored.push({ card: c, v: kv, hand: inEquip ? 1 : 0 });
    }
    scored.sort((a, b) => (a.v - b.v) || (a.hand - b.hand));
    return scored.slice(0, Math.max(0, GJY_S.reforgeMax | 0)).map((x) => x.card);
  }

  /* ── 长星：收益 / 成本 / 目标 / 时机 ──────────────────────────── */

  function gjyLongxingReady(game, player) {
    if (!game || !player || player.dead || game.over || game.aborted) return false;
    const rd = game.round || 1;
    if (player.longxingLastRound != null && rd - player.longxingLastRound < 2) return false;
    return ((player.hand) || []).some((c) => colorOf(c) === 'black');
  }

  /** 敌方未翻面：翻过去 = 跳过其下个回合（且长星摸的 2 张抵掉其摸牌阶段的损失） */
  function gjyEnemyFlipValue(game, player, t) {
    let v = GJY_S.enemyFlipBase;
    const h = ((t.hand) || []).length;
    const hp = t.hp || 0;
    v += Math.min(h, 7) * 0.16;
    v += Math.min(gjyEquipCount(t), 4) * 0.12;
    if (hp <= 1) v -= 0.55;          // 残血敌人本来也活不久，跳过回合收益打折
    else if (hp >= 3) v += 0.12;     // 健康的敌人威胁更持久
    const over = Math.max(0, h - Math.max(1, hp));
    v -= Math.min(over, 4) * 0.12;   // 手牌溢出者本就该弃牌，跳过回合便宜了他
    v += gjyPriorityBonus(game, player, t);
    // 紧接着自己行动的下家：跳过其回合的即时收益略高
    if (game && Array.isArray(game.players)) {
      const ps = game.players;
      const meI = ps.indexOf(player);
      for (let k = 1; meI >= 0 && k < ps.length; k++) {
        const nx = ps[(meI + k) % ps.length];
        if (!nx || nx.dead) continue;
        if (nx === t) v += 0.22;
        break;
      }
    }
    return Math.max(0.3, v);
  }

  /**
   * 长星对单个目标的收益；不值得 / 不能选的目标返回 null。
   *   · 自己已翻面：救回自己的回合 + 摸 4 张（最高优先）
   *   · 友方已翻面：救回友方回合 + 双方摸 2 张
   *   · 敌方未翻面：跳过其下个回合 + 自己摸 2 张
   *   · 自己 / 友方正面、敌方已翻面：绝不选
   */
  function gjyLongxingGain(game, player, target) {
    if (!target || !isAlive(target)) return null;
    if (target === player) {
      if (!player.flipped) return null;
      return {
        kind: 'self',
        gain: GJY_S.selfRescueBase + GJY_S.drawValue * 4
      };
    }
    if (isAlly(game, player, target)) {
      if (!target.flipped) return null;
      return {
        kind: 'ally',
        gain: GJY_S.allyRescueBase +
          Math.min(((target.hand) || []).length, 6) * 0.12 +
          Math.min(target.hp || 0, 4) * 0.08 +
          GJY_S.drawValue * 2 + GJY_S.allyDrawValue
      };
    }
    if (target.flipped) return null;
    return {
      kind: 'enemy',
      gain: gjyEnemyFlipValue(game, player, target) + GJY_S.drawValue * 2
    };
  }

  /** 自己回合里这张黑牌「现在打出去能兑现多少价值」（打不出去 = 0） */
  function gjyPlayValueNow(game, player, card) {
    if (!card) return 0;
    const ai = game && game.ai;
    if (!ai || typeof ai.cardWastedInPlay !== 'function') return gjyVal(card);
    let wasted = true;
    try { wasted = !!ai.cardWastedInPlay(game, player, card); } catch (e) { wasted = false; }
    if (wasted) return 0;
    const t = card.type;
    if (SGS.Cards.isSha(t)) return 0.95;
    if (t === 'jiu') return 0.5;
    if (SGS.Cards.isEquip(t)) {
      let pick = null;
      try {
        pick = typeof ai.pickEquipCard === 'function' ? ai.pickEquipCard(player) : null;
      } catch (e) { pick = null; }
      return (pick && String(pick.id) === String(card.id)) ? 0.85 : 0.3;
    }
    if (t === 'nanman' || t === 'wanjian') {
      let worth = true;
      try {
        worth = typeof ai.aoeWorthForTeam === 'function'
          ? !!ai.aoeWorthForTeam(game, player, card) : true;
      } catch (e) { worth = true; }
      return worth ? 0.95 : 0.15;
    }
    if (t === 'jiedaosharen' || t === 'tiesuolianhuan') return gjyVal(card) * 0.7;
    return gjyVal(card) * 0.9;
  }

  /** 长星成本：弃掉全部黑色手牌的价值（能打出去的按用牌收益，否则按保留价值） */
  function gjyLongxingCost(game, player) {
    const own = gjyOwnTurnPlay(game, player);
    let cost = 0;
    for (const c of ((player && player.hand) || [])) {
      if (!c || colorOf(c) !== 'black') continue;
      const kv = gjyVal(c);
      if (!own) { cost += kv * 0.9; continue; }
      const pv = gjyPlayValueNow(game, player, c);
      cost += Math.max(pv, kv);
    }
    return cost;
  }

  /**
   * defer 时机要保护的「长星燃料」：最不值得现在打出去的那张黑手牌。
   * 排序：打不出去的（死牌）优先留 → 用牌收益最低 → 保留价值最低。
   * ai.js 的 playGuijinyang 通过 ai._protectCardId 让 useCards 跳过它。
   */
  function gjyLongxingFuel(game, player) {
    let best = null;
    let bestKey = null;
    for (const c of ((player && player.hand) || [])) {
      if (!c || colorOf(c) !== 'black') continue;
      const pv = gjyPlayValueNow(game, player, c);
      const kv = gjyVal(c);
      const key = [pv > 0 ? 1 : 0, pv, kv];
      if (!best || key[0] < bestKey[0] ||
          (key[0] === bestKey[0] && key[1] < bestKey[1]) ||
          (key[0] === bestKey[0] && key[1] === bestKey[1] && key[2] < bestKey[2])) {
        best = c; bestKey = key;
      }
    }
    return best;
  }

  /** 长星总评估：target 为收益最高的候选（可能不可接受） */
  function gjyEvaluateLongxing(game, player, pool) {
    const list = (pool || []).filter(isAlive);
    let best = null;
    for (const t of list) {
      const r = gjyLongxingGain(game, player, t);
      if (!r) continue;
      if (!best || r.gain > best.gain) {
        best = { target: t, kind: r.kind, gain: r.gain };
      }
    }
    if (!best) return null;
    best.cost = gjyLongxingCost(game, player);
    best.net = best.gain - best.cost;
    best.margin = best.kind === 'enemy' ? GJY_S.longxingMargin : GJY_S.longxingRescueMargin;
    best.cast = best.net >= best.margin;
    return best;
  }

  function gjyPickLongxingTarget(game, player, pool) {
    if (!gjyLongxingReady(game, player)) return null;
    const pl = (pool && pool.length) ? pool : longxingTargets(game, player);
    const ev = gjyEvaluateLongxing(game, player, pl);
    return (ev && ev.cast) ? ev.target : null;
  }

  /**
   * 出牌阶段的长星规划（供 ai.js playGuijinyang 调用）：
   *   { when: 'now', ... }   立刻发动（救回翻面友方 / 自己；或敌方目标的
   *                          收益已覆盖当前黑牌成本 —— 先发再出牌）
   *   { when: 'defer', ... } 先用牌兑现黑牌价值，之后再用剩余黑牌重评
   *   null                   本轮不发动
   */
  function gjyLongxingPlan(game, player) {
    if (!gjyLongxingReady(game, player)) return null;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('长星')) return null;
    const pool = longxingTargets(game, player);
    if (!pool.length) return null;
    const ev = gjyEvaluateLongxing(game, player, pool);
    if (!ev) return null;
    if (ev.cast && (ev.kind !== 'enemy' || GJY_S.longxingEarly !== false)) {
      return { when: 'now', target: ev.target, kind: ev.kind, gain: ev.gain, cost: ev.cost, net: ev.net };
    }
    const hasEnemy = pool.some((p) => p && p !== player && isAlive(p) &&
      !isAlly(game, player, p) && !p.flipped);
    if (hasEnemy) {
      return { when: 'defer', target: null, kind: ev.kind, gain: ev.gain, cost: ev.cost, net: ev.net };
    }
    return null;
  }

  /* ── 谜夜：是否取消 ───────────────────────────────────────────── */

  function gjyShouldMiye(game, player, user, card, info, name) {
    if (!game || !player || player.dead) return false;
    if (!user || user === player) return false;
    if (isAlly(game, player, user)) return false;
    const nm = name || (info && info.cardName) || (card && card.name) || '';
    const effType = (info && info.asType) || (card && (card.asType || card.type)) || '';
    if (SGS.Cards && typeof SGS.Cards.isTrick === 'function' && !SGS.Cards.isTrick(effType)) {
      return false;
    }
    const harmful = ['决斗', '火攻', '出其不意', '借刀杀人', '顺手牵羊', '过河拆桥',
      '乐不思蜀', '兵粮寸断'];
    if (harmful.indexOf(nm) >= 0) {
      if (nm === '火攻') {
        // 对方用掉这张火攻后手里没牌可弃 → 烧不出伤害，不浪费每轮一次的谜夜
        const h = (user.hand || []);
        const left = h.length - (h.indexOf(card) >= 0 ? 1 : 0);
        if (left <= 0) return false;
      }
      if (nm === '借刀杀人') {
        // 自己没武器就轮不到被借刀（防御性兜底，正常不会触发）
        if (!(player.equips && player.equips.weapon)) return false;
      }
      return true;
    }
    if (nm === '铁索连环' || effType === 'tiesuolianhuan') {
      if (player.chained) return false;   // 已被连环：对方再铁索 = 帮自己解链
      // 未连环：只有场上存在敌方火焰威胁才值得耗谜夜
      const foes = (game.players || []).filter((p) =>
        p && !p.dead && p !== player && !isAlly(game, player, p));
      return foes.some((p) => {
        if (p.equips && p.equips.weapon && p.equips.weapon.type === 'zhuqueyushan') return true;
        return ((p.hand) || []).some((c) => c && (c.type === 'huosha' || c.type === 'huogong'));
      });
    }
    return false;
  }

  SGS.GuiJinYangAI = {
    S: GJY_S,
    VAL: GJY_VAL,
    enabled(key) {
      if (!GJY_S.enabled) return false;
      if (key && GJY_S[key] === false) return false;
      return true;
    },
    valOf: gjyVal,
    pickSuyingTarget: gjyPickSuyingTarget,
    pickSuyingCard: gjyPickSuyingCard,
    pickReforge: gjyPickReforge,
    pickLongxingTarget: gjyPickLongxingTarget,
    pickLongxingTargetNow(game, player) {
      return gjyPickLongxingTarget(game, player, longxingTargets(game, player));
    },
    longxingPlan: gjyLongxingPlan,
    longxingFuel: gjyLongxingFuel,
    evaluateLongxing: gjyEvaluateLongxing,
    longxingCost: gjyLongxingCost,
    enemyFlipValue: gjyEnemyFlipValue,
    shouldMiye: gjyShouldMiye
  };

  Characters.guijinyang = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
