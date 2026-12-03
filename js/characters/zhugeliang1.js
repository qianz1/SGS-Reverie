/**
 * characters/zhugeliang1.js
 * 【蜀】诸葛亮（迟暮的丞相）—— 体力 3，男性，称号「迟暮的丞相」，
 * 双技能「观星 / 空城」。
 *
 * ★ 与 characters/zhugeliang.js 是**两个独立角色**，不是同一个人的两种写法：
 *     zhugeliang  ｜卧龙｜蜀3｜火计 / 看破 / 八阵 / 藏拙｜SHU-ZhuGeLiang.webp
 *     zhugeliang1 ｜迟暮的丞相｜蜀3｜观星 / 空城｜SHU-ZhuGeLiang1.webp
 *   编号不同、技能不同，互相之间没有任何继承或共享状态。日志里两者都显示
 *   「诸葛亮」—— 这是角色本身重名，不做改名（与联机 / 记录一律用角色名一致）。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *   观星（准备阶段，**「可以」→ 每次询问是否发动**；没有顶栏勾选框）
 *     · 观看牌堆顶 N 张：存活角色数 < 4 → 3 张，否则 5 张。
 *     · 按任意顺序置于牌堆顶 / 牌堆底（UI：ui.waitGuanying 的两排面板）。
 *       牌堆顶那一排「从左到右 = 从上到下」（最左边先被摸到）；
 *       牌堆底那一排「最左边先贴到最底下，右边的压在它上面」。
 *     · 若这些牌**全部**置于牌堆底，则本回合的结束阶段可以再发动一次
 *       （同样先询问是否发动）。
 *     · 牌堆操作用 Deck.putOnTop / Deck.putBottom，牌序只留在权威端，
 *       联机快照从不外发牌堆。
 *   空城（锁定技）
 *     · 若你没有手牌，你不能成为【杀】或【决斗】的目标。
 *       走 Player 的 cannotBeTarget 钩子，由 Game.listTargets() 从候选池
 *       源头排除（真人点不到、AI 不会选、决斗/借刀/虚拟决斗同样生效）。
 *
 * 立绘 assets/characters/SHU-ZhuGeLiang1.webp（素材缺失时 UI 的 probeArt()
 * 自动回退到 CSS 绘制，不影响规则与交互）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** 观星张数：存活角色数小于 4 时改为 3 张 */
  function guanyingCount(game) {
    const alive = (game && game.players ? game.players : [])
      .filter((p) => p && !p.isDead()).length;
    return alive < 4 ? 3 : 5;
  }

  /**
   * ★ AI 的「牌序价值」：越大越希望自己**先摸到**。
   * 只用于观星排序（不看牌堆的其它逻辑不需要它），因此保持简单直白：
   * 救命 / 爆发 > 常见攻防 > 装备 > 废牌。
   */
  const AI_VALUE = {
    tao: 100, wuzhong: 95, jiu: 62,
    huosha: 70, leisha: 70, sha: 68, shan: 66, wuxiekeji: 58,
    shunshou: 60, guohe: 56, juedou: 54, huogong: 52, jiedaosharen: 50,
    lebusishu: 48, bingliangcunduan: 46, wanjian: 40, nanman: 38,
    taoyuan: 36, wugufengdeng: 30, tiesuolianhuan: 26, shandian: 20
  };
  function aiCardValue(card) {
    if (!card) return 0;
    const v = AI_VALUE[card.type];
    if (v != null) return v;
    // 装备按「有没有装上」粗估：手上能装就有用，但不值得抢在杀闪前面
    return (SGS.Cards && SGS.Cards.isEquip && SGS.Cards.isEquip(card.type)) ? 34 : 22;
  }

  /**
   * AI 的观星排序：
   *   · 最好的两张放牌堆顶（自己这个回合就摸两张），价值高的在前面；
   *   · 其余放牌堆底 —— 由差到好排列（最差的贴到最底下），
   *     这样「底牌组」里最像样的那张最先被摸到；
   *   · 五张全是废牌时全放牌堆底，顺势换一次「结束阶段再观星」。
   */
  function aiArrange(cards) {
    const scored = (cards || []).map((c) => ({ c: c, v: aiCardValue(c) }))
      .sort((a, b) => b.v - a.v);
    if (scored.length && scored[0].v < 32) {
      return { top: [], bottom: scored.slice().reverse().map((x) => x.c) };
    }
    const keep = Math.min(2, scored.length);
    return {
      top: scored.slice(0, keep).map((x) => x.c),
      bottom: scored.slice(keep).reverse().map((x) => x.c)
    };
  }

  /**
   * 发动一次【观星】。
   * @returns {Promise<boolean>} 是否真的看了牌（牌堆空 / 界面异常时 false）
   */
  async function guanyingOnce(game, player) {
    if (!game || !player || !game.deck || typeof game.deck.draw !== 'function') return false;
    const n = guanyingCount(game);
    const cards = game.deck.draw(n);
    if (!cards.length) {
      if (SGS.log) SGS.log('牌堆已空，【观星】无法观看牌。', 'warn');
      return false;
    }

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '观星');
    if (SGS.log) {
      SGS.log(player.name + ' 发动【观星】，观看牌堆顶 ' + cards.length +
        ' 张牌（存活角色数 ' + (game.players || []).filter((p) => p && !p.isDead()).length +
        '）。', 'sys');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);

    const byId = (id) => cards.find((c) => String(c.id) === String(id));
    let top = cards.slice();      // 默认：原顺序（左→右 = 先摸到）
    let bottom = [];

    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitGuanying === 'function') {
      const res = await game.ui.waitGuanying(game, player, cards, { count: n }) || {};
      top = (res.top || []).map(byId).filter(Boolean);
      bottom = (res.bottom || []).map(byId).filter(Boolean);
      // ★ 兜底：界面返回不全（异常 / 老客户端）时，漏掉的牌按原顺序补回牌堆顶，
      //   绝不能凭空少牌（牌堆张数一旦不对，decksize 断言与洗牌都会错）。
      cards.forEach((c) => {
        if (top.indexOf(c) < 0 && bottom.indexOf(c) < 0) top.push(c);
      });
    } else {
      const ai = aiArrange(cards);
      top = ai.top;
      bottom = ai.bottom;
      await SGS.sleep(220);
    }

    if (top.length) game.deck.putOnTop(top);
    if (bottom.length) game.deck.putBottom(bottom);
    // 只有「全部置于牌堆底」才额外获得结束阶段的一次观星
    player.guanyingAllBottom = top.length === 0 && bottom.length > 0;

    if (SGS.log) {
      SGS.log('【观星】：' + top.length + ' 张置于牌堆顶' +
        (bottom.length ? '，' + bottom.length + ' 张置于牌堆底' : '') + '。', 'sys');
      if (player.guanyingAllBottom) {
        SGS.log('全部置于牌堆底：' + player.name + ' 本回合的结束阶段可以再发动一次【观星】。', 'sys');
      }
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /** 角色数据 */
  const data = {
    id: 'zhugeliang1',
    name: '诸葛亮',        // 规则层 / 日志用的完整名
    displayName: '诸葛亮', // 角色框与选将卡都只写名字
    introName: '诸葛亮',   // 角色介绍里写「蜀·诸葛亮」
    title: '迟暮的丞相',
    faction: '蜀',
    image: 'ZhuGeLiang1.webp',   // → SHU-ZhuGeLiang1.webp（core.js 自动补势力前缀）
    maxHp: 3,
    avatar: '诸',
    gender: 'male'
  };

  const skill = {
    name: '观星',
    titles: '观星 · 空城',
    desc: '观星：准备阶段，你可以观看牌堆顶的五张牌（若存活角色数小于4则改为三张），' +
          '然后将这些牌以任意顺序置于牌堆顶或牌堆底。' +
          '若你将这些牌均置于牌堆底，则结束阶段你可以再发动一次“观星”。｜' +
          '空城（锁定技）：若你没有手牌，你不能成为【杀】或【决斗】的目标。',
    active: false,   // 两个技能都不需要技能按钮（观星在准备阶段询问后弹面板）

    /**
     * ① 观星：「可以」类技能 → **每次准备阶段都询问是否发动**，
     *   不提供顶栏自动勾选（一问一答即可，勾选框反而多余）。
     * ★ 参数顺序：Game.phasePrepare 直接调用，第一参数是 game。
     */
    async onPrepare(game, player) {
      if (!player || player.dead || !game || game.over) return;
      player.guanyingAllBottom = false;
      if (typeof game.askOptional !== 'function') {
        await guanyingOnce(game, player);
        return;
      }
      const yes = await game.askOptional(player, {
        name: '观星',
        context: 'guanying',
        desc: '【观星】：是否发动？',
        yes: '发动【观星】', no: '不发动'
      });
      if (!yes) {
        if (SGS.log) SGS.log(player.name + ' 放弃发动【观星】。', 'sys');
        return;
      }
      await guanyingOnce(game, player);
    },

    /**
     * ② 结束阶段：上一轮观星把牌**全部**置于牌堆底时，可以再发动一次
     *   （同样是「可以」→ 再询问一次）。
     * ★ 参数顺序：经 player.hook('onEnd', game) 分发，第一参数是玩家本人。
     */
    async onEnd(player, game) {
      if (!player || player.dead || !game || game.over) return;
      if (!player.guanyingAllBottom) return;
      player.guanyingAllBottom = false;
      if (SGS.log) {
        SGS.log('【观星】：本回合的牌全置于牌堆底，结束阶段可以再发动一次。', 'sys');
      }
      if (typeof game.askOptional === 'function') {
        const yes = await game.askOptional(player, {
          name: '观星',
          context: 'guanying-end',
          desc: '【观星】：牌全置于牌堆底，是否再发动一次？',
          yes: '发动【观星】', no: '不发动'
        });
        if (!yes) {
          if (SGS.log) SGS.log(player.name + ' 放弃发动【观星】。', 'sys');
          return;
        }
      }
      await guanyingOnce(game, player);
    },

    /**
     * ③ 空城（锁定技）：没有手牌时不能成为【杀】或【决斗】的目标。
     * 由 Game.listTargets() 询问（返回 true = 从候选池排除）。
     */
    cannotBeTarget(player, game, user, card, asType) {
      if (!player) return false;
      if ((player.hand || []).length > 0) return false;
      const type = asType || (card && card.type);
      if (!type) return false;
      if (SGS.Cards && typeof SGS.Cards.isSha === 'function' && SGS.Cards.isSha(type)) {
        return true;
      }
      return type === 'juedou';
    },

    /**
     * ③b 空城（锁定技）的**发动时机**：手牌归零的那一刻 —— 播技能大字 + 语音。
     * 由 Game 在 Player.removeCard 收口里回调（任何来源：使用 / 弃置 / 被拆 /
     * 被【翦灭】弃光…）。只做表现，不影响 cannotBeTarget 的判定。
     */
    onHandEmpty(player, game) {
      if (!player || player.dead) return;
      if ((player.hand || []).length) return;
      if (game && typeof game.announceSkill === 'function') {
        game.announceSkill(player, '空城');
      }
    },

    // 观星 / 空城都不改变出杀次数
    shaLimit(player, defaultLimit) {
      return defaultLimit;
    }
  };

  Characters.zhugeliang1 = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
