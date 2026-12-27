/**
 * ddz.js — 斗地主模式的专属技能与模式工具（飞扬 / 跋扈 / 共苦）
 *
 * 设计要点：
 *   · 这三条技能**不属于任何武将**，而是跟身份绑定的「模式技能」：
 *     地主 = 飞扬 + 跋扈，农民 = 共苦。角色文件一律不动，玩家切换模式
 *     不会污染 char.skill（同一武将可能同时在别的对局里当普通角色）。
 *   · 载体是 Player.modeSkills（技能名数组），钩子由 Player.hook() 在
 *     「角色自己没实现」时回落到这里，保证角色原有的同名钩子优先。
 *   · 数值型加成（摸牌 +1 / 杀次数 +1）由 Player / Game 显式读取
 *     SGS.modeSkillNum()，不走钩子链，避免和角色技能互相覆盖。
 *
 * 身份约定：
 *   地主 = 一号位（team 'A'），农民 = 二 / 三号位（team 'B'）。
 *   阵营（team）沿用 2v2 的 A / B，因此 isTeammate / wipedTeam /
 *   队友手牌互看 / 拆顺目标口径全部自动复用，不需要另写一套。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  /** 身份字样（角色框右上角 / 日志 / 结算） */
  SGS.DDZ_ROLE_NAME = { landlord: '地主', farmer: '农民' };
  SGS.ddzRoleName = function (role) {
    return SGS.DDZ_ROLE_NAME[role] || '农民';
  };

  /* ------------------------------------------------------------------ *
   * 弃置自己的牌（飞扬用）
   * ------------------------------------------------------------------ */

  /**
   * 弃置自己「牌」区的若干张牌。
   * ★ 描述写的是「弃置两张牌」而不是「两张手牌」，所以素材 = 手牌区 + 装备区
   *   四槽（SGS.Zones 的统一口径，不含判定区 —— 要被清掉的正是判定区）。
   *   离场统一走 Game.discardConsumed()：装备区的牌照常结算「失去装备」
   *   （【枭姬】摸两张 / 【白银狮子】回血）。
   * 不合法 / 不存在的 id 自动忽略。
   */
  async function discardOwnCards(game, player, ids, note) {
    const cards = [];
    (ids || []).forEach((id) => {
      if (!id || cards.some((c) => String(c.id) === String(id))) return;
      const entry = (SGS.Zones && typeof SGS.Zones.findConversionCard === 'function')
        ? SGS.Zones.findConversionCard(player, id) : null;
      const card = entry && entry.card
        ? entry.card
        : (player.hand || []).find((c) => c && String(c.id) === String(id));
      if (card) cards.push(card);
    });
    for (const card of cards) {
      if (game && typeof game.presentCard === 'function') {
        await game.presentCard(card, player, { dest: 'showcase', note: note || '弃置' });
      }
    }
    for (const card of cards) {
      if (game && typeof game.discardConsumed === 'function') {
        await game.discardConsumed(player, card, { discard: true });
      } else {
        const removed = (typeof player.removeCard === 'function')
          ? player.removeCard(card.id) : null;
        if (removed && game && game.deck && typeof game.deck.discard === 'function') {
          game.deck.discard(removed);
        }
      }
    }
    return cards.length;
  }

  /**
   * AI 的支付素材：先扔手牌里最没用的（复用 ai.pickDiscards 的估值），
   * 手牌不够再拆装备区 —— 顺序 -1 马 → +1 马 → 防具 → 武器（武器最值钱）。
   */
  const AI_EQUIP_ORDER = ['horseMinus', 'horsePlus', 'armor', 'weapon'];
  function aiPayIds(game, player, n) {
    const ids = [];
    const push = (id) => {
      if (id && ids.length < n && ids.indexOf(id) < 0) ids.push(id);
    };
    const ai = game && game.ai;
    if (ai && typeof ai.pickDiscards === 'function') {
      const handN = Math.min(n, (player.hand || []).length);
      const picked = handN > 0 ? ai.pickDiscards(player, handN) : [];
      (Array.isArray(picked) ? picked : (picked ? [picked] : [])).forEach(push);
    }
    if (ids.length < n) {
      const equips = player.equips || {};
      AI_EQUIP_ORDER.forEach((k) => push(equips[k] && equips[k].id));
    }
    return ids.slice(0, n);
  }

  /* ------------------------------------------------------------------ *
   * 模式技能定义
   * ------------------------------------------------------------------ */

  const MODE_SKILLS = SGS.ModeSkills = {
    /**
     * 飞扬（地主）
     *   判定阶段开始时，若判定区有牌，可以弃置两张牌，然后弃置判定区
     *   里的所有牌 —— 相当于用两张牌把乐 / 兵 / 闪电一次性清掉。
     *   ★ 支付的两张是「牌」而不是「手牌」：手牌区 + 装备区四槽都算，
     *     判定区的牌本身不算支付素材（那是要被弃置的对象）。
     */
    飞扬: {
      name: '飞扬',
      desc: '判定阶段开始时，若你判定区有牌，则你可以弃置两张牌，然后弃置判定区所有牌。',
      optional: true,
      async onJudgeStart(player, game) {
        if (!player || player.dead) return 0;
        const delayed = (player.delayed || []).slice();
        if (!delayed.length) return 0;
        // ★ 素材 = 手牌 + 装备区（不含判定区）
        const poolOf = () => ((SGS.Zones && typeof SGS.Zones.disposable === 'function')
          ? SGS.Zones.disposable(player)
          : (player.hand || []).map((c) => ({ id: c.id, card: c })));
        if (poolOf().length < 2) {
          if (SGS.log) {
            SGS.log(player.name + ' 判定区有 ' + delayed.length +
              ' 张牌，但手牌与装备牌不足两张，无法发动【飞扬】。', 'sys');
          }
          return 0;
        }
        const yes = await game.askOptional(player, {
          name: '飞扬', context: 'feiyang',
          desc: '【飞扬】：你的判定区有 ' + delayed.length +
            ' 张牌，是否弃置两张牌（手牌或装备牌），然后弃置判定区所有牌？',
          yes: '发动', no: '不发动'
        });
        if (!yes) {
          if (SGS.log) SGS.log(player.name + ' 放弃发动【飞扬】。', 'sys');
          return 0;
        }
        // 选两张牌：真人点手牌区 / 装备区，AI 按「最没用的两张」自动挑
        let ids = [];
        if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
          ids = await game.ui.waitPick(player, game, {
            need: 2,
            allowEquip: true,
            confirmLabel: '弃置',
            hint: '【飞扬】：请点选两张牌弃置（手牌或装备区），弃完后判定区的牌全部进弃牌堆。'
          });
        } else {
          ids = aiPayIds(game, player, 2);
        }
        if (!Array.isArray(ids)) ids = ids ? [ids] : [];
        ids = ids.slice(0, 2);
        while (ids.length < 2) {
          const spare = poolOf().find((e) => e && ids.indexOf(e.id) < 0);
          if (!spare) break;
          ids.push(spare.id);
        }
        const n = await discardOwnCards(game, player, ids, '飞扬弃置');
        if (SGS.log) {
          SGS.log(player.name + ' 发动【飞扬】，弃置 ' + n + ' 张牌。', 'sys');
        }
        // ★ 弃置后手牌可能正好剩 1 张 →【和衷】/【伤逝】这类「手牌数变化」
        //   的询问已登记在延后队列里。这里必须先等它问完再继续：否则和衷/
        //   伤逝的面板会和后面清判定区 / 无懈 / 摸牌的面板抢同一个 pending，
        //   被覆盖的那条 Promise 永远悬着，延后队列卡死，之后所有选牌 / 弃牌
        //   都停在「等待中」（地主点了【飞扬】就卡住的根因）。
        if (typeof game.waitHandBelowXSettled === 'function') {
          await game.waitHandBelowXSettled();
        } else if (typeof game.handBelowXSettled === 'function') {
          await game.handBelowXSettled();
        }
        // 判定区所有牌一并弃置（闪电也直接进弃牌堆，不再往下家传）
        const judgeCards = (player.delayed || []).slice();
        for (const card of judgeCards) {
          if (game && typeof game.presentCard === 'function') {
            await game.presentCard(card, player, { dest: 'showcase', note: '飞扬弃置' });
          }
        }
        for (const card of judgeCards) {
          const idx = (player.delayed || []).indexOf(card);
          if (idx < 0) continue;
          player.delayed.splice(idx, 1);
          if (game.deck && typeof game.deck.discard === 'function') game.deck.discard(card);
        }
        if (SGS.log && judgeCards.length) {
          SGS.log('【飞扬】弃置了 ' + player.name + ' 判定区的 ' +
            judgeCards.map((c) => '【' + c.name + '】').join('') + '。', 'warn');
        }
        game.ui.render(game);
        return judgeCards.length;
      }
    },

    /**
     * 跋扈（地主，锁定技）
     *   准备阶段多摸一张（描述里的「准备阶段摸牌数 +1」在本引擎里就落在
     *   准备阶段的额外摸牌上），出牌阶段【杀】的次数上限 +1。
     *   数值加成由 Player.shaLimit() / SGS.modeSkillNum 读取。
     */
    跋扈: {
      name: '跋扈',
      desc: '锁定技，你准备阶段摸牌数、出牌阶段使用【杀】的限制次数+1。',
      drawBonus: 0,          // 摸牌阶段不加（额外的 1 张在准备阶段摸）
      shaBonus: 1,
      async onPrepare(player, game) {
        if (!player || player.dead) return;
        if (SGS.log) SGS.log(player.name + '【跋扈】准备阶段额外摸一张牌。', 'sys');
        if (game && typeof game.drawCards === 'function') await game.drawCards(player, 1);
      }
    },

    /**
     * 共苦（农民）
     *   农民队友阵亡后，选择「摸两张牌」或「回复 1 点体力」。
     *   由 Game.onDeath() 在队友阵亡结算后调用（只对仍存活的农民）。
     */
    共苦: {
      name: '共苦',
      desc: '当农民队友阵亡后，你选择一项：1.摸两张牌；2.回复1点体力。',
      async onMateDeath(player, game, dead) {
        if (!player || player.dead) return null;
        const choice = await game.askChoice(player, {
          name: '共苦',
          desc: '【共苦】：' + ((dead && dead.name) || '队友') +
            ' 阵亡，请选择一项。',
          choices: [
            { label: '摸两张牌', value: 'draw' },
            { label: '回复1点体力', value: 'heal' }
          ]
        });
        if (choice === 'heal') {
          const gained = (typeof game.healPlayer === 'function')
            ? await game.healPlayer(player, 1) : 0;
          if (SGS.log) {
            SGS.log(player.name + '【共苦】回复 ' + (gained || 0) + ' 点体力。', 'sys');
          }
        } else {
          if (SGS.log) SGS.log(player.name + '【共苦】摸两张牌。', 'sys');
          if (typeof game.drawCards === 'function') await game.drawCards(player, 2);
        }
        game.ui.render(game);
        return choice;
      }
    }
  };

  /* ------------------------------------------------------------------ *
   * 查询入口
   * ------------------------------------------------------------------ */

  /** 某个模式技能定义（玩家没这个技能时返回 null） */
  SGS.modeSkillOf = function (player, name) {
    if (!player || !name) return null;
    const list = player.modeSkills || [];
    if (list.indexOf(name) < 0) return null;
    return MODE_SKILLS[name] || null;
  };

  /**
   * 模式技能的钩子实现：角色自己没实现该钩子时由 Player.hook() 回落调用。
   * 参数顺序与角色技能一致：第一个参数恒为玩家本人。
   */
  SGS.modeSkillHook = function (player, hookName) {
    const list = (player && player.modeSkills) || [];
    for (const name of list) {
      const def = MODE_SKILLS[name];
      if (def && typeof def[hookName] === 'function') {
        return def[hookName];
      }
    }
    return null;
  };

  /** 数值加成求和（shaBonus / drawBonus …） */
  SGS.modeSkillNum = function (player, key) {
    const list = (player && player.modeSkills) || [];
    let n = 0;
    list.forEach((name) => {
      const def = MODE_SKILLS[name];
      if (def && typeof def[key] === 'number') n += def[key];
    });
    return n;
  };

  /** 模式技能列表（供角色信息浮层逐条显示） */
  SGS.modeSkillViews = function (player) {
    const list = (player && player.modeSkills) || [];
    return list.map((name) => MODE_SKILLS[name]).filter(Boolean);
  };
})(typeof window !== 'undefined' ? window : globalThis);
