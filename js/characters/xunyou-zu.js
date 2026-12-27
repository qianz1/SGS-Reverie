/**
 * characters/xunyou-zu.js
 * 【魏·族】荀攸 —— 体力 3，男，族「颍川荀氏」，称号「慨然入幕」，
 * 技能「百出 / 蹈节」+ 派生「奇策」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   百出（锁定技）
 *     · 你每次「使用一张牌**完整结算完毕后**」（Game.settleUsedCard →
 *       onUseCardSettled，不限阶段；仅「使用」，**不响应「打出」**）检查三条；
 *       ★ 用【闪】抵消【杀】属于「使用【闪】」（会触发）；
 *         响应【南蛮入侵】/【万箭齐发】/【决斗】打出的【杀】/【闪】是「打出」，
 *         不触发；
 *     · ① 此牌的花色 + 类型（基本/锦囊/装备；转化牌按实际使用后的牌型）
 *       组合为你本局首次使用 → 记录一张普通锦囊牌（玩家从未记录的普通
 *       锦囊牌名中任选，不含【出其不意】；AI 自动选；整局记录保留）；
 *     · ② 不是首次使用 → 你于本轮获得【奇策】（本轮生效，下一轮开始失效；
 *       由 Player.acquireRoundSkill / resetRound 管理，联机快照同步）；
 *     · ③ 独立追加：本次使用的牌的牌名此前已被【百出】记录过 → 摸一张牌
 *       或回复 1 点体力（真人选择；满血只摸牌；AI 受伤回血否则摸牌）。
 *     · 牌面无花色的虚拟牌（如混花色奇策）不参与 ① / ② 的组合判定，
 *       但仍可触发 ③。
 *     · 真人选择记录哪张锦囊时，选项以卡牌形式显示在手牌区（隐藏真手牌、
 *       不显示花色点数；asCards，UI.choice）；奇策转化同理。
 *     · ★ AI：① 优先记录**自己当前手牌里就有**的锦囊牌名（之后再用同名牌
 *       可触发 ③ 摸牌 / 回血）；②【奇策】优先变为**已记录**的锦囊牌
 *       （同样能触发 ③）；③ 优先使用「新组合」的基本牌 / 装备牌
 *       （AI 侧 js/ai.js 的 baichuNewCombo）。
 *     · 手牌区牌面提示：UI 读 skill.handBadge(player, card) —— 手牌中
 *       「花色 + 类型」尚未记录过的手牌显示「新组合」角标（data-badge）。
 *
 *   蹈节（宗族技，锁定技）
 *     · 每回合（所有角色每回合，Player.resetTurnScoped 清 daoJieUsed）首次
 *       使用非伤害、非延时锦囊牌**完整结算完毕后**（与百出同一时机）：
 *       失去 1 点体力 或 永久失去一个锁定技（【百出】/【蹈节】），然后令一名
 *       同族角色（char.clan 相同，含自己；荀采与荀攸同属颍川荀氏）获得「此牌」。
 *     · ★ 与【百出】同时触发时，由玩家选择先发动哪个（同荀采口径）。
 *     · ★ 若此牌由【奇策】以全部手牌转化，则「此牌」= 全部手牌素材，
 *       目标一次性获得全部素材牌（从弃牌堆取回）。
 *
 *   ☆奇策（百出本轮获得，出牌阶段限一次）
 *     · 出牌阶段，将所有手牌当任意一张普通锦囊牌使用（可选任意非延时
 *       锦囊，含【无懈可击】，不含【出其不意】；至少 1 张手牌）。
 *     · 真人从手牌区的普通锦囊牌面选择（操作区取消；当前无合法目标的置灰）；
 *       选择无懈可击时没有可抵消的锦囊，只结算「使用」本身并正常进弃牌堆。
 *     · 素材全部进弃牌堆的同一结算：仍计入【百出】与【蹈节】的「使用牌」。
 *
 * 立绘 assets/characters/WEI-ZU-XunYou.webp；
 * 语音 WEI-ZU-XunYou_BaiChu0 / _DaoJie0 / _QiCe0 / _ZhenWang（素材后补自动生效）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** 自己的锁定技（【蹈节】失去的对象，按界面展示顺序） */
  const LOCK_SKILLS = ['百出', '蹈节'];
  const AI_RECORD_PRIORITY = [
    'wuzhong', 'guohe', 'shunshou', 'juedou', 'wanjian', 'nanman',
    'taoyuan', 'wugu', 'huogong', 'jiedaosharen',
    'wuxiekeji', 'tiesuolianhuan'
  ];

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  const trickName = (type) => (SGS.Cards && SGS.Cards.nameOf
    ? (SGS.Cards.nameOf(type) || type) : type);

  function categoryOfType(type) {
    if (!type) return '';
    if (SGS.Cards.isTrick(type)) return 'trick';
    if (SGS.Cards.isEquip(type)) return 'equip';
    const def = SGS.Cards.defs && SGS.Cards.defs[type];
    if (def && def.category) return def.category;
    return 'basic';
  }
  function categoryLabel(cat) {
    if (cat === 'trick') return '锦囊牌';
    if (cat === 'equip') return '装备牌';
    return '基本牌';
  }
  function hasSkill(player, name) {
    return !!(player && typeof player.hasSkill === 'function' && player.hasSkill(name));
  }

  /** 全部普通（非延时）锦囊牌型 —— 百出记录 / 奇策可选的同一份范围（不含【出其不意】） */
  function normalTrickTypes() {
    const specs = (SGS.Tricks && SGS.Tricks.specs) || {};
    return Object.keys(specs).filter((t) => specs[t] &&
      !SGS.Cards.isDelayed(t) && t !== 'chubuyi');
  }

  function ensureState(player) {
    if (!player) return;
    if (!player.baichuCombos || typeof player.baichuCombos !== 'object') {
      player.baichuCombos = {};
    }
    if (!Array.isArray(player.baichuRecords)) player.baichuRecords = [];
  }

  /* ---------------- 百出 ---------------- */

  async function chooseRecordTrick(game, player) {
    ensureState(player);
    const records = player.baichuRecords;
    const pool = normalTrickTypes().filter((t) => records.indexOf(t) < 0);
    if (!pool.length) return null;
    if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
      const pick = await game.askChoice(player, {
        name: '百出',
        desc: '【百出】：请记录一张普通锦囊牌（此后使用同名片可摸一张牌或回复1点体力）。',
        asCards: true,
        choices: pool.map((t) => ({
          label: '记录【' + trickName(t) + '】', value: t, cardType: t
        }))
      });
      return (pick && pool.indexOf(pick) >= 0) ? pick : null;
    }
    // ★（AI 优化）优先记录「自己当前手牌里拥有」的锦囊牌名：
    //   之后用同名牌即可触发【百出】③（摸一张牌或回复 1 点体力）。
    const inHand = {};
    (player.hand || []).forEach((c) => {
      if (c && SGS.Cards.isTrick(c.type)) inHand[c.type] = true;
    });
    const owned = pool.filter((t) => inHand[t]);
    for (const t of AI_RECORD_PRIORITY) {
      if (owned.indexOf(t) >= 0) return t;
    }
    if (owned.length) return owned[0];
    for (const t of AI_RECORD_PRIORITY) {
      if (pool.indexOf(t) >= 0) return t;
    }
    return pool[0];
  }

  async function drawOrHeal(game, player) {
    const canHeal = player.hp < player.maxHp;
    let pick = 'draw';
    if (canHeal) {
      if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
        pick = await game.askChoice(player, {
          name: '百出',
          desc: '【百出】：请选择一项。',
          choices: [
            { label: '摸一张牌', value: 'draw' },
            { label: '回复 1 点体力', value: 'heal' }
          ]
        });
        if (pick !== 'heal') pick = 'draw';
      } else {
        pick = 'heal';
      }
    }
    if (pick === 'heal' && canHeal) {
      if (typeof game.healPlayer === 'function') await game.healPlayer(player, 1);
      else player.hp = Math.min(player.maxHp, player.hp + 1);
      log('【百出】：' + player.name + ' 回复 1 点体力。', 'heal');
    } else {
      const got = (typeof game.drawCards === 'function')
        ? await game.drawCards(player, 1) : [];
      log('【百出】：' + player.name + ' 摸 ' +
        ((got && got.length) || 1) + ' 张牌。', 'sys');
    }
  }

  /** 这张牌的【百出】当前是否真的有事可做（① 新组合 / ② 非首次获奇策 / ③ 已记录牌名） */
  function canBaichu(player, card, info) {
    if (!player || !hasSkill(player, '百出')) return false;
    info = info || {};
    const type = info.asType || (card && card.type) || '';
    const suit = info.suit || (card && card.suit) || '';
    const cat = categoryOfType(type);
    if (suit && cat) {
      const key = suit + '|' + cat;
      if (!player.baichuCombos || !player.baichuCombos[key]) return true;
      if (!hasSkill(player, '奇策')) return true;
    }
    if (type && (player.baichuRecords || []).indexOf(type) >= 0) return true;
    return false;
  }

  async function baichu(game, player, card, info) {
    ensureState(player);
    const type = info.asType || (card && card.type) || '';
    const suit = info.suit || (card && card.suit) || '';
    const cat = categoryOfType(type);
    // ★ ③ 的判定用「本次触发之前已记录」的牌名（记录新牌名不立刻触发自己）
    const wasRecorded = !!type && player.baichuRecords.indexOf(type) >= 0;
    let acted = false;

    // ★ ① / ② 花色 + 类型组合（无花色的虚拟牌不参与组合判定）
    if (suit && cat) {
      const key = suit + '|' + cat;
      if (!player.baichuCombos[key]) {
        player.baichuCombos[key] = true;
        if (typeof game.announceSkill === 'function') game.announceSkill(player, '百出');
        const rec = await chooseRecordTrick(game, player);
        if (rec) {
          if (player.baichuRecords.indexOf(rec) < 0) player.baichuRecords.push(rec);
          log('【百出】：' + player.name + ' 记录了【' + trickName(rec) +
            '】（' + suit + '·' + categoryLabel(cat) + ' 首次组合）。', 'sys');
        } else {
          log('【百出】：' + player.name + ' 没有可记录的普通锦囊牌。', 'sys');
        }
        acted = true;
      } else if (!hasSkill(player, '奇策') &&
                 typeof player.acquireRoundSkill === 'function') {
        if (player.acquireRoundSkill('奇策')) {
          if (typeof game.announceSkill === 'function') game.announceSkill(player, '百出');
          log('【百出】：' + player.name + ' 本轮获得【奇策】。', 'sys');
          if (game.ui && typeof game.ui.refreshActions === 'function') {
            game.ui.refreshActions();
          }
          acted = true;
        }
      }
    }

    // ★ ③ 牌名以此法记录过 → 独立追加：摸一张牌或回复 1 点体力
    if (wasRecorded) {
      if (!acted && typeof game.announceSkill === 'function') {
        game.announceSkill(player, '百出');
      }
      await drawOrHeal(game, player);
      acted = true;
    }
    return acted;
  }

  /* ---------------- 蹈节（宗族技，锁定技） ---------------- */

  /**
   * 宗族技【蹈节】统一实现在 js/clanskills/daojie.js（SGS.DaoJie）：触发条件 / 失去
   * 体力或锁定技 / 同族目标选择 / 弃牌堆取回（【奇策】多牌素材全部取回）/
   * 飞牌落点 / 日志文案与荀采及后续颍川荀氏角色完全一致。
   * ★ AI 必须失去锁定技时优先失去【蹈节】（保住【百出】）。
   */
  function canDaojie(player, card, info) {
    return SGS.DaoJie.can(player, card, info);
  }

  async function daojie(game, player, card, info) {
    return await SGS.DaoJie.run(game, player, card, info, {
      locks: LOCK_SKILLS,
      aiLose: ['蹈节', '百出']
    });
  }

  /* ---------------- 奇策（百出本轮获得） ---------------- */

  function canQiceUse(game, player, type) {
    if (!type || normalTrickTypes().indexOf(type) < 0) return false;
    if (type === 'wuxiekeji') return true;     // 用户口径：奇策可选无懈可击
    if (!SGS.Tricks || typeof SGS.Tricks.canUse !== 'function') return true;
    const check = SGS.Tricks.canUse(game, player, {
      type: type, name: trickName(type)
    });
    return !!(check && check.ok !== false);
  }

  function qiceChoices(game, player) {
    return normalTrickTypes().map((t) => ({
      label: '将全部手牌当【' + trickName(t) + '】使用',
      value: t,
      cardType: t,
      disabled: !canQiceUse(game, player, t)
    }));
  }

  /**
   * AI 选奇策要变的锦囊：
   *   ① 优先用【百出】已记录过的锦囊牌名（结算时再触发「摸一张牌或回复体力」）；
   *   ② 没有已记录的可用锦囊才退回旧口径：残血先桃园，其次无中生有。
   */
  function pickAiQiceTrick(game, player) {
    const usable = normalTrickTypes().filter((t) => canQiceUse(game, player, t));
    if (!usable.length) return null;
    const preferOrder = (list) => {
      const head = AI_RECORD_PRIORITY.filter((t) => list.indexOf(t) >= 0);
      return head.concat(list.filter((t) => AI_RECORD_PRIORITY.indexOf(t) < 0));
    };
    const records = (player && player.baichuRecords) || [];
    const recorded = usable.filter((t) => records.indexOf(t) >= 0);
    if (recorded.length) {
      const list = preferOrder(recorded);
      if (player.hp < player.maxHp && player.hp <= 2 &&
          list.indexOf('taoyuan') >= 0) return 'taoyuan';
      return list[0];
    }
    if (player.hp < player.maxHp && player.hp <= 2 &&
        usable.indexOf('taoyuan') >= 0) return 'taoyuan';
    if (usable.indexOf('wuzhong') >= 0) return 'wuzhong';
    return usable[0];
  }

  async function runQice(game, player) {
    if (!player || player.dead || game.over) return false;
    if (!hasSkill(player, '奇策') || player.qiceUsed) return false;
    const cards = (player.hand || []).slice();
    if (!cards.length) return false;

    let type = null;
    if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
      type = await game.askChoice(player, {
        name: '奇策',
        desc: '【奇策】：将所有手牌当一张普通锦囊牌使用。',
        asCards: true,
        choices: qiceChoices(game, player),
        cancelLabel: '取消'
      });
      if (!type || !canQiceUse(game, player, type)) return false;
    } else {
      type = pickAiQiceTrick(game, player);
      if (!type) return false;
    }

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '奇策');
    const name = trickName(type);
    // 全部手牌同花色 → 虚拟锦囊取该花色；混花色 → 无色
    const suits = [];
    cards.forEach((c) => {
      if (c && c.suit && suits.indexOf(c.suit) < 0) suits.push(c.suit);
    });
    const suit = suits.length === 1 ? suits[0] : '';
    const vcard = {
      id: SGS.uid('qice'), type: type, name: name, suit: suit,
      rank: '', color: '', category: 'trick', virtual: true
    };

    if (type === 'wuxiekeji') {
      // 出牌阶段主动使用【无懈可击】：没有待抵消的锦囊，只结算「使用」本身
      if (typeof game.playCardVoice === 'function') {
        game.playCardVoice(player, vcard, 'wuxiekeji');
      }
      if (typeof game.presentCards === 'function' && cards.length > 1) {
        await game.presentCards(cards, player, { asName: name });
      } else if (typeof game.presentCard === 'function') {
        await game.presentCard(cards[0], player, { dest: 'showcase', asName: name });
      }
      if (typeof game.discardConsumed === 'function') {
        for (const c of cards) await game.discardConsumed(player, c);
      }
      if (typeof game.noteUsedCard === 'function') {
        await game.noteUsedCard(player, cards[0], { asType: 'wuxiekeji', suit: suit });
      }
      log(player.name + ' 发动【奇策】，将 ' + cards.length +
        ' 张手牌当【无懈可击】使用。', 'trick');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(220);
      if (typeof game.settleUsedCard === 'function') {
        await game.settleUsedCard(player, cards[0], {
          suit: suit, asType: 'wuxiekeji', targets: [],
          cards: cards.slice(), skillName: '奇策'
        });
      }
      player.qiceUsed = true;
      if (game.ui && typeof game.ui.refreshActions === 'function') {
        game.ui.refreshActions();
      }
      return true;
    }

    const ok = await SGS.Tricks.use(game, player, vcard, {
      realCards: cards,
      asType: type,
      asName: name,
      suit: suit,
      skillName: '奇策'
    });
    if (!ok) return false;
    log(player.name + ' 发动【奇策】，将 ' + cards.length + ' 张手牌当【' +
      name + '】使用。', 'trick');
    player.qiceUsed = true;
    if (game.ui && typeof game.ui.refreshActions === 'function') {
      game.ui.refreshActions();
    }
    return true;
  }

  const fragments = {
    '奇策': {
      name: '奇策',
      titles: '☆奇策',
      desc: '☆奇策：出牌阶段限一次，你可以将所有手牌当任意普通锦囊牌使用。',
      actions: [
        {
          name: '奇策',
          scenes: ['play'],
          once: false,         // 出牌阶段限一次（player.qiceUsed 记账，resetPlayScoped 复位）
          aiAfterCards: true,  // AI 等手牌打得差不多（手牌变少）后再发动
          announce: false,     // 选完锦囊牌后再播
          usable(player, scene, game) {
            if (!player || player.dead) return false;
            if (!hasSkill(player, '奇策')) return false;
            if (player.qiceUsed) return false;
            return (player.hand || []).length > 0;
          },
          aiChoice(game, player, scene) {
            if (!game || !player ||
                !SGS.canUseSkillAction(player, '奇策', scene, game)) return null;
            const hand = (player.hand || []).length;
            if (!hand) return null;
            // AI 只在手牌很少（≤2）或濒死时，才值得把所有手牌换掉
            if (hand > 2 && player.hp > 1) return null;
            return pickAiQiceTrick(game, player) ? '奇策' : null;
          },
          async run(game, player, scene) {
            return await runQice(game, player);
          }
        }
      ]
    }
  };

  /* ---------------- 使用牌结算完毕后：百出 / 蹈节 ---------------- */

  /**
   * 同一张「使用」的牌完整结算完毕后，【百出】与【蹈节】可能同时触发 ——
   * 由**玩家选择先发动哪个**（与荀采同口径）。两个技能的判定都重新做一遍
   * （先发动的那个可能让后一个不再成立：例如【蹈节】选择永久失去【百出】）。
   * ★ 只处理「使用」：Game.settleUsedCard 不会为「打出」/弃置/重铸通知。
   */
  async function settleUse(game, player, card, info) {
    if (!player || player.dead || !game || game.over) return;
    info = info || {};
    const names = [];
    if (canBaichu(player, card, info)) names.push('百出');
    if (canDaojie(player, card, info)) names.push('蹈节');
    if (!names.length) return;
    let order = names;
    if (names.length > 1 && SGS.isDecider(player)) {
      const first = await game.askChoice(player, {
        name: '使用牌后',
        desc: '【百出】与【蹈节】同时触发，请选择先发动哪个。',
        choices: names.map((n) => ({ label: '先发动【' + n + '】', value: n }))
      });
      if (first === names[1]) order = [names[1], names[0]];
    }
    for (const name of order) {
      if (!player || player.dead || game.over) return;
      if (name === '百出') {
        if (hasSkill(player, '百出')) await baichu(game, player, card, info);
      } else if (name === '蹈节') {
        if (canDaojie(player, card, info)) await daojie(game, player, card, info);
      }
    }
  }

  /** —— 角色数据 —— */
  const data = {
    id: 'xunyou-zu',
    name: '荀攸',
    displayName: '荀攸',
    form: '族',              // ★ 形态名：角色框内写在「荀攸」前面
    title: '慨然入幕',
    faction: '魏',
    clan: '颍川荀氏',
    image: 'WEI-ZU-XunYou.webp',
    maxHp: 3,
    avatar: '攸',
    gender: 'male'
  };

  /** —— 基础技能 —— */
  const skill = {
    name: '百出',
    titles: '百出 · 蹈节',
    desc: '百出（锁定技）：当你使用牌后，若此牌：花色和类型组合为你首次使用，' +
      '你记录一张普通锦囊牌；不为你首次使用，你于本轮获得“奇策”；' +
      '牌名以此法记录过，你摸一张牌或回复1点体力。｜' +
      '蹈节（宗族技，锁定技）：当你每回合首次使用非伤害锦囊牌后，' +
      '你失去1点体力或一个锁定技令一名同族角色获得此牌。｜' +
      fragments['奇策'].desc,
    active: true,
    fragments: fragments,

    /** 使用一张牌完整结算完毕后（【百出】/【蹈节】共用同一时机；打出不算） */
    async onUseCardSettled(player, game, card, info) {
      return await settleUse(game, player, card, info);
    },

    /** 手牌区牌面提示：花色 + 类型组合尚未记录过 → 「新组合」 */
    handBadge(player, card) {
      if (!player || !card || !hasSkill(player, '百出')) return null;
      if (!card.suit) return null;
      const cat = categoryOfType(card.type || '');
      if (!cat) return null;
      const key = card.suit + '|' + cat;
      const combos = player.baichuCombos || {};
      return combos[key] ? null : '新组合';
    },

    /** 【蹈节】永久失去的锁定技（百出 / 蹈节）：UI 直接隐藏对应技能按钮 */
    lost(player, name) {
      return SGS.DaoJie.isLost(player, name);
    }
  };

  Characters[data.id] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
