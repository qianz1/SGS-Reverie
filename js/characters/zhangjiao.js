/**
 * characters/zhangjiao.js
 * 【群】张角 —— 体力 3，男，称号「天公将军」，技能「雷击 / 鬼道 / 黄天」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   雷击（当你使用或打出【闪】或使用【闪电】时，可以判定）
 *     · 触发时机由 Game 统一通知（onUseOrPlayCard）：
 *         - 使用 / 打出【闪】：Game.useSha / Tricks.resolveAOE 在闪响应
 *           结算后调用（实体闪、八卦阵等虚拟闪都算；【无双】多张闪分别触发）；
 *         - 使用【闪电】：Tricks.use 在闪电置入判定区后调用。
 *     · 若结果为 ♠：可以对一名角色造成 2 点雷电伤害；
 *       ♣：回复 1 点体力，并可以对一名角色造成 1 点雷电伤害。
 *     · 伤害来源恒为张角，雷电伤害走 Game.damage（可触发铁索传导）。
 *     · 「可以」：真人每次询问（顶栏「雷击 / 鬼道自动发动」可勾选跳过）；
 *       AI 自动发动。
 *
 *   鬼道（当一张判定牌生效前，可以打出一张黑色牌替换之）
 *     · modifyJudge 钩子：任意角色判定（含八卦阵 / 乐 / 兵 / 闪电 / 雷击…）
 *       生效前，张角可用手牌或装备区的一张**黑色牌**替换判定牌。
 *     · 被替换下来的原判定牌收入张角手牌（Judge.run 支持 `{card, takeOld}`
 *       返回值，旧牌从展示区 / 弃牌堆移出后进入张角手牌）。
 *     · 打出的黑色牌若为 ♠2~9，张角摸一张牌。
 *
 *   黄天（主公技；仅张角为 `SGS.isLord` 时生效）
 *     · 其他群势力角色的**出牌阶段限一次**，可以交给张角一张【闪】或
 *       ♠手牌（只能是手牌，不能是装备区的牌）。
 *     · 实现为张角 skill 的 `guestActions`：其他群势力角色在自己的
 *       出牌阶段能通过统一主动技入口（SGS.findSkillAction /
 *       availableSkillActions / Game.useSkillAction）发动；UI 把这枚按钮
 *       单独渲染在手牌区右上方（与判定区标记同一行，见 ui.js
 *       syncHuangtianUI + #huangtian-btn），不挤占右下角技能栏。
 *     · 每名群势力角色自己的出牌阶段限一次：player.huangtianUsed
 *       （resetPlayScoped 清；联机快照 TURN_STATE_FLAGS 同步）。
 *
 * 立绘 assets/characters/QUN-ZhangJiao.webp（先按命名预设，素材后补）；
 * 语音 QUN-ZhangJiao_LeiJi0 / _GuiDao0 / _HuangTian0（缺失时静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const SPADE = '\u2660';   // ♠
  const CLUB = '\u2663';    // ♣
  const FACTION = '群';

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /** —— 角色数据 —— */
  const data = {
    id: 'zhangjiao',
    name: '张角',
    displayName: '张角',
    title: '天公将军',
    faction: '群',
    image: 'ZhangJiao.webp',    // → QUN-ZhangJiao.webp
    maxHp: 3,
    avatar: '角',
    gender: 'male'
  };

  /* ── 小工具 ────────────────────────────────────────────────── */

  function isAlly(game, player, who) {
    if (!who) return false;
    if (who === player) return true;
    // ★ 军争：按 AI 推断（不透视暗置身份）；其他模式仍按真实阵营
    if (typeof SGS.aiAlly === 'function') return !!SGS.aiAlly(game, player, who);
    return !!(game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(player, who));
  }

  function isBlack(card) {
    if (!card) return false;
    if (card.color) return card.color === 'black';
    return card.suit === SPADE || card.suit === CLUB;
  }

  function cardText(card) {
    if (!card) return '';
    return (card.suit || '') + (card.rank || '') +
      (card.name ? '【' + card.name + '】' : '');
  }

  /** 手牌 + 装备区里所有黑色牌（【鬼道】「打出一张黑色牌」） */
  function blackPool(player) {
    const entries = (SGS.Zones && typeof SGS.Zones.conversionCards === 'function')
      ? SGS.Zones.conversionCards(player)
      : (player.hand || []).map((c) => ({ card: c, zone: 'hand' }));
    return entries.map((e) => e.card).filter((c) => c && isBlack(c));
  }

  /* ── 雷击 ─────────────────────────────────────────────────── */

  /** 选一名角色造成雷电伤害（真人可取消 = 放弃伤害；AI 只打敌方） */
  async function pickThunderTarget(game, player, dmg, hint) {
    const pool = (game.players || []).filter((p) => p && !p.isDead());
    if (!pool.length) return null;
    if (!SGS.isDecider(player)) {
      const foes = pool.filter((p) => p !== player && !isAlly(game, player, p));
      if (!foes.length) return null;
      return foes.slice().sort((a, b) => (a.hp || 0) - (b.hp || 0))[0];
    }
    const probe = { name: '雷击', type: 'skill', id: SGS.uid('leiji') };
    return await game.selectTarget(player, probe, pool, {
      hint: hint || '【雷击】：请选择一名角色，对其造成 ' + dmg + ' 点雷电伤害。',
      cancelLabel: '放弃伤害'
    });
  }

  async function leiJi(game, player) {
    if (!player || player.dead || game.over) return;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('雷击')) return;
    // 「可以」：真人默认每次询问（顶栏勾选「雷击 / 鬼道自动发动」可跳过）
    if (SGS.isDecider(player) && !SGS.skillAutoEnabled('雷击')) {
      const yes = await game.askOptional(player, {
        name: '雷击', context: 'leiji',
        desc: '【雷击】：是否进行判定？（♠ → 对一名角色造成 2 点雷电伤害；' +
          '♣ → 回复 1 点体力并可以对一名角色造成 1 点雷电伤害）',
        yes: '发动【雷击】', no: '不发动'
      });
      if (!yes) {
        log(player.name + ' 放弃发动【雷击】。', 'sys');
        return;
      }
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '雷击');
    log(player.name + ' 发动【雷击】，进行判定。', 'sys');
    const jr = await SGS.Judge.run(game, player, {
      reason: '雷击',
      isEffective: (c) => {
        const suit = c && c.suit;
        return suit === SPADE || suit === CLUB;
      }
    });
    if (!jr) return;
    const res = jr.result || {};
    const suit = res.suit || (jr.card && jr.card.suit) || '';

    if (suit === SPADE) {
      log('【雷击】：判定为♠，' + player.name + ' 可以对一名角色造成 2 点雷电伤害。', 'sys');
      const target = await pickThunderTarget(game, player, 2,
        '【雷击】：判定为♠，请选择一名角色，对其造成 2 点雷电伤害。');
      if (target) {
        log(player.name + ' 对 ' + target.name + ' 造成 2 点雷电伤害（【雷击】）。', 'thunder');
        // ★ 军争线索池 · 技能（负面）：雷击对目标造成伤害 = 敌对线索
        if (typeof game.noteIdentityTell === 'function') {
          game.noteIdentityTell(player, target, 'hurt', 1);
        }
        await game.damage(target, player, 2, 'thunder');
      } else {
        log('【雷击】：' + player.name + ' 放弃造成伤害。', 'sys');
      }
      return;
    }
    if (suit === CLUB) {
      log('【雷击】：判定为♣，' + player.name + ' 回复 1 点体力。', 'heal');
      if ((player.hp || 0) < (player.maxHp || 0) &&
          typeof game.healPlayer === 'function') {
        await game.healPlayer(player, 1);
        log(player.name + ' 回复 1 点体力，至 ' + player.hp + '/' + player.maxHp + '。', 'heal');
      } else {
        log(player.name + ' 体力已满，无需回复。', 'sys');
      }
      if (game.over || player.dead) return;
      const target = await pickThunderTarget(game, player, 1,
        '【雷击】：判定为♣，可以对一名角色造成 1 点雷电伤害（可取消）。');
      if (target) {
        log(player.name + ' 对 ' + target.name + ' 造成 1 点雷电伤害（【雷击】）。', 'thunder');
        // ★ 军争线索池 · 技能（负面）：雷击对目标造成伤害 = 敌对线索
        if (typeof game.noteIdentityTell === 'function') {
          game.noteIdentityTell(player, target, 'hurt', 1);
        }
        await game.damage(target, player, 1, 'thunder');
      }
      return;
    }
    log('【雷击】：判定结果为' + (SGS.Judge && SGS.Judge.colorName
      ? SGS.Judge.colorName(res) : (jr.color === 'red' ? '红色' : '黑色')) +
      '，没有额外效果。', 'sys');
  }

  /* ── 鬼道 ─────────────────────────────────────────────────── */

  /** 候选黑色牌：AI 眼里最不值钱的先扔（手牌按价值表，装备区最后） */
  function judgeCandidates(game, player) {
    const pool = blackPool(player);
    const hand = (player.hand || []).filter(isBlack);
    const ai = game && game.ai;
    if (!ai || typeof ai.pickDiscards !== 'function' || !hand.length) return pool;
    const ids = ai.pickDiscards(player, player.hand.length) || [];
    const ranked = [];
    ids.forEach((id) => {
      const c = pool.find((x) => String(x.id) === String(id));
      if (c && ranked.indexOf(c) < 0) ranked.push(c);
    });
    pool.forEach((c) => { if (ranked.indexOf(c) < 0) ranked.push(c); });
    return ranked;
  }

  /** 【鬼道】AI 判断：该不该改判、改成哪张黑色牌 */
  function aiJudgePick(game, player, judged, card, ctx) {
    const cands = judgeCandidates(game, player);
    if (!cands.length) return null;
    const reason = (ctx && ctx.reason) || '';
    const eff = (c) => (ctx && typeof ctx.isEffective === 'function')
      ? !!ctx.isEffective(c, SGS.Judge.colorOf(c)) : false;
    const curEff = (ctx && typeof ctx.current === 'boolean') ? ctx.current : eff(card);
    const ally = isAlly(game, player, judged);
    const resultSuit = (ctx && ctx.result && ctx.result.suit) ||
      (card && card.suit) || '';

    // 自己的【雷击】判定：尽量改成 ♠（2 点伤害），没有 ♠ 再考虑 ♣
    if (reason === '雷击') {
      if (judged !== player) return null;
      if (resultSuit === SPADE) return null;
      const spade = cands.find((c) => c.suit === SPADE &&
          /^[2-9]$/.test(String(c.rank || ''))) ||
        cands.find((c) => c.suit === SPADE);
      if (spade) return spade;
      if (resultSuit !== CLUB) return cands.find((c) => c.suit === CLUB) || null;
      return null;
    }

    // 队友的【洛神】：红色（失效）→ 改成黑色
    if (reason === '洛神') {
      if (!ally || curEff) return null;
      return cands.find((c) => !eff(c)) || null;
    }

    // 乐不思蜀 / 兵粮寸断 / 闪电：按阵营决定想不想让它生效
    if (['乐不思蜀', '兵粮寸断', '闪电'].indexOf(reason) >= 0) {
      const want = !ally;
      if (curEff === want) return null;
      return cands.find((c) => eff(c) === want) || null;
    }

    // 敌方八卦阵：判定红色（生效）时用黑色牌改成失效；帮不了队友
    if (reason === '八卦阵') {
      if (ally || !curEff) return null;
      return cands.find((c) => !eff(c)) || null;
    }
    return null;
  }

  async function pickBlackCard(game, player, aiPick) {
    const pool = blackPool(player);
    if (!pool.length) return null;
    if (aiPick) return aiPick;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const byId = {};
      pool.forEach((c) => { byId[String(c.id)] = c; });
      const ids = await game.ui.waitPick(player, game, {
        need: 1, allowEquip: true,
        filter: (c) => !!c && isBlack(c) && !!byId[String(c.id)],
        confirmLabel: '打出改判', cancelLabel: '不发动',
        hint: '【鬼道】：请点选一张黑色牌（手牌或装备区）打出，代替当前的判定牌。'
      });
      const id = Array.isArray(ids) ? ids[0] : ids;
      if (!id) return null;
      return byId[String(id)] || null;
    }
    return pool[0];
  }

  async function commitGuidao(game, player, picked) {
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '鬼道');
    log(player.name + ' 发动【鬼道】，打出' + cardText(picked) +
      '代替判定牌（被替换的判定牌收入手牌）。', 'sys');
    await game.presentCard(picked, player, {
      dest: 'showcase', note: '鬼道改判'
    });
    await game.discardConsumed(player, picked);
    // ♠2~9：摸一张牌
    if (picked.suit === SPADE && /^[2-9]$/.test(String(picked.rank || ''))) {
      const got = await game.drawCards(player, 1);
      log('【鬼道】：打出的牌为♠' + picked.rank + '，' + player.name +
        ' 摸 ' + got.length + ' 张牌。', 'sys');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    // 返回包装：Judge.run 把被替换下来的旧判定牌交给张角（takeOld）
    return { card: picked, takeOld: player };
  }

  /* ── 黄天（主公技 / guestActions） ─────────────────────────── */

  function lordOwner(game, player) {
    return ((game && game.players) || []).find((p) =>
      p && p !== player && !p.isDead() && p.char &&
      p.char.id === 'zhangjiao' && SGS.isLord(p)) || null;
  }

  function huangtianCards(player) {
    return ((player && player.hand) || []).filter((c) =>
      c && (c.type === 'shan' || c.suit === SPADE));
  }

  function canHuangtian(player, scene, game) {
    if (!player || player.dead || !game || game.over) return false;
    if (scene !== 'play') return false;
    if (game.phase && game.phase !== 'play') return false;
    if (game.actor && game.actor !== player) return false;
    if (!player.char || player.char.faction !== FACTION) return false;
    if (player.char.id === 'zhangjiao') return false;
    if (player.huangtianUsed) return false;
    const lord = lordOwner(game, player);
    if (!lord) return false;
    if (!huangtianCards(player).length) return false;
    if (!SGS.isDecider(player)) {
      // AI：只在张角是队友（2v2）时才把牌交给他
      const allied = !!(typeof SGS.aiAlly === 'function'
        ? SGS.aiAlly(game, player, lord)
        : (game.teamMode && typeof game.isTeammate === 'function' &&
          game.isTeammate(player, lord)));
      if (!allied) return false;
    }
    return true;
  }

  async function runHuangtian(game, player, scene) {
    if (!canHuangtian(player, scene || 'play', game)) return false;
    const lord = lordOwner(game, player);
    if (!lord) return false;
    const pool = huangtianCards(player);
    let picked = null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const ids = await game.ui.waitPick(player, game, {
        need: 1, allowEquip: false,
        filter: (c) => !!c && pool.some((x) => String(x.id) === String(c.id)),
        confirmLabel: '交给张角', cancelLabel: '取消',
        hint: '【黄天】：请点选一张手牌（【闪】或♠牌）交给 ' + lord.name + '。'
      });
      const id = Array.isArray(ids) ? ids[0] : ids;
      if (!id) return false;
      picked = pool.find((x) => String(x.id) === String(id)) || null;
    } else {
      const ids = (game.ai && typeof game.ai.pickDiscards === 'function')
        ? (game.ai.pickDiscards(player, player.hand.length) || []) : [];
      picked = ids.map((id) => pool.find((x) => String(x.id) === String(id)))
        .find(Boolean) || pool[0];
    }
    if (!picked) return false;
    player.huangtianUsed = true;
    if (typeof game.announceSkill === 'function') game.announceSkill(lord, '黄天');
    log(player.name + ' 发动【黄天】，将' + cardText(picked) +
      '交给 ' + lord.name + '。', 'sys');
    await game.presentCard(picked, player, {
      dest: lord.isHuman ? 'hand' : 'ai-hero',
      toPlayer: lord,
      faceDown: !lord.isHuman,
      onArrive: () => {
        player.removeCard(picked.id);
        if (!(lord.hand || []).some((c) => c && String(c.id) === String(picked.id))) {
          lord.hand.push(picked);
        }
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      }
    });
    if (typeof game.noteHandGained === 'function') game.noteHandGained(lord);
    // ★ 军争线索池 · 技能（正面）：黄天把牌交给张角 = 对张角有利
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, lord, 'help', 1);
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 技能对象 ─────────────────────────────────────────────── */

  const skill = {
    name: '雷击',
    titles: '雷击 · 鬼道 · 黄天',
    desc: '雷击：当你使用或打出【闪】或使用【闪电】时，你可以判定，若结果为：' +
      '♠，你可以对一名角色造成2点雷电伤害；♣，你回复1点体力并可以对一名角色' +
      '造成1点雷电伤害。｜' +
      '鬼道：当一张判定牌生效前，你可以打出一张黑色牌替换之，若此黑色牌为' +
      '♠2~9，你摸一张牌。｜' +
      '黄天（主公技）：其他群势力角色的出牌阶段限一次，其可以交给你一张【闪】' +
      '或♠手牌。',
    active: true,

    /* ── 雷击 ─────────────────────────────────────────────── */

    /** 「使用 / 打出【闪】或使用【闪电】时」（Game.useSha / resolveAOE / Tricks.use） */
    async onUseOrPlayCard(player, game, card, info) {
      if (!player || player.dead || game.over) return;
      const asType = info && info.asType;
      if (asType !== 'shan' && asType !== 'shandian') return;
      await leiJi(game, player);
    },

    /* ── 鬼道 ─────────────────────────────────────────────── */

    async modifyJudge(player, game, judged, card, ctx) {
      if (!game || !player || player.dead || game.over) return null;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('鬼道')) return null;
      const cands = blackPool(player);
      if (!cands.length) return null;

      let picked = null;
      if (!SGS.isDecider(player)) {
        picked = aiJudgePick(game, player, judged, card, ctx);
        if (!picked) return null;
      } else {
        // 「可以」：默认每次询问玩家；顶栏勾选「雷击 / 鬼道自动发动」可跳过
        if (!SGS.skillAutoEnabled('鬼道')) {
          const yes = await game.askOptional(player, {
            name: '鬼道', context: 'guidao',
            desc: '【鬼道】：' + (judged === player ? '你' : judged.name) +
              ' 的【' + ((ctx && ctx.reason) || '判定') + '】判定牌为' +
              cardText(card) + '，是否打出一张黑色牌代替之？',
            yes: '发动【鬼道】', no: '不发动'
          });
          if (!yes) {
            log(player.name + ' 放弃发动【鬼道】。', 'sys');
            return null;
          }
        }
        picked = await pickBlackCard(game, player);
        if (!picked) {
          log(player.name + ' 没有选择改判牌，【鬼道】取消。', 'warn');
          return null;
        }
      }
      if (!picked || !isBlack(picked)) return null;
      return await commitGuidao(game, player, picked);
    },

    /* ── 黄天（其他群势力角色的出牌阶段主动技） ────────────── */

    guestActions: [
      {
        name: '黄天',
        scenes: ['play'],
        once: false,          // 「出牌阶段限一次」由 player.huangtianUsed 记账
        announce: false,      // 大字 / 语音在 run() 里由张角播（技能属于张角）
        usable(player, scene, game) {
          return canHuangtian(player, scene, game);
        },
        async run(game, player, scene) {
          return await runHuangtian(game, player, scene);
        }
      }
    ]
  };

  Characters.zhangjiao = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
