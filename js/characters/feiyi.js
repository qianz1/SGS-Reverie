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
 *     · ★ AI（`aiAfterCards`）：**牌用到无可用时**才发动一次，发动后再打一轮牌，
 *       到无可用时再发动第二次 —— 两个分支因此分成两次、隔着用牌结算
 *       （而不是开局一次性点掉）。见 ai.playPhase 第 11 步。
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
   * 选出要弃置的手牌 id：真人自己点（可选 min ~ max 张），AI 走统一的
   * 「先扔最没用的」口径（ai.pickDiscards），固定弃最少的张数。
   * @returns {Promise<string[]>}
   */
  async function chooseDiscards(game, player, min, max) {
    const hand = (player.hand || []).slice();
    if (!hand.length) return [];
    const lo = Math.max(1, Math.min(min, hand.length));
    const hi = Math.max(lo, Math.min(max == null ? hand.length : max, hand.length));
    // AI / 无 UI 桩：先扔最没用的 lo 张
    if (!SGS.isDecider(player) || !game.ui ||
        typeof game.ui.waitPick !== 'function') {
      const ids = (game.ai && typeof game.ai.pickDiscards === 'function')
        ? game.ai.pickDiscards(player, lo) : [];
      const out = (Array.isArray(ids) ? ids : []).filter(
        (id) => hand.some((c) => c.id === id));
      while (out.length < lo) {
        const spare = hand.find((c) => out.indexOf(c.id) < 0);
        if (!spare) break;
        out.push(spare.id);
      }
      return out.slice(0, lo);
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
            const ids = await chooseDiscards(game, player, min, after);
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
            const ids = await chooseDiscards(game, player, min, n);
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
        }
      }
      if (dir !== 'high' && dir !== 'low') {
        if (SGS.log) SGS.log(player.name + ' 放弃发动【和衷】。', 'sys');
        return;
      }
      if (dir === 'high') player.hezhongHighUsed = true;
      else player.hezhongLowUsed = true;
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
      return extra;
    },

    shaLimit(player, defaultLimit) {
      return defaultLimit;
    }
  };

  Characters.feiyi = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
