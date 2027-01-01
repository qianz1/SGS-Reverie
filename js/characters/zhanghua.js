/**
 * characters/zhanghua.js
 * 【晋】张华 —— 体力 3，男，称号「双剑化龙」，三技能「弼昏 / 剑合 / 穿屋」。
 *
 * 技能契约：
 *
 *   弼昏（锁定技）
 *     · 当你使用牌指定其他角色为目标时，若你的手牌数大于手牌上限，
 *       取消此牌 —— 唯一目标时这张牌交给该目标；多目标时整张牌取消、
 *       置入弃牌堆（分流由调用方按目标个数处理）。
 *       → hook('interceptUse')：Tricks.use（锦囊）/ Game.useSha（【杀】）
 *         在目标选定后、结算前询问；返回 true = 取消。
 *
 *   剑合（主动技，右下技能按钮）
 *     · 出牌阶段，每名角色限一次：重铸至少两张同名牌或装备牌，
 *       令一名角色选择一项：
 *         1. 重铸等量张与之类型相同的牌（基本牌 / 锦囊牌 / 装备牌三类）；
 *         2. 受到你的 1 点雷电伤害。
 *       ★「同名」口径：杀 / 火杀 / 雷杀算同名牌。
 *       ★ 装备模式（全部装备牌）与同名模式（全部同名牌）是两个互不互通
 *         的选取模式，不混组；目标重铸按类型匹配，不按牌名。
 *       「每名角色限一次」按**目标**记账（player.jianheUsed，
 *       自己回合出牌阶段开始时清零）。
 *       ★ AI 主动发动：出牌阶段一开始就反复尝试（能发动就一直发动到
 *         不满足为止），目标只挑**敌方阵营**的角色；没有敌方角色不发动。
 *         素材偏好：同槽重复装备 → 同名牌对 → 任意两张装备。
 *         被指定角色的二选一由 AI 自行决定（能重铸就重铸，否则挨雷）。
 *         ★ AI 剑合循环结束后若仍持有【弼昏】（未被穿屋失去）：不再使用
 *           AOE 锦囊（all / all-others），其余牌只以「队友 → 自己」为合法
 *           目标顺序（selectTarget / selectTargets / ai.js 共同约束），
 *           没有非敌方目标就宁可不用、直接进弃牌阶段也不指定敌方目标。
 *
 *   穿屋（锁定技）
 *     · 当你造成或受到伤害后，你失去武将牌上前 X 个技能直到回合结束
 *       （X = 你的攻击范围），然后摸与失去技能数等量张牌。
 *       → onDamaged / onDamageDealt 触发；失掉的技能记在
 *         player.zhanghua.off，**并把它们挪到技能表末尾**（所以下一次
 *         「前 X 个」会轮到别的技能，与官方「技能顺序改变」一致）；
 *         回合结束时由 hook('onTurnEnded') 全部恢复（顺序保持改变后的样子）。
 *
 * 立绘 assets/characters/JIN-ZhangHua.webp（core.js 自动补势力前缀）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** 武将牌上的技能顺序（穿屋按这个顺序从前往后失） */
  const SKILL_ORDER = ['弼昏', '剑合', '穿屋'];

  const data = {
    id: 'zhanghua',
    name: '张华',
    displayName: '张华',
    title: '双剑化龙',
    faction: '晋',
    image: 'ZhangHua.webp',       // → JIN-ZhangHua.webp
    avatar: '华',
    maxHp: 3,
    gender: 'male'
  };

  function log(text, cls) {
    if (SGS.log) SGS.log(text, cls || 'sys');
  }

  /* ── 技能状态（顺序 + 本回合失效集合） ─────────────────────── */

  function st(player) {
    if (!player.zhanghuaState) {
      player.zhanghuaState = { order: SKILL_ORDER.slice(), off: {} };
    }
    if (!Array.isArray(player.zhanghuaState.order) ||
        !player.zhanghuaState.order.length) {
      player.zhanghuaState.order = SKILL_ORDER.slice();
    }
    if (!player.zhanghuaState.off) player.zhanghuaState.off = {};
    return player.zhanghuaState;
  }

  /**
   * 这个技能此刻是否被【穿屋】失掉。
   * ★ 联机客机的 `player.skill` 是同一份角色视图，状态由快照同步过来；
   *   读不到状态（旧快照）时一律当「没失」处理。
   */
  function isOff(player, name) {
    return !!(player && player.zhanghuaState &&
      player.zhanghuaState.off && player.zhanghuaState.off[name]);
  }

  function inHandOrEquip(player) {
    const out = (player.hand || []).slice();
    Object.keys(player.equips || {}).forEach((k) => {
      const c = player.equips[k];
      if (c) out.push(c);
    });
    return out;
  }

  function isEquipCard(card) {
    return !!(card && SGS.Cards && typeof SGS.Cards.isEquip === 'function' &&
      SGS.Cards.isEquip(card.type));
  }

  /**
   * ★「同名」口径：【杀】家族（杀 / 火杀 / 雷杀）算同名牌。
   *   其余牌按牌名原样比较。
   */
  function nameKey(card) {
    if (!card || !card.name) return null;
    if (SGS.Cards && typeof SGS.Cards.sameNameOf === 'function') {
      const k = SGS.Cards.sameNameOf(card);
      if (k) return k;
    }
    const n = String(card.name);
    return SGS.Cards && typeof SGS.Cards.isSha === 'function' &&
      SGS.Cards.isSha(card.type) ? '杀' : n;
  }

  /**
   * ★ 三种牌类型：基本牌 / 锦囊牌 / 装备牌。
   *   剑合目标「重铸等量张与之类型相同的牌」按这里的三类匹配。
   */
  function typeCategory(card) {
    if (!card) return null;
    if (isEquipCard(card)) return 'equip';
    if (SGS.Cards && typeof SGS.Cards.isTrick === 'function' &&
      SGS.Cards.isTrick(card.type)) return 'trick';
    return 'basic';
  }

  const CATEGORY_LABEL = { basic: '基本牌', trick: '锦囊牌', equip: '装备牌' };

  /** 只用于日志 / 提示：这张牌现在在哪个区域 */
  function zoneOf(player, card) {
    if (!card || !SGS.Zones || typeof SGS.Zones.find !== 'function') return null;
    return SGS.Zones.find(player, card.id);
  }

  /* ── 剑合：把一组牌「重铸」（一次性置入弃牌堆 + 一次性摸等量牌） ─── */

  async function reforgeList(game, player, cards) {
    // 2027-01-01：多张牌的重铸改为一次性全部置入弃牌堆、一次性摸等量的牌
    // （不再逐张「弃一张摸一张」）；发动者与目标（二选一选重铸）共用本函数。
    const list = (cards || []).filter(Boolean);
    if (!list.length) return;
    if (game && game.aborted) return;
    for (const card of list) {
      await game.presentCard(card, player, { dest: 'showcase', note: '重铸' });
    }
    // ★ 重铸 = 置入弃牌堆，不算「弃置」（不触发【法箓】）；
    //   素材可能来自装备区 → 统一走 removeCard + deck.discard，
    //   装备牌离手再补结算「失去装备区里的牌」（白银狮子等）。
    const done = [];
    const lostEquips = [];
    for (const card of list) {
      const entry = (SGS.Zones && SGS.Zones.findConversionCard)
        ? SGS.Zones.findConversionCard(player, card.id) : null;
      if (!entry) continue;
      const removed = player.removeCard(card.id);
      const zone = player.lastRemovedZone ? player.lastRemovedZone() : null;
      if (player.clearRemovedZone) player.clearRemovedZone();
      const real = removed || card;
      game.deck.discard(real);
      done.push(real);
      if (zone && zone.zone === 'equip') lostEquips.push(real);
    }
    for (const real of lostEquips) {
      if (typeof game.onEquipmentLost === 'function') {
        await game.onEquipmentLost(player, real);
      }
    }
    if (done.length > 0) {
      if (typeof game.settleHandBelowX === 'function') await game.settleHandBelowX();
      const got = await game.drawCards(player, done.length);
      log(player.name + ' 重铸 ' + done.length + ' 张牌（一次性置入弃牌堆），摸了 ' +
        got.length + ' 张牌。', 'sys');
    }
  }

  const skill = {
    name: '剑合',
    titles: '弼昏 · 剑合 · 穿屋',
    desc: '弼昏（锁定技）：当你使用牌指定其他角色为目标时，若你的手牌数大于手牌上限，' +
          '你取消之并令唯一目标获得此牌。｜' +
          '剑合：出牌阶段，每名角色限一次，你可以重铸至少两张同名牌或装备牌，' +
          '令一名角色选择一项：1.重铸等量张与之类型相同的牌；2.受到你的1点雷电伤害。｜' +
          '穿屋（锁定技）：当你造成或受到伤害后，你失去武将牌上前X个技能直到回合结束' +
          '（X为你的攻击范围），然后摸与失去技能数等量张牌。',
    active: true,

    /* ── 技能按钮：被【穿屋】失掉的技能直接隐藏 ─────────────── */

    /** UI 口径：返回 true = 该技能此刻被【穿屋】失掉，按钮隐藏不占位 */
    lost(player, name) {
      return isOff(player, name);
    },

    /* ── 弼昏 ─────────────────────────────────────────────── */

    interceptUse(player, game, card, targets) {
      if (!player || !card || !targets || !targets.length) return false;
      if (isOff(player, '弼昏')) return false;
      // ★ 手牌数 > 手牌上限 → 取消（与目标个数无关）：
      //   唯一目标时牌交给该目标，多目标时整张牌置入弃牌堆 —— 这个分流
      //   由调用方（Tricks.use / Game.useSha）根据目标个数处理。
      const limit = (typeof player.handLimit === 'number')
        ? player.handLimit : (player.hp || 0);
      if ((player.hand || []).length <= limit) return false;
      return true;
    },

    /* ── 穿屋 ─────────────────────────────────────────────── */

    async onDamaged(game, player, count, info) {
      await chuanwu(game, player, '受到');
    },

    // ★ 经 player.hook() 分发：第一个参数恒为玩家本人
    async onDamageDealt(player, game, target, amount, info) {
      await chuanwu(game, player, '造成');
    },

    /** 回合结束：把【穿屋】失掉的技能全部恢复、顺序拨回武将牌原位
     *  ★ 所有角色的回合结束都会收到（Game.runTurn 对场上存活角色广播）；
     *    render() 不重建右下技能栏，所以要再补一次 refreshActions，
     *    按钮在回合结束的瞬间就恢复显示，不用等下一次询问。 */
    onTurnEnded(player, game) {
      const s = player.zhanghuaState;
      if (!s || !s.off) return;
      const names = SKILL_ORDER.filter((n) => s.off[n]);
      if (!names.length) return;
      s.off = {};
      // ★ 顺序也要**恢复到原位**（不是保留轮换结果）：轮换只在同一回合内
      //   连续触发【穿屋】时用，跨回合还留着的话，「前 X 个技能」会先失去
      //   上回合没失去过的技能（典型 bug：第二次进回合先失去【穿屋】自己）。
      s.order = SKILL_ORDER.slice();
      log(player.name + ' 的回合结束，【穿屋】失掉的技能恢复：' +
        names.join(' / ') + '。', 'sys');
      if (game.ui && typeof game.ui.refreshActions === 'function') {
        game.ui.refreshActions();
      }
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    },

    /** 出牌阶段开始时：清空剑合的「每名角色限一次」记账
     *  ★ 出牌阶段限次 → 出牌阶段开始时重置（Game.phasePlay 以
     *    (game, player) 调用，与 onDamaged 同款） */
    onPlayPhaseStart(game, player) {
      if (player) player.jianheUsed = {};
    },

    /* ── 剑合（主动技） ───────────────────────────────────── */

    actions: [
      {
        name: '剑合',
        scenes: ['play'],
        once: false,        // 「每名角色限一次」由 player.jianheUsed 记账
        announce: false,    // 技能大字在选完牌之后自己播，取消时不白响
        usable(player, scene, game) {
          if (!player || !game) return false;
          if (isOff(player, '剑合')) return false;
          // ★ AI 也会主动发动（AI.playPhase 第 0 步循环自动反复尝试），
          //   但目标只挑敌方阵营 —— 没有敌方角色就不发动。
          const pool = SGS.isDecider(player)
            ? jianheTargetPool(game, player)
            : jianheEnemyPool(game, player);
          if (!pool.length) return false;
          // ★ 选牌在点击按钮**之后**进行（先点一张 → 同名牌 / 装备牌高亮），
          //   所以按钮只要「还有凑出 ≥2 张的可能性」就可点：
          //   有至少 2 张装备牌（装备模式），或存在同名牌对（同名模式，
          //   杀 / 火杀 / 雷杀算同名）—— 别再卡「此刻无法发动」。
          //   ★ 两种模式不互通：1 张装备 + 1 张同名牌凑不成任何一组。
          const cards = inHandOrEquip(player);
          if (cards.length < 2) return false;
          if (cards.filter(isEquipCard).length >= 2) return true;
          const byName = {};
          cards.forEach((c) => {
            const k = nameKey(c);
            if (k && !isEquipCard(c)) (byName[k] = byName[k] || []).push(c);
          });
          return Object.keys(byName).some((n) => byName[n].length >= 2);
        },
        async run(game, player) {
          return await runJianhe(game, player);
        }
      }
    ]
  };

  /* ── 剑合实现 ─────────────────────────────────────────────── */

  /** 还没被剑合指定过的存活角色（**含自己**：剑合可以令自己二选一） */
  function jianheTargetPool(game, player) {
    const used = player.jianheUsed || {};
    return (game.players || []).filter((p) => p &&
      !p.isDead() && !used[p.seat]);
  }

  /** 敌方阵营（非自己、非队友；1v1 里其他角色都是敌方） */
  function isEnemyOf(game, player, who) {
    if (!who || who === player) return false;
    if (game && game.ai && typeof game.ai.isEnemy === 'function') {
      return game.ai.isEnemy(player, who);
    }
    if (game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(player, who)) return false;
    return true;
  }

  /** 还没被剑合指定过的**敌方**角色（AI 只指定敌方，没有就不发动） */
  function jianheEnemyPool(game, player) {
    return jianheTargetPool(game, player)
      .filter((p) => isEnemyOf(game, player, p));
  }

  /**
   * AI 素材偏好（凑「至少两张同名牌或装备牌」）：
   *   ① 同槽重复的装备（留着也装不上）→ 优先当素材；
   *   ② 同名牌对（杀 / 火杀 / 雷杀算同名）；
   *   ③ 任意两张装备牌。
   *   重铸是「弃 N 摸 N」等量交换，循环手牌的同时给敌方二选一施压。
   */
  function aiPickGroup(player) {
    if (!player) return null;
    const cards = inHandOrEquip(player);
    const usedSlots = {};
    Object.keys(player.equips || {}).forEach((k) => {
      const c = player.equips[k];
      if (c && c.equip && c.equip.slot) usedSlots[c.equip.slot] = true;
    });
    const dupEquips = cards.filter((c) => isEquipCard(c) && c.equip &&
      usedSlots[c.equip.slot]);
    if (dupEquips.length >= 2) return dupEquips.slice(0, 2);
    const byName = {};
    cards.forEach((c) => {
      if (!c || isEquipCard(c)) return;
      const k = nameKey(c);
      if (!k) return;
      (byName[k] = byName[k] || []).push(c);
    });
    const pairKey = Object.keys(byName).find((n) => byName[n].length >= 2);
    if (pairKey) return byName[pairKey].slice(0, 2);
    const equips = cards.filter(isEquipCard);
    if (equips.length >= 2) return equips.slice(0, 2);
    return null;
  }

  /**
   * ★ 这组牌能否作为剑合的素材 —— 两个互不互通的选取模式：
   *   1. 装备模式：全部是装备牌（数量不限，≥2 即可）；
   *   2. 同名模式：全部是非装备牌且同名（杀 / 火杀 / 雷杀算同名）。
   *   混组（装备 + 同名牌）不允许。返回信息里带类型（基本 / 锦囊 / 装备），
   *   目标「重铸等量张与之类型相同的牌」按类型匹配。
   */
  function groupInfo(cards) {
    if (!cards || cards.length < 2) return null;
    const equips = cards.filter(isEquipCard);
    if (equips.length) {
      if (equips.length !== cards.length) return null;   // 混组不允许
      return { cards: cards, name: null,
        category: 'equip', categoryLabel: CATEGORY_LABEL.equip };
    }
    const key = nameKey(cards[0]);
    if (!key || !cards.every((c) => nameKey(c) === key)) return null;
    return { cards: cards, name: cards[0].name,
      category: typeCategory(cards[0]),
      categoryLabel: CATEGORY_LABEL[typeCategory(cards[0])] };
  }

  /** 剑合选牌里「第一张选中的牌」（手牌在前、装备区在后，与点击顺序一致） */
  function jianheFirstSelected(player, pd) {
    if (!pd || !player) return null;
    const find = (id) => inHandOrEquip(player).find(
      (c) => c && String(c.id) === String(id)) || null;
    if (Array.isArray(pd.selected) && pd.selected.length) return find(pd.selected[0]);
    if (Array.isArray(pd.equipSelected) && pd.equipSelected.length) {
      return find(pd.equipSelected[0]);
    }
    return null;
  }

  /** 目标「重铸等量张与之类型相同的牌」的可用牌（基本 / 锦囊 / 装备三类） */
  function payPool(target, info, need) {
    if (!target || !info) return [];
    const cards = inHandOrEquip(target);
    const pool = cards.filter((c) => typeCategory(c) === info.category);
    return pool.length >= need ? pool : [];
  }

  async function pickCards(game, player, pool, need, hint) {
    if (!pool.length) return [];
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const ids = await game.ui.waitPick(player, game, {
        minPick: need, maxPick: need,
        allowEquip: true,
        filter: (c) => pool.some((p) => String(p.id) === String(c.id)),
        confirmLabel: '重铸', cancelLabel: '取消',
        hint: hint
      });
      if (!ids) return [];
      const list = Array.isArray(ids) ? ids : [ids];
      return list.map((id) => pool.find((c) => String(c.id) === String(id)))
        .filter(Boolean);
    }
    return pool.slice(0, need);
  }

  async function runJianhe(game, player) {
    if (isOff(player, '剑合')) return false;
    let targets = jianheTargetPool(game, player);
    // ★ AI 只指定敌方阵营的角色；没有敌方角色就不发动。
    if (!SGS.isDecider(player)) {
      targets = targets.filter((p) => isEnemyOf(game, player, p));
      if (!targets.length) return false;
    }
    if (!targets.length) {
      log('【剑合】：没有可指定的角色了（每名角色限一次）。', 'warn');
      return false;
    }
    // ① 选素材：真人 → 选牌面板（先点一张定模式）；AI → 按偏好自动挑一组。
    let picked = null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const ids = await game.ui.waitPick(player, game, {
        minPick: 2, maxPick: 8, allowEquip: true,
        confirmLabel: '发动', cancelLabel: '取消',
        // ★ 动态过滤（第 2 参是 pending，见 _waitPick）：还没选第一张时
        //   全部可选；选过之后锁定模式 —— 装备牌锁定装备模式，
        //   非装备牌锁定同名模式（杀族算同名），互不混组。
        filter: (c, pd) => {
          const first = jianheFirstSelected(player, pd);
          if (!first) return true;
          if (isEquipCard(first)) return isEquipCard(c);
          return !isEquipCard(c) && nameKey(c) === nameKey(first);
        },
        hintFn: (pd) => {
          const first = jianheFirstSelected(player, pd);
          if (!first) {
            return '【剑合】：请先点选一张牌：点装备牌则只可选装备牌，' +
              '点其他牌则只可选其同名牌（【杀】【火杀】【雷杀】算同名）。';
          }
          if (isEquipCard(first)) {
            return '【剑合】：已选装备牌（装备模式），继续点选其他装备牌' +
              '（至少两张），选好后点下方操作区的【发动】。';
          }
          return '【剑合】：已选【' + first.name + '】（同名模式），继续点选' +
            '其同名牌（至少两张），选好后点下方操作区的【发动】。';
        },
        hint: '【剑合】：请先点选一张牌：点装备牌则只可选装备牌，' +
          '点其他牌则只可选其同名牌（【杀】【火杀】【雷杀】算同名），' +
          '选够至少两张后点【发动】。'
      });
      if (!ids) return false;
      const list = Array.isArray(ids) ? ids : [ids];
      picked = list.map((id) => inHandOrEquip(player)
        .find((c) => String(c.id) === String(id))).filter(Boolean);
    } else {
      // AI：按偏好挑一组素材（同槽重复装备 → 同名牌对 → 任意两张装备）
      picked = aiPickGroup(player);
      if (!picked) {
        log('【剑合】：凑不出可重铸的「同名牌或装备牌」组合，放弃发动。', 'warn');
        return false;
      }
    }
    const info = groupInfo(picked);
    if (!info) {
      log('【剑合】：重铸的牌必须是同名牌或装备牌，本次取消。', 'warn');
      return false;
    }

    // ② 指定一名角色（先选目标，避免重铸完才发现没人可选）
    const probe = { name: '剑合', type: 'skill', id: SGS.uid('jianhe') };
    const target = await game.selectTarget(player, probe, targets, {
      hint: '【剑合】：请选择一名角色，令其选择「重铸等量张同类型牌」或' +
        '「受到 1 点雷电伤害」。',
      cancelLabel: '取消'
    });
    if (!target) return false;

    // ③ 重铸素材
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '剑合');
    player.jianheUsed = player.jianheUsed || {};
    player.jianheUsed[target.seat] = true;
    // ★ 军争线索池 · 技能（负面）：剑合令目标重铸手牌或吃雷电伤害 = 敌对线索
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'hurt', 1);
    }
    const need = info.cards.length;
    log(player.name + ' 发动【剑合】，重铸 ' + need + ' 张' +
      (info.name ? '【' + info.name + '】' : info.categoryLabel) +
      '，令 ' + target.name + ' 二选一。', 'sys');
    await reforgeList(game, player, info.cards);

    // ④ 目标二选一（目标重铸只需类型相同：基本牌 / 锦囊牌 / 装备牌）
    const pool = payPool(target, info, need);
    const canPay = pool.length >= need;
    const typeText = info.name
      ? info.categoryLabel + '（你重铸的是【' + info.name + '】）'
      : info.categoryLabel;
    const choice = await game.askChoice(target, {
      name: '剑合',
      desc: '【剑合】：' + player.name + ' 令你选择一项：' +
        '1. 重铸 ' + need + ' 张' + typeText + '；' +
        '2. 受到 ' + player.name + ' 的 1 点雷电伤害。',
      choices: [
        { label: '重铸 ' + need + ' 张' + info.categoryLabel, value: 'reforge',
          disabled: !canPay },
        { label: '受到 1 点雷电伤害', value: 'damage' }
      ]
    });
    if (choice === 'reforge' && canPay) {
      const pay = await pickCards(game, target, pool, need,
        '【剑合】：请点选 ' + need + ' 张' + info.categoryLabel + '重铸。');
      if (pay.length === need) {
        await reforgeList(game, target, pay);
        log(target.name + ' 重铸了 ' + need + ' 张同类型牌。', 'sys');
        return true;
      }
      log(target.name + ' 没有选出足够的牌，改为受到伤害。', 'warn');
    }
    await game.damage(target, player, 1, 'thunder');
    return true;
  }

  /* ── 穿屋实现 ─────────────────────────────────────────────── */

  async function chuanwu(game, player, how) {
    if (!player || player.dead || game.over) return;
    if (isOff(player, '穿屋')) return;    // 穿屋自己都被失掉了 → 本回合不再触发
    const s = st(player);
    const x = Math.max(1, (SGS.Equipment &&
      typeof SGS.Equipment.attackRange === 'function')
      ? SGS.Equipment.attackRange(player) : 1);
    const lost = s.order.slice(0, x).filter((n) => !s.off[n]);
    if (!lost.length) return;
    lost.forEach((n) => { s.off[n] = true; });
    // ★ 失掉的技能挪到末尾：下一次「前 X 个」就轮到别的技能
    //   （用户口径：第一次失去弼昏后，剑合就成了第一个技能）。
    //   ★ 这个轮换**只在本回合内有效**：回合结束时 onTurnEnded 会把
    //   order 拨回 SKILL_ORDER 原位，下回合重新从【弼昏】开始失去。
    s.order = s.order.filter((n) => lost.indexOf(n) < 0).concat(lost);
    log(player.name + ' 发动【穿屋】（' + how + '伤害后，攻击范围 ' + x +
      '）：失去技能 ' + lost.join(' / ') + ' 直到回合结束。', 'sys');
    // ★ render() 不重建右下技能栏：补一次 refreshActions，失掉的技能按钮
    //   立刻隐藏，不用等下一次询问。
    if (game.ui && typeof game.ui.refreshActions === 'function') {
      game.ui.refreshActions();
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    const got = await game.drawCards(player, lost.length);
    log(player.name + '【穿屋】摸了 ' + got.length + ' 张牌。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  Characters.zhanghua = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
