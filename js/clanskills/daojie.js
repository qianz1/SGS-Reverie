/**
 * js/clanskills/daojie.js — 宗族技【蹈节】（颍川荀氏）统一实现。
 *
 * 所有「颍川荀氏」角色（荀采 / 荀攸 / 后续同族角色）共用同一套表现：
 *   · 触发条件：每回合（所有角色每回合，resetTurnScoped 清 daoJieUsed）首次
 *     使用非伤害、非延时锦囊牌完整结算完毕后（onUseCardSettled）；
 *     伤害锦囊 = 决斗 / 南蛮入侵 / 万箭齐发 / 火攻 / 出其不意。
 *   · 代价：失去 1 点体力 或 永久失去一个自己的锁定技（player.loseSkill）。
 *     真人：先选代价类型（失去体力 / 失去一个锁定技），选技能时再选具体技能；
 *     只有一个可失去的锁定技时也照常列出；AI：体力 > 1 宁可失体力，否则
 *     失去锁定技（按角色传入的 aiLose 优先顺序）。
 *   · 效果：令一名同族角色（char.clan 相同，含自己；没有可选的同族时给自己）
 *     获得此牌（从弃牌堆取回；【奇策】等多牌素材一次性取回全部）。
 *     真人照常弹出目标选择（即使只有自己一名同族）；AI 选自己。
 *   · 飞牌：从展示区（from:'table'）飞向获得者手牌 / 角色框；必须显式传
 *     toPlayer，2v2 / 军争多人时落点才指向获得者本人（不会回退 #ai-area）。
 *   · 文字：所有同族角色共用同一套提示 / 日志文案。
 *
 * 角色侧接入（只需两处）：
 *   1) onUseCardSettled 里判定 `SGS.DaoJie.can(player, card, info)` 并调用
 *      `SGS.DaoJie.run(game, player, card, info, { locks: [...], aiLose: [...] })`
 *      （与其他「使用后」技能同时触发时，由角色先询问先后顺序）；
 *   2) skill.lost(player, name) 委托 `SGS.DaoJie.isLost(player, name)`，
 *      失去的技能按钮由 UI 隐藏（不再灰占位）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const DAMAGE_TRICKS = ['juedou', 'nanman', 'wanjian', 'huogong', 'chubuyi'];
  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  function infoOf(arg) {
    if (!arg) return {};
    return (typeof arg === 'string') ? { asType: arg } : arg;
  }

  function typeOf(card, info) {
    info = infoOf(info);
    return info.asType || (card && card.type) || '';
  }

  function trickNameOf(card, info) {
    const type = typeOf(card, info);
    return (SGS.Cards && typeof SGS.Cards.nameOf === 'function' &&
        SGS.Cards.nameOf(type)) || (card && card.name) || '';
  }

  function isDecider(player) {
    return typeof SGS.isDecider === 'function' && SGS.isDecider(player);
  }

  /** 这张牌此刻是否满足【蹈节】：拥有技能 / 每回合首次 / 非伤害非延时锦囊 */
  function can(player, card, info) {
    if (!player || player.dead) return false;
    if (typeof player.hasSkill !== 'function' || !player.hasSkill('蹈节')) return false;
    if (player.daojieUsed) return false;
    const type = typeOf(card, info);
    if (!type || !SGS.Cards.isTrick(type)) return false;
    if (SGS.Cards.isDelayed(type)) return false;
    if (DAMAGE_TRICKS.indexOf(type) >= 0) return false;
    return true;
  }

  /** 同族角色（char.clan 相同，含自己；以阵亡标记 dead 排除，不误用 hp<=0） */
  function clanMates(game, player) {
    const clan = player && player.char && player.char.clan;
    if (!clan) return [player].filter(Boolean);
    return ((game && game.players) || []).filter((p) => p && !p.dead &&
      p.char && p.char.clan === clan);
  }

  async function loseHp(game, player) {
    if (typeof game.loseHp === 'function') {
      await game.loseHp(player, 1, { reason: '蹈节' });
    } else {
      player.hp -= 1;
    }
  }

  /**
   * 完整执行一次【蹈节】。
   * @param {object} opts
   *   · locks  该角色可被【蹈节】永久失去的锁定技名（按界面列表顺序）
   *   · aiLose AI 必须失去技能时的优先顺序（可选，缺省按 locks 顺序）
   */
  async function run(game, player, card, info, opts) {
    info = infoOf(info);
    if (!can(player, card, info)) return false;
    opts = opts || {};
    player.daojieUsed = true;
    const typeName = trickNameOf(card, info);
    const allLocks = Array.isArray(opts.locks) ? opts.locks : [];
    const locks = allLocks.filter((n) =>
      typeof player.hasSkill !== 'function' || player.hasSkill(n));

    // ① 失去 1 点体力 或 永久失去一个锁定技
    let pick = 'hp';
    if (locks.length) {
      if (isDecider(player) && typeof game.askChoice === 'function') {
        pick = await game.askChoice(player, {
          name: '蹈节',
          desc: '【蹈节】：请选择一项（随后令一名同族角色获得此牌）。',
          choices: [
            { label: '失去 1 点体力', value: 'hp' },
            { label: '失去一个锁定技', value: 'skill', disabled: !locks.length }
          ]
        });
        if (pick !== 'skill') pick = 'hp';
      } else {
        pick = (player.hp > 1) ? 'hp' : 'skill';
      }
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '蹈节');

    if (pick === 'skill') {
      let which = null;
      if (isDecider(player) && typeof game.askChoice === 'function') {
        which = await game.askChoice(player, {
          name: '蹈节',
          desc: '【蹈节】：请选择要永久失去的锁定技。',
          choices: locks.map((n) => ({ label: '失去【' + n + '】', value: n }))
        });
      } else {
        const order = Array.isArray(opts.aiLose) ? opts.aiLose : locks;
        which = order.find((n) => locks.indexOf(n) >= 0) || locks[0];
      }
      if (!which || locks.indexOf(which) < 0 ||
          typeof player.loseSkill !== 'function' || !player.loseSkill(which)) {
        which = null;
      }
      if (which) {
        log('【蹈节】：' + player.name + ' 永久失去锁定技【' + which + '】。', 'sys');
        if (game.ui && typeof game.ui.refreshActions === 'function') {
          game.ui.refreshActions();
        }
      } else {
        await loseHp(game, player);
      }
    } else {
      await loseHp(game, player);
    }
    if (!player || player.dead || game.over) return false;

    // ② 令一名同族角色获得此牌（含自己；没有其他同族时就给自己）
    let mates = clanMates(game, player);
    if (!mates.length) mates = [player];
    let target = mates[0];
    if (isDecider(player) && typeof game.selectTarget === 'function') {
      const probe = { name: '蹈节', type: 'skill', id: SGS.uid('daojie') };
      target = await game.selectTarget(player, probe, mates, {
        hint: '【蹈节】：请选择一名同族角色获得【' + typeName + '】。'
      }) || mates[0];
    } else {
      target = mates.find((p) => p === player) || mates[0];
    }
    if (!target || target.dead) return false;

    // ③ 从弃牌堆取回此牌（【奇策】多牌素材全部取回）
    const cards = (Array.isArray(info.cards) && info.cards.length)
      ? info.cards.filter(Boolean) : [card].filter(Boolean);
    const pile = (game.deck && game.deck.discardPile) || [];
    const got = [];
    cards.forEach((c) => {
      if (!c) return;
      const i = pile.findIndex((x) => x && String(x.id) === String(c.id));
      if (i >= 0) got.push(pile.splice(i, 1)[0]);
    });
    if (!got.length) {
      log('【蹈节】：【' + typeName + '】已不在弃牌堆，无法获得。', 'warn');
      return false;
    }
    if (got.length > 1 && typeof game.gainCardsToHand === 'function') {
      // ★ 多张（【奇策】全部手牌素材）：与摸牌共用一次性动画（一起插入 / 叠放飞入），
      //   不再一张张串行飞牌。
      await game.gainCardsToHand(target, got);
      if (typeof game.noteHandGained === 'function') game.noteHandGained(target);
    } else {
      for (const real of got) {
        let placed = false;
        if (typeof game.presentCard === 'function') {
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
        if (typeof game.noteHandGained === 'function') game.noteHandGained(target);
      }
    }
    log('【蹈节】：' + target.name + ' 获得' +
      got.map((c) => '【' + c.name + '】').join('、') + '。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    // ★ 军争线索池 · 技能（正面）：蹈节令同族角色获得此牌 = 对目标有利
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'help', 1);
    }
    return true;
  }

  /** 技能按钮隐藏判据：本局已永久失去的技能（角色 skill.lost 直接委托这里） */
  function isLost(player, name) {
    return !!(player && (player.lostSkills || []).indexOf(name) >= 0);
  }

  SGS.DaoJie = {
    DAMAGE_TRICKS: DAMAGE_TRICKS.slice(),
    can,
    run,
    clanMates,
    isLost
  };
})(typeof window !== 'undefined' ? window : globalThis);
