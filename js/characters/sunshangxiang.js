/**
 * characters/sunshangxiang.js
 * 【吴】孙尚香 —— 体力 3，女，称号「弓腰姬」，双技能「枭姬 / 结姻」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *   枭姬（「可以」类锁定触发，纯收益 → 默认自动发动）
 *     · onEquipLost(player, game, card)：自己**失去装备区里的一张牌**后摸两张。
 *       由 Game.onEquipmentLost() 统一触发 —— 被拆 / 被牵 / 被弃 / 被同槽
 *       新装备替换，四条路径全部覆盖（与【白银狮子】同一入口）。
 *
 *   结姻（出牌阶段限一次的主动技）
 *     · 选一名男性角色 → 弃置一张手牌，或把自己的一张装备牌**置入其
 *       装备区** → 然后「体力值较高者摸一张，较低者回复 1 点」。
 *     · ★ 装备牌 = 手牌里的装备牌 + 自己**装备区里的装备牌**（不含判定区）。
 *       从装备区置入目标装备区等于「自己失去装备区里的一张牌」，照常走
 *       Game.onEquipmentLost()：【枭姬】摸两张、【白银狮子】回复 1 点。
 *     · ★ 体力值相同时**都不结算**：无人摸牌、也无人回复（代价照付）。
 *     · 限一次由 player.jieyinUsed 管（成功发动才置位，取消不消耗）。
 *     · ★ AI 口径（aiAfterEquip）：出牌阶段**先把装备牌用掉**再发动 ——
 *       自己装备区有牌、目标对应槽位空着时，优先把那张装备置入其装备区
 *       （对方白得一件，自己还白赚【枭姬】两张），否则送手牌里的装备，
 *       再否则弃掉手里最没用的一张。
 *
 * 立绘 assets/characters/WU-SunShangXiang.webp；语音 WU-SunShangXiang_*.webm。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const Characters = SGS.Characters || (SGS.Characters = {});

  /** —— 角色数据 —— */
  const data = {
    id: 'sunshangxiang',
    name: '孙尚香',
    displayName: '孙尚香',
    title: '弓腰姬',
    faction: '吴',
    image: 'SunShangXiang.webp',   // → WU-SunShangXiang.webp
    maxHp: 3,
    avatar: '孙',
    gender: 'female'
  };

  /** 存活男性角色（结姻的目标池，不含自己） */
  function aliveMales(game, player) {
    return (game && game.players || []).filter((p) =>
      p && !p.dead && p !== player &&
      // ★ 联机客机的视图玩家是 Object.create(Player.prototype) 造的，
      //   早期快照没带 gender 时退回角色数据，否则「场上有男性」恒为 false
      (p.gender || (p.char && p.char.gender)) === 'male');
  }

  /**
   * 【结姻】可用的装备牌素材：**手牌里的装备牌 + 自己装备区里的装备牌**。
   * 判定区是延时锦囊，永远不算装备牌，不在候选里。
   * @returns {Array<{card: object, zone: 'hand'|'equip'}>}
   */
  function equipSources(player) {
    const out = [];
    (player && player.hand || []).forEach((c) => {
      if (c && SGS.Cards && SGS.Cards.isEquip(c.type)) out.push({ card: c, zone: 'hand' });
    });
    if (player && SGS.Equipment && typeof SGS.Equipment.allCards === 'function') {
      SGS.Equipment.allCards(player).forEach((c) => {
        if (c) out.push({ card: c, zone: 'equip' });
      });
    }
    return out;
  }

  /**
   * 让玩家点选一张手牌（可加过滤）。
   * 没有 UI 能力时（假界面 / 测试桩）退化为取最后一张符合的牌。
   */
  async function pickHandCard(game, player, filter, opts) {
    const list = (player.hand || []).filter((c) => !filter || filter(c));
    if (!list.length) return null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const id = await game.ui.waitPick(player, game, Object.assign({
        need: 1,
        filter: filter || null,
        confirmLabel: '确认', cancelLabel: '取消'
      }, opts || {}));
      if (!id) return null;
      return list.find((c) => c.id === id) || null;
    }
    return list[list.length - 1];
  }

  /**
   * 目标装备区里这张牌对应的槽位是否空着。
   * 「把装备区的牌送过去」只在对方**缺这一件**时才有额外价值，否则等于替
   * 对方顶掉一件已有的装备（还会把对方的旧装备弃掉，纯亏）。
   */
  function slotFree(who, card) {
    if (!who || !card || !SGS.Equipment) return false;
    const slot = SGS.Equipment.slotOf(card);
    if (!slot) return false;
    return !(who.equips && who.equips[slot]);
  }

  /**
   * ★ AI 的支付方式（只有 AI 走这里，真人一律自己点）：
   *   ① 自己**装备区**有牌、且目标对应槽位空着 → 送这张（对方白得一件装备，
   *      自己还白赚【枭姬】摸两张）；
   *   ② 否则手牌里有装备牌 → 送手牌里的（不动已经挂着的装备）；
   *   ③ 否则弃掉手里价值最低的一张手牌；
   *   ④ 手里一张牌都没有 → 随便送一件装备区的牌（代价必须付）。
   * @returns {{mode: 'equip'|'discard', card?: object}}
   */
  function aiPayChoice(player, target) {
    const own = (SGS.Equipment && typeof SGS.Equipment.allCards === 'function')
      ? SGS.Equipment.allCards(player).filter(Boolean) : [];
    const gift = own.find((c) => slotFree(target, c));
    if (gift) return { mode: 'equip', card: gift };
    const hand = (player && player.hand) || [];
    const handEquip = hand.filter((c) => c && SGS.Cards.isEquip(c.type));
    if (handEquip.length) {
      // 手牌里的装备也尽量挑「对方缺的那件」
      const free = handEquip.find((c) => slotFree(target, c));
      return { mode: 'equip', card: free || handEquip[0] };
    }
    if (hand.length) return { mode: 'discard' };
    if (own.length) return { mode: 'equip', card: own[own.length - 1] };
    return { mode: 'discard' };
  }

  /**
   * 【结姻】以「置入装备区」支付时选哪一张装备牌：
   * 手牌里的装备牌与**自己装备区**里的装备牌都可以点（allowEquip）。
   * 取消 / 没有候选 → null（代价不付，技能作废）。
   */
  async function pickEquipForJieyin(game, player, target) {
    const pool = equipSources(player);
    if (!pool.length) return null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const id = await game.ui.waitPick(player, game, {
        need: 1,
        allowEquip: true,       // 左侧自己装备区的牌也能点选
        filter: (c) => !!c && SGS.Cards.isEquip(c.type),
        confirmLabel: '置入装备区',
        cancelLabel: '取消',
        hint: '【结姻】：请点选一张装备牌（手牌，或自己装备区），置入 ' +
          target.name + ' 的装备区。'
      });
      if (!id) return null;
      const inHand = (player.hand || []).find(
        (c) => String(c.id) === String(id));
      if (inHand && SGS.Cards.isEquip(inHand.type)) return inHand;
      const inEquip = (SGS.Equipment ? SGS.Equipment.allCards(player) : [])
        .find((c) => String(c.id) === String(id));
      return inEquip || null;
    }
    // AI / 无界面桩：走与 run() 同一个支付口径（空槽优先送装备区的牌）。
    const pay = aiPayChoice(player, target);
    return pay.card || null;
  }

  /** —— 技能实现 —— */
  const skill = {
    name: '枭姬',
    titles: '枭姬 · 结姻',
    desc: '枭姬：当你失去装备区里的一张牌后，你可以摸两张牌。｜' +
          '结姻：出牌阶段限一次，你可以选择一名男性角色并弃置一张手牌，' +
          '或将一张装备牌置入其装备区。然后你与其体力值较高的' +
          '角色摸一张牌，体力值较低的角色回复1点体力。',
    active: true,

    /* ── 枭姬：失去装备后摸两张 ────────────────────────────── */

    async onEquipLost(player, game, card) {
      if (!player || player.dead || !game || game.over) return;
      if (SGS.log) {
        SGS.log(player.name + ' 失去装备区里的【' +
          (card && card.name || '装备') + '】，发动【枭姬】摸两张牌。', 'sys');
      }
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '枭姬');
      await game.drawCards(player, 2);
    },

    /* ── 结姻：出牌阶段限一次 ──────────────────────────────── */

    actions: [
      {
        name: '结姻',
        scenes: ['play'],
        once: false,          // 「出牌阶段限一次」由 player.jieyinUsed 管
        announce: false,      // 选完目标 / 真正发动之后再播
        // ★ AI 的发动时机：**使用装备牌之后**（AI.playPhase 第 2.5 步）——
        //   手里还没穿上的装备先穿上，再用「装备区里的牌」送给队友。
        aiAfterEquip: true,
        usable(player, scene, game) {
          if (player.jieyinUsed) return false;
          // 代价必须是「一张牌」：手牌，或自己装备区里的装备牌
          if (!(player.hand || []).length && !equipSources(player).length) return false;
          // 没有男性角色时可发动性为 0（拿不到对局信息时不拦）
          if (game && game.players) {
            return aliveMales(game, player).length > 0;
          }
          return true;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '结姻', scene, game)) return null;
          // ★ 只给队友用：结姻会「高者摸牌、低者回血」，指向敌人等于帮他回血。
          //   1v1（没有队友概念）干脆不用。
          if (!game.teamMode) return null;
          const mates = aliveMales(game, player)
            .filter((p) => SGS.aiAlly(game, player, p));
          if (!mates.length) return null;
          const own = (SGS.Equipment && typeof SGS.Equipment.allCards === 'function')
            ? SGS.Equipment.allCards(player).filter(Boolean) : [];
          const canGift = (p) => own.some((c) => slotFree(p, c));
          const best = mates.slice().sort((a, b) => {
            if ((a.hp || 0) !== (b.hp || 0)) return (a.hp || 0) - (b.hp || 0);
            // 血量相同 → 优先能「白得一件装备」的那位（自己还赚【枭姬】两张）
            return (canGift(b) ? 1 : 0) - (canGift(a) ? 1 : 0);
          })[0];
          // ★ 体力相同 → 双方都不结算：白付一张牌，收益为 0，绝不发动
          if (best.hp === player.hp) return null;
          // 双方都满血时只摸一张牌，收益太低 → 不发动。
          // ★ 但若能把自己的装备送给空槽队友（对方白得一件 + 自己【枭姬】
          //   摸两张），收益远大于代价，照常发动。
          const hurt = best.hp < best.maxHp || player.hp < player.maxHp;
          if (!hurt && !canGift(best) && (player.hand || []).length <= 1) return null;
          return '结姻';
        },
        async run(game, player) {
          const males = aliveMales(game, player);
          if (!males.length) {
            if (SGS.log) SGS.log('场上没有其他男性角色，【结姻】无法发动。', 'warn');
            return false;
          }
          const probe = { name: '结姻', type: 'skill', id: SGS.uid('jieyin') };
          let target = null;
          if (SGS.isDecider(player)) {
            target = await game.selectTarget(player, probe, males, {
              cancelLabel: '取消结姻',
              hint: '【结姻】：请选择一名男性角色（两人体力相同时都不结算）。'
            });
          } else {
            // ★ AI：只在队友里挑（与 aiChoice 同口径，绝不把回血送给敌人），
            //   挑血最少的那个；血量相同则优先能「白得一件装备」的那位。
            //   2v2 用队友；1v1 没有队友就用自己这侧的收益判。
            let pool = males;
            if (game.teamMode) {
              // ★ 军争：按 AI 推断的队友；推断不出队友时不乱给敌人回血
              const mates = males.filter((p) => SGS.aiAlly(game, player, p));
              if (mates.length) pool = mates;
              else if (game.identityMode) pool = [];
            }
            const own = (SGS.Equipment && typeof SGS.Equipment.allCards === 'function')
              ? SGS.Equipment.allCards(player).filter(Boolean) : [];
            target = pool.slice().sort((a, b) => {
              if ((a.hp || 0) !== (b.hp || 0)) return (a.hp || 0) - (b.hp || 0);
              const ga = own.some((c) => slotFree(a, c)) ? 1 : 0;
              const gb = own.some((c) => slotFree(b, c)) ? 1 : 0;
              return gb - ga;
            })[0] || null;
            await SGS.sleep(60);
            if (target && game.ui && typeof game.ui.showTargetLine === 'function') {
              game.ui.showTargetLine(player, target);
            }
          }
          if (!target) return false;

          // ① 代价：弃置一张手牌 / 将一张装备牌（手牌或装备区）置入其装备区
          const handCards = player.hand || [];
          const equips = equipSources(player);     // 手牌装备 + 自己装备区
          if (!handCards.length && !equips.length) {
            if (SGS.log) SGS.log(player.name + ' 没有牌可以支付【结姻】的代价。', 'warn');
            return false;
          }
          // 两种方式都真的可行时才问；只有一边可行就直接走那一边
          let mode = handCards.length ? 'discard' : 'equip';
          let forcedCard = null;      // AI 已经决定好要送哪张，跳过一次选牌
          if (!SGS.isDecider(player)) {
            // ★ AI：自己装备区有牌、目标对应槽位空着时，优先「送装备区的牌」
            //   （对方白得一件，自己还白赚【枭姬】摸两张）。
            const pay = aiPayChoice(player, target);
            mode = pay.mode;
            forcedCard = pay.card || null;
          } else if (handCards.length && equips.length) {
            const choice = await game.askChoice(player, {
              name: '结姻',
              desc: '【结姻】：以哪种方式支付？',
              choices: [
                { label: '弃置一张手牌', value: 'discard' },
                { label: '将一张装备牌置入其装备区', value: 'equip' }
              ]
            });
            if (!choice) return false;
            mode = choice;
          }

          if (mode === 'equip') {
            const card = forcedCard || await pickEquipForJieyin(game, player, target);
            if (!card) return false;
            await game.giveEquipTo(player, target, card);
          } else {
            // AI 弃牌走统一的「先扔最没用的」口径，别把桃 / 锦囊随手丢掉
            let card = null;
            if (!SGS.isDecider(player) && game.ai &&
                typeof game.ai.pickDiscards === 'function') {
              const ids = game.ai.pickDiscards(player, 1) || [];
              card = (player.hand || []).find((c) => c.id === ids[0]) || null;
            }
            if (!card) {
              card = await pickHandCard(game, player, null, {
                confirmLabel: '弃置',
                hint: '【结姻】：请点选一张手牌弃置。'
              });
            }
            if (!card) return false;
            await game.presentCard(card, player, {
              dest: 'showcase', note: '结姻弃置'
            });
            await game.discardConsumed(player, card, { discard: true });
            if (SGS.log) {
              SGS.log(player.name + ' 弃置【' + card.name + '】发动【结姻】。', 'sys');
            }
            if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
            await SGS.sleep(180);
          }

          player.jieyinUsed = true;
          if (typeof game.announceSkill === 'function') {
            game.announceSkill(player, '结姻');
          }
          if (SGS.log) {
            SGS.log('【结姻】：' + player.name + ' 与 ' + target.name +
              '（体力 ' + player.hp + ' / ' + target.hp + '）结算。', 'sys');
          }

          // ② 体力高者摸一张，体力低者回复 1 点；★ 体力相同 → 都不结算
          if (player.hp === target.hp) {
            if (SGS.log) {
              SGS.log('【结姻】：' + player.name + ' 与 ' + target.name +
                ' 体力相同（' + player.hp + '），都不摸牌、也不回复体力。', 'warn');
            }
          } else {
            const high = player.hp > target.hp ? player : target;
            const low = high === player ? target : player;
            // ★ 军争线索池 · 技能（正面）：结姻让目标摸牌 / 回血 = 对目标有利
            if (typeof game.noteIdentityTell === 'function') {
              game.noteIdentityTell(player, target, 'help', 1);
            }
            await game.drawCards(high, 1);
            await game.healPlayer(low, 1);
            if (SGS.log) {
              SGS.log('【结姻】：' + high.name + ' 摸一张牌，' + low.name +
                ' 回复 1 点体力至 ' + low.hp + '/' + low.maxHp + '。', 'heal');
            }
          }
          if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
          await SGS.sleep(220);
          return true;
        }
      }
    ]
  };

  Characters.sunshangxiang = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
