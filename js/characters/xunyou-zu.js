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

  const DAMAGE_TRICKS = ['juedou', 'nanman', 'wanjian', 'huogong', 'chubuyi'];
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

  /** 同族角色（char.clan 相同，**含自己**） */
  function clanMates(game, player) {
    const clan = player && player.char && player.char.clan;
    if (!clan) return [player].filter(Boolean);
    return (game.players || []).filter((p) => p && !p.dead &&
      p.char && p.char.clan === clan);
  }

  function canDaojie(player, card, info) {
    if (!player || player.dead) return false;
    if (!hasSkill(player, '蹈节')) return false;
    if (player.daojieUsed) return false;           // 每回合首次
    const type = (info && info.asType) || (card && card.type);
    if (!type || !SGS.Cards.isTrick(type)) return false;
    if (SGS.Cards.isDelayed(type)) return false;
    if (DAMAGE_TRICKS.indexOf(type) >= 0) return false;
    return true;
  }

  /** 从弃牌堆取回一张 / 多张牌，全部交给目标（【奇策】多牌素材一并归还） */
  async function giveCardsFromDiscard(game, cards, target) {
    const pile = (game.deck && game.deck.discardPile) || [];
    const got = [];
    (cards || []).forEach((c) => {
      if (!c) return;
      const i = pile.findIndex((x) => x && String(x.id) === String(c.id));
      if (i >= 0) got.push(pile.splice(i, 1)[0]);
    });
    if (!got.length) {
      log('【蹈节】：牌已不在弃牌堆，无法获得。', 'warn');
      return false;
    }
    for (const real of got) {
      let placed = false;
      if (game.ui && typeof game.presentCard === 'function') {
        try {
          await game.presentCard(real, target, {
            from: 'table',
            dest: target.isHuman ? 'hand' : 'ai-hero',
            toPlayer: target,
            faceDown: !target.isHuman,
            onArrive: () => { target.hand.push(real); placed = true; }
          });
        } catch (e) { /* 动画失败仍保证牌到手 */ }
      }
      if (!placed && target.hand.indexOf(real) < 0) target.hand.push(real);
    }
    if (typeof game.noteHandGained === 'function') game.noteHandGained(target);
    const names = got.map((c) => '【' + c.name + '】').join('、');
    log('【蹈节】：' + target.name + ' 获得' + names + '。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  async function daojie(game, player, card, info) {
    if (!canDaojie(player, card, info)) return;
    player.daojieUsed = true;
    const cards = ((info && Array.isArray(info.cards) && info.cards.length)
      ? info.cards : [card]).filter(Boolean);
    const type = (info && info.asType) || (card && card.type) || '';
    const typeName = trickName(type) || (card && card.name) || '';

    // ① 失去 1 点体力 或 永久失去一个锁定技（【百出】/【蹈节】）
    const locks = LOCK_SKILLS.filter((n) => hasSkill(player, n));
    const choices = [
      { label: '失去 1 点体力', value: 'hp' },
      { label: '失去一个锁定技', value: 'skill', disabled: !locks.length }
    ];
    let pick = 'hp';
    if (locks.length) {
      if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
        pick = await game.askChoice(player, {
          name: '蹈节',
          desc: '【蹈节】：请选择一项（随后令一名同族角色获得此牌）。',
          choices: choices
        });
        if (pick !== 'skill') pick = 'hp';
      } else {
        pick = (player.hp > 1) ? 'hp'
          : (locks.indexOf('蹈节') >= 0 ? 'skill' : 'hp');
      }
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '蹈节');

    if (pick === 'skill') {
      let which = null;
      if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
        which = await game.askChoice(player, {
          name: '蹈节',
          desc: '【蹈节】：请选择要永久失去的锁定技。',
          choices: locks.map((n) => ({ label: '失去【' + n + '】', value: n }))
        });
      } else {
        which = locks.indexOf('蹈节') >= 0 ? '蹈节' : locks[0];
      }
      if (!which || locks.indexOf(which) < 0 || !player.loseSkill(which)) which = null;
      if (which) {
        log('【蹈节】：' + player.name + ' 永久失去锁定技【' + which + '】。', 'sys');
        if (game.ui && typeof game.ui.refreshActions === 'function') {
          game.ui.refreshActions();
        }
      } else {
        if (typeof game.loseHp === 'function') {
          await game.loseHp(player, 1, { reason: '蹈节' });
        } else {
          player.hp -= 1;
        }
      }
    } else {
      if (typeof game.loseHp === 'function') {
        await game.loseHp(player, 1, { reason: '蹈节' });
      } else {
        player.hp -= 1;
      }
    }
    if (player.dead || game.over) return;

    // ② 令一名同族角色获得此牌（含自己；没有其他同族时就给自己）
    let mates = clanMates(game, player);
    if (!mates.length) mates = [player];
    let target = mates[0];
    if (SGS.isDecider(player) && typeof game.selectTarget === 'function') {
      const probe = { name: '蹈节', type: 'skill', id: SGS.uid('daojie') };
      target = await game.selectTarget(player, probe, mates, {
        hint: '【蹈节】：请选择一名同族角色获得【' + typeName + '】。'
      }) || mates[0];
    } else {
      target = mates.find((p) => p === player) || mates[0];
    }
    if (!target || target.dead) return;
    await giveCardsFromDiscard(game, cards, target);
    // ★ 军争线索池 · 技能（正面）：蹈节令同族角色获得此牌 = 对目标有利
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'help', 1);
    }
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

  /** AI 选奇策要变的锦囊：残血先桃园，否则无中生有 */
  function pickAiQiceTrick(game, player) {
    if (player.hp < player.maxHp && player.hp <= 2 &&
        canQiceUse(game, player, 'taoyuan')) return 'taoyuan';
    if (canQiceUse(game, player, 'wuzhong')) return 'wuzhong';
    const list = normalTrickTypes().filter((t) => canQiceUse(game, player, t));
    return list.length ? list[0] : null;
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
        name: '使用牌时',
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
    }
  };

  Characters[data.id] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
