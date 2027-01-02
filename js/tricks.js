/**
 * tricks.js
 * 锦囊牌的效果结算 + 使用合法性判定（含「距离」判定系统 + 「目标选择」系统）。
 *
 * 本文件只负责「锦囊怎么生效」；牌面 / 目标规则在 cards.js，主循环在 game.js，
 * 距离的基础公式在 core.js 的 SGS.seatDistance()。
 *
 * ── 距离判定（与原版三国杀一致）──────────────────────────────
 * 角色按 game.players 的数组顺序逆时针落座。两名角色的距离 =
 * 沿座位圈两个方向中较短一侧所隔的座位数：min(|i-j|, n-|i-j|)。
 * 相邻为 1，自己与自己是 0。Game.distance() 在此基础上叠加坐骑修正，
 * +1 马 / -1 马已接入，这里的锦囊校验无需改动。
 * 当前 1v1 只有 2 人，双方距离恒为 1，【顺手牵羊】总是满足距离条件。
 *
 * ── 十六种锦囊 ──────────────────────────────────────────────
 *  无中生有  对自己使用（不弹目标选择），摸两张牌
 *  五谷丰登  对全体亮出等同人数的牌，从使用者起逆时针各选一张（独立选牌面板）
 *  过河拆桥  选一名「其他 + 任意区域有牌」角色（无距离限制），弃置其一张牌
 *  顺手牵羊  选一名「其他 + 任意区域有牌 + 距离为 1」角色，获得其一张牌
 *  万箭齐发  对所有其他角色：各需打出一张【闪】，否则各受 1 点伤害
 *  南蛮入侵  对所有其他角色：各需打出一张【杀】，否则各受 1 点伤害
 *             （【藤甲】装备者对这两个群体锦囊完全无效；need='sha' 时
 *              【火杀】【雷杀】也能直接打出响应）
 *  桃园结义  对每名角色（含自己）：各回复 1 点体力
 *  决斗      选一名其他角色：由目标起轮流打【杀】，先不出者受对方 1 点伤害
 *  火攻      展示手牌，弃同花色手牌则造成 1 点火焰伤害（可选自己）
 *            ★【诸葛亮·火计】改写：使用者查看目标手牌并挑一张展示，
 *              弃置「颜色相同」的手牌；取消旧的观看牌堆顶 / 控顶排序设计
 *  借刀杀人  令目标对另一名角色出【杀】，否则其武器归你
 *  铁索连环  横置 / 重置 1~2 名角色；横置者在属性伤害下依次传导并全部重置；
 *            也可重铸（弃置摸一张，不视为使用）
 *
 * ── 目标选择 ──────────────────────────────────────────────
 * 全部锦囊统一走 Game.selectTargets()：
 *   mode 'other'       玩家必须点高亮的角色卡确认，即使 1v1 也不自动指定；
 *                      取消则牌留在手里、不消耗。画一条黄线。
 *   mode 'all'         全场每名角色（含自己）
 *   mode 'all-others'  所有其他角色
 *   后两者是自动生效的群体牌，**不弹选择**，但从使用者向每个其他目标
 *   各拉一条黄线（★ 一对多），多目标时散开成扇形。
 *   mode 'self'        只对自己，不画线。
 * 过河拆桥 / 顺手牵羊随后弹出「目标牌区」面板（ui.waitTrickCard），
 * 由使用者从目标**任意区域**里挑一张结算：手牌区 / 装备区四槽 / 判定区。
 * 手牌是暗信息，面板显示牌背（back.webp，失败回退 CSS 牌背）；
 * 装备区与判定区是明牌，面板直接铺原卡牌贴图（自带名称与描述，只补花色
 * 点数），不用牌背；判定区贴图顺时针旋转 90°、花色点数放右上角。
 * 「有牌角色」与「可选牌列表」统一由 zones.js 提供，三个区域一视同仁。
 *
 * ── 卡牌移动动画 ──────────────────────────────────────────
 * 所有出场牌统一走 Game.presentCard() → ui.flyCard()：使用者自己的牌从
 * 手牌区飞入展示区，其他角色打出的牌从其角色框飞入展示区。
 * 过河拆桥被弃置的牌：从目标角色框飞入展示区（正面公开，牌进弃牌堆）。
 * 顺手牵羊被获得的牌（玩家）：与摸牌共用 ui.flipInsertIntoHand() —— 旧手牌
 * FLIP 平滑让位，新牌【正面朝上】从目标角色框飞进自己最终的格子，落地即
 * 恢复真牌；不再背面朝上、也不再落地瞬间跳位。AI 获得牌仍按来源明暗区分。
 * 摸牌阶段与无中生有的摸牌统一走 Game.drawCards()：玩家同样是「正面插入
 * 手牌区」；AI 手牌不可见，沿用背面朝上叠放飞向角色框。
 * 两种来源共用 ui.flipInsertIntoHand() / ui.handAppendX()。
 * 展示区最多保留 5 张（阵亡弃置条目豁免），角色回合结束由 Game.runTurn 清空。
 *
 * 群体锦囊 / 决斗会按规则通过 Game.askRespond() 向目标索要【闪】或【杀】再结算；
 * 【无懈可击】响应链由 game.js 的 createWuXieCtx / askWuXieRound 处理。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const log = (msg, cls) => { if (SGS.log) SGS.log(msg, cls); };

  /**
   * ★ 旧局是否已作废（重开 / 退出对局）。`Game.abandon()` 只置位
   *   `aborted`，真正的「停」靠每个循环 / await 边界上的这一句：
   *   否则重开后旧局残留的决斗循环会继续让两边 AI 出【杀】，
   *   日志与语音一起漏进新对局（用户实测 bug）。
   */
  const halted = (game) => !!(game && game.aborted);

  /**
   * ★ 标记 / 收起「即将被结算锦囊效果的角色」红框（与询问【无懈可击】
   *   同一个时机）。直接走 ui.paintSettleTarget：单机是本地界面，联机房主
   *   经路由层广播给客机；当前回合角色由 UI 侧排除。测试假界面静默跳过。
   */
  const markSettle = (game, player) => {
    if (!game || !game.ui ||
        typeof game.ui.paintSettleTarget !== 'function') return;
    try { game.ui.paintSettleTarget(player || null); } catch (e) { /* 忽略 */ }
  };

  /* ==========================================================
     ★ 军争线索池 · 锦囊牌（公开行为 → AI 推断隐藏身份）
     ----------------------------------------------------------
     按锦囊对「目标」的效果分正负两类记录（权重：明确单体 1；群体 / 全场
     作用面太广，只算弱信号 0.3）：
       · 负面 hurt：决斗 / 火攻 / 出其不意 / 借刀杀人 / 乐不思蜀 /
         兵粮寸断（单体 1）；万箭齐发 / 南蛮入侵（群体 0.3）
       · 正面 help：桃园结义 / 五谷丰登（全场 0.3）
       · ★ 过河拆桥 / 顺手牵羊（条件线索）：不在表里 —— 结算取到牌后按区域定：
         拆 / 顺的是【判定区】的牌（乐 / 兵 / 闪电）→ 替目标解控 = 正面 help；
         拆 / 顺【手牌 / 装备区】的牌 → 负面 hurt；没取到牌不记。
       · 不分类（不进线索池）：无中生有（仅自己）、铁索连环（横置可正可负）、
         闪电（仅自己）、无懈可击（响应牌）。
     ========================================================== */
  const TRICK_TELL_HURT = {
    juedou: 1, huogong: 1, chubuyi: 1, jiedaosharen: 1,
    lebusishu: 1, bingliangcunduan: 1,
    wanjian: 0.3, nanman: 0.3
  };
  const TRICK_TELL_HELP = {
    taoyuan: 0.3, wugufengdeng: 0.3
  };
  /** 拆 / 顺：结算时按取到的牌所在区域决定正负（判定区 → help） */
  const TRICK_TELL_ZONE = ['guohe', 'shunshou'];
  /** 由技能派生、但由技能自己记线索的决斗（牌面不重复按锦囊记） */
  const TRICK_TELL_SKILL_SKIP = ['翦灭', '离间'];

  function noteTrickClues(game, user, card, chosen, opts) {
    if (!game || typeof game.noteIdentityTell !== 'function') return;
    const type = card && card.type;
    if (!type || TRICK_TELL_ZONE.indexOf(type) >= 0) return;
    if (opts && TRICK_TELL_SKILL_SKIP.indexOf(opts.skillName) >= 0) return;
    const targets = (chosen || []).filter((t) => t && t !== user);
    if (!targets.length) return;
    const hurtW = TRICK_TELL_HURT[type];
    if (hurtW) {
      targets.forEach((t) => game.noteIdentityTell(user, t, 'hurt', hurtW));
      return;
    }
    const helpW = TRICK_TELL_HELP[type];
    if (helpW) {
      targets.forEach((t) => game.noteIdentityTell(user, t, 'help', helpW));
    }
  }

  /** 十六种锦囊（同时作为 isTrick 的判定来源），目标细节统一读 cards.js */
  const SPECS = {
    wuzhong:  true,
    guohe:    true,
    shunshou: true,
    wanjian:  true,
    nanman:   true,
    taoyuan:  true,
    juedou:   true,
    huogong:  true,
    chubuyi:  true,
    jiedaosharen: true,
    wugufengdeng: true,
    tiesuolianhuan: true,
    lebusishu: true, bingliangcunduan: true, shandian: true,
    wuxiekeji: true
  };

  /** 这张锦囊是否需要显式选择目标角色 */
  function needsTarget(card) {
    return SGS.Cards.needsTarget(card.type);
  }

  /**
   * 列出这张锦囊当前所有合法目标（已按 game.players 的逆时针顺序）。
   * 直接委托 Game.listTargets()，保证杀与锦囊共用同一套距离 / 有牌校验。
   * 无目标型锦囊（无中生有）返回 [使用者自己]。
   */
  function targetsFor(game, user, card) {
    if (!SPECS[card.type]) return [];
    if (game && typeof game.listTargets === 'function') {
      return game.listTargets(user, card);
    }
    // 兜底：没有 Game 实例时（纯数据测试）按牌面规则自行筛选
    const t = SGS.Cards.targetOf(card.type);
    const alive = (game.players || [user]).filter((p) => !p.isDead());
    if (t.mode === 'all') return alive;
    if (t.mode === 'all-others') return alive.filter((p) => p !== user);
    if (t.mode === 'any') {
      return alive.filter((p) => !t.needHand || (p.hand && p.hand.length > 0));
    }
    if (t.mode === 'borrow') {
      return alive.filter((p) => p !== user && p.equips && p.equips.weapon);
    }
    if (t.mode !== 'other') return [user];
    return alive.filter((p) =>
      p !== user && (!t.needCards || SGS.Zones.hasAny(p))
    );
  }

  /** 这张锦囊此刻能否使用；不能用时给出可直接展示给玩家的原因 */
  function canUse(game, user, card) {
    if (!SPECS[card.type]) return { ok: false, reason: '未知的锦囊牌。' };
    // ★【无懈可击】是响应专用锦囊：只能在锦囊生效前打出，不能主动使用
    if (SGS.Cards.defs[card.type] && SGS.Cards.defs[card.type].responseOnly) {
      return { ok: false, reason: '【无懈可击】只能在锦囊生效前作为响应打出。' };
    }
    // ★【魔吕布·夺炁】开局前额外出牌阶段：不能使用延时锦囊牌（含转化当延时锦囊）
    if (game && game.forbidDelayedTrick &&
        SGS.Cards.isDelayed(SGS.Cards.effType(card) || card.type)) {
      return { ok: false, reason: '当前不能使用延时锦囊牌。' };
    }
    const mode = SGS.Cards.targetOf(card.type).mode;
    const targets = targetsFor(game, user, card);
    if (mode === 'self') {
      if (!targets.length) {
        return { ok: false, reason: '自己判定区已有【' + card.name + '】，不能重复使用。' };
      }
      return { ok: true, targets: targets };
    }

    if (!targets.length) {
      let reason = '这张锦囊当前没有合法目标。';
      if (card.type === 'shunshou') reason = '没有距离为 1 且有牌的其他角色，不能使用【顺手牵羊】。';
      else if (card.type === 'guohe') reason = '没有其他有牌的角色，不能使用【过河拆桥】。';
      else if (card.type === 'juedou') reason = '没有其他角色可以决斗。';
      else if (card.type === 'huogong') reason = '没有有手牌的角色，不能使用【火攻】。';
      else if (card.type === 'jiedaosharen') reason = '没有其他装备武器的角色，不能使用【借刀杀人】。';
      else if (card.type === 'lebusishu') reason = '没有其他角色，不能使用【乐不思蜀】。';
      else if (card.type === 'bingliangcunduan') reason = '没有距离为 1 的其他角色，不能使用【兵粮寸断】。';
      return { ok: false, reason: reason };
    }
    // ★ 桃园结义不再判断全场体力：即使所有人都满血也可以使用，
    //   resolveTaoyuan() 里逐人 Math.min(maxHp, hp+1)，不会超过体力上限。
    return { ok: true, targets: targets };
  }

  /**
   * 从目标**任意区域**选一张牌：委托 ui.waitTrickCard() 弹出「顺手牵羊 /
   * 过河拆桥」面板。面板列出手牌区（牌背）、装备区四槽、判定区（后两者正面），
   * 玩家点一张并确认，AI 则由面板自动选一张。返回 {card, zone, zoneKey,
   * label, faceUp, note} —— 携带来源区域，供后续动画与日志使用。
   * 取牌动作本身由 SGS.Zones.take() 完成，它会从对应区域真正移除这张牌。
   */
  async function pickTargetCard(game, user, target, card, opts) {
    opts = opts || {};
    // ★【和衷】多结算的第二轮：第一轮可能已经把目标所有「手牌 / 装备区」
    //   的牌拆光 / 牵走，只剩判定区。这时允许退一步拿判定区的一张 ——
    //   否则这次结算直接白费（旧实现即如此，AI 会出现「第二轮被取消」）。
    const allowDelayed = !!opts.allowDelayed;
    // ★ 目标身上已经没有任何牌（典型：【和衷】/ 其它「再结算一次」时，
    //   第一轮把唯一的牌拆走 / 牵走，第二轮无牌可选）：
    //   直接返回 null 跳过这一次结算 —— 绝不能再去弹「目标牌区」面板，
    //   面板里没有任何可点的牌，玩家点不动、也退不出来，就卡死在等待中。
    if (SGS.Zones && typeof SGS.Zones.list === 'function' &&
        !SGS.Zones.list(target).length) {
      return null;
    }
    // ★ 取走目标的牌可能让他的手牌数变为 1（【和衷】）：取到牌后先等和衷
    //   结算完再返回 —— 和衷结算期间其他角色（含锦囊后续结算）一律等候。
    const gate = async (entry) => {
      if (entry && game && typeof game.waitHandBelowXSettled === 'function') {
        await game.waitHandBelowXSettled();
      }
      return entry;
    };
    let id = null;
    if (game.ui && typeof game.ui.waitTrickCard === 'function') {
      id = await game.ui.waitTrickCard(game, user, target, card,
        allowDelayed ? { allowDelayed: true } : undefined);
    }
    if (id) {
      const entry = SGS.Zones.take(target, id);
      if (entry) return await gate(entry);
    }
    // ★ AI / 自动演示（面板没有给出有效 id）：按「拆顺口径」收窄后再取 ——
    //   队友只拆判定区，敌人只拆手牌 / 装备区；没有符合条件的牌就不拆
    //   （返回 null，效果落空，而不是替敌人解控）。
    //   allowDelayed 只在多结算的第二轮为 true：此时回退到判定区，
    //   把这一次结算用足（第一轮不会）。
    if (SGS.Zones && typeof SGS.Zones.stealPool === 'function' &&
        !SGS.isDecider(user)) {
      // ★ 军争：AI 不透视身份 —— 是否按「队友只拆判定区」收窄走 AI 的推断
      const ally = SGS.aiAlly ? SGS.aiAlly(game, user, target)
        : !!(game.teamMode && typeof game.isTeammate === 'function' &&
          game.isTeammate(user, target));
      // ★ AI 走 game.ai.stealPool：队友判定区的【闪电】按局势评估要不要拆
      const pool = (game.ai && typeof game.ai.stealPool === 'function')
        ? game.ai.stealPool(game, user, target, allowDelayed)
        : SGS.Zones.stealPool(target, ally, allowDelayed);
      if (!pool.length) return null;
      return await gate(SGS.Zones.take(target, pool[Math.floor(Math.random() * pool.length)].id));
    }
    // 界面未返回有效 id 时随机兜底（优先暗手牌，其次明牌）
    return await gate(SGS.Zones.takeRandom(target));
  }

  /**
   * ★ 群体锦囊的结算顺序：统一按「逆时针（game.players 顺序）」重排，
   *   万箭齐发 / 南蛮入侵从**使用者的下家**开始（使用者自己不参与），
   *   桃园结义 / 五谷丰登从**使用者本人**开始。
   *   逐个完整结算（响应 → 伤害 → 濒死 → 阵亡）后才轮到下一个人。
   */
  function orderAoeTargets(game, user, chosen, includeSelf) {
    if (!game || typeof game.turnOrderFrom !== 'function') return chosen || [];
    const order = game.turnOrderFrom(user, includeSelf);
    return order.filter((p) => (chosen || []).indexOf(p) >= 0);
  }

  /**
   * 群体锦囊（万箭齐发 / 南蛮入侵）：逐个目标索要 need 类型的响应牌，
   * 打不出则各受 1 点伤害。响应牌同样从手牌区 / 角色框飞入展示区。
   * 龙胆等转化技能由 Game.askRespond() 按 need 自动处理；need='sha' 时
   * 【火杀】【雷杀】也能直接打出响应。
   * ★【藤甲】装备者对这些群体锦囊完全无效：跳过响应与伤害。
   */
  /** ★ 多牌素材（【奇策】）造成伤害时：全部实体牌传进 opts.cards（【奸雄】全部获得） */
  function dmgCardOpts(realCard, realCards) {
    const o = { card: realCard || null };
    if (Array.isArray(realCards) && realCards.length) o.cards = realCards.slice();
    return o;
  }

  async function resolveAOE(game, user, targets, need, reason, wxCtx, realCard, realCards) {
    const needName = SGS.Cards.nameOf(need);
    try {
    for (const t of targets) {
      if (halted(game)) return;        // 旧局已中止：不再逐个目标结算
      if (t.isDead() || game.isEffectNegated(wxCtx, t)) continue;
      // ★ 即将结算该目标的锦囊效果 → 红框（与询问无懈同一时机；回合角色除外）
      markSettle(game, t);
      // ★ 群体锦囊按使用者起逆时针逐个询问无懈；被无懈的角色完全跳过
      if (wxCtx && await game.askWuXie(wxCtx, t, user)) continue;
      // ★【藤甲】锁定技：【南蛮入侵】/【万箭齐发】对该角色无效，
      //   既不需要打出【杀】/【闪】，也不会受到伤害。
      if (SGS.Equipment && SGS.Equipment.blocksAOE(t, reason)) {
        log('【藤甲】使 ' + t.name + ' 不受【' + reason + '】影响。', 'shan');
        game.ui.render(game);
        await SGS.sleep(200);
        continue;
      }
      const res = await game.askRespond(t, need, reason);
      if (halted(game)) return;      // 询问期间被重开：不再写日志 / 不再结算
      if (res) {
        const c = res.card;
        // ★【八卦阵】判定成功是「虚拟响应」：没有实体牌，不移除手牌、
        //   不弃置，判定牌已由 Judge.run() 进弃牌堆。
        if (!res.virtual && c) {
          await game.presentCard(c, t, { dest: 'showcase', asName: res.viaSkill ? needName : null });
          await game.discardConsumed(t, c);
          // ★「使用 / 打出结算前」：回合外响应牌同样触发百出等技能
          if (typeof game.beforeUseCardSettle === 'function') {
            await game.beforeUseCardSettle(t, c, {
              suit: c.suit, asType: need, targets: [t], how: 'play'
            });
          }
          // ★【涯角】：回合外打出【闪】/【杀】后触发（牌已离手进弃牌堆）
          await game.noteCardPlayed(t, c, 'play');
        }
        const txt = res.virtual
          ? (res.virtualText || ('发动【' + (res.sourceName || '技能') +
              '】视为打出【' + needName + '】'))
          : res.viaSkill
            ? '发动【' + (SGS.skillNameFor(t, 'respond') || t.skill.name) +
              '】将【' + c.name + '】当【' + needName + '】打出'
            : '打出【' + needName + '】';
        log(t.name + ' ' + txt + '，抵消了【' + reason + '】。', 'shan');
        game.ui.render(game);
        await SGS.sleep(200);
        // ★「使用 / 打出【闪】时」（【张角·雷击】）：群体锦囊里打出的闪同样通知
        if (need === 'shan' && !halted(game) && t && !t.dead &&
            typeof t.hook === 'function') {
          try {
            await t.hook('onUseOrPlayCard', game, c || null,
              { how: 'play', asType: 'shan' });
          } catch (e) { /* 技能异常不影响结算 */ }
          if (halted(game)) return;
        }
      } else {
        log(t.name + ' 没有打出【' + needName + '】。', 'warn');
        // ★ 发起者若在本次 AOE 结算途中阵亡，后续伤害改为无来源伤害，
        //   群体锦囊不停，继续按座次结算剩下的人。
        const src = (user && !user.dead) ? user : null;
        if (!src) log('（发起者已阵亡，本次伤害无来源）', 'sys');
        // ★ 造成伤害的牌 = 这张群体锦囊的实体牌（【奸雄】）
        await game.damage(t, src, 1, 'normal', dmgCardOpts(realCard, realCards));
        if (game.over) return;
      }
    }
    } finally {
      // 本张群体锦囊的逐个目标结算结束（含中止 / 阵亡返回）→ 收起红框
      markSettle(game, null);
    }
  }

  /** 桃园结义：对每名目标（含使用者）各回复 1 点体力 */
  /**
   * 桃园结义：对每名角色各回复 1 点体力（不超过上限）。
   * ★ 使用前不再判断全场是否满血：满血的人只记一句「无需回复」，
   *   体力上限用 Math.min 钳制，绝不会溢出。
   */
  async function resolveTaoyuan(game, targets, user, wxCtx) {
    try {
    for (const t of targets) {
      if (halted(game)) return;
      if (t.isDead() || game.isEffectNegated(wxCtx, t)) continue;
      // ★ 即将结算该目标的回复效果 → 红框（与询问无懈同一时机；使用者自己为回合角色，不亮）
      markSettle(game, t);
      if (wxCtx && await game.askWuXie(wxCtx, t, user)) continue;
      if (t.hp >= t.maxHp) {
        log(t.name + ' 体力已满，无需回复。', 'sys');
        continue;
      }
      // ★ 统一加血入口：真正回复才播 07 号加血音效（满血已在上面 continue）
      if (typeof game.healPlayer === 'function') {
        await game.healPlayer(t, 1);
      } else {
        t.hp = Math.min(t.maxHp, t.hp + 1);
        try { if (SGS.Audio && SGS.Audio.playHeal) SGS.Audio.playHeal(); } catch (e) {}
      }
      log(t.name + ' 回复 1 点体力，至 ' + t.hp + '/' + t.maxHp + '。', 'heal');
      game.ui.render(game);
      await SGS.sleep(180);
    }
    } finally {
      markSettle(game, null);
    }
  }

  /**
   * 决斗：由目标开始，双方轮流打出一张【杀】；首先不出【杀】的一方
   * 受到「另一方造成的」1 点伤害。打出的【杀】只进弃牌堆，不计出杀次数、
   * 不消耗【酒】加成（那是「使用」而非「打出」）。
   */
  async function resolveDuel(game, user, target, wxCtx, realCard, realCards) {
    if (game.isEffectNegated(wxCtx, target)) return;
    // ★ 阵亡角色不再结算：任一方已阵亡，【决斗】不成立
    //   （【和衷】第二轮 / 目标上一轮被打死的防御）
    if ((target && target.isDead()) ||
        (user && typeof user.isDead === 'function' && user.isDead())) return;
    let cur = target, other = user;
    // ★ 本场【决斗】里每名角色打出过几张【杀】（【无双】追加条款要用：
    //   「若其未使用或打出【杀】或【闪】」→ 这一手一张【杀】都没出过）
    const shaPlayed = new Map();
    let guard = 0;
    while (guard++ < 40) {
      // ★ 旧局已中止（重开 / 退出）：立刻收手。这一句是「两个 AI 决斗时
      //   点重开」不再把【杀】刷进新局日志、也不再反复播【杀】语音的关键。
      if (halted(game)) return;
      // ★【无双】：与无双角色【决斗】的一方，每次需要连续打出 2 张【杀】。
      //   张数由「上一手打出杀的一方」（other，也就是本轮的对手）的技能钩子
      //   决定，缺省 1 张 —— 无双只约束对手，不会让技能持有者自己多出杀。
      const need = Math.max(1, (other && typeof other.hook === 'function'
        ? other.hook('duelRespondCount', game, cur) : 1) || 1);
      let failed = false;
      for (let k = 0; k < need; k++) {
        if (halted(game)) return;
        // ★（AI 优化）把「这一手在和谁决斗」一起传下去：队友之间被【离间】
        //   之类的决斗，AI 要让**血少的队友**赢，见 AI.respondNeed。
        const res = await game.askRespond(cur, 'sha', '决斗', { duelWith: other });
        if (halted(game)) return;      // 询问期间被重开：不写日志、不再结算
        if (!res) { failed = true; break; }
        const c = res.card;
        if (!res.virtual && c) {
          await game.presentCard(c, cur, { dest: 'showcase', asName: res.viaSkill ? '杀' : null });
          await game.discardConsumed(cur, c);
          // ★「使用 / 打出结算前」：决斗中打出的【杀】同样触发百出等技能
          if (typeof game.beforeUseCardSettle === 'function') {
            await game.beforeUseCardSettle(cur, c, {
              suit: c.suit, asType: 'sha', targets: [cur], how: 'play'
            });
          }
          // ★【涯角】：回合外打出【杀】响应【决斗】后触发
          await game.noteCardPlayed(cur, c, 'play');
        }
        const txt = res.virtual
          ? (res.virtualText || ('发动【' + (res.sourceName || '技能') + '】视为打出【杀】'))
          : res.viaSkill
            ? '发动【' + (SGS.skillNameFor(cur, 'respond') || cur.skill.name) +
              '】将【' + c.name + '】当【杀】打出'
            : '打出【杀】';
        shaPlayed.set(cur, (shaPlayed.get(cur) || 0) + 1);
        // ★ 出牌动画期间可能被点了「重开」：写日志前再确认一次
        if (halted(game)) return;
        log(cur.name + ' ' + txt + ' 响应【决斗】' +
          (need > 1 ? '（第 ' + (k + 1) + '/' + need + ' 张）' : '') + '。', 'sha');
        game.ui.render(game);
        await SGS.sleep(200);
      }
      if (failed) {
        // ★【无双】追加条款：「每回合限一次，若其未使用或打出【杀】或【闪】，
        //   此【决斗】对其造成的伤害 +1」。只算「打到『对手』身上」的那一下，
        //   吕布自己被决斗打掉血时不享受加成（加成挂在造成伤害的一方身上）。
        let bonus = 0;
        if (!shaPlayed.get(cur) && other && typeof other.hook === 'function') {
          bonus = other.hook('extraDamageOncePerTurn', game, cur, 'duel') || 0;
        }
        const amount = 1 + bonus;
        log(cur.name + (need > 1
          ? ' 无法再打出足够的【杀】（需要 ' + need + ' 张），受到 '
          : ' 无法再打出【杀】，受到 ') + other.name + ' 造成的 ' + amount + ' 点伤害。', 'warn');
        if (halted(game)) return;
        await game.damage(cur, other, amount, 'normal', dmgCardOpts(realCard, realCards));
        return;
      }
      const tmp = cur; cur = other; other = tmp;
    }
  }

  /** 牌的颜色（红 ♥♦ / 黑 ♠♣）；无花色时按 color 字段兜底 */
  function cardColor(c) {
    if (!c) return null;
    if (c.color === 'red' || c.color === 'black') return c.color;
    if (c.suit === '\u2665' || c.suit === '\u2666') return 'red';
    if (c.suit === '\u2660' || c.suit === '\u2663') return 'black';
    return c.color || null;
  }

  /** AI 火计时挑一张「自己弃得起牌」的展示牌，确保能造成伤害 */
  function pickForPeek(user, hand, byColor) {
    const mine = (user && user.hand) || [];
    const ok = hand.filter((c) => byColor
      ? mine.some((m) => cardColor(m) === cardColor(c))
      : mine.some((m) => m.suit === c.suit));
    return ok[0] || null;
  }

  /**
   * 火攻：目标展示一张手牌（牌不消失，只亮到展示区），使用者弃置一张
   * 与展示牌相同的【手牌】以造成 1 点火焰伤害。★ 目标可以选自己。
   *
   * ★ 两种规则：
   *   ① 原版（普通角色）：由【目标】自己决定展示哪张；使用者弃置
   *      「花色相同」的手牌。
   *   ②【火计】改写（诸葛亮，skill.huogongRule）：
   *        peek  = true    使用者查看目标全部手牌，自己挑一张展示
   *                        （新 UI：ui.waitPeekHand()）
   *        match = 'color' 弃置「颜色相同」的手牌（红 ♥♦ / 黑 ♠♣）
   *      取消控顶：不再观看牌堆顶、不再排序、不再有「代替弃置」分支。
   *
   * ★ 弃置的牌明确写「手牌」，因此只从 user.hand 里选（不含装备区）；
   *   「牌」与「手牌」的区分由 SGS.Zones.conversionCards() 统一约定。
   */
  async function resolveHuogong(game, user, target, card, wxCtx, realCard, realCards) {
    if (halted(game)) return;
    if (game.isEffectNegated(wxCtx, target)) return;
    // ★ 阵亡角色不再结算（【和衷】第二轮目标已死）
    if (target && target.isDead()) return;
    const rule = (user && user.skill && user.skill.huogongRule) || null;
    const peek = !!(rule && rule.peek);
    const byColor = !!(rule && rule.match === 'color');

    const hand = (target.hand || []).filter(Boolean);
    if (!hand.length) {
      log(target.name + ' 没有手牌，【火攻】无法展示。', 'warn');
      return;
    }

    let shown = null;
    if (peek) {
      // ★【火计】：使用者查看目标手牌，自己挑一张展示
      let id = null;
      if (SGS.isDecider(user) && game.ui && typeof game.ui.waitPeekHand === 'function') {
        id = await game.ui.waitPeekHand(user, game, {
          target: target, cards: hand, card: card,
          hint: '【火计·火攻】查看 ' + target.name + ' 的手牌，' +
            '点选一张展示，再点操作区的【展示】。',
          confirmLabel: '展示'
        });
      }
      if (id) shown = hand.find((c) => c.id === id) || null;
      if (!shown) {
        // AI（或玩家取消）：优先挑一张使用者手里有同色手牌可弃的
        shown = pickForPeek(user, hand, byColor) || hand[0];
      }
      if (halted(game)) return;
      log(user.name + ' 发动【' + (SGS.skillNameFor(user, 'play') || '火计') +
        '】，查看 ' + target.name +
        ' 的手牌并展示其中一张。', 'sys');
    } else {
      // 原版：目标自己决定展示哪张
      if (SGS.isDecider(target) && game.ui && typeof game.ui.waitPick === 'function') {
        const id = await game.ui.waitPick(target, game, {
          hint: '【火攻】请点选一张手牌展示（这张牌不会消失），再点【展示】。',
          confirmLabel: '展示', card: card
        });
        if (id) shown = hand.find((c) => c.id === id) || null;
      }
      if (!shown) shown = hand[Math.floor(Math.random() * hand.length)];
    }

    await game.presentCard(shown, target, {
      dest: 'showcase', note: '火攻展示',
      // ★ 这张牌只是「亮出来」，仍留在目标手里：keepInHand 让飞牌只做替身，
      //   不把真牌从手牌区摘掉（否则手牌区会空出一格等快照补回来）。
      keepInHand: true,
      from: target.isHuman ? undefined : 'hero'
    });
    log((peek ? user.name + ' 展示 ' + target.name : target.name) +
      ' 的手牌【' + shown.name + '】' + (shown.suit || '') + '。', 'trick');
    game.ui.render(game);
    await SGS.sleep(220);

    // 弃置条件：火计按「颜色相同」，原版按「花色相同」；都必须是【手牌】
    const same = (c) => byColor
      ? cardColor(c) === cardColor(shown)
      : c.suit === shown.suit;
    const matching = (user.hand || []).filter(same);
    if (!matching.length) {
      log(user.name + ' 没有与展示牌' + (byColor ? '颜色相同' : '花色相同') +
        '的手牌，火攻失败。', 'warn');
      return;
    }
    let discard = null;
    if (SGS.isDecider(user) && game.ui && typeof game.ui.waitPick === 'function') {
      const id = await game.ui.waitPick(user, game, {
        hint: '【火攻】：点选一张与展示牌【' + shown.suit +
          '】' + (byColor ? '颜色相同' : '花色相同') +
          '的手牌弃置，或点「不弃置」。',
        confirmLabel: '弃置', cancelLabel: '不弃置',
        filter: same,
        rejectHint: '只能弃置与火攻展示牌' +
          (byColor ? '颜色相同' : '花色相同') + '的手牌。',
        card: card
      });
      if (id) discard = user.hand.find((c) => c.id === id) || null;
    } else {
      discard = matching[0];
    }
    if (!discard || !same(discard)) {
      log(user.name + ' 未弃置' + (byColor ? '同颜色' : '同花色') +
        '手牌，火攻失败。', 'warn');
      return;
    }
    await game.presentCard(discard, user, { dest: 'showcase', note: '火攻弃置' });
    await game.discardConsumed(user, discard, { discard: true });
    log(user.name + ' 弃置' + (byColor ? '同颜色' : '同花色') +
      '手牌【' + discard.name + '】，对 ' + target.name +
      ' 造成 1 点火焰伤害。', 'fire');
    game.ui.render(game);
    await SGS.sleep(200);
    // ★【火攻】造成的伤害固定走 06 号作用音效（不按 1 点火焰伤害走 05）
    await game.damage(target, user, 1, 'fire', { sound: 'huogong', card: realCard || card,
      cards: (Array.isArray(realCards) && realCards.length) ? realCards.slice() : undefined });
  }

  /** 通知角色「这张【出其不意】有没有造成伤害」（【破竹】未造成伤害则本回合失效） */
  function notifyChubuyi(user, dealt) {
    if (!user || typeof user.hook !== 'function') return;
    try { user.hook('onChubuyiResult', !!dealt); } catch (e) { /* 角色未实现 */ }
  }

  /**
   * 【出其不意】：使用者**按牌背**从目标手牌里点一张展示（不查看手牌内容，
   * 与过河拆桥的目标牌区面板同一套交互），展示牌与这张【出其不意】花色
   * 不同则造成 1 点伤害。
   *
   * ★ 只展示、不获得：展示牌留在目标手里（presentCard 的 keepInHand），
   *   结算结束后不进入弃牌堆。
   * ★ 主要来源是【破竹】：一张手牌当【出其不意】使用，此时花色取素材牌。
   */
  async function resolveChubuyi(game, user, target, card, wxCtx, realCard) {
    if (halted(game)) return;
    let dealt = false;
    try {
      if (game.isEffectNegated(wxCtx, target)) return false;
      // ★ 阵亡角色不再结算（【和衷】第二轮目标已死）
      if (target && target.isDead()) return false;
      const hand = (target.hand || []).filter(Boolean);
      if (!hand.length) {
        log(target.name + ' 没有手牌，【出其不意】无法展示。', 'warn');
        return false;
      }

      // ① 使用者按牌背选一张（看不见牌面）；AI / 无界面时随机
      let id = null;
      if (SGS.isDecider(user) && game.ui && typeof game.ui.waitTrickCard === 'function') {
        id = await game.ui.waitTrickCard(game, user, target, card, {
          handOnly: true,
          hint: '【出其不意】：点选 ' + target.name + ' 的一张手牌（牌背，不查看），' +
            '再点【确认】展示。'
        });
      }
      let shown = null;
      if (id) {
        const entry = (SGS.Zones && typeof SGS.Zones.list === 'function')
          ? SGS.Zones.list(target).find((e) => e.zone === 'hand' &&
              String(e.id) === String(id)) : null;
        if (entry) shown = entry.card;
      }
      if (!shown) {
        // ★【破竹】（杜预）连发：按「位置」翻牌，不是锁死上一次那张牌。
        //   AI 把上次展示的位置写进 card.revealIndex；目标期间调整过手牌顺序
        //   （拖拽排序会真的改 target.hand 顺序）也照旧翻**同一位置**的那张，
        //   所以可能是另一张牌 —— 这正是规则要的口径。
        //   例：手牌 [1杀 2闪 3桃] 上次翻第 3 张（桃）；重排成 [1桃 2闪 3杀]
        //       之后，这次仍然翻第 3 张，翻出来是**杀**。
        const want = (card && card.revealIndex != null) ? Number(card.revealIndex) : -1;
        shown = (Number.isFinite(want) && want >= 0 && want < hand.length)
          ? hand[want]
          : hand[Math.floor(Math.random() * hand.length)];
      }

      // ★ 位置必须在「翻牌那一刻」就记下来：之后目标完全可能重排手牌
      //   （甚至就在这次伤害的钩子里），伤害结算完再回溯 indexOf 会算到新牌序上。
      //   0 起，对应目标手牌区从左到右的第几张。
      const shownIndex = Math.max(0, (target.hand || []).indexOf(shown));

      // ② 展示：只亮出来，仍留在目标手里
      await game.presentCard(shown, target, {
        dest: 'showcase', note: '出其不意展示', keepInHand: true,
        from: target.isHuman ? undefined : 'hero'
      });
      if (halted(game)) return;
      log(user.name + ' 展示 ' + target.name + ' 的手牌【' + shown.name + '】' +
        (shown.suit || '') + '。', 'trick');
      game.ui.render(game);
      await SGS.sleep(220);

      // ③ 花色不同 → 1 点伤害（无属性）
      const diff = String(shown.suit || '') !== String(card.suit || '');
      if (diff) {
        log('【出其不意】：展示牌' + (shown.suit || '无花色') +
          '与【出其不意】' + (card.suit || '无花色') + '花色不同，' +
          target.name + ' 受到 1 点伤害。', 'dmg');
        dealt = true;
        await game.damage(target, user, 1, 'normal', { card: realCard || card });
      } else {
        log('【出其不意】：展示牌与【出其不意】花色相同，未造成伤害。', 'warn');
      }
      // ★【破竹】（杜预）AI 记忆：这一次展示了「什么花色 / 第几张」，
      //   下一次连发要换一张不同花色的手牌、按同一位置再翻一次。
      if (user && user.skill && (user.skill.conversions || [])
          .some((c) => c.to === 'chubuyi')) {
        // index 用翻牌时记下的位置（见上）：下一次连发按同一位置再翻，
        // 目标改过牌序也不会跟着那张牌跑。
        user.pozhuLast = {
          target: target,
          suit: String(shown.suit || ''),
          index: shownIndex,
          dealt: !!dealt
        };
      }
      return dealt;
    } finally {
      // 无论命中 / 同花色 / 被无懈抵消，都要告诉【破竹】结果
      notifyChubuyi(user, dealt);
    }
  }

  /**
   * 借刀杀人：目标是否使用【杀】由 Game.askRespond 统一询问（含 AI）。
   * ① 使用【杀】→ 再画一条「目标 →【杀】目标」的黄线，按正常【杀】结算；
   * ② 不使用 → 装备区的武器从目标处飞给使用者（顺手牵羊同款动画）。
   */
  async function resolveBorrow(game, user, target, other, card, wxCtx) {
    if (game.isEffectNegated(wxCtx, target)) return;
    // ★ 阵亡角色不再结算：借刀目标 / 【杀】目标 / 使用者任一方已阵亡 →
    //   本轮不结算（【和衷】第二轮目标上一轮被打死时）
    const dead = (p) => !!(p && typeof p.isDead === 'function' && p.isDead());
    if (dead(target) || dead(user)) return;
    if (!other || dead(other)) {
      log('【借刀杀人】的【杀】目标已阵亡，本次不再结算。', 'warn');
      return;
    }
    const weapon = target.equips && target.equips.weapon;
    if (!weapon) {
      log(target.name + ' 装备区已无武器，【借刀杀人】无法继续。', 'warn');
      return;
    }
    // ★ 把「借刀使用者 / 被指定出杀的目标」交给响应层：AI 判断
    //   「被迫对队友出杀」时需要——队友没【闪】就不出杀（宁可交武器）。
    let res = await game.askRespond(target, 'sha', '借刀杀人', {
      borrow: { user: user, other: other }
    });
    // ★ 规则层复核：借刀杀人只要求对指定的**一名**角色使用【杀】；
    //   转化出的【杀】若固定以相邻角色为目标（【罡拳】火杀），与借刀指定的
    //   单一目标不符 → 不能这样出杀，视为未使用【杀】（【罡拳】本身也只在
    //   出牌阶段 scenes:['play'] 可用，响应场景不会提供该转化）。
    if (res && res.conversion && res.conversion.adjacentOnly) {
      res = null;
    }
    if (halted(game)) return;
    if (res) {
      const conv = res.conversion || null;
      const convertTo = conv && conv.asType ? conv.asType : null;
      const useName = convertTo ? SGS.Cards.nameOf(convertTo) : '杀';
      // ★ 目标真的使用【杀】：把黄线从目标角色再拉到另一名角色
      //   （与借刀使用阶段那条同轨，走 lane 1 便于和第一条区分）
      if (game.ui && typeof game.ui.showTargetLine === 'function') {
        game.ui.showTargetLine(target, other, { lane: 1 });
      }
      await SGS.sleep(300);
      if (halted(game)) return;
      let sha = res.card;
      let usedShaCard = null;
      if (!sha || res.virtual) {
        sha = {
          id: SGS.uid('vsha'), type: 'sha', name: '杀', category: 'basic',
          rank: '', suit: '', color: null, damageType: 'normal'
        };
      } else {
        usedShaCard = sha;
        await game.presentCard(sha, target, {
          dest: 'showcase', asName: res.viaSkill ? useName : null
        });
        await game.discardConsumed(target, sha);
        // ★【涯角】：回合外被【借刀杀人】迫使使用【杀】后触发
        await game.noteCardPlayed(target, sha, 'use');
        // ★「使用结算前」：借刀迫使使用【杀】同样是一次「使用」（【罡拳】
        //   记「上一张使用的牌」等通用使用前钩子需要收到通知）。
        if (typeof game.beforeUseCardSettle === 'function') {
          await game.beforeUseCardSettle(target, sha, {
            suit: sha.suit || '', asType: 'sha', targets: [other],
            cards: [sha], skillName: conv && conv.skill ? conv.skill : null
          });
        }
      }
      log(target.name + ' 对 ' + other.name + ' 使用【' + useName + '】（【借刀杀人】）。', 'sha');
      // ★ AI 优化：被迫对**队友**出杀 → friendly 标记。AI 侧据此跳过破军 /
      //   青龙偃月刀 / 贯石斧 / 玉清增伤等有害或干扰选项（真人有自己的面板）。
      const friendly = !!(!SGS.isDecider(target) && game.teamMode &&
        typeof SGS.aiAlly === 'function' && SGS.aiAlly(game, target, other));
      const shaOpts = { consumed: true, friendly: friendly };
      if (convertTo) shaOpts.convertTo = convertTo;
      if (conv && conv.skill) shaOpts.skillName = conv.skill;
      if (conv && conv.adjacentOnly) shaOpts.adjacentOnly = true;
      await game.useSha(target, sha, !!res.viaSkill, other, shaOpts);
      // ★「使用后」：借刀杀人的强制出杀同样走「使用牌完整结算完毕」通知
      //   （useSha 的 consumed 分支不会再重复调用，这里补一次）。
      if (usedShaCard && typeof game.settleUsedCard === 'function') {
        await game.settleUsedCard(target, usedShaCard, {
          suit: usedShaCard.suit, asType: 'sha', targets: [other]
        });
      }
    } else {
      log(target.name + ' 未使用【杀】，须将武器交给 ' + user.name + '。', 'sys');
      await game.presentCard(weapon, target, {
        from: target.isHuman ? 'equip' : 'hero',
        slot: 'weapon',
        dest: user.isHuman ? 'hand' : 'ai-hero',
        // ★ 获得者显式下发：联机层据此按座位号判「谁能看正面」
        //   （provide=target / receive=user，其余玩家一律牌背）。
        toPlayer: user,
        onArrive: () => {
          if (SGS.Equipment) SGS.Equipment.unmount(target, weapon.id);
          user.hand.push(weapon);
          game.ui.render(game);
        }
      });
      if (halted(game)) return;
      // ★【和衷】：获得牌让手牌数变成 1（0 → 1）同样触发
      if (typeof game.noteHandGained === 'function') game.noteHandGained(user);
      if (game.onEquipmentLost) await game.onEquipmentLost(target, weapon);
      log(user.name + ' 获得 ' + target.name + ' 的【' + weapon.name + '】，加入手牌。', 'sys');
    }
  }

  /**
   * 五谷丰登：从牌堆顶亮出等同「现存角色数」的牌，从使用者起按逆时针
   * （game.players 数组顺序）依次每名角色挑一张获得。玩家走 ui.waitWugu()
   * 独立面板（一栏正面牌、点一下即选，无需确认），AI 直接按价值挑一张。
   * 选走的牌飞入对应角色手牌；若有剩余（牌堆不足）则进弃牌堆。
   */
  async function resolveWugu(game, user, targets, card, wxCtx) {
    const alive = (targets || []).filter((p) => !p.isDead());
    if (!alive.length) return;
    const start = game.players.indexOf(user);
    const order = [];
    for (let k = 0; k < game.players.length; k++) {
      const p = game.players[(start + k) % game.players.length];
      if (alive.indexOf(p) >= 0) order.push(p);
    }
    const pool = game.deck.draw(order.length);
    if (!pool.length) {
      log('牌堆与弃牌堆都已空，【五谷丰登】无牌可亮。', 'warn');
      return;
    }
    log(user.name + ' 从牌堆顶亮出 ' + pool.length + ' 张牌：' +
      pool.map((c) => '【' + c.name + '】').join('、') + '。', 'trick');
    // ★ 面板一次亮出、全程保留：每人依次选牌时其他人也能看着
    if (game.ui && typeof game.ui.openWugu === 'function') {
      game.ui.openWugu(game, pool);
    }
    // ★「轮到 xx 选牌」写在五谷面板内下方：结算一开始就显示，
    //   且必须早于该目标的【无懈可击】询问。面板会盖住全局引导提示区，
    //   所以这条状态条是玩家判断「要不要无懈当前目标」的唯一可见依据。
    const showWuguTurn = (t, i) => {
      if (game.ui && typeof game.ui.setWuguTurn === 'function') {
        game.ui.setWuguTurn(t.name, i + 1, order.length);
      }
    };
    if (order.length) showWuguTurn(order[0], 0);
    game.ui.render(game);
    await SGS.sleep(200);

    try {
    for (let i = 0; i < order.length && pool.length; i++) {
      if (halted(game)) return;
      const t = order[i];
      // ★ 五谷丰登也是按座次逐个结算，逐目标询问无懈；被无懈者本轮不拿牌
      if (game.isEffectNegated(wxCtx, t)) continue;
      // ★ 在 askWuXie 之前刷新面板下方的当前结算者，保证无懈询问弹出时
      //   「轮到 xx 选牌」已经可见（全局 #hint 此时被面板遮挡）。
      showWuguTurn(t, i);
      // ★ 即将结算该目标的五谷选牌 → 红框（与询问无懈同一时机；使用者自己为回合角色，不亮）
      markSettle(game, t);
      if (wxCtx && await game.askWuXie(wxCtx, t, user)) continue;
      let picked = null;
      if (SGS.isDecider(t) && game.ui && typeof game.ui.waitWugu === 'function') {
        const id = await game.ui.waitWugu(game, t, card, pool.slice(), i + 1, order.length);
        if (id) picked = pool.find((c) => c.id === id) || null;
      }
      if (!picked) picked = aiPickWugu(t, pool);
      const idx = pool.indexOf(picked);
      if (idx >= 0) pool.splice(idx, 1);
      // ★ 牌不消失，只在面板上标「已被 XX 拿走」，后续角色不能再选
      if (game.ui && typeof game.ui.markWuguTaken === 'function') {
        game.ui.markWuguTaken(picked.id, t.name);
      }
      await game.presentCard(picked, user, {
        dest: t.isHuman ? 'hand' : 'ai-hero',
        // ★ 起点与正常摸牌一致：从中央展示区起飞，而不是从五谷丰登的使用者
        //   （或获得者）手牌区 / 角色框出发。
        from: 'table',
        toPlayer: t,                     // ★ 获得者：只有 t 与使用者看正面
        // ★ 五谷丰登的牌是当众亮在面板上的 → 全场公开，
        //   飞牌对所有人显示正面（不受「提供者/获得者」限制）。
        public: true,
        onArrive: () => { t.hand.push(picked); game.ui.render(game); }
      });
      if (typeof game.noteHandGained === 'function') game.noteHandGained(t);
      log(t.name + ' 获得【' + picked.name + '】。', 'sys');
      await SGS.sleep(160);
    }
    } finally {
      markSettle(game, null);
    }
    if (game.ui && typeof game.ui.closeWuguPanel === 'function') {
      game.ui.closeWuguPanel();
    }
    if (pool.length) game.deck.discard(pool);
  }

  /** AI 五谷选牌：回血 / 过牌 > 杀 > 闪 > 其余 */
  function aiPickWugu(player, pool) {
    const rank = {
      tao: 10, wuzhong: 9, wugufengdeng: 8, jiu: 7,
      sha: 6, huosha: 6, leisha: 6, shan: 5, tiesuolianhuan: 4
    };
    return pool.slice().sort((a, b) =>
      (rank[b.type] || 3) - (rank[a.type] || 3))[0];
  }

  /**
   * 铁索连环：对每名目标分别切换连环状态 —— 未横置则横置，已横置则重置。
   * 状态存在 player.chained 上，跨回合保持；角色框中央的锁链由 ui.render 绘制。
   */
  async function resolveTiesuo(game, user, targets, card, wxCtx) {
    try {
    for (const t of targets) {
      if (halted(game)) return;
      if (!t || t.isDead()) continue;
      // ★ 铁索连环对每名目标分别询问无懈；重铸不是使用，不进这个函数
      if (game.isEffectNegated(wxCtx, t)) continue;
      // ★ 即将结算该目标的连环 / 重置 → 红框（与询问无懈同一时机；回合角色除外）
      markSettle(game, t);
      if (wxCtx && await game.askWuXie(wxCtx, t, user)) continue;
      const chained = typeof t.toggleChain === 'function'
        ? t.toggleChain() : (t.chained = !t.chained);
      if (SGS.log) {
        SGS.log(t.name + (chained
          ? ' 被横置，进入连环状态。' : ' 被重置，解除连环状态。'), 'trick');
      }
      game.ui.render(game);
      await SGS.sleep(220);
    }
    } finally {
      markSettle(game, null);
    }
  }

  /**
   * 使用一张锦囊牌，完成全部结算。
   * @returns {Promise<boolean>} 是否成功使用（false = 被拒绝或玩家取消，出牌阶段继续等待）
   */
  async function use(game, user, card, opts) {
    opts = opts || {};
    if (halted(game)) return false;    // 旧局已中止：这张锦囊不再开始结算
    const check = canUse(game, user, card);
    if (!check.ok) {
      log(check.reason, 'warn');
      return false;
    }

    // ① 目标解析：other 显式点一名；all / all-others 自动全体并一对多画黄线；
    //    self 只对自己。取消（空数组）则牌留在手里、不消耗。
    // ★ opts.chosenTargets：技能已经自行选好目标（如【翦灭】判出决斗）
    //   时直接复用，避免让玩家再点一次；仍按合法目标列表复核。
    const preset = opts.chosenTargets;
    const presetOk = Array.isArray(preset) && preset.length &&
      preset.every((t) => t && check.targets.indexOf(t) >= 0);
    const chosen = presetOk ? preset : await game.selectTargets(user, card, check.targets);
    if (!chosen || !chosen.length) return false;
    // ★ 牌语音统一在「目标选定之后」播：需要手动选目标的锦囊（顺手牵羊 /
    //   火攻 / 借刀 / 铁索连环…）取消选目标时不再白播语音；self / all /
    //   all-others 这类无需手动选目标的牌没有等待，时序与原来完全一致。
    // ★ opts.realCards：多张实体牌当作一张锦囊（【荀攸·奇策】所有手牌）；
    //   单张 / 旧调用仍走 opts.realCard || card。
    const realCards = (Array.isArray(opts.realCards) && opts.realCards.length)
      ? opts.realCards.filter(Boolean) : null;
    const real = (realCards && realCards[0]) || opts.realCard || card;
    if (typeof game.playCardVoice === 'function') {
      game.playCardVoice(user, real, card.type);
    }
    // ★ 技能转化牌的技能大字 / 语音：同样在目标选定之后播。
    //   由转化项声明 announceAfterTarget（【破竹】→【出其不意】）时，
    //   Game.applyPlay 会把技能名传进来；取消选目标已经在上面的 return 走了，
    //   所以不会白响。
    if (opts.announceSkill && typeof game.announceSkill === 'function') {
      game.announceSkill(user, opts.announceSkill);
    }
    const target = chosen[0];
    // ★【弼昏】（张华，锁定技）：使用牌指定其他角色为目标时，若手牌数大于
    //   手牌上限，**取消此牌** —— 只有一个目标时交给该目标；多目标则整张
    //   牌取消、置入弃牌堆。延时锦囊同样会被取消（牌不再置入判定区）。
    const othersOnly = chosen.filter((t) => t && t !== user);
    if (othersOnly.length >= 1 && typeof user.hook === 'function' &&
        user.hook('interceptUse', game, card, othersOnly)) {
      if (othersOnly.length === 1) {
        await game.giveUsedCardTo(user, real, othersOnly[0]);
      } else {
        // 取消不算「使用」（不进 noteUsedCard）；置入弃牌堆也不算「弃置」
        await game.discardConsumed(user, real);
        log(user.name + ' 的【' + real.name + '】被【弼昏】取消，置入弃牌堆。', 'sys');
      }
      return true;      // 这张牌已被取消，操作本身处理完毕
    }
    const mode = SGS.Cards.targetOf(card.type).mode;
    // ★【谜夜】（鬼金羊）：当你成为一张牌的唯一目标时，可以取消之。
    //   唯一目标 = chosen 恰好一名角色（含自己对自己使用的锦囊）。
    //   被取消的锦囊仍算「使用过」：牌照常展示并进弃牌堆（延时锦囊不置入
    //   判定区），走 noteUsedCard / beforeUseCardSettle / settleUsedCard，
    //   然后跳过无懈询问与全部效果。
    if (chosen.length === 1 && chosen[0] &&
        typeof game.tryCancelSoleTarget === 'function') {
      const cancelled = await game.tryCancelSoleTarget(user, [chosen[0]], real, {
        asType: opts.asType || card.type,
        cardName: card.name,
        mode: mode,
        suit: opts.suit || undefined
      });
      if (cancelled) {
        if (realCards && realCards.length > 1 && typeof game.presentCards === 'function') {
          await game.presentCards(realCards, user, { asName: opts.asName || null });
        } else {
          await game.presentCard(real, user, { dest: 'showcase', asName: opts.asName || null });
        }
        if (realCards && realCards.length > 1) {
          for (const rc of realCards) await game.discardConsumed(user, rc);
        } else {
          await game.discardConsumed(user, real);
        }
        if (game.noteUsedCard) {
          await game.noteUsedCard(user, real, {
            asType: opts.asType || card.type,
            suit: opts.suit || undefined,
            targets: [chosen[0]]
          });
        }
        if (typeof game.beforeUseCardSettle === 'function') {
          await game.beforeUseCardSettle(user, real, {
            suit: opts.suit || undefined,
            asType: opts.asType || card.type,
            targets: [chosen[0]],
            cards: realCards ? realCards.slice() : [real],
            skillName: opts.skillName || null
          });
        }
        log(user.name + ' 使用的【' + card.name + '】被【谜夜】取消，置入弃牌堆。', 'sys');
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
        await SGS.sleep(160);
        if (typeof game.waitHandBelowXSettled === 'function') await game.waitHandBelowXSettled();
        else if (typeof game.settleHandBelowX === 'function') await game.settleHandBelowX();
        if (typeof game.settleUsedCard === 'function') {
          await game.settleUsedCard(user, real, {
            asType: opts.asType || card.type,
            suit: opts.suit || undefined,
            targets: [chosen[0]],
            cards: realCards ? realCards.slice() : undefined,
            skillName: opts.skillName || null
          });
        }
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
        return true;
      }
    }
    // ★ 非延时锦囊共用一份无懈上下文；单体在生效前问一次，群体在各自函数里逐个问。
    //   延时锦囊在使用时置入判定区，无懈留到该角色判定阶段、亮判定牌前再问。
    const wxCtx = game.createWuXieCtx(card, user, chosen.length);
    // ★ 展示区里那张「原锦囊牌」的 id：无懈询问期间 / 定案后要往它的牌面上
    //   写「即将生效 · 即将失效」与 ✓生效 / ✗失效（见 ui.markTrickStatus）。
    //   转化牌（火计当火攻等）显示的是实体牌 real，所以记 real.id。
    wxCtx.showCardId = real.id;
    // ★ 这张牌的牌面状态：单体在无懈链问完的那一刻定案；群体每问完一个
    //   目标就更新（有一个目标落地 = 整张牌生效）。第二轮（【和衷】）
    //   与逐目标结算的多个上下文共用同一份，状态只升不降。
    const trickState = { value: null };
    wxCtx.state = trickState;
    const singleMode = mode === 'other' || mode === 'self' ||
      mode === 'any' || mode === 'borrow';
    let singleBlocked = false;   // 询问时机见下方：飞牌 / 黄线动画结束之后

    // ② 锦囊牌先平滑飞入展示区，再离手。普通锦囊进弃牌堆；
    //    延时锦囊则置入目标的判定区（闪电的伤害来源记在牌上，传到下家后仍保留）。
    // ★ opts.realCard：【火计】把红色「牌」当【火攻】时，card 只是「当作牌」，
    //   飞牌 / 离手 / 进弃牌堆仍用原来的实体牌，弃牌堆不会混进假火攻。
    //   （real 已在目标选定后取出，牌语音也用的是它。）
    // ★【连环】：♣ 牌当【铁索连环】使用时写发动记录，UI.log 兜底播
    //   技能大字 + SHU-PangTong_LianHuan.webm（真铁索多连一人的记录在
    //   Game.selectTargets 里写，两处不会重复）。
    if (card.type === 'tiesuolianhuan' && opts.skillName) {
      log(user.name + ' 发动【' + opts.skillName + '】，将【' + real.name +
        '】当【铁索连环】使用。', 'sys');
    }
    if (realCards && realCards.length > 1 && typeof game.presentCards === 'function') {
      await game.presentCards(realCards, user, { asName: opts.asName || null });
    } else {
      await game.presentCard(real, user, {
        dest: 'showcase', asName: opts.asName || null
      });
    }
    const isDelayed = SGS.Cards.isDelayed(card.type);
    if (isDelayed) {
      // 延时锦囊：离手后直接置入判定区，不进弃牌堆
      user.removeCard(real.id);
      real.delayedSource = user;
      SGS.Zones.addDelayed(target, real);
    } else if (realCards && realCards.length > 1) {
      // ★ 多牌素材（【奇策】）：逐张走统一离场入口（含失去装备等结算）
      for (const rc of realCards) await game.discardConsumed(user, rc);
    } else {
      // ★ 统一离场：素材可能是装备区的「牌」（【火计】把红装备当火攻），
      //   由 Game.discardConsumed() 取走 + 弃置 + 结算失去装备。
      await game.discardConsumed(user, real);
    }
    if (game.noteUsedCard) {
      await game.noteUsedCard(user, real, {
        asType: opts.asType || card.type,
        suit: opts.suit || undefined,
        // ★【点盏】（荀采）：锦囊的「唯一目标」= chosen 恰好一名
        targets: (chosen && chosen.length) ? chosen
          : (mode === 'self' ? [user] : [])
      });
    }
    // ★「使用结算前」：牌已离手进弃牌堆 / 判定区，无懈询问与效果结算之前
    if (typeof game.beforeUseCardSettle === 'function') {
      await game.beforeUseCardSettle(user, real, {
        suit: opts.suit || undefined,
        asType: opts.asType || card.type,
        targets: (chosen && chosen.length) ? chosen
          : (mode === 'self' ? [user] : []),
        cards: realCards ? realCards.slice() : [real],
        skillName: opts.skillName || null
      });
      if (halted(game)) return false;
    }

    const targetText = mode === 'self'
      ? '（对自己，无需选择目标）'
      : mode === 'other'
        ? '，目标是 ' + target.name
        : mode === 'borrow'
          ? '，借刀目标是 ' + target.name + '，【杀】目标是 ' + (chosen[1] || {}).name
          : '，目标是 ' + chosen.map((p) => p.name).join('、');
    log(user.name + ' 使用【' + card.name + '】' + targetText + '。', 'trick');
    // ★ 军争线索池 · 锦囊牌：按对目标的负面 / 正面效果记录（拆 / 顺在取牌后按区域记）
    noteTrickClues(game, user, card, chosen, opts);
    if (isDelayed) {
      log('【' + card.name + '】置入 ' + target.name + ' 的判定区，待其判定阶段结算。', 'sys');
    }
    game.ui.render(game);
    await SGS.sleep(220);
    // ★「当你成为锦囊牌的目标时」（云外镜【浮生】）：延时锦囊（乐不思蜀 /
    //   兵粮寸断 / 闪电）在置入判定区后触发一次。时机在牌离手之后、
    //   「使用【闪电】时」钩子之前。
    if (isDelayed && chosen && chosen.length) {
      for (const t of chosen) {
        if (!t || t.dead || typeof t.hook !== 'function') continue;
        try {
          await t.hook('onBecomeTrickTarget', game, user, real, {
            asType: opts.asType || card.type,
            cardName: card.name,
            mode: mode,
            delayed: true
          });
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[onBecomeTrickTarget] 技能异常', e); } catch (e2) { /* 忽略 */ }
          }
        }
        if (halted(game)) return true;   // 牌已置入判定区，使用本身已完成
      }
    }
    // ★「使用【闪电】时」通知（【张角·雷击】）：闪电已进入判定区后触发；
    //   被【弼昏】取消的路径在上方已 return，不算成功使用。
    if (!halted(game) && SGS.Cards.isDelayed(card.type) &&
        (SGS.Cards.effType ? SGS.Cards.effType(real) : card.type) === 'shandian' &&
        user && !user.dead && typeof user.hook === 'function') {
      try {
        await user.hook('onUseOrPlayCard', game, real,
          { how: 'use', asType: 'shandian' });
      } catch (e) { /* 技能异常不影响结算 */ }
      if (halted(game)) return true;
    }

    // ★ 这张牌已经离手（discardConsumed / 置入判定区），手牌数可能因此
    //   变为 1 → 登记在延后队列里的【和衷】会在微任务里弹询问。
    //   ★★ 必须在这里 await 到队列结算完毕：既保证「和衷的询问在这张牌
    //   结算之前」，也让这张牌自己吃到刚拿到的「点数大于 / 小于」加成
    //   （下面 extraTrickResolve 才判定）。顺带避免和衷的询问面板与
    //   后面的无懈 / 目标面板互相覆盖（那会让延后队列永远悬着）。
    //   ★ 用强制闸门（waitHandBelowXSettled）：队列正在跑（和衷面板已弹出）也照等。
    if (typeof game.waitHandBelowXSettled === 'function') {
      await game.waitHandBelowXSettled();
    } else if (typeof game.handBelowXSettled === 'function') {
      await game.handBelowXSettled();
    }

    // ★「成为普通锦囊牌的目标后」：目标侧技能（鲁肃【好施】后段）。
    //   时机 = 牌已离手、目标已确定，晚于「使用结算前」、早于【无懈可击】询问
    //   与效果结算。延时锦囊（乐 / 兵 / 闪电）进判定区，不算「普通锦囊」。
    if (!isDelayed && SGS.Cards.isTrick(card.type) && chosen && chosen.length) {
      for (const t of chosen) {
        if (!t || t.dead || typeof t.hook !== 'function') continue;
        try {
          await t.hook('onBecomeTarget', game, user, real, {
            asType: opts.asType || card.type,
            cardName: card.name,
            mode: mode
          });
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[onBecomeTarget] 技能异常', e); } catch (e2) { /* 忽略 */ }
          }
        }
        if (halted(game)) return false;
      }
      // ★「当你成为锦囊牌的目标时」（云外镜【浮生】）：普通锦囊与
      //   onBecomeTarget 同一时机（牌已离手、无懈询问与效果结算之前），
      //   两者互不影响：好施认【杀】/普通锦囊走 onBecomeTarget，浮生走这里。
      for (const t of chosen) {
        if (!t || t.dead || typeof t.hook !== 'function') continue;
        try {
          await t.hook('onBecomeTrickTarget', game, user, real, {
            asType: opts.asType || card.type,
            cardName: card.name,
            mode: mode,
            delayed: false
          });
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[onBecomeTrickTarget] 技能异常', e); } catch (e2) { /* 忽略 */ }
          }
        }
        if (halted(game)) return false;
      }
    }

    // ★「本回合使用的下一张普通锦囊牌多结算几次」（【和衷】）：
    //   判定与记账全在角色钩子里（两个方向各一次 / 点数比较），这里只拿
    //   返回值 —— **额外轮数**：0 / 1 / 2（两个方向同时满足 → 合计 3 次）。
    //   延时锦囊进判定区，不进这里的二次结算。
    const rawExtra = (!SGS.Cards.isDelayed(card.type) &&
      SGS.Cards.isTrick(card.type) && typeof user.hook === 'function')
      ? user.hook('extraTrickResolve', game, card)
      : 0;
    // 兼容旧技能返回 true / false；数字只接受 0~2
    const extraRounds = typeof rawExtra === 'number'
      ? Math.max(0, Math.min(2, rawExtra))
      : (rawExtra ? 1 : 0);

    // ★【无懈可击】在目标锦囊的使用动画（飞入展示区 + 黄线）全部结束后、
    //   效果真正生效之前才询问：展示区里先有目标锦囊，之后才飞入无懈。
    // ★ 单体锦囊：目标即将被结算效果 → 红框（与询问无懈同一时机；回合角色除外）
    let singleMarked = false;
    if (!SGS.Cards.isDelayed(card.type) && singleMode) {
      markSettle(game, target);
      singleMarked = true;
      singleBlocked = await game.askWuXie(wxCtx, target, user);
    }

    // 结算轮数：默认 1 轮，【和衷】把它变成 2 轮 / 3 轮（其余结算完全同款）
    // ★ 单体锦囊：目标在上一轮阵亡后，下一轮不再对他结算
    //   （阵亡角色不再结算任何效果 —— 决斗 / 火攻 / 出其不意 / 借刀 / 拆顺）。
    //   群体锦囊不走这里，各 resolver 内部逐个目标自行检查。
    const SINGLE_TARGET_TRICKS = ['juedou', 'huogong', 'chubuyi',
      'jiedaosharen', 'guohe', 'shunshou'];
    const rounds = 1 + extraRounds;
    for (let round = 0; round < rounds; round++) {
      if (halted(game)) {
        if (singleMarked) markSettle(game, null);
        return false;
      }
      // ★ 阵亡角色不再结算任何效果：第二轮（【和衷】多结算）开始时 ——
      //   · 使用者已阵亡 → 整轮不再结算；
      //   · 单体锦囊的目标已阵亡 → 本轮跳过。
      if (round > 0 && user && typeof user.isDead === 'function' && user.isDead()) {
        log('【' + card.name + '】的使用者已阵亡，不再结算。', 'sys');
        break;
      }
      if (round > 0 && target && typeof target.isDead === 'function' &&
          target.isDead() && SINGLE_TARGET_TRICKS.indexOf(card.type) >= 0) {
        log('【' + card.name + '】的目标 ' + target.name +
          ' 已阵亡，本次不再结算。', 'sys');
        continue;
      }
      if (round > 0 && SGS.log) {
        // 只写「再结算一次」，技能名由角色的 extraTrickResolve 自己记录
        log('【' + card.name + '】再结算一次。', 'sys');
      }
      // ★【和衷】的第二轮：先把上一轮牌面上的 ✓生效 / ✗失效 清掉，
      //   让这一轮从「即将生效 / 即将失效」开始重走一遍完整流程。
      if (round > 0) {
        if (!SGS.Cards.isDelayed(card.type) && game.ui &&
            typeof game.ui.markTrickStatus === 'function') {
          game.ui.markTrickStatus(real.id, null);
        }
        trickState.value = null;
      }
      // ★ 第二轮重新开一份无懈上下文：第一轮已被抵消的目标不能在第二轮
      //   直接沿用「已抵消」，否则等于白送一次无懈。
      const ctx = round === 0
        ? wxCtx : game.createWuXieCtx(card, user, chosen.length);
      // ★ 第二轮的 ctx 也要挂上「展示区那张锦囊牌」的 id / 牌面状态，
      //   否则无懈提示会落到别的牌上（markTrickStatus 只认显式 id）。
      if (ctx !== wxCtx) {
        ctx.showCardId = wxCtx.showCardId;
        ctx.state = trickState;
      }
      let blocked = singleBlocked;
      if (round > 0) {
        blocked = false;
        if (!SGS.Cards.isDelayed(card.type) && singleMode) {
          blocked = await game.askWuXie(ctx, target, user);
        }
      }

      if (!blocked) {
        if (card.type === 'wuzhong') {
          // ③ 无中生有：摸两张牌（走 drawCards 的背面叠放摸牌动画；
          //    摸牌堆空时 Deck 会自动洗回弃牌堆）
          const got = await game.drawCards(user, 2);
          log(user.name + ' 摸了 ' + got.length + ' 张牌。', 'sys');

        } else if (card.type === 'guohe' || card.type === 'shunshou') {
          // ④⑤ 过河拆桥 / 顺手牵羊：弹目标牌区面板，选中的那张才结算。
          //    可来自手牌区、装备区四槽或判定区，取牌时已从对应区域移除。
          //    ★ round > 0（【和衷】多结算的第二轮）：允许在「手牌 / 装备区
          //    都被拆光」时退一步拿判定区的牌 —— 这张牌已经用出去了，
          //    宁可拆一张判定区，也不要让这一轮结算白费。
          const entry = await pickTargetCard(game, user, target, card,
            { allowDelayed: round > 0 });
          // ★ 军争线索池（拆 / 顺细分）：拆/顺判定区的牌 = 替目标解控（正面 help）；
          //   拆/顺手牌或装备区 = 负面 hurt；没有取到牌（结算落空）不记。
          if (entry && typeof game.noteIdentityTell === 'function') {
            game.noteIdentityTell(user, target,
              entry.zone === 'delayed' ? 'help' : 'hurt', 1);
          }
          if (entry && card.type === 'guohe') {
            await game.presentCard(entry.card, target, {
              from: 'hero', dest: 'showcase', note: '过河拆桥弃置'
            });
            game.deck.discard(entry.card);
            // ★ 拆桥的牌是「弃置」：【法箓】按花色给标记
            if (typeof game.noteDiscards === 'function') {
              await game.noteDiscards(target, [entry.card]);
            }
            log(user.name + ' 弃置了 ' + target.name + ' 的【' +
              SGS.Zones.zoneText(entry) + '·' + entry.card.name + '】。', 'sys');
            game.ui.render(game);   // 装备区 / 判定区立即空出来
          } else if (entry) {
            await game.presentCard(entry.card, target, {
              from: 'hero', dest: user.isHuman ? 'hand' : 'ai-hero',              // ★ 获得者显式下发：联机层按座位号判「谁能看正面」
              //   （provide=target / receive=user，其余玩家一律牌背）。
              toPlayer: user,
              // ★ 玩家自己获得牌：一律正面插入手牌区（与摸牌同款 FLIP 动画）；
              //   AI 获得牌仍按来源明暗区分（暗手牌背面朝上，装备/判定区明牌正面）。
              faceDown: user.isHuman ? false : !entry.faceUp,
              onArrive: () => {
                user.hand.push(entry.card);
                game.ui.render(game);
              }
            });
            if (typeof game.noteHandGained === 'function') {
              game.noteHandGained(user);
            }
            log(user.name + ' 获得 ' + target.name + ' 的【' +
              SGS.Zones.zoneText(entry) + '·' + entry.card.name + '】，加入手牌。', 'sys');
          } else {
            // ★ 目标身上已经没有牌可选（多结算 / 拆顺队友判定区为空等）：
            //   这一次计结算直接跳过，不弹面板、不空等。
            log('【' + card.name + '】没有可选的牌，本次结算跳过。', 'warn');
          }

          // ★ 拆掉 / 牵走装备区的牌，也算「失去装备区里的牌」：白银狮子回血
          if (entry && entry.zone === 'equip' && game.onEquipmentLost) {
            await game.onEquipmentLost(target, entry.card);
          }

        } else if (card.type === 'wanjian') {
          // ★ 从使用者下家起逆时针
          await resolveAOE(game, user,
            orderAoeTargets(game, user, chosen, false), 'shan', '万箭齐发', ctx, real, realCards);

        } else if (card.type === 'nanman') {
          await resolveAOE(game, user,
            orderAoeTargets(game, user, chosen, false), 'sha', '南蛮入侵', ctx, real, realCards);

        } else if (card.type === 'taoyuan') {
          // ★ 从使用者本人起逆时针
          await resolveTaoyuan(game, orderAoeTargets(game, user, chosen, true), user, ctx);

        } else if (card.type === 'juedou') {
          await resolveDuel(game, user, target, ctx, real, realCards);

        } else if (card.type === 'huogong') {
          await resolveHuogong(game, user, target, card, ctx, real, realCards);

        } else if (card.type === 'chubuyi') {
          await resolveChubuyi(game, user, target, card, ctx, real);

        } else if (card.type === 'jiedaosharen') {
          await resolveBorrow(game, user, target, chosen[1], card, ctx);

        } else if (card.type === 'wugufengdeng') {
          await resolveWugu(game, user,
            orderAoeTargets(game, user, chosen, true), card, ctx);

        } else if (card.type === 'tiesuolianhuan') {
          await resolveTiesuo(game, user, chosen, card, ctx);
        }
      } else if (SGS.log) {
        log('【' + card.name + '】被【无懈可击】抵消，对 ' + target.name +
          ' 的效果不生效。', 'trick');
      }
      if (round + 1 < rounds) {
        game.ui.render(game);
        await SGS.sleep(220);
      }
    }
    // ★ 单体锦囊效果结算完 → 收起红框
    if (singleMarked) markSettle(game, null);

    // ★ 牌面的 ✓生效 / ✗失效 在无懈链问完时就已经写好（见 askWuXie）；
    //   这里只兜底「群体锦囊每个目标都被抵消」——一次结算都没落地，
    //   牌面到最后才确定写「失效」。延时锦囊在判定阶段由 phaseJudge 那条链写。
    if (!SGS.Cards.isDelayed(card.type) && game.ui &&
        typeof game.ui.markTrickStatus === 'function' &&
        !trickState.value) {
      game.ui.markTrickStatus(real.id, 'fail');
      trickState.value = 'fail';
    }
    game.ui.render(game);
    await SGS.sleep(240);
    // ★ 整张锦囊结算完再放行「手牌数变为 1」的复查：拆顺 / 五谷 / 借刀
    //   这类效果是直接取牌 / 给牌（不走 discardConsumed），目标手牌可能
    //   刚好剩 1 张 —— 和衷同样要插入到这一步之后再往下跑。
    if (typeof game.waitHandBelowXSettled === 'function') {
      await game.waitHandBelowXSettled();
    } else if (typeof game.settleHandBelowX === 'function') {
      await game.settleHandBelowX();
    }
    // ★「使用后」通知（结算完毕）：【点盏】按花色 / 唯一目标触发；
    //   【蹈节】在这里令同族角色获得此牌（非延时锦囊牌此刻已在弃牌堆）。
    //   ★ 被【无懈可击】抵消也算「使用了这张牌」，照常通知。
    if (typeof game.settleUsedCard === 'function') {
      await game.settleUsedCard(user, real, {
        asType: opts.asType || card.type,
        suit: opts.suit || undefined,
        targets: (chosen && chosen.length) ? chosen
          : (mode === 'self' ? [user] : []),
        // ★ 多牌素材（【奇策】）的「此牌」= 全部手牌（【蹈节】获得全部）
        cards: realCards ? realCards.slice() : undefined,
        skillName: opts.skillName || null
      });
    }
    // 展示区保留到回合结束，由 Game.runTurn 统一清空
    return true;
  }

  SGS.Tricks = {
    specs: SPECS,
    isTrick: (type) => !!SPECS[type],
    needsTarget: needsTarget,
    targetsFor: targetsFor,
    canUse: canUse,
    use: use,
    cluePool: {
      hurt: TRICK_TELL_HURT,
      help: TRICK_TELL_HELP,
      zone: TRICK_TELL_ZONE,
      skillSkip: TRICK_TELL_SKILL_SKIP
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
