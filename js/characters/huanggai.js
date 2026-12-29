/**
 * characters/huanggai.js
 * 【吴】黄盖 —— 体力 4，性别男，称号「轻身为国」，技能「苦肉 / 诈降」。
 *
 * 技能契约（与庞统 / 张春华 / 杜预同款：角色文件内聚实现，主循环 / UI / AI
 * 只认统一钩子）：
 *   苦肉（出牌阶段限一次，主动技按钮）
 *     · actions[0]（once:false，状态记在 player.kurouUsed）
 *       「弃置一张牌」= 手牌区 + 装备区（判定区不能弃，与贯石斧 / 三陈同口径），
 *       然后走 Game.loseHp()「失去 1 点体力」—— 不是受到伤害：
 *         不吃藤甲 / 白银狮子、不触发「受到伤害后」技能、不做铁索传导，
 *         但照常濒死 / 阵亡；【诈降】属「失去体力后」，在濒死结算之后、
 *         本人未阵亡时触发（2026-12-29 失去体力事件流程口径）。
 *       取消选牌 → 不弃牌、不失血、不消耗本次次数。
 *   诈降（锁定技，自动结算）
 *     · onHpLost()：每次失去体力后摸三张牌（一次失去多点只结算一次）；
 *       若此时正是自己的出牌阶段，本阶段获得：
 *         - 红色【杀】无距离限制 → shaIgnoreDistance()
 *         - 红色【杀】不能被【闪】响应 → shaNoDodge()
 *         - 使用【杀】的次数上限 +1 → shaLimit()（多次触发可累加）
 *       本阶段状态 zhaXiangActive / zhaXiangExtraSha 在结束阶段与回合开始
 *       各清一次（Game.phaseEnd / Player.resetTurn），不带到下个回合。
 *
 * 立绘 assets/characters/WU-HuangGai.webp（core.js 按势力自动补前缀；
 * 素材缺失时 UI 的 probeArt() 回退到 CSS 绘制，不影响规则与交互）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const RED_SUITS = '\u2665\u2666';

  /** 牌的颜色：优先读 color 字段，缺失时按花色兜底 */
  function colorOf(card) {
    if (!card) return 'black';
    if (card.color === 'red' || card.color === 'black') return card.color;
    return RED_SUITS.indexOf(card.suit) >= 0 ? 'red' : 'black';
  }

  const isRed = (card) => colorOf(card) === 'red';

  /** 【诈降】的红杀强化是否正在生效（只在黄盖自己的出牌阶段内置位） */
  const zhaXiangOn = (player) => !!(player && player.zhaXiangActive);

  /**
   * AI 视角的弃牌价值（越小越先弃）。
   * 黄盖的【杀】被【诈降】强化后是主要输出手段，【桃】是苦肉后的保命牌，
   * 都尽量留着；装备与多余的【闪】先丢。
   */
  function costScore(card) {
    if (!card) return 99;
    const cat = card.category ||
      (SGS.Cards && SGS.Cards.categoryOf ? SGS.Cards.categoryOf(card.type) : 'basic');
    if (cat === 'equip') return 1;
    const value = { tao: 9, jiu: 8, sha: 8, huosha: 8, leisha: 8, shan: 4 };
    return value[card.type] != null ? value[card.type] : 5;
  }

  /**
   * 令黄盖选一张「牌」弃置（手牌区 + 装备区，不含判定区）。
   * 真人走统一选牌界面（可点装备），AI 优先弃手牌里的低价值牌。
   * @returns {object|null} 选中的牌；取消 / 无牌可弃时 null
   */
  async function pickCostCard(game, player, hint) {
    const pool = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
      ? SGS.Zones.disposable(player) : [];
    if (!pool.length) return null;
    let id = null;
    if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
      const picked = await game.ui.waitPick(player, game, {
        need: 1,
        allowEquip: true,
        confirmLabel: '弃置',
        cancelLabel: '不发动',
        hint: hint
      });
      const ids = Array.isArray(picked) ? picked : (picked ? [picked] : []);
      id = ids.length ? ids[0] : null;
    } else {
      // AI：优先弃手牌里最不值钱的那张（保住【杀】/【桃】），手上没牌才动装备
      const hand = (player.hand || []).slice();
      if (hand.length) {
        hand.sort((a, b) => costScore(a) - costScore(b));
        id = hand[0].id;
      } else {
        // 手上没牌：按「坐骑 → 防具 → 武器」的顺序弃装备（尽量保住武器）
        const order = ['horseMinus', 'horsePlus', 'armor', 'weapon'];
        const pick = order
          .map((k) => pool.find((e) => e.zone === 'equip' && e.zoneKey === k))
          .find(Boolean) || pool[0];
        id = pick && pick.id;
      }
    }
    if (!id) return null;
    const hit = pool.find((e) => String(e.id) === String(id));
    return hit ? hit.card : null;
  }

  /** —— 角色数据 —— */
  const data = {
    id: 'huanggai',
    name: '黄盖',
    displayName: '黄盖',
    introName: '黄盖',
    title: '轻身为国',
    faction: '吴',
    image: 'HuangGai.webp',   // → WU-HuangGai.webp
    maxHp: 4,
    avatar: '黄',
    gender: 'male'
  };

  const skill = {
    name: '苦肉',
    titles: '苦肉 · 诈降',
    desc: '苦肉：出牌阶段限一次，你可以弃置一张牌，然后你失去1点体力。｜' +
          '诈降（锁定技）：当你失去1点体力后，你摸三张牌，然后若此时为你的' +
          '出牌阶段，你本阶段：使用红色【杀】无距离限制且不能被【闪】响应、' +
          '使用【杀】的次数上限+1。',
    active: true,

    /**
     * 【诈降】：失去体力后（含【绝情】把伤害视为失去体力）自动结算 ——
     * 失去体力事件流程末段，在体力变化事件、濒死结算之后；
     * 本人已阵亡 / 对局结束不触发（2026-12-29 口径）。
     */
    async onHpLost(game, player, amount, info) {
      // 锁定技：摸三张（一次失去多点体力也只结算一次）
      if (typeof game.drawCards === 'function') {
        await game.drawCards(player, 3);
      } else {
        for (let i = 0; i < 3; i++) {
          const c = game.deck && game.deck.draw ? game.deck.draw() : null;
          if (c) player.hand.push(c);
        }
      }
      // 「若此时为你的出牌阶段」：本阶段强化红色【杀】与出杀次数
      const inPlay = game.phase === 'play' && game.actor === player && !player.dead;
      if (inPlay) {
        player.zhaXiangActive = true;
        player.zhaXiangExtraSha = (player.zhaXiangExtraSha || 0) + 1;
        if (typeof game.announceSkill === 'function') {
          game.announceSkill(player, '诈降');
        }
      }
      if (SGS.log) {
        // 刻意不写「发动【诈降】」：技能大字已由 announceSkill 播过，
        // 日志兜底（maybeSkillFX）再识别一次只会被去重挡掉，不如统一口径。
        SGS.log(player.name + '【诈降】：失去 ' + (amount || 1) + ' 点体力，摸三张牌' +
          (inPlay
            ? '；本阶段使用红色【杀】无距离限制且不能被【闪】响应，' +
              '使用【杀】的次数上限 +1（当前 +' + player.zhaXiangExtraSha + '）。'
            : '。'), 'sys');
      }
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(200);
    },

    actions: [
      {
        name: '苦肉',
        scenes: ['play'],
        once: false,   // 「出牌阶段限一次」由 player.kurouUsed 管（成功时置位）
        // 语音 / 技能大字在「选完牌、真正发动」之后播一次；取消选牌不响。
        announce: false,
        usable(player) {
          return !player.kurouUsed &&
            !!(SGS.Zones && typeof SGS.Zones.hasDisposable === 'function' &&
               SGS.Zones.hasDisposable(player));
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '苦肉', scene)) return null;
          // 自损 1 点体力换「摸三张 - 弃一张」：体力见底时不赌命。
          if (player.hp <= 1) return null;
          const hand = player.hand || [];
          // 手里有红【杀】而【诈降】还没生效 → 本阶段收益最高（红杀不可闪避），
          // 2 点体力也值得赌一把。
          const hasRedSha = hand.some(
            (c) => c && SGS.Cards.isSha(c.type) && isRed(c));
          if (hasRedSha && !player.zhaXiangActive) return '苦肉';
          // 手牌紧张 + 体力健康：换三张牌也划算
          if (player.hp >= 3 && hand.length <= 3) return '苦肉';
          return null;
        },
        async run(game, player) {
          const card = await pickCostCard(game, player,
            '【苦肉】：请点选一张牌弃置（手牌或装备牌），然后失去 1 点体力。');
          if (!card) return false;          // 取消 / 无牌：不弃牌、不失血
          player.kurouUsed = true;
          if (typeof game.announceSkill === 'function') {
            game.announceSkill(player, '苦肉');
          }
          if (SGS.log) {
            SGS.log(player.name + '【苦肉】：弃置一张牌，然后失去 1 点体力。', 'sys');
          }
          await game.presentCard(card, player, {
            dest: 'showcase', note: '苦肉弃置'
          });
          await game.discardConsumed(player, card, { discard: true });
          if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
          await SGS.sleep(200);
          await game.loseHp(player, 1, { reason: '苦肉', source: player });
          return true;
        }
      }
    ],

    /** 【诈降】：「使用【杀】的次数上限+1」（本阶段，可累加） */
    shaLimit(player, defaultLimit) {
      return defaultLimit + (zhaXiangOn(player) ? (player.zhaXiangExtraSha || 0) : 0);
    },

    /** 【诈降】：本阶段红色【杀】无距离限制 */
    shaIgnoreDistance(player, game, card) {
      return zhaXiangOn(player) && isRed(card);
    },

    /** 【诈降】：本阶段红色【杀】不能被【闪】响应 */
    shaNoDodge(player, game, target, card) {
      return zhaXiangOn(player) && isRed(card);
    }
  };

  Characters.huanggai = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
