/**
 * characters/caocao.js
 * 【魏】曹操 —— 体力 4，性别男，称号「魏武帝」，技能「奸雄 / 护驾」。
 *
 * 技能契约（角色文件内聚实现）：
 *
 *   奸雄（受到伤害后，可以）
 *     · 当你受到伤害后，你可以摸一张牌，并获得**造成此伤害的全部牌**。
 *     · 伤害牌由 Game.damage(..., { card, cards }) 传进 onDamaged：
 *       info.cards 是全部实体牌（0 / 1 / 多张），info.card 为第一张兼容旧钩子。
 *       丈八蛇矛 / 龙魂两张牌当杀 → 两张都拿；锦织 / 仁德等虚拟牌 → 一张
 *       都不拿；铁索传导伤害拿的是**造成初始伤害的牌**（如火杀 / 火攻 /
 *       闪电），不是【铁索连环】本身（用户口径）。
 *     · 获得位置：先看弃牌堆（杀 / 锦囊在结算前已进弃牌堆）；若不在弃牌堆、
 *       也不在任何角色区域（仍在处理区，典型是【闪电】命中），直接拿到手；
 *       若已被其它角色拿走（在别人手牌 / 装备 / 判定区）则无法获得。
 *       多张时逐张按同一规则取走；取走后挂 `card._jianxiongTaken`，防止
 *       二次结算重复获得同一张牌。
 *     · 【闪电】命中同样可以获得（用户确认：规则上造成伤害的牌为闪电，
 *       与「无伤害来源」无关）；获得后闪电不再参与后续传递。
 *
 *   护驾（主公技，**仅 SGS.isLord(player) 时可用**；目前无身份局）
 *     · 当你需要【闪】时，可以令其他魏势力角色选择是否打出一张【闪】
 *       （视为由你使用或打出）。响应侧走 lordAssistRespond 钩子（同【激将】）。
 *     · 每回合限一次：其他魏势力角色于**其回合外**使用 / 打出 / 替曹操
 *       使用或打出【闪】时，其可以令曹操摸一张牌（onOtherPlayedOutOfTurn，
 *       记账 player.hujiaDrawUsed，resetTurnScoped 每回合清）。
 *
 * 立绘 assets/characters/WEI-CaoCao.webp（素材后补）；
 * 语音 WEI-CaoCao_JianXiong0 / _HuJia0（缺失时 Audio 探测失败静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const FACTION = '魏';
  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /** 同势力（魏）其他存活角色，按「主公下家起」的行动顺序排列 */
  function allies(game, player) {
    const all = (game && game.players) || [];
    const n = all.length;
    const i = all.indexOf(player);
    const out = [];
    for (let k = 1; k < n; k++) {
      const p = all[(i + k) % n];
      if (p && p !== player && !p.isDead() &&
          p.char && p.char.faction === FACTION) out.push(p);
    }
    return out;
  }

  /** 这名角色手里有没有能当【闪】打出的牌（含转化技） */
  function hasShanCard(p) {
    if (!p || p.dead) return false;
    return (p.hand || []).some((c) => c && (
      c.type === 'shan' ||
      (typeof p.canUseAsShan === 'function' && p.canUseAsShan(c))));
  }

  /** 这张牌现在在哪：弃牌堆 / 已被别人拿着 / 处理区 */
  function locateCard(game, card) {
    const pile = game.deck && game.deck.discardPile;
    if (Array.isArray(pile)) {
      const i = pile.findIndex((c) => c && c.id === card.id);
      if (i >= 0) return { kind: 'discard', index: i };
    }
    for (const q of (game.players || [])) {
      if (!q) continue;
      if ((q.hand || []).some((c) => c && c.id === card.id)) return { kind: 'taken' };
      if ((q.delayed || []).some((c) => c && c.id === card.id)) return { kind: 'taken' };
      if (q.equips) {
        for (const k of ['weapon', 'armor', 'horsePlus', 'horseMinus']) {
          if (q.equips[k] && q.equips[k].id === card.id) return { kind: 'taken' };
        }
      }
    }
    return { kind: 'limbo' };
  }

  /** 判定并取走一张造成伤害的牌（不播动画）：弃牌堆移除 / 处理区直接拿；不可得返回 false */
  function claimDamageCard(game, player, card) {
    if (!card || card.virtual || card._jianxiongTaken) return false;
    const loc = locateCard(game, card);
    if (loc.kind === 'taken') return false;
    if (loc.kind === 'discard') {
      game.deck.discardPile.splice(loc.index, 1);
    }
    // 处理区（loc.kind === 'limbo'）：直接取走（典型：【闪电】命中时仍在处理中）
    card._jianxiongTaken = true;
    return true;
  }

  /** 单张获得造成伤害的牌：从展示区明牌飞入 → 进曹操手牌 */
  async function presentDamageCard(game, player, card) {
    await game.presentCard(card, player, {
      dest: player.isHuman ? 'hand' : 'ai-hero',
      toPlayer: player,
      faceDown: false,          // 造成伤害的牌本来是明牌
      onArrive: () => {
        if (!(player.hand || []).some((c) => c && c.id === card.id)) {
          player.hand.push(card);
        }
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      }
    });
  }

  /** 获得造成伤害的牌（单张走原路径；多张在 onDamaged 内走与摸牌相同的一次性动画） */
  async function obtainDamageCard(game, player, card) {
    if (!claimDamageCard(game, player, card)) return false;
    await presentDamageCard(game, player, card);
    if (typeof game.noteHandGained === 'function') game.noteHandGained(player);
    return true;
  }

  /* ── 护驾（主公技） ───────────────────────────────────────── */

  /** 依次向可响应的同势力帮手询问一张【闪】/【杀】；返回 {helper, res} 或 null */
  async function gatherAllyCard(game, lord, need, reason, helpers) {
    for (const helper of helpers) {
      if (!helper || helper.isDead() || game.over) continue;
      const res = await game.askRespond(helper, need, reason, { lordAssist: lord });
      if (res) return { helper: helper, res: res };
      if (game.over || lord.dead) return null;
    }
    return null;
  }

  /** 响应者替主公打出实体牌：展示 / 离手 / 弃置都作用在响应者身上 */
  async function consumeAllyCard(game, helper, need, res) {
    if (!res) return null;
    if (res.virtual) return { helper: helper, virtual: true, res: res };
    const card = res.card;
    if (!card) return null;
    const needName = need === 'sha' ? '杀' : '闪';
    await game.presentCard(card, helper, {
      asName: res.viaSkill ? needName : null,
      from: helper.isHuman ? undefined : 'hero'
    });
    await game.discardConsumed(helper, card);
    await game.noteCardPlayed(helper, card, 'play',
      (SGS.Cards.isSha(card.type) && need === 'sha') ? card.type : need);
    return { helper: helper, card: card, res: res };
  }

  /** —— 角色数据 —— */
  const data = {
    id: 'caocao',
    name: '曹操',
    displayName: '曹操',
    introName: '曹操',
    title: '魏武帝',
    faction: '魏',
    image: 'CaoCao.webp',   // → WEI-CaoCao.webp（与神曹操 SHEN-CaoCao 分开）
    maxHp: 4,
    avatar: '操',
    gender: 'male',
    pickLead: true          // 选将界面：魏势力排在最前（用户口径）
  };

  const skill = {
    name: '奸雄',
    titles: '奸雄 · 护驾',
    desc: '奸雄：当你受到伤害后，你可以摸一张牌，并获得造成此伤害的牌。｜' +
      '护驾（主公技）：其他魏势力角色可以在你需要时代替你使用或打出【闪】' +
      '（视为由你使用或打出）。每回合限一次，其他魏势力角色于其回合外使用、' +
      '打出或替你使用或打出【闪】时，其可以令你摸一张牌。',
    active: true,

    /** 【奸雄】：受到伤害后（时机在濒死 / 阵亡结算之后，由 Game.damage 调） */
    async onDamaged(game, player, count, info) {
      if (!player || player.dead || game.over) return;
      // ★ 造成伤害的牌可能有多张（丈八蛇矛 / 龙魂两张牌当杀）→ 有几张拿几张；
      //   虚拟牌（锦织 / 仁德）没有实体牌 → 一张都不拿；铁索传导携带的是
      //   造成初始伤害的牌（火杀等），不是铁索连环。
      const raw = info && Array.isArray(info.cards)
        ? info.cards
        : (info && info.card ? [info.card] : []);
      const cards = raw.filter((c) => c && !c.virtual && !c._jianxiongTaken)
        .filter((c, i, arr) =>
          arr.findIndex((x) => String(x.id) === String(c.id)) === i);
      const hasCard = cards.length > 0;
      const names = cards.map((c) => '【' + (c.name || '?') + '】').join('');
      let yes = true;
      if (SGS.isDecider(player)) {
        yes = await game.askOptional(player, {
          name: '奸雄', context: 'jianxiong',
          desc: '【奸雄】：是否摸一张牌' +
            (hasCard ? '，并获得造成此伤害的牌' + names : '') + '？',
          yes: '发动【奸雄】', no: '不发动'
        });
      }
      if (!yes) return;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '奸雄');
      log(player.name + ' 发动【奸雄】，摸一张牌' +
        (hasCard ? '，并获得造成此伤害的牌' + names : '') + '。', 'sys');
      await game.drawCards(player, 1);
      // ★ 多张（丈八蛇矛 / 龙魂 / 奇策）：一次性判定取走，并走与摸牌相同的一次性
      //   动画（一起插入手牌 / 牌背叠放飞入），不再一张张串行飞牌。
      const results = [];
      const got = [];
      for (const card of cards) {
        if (game.over || player.dead) break;
        const ok = claimDamageCard(game, player, card);
        results.push({ card, ok });
        if (ok) got.push(card);
      }
      if (got.length > 1 && typeof game.gainCardsToHand === 'function') {
        await game.gainCardsToHand(player, got);
        if (typeof game.noteHandGained === 'function') game.noteHandGained(player);
      } else {
        for (const card of got) {
          if (game.over || player.dead) break;
          await presentDamageCard(game, player, card);
          if (typeof game.noteHandGained === 'function') game.noteHandGained(player);
        }
      }
      for (const r of results) {
        if (r.ok) {
          log(player.name + ' 获得造成伤害的牌【' + (r.card.name || '?') + '】。', 'sys');
        } else {
          log('【奸雄】：造成伤害的牌【' + (r.card.name || '?') +
            '】已不在可获得的位置。', 'warn');
        }
      }
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    },

    /**
     * 主公技【护驾】：主公需要【闪】时的响应替代。
     * 仅主公身份 + 有其他能出【闪】的魏势力角色时可用。
     */
    async lordAssistRespond(player, game, need, reason, opts) {
      if (need !== 'shan') return null;
      if (!SGS.isLord(player) || player.dead || game.over) return null;
      if (opts && opts.lordAssist) return null;          // 防嵌套
      const helpers = allies(game, player).filter(hasShanCard);
      if (!helpers.length) return null;
      if (SGS.isDecider(player)) {
        const yes = await game.askOptional(player, {
          name: '护驾', context: 'hujia',
          desc: '【护驾】：是否令其他魏势力角色替你打出一张【闪】？',
          yes: '发动【护驾】', no: '不发动'
        });
        if (!yes) return null;
      } else if (hasShanCard(player)) {
        // AI 主公自己手里有【闪】：先出自己的，不白问同势力
        return null;
      }
      const got = await gatherAllyCard(game, player, 'shan', reason || '杀', helpers);
      if (!got) return null;
      const used = await consumeAllyCard(game, got.helper, 'shan', got.res);
      if (!used) return null;
      const helper = got.helper;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '护驾');
      log(helper.name + ' 响应【护驾】，替 ' + player.name + ' 打出一张【闪】。', 'shan');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      return {
        card: null, viaSkill: true, virtual: true,
        sourceName: '护驾',
        virtualText: helper.name + ' 替 ' + player.name + ' 打出【闪】'
      };
    },

    /**
     * 主公技【护驾】附加：其他魏势力角色于其回合外使用 / 打出 / 替曹操
     * 使用或打出【闪】时，其可以令曹操摸一张牌（每回合限一次）。
     */
    async onOtherPlayedOutOfTurn(owner, game, actor, card, how, effType) {
      if (!owner || owner.dead || game.over) return;
      if (!SGS.isLord(owner)) return;
      if (!actor || actor === owner || actor.dead) return;
      if (!actor.char || actor.char.faction !== FACTION) return;
      if ((effType || (card && card.type)) !== 'shan') return;
      if (owner.hujiaDrawUsed) return;                   // 每回合限一次
      let yes = true;
      if (SGS.isDecider(actor)) {
        yes = await game.askOptional(actor, {
          name: '护驾', context: 'hujia',
          desc: '【护驾】：是否令 ' + owner.name + ' 摸一张牌？',
          yes: '令其摸一张', no: '不发动'
        });
      }
      if (!yes) return;
      owner.hujiaDrawUsed = true;
      if (typeof game.announceSkill === 'function') game.announceSkill(owner, '护驾');
      log(actor.name + ' 令 ' + owner.name + ' 摸一张牌（【护驾】）。', 'sys');
      await game.drawCards(owner, 1);
    }
  };

  Characters.caocao = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
