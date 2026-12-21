/**
 * characters/daqiao.js
 * 【吴】大乔 —— 体力 3，女，称号「矜持之花」，双技能「国色 / 流离」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   国色（出牌阶段限一次的主动技，右下技能按钮）
 *     · 两个选项（共用一次机会，player.guoseUsed 记账；出牌阶段开始时清零）：
 *         ① 将一张 ♦ 牌当【乐不思蜀】使用（走 Tricks.use，实体的 ♦ 牌
 *            原样进目标的判定区，牌上写 asType='lebusishu'；
 *            判定区图标 / 展示区按「当作的牌」显示，牌面仍是原牌）；
 *         ② 弃置一张 ♦ 牌，并弃置**场上**（判定区）的一张【乐不思蜀】。
 *     · 「若如此做，你摸一张牌」：**两个选项都摸**（用户口径，界大乔文本）。
 *
 *   流离（当你成为【杀】的目标时）
 *     · Game.useSha() 在目标确定、牌已离手之后、防具判定 / 询问【闪】之前
 *       调 hook('liuliRedirect')；返回新目标 = 转移成功（可连锁，最多 3 次）。
 *     · 代价：弃置一张牌（手牌 + 装备区，「弃置」→ discard: true）。
 *     · 新目标：自己攻击范围内的**其他角色**，且不能是这张【杀】的使用者。
 *
 * 立绘 assets/characters/WU-DaQiao.webp；语音 WU-DaQiao_GuoSe0 / _LiuLi0
 * （文件后补，Audio.probeVoice 探测失败会静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const DIAMOND = '\u2666';   // ♦
  const LE = 'lebusishu';

  /** —— 角色数据 —— */
  const data = {
    id: 'daqiao',
    name: '大乔',
    displayName: '大乔',
    title: '矜持之花',
    faction: '吴',
    image: 'DaQiao.webp',     // → WU-DaQiao.webp
    maxHp: 3,
    avatar: '乔',
    gender: 'female'
  };

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /* ── 小工具 ────────────────────────────────────────────────── */

  /** 一张牌是不是 ♦（判定区里的转化牌也按实体牌面算） */
  function isDiamond(card) {
    return !!(card && card.suit === DIAMOND);
  }

  /** 手牌里的 ♦ + 装备区里的 ♦（技能写「牌」= 手牌 + 装备区） */
  function diamondCards(player) {
    if (!player) return [];
    const out = [];
    (player.hand || []).forEach((c) => { if (isDiamond(c)) out.push(c); });
    if (SGS.Equipment && typeof SGS.Equipment.allCards === 'function') {
      SGS.Equipment.allCards(player).forEach((c) => {
        if (isDiamond(c)) out.push(c);
      });
    }
    return out;
  }

  /** 场上（判定区）的【乐不思蜀】：{ owner, card }[] —— 手牌不算「场上」 */
  function fieldLeCards(game) {
    const out = [];
    ((game && game.players) || []).forEach((p) => {
      if (!p || p.dead) return;
      (p.delayed || []).forEach((c) => {
        if (SGS.Cards.effType(c) === LE) out.push({ owner: p, card: c });
      });
    });
    return out;
  }

  /** 还有哪些角色能成为「♦ 当【乐不思蜀】」的目标（判定区没有乐） */
  function leTargets(game, player) {
    if (!game || typeof game.listTargets !== 'function') return [];
    return game.listTargets(player, { type: LE, name: '乐不思蜀' }, LE) || [];
  }

  /** 选一张 ♦：真人点牌（手牌 / 装备区），AI 走价值最低口径 */
  async function pickDiamond(game, player, hint) {
    const pool = diamondCards(player);
    if (!pool.length) return null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const id = await game.ui.waitPick(player, game, {
        need: 1, allowEquip: true,
        filter: (c) => isDiamond(c),
        confirmLabel: '确认', cancelLabel: '取消',
        hint: hint || '【国色】：请点选一张 ♦ 牌。'
      });
      if (!id) return null;
      return pool.find((c) => String(c.id) === String(id)) || null;
    }
    // AI：挑最不值钱的那张 ♦
    const ids = (game.ai && typeof game.ai.pickDiscards === 'function')
      ? (game.ai.pickDiscards(player, player.hand.length) || []) : [];
    const rankOf = (c) => {
      const i = ids.indexOf(c.id);
      return i < 0 ? 99 : i;     // pickDiscards 越靠前越该弃
    };
    return pool.slice().sort((a, b) => rankOf(a) - rankOf(b))[0] || pool[0];
  }

  /** 弃置一张牌（「弃置」→ 进弃牌堆并记账，法箓这类因此触发） */
  async function discardAsCost(game, player, card, note) {
    if (!card) return;
    await game.presentCard(card, player, { dest: 'showcase', note: note });
    // discardConsumed 统一处理「取走 + 弃置 + 失去装备结算」
    if (typeof game.discardConsumed === 'function') {
      await game.discardConsumed(player, card, { discard: true });
    } else {
      player.removeCard(card.id);
      game.deck.discard(card);
    }
  }

  /* ── 技能实现 ────────────────────────────────────────────── */

  const skill = {
    name: '国色',
    titles: '国色 · 流离',
    desc: '国色：出牌阶段限一次，你可以选择一项：1.将一张♦牌当【乐不思蜀】使用；' +
          '2.弃置一张♦牌并弃置场上的一张【乐不思蜀】。若如此做，你摸一张牌。｜' +
          '流离：当你成为【杀】的目标时，你可以弃置一张牌并将此【杀】转移给你' +
          '攻击范围内的一名其他角色（不能是此【杀】的使用者）。',
    active: true,

    actions: [
      {
        name: '国色',
        scenes: ['play'],
        once: false,        // 「出牌阶段限一次」由 player.guoseUsed 管
        announce: false,    // 真正执行（选完牌 / 目标）之后再播，取消不响
        usable(player, scene, game) {
          if (!player || player.dead || player.guoseUsed) return false;
          if (!diamondCards(player).length) return false;
          // ① 还有能把乐放到谁头上；② 场上还有乐可以拆
          return leTargets(game, player).length > 0 ||
            fieldLeCards(game).length > 0;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '国色', scene, game)) return null;
          // 队友（含自己）判定区的乐 → 先拆掉；否则往敌人头上贴乐
          const le = fieldLeCards(game);
          const allyLe = le.some((e) => e.owner === player ||
            (typeof SGS.aiAlly === 'function'
              ? SGS.aiAlly(game, player, e.owner)
              : (game.teamMode && game.isTeammate(player, e.owner))));
          if (allyLe) return '国色';
          const targets = leTargets(game, player)
            .filter((p) => (game.ai && typeof game.ai.isEnemy === 'function')
              ? game.ai.isEnemy(player, p)
              : (!game.teamMode || !game.isTeammate(player, p)));
          return targets.length ? '国色' : null;
        },
        async run(game, player) {
          const canUse = leTargets(game, player).length > 0;
          const le = fieldLeCards(game);
          if (!canUse && !le.length) {
            log('【国色】：没有可指定的角色，场上也没有【乐不思蜀】。', 'warn');
            return false;
          }
          // AI：队友（含自己）判定区的乐优先拆掉，否则往敌人头上贴
          const allyLe = le.filter((e) => e.owner === player ||
            (typeof SGS.aiAlly === 'function'
              ? SGS.aiAlly(game, player, e.owner)
              : (game.teamMode && game.isTeammate(player, e.owner))));
          let choice = null;
          if (!SGS.isDecider(player)) {
            choice = (allyLe.length && le.length) ? 'remove'
              : (canUse ? 'use' : (le.length ? 'remove' : null));
          } else {
            choice = await game.askChoice(player, {
              name: '国色',
              desc: '【国色】：请选择一项（发动后你摸一张牌）。',
              choices: [
                { label: '将一张♦牌当【乐不思蜀】使用', value: 'use',
                  disabled: !canUse },
                { label: '弃置一张♦牌，弃置场上的一张【乐不思蜀】',
                  value: 'remove', disabled: !le.length }
              ]
            });
          }
          if (!choice) {
            log(player.name + ' 放弃发动【国色】。', 'sys');
            return false;
          }

          if (choice === 'use') {
            const real = await pickDiamond(game, player,
              '【国色】：请点选一张 ♦ 牌，当【乐不思蜀】使用。');
            if (!real) return false;
            // ★ 实体牌进判定区时带上「当作的牌」标记：牌面仍是原牌，
            //   判定阶段 / 判定区图标 / 拆顺面板都按【乐不思蜀】读。
            real.asType = LE;
            real.asName = '乐不思蜀';
            const asCard = Object.assign({}, real, {
              type: LE, name: '乐不思蜀', category: 'trick',
              equipment: null, equip: null
            });
            if (typeof game.announceSkill === 'function') {
              game.announceSkill(player, '国色');
            }
            const ok = await SGS.Tricks.use(game, player, asCard, {
              realCard: real, asName: '乐不思蜀', asType: LE,
              skillName: '国色'
            });
            if (!ok) {
              // 取消选目标 / 被规则拒绝：牌还在手里，把转化标记撤掉
              delete real.asType;
              delete real.asName;
              return false;
            }
            player.guoseUsed = true;
          } else {
            const cost = await pickDiamond(game, player,
              '【国色】：请点选一张 ♦ 牌弃置。');
            if (!cost) return false;
            let target = le[0];
            if (le.length > 1) {
              if (!SGS.isDecider(player)) {
                // AI：优先拆队友 / 自己判定区的乐
                target = allyLe[0] || le[0];
              } else {
                const picked = await game.askChoice(player, {
                  name: '国色',
                  desc: '【国色】：弃置场上的一张【乐不思蜀】，请选择目标。',
                  choices: le.map((e, i) => ({
                    label: e.owner.name + ' 判定区的【乐不思蜀】',
                    value: String(i)
                  }))
                });
                if (picked == null) return false;
                target = le[Number(picked)] || le[0];
              }
            }
            player.guoseUsed = true;
            if (typeof game.announceSkill === 'function') {
              game.announceSkill(player, '国色');
            }
            log(player.name + ' 发动【国色】：弃置一张 ♦ 牌，并弃置 ' +
              target.owner.name + ' 判定区的【乐不思蜀】。', 'sys');
            await discardAsCost(game, player, cost, '国色弃置');
            // 判定区取牌走统一入口（会顺手清掉 asType）
            const taken = (SGS.Zones && typeof SGS.Zones.take === 'function')
              ? SGS.Zones.take(target.owner, target.card.id) : null;
            const card = (taken && taken.card) || target.card;
            game.deck.discard(card);
            if (typeof game.noteDiscards === 'function') {
              await game.noteDiscards(target.owner, [card]);
            }
            log(target.owner.name + ' 判定区的【乐不思蜀】被弃置。', 'sys');
            // ★ 军争线索池 · 技能（正面）：拆场上判定区的【乐不思蜀】= 替目标解控
            if (typeof game.noteIdentityTell === 'function') {
              game.noteIdentityTell(player, target.owner, 'help', 1);
            }
          }

          // ★ 若如此做，你摸一张牌（两个选项都摸）
          const got = await game.drawCards(player, 1);
          log(player.name + '【国色】摸 ' + got.length + ' 张牌。', 'sys');
          if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
          return true;
        }
      }
    ],

    /* ── 流离：把【杀】转移给攻击范围内的其他角色 ─────────────── */

    async liuliRedirect(player, game, attacker, card, name) {
      if (!player || player.dead || game.over) return null;
      // 代价：至少一张牌（手牌 + 装备区）
      const pool = (SGS.Zones && typeof SGS.Zones.conversionCards === 'function')
        ? SGS.Zones.conversionCards(player).map((e) => e.card)
        : (player.hand || []).slice();
      if (!pool.length) return null;
      const valid = liuliTargets(game, player, attacker);
      if (!valid.length) return null;

      const armor = SGS.Equipment && SGS.Equipment.attackRange
        ? SGS.Equipment.attackRange(player) : 1;
      const yes = await game.askOptional(player, {
        name: '流离', context: 'liuli',
        desc: '【流离】：你成为' + (attacker ? attacker.name : '其他角色') +
          '的【' + (name || '杀') + '】的目标，是否弃置一张牌，将此【' +
          (name || '杀') + '】转移给你攻击范围内（' + armor + '）的其他角色？',
        yes: '发动【流离】', no: '不发动'
      });
      if (!yes) return null;

      // ① 选新目标（不能是使用者，且不能是自己）
      let target = null;
      if (SGS.isDecider(player) && game.ui &&
          typeof game.selectTarget === 'function') {
        target = await game.selectTarget(player,
          { name: '流离', type: 'skill', id: SGS.uid('liuli') }, valid, {
            hint: '【流离】：请选择一名其他角色，这张【' + (name || '杀') +
              '】将转移给他。',
            cancelLabel: '取消'
          });
      } else {
        // AI：优先甩给敌方（1v1 没有第三方时根本进不来）；
        // 军争内奸场上还有别人时不会把主公当甩锅目标
        target = valid.find((p) => (game.ai && typeof game.ai.isEnemy === 'function')
          ? game.ai.isEnemy(player, p)
          : (!game.teamMode || !game.isTeammate(player, p))) ||
          valid[0];
      }
      if (!target) return null;

      // ② 弃置一张牌（手牌 + 装备区；「弃置」→ discard: true）
      let cost = null;
      if (SGS.isDecider(player) && game.ui &&
          typeof game.ui.waitPick === 'function') {
        const id = await game.ui.waitPick(player, game, {
          need: 1, allowEquip: true,
          confirmLabel: '转移', cancelLabel: '取消',
          hint: '【流离】：请点选一张牌弃置（手牌或装备牌），' +
            '然后这张【' + (name || '杀') + '】转移给 ' + target.name + '。'
        });
        if (!id) return null;
        cost = pool.find((c) => String(c.id) === String(id)) || null;
      } else {
        const ids = (game.ai && typeof game.ai.pickDiscards === 'function')
          ? (game.ai.pickDiscards(player, player.hand.length) || []) : [];
        cost = pool.slice().sort((a, b) => {
          const ia = ids.indexOf(a.id), ib = ids.indexOf(b.id);
          return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        })[0] || pool[0];
      }
      if (!cost) return null;

      if (typeof game.announceSkill === 'function') {
        game.announceSkill(player, '流离');
      }
      await discardAsCost(game, player, cost, '流离弃置');
      log(player.name + ' 发动【流离】：弃置【' + cost.name + '】，将【' +
        (name || '杀') + '】转移给 ' + target.name + '。', 'sys');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(200);
      return target;
    }
  };

  /**
   * 【流离】的合法新目标：自己攻击范围内的其他角色，不能是【杀】的使用者，
   * 也不能是自己；阵亡 / 不能成为目标的（【空城】等）同样排除。
   */
  function liuliTargets(game, player, attacker) {
    if (!game || !player) return [];
    const range = (SGS.Equipment && SGS.Equipment.attackRange)
      ? SGS.Equipment.attackRange(player) : 1;
    return (game.players || []).filter((p) => {
      if (!p || p === player || p === attacker || p.dead || p.isDead()) return false;
      if (typeof game.distance === 'function' && game.distance(player, p) > range) {
        return false;
      }
      if (typeof p.hook === 'function' &&
          p.hook('cannotBeTarget', game, player, { type: 'sha' }, 'sha')) {
        return false;
      }
      return true;
    });
  }

  Characters.daqiao = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
