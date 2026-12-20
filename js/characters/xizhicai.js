/**
 * characters/xizhicai.js
 * 【魏】戏志才 —— 体力 3，男，称号「负俗的夭才」，三技能「天妒 / 先辅 / 筹策」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   天妒
 *     · 当「你的判定牌生效后」，你可以获得此牌。
 *       → Judge.run() 在「判定结果确定、展示区标记之后」「弃置之前」调用
 *         hook('onJudgeCard')；返回 true = 这张牌改由你获得（不再进弃牌堆）。
 *         改判后的**最终判定牌**同样能拿（拿的是最后生效的那张）。
 *
 *   先辅（锁定技）
 *     · 游戏开始时选择一名其他角色，令其获得「先辅」标记
 *       （写在 target.marks['先辅']，UI 画在角色框右侧）。
 *     · ★ AI：优先选友方（队友）；没有队友（如 1v1）时从场上其他人里选。
 *     · 该角色受到伤害后，你受到等量的**无来源普通伤害**
 *       → Game.damage() 对场上其他角色广播 hook('onOtherDamaged')；
 *         返回的伤害带 opts.xianfu，不再继续广播（防两个先辅互扣死循环）。
 *     · 该角色回复体力后，你回复等量体力
 *       → Game.healPlayer() 广播 hook('onOtherHealed')（同步，不走动画）。
 *
 *   筹策
 *     · 当你受到 1 点伤害后，你可以判定：
 *       红色 → 令一名角色摸一张牌；若该角色是「先辅」角色，改为摸两张牌；
 *       黑色 → 弃置一名角色区域里的一张牌（手牌 / 装备 / 判定区）。
 *       ★ 无论判出什么花色都有确定效果 → 判定牌一律画「生效」
 *         （Judge.run 的 isEffective 恒为 true，红 / 黑分支读返回的 color）。
 *       → onDamaged(game, player, count, info)：按 info.amount 循环（每 1 点一次）。
 *     · ★ AI 分支偏好：
 *       红色（补牌）：先辅目标（是友方时，收益 ×2）→ 其他友方 → 自己
 *       （先辅挂在敌人身上时不给敌人补牌，只补自己）；
 *       黑色（弃牌）：① 敌方优先；② 没有敌方有牌 → 筹策已发动不能空过，
 *       公平起见弃自己、其次队友一张价值最低的牌（判定区牌优先，
 *       队友有【鬼才】/【紫微】这类改判角色时除外 —— 不替他拆判定区）。
 *
 * 立绘 assets/characters/WEI-XiZhiCai.webp（core.js 自动补势力前缀）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const MARK_NAME = '先辅';

  /** 立绘 / 卡面文字需要的最小角色数据 */
  const data = {
    id: 'xizhicai',
    name: '戏志才',
    displayName: '戏志才',
    title: '负俗的夭才',
    faction: '魏',
    image: 'XiZhiCai.webp',       // → WEI-XiZhiCai.webp
    avatar: '戏',
    maxHp: 3,
    gender: 'male'
  };

  /* ── 小工具 ────────────────────────────────────────────────── */

  function log(text, cls) {
    if (SGS.log) SGS.log(text, cls || 'sys');
  }

  function isAlly(game, player, who) {
    if (!who) return false;
    if (who === player) return true;
    // ★ 军争：按 AI 推断（不透视暗置身份）；其他模式仍按真实阵营
    if (typeof SGS.aiAlly === 'function') return !!SGS.aiAlly(game, player, who);
    return !!(game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(player, who));
  }

  /** 场上其他存活角色 */
  function others(game, player) {
    return (game.players || []).filter((p) => p && p !== player && !p.isDead());
  }

  /** 先辅目标（标记所在的那名角色） */
  function xianfuTarget(player) {
    return (player && player.xianfuTarget) || null;
  }

  /** 把一张牌放进手牌（与【洛神】同款：真人正面插入，其他角色飞牌） */
  async function gainCardToHand(game, player, card) {
    if (!card || !player) return;
    const commit = () => {
      if (player.hand.indexOf(card) < 0) player.hand.push(card);
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    };
    if (player.isHuman && game.ui &&
        typeof game.ui.flipInsertIntoHand === 'function' &&
        typeof document !== 'undefined' && document.querySelectorAll) {
      const ok = await game.ui.flipInsertIntoHand([card], player, game, { commit });
      if (!ok) commit();
      return;
    }
    if (game.ui && typeof game.ui.flyCard === 'function' &&
        typeof game.presentCard === 'function') {
      await game.presentCard(card, player, {
        from: 'table', dest: 'ai-hero', toPlayer: player, faceDown: false
      });
      commit();
      return;
    }
    commit();
  }

  /* ── 技能实现 ────────────────────────────────────────────── */

  const skill = {
    name: '筹策',
    titles: '天妒 · 先辅 · 筹策',
    desc: '天妒：当你的判定牌生效后，你可以获得此牌。｜' +
          '先辅（锁定技）：游戏开始时，你选择一名其他角色获得“先辅”标记，' +
          '当其受到伤害后，你受到等量的无来源普通伤害，当其回复体力后，你回复等量的体力。｜' +
          '筹策：当你受到1点伤害后，你可以判定，若结果为：红色，' +
          '你令一名角色摸一张牌，若其为“先辅”角色，改为摸两张牌；黑色，' +
          '你弃置一名角色区域里的一张牌。',

    /* ── 天妒 ─────────────────────────────────────────────── */

    async onJudgeCard(player, game, card, ctx) {
      if (!player || !card || player.dead) return false;
      if (game && game.aborted) return false;
      const name = (card.suit || '') + (card.rank || '') +
        (card.name ? ' ' + card.name : '');
      // 「可以」：默认自动获得；顶栏取消「天妒自动发动」后改为询问
      if (SGS.isDecider(player) && !SGS.skillAutoEnabled('天妒')) {
        const yes = await game.askOptional(player, {
          name: '天妒', context: 'tiandu',
          desc: '【天妒】：你的【' + ((ctx && ctx.reason) || '判定') +
            '】判定牌为【' + name + '】，是否获得此牌？',
          yes: '获得', no: '不获得'
        });
        if (!yes) {
          log(player.name + ' 放弃发动【天妒】。', 'sys');
          return false;
        }
      }
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '天妒');
      await gainCardToHand(game, player, card);
      log(player.name + ' 发动【天妒】，获得判定牌【' + name + '】。', 'sys');
      game.ui.render(game);
      return true;
    },

    /* ── 先辅 ─────────────────────────────────────────────── */

    onGameStart(player, game) {
      // 建局构造函数里跑：UI 还没绑定，不在这里弹面板，只登记「待选目标」。
      if (player) player.xianfuPending = true;
    },

    /**
     * 开局询问（Game.run() 里 await）：此时界面已绑定，可以安全地选目标。
     * 与 onGameStart 的分工见 player.js 的钩子注释。
     */
    async onGameStartAsk(player, game) {
      if (!player || !player.xianfuPending) return;
      player.xianfuPending = false;
      const cands = others(game, player);
      if (!cands.length) return;
      let target = null;
      if (SGS.isDecider(player) && game.ui &&
          typeof game.selectTarget === 'function') {
        const probe = { name: '先辅', type: 'skill', id: SGS.uid('xianfu') };
        target = await game.selectTarget(player, probe, cands, {
          hint: '【先辅】：请选择一名其他角色，令其获得「先辅」标记。',
          cancelLabel: null
        });
      }
      if (!target) {
        // ★ AI：先辅优先选友方（队友，摸牌 / 回血都会传导给自己）；
        //   没有队友（如 1v1）时只能从场上其他人里选。
        target = cands.find((p) => isAlly(game, player, p)) || cands[0];
      }
      setXianfu(player, target, game);
    },

    /** 先辅目标受到伤害后：自己受到等量的无来源普通伤害 */
    async onOtherDamaged(player, game, target, amount, info) {
      if (!player || player.dead || game.over) return;
      if (!target || target !== xianfuTarget(player)) return;
      if (!(amount > 0)) return;
      log(player.name + ' 的「先辅」目标 ' + target.name + ' 受到 ' +
        amount + ' 点伤害，' + player.name + ' 也受到等量伤害。', 'dmg');
      await game.damage(player, null, amount, 'normal', { xianfu: true });
    },

    /** 先辅目标回复体力后：自己回复等量体力 */
    async onOtherHealed(player, game, target, amount) {
      if (!player || player.dead || game.over) return;
      if (!target || target !== xianfuTarget(player)) return;
      if (!(amount > 0)) return;
      // ★ 防递归：两个「先辅」互相挂钩时，A 回血 → B 回血 → A 再回血…会无限循环。
      //   这是同一条同步调用链，用一个整局级的挂起标记掐断。
      if (game._xianfuChain) return;
      game._xianfuChain = true;
      try {
        const got = (typeof game.healPlayer === 'function')
          ? await game.healPlayer(player, amount)
          : Math.min(player.maxHp, player.hp + amount) - player.hp;
        if (got > 0) {
          log(player.name + ' 的「先辅」目标 ' + target.name + ' 回复 ' +
            got + ' 点体力，' + player.name + ' 也回复 ' + got + ' 点体力，至 ' +
            player.hp + '/' + player.maxHp + '。', 'heal');
          game.ui.render(game);
        }
      } finally {
        game._xianfuChain = false;
      }
    },

    /* ── 筹策 ─────────────────────────────────────────────── */

    async onDamaged(game, player, count, info) {
      const amount = Math.floor((info && info.amount) || 0);
      if (!player || player.dead || amount < 1) return;
      for (let i = 0; i < amount; i++) {
        if (player.dead || game.over || game.aborted) return;
        await chouceOnce(game, player);
      }
    },

    /** 预置：开局选择一个「先辅」目标（供测试 / 无 UI 环境直接调用） */
    setXianfu(player, target, game) {
      setXianfu(player, target, game);
    }
  };

  /** 挂上先辅标记 + 记录目标（quiet=true 时不写日志，等真人选定后再写） */
  function applyXianfu(player, target, game, opts) {
    opts = opts || {};
    setXianfu(player, target, game, opts);
  }

  function setXianfu(player, target, game, opts) {
    opts = opts || {};
    if (!player || !target) return;
    // 换目标时把旧标记摘掉
    const old = xianfuTarget(player);
    if (old && old !== target && old.marks && old.marks[MARK_NAME]) {
      delete old.marks[MARK_NAME];
    }
    player.xianfuTarget = target;
    player.xianfuSeat = target.seat;
    if (!target.marks) target.marks = {};
    target.marks[MARK_NAME] = {
      suit: '辅', tone: 'xianfu',
      desc: '先辅：受到伤害后，戏志才亦受到等量伤害；回复体力后，戏志才亦回复等量体力'
    };
    if (!opts.quiet) {
      log(player.name + ' 发动【先辅】，令 ' + target.name + ' 获得「先辅」标记。', 'sys');
    }
    if (game && game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /**
   * 一次筹策：询问 → 判定 → 红色令一名角色摸牌（先辅目标摸两张）/ 黑色弃一张区域牌。
   */
  async function chouceOnce(game, player) {
    if (!player || player.dead || game.over) return;
    // 「可以」：默认询问（顶栏可勾「筹策自动发动」跳过）
    if (SGS.isDecider(player) && !SGS.skillAutoEnabled('筹策')) {
      const yes = await game.askOptional(player, {
        name: '筹策', context: 'chouce',
        desc: '【筹策】：你受到了 1 点伤害，是否发动判定？' +
          '红色令一名角色摸牌（先辅目标摸两张），黑色弃置一名角色的一张牌。',
        yes: '发动【筹策】', no: '不发动'
      });
      if (!yes) {
        log(player.name + ' 放弃发动【筹策】。', 'sys');
        return;
      }
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '筹策');
    // ★ 筹策无论判定花色都有确定效果（红 = 令一名角色摸牌 / 黑 = 弃置一张
    //   区域牌），所以判定牌一律画「生效」—— isEffective 恒为 true，
    //   红 / 黑分支读返回的 color，不再拿 effective 当红黑判据。
    const jr = await SGS.Judge.run(game, player, {
      reason: '筹策',
      isEffective: () => true
    });
    if (!jr) return;
    const red = jr.color === 'red';
    log('【筹策】：判定为' + (red ? '红色，令一名角色摸牌。' : '黑色，弃置一张区域牌。'), 'sys');

    if (red) {
      const cands = (game.players || []).filter((p) => p && !p.isDead());
      if (!cands.length) return;
      const target = await pickPlayer(game, player, cands, {
        hint: '【筹策】：请选择一名角色摸一张牌' +
          '（「先辅」角色改为摸两张）。',
        name: '筹策',
        mode: 'draw'
      });
      if (!target) return;
      const n = (target === xianfuTarget(player)) ? 2 : 1;
      const got = await game.drawCards(target, n);
      log(target.name + ' 摸了 ' + got.length + ' 张牌' +
        (n > 1 ? '（「先辅」角色 +1 张）' : '') + '。', 'sys');
      return;
    }

    // 黑色：弃置一名角色区域里的一张牌（手牌 / 装备 / 判定区）
    const pool = (game.players || []).filter((p) => p && !p.isDead() &&
      (SGS.Zones && typeof SGS.Zones.list === 'function'
        ? SGS.Zones.list(p).length > 0 : (p.hand || []).length > 0));
    if (!pool.length) {
      log('场上没有可弃置的牌。', 'warn');
      return;
    }
    const target = await pickPlayer(game, player, pool, {
      hint: '【筹策】：请选择一名角色，弃置其区域里的一张牌。',
      name: '筹策',
      mode: 'discard'
    });
    if (!target) return;
    const entries = await game.pickDisposables(player, target, 1, {
      name: '筹策', includeDelayed: true,
      hint: '【筹策】：请点选 ' + target.name + ' 区域里的一张牌弃置。',
      // ★ AI 选牌口径（没有敌方可弃时的公平兜底）：
      //   判定区牌优先（拆掉乐 / 兵 / 闪电，队友有改判角色除外），
      //   其余按价值最低弃。
      pickEntry: SGS.isDecider(player) ? null
        : (t) => aiWorstEntry(game, player, t)
    });
    const entry = entries && entries[0];
    if (!entry) return;
    await game.presentCard(entry.card, target, {
      from: 'hero', dest: 'showcase', note: '筹策弃置'
    });
    if (typeof game.discardConsumed === 'function') {
      await game.discardConsumed(target, entry.card, { discard: true });
    } else {
      game.deck.discard(entry.card);
    }
    if (entry.zone === 'equip' && typeof game.onEquipmentLost === 'function') {
      await game.onEquipmentLost(target, entry.card);
    }
    log(player.name + ' 发动【筹策】，弃置了 ' + target.name + ' 的【' +
      (SGS.Zones && SGS.Zones.zoneText ? SGS.Zones.zoneText(entry) : '区域') +
      '·' + entry.card.name + '】。', 'sys');
    game.ui.render(game);
  }

  /**
   * 【筹策】AI 黑色分支的弃牌选牌（没有敌方可弃、退到自己 / 队友时用）：
   *  · 判定区牌优先 —— 弃掉乐不思蜀 / 兵粮寸断 / 闪电等于帮其解控；
   *    队友有【鬼才】/【紫微】这类改判角色时除外（判定结果他能改，
   *    判定区里的闪电对队友甚至是好事，绝不替他拆）。
   *  · 其余按价值最低弃（与 AI.pickDiscards 同一口径：锦囊 / 桃 / 酒最贵，
   *    借刀 / 铁索、同槽重复装备最贱）。
   */
  function aiWorstEntry(game, player, target) {
    if (!target) return null;
    const entries = (SGS.Zones && typeof SGS.Zones.list === 'function')
      ? (SGS.Zones.list(target) || []) : [];
    if (!entries.length) return null;
    const canModify = (p) => !!(SGS.Judge &&
      typeof SGS.Judge.canModifyJudge === 'function') &&
      SGS.Judge.canModifyJudge(p);
    let pool = entries;
    if (pool.some((e) => e.zone === 'delayed') &&
        !(target !== player && canModify(target))) {
      pool = pool.filter((e) => e.zone === 'delayed');
    }
    // 价值最低优先：RANK 沿用 AI.pickDiscards 的「弃置优先级」口径
    // （数值越大越该弃：借刀 / 铁索、同槽重复装备最贱；锦囊 / 桃 / 酒最贵）。
    // 未被优先单列的判定区牌（队友有改判）垫底 —— 除非只剩判定区的牌可弃。
    const RANK = {
      wuzhong: 0, shunshou: 0, guohe: 0, juedou: 0, wanjian: 0, nanman: 0,
      taoyuan: 0, tao: 0, jiu: 0, huogong: 0, wugufengdeng: 0,
      jiedaosharen: 2.2, tiesuolianhuan: 2.2, shan: 1, sha: 2,
      huosha: 1.8, leisha: 1.8
    };
    const dupEquip = (c) => {
      if (!c || !SGS.Cards || !SGS.Cards.isEquip(c.type) || !SGS.Equipment) {
        return false;
      }
      const slot = SGS.Equipment.slotOf(c.type);
      return !!(slot && target.equips && target.equips[slot]);
    };
    const discardPriority = (e) => {
      if (e.zone === 'delayed') return -Infinity;
      const c = e.card;
      return dupEquip(c) ? 2.5 : (RANK[c && c.type] ?? 1);
    };
    pool = pool.slice().sort((a, b) => discardPriority(b) - discardPriority(a));
    return pool[0] || null;
  }

  /**
   * 选一名角色（真人点角色框，AI 按筹策分支偏好挑）：
   *  · mode='draw'（补牌）：先辅目标（收益 ×2）→ 其他友方 → 自己 → 兜底第一个；
   *  · mode='discard'（弃牌）：敌方优先；没有敌方有牌 → 弃自己、其次队友
   *    （筹策已发动不能空过；具体弃哪张由 aiWorstEntry 按「判定区优先 /
   *    价值最低」挑）。
   */
  async function pickPlayer(game, player, cands, opts) {
    opts = opts || {};
    if (!cands.length) return null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.selectTarget === 'function') {
      const probe = { name: opts.name || '筹策', type: 'skill', id: SGS.uid('chouce') };
      const hit = await game.selectTarget(player, probe, cands, {
        hint: opts.hint || null, cancelLabel: '取消'
      });
      if (hit) return hit;
      return null;
    }
    if (opts.mode === 'discard') {
      // ★ AI 弃牌：① 敌方优先；② 没有敌方有牌 → 筹策已发动不能空过，
      //   公平起见弃自己、其次队友一张价值最低的牌（选牌口径见 aiWorstEntry）
      const foe = cands.find((p) => p !== player && !isAlly(game, player, p));
      if (foe) return foe;
      if (cands.indexOf(player) >= 0) return player;
      return cands.find((p) => p !== player && isAlly(game, player, p)) || null;
    }
    // ★ AI 补牌：先辅目标（收益 ×2，且是友方时）→ 其他友方 → 自己。
    //   先辅挂在敌人身上（1v1 不得已）时不给敌人补牌，宁可只补自己 1 张。
    const mate = xianfuTarget(player);
    if (mate && !mate.isDead() && isAlly(game, player, mate) &&
        cands.indexOf(mate) >= 0) return mate;
    const ally = cands.find((p) => p !== player && isAlly(game, player, p));
    if (ally) return ally;
    if (cands.indexOf(player) >= 0) return player;
    return cands[0];
  }

  Characters.xizhicai = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
