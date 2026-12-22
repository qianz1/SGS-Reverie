/**
 * characters/liru.js
 * 【群】李儒 —— 体力 3，男，称号「魔仕」，三技能「绝策 / 灭计 / 焚城」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   绝策（结束阶段，可以）
 *     · onEnd 钩子：选一名手牌数不大于自己的其他存活角色，对其造成 1 点伤害。
 *     · 真人直接进入选目标（取消 = 不发动）；AI 只对敌方使用，优先残血 /
 *       高优先级的敌人。伤害来源恒为李儒。
 *
 *   灭计（出牌阶段限一次，主动技按钮）
 *     · actions[0]（once:false，本阶段状态记在 player.miejiUsed，
 *       出牌阶段开始由 resetPlayScoped 复位；联机快照走 TURN_STATE_FLAGS）。
 *     · 流程：选一名有手牌的其他角色 → 从自己手牌里选一张锦囊牌置于牌堆顶
 *       （牌堆顶 = drawPile 末尾，下一次 draw 最先摸到）→ 目标选择一项：
 *         ① 弃置一张锦囊牌（手牌）；
 *         ② 依次弃置两张牌（手牌 + 装备区，任选两张、按点击顺序依次弃置；
 *            不足两张则全弃）。
 *     · 取消选目标 / 取消选锦囊牌 = 没发动，不消耗次数、不置牌。
 *     · 目标的两张牌按「依次」逐张结算：每张弃置都走 Game.discardConsumed
 *       （失去装备照常结算【白银狮子】等、并逐张触发【法箓】/【伤逝】类）。
 *
 *   焚城（限定技，出牌阶段，主动技按钮）
 *     · actions[1]（once:false，自己在选完起始角色后才写
 *       player.usedSkillActions['焚城']，取消选人不消耗限定技）。
 *     · 选一名其他角色作为开始 → 从该角色起按座次顺序（players 数组顺序，
 *       跳过李儒自己）所有其他存活角色依次选择一项：
 *         ① 弃置任意张牌（手牌 + 装备区），须比上家弃置的牌多；
 *         ② 受到李儒造成的 2 点火焰伤害。
 *     · 「上家」= 此次焚城结算序列中的上一名其他角色（跳过李儒本人）：
 *         首名角色须弃置 ≥ 1 张；上家弃了 X 张 → 下家须弃置 ≥ X+1 张；
 *         上家选择受到伤害（弃 0 张）→ 下家只需弃置 ≥ 1 张。
 *     · 目标弃牌时真人走 waitPick 任意多选（minPick = 须弃张数），
 *       面板取消 = 改为受到伤害；AI 由本文件按牌价值自动决定。
 *
 * 立绘 assets/characters/QUN-LiRu.webp（已就位）；
 * 语音 QUN-LiRu_JueCe0 / _MieJi0 / _FenCheng0 / _ZhenWang（素材后补即自动生效）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /* ── 小工具 ────────────────────────────────────────────────── */

  const isTrickCard = (card) => !!(card && SGS.Cards &&
    typeof SGS.Cards.isTrick === 'function' && SGS.Cards.isTrick(card.type));

  /** 角色当前存活的「其他角色」 */
  const otherAlive = (game, player) => ((game && game.players) || [])
    .filter((p) => p && p !== player && !p.dead);

  /** 是否为敌方：军争走 AI 的信念判断（不透视暗置身份） */
  function isEnemyOf(game, me, who) {
    if (!who || who === me) return false;
    if (game && game.ai && typeof game.ai.isEnemy === 'function') {
      return game.ai.isEnemy(me, who);
    }
    if (game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(me, who)) return false;
    return true;
  }

  /**
   * 某角色的可弃置牌条目（手牌区 + 装备区，不含判定区）。
   * 直接复用 SGS.Zones.disposable 的条目结构（id / card / zone / zoneKey）。
   */
  function disposableEntries(player) {
    if (!player) return [];
    if (SGS.Zones && typeof SGS.Zones.disposable === 'function') {
      return SGS.Zones.disposable(player);
    }
    const out = [];
    (player.hand || []).forEach((c) => {
      out.push({ id: c.id, card: c, zone: 'hand', zoneKey: 'hand' });
    });
    ['weapon', 'armor', 'horsePlus', 'horseMinus'].forEach((k) => {
      const c = player.equips && player.equips[k];
      if (c) out.push({ id: c.id, card: c, zone: 'equip', zoneKey: k });
    });
    return out;
  }

  function handTrickCards(player) {
    return ((player && player.hand) || []).filter(isTrickCard);
  }

  /**
   * 一张牌的「保留价值」：数值越小越舍得弃掉 / 交出。
   * 只用于 AI 选牌（灭计交牌、目标二选一、焚城弃牌代价 / 决断）。
   */
  function keepValue(card) {
    const t = (card && card.type) || '';
    const table = {
      tao: 9, jiu: 6.5, wuxiekeji: 7.5, wuzhong: 8,
      shan: 5.2, sha: 5, huosha: 5.3, leisha: 5.3,
      guohe: 6, shunshou: 6.2, juedou: 5.4, huogong: 5.2,
      chubuyi: 5.2, wanjian: 5.8, nanman: 5.8, taoyuan: 4.8,
      wugufengdeng: 5, lebusishu: 4.5, bingliangcunduan: 4.5,
      shandian: 1.2, jiedaosharen: 2.4, tiesuolianhuan: 2.2
    };
    if (table[t] != null) return table[t];
    if (SGS.Cards && typeof SGS.Cards.isEquip === 'function' &&
        SGS.Cards.isEquip(t)) return 4.2;
    if (SGS.Cards && typeof SGS.Cards.isTrick === 'function' &&
        SGS.Cards.isTrick(t)) return 4.5;
    return 4;
  }

  /** 从条目池里取价值最低的 n 张（同价值按池内顺序：手牌在前、装备在后） */
  function pickCheapestEntries(entries, n) {
    return (entries || []).slice()
      .sort((a, b) => keepValue(a.card) - keepValue(b.card))
      .slice(0, Math.max(0, n));
  }

  /** 弃置多张牌：先一起亮相展示区，再按顺序逐张弃置（失去装备照常结算） */
  async function discardEntries(game, owner, entries, note) {
    const list = (entries || []).filter((e) => e && e.card);
    if (!list.length) return [];
    const cards = list.map((e) => e.card);
    if (typeof game.presentCards === 'function') {
      await game.presentCards(cards, owner, {
        dest: 'showcase', note: note,
        from: owner.isHuman ? undefined : 'hero'
      });
    } else if (typeof game.presentCard === 'function') {
      await Promise.all(cards.map((c) =>
        game.presentCard(c, owner, { dest: 'showcase', note: note })));
    }
    for (const c of cards) {
      if (typeof game.discardConsumed === 'function') {
        await game.discardConsumed(owner, c, { discard: true });
      } else if (SGS.Zones && typeof SGS.Zones.take === 'function') {
        const taken = SGS.Zones.take(owner, c.id);
        const real = (taken && taken.card) ? taken.card : c;
        if (game.deck && typeof game.deck.discard === 'function') {
          game.deck.discard(real);
        }
        if (taken && taken.zone === 'equip' &&
            typeof game.onEquipmentLost === 'function') {
          await game.onEquipmentLost(owner, real);
        }
      }
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return cards;
  }

  /* ── 绝策 ─────────────────────────────────────────────────── */

  async function juece(game, player) {
    if (!player || player.dead || !game || game.over) return;
    const handN = (player.hand || []).length;
    const cands = otherAlive(game, player)
      .filter((p) => (p.hand || []).length <= handN);
    if (!cands.length) return;

    let target = null;
    if (SGS.isDecider(player)) {
      const probe = { name: '绝策', type: 'skill', id: SGS.uid('juece') };
      target = await game.selectTarget(player, probe, cands, {
        hint: '【绝策】：请选择一名手牌数不大于你的其他角色（你 ' + handN +
          ' 张手牌），对其造成 1 点伤害；也可取消不发动。',
        cancelLabel: '不发动'
      });
    } else {
      const enemies = cands.filter((p) => isEnemyOf(game, player, p));
      if (!enemies.length) return;
      enemies.sort((a, b) => {
        const pa = (game.ai && typeof game.ai.targetPriority === 'function')
          ? game.ai.targetPriority(player, a) : 0;
        const pb = (game.ai && typeof game.ai.targetPriority === 'function')
          ? game.ai.targetPriority(player, b) : 0;
        return (pa - pb) || ((a.hp || 0) - (b.hp || 0));
      });
      target = enemies[0];
      await SGS.sleep(60);
    }
    if (!target || target.dead || game.over) return;

    if (typeof game.announceSkill === 'function') {
      game.announceSkill(player, '绝策');
    }
    log(player.name + '【绝策】：对 ' + target.name + ' 造成 1 点伤害。', 'sys');
    // ★ 军争线索池 · 技能（负面）：绝策伤害目标 = 敌对线索
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'hurt', 1);
    }
    await game.damage(target, player, 1, 'normal', { reason: '绝策' });
  }

  /* ── 灭计 ─────────────────────────────────────────────────── */

  /** AI：挑一张最不值钱的锦囊牌交给牌堆顶 */
  function aiMiejiTrick(player) {
    const tricks = handTrickCards(player);
    if (!tricks.length) return null;
    return tricks.slice().sort((a, b) => keepValue(a) - keepValue(b))[0];
  }

  /** AI：挑一名最值得施压的敌方目标（无锦囊牌 → 会被迫弃两张；手牌多优先） */
  function aiMiejiTarget(game, player) {
    const cands = otherAlive(game, player).filter((p) =>
      (p.hand || []).length > 0 && isEnemyOf(game, player, p));
    if (!cands.length) return null;
    cands.sort((a, b) => {
      const ta = handTrickCards(a).length ? 1 : 0;
      const tb = handTrickCards(b).length ? 1 : 0;
      if (ta !== tb) return ta - tb;
      const na = Math.min(2, disposableEntries(a).length);
      const nb = Math.min(2, disposableEntries(b).length);
      if (na !== nb) return nb - na;
      const pa = (game.ai && typeof game.ai.targetPriority === 'function')
        ? game.ai.targetPriority(player, a) : 0;
      const pb = (game.ai && typeof game.ai.targetPriority === 'function')
        ? game.ai.targetPriority(player, b) : 0;
      if (pa !== pb) return pa - pb;
      return (a.hp || 0) - (b.hp || 0);
    });
    return cands[0];
  }

  /** AI：目标视角在「弃一张锦囊牌」与「依次弃两张牌」里选损失更小的一项 */
  function aiMiejiOption(target) {
    const tricks = handTrickCards(target);
    const pool = disposableEntries(target);
    const n2 = Math.min(2, pool.length);
    const costTwo = pickCheapestEntries(pool, n2)
      .reduce((s, e) => s + keepValue(e.card), 0);
    if (tricks.length) {
      const costOne = Math.min.apply(null,
        tricks.map((c) => keepValue(c)));
      if (costOne <= costTwo) return 'trick';
    }
    return 'two';
  }

  async function mieji(game, player) {
    if (!player || player.dead || game.over) return false;
    const tricks = handTrickCards(player);
    if (!tricks.length) return false;
    const targets = otherAlive(game, player)
      .filter((p) => (p.hand || []).length > 0);
    if (!targets.length) return false;

    // ① 选目标
    let target = null;
    if (SGS.isDecider(player)) {
      const probe = { name: '灭计', type: 'skill', id: SGS.uid('mieji') };
      target = await game.selectTarget(player, probe, targets, {
        hint: '【灭计】：请选择一名有手牌的其他角色。',
        cancelLabel: '取消'
      });
    } else {
      target = aiMiejiTarget(game, player);
      await SGS.sleep(60);
    }
    if (!target || target.dead || game.over) return false;
    if (!(target.hand || []).length) return false;

    // ② 选一张手牌里的锦囊牌置于牌堆顶
    let card = null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const res = await game.ui.waitPick(player, game, {
        need: 1,
        filter: (c) => isTrickCard(c),
        confirmLabel: '置于牌堆顶', cancelLabel: '取消',
        hint: '【灭计】：请点选一张手牌里的锦囊牌置于牌堆顶，然后点确认。'
      });
      if (res === null || res === undefined) return false;   // 取消 = 没发动
      const id = Array.isArray(res) ? res[0] : res;
      card = (id != null)
        ? tricks.find((c) => String(c.id) === String(id)) : null;
    } else if (SGS.isDecider(player)) {
      card = tricks[0];               // 无选牌界面的极简环境兜底
    } else {
      card = aiMiejiTrick(player);
      await SGS.sleep(60);
    }
    if (!card) return false;

    // ③ 记账 + 播报 + 线索（先记负面线索：灭计令目标弃牌 / 交出锦囊）
    player.miejiUsed = true;
    if (typeof game.announceSkill === 'function') {
      game.announceSkill(player, '灭计');
    }
    log(player.name + '【灭计】：将一张锦囊牌置于牌堆顶，令 ' +
      target.name + ' 选择一项。', 'sys');
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'hurt', 1);
    }

    // ④ 置于牌堆顶（牌堆顶 = drawPile 末尾，下一次 draw 用 pop 最先摸到）
    const removed = (typeof player.removeCard === 'function')
      ? player.removeCard(card.id) : null;
    const real = removed || card;
    if (SGS.Cards && typeof SGS.Cards.clearConversion === 'function') {
      SGS.Cards.clearConversion(real);
    }
    if (game.deck && Array.isArray(game.deck.drawPile)) {
      game.deck.drawPile.push(real);
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(150);
    if (game.over) return true;

    // ⑤ 目标二选一
    const trickChoices = handTrickCards(target);
    const hasTrick = trickChoices.length > 0;
    let choice = null;
    if (SGS.isDecider(target)) {
      choice = await game.askChoice(target, {
        name: '灭计',
        desc: '【灭计】：' + player.name + ' 将一张锦囊牌置于牌堆顶，令你选择一项。',
        choices: [
          { label: '弃置一张锦囊牌', value: 'trick', disabled: !hasTrick },
          { label: '依次弃置两张牌', value: 'two', disabled: false }
        ]
      });
    } else {
      choice = aiMiejiOption(target);
      await SGS.sleep(60);
    }

    if (choice === 'trick' && hasTrick) {
      // 选项 1：弃置一张锦囊牌（只能手牌）
      let picked = null;
      if (SGS.isDecider(target) && game.ui &&
          typeof game.ui.waitPick === 'function') {
        const res = await game.ui.waitPick(target, game, {
          need: 1,
          filter: (c) => isTrickCard(c),
          confirmLabel: '弃置',
          hint: '【灭计】：请点选一张手牌里的锦囊牌弃置。'
        });
        const id = Array.isArray(res) ? res[0] : res;
        picked = (id != null)
          ? trickChoices.find((c) => String(c.id) === String(id)) : null;
      }
      if (!picked) {
        picked = trickChoices.slice()
          .sort((a, b) => keepValue(a) - keepValue(b))[0];
      }
      const entries = disposableEntries(target)
        .filter((e) => String(e.id) === String(picked.id));
      await discardEntries(game, target, entries, '灭计弃置');
      log(target.name + ' 弃置一张锦囊牌【' + picked.name +
        '】（【灭计】）。', 'sys');
    } else {
      // 选项 2：任选两张依次弃置（手牌 + 装备区；不足两张则全弃）
      const pool = disposableEntries(target);
      const n = Math.min(2, pool.length);
      if (n > 0) {
        let pickedEntries = [];
        if (SGS.isDecider(target) && game.ui &&
            typeof game.ui.waitPick === 'function') {
          const res = await game.ui.waitPick(target, game, {
            need: n, allowEquip: true, confirmLabel: '弃置',
            hint: '【灭计】：请依次点选 ' + n +
              ' 张牌弃置（手牌或装备区，按点击顺序依次弃置）。'
          });
          const ids = Array.isArray(res) ? res : (res != null ? [res] : []);
          ids.forEach((id) => {
            if (pickedEntries.length >= n) return;
            const hit = pool.find((e) => String(e.id) === String(id));
            if (hit && pickedEntries.indexOf(hit) < 0) pickedEntries.push(hit);
          });
        } else {
          pickedEntries = pickCheapestEntries(pool, n);
          if (!SGS.isDecider(target)) await SGS.sleep(60);
        }
        // 界面返回不足 / 异常 → 自动补满，保证「弃两张」规则完整
        for (const e of pool) {
          if (pickedEntries.length >= n) break;
          if (pickedEntries.indexOf(e) < 0) pickedEntries.push(e);
        }
        const cards = await discardEntries(game, target, pickedEntries, '灭计弃置');
        log(target.name + ' 依次弃置 ' + cards.length + ' 张牌：' +
          cards.map((c) => '【' + c.name + '】').join('') +
          '（【灭计】）。', 'sys');
      }
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 焚城 ─────────────────────────────────────────────────── */

  /** 估算目标受到焚城 2 点火焰伤害时的实际伤害（含藤甲加伤 / 白银狮子减伤） */
  function fireDamage(target) {
    let dmg = 2;
    if (SGS.Equipment) {
      if (typeof SGS.Equipment.fireDamageBonus === 'function') {
        dmg += SGS.Equipment.fireDamageBonus(target) || 0;
      }
      if (typeof SGS.Equipment.damageCap === 'function') {
        const cap = SGS.Equipment.damageCap(target);
        if (dmg > cap) dmg = cap;
      }
    }
    return dmg;
  }

  /** AI：选起始角色 —— 敌方优先，优先手牌 / 装备最少的（更可能挨 2 点火伤） */
  function aiFenchengStart(game, player, others) {
    const enemies = others.filter((p) => isEnemyOf(game, player, p));
    const pool = enemies.length ? enemies : others;
    return pool.slice().sort((a, b) => {
      const na = disposableEntries(a).length;
      const nb = disposableEntries(b).length;
      if (na !== nb) return na - nb;
      const pa = (game.ai && typeof game.ai.targetPriority === 'function')
        ? game.ai.targetPriority(player, a) : 0;
      const pb = (game.ai && typeof game.ai.targetPriority === 'function')
        ? game.ai.targetPriority(player, b) : 0;
      if (pa !== pb) return pa - pb;
      return (a.hp || 0) - (b.hp || 0);
    })[0] || null;
  }

  /**
   * AI：在「弃置至少 required 张」与「受到 2 点火焰伤害」里二选一。
   *  - 牌不够 → 只能受伤；
   *  - 受伤会直接濒死 → 宁可弃牌；
   *  - 否则弃牌代价（最便宜的 required 张）超过约 7.5 价值点且体力充裕 → 挨打。
   */
  function aiFenchengOption(game, target, required, pool) {
    if (pool.length < required) return 'damage';
    const dmg = fireDamage(target);
    if ((target.hp || 0) - dmg <= 0) return 'discard';
    const cost = pickCheapestEntries(pool, required)
      .reduce((s, e) => s + keepValue(e.card), 0);
    if (cost > 7.5 && (target.hp || 0) > dmg + 1) return 'damage';
    return 'discard';
  }

  /** 询问 / 决定焚城弃牌：返回选中的条目数组；null = 改选受到伤害 */
  async function pickFenchengDiscard(game, target, required, pool) {
    if (SGS.isDecider(target)) {
      if (game.ui && typeof game.ui.waitPick === 'function') {
        const res = await game.ui.waitPick(target, game, {
          minPick: required, maxPick: pool.length,
          allowEquip: true,
          confirmLabel: '弃置', cancelLabel: '改为受伤',
          hint: '【焚城】：须弃置至少 ' + required +
            ' 张牌（手牌或装备区），选好后确认；也可点取消改为受到 2 点火焰伤害。'
        });
        if (res === null || res === undefined) return null;  // 取消 → 受伤
        const ids = Array.isArray(res) ? res : [res];
        const picked = [];
        ids.forEach((id) => {
          if (picked.length >= pool.length) return;
          const hit = pool.find((e) => String(e.id) === String(id));
          if (hit && picked.indexOf(hit) < 0) picked.push(hit);
        });
        if (picked.length < required) {
          for (const e of pool) {
            if (picked.length >= required) break;
            if (picked.indexOf(e) < 0) picked.push(e);
          }
        }
        return picked;
      }
      // 极简环境没有选牌界面：自动取最便宜的 required 张
      return pickCheapestEntries(pool, required);
    }
    await SGS.sleep(60);
    return pickCheapestEntries(pool, required);
  }

  async function fencheng(game, player) {
    if (!player || player.dead || game.over) return false;
    const others = otherAlive(game, player);
    if (!others.length) return false;

    // ① 选起始角色
    let start = null;
    if (SGS.isDecider(player)) {
      const probe = { name: '焚城', type: 'skill', id: SGS.uid('fencheng') };
      start = await game.selectTarget(player, probe, others, {
        hint: '【焚城】：请选择一名其他角色作为开始，之后所有其他角色依次选择一项：' +
          '弃置更多牌，或受到你造成的 2 点火焰伤害。',
        cancelLabel: '取消'
      });
    } else {
      start = aiFenchengStart(game, player, others);
      await SGS.sleep(60);
    }
    if (!start || start.dead || game.over) return false;

    // ② 选定起始角色后才消耗限定技（取消不消耗）
    if (!player.usedSkillActions) player.usedSkillActions = {};
    player.usedSkillActions['焚城'] = true;
    if (typeof game.announceSkill === 'function') {
      game.announceSkill(player, '焚城');
    }
    log(player.name + '【焚城】：自 ' + start.name +
      ' 开始，所有其他角色依次选择一项。', 'sys');

    // ③ 座次顺序：从 start 起按 players 数组顺序，跳过李儒本人
    let order;
    if (typeof game.turnOrderFrom === 'function') {
      order = game.turnOrderFrom(start, true)
        .filter((p) => p && p !== player && !p.dead);
    } else {
      const ps = (game.players || []);
      const idx = ps.indexOf(start);
      order = [];
      for (let k = 0; k < ps.length; k++) {
        const p = ps[(idx + k) % ps.length];
        if (p && p !== player && !p.dead) order.push(p);
      }
    }

    let prevDiscarded = 0;
    const takeDamage = async (t) => {
      log(t.name + ' 受到 ' + player.name +
        ' 造成的 2 点火焰伤害（【焚城】）。', 'dmg');
      if (typeof game.noteIdentityTell === 'function') {
        game.noteIdentityTell(player, t, 'hurt', 1);
      }
      await game.damage(t, player, 2, 'fire', { reason: '焚城' });
    };

    for (const t of order) {
      if (game.over || game.aborted) break;
      if (!t || t.dead) continue;
      const required = prevDiscarded + 1;
      const pool = disposableEntries(t);
      const canDiscard = pool.length >= required;

      let choice = null;
      if (SGS.isDecider(t)) {
        choice = await game.askChoice(t, {
          name: '焚城',
          desc: '【焚城】：' + player.name + ' 令你选择一项' +
            '（须比上家弃置的牌多，即至少 ' + required + ' 张牌）。',
          choices: [
            { label: '弃置至少 ' + required + ' 张牌', value: 'discard',
              disabled: !canDiscard },
            { label: '受到 ' + player.name + ' 造成的 2 点火焰伤害',
              value: 'damage', disabled: false }
          ]
        });
      } else {
        choice = aiFenchengOption(game, t, required, pool);
        await SGS.sleep(60);
      }

      if (choice === 'discard' && canDiscard) {
        const picked = await pickFenchengDiscard(game, t, required, pool);
        if (picked && picked.length >= required) {
          const cards = await discardEntries(game, t, picked, '焚城弃置');
          prevDiscarded = cards.length;
          if (typeof game.noteIdentityTell === 'function') {
            game.noteIdentityTell(player, t, 'hurt', 1);
          }
          log(t.name + ' 弃置 ' + cards.length + ' 张牌（【焚城】）。', 'sys');
          if (game.ui && typeof game.ui.render === 'function') {
            game.ui.render(game);
          }
          await SGS.sleep(180);
          continue;
        }
        // 取消 / 未选够 → 改为受到伤害
      }
      // 选择受到伤害：视为弃 0 张，下家只需弃置 ≥ 1 张
      prevDiscarded = 0;
      await takeDamage(t);
      if (game.ui && typeof game.ui.render === 'function') {
        game.ui.render(game);
      }
      await SGS.sleep(180);
    }
    return true;
  }

  /* ── 角色数据 / 技能对象 ───────────────────────────────────── */

  const data = {
    id: 'liru',
    name: '李儒',
    displayName: '李儒',
    introName: '李儒',
    title: '魔仕',
    faction: '群',
    image: 'LiRu.webp',        // → QUN-LiRu.webp
    maxHp: 3,
    avatar: '李',
    gender: 'male'
  };

  const skill = {
    name: '绝策',
    titles: '绝策 · 灭计 · 焚城',
    desc: '绝策：结束阶段，你可以对一名手牌数不大于你的其他角色造成1点伤害。｜' +
          '灭计：出牌阶段限一次，你可以将一张锦囊牌置于牌堆顶，令一名有手牌的其他角色选择一项：' +
          '1.弃置一张锦囊牌；2.依次弃置两张牌。｜' +
          '焚城（限定技）：出牌阶段，你可以选择一名其他角色开始，令所有其他角色依次选择一项：' +
          '1.弃置任意张牌（须比上家弃置的牌多）；2.受到你的2点火焰伤害。',
    active: true,

    /** 结束阶段：【绝策】 */
    async onEnd(player, game) {
      await juece(game, player);
    },

    actions: [
      {
        name: '灭计',
        scenes: ['play'],
        once: false,          // 出牌阶段限一次，状态在 player.miejiUsed
        announce: false,      // 选完目标与锦囊牌后再播技能大字 / 语音
        usable(player, scene, game) {
          if (!player || player.dead || player.miejiUsed) return false;
          if (!handTrickCards(player).length) return false;
          if (game && Array.isArray(game.players)) {
            return game.players.some((p) => p && p !== player && !p.dead &&
              (p.hand || []).length > 0);
          }
          return true;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '灭计', scene, game)) return null;
          const trick = aiMiejiTrick(player);
          if (!trick) return null;
          const target = aiMiejiTarget(game, player);
          if (!target) return null;
          // 只剩高价值锦囊、对方又只有 1 张牌时收益不足，不用
          if (keepValue(trick) >= 7 && (target.hand || []).length <= 1) return null;
          return '灭计';
        },
        async run(game, player) {
          return await mieji(game, player);
        }
      },
      {
        name: '焚城',
        scenes: ['play'],
        once: false,          // 限定技：选完起始角色后自己写 usedSkillActions['焚城']
        announce: false,      // 选完起始角色后再播技能大字 / 语音
        usable(player, scene, game) {
          if (!player || player.dead) return false;
          if (player.usedSkillActions &&
              player.usedSkillActions['焚城']) return false;
          if (game && Array.isArray(game.players)) {
            return game.players.some((p) => p && p !== player && !p.dead);
          }
          return true;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '焚城', scene, game)) return null;
          const others = otherAlive(game, player);
          if (!others.length) return null;
          // 至少有一名敌方（军争按 AI 推断的阵营）才发动
          if (!others.some((p) => isEnemyOf(game, player, p))) return null;
          return '焚城';
        },
        async run(game, player) {
          return await fencheng(game, player);
        }
      }
    ],

    // 三个技能都不改变出杀次数
    shaLimit(player, defaultLimit) { return defaultLimit; },
    asSha(player, card) { return SGS.Cards.isSha(card.type); },
    asShan(player, card) { return card.type === 'shan'; }
  };

  Characters.liru = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
