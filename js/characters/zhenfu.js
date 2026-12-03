/**
 * characters/zhenfu.js
 * 【魏】甄宓 —— 体力 3，女性，称号「薄幸的美人」，双技能「倾国 / 洛神」。
 * （「宓」在这里读 fú，与立绘文件名 WEI-ZhenFu.webp 保持一致。）
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *   倾国（含「可以」，响应时走转化）
 *     · 一张黑色「牌」当【闪】使用或打出：conversion black → shan，
 *       scenes: ['respond']（【闪】只用于响应，没有主动使用的时点）。
 *     · 「牌」= 手牌 + 装备区（不含判定区），素材可来自任意装备槽，
 *       由 SGS.Zones.conversionCards() 枚举、Game.discardConsumed() 结算离场
 *       （装备牌的离场照样触发【枭姬】/【白银狮子】）。
 *     · asType 只按颜色放行，不改写 asShan —— 普通出牌 / AI 自动选牌不会把
 *       黑色牌当成天然可打的【闪】，必须点技能按钮发动（与【龙魂】同款口径）。
 *   洛神（准备阶段，每次询问是否发动）
 *     · 判定：若结果为黑色，你获得此判定牌，然后可以重复此流程；
 *       红色则本回合结束。
 *     · 「可以重复此流程」默认**每次判定后询问**一次；顶栏勾选
 *       「洛神自动重复流程」后改为自动重复（只是省掉重复询问，
 *       不代表自动发动 —— 发动与否每次都问）。
 *     · 以此法获得的牌**本回合不计入手牌上限**（player.luoshenIds →
 *       handLimitExempt 钩子，弃牌阶段 / AI 弃牌同一口径）。
 *
 * 立绘 assets/characters/WEI-ZhenFu.webp（素材已存在）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** 判定牌收进手牌：本地真人走插牌动画，其余角色飞向自己的角色框 */
  async function gainCardToHand(game, player, card) {
    if (!card || !player) return;
    const commit = () => {
      if (player.hand.indexOf(card) < 0) player.hand.push(card);
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    };
    // ① 本地真人：正面插入手牌区（与摸牌 / 得牌同一套 FLIP 动画）
    if (player.isHuman && game.ui &&
        typeof game.ui.flipInsertIntoHand === 'function' &&
        typeof document !== 'undefined' && document.querySelectorAll) {
      const ok = await game.ui.flipInsertIntoHand([card], player, game, { commit });
      if (!ok) commit();
      return;
    }
    // ② 其他角色：从展示区飞向角色框（联机由 toPlayer 决定谁能看正面）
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

  /**
   * 发动一次【洛神】：判定 → 黑色则获得并重复，红色则结束。
   * ★「可以重复此流程」：默认**每次判定后都询问**是否继续；
   *   顶栏勾选「洛神自动重复流程」后不再逐次询问，一路判定到红色为止。
   * @returns {Promise<number>} 本次获得的牌数
   */
  async function luoshenOnce(game, player) {
    if (!game || !player || !SGS.Judge || typeof SGS.Judge.run !== 'function') return 0;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '洛神');
    const autoRepeat = SGS.skillAutoEnabled('洛神');
    let got = 0;
    // 牌堆有限、每轮必消耗一张，正常不会跑满；guard 只防呆
    for (let guard = 0; guard < 30; guard++) {
      if (player.dead || game.over) break;
      const res = await SGS.Judge.run(game, player, {
        reason: '洛神',
        // ★ 判定牌交给本技能处置（黑色→获得，红色→自己弃置）
        keepCard: true,
        isEffective: (card, color) => color === 'black'
      });
      if (!res || !res.card) break;
      if (res.color !== 'black') {
        // 红色：本流程结束，判定牌按正常判定进弃牌堆
        game.deck.discard(res.card);
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
        break;
      }
      await gainCardToHand(game, player, res.card);
      if (!player.luoshenIds) player.luoshenIds = [];
      if (player.luoshenIds.indexOf(res.card.id) < 0) player.luoshenIds.push(res.card.id);
      got++;
      if (SGS.log) {
        SGS.log(player.name + '【洛神】判定为黑色，获得判定牌【' + res.card.name +
          '】（本回合不计入手牌上限），可以重复此流程。', 'sys');
      }
      // 判定牌已被拿走：清掉展示区里那张，下一轮判定从空展示区开始
      if (game.ui && typeof game.ui.clearTableCard === 'function') {
        game.ui.clearTableCard();
      }
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      // 「可以重复此流程」：没勾自动重复时逐次询问
      if (!autoRepeat && typeof game.askOptional === 'function') {
        const again = await game.askOptional(player, {
          name: '洛神',
          context: 'luoshen-repeat',
          desc: '【洛神】：已获得判定牌，是否重复此流程（再判定一次）？',
          yes: '重复', no: '结束'
        });
        if (!again) {
          if (SGS.log) SGS.log(player.name + ' 不再重复【洛神】。', 'sys');
          break;
        }
      }
      await SGS.sleep(220);
    }
    if (SGS.log) {
      SGS.log('【洛神】结束，' + player.name + ' 共获得 ' + got + ' 张判定牌。', 'sys');
    }
    return got;
  }

  /** 角色数据 */
  const data = {
    id: 'zhenfu',
    name: '甄宓',
    displayName: '甄宓',
    introName: '甄宓',
    title: '薄幸的美人',
    faction: '魏',
    image: 'ZhenFu.webp',   // → WEI-ZhenFu.webp（core.js 自动补势力前缀）
    maxHp: 3,
    avatar: '甄',
    gender: 'female'
  };

  const skill = {
    name: '倾国',
    titles: '倾国 · 洛神',
    desc: '倾国：你可以将一张黑色牌当【闪】使用或打出。｜' +
          '洛神：准备阶段，你可以判定，若结果为黑色，你获得此判定牌并可以重复此流程，' +
          '以此法获得的牌本回合不计入手牌上限。',
    active: true,

    /** 倾国：黑色牌当【闪】（响应场景） */
    conversions: [
      {
        from: 'black', to: 'shan', scenes: ['respond'], skill: '倾国',
        label: '黑色牌当【闪】'
      }
    ],

    /** 复核转化：只按颜色放行（与 conversions 一一对应） */
    asType(player, card, to) {
      if (!card || to !== 'shan') return false;
      return card.color === 'black' ||
        card.suit === '\u2660' || card.suit === '\u2663';
    },

    /**
     * 洛神（准备阶段）。参数顺序：Game.phasePrepare 直接调用 → 第一参数是 game。
     * ★「你可以判定」= 每次准备阶段都**询问是否发动**；顶栏勾选
     *   「洛神自动重复流程」只作用于判定后的「是否重复」，不代表自动发动。
     */
    async onPrepare(game, player) {
      if (!game || !player || player.dead || game.over) return;
      // 本回合的「不计入手牌上限」名单：每个自己的回合重新开始
      player.luoshenIds = [];
      if (typeof game.askOptional === 'function') {
        const yes = await game.askOptional(player, {
          name: '洛神',
          context: 'luoshen',
          desc: '【洛神】：是否进行判定？若结果为黑色，你获得此判定牌并可以重复此流程。',
          yes: '发动【洛神】', no: '不发动'
        });
        if (!yes) {
          if (SGS.log) SGS.log(player.name + ' 放弃发动【洛神】。', 'sys');
          return;
        }
      }
      await luoshenOnce(game, player);
    },

    /** 洛神获得的牌本回合不计入手牌上限（牌还在手里才算，弃掉 / 用掉自动失效） */
    handLimitExempt(player, card) {
      if (!card || !player || !player.luoshenIds) return false;
      return player.luoshenIds.indexOf(card.id) >= 0;
    },

    // 倾国 / 洛神都不改变出杀次数
    shaLimit(player, defaultLimit) {
      return defaultLimit;
    }
  };

  Characters.zhenfu = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
