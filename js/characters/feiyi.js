/**
 * characters/feiyi.js
 * 【蜀】费祎 —— 体力 3，男，称号「中才之相」，双技能「晏如 / 和衷」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *   晏如（出牌阶段各限一次的主动技）
 *     · 手牌数为**奇数** → 摸三张牌，然后弃置至少半数手牌；
 *     · 手牌数为**偶数** → 弃置至少半数手牌，然后摸三张牌。
 *     · 「各限一次」= 两个分支各一次，状态记在 player.yanruOddUsed /
 *       player.yanruEvenUsed（resetTurn 清零）；任一时刻只会有一个分支适用，
 *       所以右下只显示一个【晏如】按钮，按当前手牌数的奇偶自动走对应分支。
 *     · ★ 0 手牌不能发动：0 是偶数，但「弃置至少半数手牌」= 弃 0 张，
 *       凑不出至少一张可弃的牌 → 根本付不出弃牌的代价（不是 0 不算偶数）。
 *     · 「至少半数」按**向上取整**：n 张手牌至少要弃 ceil(n / 2) 张
 *       （5 张 → 至少 3 张，弃 2 张不足「半数」）。弃多弃少由自己决定。
 *     · ★ AI（`aiAfterCards`）：走 ai.playPhase 第 11 步（牌用到无可用后的专属节点），
 *       具体是否发动、弃几张/弃哪张由本文件末尾的专属决策层 `SGS.FeiYiAI`
 *       评估（好牌不硬洗、奇数分支可弃到 1 张或 2 张衔接和衷——2 张流留高价值锦囊+底牌，打出锦囊时触发和衷让本张双结算）；`FeiYiAI.S.enabled = false`
 *       时回退旧占位口径（恒发动、通用 pickDiscards 弃最少 lo 张、和衷恒 high）。
 *   和衷（每回合「大于」「小于」各限一次，手牌数变为 1 后触发）
 *     · 展示这张手牌（展示不离手，keepInHand）→ 摸一张牌 → **选择一项**：
 *       本回合下次使用的**点数大于**这张牌点数的锦囊牌多结算一次，或
 *       **点数小于**它的锦囊牌多结算一次。
 *     · 两个方向各自记住自己的参照点数（X / Y 可以不同）；各限一次。
 *     · 一张锦囊如果同时满足「大于 X」和「小于 Y」→ 一次消耗两条，
 *       合计结算 3 次（Tricks.use 读 extraTrickResolve 的额外轮数 0~2）。
 *     · 点数相同 = 两个方向都不满足，且不消耗任何一次机会（留给之后的锦囊）。
 *     · ★ 询问时机在**这张牌结算之前**：手牌离手（用牌 / 弃牌 / 交给别人…）
 *       降到 1 张后立刻问，问完和衷才开始结算这张锦囊 —— 也就是说手里
 *       两张牌、使用一张锦囊时，若是这张锦囊自己满足「大于 / 小于」，
 *       它同样吃到多结算一次（Tricks.use 在结算前 await 延后队列）。
 *     · ★「每回合」按**游戏回合**算，不限制在自己回合：别人的回合里手牌
 *       变为 1 同样可以发动（Player.resetTurnScoped 每回合对所有人清零）。
 *     · 触发点走 SGS.onHandRemoved（Player.removeCard 统一收口），与
 *       【伤逝】共用同一条「延后结算」队列（见 Game.queueHandBelowX），
 *       避免摸牌动画插进调用方还没走完的流程里。
 *     · 「多结算一次」的判定与记账在 extraTrickResolve 钩子里完成，
 *       Tricks.use() 只负责按返回值多跑若干轮效果结算（每轮的无懈
 *       重新开一份上下文，前一轮被抵消的目标不会在下一轮白拿一次）。
 *
 * 立绘 assets/characters/SHU-FeiYi.webp（素材已存在）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** 手牌张数 */
  function handCount(player) {
    return (player && player.hand ? player.hand : []).length;
  }

  /** 「至少半数」：向上取整（5 张 → 3 张） */
  function halfAtLeast(n) {
    return Math.ceil((n || 0) / 2);
  }

  /** 点选指定 id 的手牌（晏如的弃牌支付） */
  async function discardHandIds(game, player, ids, note) {
    const picked = [];
    (ids || []).forEach((id) => {
      const card = (player.hand || []).find((c) => c && c.id === id);
      if (card && picked.indexOf(card) < 0) picked.push(card);
    });
    // ★ 与弃牌阶段完全同一条批量动画：presentCards → flyCards
    //   （玩家多张同时起飞 / 同时落地；其他角色部分重叠飞向展示区），
    //   不再一张张串行 presentCard。
    if (picked.length) {
      await game.presentCards(picked, player, {
        dest: 'showcase', note: note || '弃置',
        from: player.isHuman ? undefined : 'hero'
      });
    }
    for (const card of picked) {
      await game.discardConsumed(player, card, { discard: true });
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return picked.length;
  }

  /**
   * 选出要弃置的手牌 id：真人自己点（可选 min ~ max 张）；AI 默认走专属
   * SGS.FeiYiAI.pickYanruDiscards（自己决定弃几张、弃哪张，可配合和衷弃到 1 张），
   * 模块未启用时回退通用 ai.pickDiscards 固定弃最少张数。
   * @param {boolean} [oddHint] 本次是否「奇数分支」（true = 先摸 3 再弃，此刻手牌为摸后）
   * @returns {Promise<string[]>}
   */
  async function chooseDiscards(game, player, min, max, oddHint) {
    const hand = (player.hand || []).slice();
    if (!hand.length) return [];
    const lo = Math.max(1, Math.min(min, hand.length));
    const hi = Math.max(lo, Math.min(max == null ? hand.length : max, hand.length));
    // AI / 无 UI 桩：专属规划器优先，回退先扔最没用的 lo 张
    if (!SGS.isDecider(player) || !game.ui ||
        typeof game.ui.waitPick !== 'function') {
      let ids = null;
      if (SGS.FeiYiAI && typeof SGS.FeiYiAI.useYanruDiscard === 'function' &&
          SGS.FeiYiAI.useYanruDiscard() &&
          typeof SGS.FeiYiAI.pickYanruDiscards === 'function') {
        try {
          ids = SGS.FeiYiAI.pickYanruDiscards(game, player, lo, hi, !!oddHint);
        } catch (e) { ids = null; }
      }
      if (!Array.isArray(ids) || !ids.length) {
        ids = (game.ai && typeof game.ai.pickDiscards === 'function')
          ? game.ai.pickDiscards(player, lo) : [];
      }
      const out = [];
      (Array.isArray(ids) ? ids : []).forEach((id) => {
        if (out.length >= hi) return;
        if (!hand.some((c) => c.id === id) || out.indexOf(id) >= 0) return;
        out.push(id);
      });
      while (out.length < lo) {
        const spare = hand.find((c) => out.indexOf(c.id) < 0);
        if (!spare) break;
        out.push(spare.id);
      }
      return out.slice(0, Math.max(lo, Math.min(out.length, hi)));
    }
    const res = await game.ui.waitPick(player, game, {
      need: lo,
      minPick: lo,
      maxPick: hi,
      confirmLabel: '弃置',
      hint: '【晏如】：请点选手牌弃置（至少 ' + lo + ' 张，最多 ' + hi + ' 张），' +
        '再点下方操作区的【弃置】确认。'
    });
    let ids = Array.isArray(res) ? res.slice() : (res ? [res] : []);
    ids = ids.filter((id) => hand.some((c) => c.id === id));
    // 兜底（面板被收掉 / 点了取消）：按最少的张数自动补齐，不卡死流程
    if (ids.length < lo) {
      hand.forEach((c) => {
        if (ids.length >= lo) return;
        if (ids.indexOf(c.id) < 0) ids.push(c.id);
      });
    }
    return ids.slice(0, Math.max(lo, Math.min(ids.length, hi)));
  }

  const data = {
    id: 'feiyi',
    name: '费祎',
    displayName: '费祎',
    introName: '费祎',
    title: '中才之相',
    faction: '蜀',
    image: 'FeiYi.webp',   // → SHU-FeiYi.webp（core.js 自动补势力前缀）
    maxHp: 3,
    avatar: '费',
    gender: 'male'
  };

  const skill = {
    name: '晏如',
    titles: '晏如 · 和衷',
    desc: '晏如：出牌阶段各限一次，若你的手牌数为：奇数，你可以摸三张牌并弃置至少半数手牌；' +
          '偶数，你可以弃置至少半数手牌并摸三张牌。｜' +
          '和衷：每回合各限一次，当你的手牌数变为1后，' +
          '你可以展示之并摸一张牌，然后令你本回合下次使用点数大于/小于此牌点数的锦囊牌各多结算一次。',
    active: true,

    /* ── 晏如：出牌阶段各限一次 ─────────────────────────────── */

    actions: [
      {
        name: '晏如',
        scenes: ['play'],
        once: false,       // 「出牌阶段各限一次」由 yanruOddUsed / yanruEvenUsed 管
        announce: false,   // 真正走完分支后再播（点按钮就播会白响一次）
        // ★ AI 时机：牌用到无可用时才发动，发动后再打一轮牌，然后问第二次
        //   （ai.playPhase 第 11 步）。两个分支的奇偶在发动后通常就互换了，
        //   所以「先用牌 → 晏如 → 再用牌 → 晏如」正好各吃一次。
        aiAfterCards: true,
        /**
         * 是否可发动：按当前手牌数的奇偶走对应分支，且该分支本阶段还没用过。
         * ★ 0 张手牌一律不可发动：偶数是成立的，但「弃置至少半数手牌」
         *   至少要弃 1 张，0 张时根本凑不出可弃的牌。
         */
        usable(player) {
          if (!player) return false;
          const n = handCount(player);
          if (!n) return false;
          return (n % 2 === 1) ? !player.yanruOddUsed : !player.yanruEvenUsed;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '晏如', scene, game)) return null;
          if (!handCount(player)) return null;
          if (SGS.FeiYiAI && typeof SGS.FeiYiAI.useYanruChoice === 'function' &&
              SGS.FeiYiAI.useYanruChoice() &&
              typeof SGS.FeiYiAI.yanruChoice === 'function') {
            return SGS.FeiYiAI.yanruChoice(game, player, scene) ? '晏如' : null;
          }
          return '晏如';
        },
        async run(game, player) {
          const n = handCount(player);
          const odd = n % 2 === 1;
          if (!n) {
            if (SGS.log) SGS.log(player.name + ' 没有手牌，无法发动【晏如】。', 'warn');
            return false;
          }
          if (odd && player.yanruOddUsed) return false;
          if (!odd && player.yanruEvenUsed) return false;

          if (odd) player.yanruOddUsed = true;
          else player.yanruEvenUsed = true;
          if (SGS.FeiYiAI && typeof SGS.FeiYiAI.noteYanruUsed === 'function') {
            SGS.FeiYiAI.noteYanruUsed(game, player);
          }
          if (typeof game.announceSkill === 'function') {
            game.announceSkill(player, '晏如');
          }

          if (odd) {
            // ① 奇数：先摸三张，再弃置（摸完后）至少半数
            if (SGS.log) {
              SGS.log(player.name + ' 发动【晏如】（手牌 ' + n + ' 张，奇数）：摸三张牌，' +
                '然后弃置至少半数手牌。', 'sys');
            }
            await game.drawCards(player, 3);
            const after = handCount(player);
            const min = halfAtLeast(after);
            const ids = await chooseDiscards(game, player, min, after, true);
            const done = await discardHandIds(game, player, ids, '晏如弃置');
            if (SGS.log) {
              SGS.log('【晏如】：' + player.name + ' 弃置 ' + done +
                ' 张手牌，剩余 ' + handCount(player) + ' 张。', 'sys');
            }
          } else {
            // ② 偶数：先弃置至少半数（= 一半），再摸三张
            const min = halfAtLeast(n);
            if (SGS.log) {
              SGS.log(player.name + ' 发动【晏如】（手牌 ' + n + ' 张，偶数）：弃置至少半数手牌，' +
                '然后摸三张牌。', 'sys');
            }
            const ids = await chooseDiscards(game, player, min, n, false);
            const done = await discardHandIds(game, player, ids, '晏如弃置');
            if (SGS.log) {
              SGS.log('【晏如】：' + player.name + ' 弃置 ' + done + ' 张手牌。', 'sys');
            }
            await game.drawCards(player, 3);
          }
          if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
          await SGS.sleep(200);
          return true;
        }
      }
    ],

    /* ── 和衷：手牌数变为 1 后 ──────────────────────────────── */

    /**
     * 触发点：Game 的手牌离手队列（与【伤逝】同一条延后结算链）在
     * 「手牌数恰好为 1」时调用。参数顺序：经 player.hook() 分发，
     * 第一个参数恒为玩家本人。
     *
     * ★ 新版机制（用户口径）：每回合「大于」「小于」两个方向**各限一次**。
     *   每次发动：展示这张手牌（展示不离手）+ 摸一张牌，然后**选择一项**：
     *   「本回合下次使用点数大于此牌点数的锦囊牌多结算一次」或
     *   「点数小于此牌点数的锦囊牌多结算一次」。
     *   两次展示各自记住自己的参照点数（X / Y），一张锦囊如果同时满足
     *   两条 → 一次消耗两条，合计结算 3 次（见 extraTrickResolve）。
     */
    async onHandOne(player, game) {
      if (!player || player.dead || !game || game.over) return;
      if (handCount(player) !== 1) return;      // 队列是延后结算的，需要复核
      const highAvail = !player.hezhongHighUsed;
      const lowAvail = !player.hezhongLowUsed;
      if (!highAvail && !lowAvail) return;      // 两个方向都已选过
      // 「你可以」：先问真人是否发动。AI / 无界面一律按发动处理。
      // ★ 界面上正开着别的询问（例如别的技能面板 / 选牌）时**不能抢 pending**：
      //   抢了会把对方的 Promise 永远悬着，延后队列就此卡住，之后所有
      //   选牌 / 弃牌都停在「等待中」—— 斗地主【飞扬】踩过这个坑。
      //   这里改成「等对方问完再问」：界面空闲下来再弹和衷面板。
      //   （等待期间本方法的 Promise 仍挂在延后队列上，下一处要开面板的
      //   流程会先 await handBelowXSettled()，不会插队。）
      if (SGS.isDecider(player)) {
        for (let i = 0; i < 20 && game.ui && game.ui.pending; i++) {
          await SGS.sleep(300);
          if (!player || player.dead || game.over) return;
        }
        if (handCount(player) !== 1) return;    // 等面板的这段时间手牌又变了
        if (game.ui && game.ui.pending) return; // 一直忙着：这一次不发动（绝不静默代替玩家决定）
      }
      const card = (player.hand || [])[0];
      if (!card) return;
      const point = SGS.Cards.pointOf(card);
      if (!point) return;                       // 虚拟牌 / 无点数：不发动

      // 选择方向：两个方向都还没选 → 二选一（可取消）；只剩一个 → 是否发动
      let dir = null;
      if (highAvail && lowAvail) {
        if (SGS.isDecider(player)) {
          dir = await game.askChoice(player, {
            name: '和衷', context: 'hezhong',
            desc: '【和衷】：请选择这一项（展示此牌并摸一张）：' +
              '本回合下次使用点数大于 / 小于此牌点数的锦囊牌多结算一次。' +
              '「大于」「小于」每回合各限一次。',
            choices: [
              { label: '本回合点数大于此牌的锦囊多结算一次', value: 'high' },
              { label: '本回合点数小于此牌的锦囊多结算一次', value: 'low' }
            ],
            cancelLabel: '不发动',
            // ★ 本面板由「手牌数延后队列」内部弹出：waitChoice 不能再走
            //   settleBeforeAsk 等这条队列（等自己 = 死锁 2.4s → 面板延迟
            //   弹出且被外层面板覆盖）。与【伤逝】waitOptional 不调
            //   settleBeforeAsk 是同一条纪律。
            // ★ handBelowX：也是「队列内部自己的询问」—— Game 的全局闸门
            //   （waitHandBelowXSettled）对带这个标记的询问直通，不会等自己；
            //   其他角色 / 其他询问在和衷结算期间一律等候（见 game.js 闸门注释）。
            noSettle: true,
            handBelowX: true
          });
        } else if (SGS.FeiYiAI && typeof SGS.FeiYiAI.hezhongChoice === 'function' &&
                   SGS.FeiYiAI.useHezhongDir()) {
          dir = SGS.FeiYiAI.hezhongChoice(game, player, card, highAvail, lowAvail);
        } else {
          dir = 'high';
        }
      } else {
        dir = highAvail ? 'high' : 'low';
        if (SGS.isDecider(player)) {
          const yes = await game.askOptional(player, {
            name: '和衷', context: 'hezhong',
            // ★ handBelowX：队列内部自己的询问，Game 闸门直通（否则等自己死锁）
            handBelowX: true,
            desc: '【和衷】：你的手牌数为 1，是否展示此牌并摸一张牌？' +
              '（本回合只能选「点数' + (dir === 'high' ? '大于' : '小于') +
              '此牌点数」这一项了。）',
            yes: '发动', no: '不发动'
          });
              if (!yes) {
            if (SGS.log) SGS.log(player.name + ' 放弃发动【和衷】。', 'sys');
            return;
          }
        } else if (SGS.FeiYiAI && typeof SGS.FeiYiAI.hezhongChoice === 'function' &&
                   SGS.FeiYiAI.useHezhongDir()) {
          dir = SGS.FeiYiAI.hezhongChoice(game, player, card, highAvail, lowAvail);
        }
      }
      if (dir !== 'high' && dir !== 'low') {
        if (SGS.log) SGS.log(player.name + ' 放弃发动【和衷】。', 'sys');
        return;
      }
      if (dir === 'high') player.hezhongHighUsed = true;
      else player.hezhongLowUsed = true;
      if (SGS.FeiYiAI && typeof SGS.FeiYiAI.noteHezhongUsed === 'function' &&
          !SGS.isDecider(player)) {
        SGS.FeiYiAI.noteHezhongUsed(game, player, dir);
      }
      if (typeof game.announceSkill === 'function') {
        game.announceSkill(player, '和衷');
      }
      // 展示此牌（飞入展示区，牌仍留在手里）
      // ★ keepInHand：这是「展示」不是「离手」—— 飞牌只做替身（隐藏真牌、
      //   落地恢复），不能走 predictHandDeparture 把这张牌从手牌区摘掉，
      //   否则它会一直消失到点击手牌 / 1.6s 兜底超时才回来。
      await game.presentCard(card, player, {
        dest: 'showcase', note: '和衷展示', keepInHand: true
      });
      // ★ 加成的参照点数 = 展示牌的**点数**（A=1 … K=13），不是牌名；
      //   两个方向各自记住自己的参照点数（X / Y 可以不同）。
      if (dir === 'high') player.hezhongHighRank = point;
      else player.hezhongLowRank = point;
      if (SGS.log) {
        SGS.log(player.name + ' 发动【和衷】，展示手牌【' + card.name +
          '】（点数 ' + card.rank + '），摸一张牌。本回合下次使用点数' +
          (dir === 'high' ? '大于' : '小于') + ' ' + point +
          ' 的锦囊牌多结算一次。', 'sys');
      }
      await game.drawCards(player, 1);
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    },

    /**
     * 「本回合的下一张点数大于 X / 小于 Y 的普通锦囊牌多结算几次」：
     * 由 Tricks.use() 在真正结算之前询问，返回**额外轮数**。
     * ★ 两个方向各自一次机会；一张锦囊如果同时满足两条，就一次性消耗
     *   两条（返回 2 → 这张牌合计结算 3 次）。点数相同不满足任何一条，
     *   也**不消耗**机会。
     */
    extraTrickResolve(player, game, card) {
      if (!player || !card) return 0;
      // 锦囊已进入多轮判定：若此前 pickTrick 挂的 2 张流 intent / 铁索临时标记没被消费，在此作废
      player._fyTrickIntent = null;
      player._fyCurTrick = null;
      if (!player.hezhongHighRank && !player.hezhongLowRank) return 0;
      // 只认「锦囊牌」，且不含延时锦囊：乐 / 兵 / 闪电在自己 / 对方判定阶段
      // 才结算，「再结算一次」在那儿没有意义（Tricks.use 也只跑非延时的那条路）。
      if (!SGS.Cards.isTrick(card.type) || SGS.Cards.isDelayed(card.type)) {
        return 0;
      }
      const point = SGS.Cards.pointOf(card);
      if (!point) return 0;                    // 虚拟牌没有点数 → 不满足
      let extra = 0;
      // ★ 点数相同不会命中任何一条（严格大于 / 小于）
      if (player.hezhongHighRank && point > player.hezhongHighRank) {
        player.hezhongHighRank = 0;
        extra++;
        if (SGS.log) {
          SGS.log('【和衷】：【' + card.name + '】的点数 ' + card.rank +
            ' 大于展示牌 X 的点数，多结算一次。', 'sys');
        }
      }
      if (player.hezhongLowRank && point < player.hezhongLowRank) {
        player.hezhongLowRank = 0;
        extra++;
        if (SGS.log) {
          SGS.log('【和衷】：【' + card.name + '】的点数 ' + card.rank +
            ' 小于展示牌 Y 的点数，多结算一次。', 'sys');
        }
      }
      if (extra > 1 && SGS.log) {
        SGS.log('【和衷】：这张锦囊同时满足「大于 X」与「小于 Y」两条，' +
          '一次消耗两条，合计结算 ' + (1 + extra) + ' 次。', 'sys');
      }
      if (extra > 0 && SGS.FeiYiAI && typeof SGS.FeiYiAI.noteExtraTrick === 'function') {
        SGS.FeiYiAI.noteExtraTrick(game, player, card, extra);
      }
      return extra;
    },

    shaLimit(player, defaultLimit) {
      return defaultLimit;
    }
  };

  Characters.feiyi = Object.assign({}, data, { skill: skill });

  /* ════════════════════════════════════════════════════════════════
   * 费祎专属 AI：SGS.FeiYiAI（决策纯函数内聚在本文件，执行仍走通用入口）
   *
   * 对外五个决策点（不写整段出牌阶段控制器）：
   *   1) yanruChoice(game, player, scene) → boolean
   *      晏如（aiAfterCards，牌打到无可用后询问）是否值得发动：把当前手牌与
   *      「摸 3 后能留下的牌」放进同一 keepScore 量纲比较，避免把好牌一把洗没。
   *   2) pickYanruDiscards(game, player, min, max, oddHint) → string[]
   *      晏如弃牌：枚举合法弃牌张数 d ∈ [min, max]，按「留下手牌总价值 +
   *      弃到 1 张时后续和衷触发收益」选最优方案；奇数分支末尾停在 1 张最干净
   *      （晏如结束正好触发和衷展示摸 1 并挂点数），偶数分支只为倒废牌，不刻意卡 1。
   *   3) hezhongChoice(game, player, card, highAvail, lowAvail) → 'high'|'low'|null
   *      和衷方向与参照点数：用 4 状态马尔可夫期望模型（无加成 / 仅高 / 仅低 / 双区间）
   *      计算「挂上加成后本回合剩余时间能拿到的期望额外结算价值」+ 白摸 1 张价值。
   *      模型天然处理：决斗恒为 1 点（只有 low 且 Y≥2 才罩得住）、严格大于/小于、
   *      双区间重叠时一张牌一次烧掉两条合计 3 次结算的收益与代价。
   *      回合外（rank 随游戏回合 resetTurnScoped 清零）只为白摸 1 张而发动。
   *      仅在「自己回合、晏如仍可用来再洗 1 张、而当前参照点数门控收益太差」时返回 null 暂缓。
   *   4) pickTrick(game, player, ai) → card | null | undefined
   *      和衷锦囊挑选（ai.js pickTrick 钩子，仅对拥有【和衷】的角色委托）：
   *      · trickBoost：按「基础优先级 + 加成额外轮数 × 本次额外结算实际价值」排序，
   *        高价值锦囊吃双倍优先；
   *      · avoidTiesuoExtra：铁索双结算会把同一批目标切回原状（净收益 0 还白耗区间），
   *        会命中现有区间的铁索不进可选池（只剩它时返回 null 不打出，不受 holdMaxDefer
   *        上限约束）；铁索 2→1 触发新和衷时扣分避开罩住铁索自身点数的方向；晏如
   *        keepScore 与马尔可夫模型同步剔除铁索多结算的正收益；
   *      · trickHold：若只命中低收益锦囊（铁索 / 借刀 / 五谷 / 桃园 / 低期望火攻等）、
   *        且打出后手牌仍够、还有未用的晏如分支可摸新牌 → 暂缓打出（返回 null 或选别的牌），
   *        防止便宜锦囊把高价值加成偷吃掉；带状态指纹与最多推迟次数兜底，绝不卡死。
   *      · twoCardTrick（实战经验：2 张流）：手牌恰为 2 张且和衷尚有未用方向时，
   *        打出普通锦囊 T → 手牌 2→1 触发和衷 → 展示剩下的底牌 B 记参照点 X →
   *        Tricks.use 在 extraTrickResolve 前 waitHandBelowXSettled()，因此 T 本张
   *        即可吃到刚挂上的 X（若与旧区间重叠甚至 3 次结算）。pickTrick 模拟这套
   *        精确命中轮数给 T 加权，并在选中时挂一次性 _fyTrickIntent；随后 onHandOne
   *        调 hezhongChoice 消费 intent 优先选让 T 命中的方向（消费即删，extraTrickResolve
   *        兜底清除）。无旧 rank 且不构成 2 张流时返回 undefined，不干扰基础牌序。
   *   5) 统计钩子（noteYanruUsed / noteHezhongUsed / noteExtraTrick）：
   *      只往 game._fyStat 记整数计数（供 A/B 统计晏如双分支同回合率、和衷高价值命中率等），
   *      不影响任何规则结算。
   *
   * 参数集中在 S：S.enabled = false 时四处挂钩全部回退旧占位 AI（供同种子 A/B 基线对照）。
   * ════════════════════════════════════════════════════════════════ */
  const FY_S = {
    enabled: true,          // 总开关（false = 旧占位口径）
    yanruChoice: true,      // 晏如发动收益评估
    yanruDiscard: true,     // 晏如弃牌张数与选牌规划
    hezhongDir: true,       // 和衷方向 / 点数模型
    hezhongHoldWeak: true,  // 弱参照点数暂缓（晏如还能再洗出 1 张时）
    hezhongMinScore: 1.22,  // 暂缓分数阈值（白摸 1 张底分 ≈ drawKeep = 1.0）
    trickBoost: true,       // 高价值命中加成锦囊优先
    trickHold: true,        // 防低价值锦囊偷吃加成
    twoCardTrick: true,     // 2 张流：剩 2 张手牌时打高价值锦囊触发和衷并让本张双结算
    yanruTwoLeft: true,     // 奇数晏如考虑弃到 2 张（留 高价值锦囊 + 底牌 直接触发 2 张流）
    twoCardWeight: 1.0,     // 2 张流「本张锦囊即时额外结算」收益权重
    yanruTwoWeight: 1.0,    // 晏如留 2 张流 bonus 权重（与弃到 1 张公平比较）
    comboFutureWeight: 0.8, // intent 触发和衷时，剩余区间未来期望相对即时收益的权重
    trickTwoBase: 16,       // 2 张流能双结算的高价值锦囊基础优先加分（量纲同 score）
    drawKeep: 1.0,          // 一张未知摸牌在 keepScore 量纲下的期望价值
    survivorFactor: 0.9,    // 出牌阶段「用剩下的牌」的价值折扣（未兑现偏见）
    yanruMinGain: -0.05,    // 晏如后手牌期望价值 − 当前手牌价值 需大于该阈值
    dBase: 0.45,            // 和衷后本回合还能打出的普通锦囊期望数：基础项
    dPerYanruEven: 0.65,    // 还剩偶数晏如分支时追加（2 张底牌直接偶数晏如摸 3）
    dPerYanruOdd: 0.45,     // 只剩奇数晏如分支时追加（需先打 1 张调成奇数）
    holdMaxGain: 0.62,      // 单次加成额外收益低于此值的锦囊才考虑推迟
    holdMaxDefer: 2,        // 同一状态指纹最多推迟次数（防空转）
    avoidTiesuoExtra: true, // 尽量避免铁索连环双结算（同批目标切两次会回到原状且白耗区间）
    tiesuoAvoidPenalty: 3.0 // 铁索 2→1 触发和衷时，对「会让本张铁索命中」的方向扣分（让位另一方向）
  };

  // 标准牌堆非延时、非响应（无懈）普通锦囊：共 36 张，其中铁索连环 6 张
  // （♣10 1 张、J 2 张、Q 2 张、K 1 张）在 AI 策略下不主动撞和衷双结算
  // （多结算只把同一批目标切回原状、净收益为 0），故从「消耗区间的点数桶」
  // 计数中剔除，剩 30 张有效消耗锦囊；PT_VAL 同步扣除铁索份额（10 点为纯铁索桶归 0）。
  // 硬编码静态表，避免运行时 buildDeck 消耗 uid / 随机数。
  const PT_CNT = [0, 5, 1, 6, 5, 0, 0, 3, 1, 1, 0, 2, 4, 2];
  const PT_VAL = [0, 3.55, 0.45, 4.9, 4.45, 0, 0, 3.1, 1.3, 1.3, 0, 2.4, 2.73, 1.18];
  const PT_TOTAL = 30;
  const NORMAL_TRICK_KEEP = {
    wuzhong: 2.1, shunshou: 1.75, guohe: 1.65, juedou: 1.35,
    nanman: 1.15, wanjian: 1.15, huogong: 1.05, wugufengdeng: 0.85,
    jiedaosharen: 0.65, tiesuolianhuan: 0.6, taoyuan: 0.5
  };
  const HIGH_VALUE_TRICKS = ['wuzhong', 'shunshou', 'guohe', 'juedou', 'nanman', 'wanjian'];

  function fyStat(game, key, n) {
    if (!game) return;
    const st = game._fyStat || (game._fyStat = Object.create(null));
    st[key] = (st[key] || 0) + (n == null ? 1 : n);
  }

  function pointOf(card) {
    if (!card || !SGS.Cards || typeof SGS.Cards.pointOf !== 'function') return 0;
    return SGS.Cards.pointOf(card) || 0;
  }

  function isNormalTrick(card) {
    if (!card || !SGS.Cards || !SGS.Cards.isTrick(card.type)) return false;
    const t = (SGS.Cards.effType && card.type) ? (SGS.Cards.effType(card) || card.type) : card.type;
    if (SGS.Cards.isDelayed(t)) return false;
    if (SGS.Cards.defs && SGS.Cards.defs[t] && SGS.Cards.defs[t].responseOnly) return false;
    return true;
  }

  /** 这张普通锦囊能否吃到当前挂着的和衷加成：返回额外轮数 0 / 1 / 2 */
  function hitsHezhong(player, card) {
    if (!player || !isNormalTrick(card)) return 0;
    const p = pointOf(card);
    if (!p) return 0;
    let n = 0;
    if (player.hezhongHighRank > 0 && p > player.hezhongHighRank) n++;
    if (player.hezhongLowRank > 0 && p < player.hezhongLowRank) n++;
    return n;
  }

  /** 这张牌「多结算一轮」在当前场面下的实际价值（与出牌顺序打分共用） */
  function trickExtraValue(game, player, card, ai) {
    if (!card) return 0.2;
    const type = card.type;
    if (type === 'wuzhong') return 1.3;
    if (type === 'shunshou') return 1.1;
    if (type === 'guohe') return 1.0;
    if (type === 'juedou') {
      if (game && typeof game.listTargets === 'function' && player) {
        const ts = game.listTargets(player, { type: 'juedou', name: '决斗' }, 'juedou') || [];
        let best = 0.25;
        const shaCnt = (player.hand || []).filter(
          (c) => c && SGS.Cards.isSha && SGS.Cards.isSha(c.type)).length;
        ts.forEach((t) => {
          if (!t) return;
          if (ai && typeof ai.isEnemy === 'function' && !ai.isEnemy(player, t)) return;
          const th = (t.hand || []).length;
          let v = (th <= shaCnt + 1) ? 1.05 : ((th <= shaCnt + 3) ? 0.65 : 0.25);
          if ((t.hp || 3) <= 1) v += 0.25;
          if (v > best) best = v;
        });
        return best;
      }
      return 0.85;
    }
    if (type === 'nanman' || type === 'wanjian') {
      const safe = (!ai || typeof ai.aoeWorthForTeam !== 'function' || !game)
        ? true : ai.aoeWorthForTeam(game, player, card);
      return safe ? 0.9 : 0.15;
    }
    if (type === 'huogong') return 0.45;
    if (type === 'wugufengdeng') return 0.25;
    if (type === 'tiesuolianhuan') {
      // 多轮结算复用同一批目标：第 2 轮把第 1 轮的横置/重置再切回去，净收益≈0
      // （白耗和衷方向，还可能多骗/浪费无懈）。多结算价值记 0，避免模型与排序给它正分。
      return 0;
    }
    if (type === 'jiedaosharen') return 0.28;
    if (type === 'taoyuan') {
      return (ai && typeof ai.taoyuanWorthForTeam === 'function' && game)
        ? (ai.taoyuanWorthForTeam(game, player) ? 0.15 : 0.05) : 0.1;
    }
    return 0.3;
  }

  /**
   * 和衷双区间期望模型：给定当前有效参照点数 H（>H，0 = 无）与 L（<L，0 = 无），
   * 以及剩余可消费普通锦囊期望次数 D（只算「新摸出来 / 还能打出去」的机会），
   * 返回长度 4 数组 V（下标为状态位掩码：1 = 有 H，2 = 有 L，3 = 两者都在，0 = 都无），
   * V[s] = 从状态 s 出发到回合结束能获得的期望额外结算价值（一次 3 结算记 2 份额外价值）。
   * 采用后向马尔可夫递推：每小步代表 d 次抽牌，触发某桶的概率用精确二项近似
   * 1 − (1 − p)^d，桶内按点数张数加权平均收益，消耗方向后正确转移状态。
   */
  function evalHezhongStates(H, L, D) {
    const V = [0, 0, 0, 0];
    if (!(D > 0)) return V;
    const trans = [[], [], [], []];
    for (let s = 0; s < 4; s++) {
      const buckets = {};
      for (let p = 1; p <= 13; p++) {
        const eh = !!(s & 1) && H > 0 && p > H;
        const el = !!(s & 2) && L > 0 && p < L;
        if (!eh && !el) continue;
        let key, to, factor;
        if (eh && el) { key = 'b'; to = s & ~3; factor = 2; }
        else if (eh) { key = 'h'; to = s & ~1; factor = 1; }
        else { key = 'l'; to = s & ~2; factor = 1; }
        const b = buckets[key] || (buckets[key] = { cnt: 0, val: 0, to: to, factor: factor });
        b.cnt += PT_CNT[p];
        b.val += PT_VAL[p];
      }
      for (const k in buckets) {
        const b = buckets[k];
        if (b.cnt > 0) {
          trans[s].push({ p: b.cnt / PT_TOTAL, gain: (b.val * b.factor) / b.cnt, to: b.to });
        }
      }
    }
    const K = 16;
    const d = D / K;
    for (let step = 0; step < K; step++) {
      const next = [0, 0, 0, 0];
      for (let s = 0; s < 4; s++) {
        const ts = trans[s];
        if (!ts.length) { next[s] = V[s]; continue; }
        let exitP = 0;
        for (let i = 0; i < ts.length; i++) exitP += ts[i].p;
        if (exitP <= 0) { next[s] = V[s]; continue; }
        const qAll = Math.min(1, 1 - Math.pow(1 - Math.min(0.999, exitP), d));
        let val = (1 - qAll) * V[s];
        for (let i = 0; i < ts.length; i++) {
          const t = ts[i];
          const q = qAll * (t.p / exitP);
          val += q * (t.gain + V[t.to]);
        }
        next[s] = val;
      }
      for (let s = 0; s < 4; s++) V[s] = next[s];
    }
    return V;
  }

  /** 和衷挂上后，本回合剩余还能用掉普通锦囊机会的期望数 D */
  function estimateHezhongDraws(player) {
    let D = FY_S.dBase;
    const evenLeft = !player.yanruEvenUsed;
    const oddLeft = !player.yanruOddUsed;
    if (evenLeft && oddLeft) D += FY_S.dPerYanruEven + 0.3;
    else if (evenLeft) D += FY_S.dPerYanruEven;
    else if (oddLeft) D += FY_S.dPerYanruOdd;
    return D;
  }

  /** 当前已挂状态的掩码 */
  function stateMask(player) {
    return ((player.hezhongHighRank > 0) ? 1 : 0) | ((player.hezhongLowRank > 0) ? 2 : 0);
  }

  /** 若此刻以 X 选 dir（'high' / 'low'）发动和衷：白摸 1 之外的「加成期望净增量」 */
  function hezhongDirDelta(player, X, dir, D) {
    const curH = player.hezhongHighRank || 0, curL = player.hezhongLowRank || 0;
    const m = stateMask(player);
    const v0 = evalHezhongStates(curH, curL, D)[m];
    const h1 = dir === 'high' ? X : curH;
    const l1 = dir === 'low' ? X : curL;
    const v1 = evalHezhongStates(h1, l1, D)[m | (dir === 'high' ? 1 : 2)];
    return v1 - v0;
  }

  /**
   * 模拟「以参照点 X 选 dir 发动和衷」后的结果；intentCard（{type, point}）非空时
   * 表示本张锦囊即将在 extraTrickResolve 立刻结算（Tricks.use 在结算前先等和衷队列），
   * 精确算出它的即时额外轮数 imExtra（含新选区间与未被覆盖的旧区间交集 → 1 双结算 / 2 三结算），
   * 以及它消耗掉命中方向后剩余区间的未来期望 futureVal。
   */
  function simulateHezhongShown(game, player, X, dir, D, intentCard) {
    const curH = player.hezhongHighRank || 0, curL = player.hezhongLowRank || 0;
    const m0 = stateMask(player);
    const v0 = evalHezhongStates(curH, curL, D)[m0];
    const hNew = dir === 'high' ? X : curH;
    const lNew = dir === 'low' ? X : curL;
    let imExtra = 0, imGain = 0, afterH = hNew, afterL = lNew;
    if (intentCard && intentCard.point > 0) {
      const p = intentCard.point;
      const hitH = hNew > 0 && p > hNew;
      const hitL = lNew > 0 && p < lNew;
      imExtra = (hitH ? 1 : 0) + (hitL ? 1 : 0);
      imGain = imExtra * trickExtraValue(game, player, { type: intentCard.type }, game && game.ai);
      afterH = hitH ? 0 : hNew;
      afterL = hitL ? 0 : lNew;
    }
    const mAfter = (afterH > 0 ? 1 : 0) | (afterL > 0 ? 2 : 0);
    const futureVal = evalHezhongStates(afterH, afterL, D)[mAfter];
    const futureDelta = futureVal - v0;
    const score = intentCard
      ? FY_S.drawKeep + imGain * FY_S.twoCardWeight + futureDelta * FY_S.comboFutureWeight
      : FY_S.drawKeep + futureDelta;
    return { dir: dir, score: score, imExtra: imExtra, imGain: imGain,
      afterH: afterH, afterL: afterL, futureVal: futureVal, futureDelta: futureDelta };
  }

  /** 展示点数为 X 的牌时，枚举可用方向挑总分最高的一项（供 hezhongChoice 与前瞻模拟共用） */
  function bestHezhongForShown(game, player, X, D, intentCard, highAvail, lowAvail) {
    const dirs = [];
    if (highAvail) dirs.push('high');
    if (lowAvail) dirs.push('low');
    let best = null;
    for (let i = 0; i < dirs.length; i++) {
      const s = simulateHezhongShown(game, player, X, dirs[i], D, intentCard);
      if (!best || s.score > best.score) best = s;
    }
    return best;
  }

  /**
   * 取出并一次性消费 pickTrick 挂上的 2 张流 intent（本张锦囊离手触发和衷时调用）。
   * 多重校验防脏标记：必须手牌=1 且不是刚打出的牌、旧 rank 未被改动、仍在自己回合出牌阶段。
   */
  function consumeTrickIntent(game, player) {
    const it = player && player._fyTrickIntent;
    if (it) player._fyTrickIntent = null;
    if (!it || !FY_S.enabled || !FY_S.twoCardTrick || !game || !player) return null;
    if (game.actor !== player) return null;
    const phase = game.phase;
    if (phase === 'discard' || phase === 'end') return null;
    if (handCount(player) !== 1) return null;
    const shown = (player.hand || [])[0];
    if (!shown || shown.id === it.cardId) return null;
    if ((player.hezhongHighRank || 0) !== it.curH || (player.hezhongLowRank || 0) !== it.curL) return null;
    if (!(it.point > 0)) return null;
    return { type: it.type, point: it.point };
  }

  /** 若此刻以 X 选 dir 发动和衷且本张 intentCard 紧跟着结算：返回打分明细 */
  function pickBestIntentDir(game, player, X, intentCard, highAvail, lowAvail) {
    if (!intentCard) return null;
    const D = estimateHezhongDraws(player);
    const best = bestHezhongForShown(game, player, X, D, intentCard, highAvail, lowAvail);
    if (!best) return null;
    // 弱门控暂缓不拦截「本张高价值锦囊已确定吃到额外轮数」的情况（imGain 大时 score 本就超阈值）
    if (FY_S.hezhongHoldWeak && best.imExtra <= 0 && best.score < FY_S.hezhongMinScore &&
        (!player.yanruOddUsed || !player.yanruEvenUsed)) {
      return { dir: null, sim: best };
    }
    return { dir: best.dir, sim: best };
  }

  /**
   * 和衷决策：'high' | 'low' | null（null = 不发动 / 暂缓）。
   * 同步纯函数（不弹 game.askChoice → 绝不会在延后队列里等自己死锁）。
   */
  function hezhongChoice(game, player, card, highAvail, lowAvail) {
    if (!player || !card) return highAvail ? 'high' : (lowAvail ? 'low' : null);
    if (!highAvail && !lowAvail) return null;
    const X = pointOf(card);
    if (!X) return highAvail ? 'high' : 'low';

    // 本张正在离手并触发 2→1 和衷的锦囊若是铁索：新方向若罩住铁索自身点数，会让它立刻双结算复原
    const curTrickT = (useAvoidTiesuoExtra() && game && game.actor === player &&
      player._fyCurTrick && player._fyCurTrick.type === 'tiesuolianhuan')
      ? (player._fyCurTrick.point || 0) : 0;

    // 模块关闭 / 子开关关闭：回退旧口径（能 high 就 high；若挂着铁索防双结算仍尽量避开铁索点数）
    if (!useHezhongDir()) {
      if (curTrickT) {
        if (highAvail && !(curTrickT > X)) return 'high';
        if (lowAvail && !(curTrickT < X)) return 'low';
      }
      return highAvail ? 'high' : 'low';
    }

    // 自己回合且后面还来得及自己用锦囊：bonus 有意义；否则只为白摸 1 张。
    const ownTurn = !!(game && game.actor === player);
    const phase = game && game.phase;
    const canUseLater = ownTurn && phase !== 'discard' && phase !== 'end';

    // 2 张流 intent：刚打出锦囊 T 使手牌 2→1 触发本和衷，T 即将按新参照点判定额外轮数
    const intentCard = canUseLater ? consumeTrickIntent(game, player) : null;
    if (intentCard) {
      const picked = pickBestIntentDir(game, player, X, intentCard, highAvail, lowAvail);
      if (picked) {
        if (picked.dir) {
          if (picked.sim.imExtra > 0) fyStat(game, 'hzIntentBonusRounds', picked.sim.imExtra);
          return picked.dir;
        }
        return null;
      }
    }

    if (!canUseLater) {
      if (highAvail && lowAvail) return X <= 6 ? 'high' : 'low';
      return highAvail ? 'high' : 'low';
    }

    const D = estimateHezhongDraws(player);
    let bestDir = null, bestScore = -Infinity;
    const dirs = [];
    if (highAvail) dirs.push('high');
    if (lowAvail) dirs.push('low');
    for (let i = 0; i < dirs.length; i++) {
      const dir = dirs[i];
      let score = FY_S.drawKeep + hezhongDirDelta(player, X, dir, D);
      // 让位另一方向（铁索单结算、新区间留给后续锦囊）；只剩命中方向时惩罚压低分数交给弱门控判断
      if (curTrickT && ((dir === 'high' && curTrickT > X) || (dir === 'low' && curTrickT < X))) {
        score -= FY_S.tiesuoAvoidPenalty;
      }
      if (score > bestScore) { bestScore = score; bestDir = dir; }
    }
    // 弱门控暂缓：只在「晏如还有未用分支、马上又能洗出手牌 1」时值得留次数等更好的参照点
    if (FY_S.hezhongHoldWeak && bestDir && bestScore < FY_S.hezhongMinScore &&
        (!player.yanruOddUsed || !player.yanruEvenUsed)) {
      return null;
    }
    return bestDir || (highAvail ? 'high' : 'low');
  }

  /** 预计算 keepScore 所需的牌局上下文（一次晏如决策只算一遍） */
  function makeKeepCtx(game, player, ai) {
    ai = ai || (game && game.ai) || null;
    const hand = (player && player.hand) || [];
    const equips = (player && player.equips) || {};
    let usableTrickIds = null;
    if (ai && typeof ai.trickCandidates === 'function') {
      usableTrickIds = ai.trickCandidates(game, player)
        .filter((c) => !SGS.Tricks || typeof SGS.Tricks.canUse !== 'function' ||
          SGS.Tricks.canUse(game, player, c).ok)
        .map((c) => c.id);
    } else if (SGS.Tricks && typeof SGS.Tricks.canUse === 'function' && game && game.players) {
      usableTrickIds = hand.filter((c) => SGS.Cards.isTrick(c.type) &&
        SGS.Tricks.canUse(game, player, c).ok).map((c) => c.id);
    }
    let wpickId = null;
    if (ai && typeof ai.pickEquipCard === 'function') {
      const wp = ai.pickEquipCard(player);
      if (wp) wpickId = wp.id;
    }
    let shaTargets = [];
    if (ai && typeof ai.shaTargets === 'function') {
      try { shaTargets = ai.shaTargets(game, player) || []; } catch (e) { shaTargets = []; }
    } else if (game && typeof game.listTargets === 'function' && player &&
               typeof player.canPlaySha === 'function' && player.canPlaySha()) {
      shaTargets = game.listTargets(player, { type: 'sha' }, 'sha') || [];
    }
    const playsLeft = (ai && typeof ai.shaPlaysLeft === 'function')
      ? ai.shaPlaysLeft(player)
      : (player && typeof player.canPlaySha === 'function' && player.canPlaySha() ? 1 : 0);
    const crossbow = !!(equips.weapon && equips.weapon.type === 'zhugeliannu');
    const shaInHand = hand.filter((c) => c && SGS.Cards.isSha(c.type)).length;
    return { ai: ai, usableTrickIds: usableTrickIds, wpickId: wpickId,
      shaTargets: shaTargets, playsLeft: playsLeft, crossbow: crossbow, shaInHand: shaInHand };
  }

  /** 晏如专用的「留牌价值」：分数越高越舍不得弃（≈ 一张标准好牌为 1.0~2.0） */
  function keepScoreOf(game, player, card, ctx) {
    if (!card || !player) return 0.5;
    ctx = ctx || makeKeepCtx(game, player, null);
    const type = card.type || '';
    if (type === 'tao') {
      let s = (player.hp < player.maxHp) ? 1.6 : 1.3;
      if (player.hp <= 1) s = 2.2;
      const ai = ctx.ai;
      if (ai && typeof ai.alliesOf === 'function' && player.hp > 1) {
        const oneMate = ai.alliesOf(player).some((m) => m && m !== player && m.hp === 1);
        if (oneMate) s += 0.5;
      }
      return s;
    }
    if (type === 'wuxiekeji') return 1.15;
    if (type === 'shan') return 1.1;
    if (SGS.Cards.isSha(type)) {
      if (!ctx.shaTargets.length || ctx.playsLeft === 0) return 0.35;
      const ai = ctx.ai;
      const lands = (!ai || typeof ai.shaLandsOn !== 'function' || !ctx.shaTargets.length)
        ? true : ctx.shaTargets.some((t) => ai.shaLandsOn(player, t, card));
      if (!lands) return 0.35;
      if (!isFinite(ctx.playsLeft) || ctx.playsLeft >= 2) return ctx.crossbow ? 1.4 : 1.15;
      return ctx.crossbow ? 1.35 : 1.05;
    }
    if (type === 'jiu') {
      return (!player.jiuUsed && ctx.shaInHand > 0 && ctx.playsLeft !== 0) ? 0.85 : 0.4;
    }
    if (SGS.Cards.isEquip(type)) {
      if (ctx.wpickId != null && String(ctx.wpickId) === String(card.id)) return 1.1;
      const slot = (SGS.Equipment && SGS.Equipment.slotOf) ? SGS.Equipment.slotOf(type) : null;
      if (slot && player.equips && player.equips[slot]) return 0.28;
      return 0.65;
    }
    if (SGS.Cards.isTrick(type)) {
      if (SGS.Cards.isDelayed(type)) {
        if (type === 'shandian') {
          return (ctx.ai && typeof ctx.ai.lightningWorthUsing === 'function' &&
            ctx.ai.lightningWorthUsing(player)) ? 0.9 : 0.15;
        }
        const ok = ctx.usableTrickIds ? ctx.usableTrickIds.indexOf(card.id) >= 0 : true;
        return ok ? (type === 'lebusishu' ? 1.2 : 1.05) : 0.3;
      }
      const base = NORMAL_TRICK_KEEP[type] != null ? NORMAL_TRICK_KEEP[type] : 0.8;
      const ok = ctx.usableTrickIds ? ctx.usableTrickIds.indexOf(card.id) >= 0 : true;
      let s = ok ? base : base * 0.32;
      const hit = hitsHezhong(player, card);
      if (hit > 0) {
        if (type === 'tiesuolianhuan' && useAvoidTiesuoExtra()) {
          // 撞区间的铁索不想打出去双结算，晏如反而应优先洗掉
          s -= 0.2 * hit;
        } else {
          s += hit * (0.7 + trickExtraValue(game, player, card, ctx.ai));
        }
      }
      return s;
    }
    return 0.5;
  }

  /**
   * 下一轮 useCards 第 1~2 步（吃桃 / 装装备）是否可能先把底牌 B 消耗掉从而提前触发和衷：
   * 若提前触发，参照点会变成 T 自己的点数（同点严格大小均不满足），2 张流 combo 落空。
   */
  function anchorConsumedEarly(game, player, anchor, ctx) {
    if (!anchor) return true;
    if (anchor.type === 'tao' && player.hp < player.maxHp) return true;
    if (SGS.Cards.isEquip(anchor.type)) {
      // 装备在第 2 步循环里只要槽位空着就可能被穿上，不当 2 张流的安全底牌
      return true;
    }
    return false;
  }

  /**
   * 晏如弃牌规划：返回长度 ∈ [lo, hi] 的手牌 id 数组。
   * 统一用「留下手牌 keepScore 之和 + 收尾停在 1 张 / 2 张时的和衷收益」比较各候选张数。
   * 奇数分支（先摸后弃）弃到 1 张时晏如结束手牌恰为 1，延后队列立刻触发和衷（只摸 1 + 定参照点，
   * 高价值锦囊往往已被弃光）；弃到 2 张则留下「可打的高价值锦囊 T + 安全底牌 B」，下一轮 useCards
   * 打出 T 时 2→1 触发和衷，T 本张即可吃到双结算（2 张流 combo）。两者在同一量纲下公平竞争。
   * 偶数分支（先弃后摸）最后会摸 3 张，不会停在 1 或 2 张，bonus 恒 0。
   */
  function pickYanruDiscards(game, player, min, max, oddHint) {
    const hand = (player && player.hand || []).slice();
    const N = hand.length;
    const lo = Math.max(1, Math.min(min, N));
    const hi = Math.max(lo, Math.min(max == null ? N : max, N));
    if (!N) return [];
    const ctx = makeKeepCtx(game, player, null);
    const keepMap = {};
    hand.forEach((c) => { keepMap[c.id] = keepScoreOf(game, player, c, ctx); });
    const odd = oddHint === true;
    const highAvail = !player.hezhongHighUsed && (player.hezhongHighRank || 0) === 0;
    const lowAvail = !player.hezhongLowUsed && (player.hezhongLowRank || 0) === 0;
    const D = estimateHezhongDraws(player);

    // 收尾停在 1 张时，后面 onHandOne 会白摸 1 张（drawKeep）+ 挂上一个最优方向的点数加成
    const oneLeftExtra = (anchor) => {
      if (!odd || (!highAvail && !lowAvail)) return 0;
      const p = pointOf(anchor);
      if (!p) return 0;
      let best = -Infinity;
      if (highAvail) best = Math.max(best, hezhongDirDelta(player, p, 'high', D));
      if (lowAvail) best = Math.max(best, hezhongDirDelta(player, p, 'low', D));
      return FY_S.drawKeep + Math.max(0, best);
    };

    const byLowKeep = hand.slice().sort((a, b) => {
      const d = keepMap[a.id] - keepMap[b.id];
      return d !== 0 ? d : (hand.indexOf(a) - hand.indexOf(b));
    });

    let bestValue = -Infinity;
    let bestIds = null;
    let bestKind = '';
    for (let d = lo; d <= hi; d++) {
      const ids = byLowKeep.slice(0, d).map((c) => c.id);
      let val = 0;
      for (let i = 0; i < hand.length; i++) {
        if (ids.indexOf(hand[i].id) < 0) val += keepMap[hand[i].id];
      }
      if (N - d === 1) {
        // 普通排序留下的那一张不一定是「最适合当参照点」的一张，下方单独枚举最优底牌
        const anchor = hand.find((c) => ids.indexOf(c.id) < 0);
        val += oneLeftExtra(anchor);
      }
      if (val > bestValue) { bestValue = val; bestIds = ids; bestKind = (N - d === 1 ? 'one' : ''); }
    }

    // 单枚举「剩 1 张」时换一张参照点数更好的底牌（如 A / K 宽门控），不受 keepScore 单维限制
    if (lo <= N - 1 && N - 1 <= hi) {
      let bestAnchor = null, bestAnchorVal = -Infinity;
      hand.forEach((c) => {
        const v = keepMap[c.id] + oneLeftExtra(c);
        if (v > bestAnchorVal) { bestAnchorVal = v; bestAnchor = c; }
      });
      if (bestAnchor) {
        const ids = hand.filter((c) => c.id !== bestAnchor.id).map((c) => c.id);
        if (ids.length >= lo && ids.length <= hi && bestAnchorVal > bestValue) {
          bestValue = bestAnchorVal;
          bestIds = ids;
          bestKind = 'one';
        }
      }
    }

    // 单枚举「剩 2 张」的最佳 2 张流组合（T = 当前可用的高价值普通锦囊，B = 安全底牌）：
    // 下一轮 useCards 打出 T → 2→1 触发和衷 → T 本张确定多吃 imExtra 轮。
    if (odd && FY_S.yanruTwoLeft && (highAvail || lowAvail) &&
        lo <= N - 2 && N - 2 <= hi && (game && game.actor === player)) {
      let bestPairVal = -Infinity, bestPairIds = null;
      for (let i = 0; i < hand.length; i++) {
        const T = hand[i];
        if (HIGH_VALUE_TRICKS.indexOf(T.type) < 0) continue;
        if (!isNormalTrick(T) || !pointOf(T)) continue;
        if (SGS.Tricks && typeof SGS.Tricks.canUse === 'function' &&
            !SGS.Tricks.canUse(game, player, T).ok) continue;
        for (let j = 0; j < hand.length; j++) {
          if (i === j) continue;
          const B = hand[j];
          if (anchorConsumedEarly(game, player, B, ctx) || !pointOf(B)) continue;
          const simBest = pickBestIntentDir(game, player, pointOf(B),
            { type: T.type, point: pointOf(T) }, highAvail, lowAvail);
          if (!simBest || !simBest.dir || simBest.sim.imExtra <= 0) continue;
          const bonus = (FY_S.drawKeep + simBest.sim.imGain * FY_S.twoCardWeight +
            Math.max(0, simBest.sim.futureDelta)) * FY_S.yanruTwoWeight;
          const v = keepMap[T.id] + keepMap[B.id] + bonus;
          if (v > bestPairVal) {
            bestPairVal = v;
            bestPairIds = hand.filter((c) => c.id !== T.id && c.id !== B.id).map((c) => c.id);
          }
        }
      }
      if (bestPairIds && bestPairIds.length >= lo && bestPairIds.length <= hi &&
          bestPairVal > bestValue) {
        bestValue = bestPairVal;
        bestIds = bestPairIds;
        bestKind = 'two';
      }
    }
    if (bestKind === 'two') fyStat(game, 'yanruTwoLeftCombo', 1);
    else if (bestKind === 'one' && odd) fyStat(game, 'yanruOneLeftCombo', 1);
    return (bestIds && bestIds.length) ? bestIds : byLowKeep.slice(0, lo).map((c) => c.id);
  }

  /**
   * 晏如是否发动（aiAfterCards 步 11 经 action.aiChoice 调用）。
   * 估算发动后能留下的手牌 keepScore 总量，与现在手里的比较；好牌一把（全是高价值牌）
   * 时宁可不洗，手牌偏烂或打空了则照常洗。两张 1 张也能发（1→摸3→弃到剩 2，净赚 1 张）。
   */
  function yanruChoice(game, player, scene) {
    if (!player) return false;
    const n = handCount(player);
    if (!n) return false;
    const odd = n % 2 === 1;
    if (odd && player.yanruOddUsed) return false;
    if (!odd && player.yanruEvenUsed) return false;
    if (!FY_S.enabled || !FY_S.yanruChoice) return true;

    const ctx = makeKeepCtx(game, player, null);
    const scores = (player.hand || []).map((c) => keepScoreOf(game, player, c, ctx));
    const curSorted = scores.slice().sort((a, b) => b - a);
    let curSum = 0;
    curSorted.forEach((s) => { curSum += s; });
    curSum *= FY_S.survivorFactor;

    let afterSum = 0;
    if (odd) {
      // 先摸 3（手牌变 n+3），再至少弃半数 → 最多能留下 rMax = floor((n+3)/2) 张；
      // 从「现有手牌 + 3 张期望新牌」里挑 keepScore 最高的前 rMax 张留下。
      const rMax = Math.floor((n + 3) / 2);
      const pool = curSorted.concat([FY_S.drawKeep, FY_S.drawKeep, FY_S.drawKeep]);
      pool.sort((a, b) => b - a);
      for (let i = 0; i < rMax && i < pool.length; i++) afterSum += pool[i];
    } else {
      // 先弃至少半数（最多留 rKeep 张旧牌），再摸 3（3 张全进手牌，全部保留）
      const rKeep = Math.floor(n / 2);
      for (let i = 0; i < rKeep && i < curSorted.length; i++) afterSum += curSorted[i] * FY_S.survivorFactor;
      afterSum += 3 * FY_S.drawKeep;
    }
    return (afterSum - curSum) >= FY_S.yanruMinGain;
  }

  /** 这张低收益锦囊此刻要不要为了让加成留给后续更好的牌而推迟使用 */
  function shouldDeferTrick(game, player, card, extra, exVal) {
    if (!extra || !FY_S.trickHold) return false;
    if (extra * exVal >= FY_S.holdMaxGain) return false;
    const hand = player.hand || [];
    if (hand.length <= 1) return false;
    if (player.yanruOddUsed && player.yanruEvenUsed) return false;
    // 打出这张后手牌不能归零（否则晏如也发不了），且确有未用的晏如分支能摸新牌
    return hand.filter((c) => c && c.id !== card.id).length >= 1;
  }

  function trickHoldSig(game, player) {
    const ids = (player.hand || []).map((c) => c.id).sort().join(',');
    return [game && game.round, game && game.current, ids,
      player.hezhongHighRank || 0, player.hezhongLowRank || 0,
      player.yanruOddUsed ? 1 : 0, player.yanruEvenUsed ? 1 : 0, player.shaUsed || 0].join('|');
  }

  /**
   * ai.js pickTrick 钩子：已挂和衷加成时按「双倍/三倍收益」挑锦囊、推迟低收益蹭加成；
   * 以及「2 张流」（twoCardTrick）：手牌恰为 2 张且和衷方向未用完时，评估打出某张普通锦囊 T
   * 后手牌 2→1 触发和衷、T 本张按新参照点（及未覆盖旧区间）能拿到的精确额外轮数并优先打出，
   * 同时挂一次性 intent 让随后 hezhongChoice 配合选方向。
   * 返回 card / null（本步暂缓出锦囊）/ undefined（交回通用 pickTrick，不动基础牌序）。
   */
  function pickTrick(game, player, ai) {
    if (player) { player._fyTrickIntent = null; player._fyCurTrick = null; }
    if (!FY_S.enabled || (!FY_S.trickBoost && !FY_S.trickHold && !FY_S.twoCardTrick && !FY_S.avoidTiesuoExtra)) {
      return undefined;
    }
    if (!player) return undefined;
    const hasRank = !!(player.hezhongHighRank || player.hezhongLowRank);
    const ownTurn = !!(game && game.actor === player);
    const phase = game && game.phase;
    const highAvail = !player.hezhongHighUsed;
    const lowAvail = !player.hezhongLowUsed;
    const hand = player.hand || [];
    const canTwo = !!(FY_S.twoCardTrick && ownTurn &&
      phase !== 'discard' && phase !== 'end' && hand.length === 2 &&
      (highAvail || lowAvail));
    if (!hasRank && !canTwo) return undefined;

    ai = ai || (game && game.ai);
    const cands = (ai && typeof ai.trickCandidates === 'function')
      ? ai.trickCandidates(game, player)
      : hand.filter((c) => SGS.Cards.isTrick(c.type));
    const usable = cands.filter((c) => {
      if (!SGS.Tricks || typeof SGS.Tricks.canUse !== 'function') return isNormalTrick(c);
      return SGS.Tricks.canUse(game, player, c).ok;
    });
    if (!usable.length) return undefined;

    const prio = {
      wuzhong: 0, wugufengdeng: 0.5, huogong: 0.6,
      lebusishu: 0.9, bingliangcunduan: 0.95, shandian: 1,
      taoyuan: 1, shunshou: 2, guohe: 3,
      juedou: 4, wanjian: 5, nanman: 6,
      jiedaosharen: 8, tiesuolianhuan: 8.5
    };
    const rows = usable.map((c, idx) => {
      const extra = hitsHezhong(player, c);
      const exVal = trickExtraValue(game, player, c, ai);
      const base = 60 - (prio[c.type] != null ? prio[c.type] : 9) * 5;
      let score = base + ((extra > 0 && FY_S.trickBoost) ? 28 * extra * exVal : 0);
      let effExtra = extra, twoCombo = false;
      // 只让「高价值锦囊」（当前场面单次额外结算价值 >= 0.85：无中 / 顺手 / 拆 / 决斗 /
      // 有收益的 AOE 等；排除铁索 / 借刀 / 火攻 / 低收益 AOE）参与 2 张流加权，防止便宜锦囊插队
      if (canTwo && isNormalTrick(c) && pointOf(c) > 0 && exVal >= 0.85) {
        const B = hand.find((x) => x && x.id !== c.id);
        if (B && !anchorConsumedEarly(game, player, B, null) && pointOf(B) > 0) {
          // 模拟打出 c 后展示底牌 B（参照点 = B 的点数）时 hezhongChoice 的真实选择
          const picked = pickBestIntentDir(game, player, pointOf(B),
            { type: c.type, point: pointOf(c) }, highAvail, lowAvail);
          if (picked && picked.dir && picked.sim.imExtra > extra) {
            effExtra = picked.sim.imExtra;
            twoCombo = true;
            score = base + FY_S.trickTwoBase +
              28 * effExtra * exVal * FY_S.twoCardWeight;
          }
        }
      }
      return { c: c, extra: extra, effExtra: effExtra, twoCombo: twoCombo,
        exVal: exVal, score: score, order: idx };
    });
    // ★ 尽量避免【铁索连环】双结算：目标列表在各轮结算间固定，第 2 轮会把第 1 轮
    //   的横置/重置再切回去（状态复原、白耗和衷方向）。因此会命中现有和衷区间的铁索
    //   不进入可选池：优先打其他不撞区间的牌把区间用掉/留着，只剩这种铁索时返回 null
    //   （必须返回 null 而非 undefined，否则 ai.js 会落回通用 pickTrick 把铁索打出去）。
    //   不受 trickHold 的 holdMaxDefer 上限约束（holdMaxDefer 用完后也绝不退回打铁索）。
    const avoidTiesuo = useAvoidTiesuoExtra();
    const pickRows = avoidTiesuo
      ? rows.filter((r) => !(r.c.type === 'tiesuolianhuan' && r.extra > 0)) : rows;
    if (!pickRows.length) {
      if (rows.length) fyStat(game, 'tiesuoAvoidSkip', 1);
      return rows.length ? null : undefined;
    }
    pickRows.sort((a, b) => (b.score - a.score) || (a.order - b.order));

    const chooseRow = (r) => {
      if (!r) return undefined;
      // 铁索若不撞旧区间而被选出：标记本张铁索点数，防止随后 2→1 和衷新选方向又把它罩住双结算
      if (avoidTiesuo && r.c.type === 'tiesuolianhuan') {
        player._fyCurTrick = { type: r.c.type, point: pointOf(r.c), id: r.c.id };
      }
      if (r.twoCombo && hand.length === 2 && (highAvail || lowAvail)) {
        player._fyTrickIntent = {
          cardId: r.c.id, type: r.c.type, point: pointOf(r.c),
          curH: player.hezhongHighRank || 0, curL: player.hezhongLowRank || 0
        };
        fyStat(game, 'twoCardTrickPlay', 1);
      }
      return r.c;
    };

    if (FY_S.trickHold) {
      const sig = trickHoldSig(game, player);
      let st = player._fyHold;
      if (!st || st.sig !== sig) st = player._fyHold = { sig: sig, count: 0 };
      if (st.count < FY_S.holdMaxDefer) {
        const kept = pickRows.filter((r) => !shouldDeferTrick(game, player, r.c, r.effExtra, r.exVal));
        if (kept.length) return chooseRow(kept[0]);
        st.count++;
        return null;
      }
    }
    return chooseRow(pickRows[0]) || undefined;
  }

  function useYanruChoice() { return !!(FY_S.enabled && FY_S.yanruChoice); }
  function useYanruDiscard() { return !!(FY_S.enabled && FY_S.yanruDiscard); }
  function useHezhongDir() { return !!(FY_S.enabled && FY_S.hezhongDir); }
  function useAvoidTiesuoExtra() { return !!(FY_S.enabled && FY_S.avoidTiesuoExtra); }

  SGS.FeiYiAI = {
    S: FY_S,
    enabled: function () { return !!FY_S.enabled; },
    useYanruChoice: useYanruChoice,
    useYanruDiscard: useYanruDiscard,
    useHezhongDir: useHezhongDir,
    useAvoidTiesuoExtra: useAvoidTiesuoExtra,
    yanruChoice: yanruChoice,
    pickYanruDiscards: pickYanruDiscards,
    hezhongChoice: hezhongChoice,
    pickTrick: pickTrick,
    // 纯函数导出（单测 / 调参 / 诊断用）
    hitsHezhong: hitsHezhong,
    trickExtraValue: trickExtraValue,
    keepScoreOf: keepScoreOf,
    makeKeepCtx: makeKeepCtx,
    evalHezhongStates: evalHezhongStates,
    hezhongDirDelta: hezhongDirDelta,
    simulateHezhongShown: simulateHezhongShown,
    stateMask: stateMask,
    // 统计计数（仅写 game._fyStat）
    noteYanruUsed: function (game, player) {
      fyStat(game, 'yanruUse', 1);
      if (player.yanruOddUsed && player.yanruEvenUsed) fyStat(game, 'yanruBothTurns', 1);
    },
    noteHezhongUsed: function (game, player, dir) {
      fyStat(game, 'hezhongUse', 1);
      fyStat(game, dir === 'high' ? 'hezhongHighUse' : 'hezhongLowUse', 1);
      if (game && game.actor === player) fyStat(game, 'hezhongSelfTurn', 1);
    },
    noteExtraTrick: function (game, player, card, extra) {
      fyStat(game, 'hzExtraRounds', extra);
      fyStat(game, 'hzExtraCards', 1);
      if (extra > 1) fyStat(game, 'hzTriple', 1);
      if (card && card.type === 'tiesuolianhuan') fyStat(game, 'tiesuoExtraRounds', extra);
      if (card && HIGH_VALUE_TRICKS.indexOf(card.type) >= 0) {
        fyStat(game, 'hzHighValRounds', extra);
        fyStat(game, 'hzHighValHits', 1);
      } else {
        fyStat(game, 'hzLowValRounds', extra);
      }
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
