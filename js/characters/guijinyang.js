/**
 * characters/guijinyang.js
 * 【幻】鬼金羊 —— 体力 3，男，称号「宿影暗渡」，三技能「影渡 / 长星 / 谜夜」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   影渡（锁定技）
 *     · 游戏开始时（skill.onGameStart，签名 (player, game)）：获得 2 枚「宿影阵」
 *       （player.suyingCount，记在 player.marks['宿影阵'] 上，角色框右侧玉牌显示）。
 *     · 每轮限 X 次（X = 当前存活角色数）：当一名角色使用牌结算完毕后
 *       （hook.onAnyUseCardSettled，Game.settleUsedCard 全场广播），鬼金羊获得
 *       1 枚「宿影阵」；本轮已获得次数记在 player.suyingGainedRound（resetRound
 *       清零）。游戏开始的 2 枚不计入每轮次数。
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
        desc: '锁定技：每轮限X次（X为存活角色数），当一名角色使用牌后获得1枚；' +
          '游戏开始时获得2枚。当「宿影阵」数不小于3时，弃置所有「宿影阵」，' +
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

  /* ── 影渡：AI 决策辅助 ─────────────────────────────────────── */

  function disposableCount(p) {
    if (!p) return 0;
    if (SGS.Zones && typeof SGS.Zones.disposable === 'function') {
      return (SGS.Zones.disposable(p) || []).length;
    }
    return ownCards(p).length;
  }

  function aiPickSuyingTarget(game, player, pool) {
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

  function aiPickReforge(game, player, own) {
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

  /* ── 长星：AI 目标选择 ─────────────────────────────────────── */

  function aiPickLongxingTarget(game, player, pool) {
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
    log('【影渡】：' + player.name + ' 的「宿影阵」达到 ' + n +
      ' 枚，弃置所有「宿影阵」，获得一名其他角色的一张牌，并重铸至多两张牌。', 'sys');
    render(game);

    // ① 获得一名其他角色的一张牌
    const pool = (game.players || []).filter((p) => p && p !== player && isAlive(p) &&
      disposableCount(p) > 0);
    if (pool.length && !game.over && !game.aborted && !player.dead) {
      let target = null;
      if (!SGS.isDecider(player)) {
        target = aiPickSuyingTarget(game, player, pool);
        if (target && typeof game.gainCardFrom === 'function') {
          await game.gainCardFrom(player, target, { name: '影渡' });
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
    desc: '影渡（锁定技）：每轮限X次（X为存活角色数），当一名角色使用牌后，你获得1枚“宿影阵”；' +
          '游戏开始时，你获得2枚“宿影阵”。当“宿影阵”数不小于3时，你弃置所有“宿影阵”，' +
          '获得一名其他角色的一张牌，并重铸至多两张牌。｜' +
          '长星：每两轮限一次，出牌阶段，你可以弃置所有黑色手牌，令一名未以此法选择过的角色翻面，然后你与其各摸两张牌。｜' +
          '谜夜：每轮限一次，当你成为一张锦囊牌的唯一目标时，你可以取消之。',
    active: true,

    /* ── 影渡：游戏开始获得 2 枚宿影阵 ───────────────────────── */
    onGameStart(player, game) {
      if (!player) return;
      player.suyingCount = 2;
      player.suyingGainedRound = 0;
      syncSuyingMark(player);
      log('【影渡】：游戏开始时，' + player.name + ' 获得 2 枚「宿影阵」。', 'sys');
    },

    /* ── 影渡：一名角色使用牌结算完毕后获得宿影阵 ─────────────── */
    async onAnyUseCardSettled(player, game, user, card, info) {
      if (!player || player.dead || !game || game.over || game.aborted) return;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('影渡')) return;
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
        // AI：不取消自己 / 队友的锦囊；只取消敌人指向自己的有害锦囊
        if (!user || user === player) return false;
        if (isAlly(game, player, user)) return false;
        const harmful = ['决斗', '火攻', '出其不意', '借刀杀人', '顺手牵羊', '过河拆桥',
          '乐不思蜀', '兵粮寸断', '铁索连环'];
        if (harmful.indexOf(nm) < 0) return false;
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

  Characters.guijinyang = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
