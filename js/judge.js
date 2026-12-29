/**
 * judge.js
 * 判定系统（纯流程层，不直接操作 DOM；展示交给 ui.js）。
 *
 * ── 标准判定流程 ────────────────────────────────────────────
 *  ① 亮出：翻开牌堆顶 1 张作为判定牌 → 放进**展示区**
 *  ② 结算改判：从**当前回合角色**开始、按逆时针（players 数组顺序）依次
 *     询问**有改判能力**的角色（司马懿【鬼才】、张角【鬼道】等将来注册），
 *     只问一轮：每人各有**一次**改判机会，不会因为别人改过就跳过，也不会
 *     对同一人反复询问（与【无懈可击】可以互相反制的响应链不同）。
 *     改判牌由技能自己打出去，旧牌弃入弃牌堆，新牌同样放进展示区（标「改判牌」）。
 *  ③ 结算判定效果：由调用方的 opts.isEffective(card, color) 决定**技能 / 锦囊
 *     有没有命中**；展示区那张判定牌按同一结果画 ✓生效 / ✗失效
 *     （ui.markJudgeResult(effective)）—— 即「这个技能 / 锦囊有没有命中」。
 *     ★ 有些技能**无论判定花色都有确定效果**（【筹策】：红 = 令一名角色摸牌、
 *     黑 = 弃置一张区域牌；将来同类技能一并照此办理）→ isEffective 直接返回
 *     true，判定牌一律画 ✓生效，具体分支由调用方读返回的 color 自行判定，
 *     别拿 effective 当花色判据。
 *     ★ 原锦囊牌自己的状态（无懈链定案前是「即将生效 / 即将失效」，定案后是
 *     ✓生效 / ✗失效）另由 Tricks.use / Game.phaseJudge 调 ui.markTrickStatus() 显示。
 *  ④ 判定牌弃入弃牌堆（改判时被换掉的旧牌也在第 ② 步即时弃置）。
 *
 * 展示区只是「亮出」的视觉，不影响展示区最多 5 张 / 回合结束清空的规则；
 * 判定牌本身总是进弃牌堆，回合末可能被洗回牌堆，与原版一致。
 *
 * ── 改判接口 ────────────────────────────────────────────────
 *   角色技能：skill.modifyJudge(player, game, judged, card, ctx)，
 *   由玩家 hook('modifyJudge', ...) 调用 —— 询问顺序见第 ② 步：
 *   从当前回合角色起逆时针，每人各一次改判机会（司马懿【鬼才】走这条）。
 *
 *   全局 modifier（装备等将来扩展，当前为空）：
 *   SGS.Judge.modifiers.push({
 *     name: '某装备',
 *     // async，返回新的判定牌对象表示改判；返回 null / false 表示不干预。
 *     // 改判牌由 modifier 自己负责取得（手牌 / 牌堆等）并从原区域移除。
 *     async modify(game, player, card, ctx) { ... }
 *   });
 *   ctx = { reason, player, card, color, result, overridden }。多个 modifier 按注册顺序
 *   依次结算，后注册的能看到前面改判后的结果 —— 与原版「改判可连环」一致。
 *
 * ── 只改「判定结果」的改判（【真仪·紫微】） ─────────────────
 *   ★ 有些技能不换牌、只改**结果**：判定牌还是牌堆顶亮出的那一张
 *   （真实花色点数不变、照常进弃牌堆 / 照常被【洛神】拿走），只是「生效 / 失效」
 *   （以及需要时读到的花色点数）按指定值结算。
 *   skill.modifyJudge() 返回 { judgeOverride: { suit, rank } } 即可：
 *     · Judge.run 不弃牌、不换牌，只记下 override；
 *     · 之后要用「结果」的场合（isEffective / 返回的 color）都按 override 走，
 *       交给 isEffective 的牌是**套了结果覆盖值的副本**（原牌对象不变）；
 *     · 后面有人再改判换牌（【鬼才】）→ override 自动作废（新牌有自己的结果）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const log = (msg, cls) => { if (SGS.log) SGS.log(msg, cls); };

  /** 判定牌是否红色：优先读牌实例 color，缺省按花色补（手工构造的测试牌也能用） */
  function isRed(card) {
    if (!card) return false;
    if (card.color) return card.color === 'red';
    return card.suit === '\u2665' || card.suit === '\u2666';   // ♥ ♦
  }

  function colorOf(card) { return isRed(card) ? 'red' : 'black'; }
  function colorName(card) { return isRed(card) ? '红色' : '黑色'; }

  /** 花色 → 颜色（判定结果覆盖用，字符串可能来自 UI / 测试桩） */
  function colorOfSuit(suit) {
    return (suit === '\u2665' || suit === '\u2666') ? 'red' : 'black';   // ♥ ♦
  }

  /**
   * ★ 把「判定结果」套到判定牌上，得到一份**副本**（原牌对象一字不改）：
   *   isEffective / 花色点数判断读这份副本，牌的归属与去向仍由原牌决定。
   */
  function resultView(card, override) {
    if (!override || !card) return card;
    return Object.assign({}, card, {
      suit: override.suit,
      rank: override.rank,
      color: override.color
    });
  }

  /** 当前「判定结果」：有覆盖用覆盖，否则就是这张牌自己 */
  function resultOf(card, override) {
    if (override) {
      return { suit: override.suit, rank: override.rank, color: override.color };
    }
    return card
      ? { suit: card.suit, rank: card.rank, color: colorOf(card) }
      : { suit: '', rank: '', color: 'black' };
  }

  /** 登记改判技能（预留） */
  const modifiers = [];
  function addModifier(m) {
    if (m && typeof m.modify === 'function') modifiers.push(m);
    return m;
  }

  /** 这名角色有没有改判能力（角色技能里带 modifyJudge） */
  function canModifyJudge(p) {
    if (!p) return false;
    const sk = p.skill || (p.char && p.char.skill) || null;
    return !!(sk && typeof sk.modifyJudge === 'function');
  }

  /**
   * ★ 这一轮判定发生在谁的回合里（改判询问的起点，也是「按逆时针」的基准）。
   *   · 正常对局读 game.actor（run() 里维护的当前回合角色）；
   *   · 测试桩 / 早期调用只有 game.current 下标时退回 players[current]；
   *   · 都拿不到就用判定牌拥有者兜底。
   */
  function currentActor(game, fallback) {
    if (!game) return fallback || null;
    if (game.actor) return game.actor;
    const list = game.players || [];
    const i = typeof game.current === 'number' ? game.current : -1;
    return list[i] || fallback || null;
  }

  /**
   * ★ 改判的询问顺序：从**当前回合角色**开始，按 players 数组
   *   （即逆时针座次）绕一圈回到他前一位 —— 每人正好轮到一次。
   *   起点不在 players 里（测试桩 / 已离场）时退回原数组顺序。
   */
  function judgeOrder(game, start) {
    const list = (game && game.players || []).slice();
    const i = start ? list.indexOf(start) : -1;
    if (i <= 0) return list;
    return list.slice(i).concat(list.slice(0, i));
  }

  /** 判定牌是否已在弃牌堆里（【鬼才】/【鬼道】的改判牌先由技能弃置） */
  function inDiscard(game, card) {
    const pile = game && game.deck && game.deck.discardPile;
    return !!(card && Array.isArray(pile) &&
      pile.some((c) => c === card || (c && card.id != null && String(c.id) === String(card.id))));
  }

  /** 把旧判定牌弃入弃牌堆；已在弃牌堆（上一轮改判打出的牌）则不重复入堆 */
  function discardOld(game, card) {
    if (!card) return;
    if (inDiscard(game, card)) return;
    game.deck.discard(card);
  }

  /**
   * ★【鬼道】这类「替换后**获得**原判定牌」的改判：把被换掉的旧判定牌
   *   从弃牌堆（若是前一手的改判牌）/ 展示区移出，放进 toPlayer 手牌。
   */
  async function giveOldJudgeCard(game, toPlayer, oldCard, ui) {
    if (!toPlayer || !oldCard) return;
    if (game.aborted) { discardOld(game, oldCard); return; }
    const pile = game.deck && game.deck.discardPile;
    if (Array.isArray(pile)) {
      const i = pile.indexOf(oldCard);
      if (i >= 0) pile.splice(i, 1);
    }
    const commit = () => {
      if ((toPlayer.hand || []).indexOf(oldCard) < 0) toPlayer.hand.push(oldCard);
      if (ui && typeof ui.render === 'function') ui.render(game);
    };
    try {
      if (typeof game.presentCard === 'function') {
        await game.presentCard(oldCard, toPlayer, {
          dest: toPlayer.isHuman ? 'hand' : 'ai-hero',
          toPlayer: toPlayer, faceDown: false,
          onArrive: commit
        });
        commit();
      } else {
        commit();
      }
    } catch (e) { commit(); }
    if (typeof game.noteHandGained === 'function') game.noteHandGained(toPlayer);
    log(toPlayer.name + ' 获得被替换的判定牌【' +
      ((oldCard.rank || '') + (oldCard.suit || '') +
        (oldCard.name ? ' ' + oldCard.name : '')) + '】。', 'sys');
  }

  /**
   * 执行一次判定。
   * @param {object} game   Game 实例（提供 deck / ui / players）
   * @param {object} player 判定所属角色（改判时供 modifier 使用）
   * @param {object} opts
   *   reason      判定原因（写日志，如 '八卦阵'）
   *   isEffective (card, color) => bool，缺省 = 判定结果为红色。
   *     ★ 它回答的是「**技能 / 锦囊有没有命中**」（乐不思蜀：非♥ 才跳过出牌），
   *     也直接决定展示区判定牌画 ✓生效 还是 ✗失效。
   *     ★ 判定花色只影响分支、不影响「有没有效果」的技能（如【筹策】）
   *     一律传 () => true：判定牌画 ✓生效，分支读返回的 color。
   *   needColor   'red' | 'black'，仅用于日志文案
   *   keepCard    true = 判定牌不弃置，交给调用方处置（【洛神】：获得判定牌）
   * @returns {Promise<object|null>} {card, color, effective, modified, reason}
   *          牌堆与弃牌堆全空时返回 null（无法判定）
   */
  async function run(game, player, opts) {
    opts = opts || {};
    const reason = opts.reason || '判定';
    const ui = game && game.ui;
    const sleep = SGS.sleep || (() => Promise.resolve());

    // ① 亮出判定牌
    const drawn = game.deck.draw(1);
    if (!drawn.length) {
      log('牌堆与弃牌堆都已空，无法进行【' + reason + '】判定。', 'warn');
      return null;
    }
    let card = drawn[0];
    let modified = false;
    // ★【真仪·紫微】：只改**判定结果**的覆盖值 {suit, rank, color}。
    //   牌本身（card.suit / card.rank / 去向）完全不变，见文件头说明。
    let override = null;
    const allShown = [card];

    log(player.name + ' 进行【' + reason + '】判定，亮出判定牌【' +
      (card.rank || '') + (card.suit || '') + ' ' + (card.name || '') + '】。', 'sys');
    // ★ 新一次判定：展示区里上一轮残留的「结果」角标先清掉（紫微只改结果）
    if (ui && typeof ui.markJudgeOverride === 'function') ui.markJudgeOverride(null);
    if (ui && typeof ui.showJudgeCard === 'function') {
      await ui.showJudgeCard(card, '判定结果');
      await sleep(280);
    }

    // ② 结算改判
    //   a) ★ 角色技能钩子（【鬼才】）：从**当前回合角色**开始按逆时针
    //      （players 数组顺序）依次询问**有改判能力**的角色，只问一轮：
    //      ★ 每人各有一次改判机会 —— 别人改过不影响后面的人再改，
    //      但同一个人不会被反复询问（与【无懈可击】可互相反制的链不同）。
    //      后问的角色看到的是前面改判后的判定牌。
    //   b) 全局 modifier（装备等预留接口，见文件头）。
    const start = currentActor(game, player);
    for (const p of judgeOrder(game, start)) {
      if (!p || p.dead) continue;
      if (!canModifyJudge(p)) continue;
      const view0 = resultView(card, override);
      // ★ 判据：默认看「当前结果」（已算上别人的结果覆盖）；传牌则按那张牌算
      const effOf = (c) => {
        const v = c || view0;
        const col = colorOf(v);
        return typeof opts.isEffective === 'function'
          ? !!opts.isEffective(v, col)
          : col === (opts.needColor || 'red');
      };
      const ctx = {
        reason: reason, judged: player, player: p,
        card: card, color: colorOf(card),
        // ★ 当前「判定结果」—— 已被【紫微】改过时读这个，而不是 card
        result: resultOf(card, override),
        overridden: !!override,
        // ★ 当前是否「生效」（含别人的改判结果）+ 现成判据：
        //   改判 AI 如果只看 card.suit，会看不见别人刚改的结果，
        //   「别人改得不合自己的利益」时就不会再改 —— 一律用这两个字段。
        current: effOf(view0),
        effOf: effOf,
        // ★ 命中判据（由调用方给出，如乐不思蜀 = 非♥）。
        //   改判 AI 要据此判断「改完之后技能 / 锦囊是命中还是不中」，必须透传。
        isEffective: (typeof opts.isEffective === 'function') ? opts.isEffective : null
      };
      const rawReplacement = await p.hook('modifyJudge', game, player, card, ctx);
      // ★ 兼容两种返回：直接返回新判定牌；或 `{ card: 新判定牌, takeOld: 角色 }`
      //   表示「被替换下来的旧判定牌交给该角色」（【鬼道】：旧判定牌进张角手牌）。
      let replacement = rawReplacement;
      let takeOld = null;
      if (rawReplacement && rawReplacement.card && !rawReplacement.type &&
          !rawReplacement.judgeOverride) {
        replacement = rawReplacement.card;
        takeOld = rawReplacement.takeOld || null;
      }
      if (!replacement || replacement === card) continue;
      // ★ 只改结果不改牌（【真仪·紫微】）：牌不动、不弃置，只换结果覆盖值
      if (replacement.judgeOverride) {
        const ov = replacement.judgeOverride;
        override = {
          suit: ov.suit,
          rank: String(ov.rank),
          color: ov.color || colorOfSuit(ov.suit)
        };
        modified = true;
        log(p.name + ' 将【' + reason + '】的判定结果改为【' +
          override.suit + override.rank + '】（判定牌本身不变）。', 'sys');
        if (ui && typeof ui.markJudgeOverride === 'function') {
          ui.markJudgeOverride(override);
          await sleep(240);
        }
        continue;
      }
      // 被改掉的旧判定牌：默认弃置；【鬼道】takeOld 则移交给该角色手牌
      if (takeOld) await giveOldJudgeCard(game, takeOld, card, ui);
      else discardOld(game, card);
      card = replacement;
      modified = true;
      // 换了一张牌 → 之前那张牌上的结果覆盖作废（新牌有自己的判定结果）
      override = null;
      if (ui && typeof ui.markJudgeOverride === 'function') ui.markJudgeOverride(null);
      allShown.push(card);
      log(p.name + ' 将判定牌改为【' +
        (card.rank || '') + (card.suit || '') + ' ' + (card.name || '') + '】。', 'sys');
      if (ui && typeof ui.showJudgeCard === 'function') {
        await ui.showJudgeCard(card, '改判牌');
        await sleep(280);
      }
    }

    for (const m of modifiers) {
      const viewM = resultView(card, override);
      const effM = (c) => {
        const v = c || viewM;
        const col = colorOf(v);
        return typeof opts.isEffective === 'function'
          ? !!opts.isEffective(v, col)
          : col === (opts.needColor || 'red');
      };
      const ctx = {
        reason: reason, player: player, card: card, color: colorOf(card),
        result: resultOf(card, override), overridden: !!override,
        current: effM(viewM), effOf: effM
      };
      const replacement = await m.modify(game, player, card, ctx);
      if (!replacement || replacement === card) continue;
      if (replacement.judgeOverride) {
        const ov = replacement.judgeOverride;
        override = {
          suit: ov.suit,
          rank: String(ov.rank),
          color: ov.color || colorOfSuit(ov.suit)
        };
        modified = true;
        log((m.name || '改判') + '将【' + reason + '】的判定结果改为【' +
          override.suit + override.rank + '】（判定牌本身不变）。', 'sys');
        if (ui && typeof ui.markJudgeOverride === 'function') {
          ui.markJudgeOverride(override);
          await sleep(240);
        }
        continue;
      }
      discardOld(game, card);                   // 被改掉的旧判定牌立即弃置
      card = replacement;
      modified = true;
      override = null;
      if (ui && typeof ui.markJudgeOverride === 'function') ui.markJudgeOverride(null);
      allShown.push(card);
      log((m.name || '改判') + '将判定牌改为【' +
        (card.rank || '') + (card.suit || '') + ' ' + (card.name || '') + '】。', 'sys');
      if (ui && typeof ui.showJudgeCard === 'function') {
        await ui.showJudgeCard(card, '改判牌');
        await sleep(280);
      }
    }

    // ③ 结算判定效果 + 展示区标记动画
    //   ★ 只改结果不改牌时：isEffective 读的是「套了结果覆盖值的副本」，
    //     原牌（真实花色点数 / 归属）不受影响。
    const view = resultView(card, override);
    const color = override ? override.color : colorOf(card);
    const effective = typeof opts.isEffective === 'function'
      ? !!opts.isEffective(view, color)
      : color === (opts.needColor || 'red');
    if (override) {
      log('【' + reason + '】判定牌为【' + (card.rank || '') + (card.suit || '') +
        ' ' + (card.name || '') + '】，判定结果被改为' + colorName(view) + '【' +
        override.suit + override.rank + '】。', 'sys');
    }
    // ★ 展示区那张判定牌的 ✓生效 / ✗失效 = **这个技能 / 锦囊有没有命中**
    //   （乐不思蜀判出红桃 → 判定牌画「失效」，因为没有跳过出牌）。
    log('【' + reason + '】判定结果为' + colorName(view) + '，' +
      (effective ? '生效' : '失效') + '。', effective ? 'heal' : 'warn');
    if (ui && typeof ui.markJudgeResult === 'function') {
      await ui.markJudgeResult(effective);
      await sleep(360);
    }

    // ④ 最终判定牌弃入弃牌堆（改判换下的旧牌已在第 ② 步弃置）
    //   ★ opts.keepCard：判定牌交给调用方处置（【洛神】获得判定牌就是这么用的），
    //   这里不弃置，调用方负责「获得并入手牌」或「自己弃置」。
    // ☆「你的判定牌生效后，你可以获得此牌」（【天妒】）：钩子自己把牌放进
    //   judged 的手牌并返回 true，这里就不再弃置 —— 时机在「判定牌生效」之后、
    //   弃置之前，改判后的最终判定牌同样能拿。
    let takenByJudge = false;
    if (!opts.keepCard && !card.virtual && typeof player.hook === 'function') {
      takenByJudge = !!(await player.hook('onJudgeCard', game, card, {
        reason: reason, effective: effective, color: color
      }));
    }
    // ★「其他角色的黑色判定牌生效后」（【曹丕·颂威】）：生效后向其他存活
    //   角色广播 onOtherJudgeCard；与 keepCard 无关（【洛神】等保留判定牌的
    //   判定同样触发）。势力 / 黑色 / 主公技等条件由技能自己判断。
    if (!card.virtual && !game.over && !game.aborted &&
        Array.isArray(game.players)) {
      const jctx = { reason: reason, effective: effective, color: color };
      // ★ 同一时机多名角色（曹丕【颂威】等）：从当前回合角色起按逆时针依次结算
      //   （与改判询问同一条口径；game 没有 turnOrderFrom 的测试桩退回原数组顺序）
      const start = currentActor(game, player);
      const qOrder = (game && typeof game.turnOrderFrom === 'function')
        ? game.turnOrderFrom(start, true)
        : game.players;
      for (const q of qOrder) {
        if (!q || q === player || q.dead) continue;
        if (!q.skill || typeof q.skill.onOtherJudgeCard !== 'function') continue;
        try { await q.hook('onOtherJudgeCard', game, player, card, jctx); }
        catch (e) { /* 忽略 */ }
      }
    }
    // ★ card.virtual：技能凭空造出的判定结果（历史实现的兼容分支）——
    //   没有实体牌，绝不能塞进弃牌堆（否则牌堆里会多出一张假牌）。
    // ★ 改判牌（鬼才 / 鬼道）在判定位阶已由技能弃置进弃牌堆，不要重复入堆
    //   （否则洗牌时同一张牌对象会被摸到两次）。
    if (!opts.keepCard && !takenByJudge && !card.virtual) discardOld(game, card);
    if (ui && typeof ui.render === 'function') ui.render(game);

    return {
      card: card,
      color: color,
      // ★ effective = 技能 / 锦囊有没有**命中**（判定牌上的 ✓/✗ 也按它画）
      effective: effective,
      modified: modified,
      reason: reason,
      shown: allShown,
      // ★ 判定「结果」（紫微改过就是改后的值）；card 永远是那张真实的牌
      result: resultOf(card, override),
      overridden: !!override,
      // ★ 这张判定牌是否被 judged 拿走（【天妒】）
      taken: takenByJudge
    };
  }

  SGS.Judge = {
    modifiers: modifiers,
    addModifier: addModifier,
    canModifyJudge: canModifyJudge,
    currentActor: currentActor,
    judgeOrder: judgeOrder,
    isRed: isRed,
    colorOf: colorOf,
    colorOfSuit: colorOfSuit,
    colorName: colorName,
    resultView: resultView,
    resultOf: resultOf,
    run: run
  };
})(typeof window !== 'undefined' ? window : globalThis);
