/**
 * characters/liubei.js
 * 【蜀】刘备 —— 体力 4，性别男，称号「乱世的枭雄」，技能「仁德 / 激将」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   仁德（出牌阶段主动技，**每名角色限一次**）
 *     · 出牌阶段，你可以把任意张**手牌**交给一名其他角色；同一名角色每个
 *       出牌阶段只能以此法收到一次（按座位记 player.rendeTargets）。
 *     · 当你本阶段以此法**给出的牌数首次达到 2 张**时（含一次给多张跨过
 *       第 2 张），你可以视为使用一张基本牌（本阶段一次；拒绝 / 发动后不再
 *       触发；状态 player.rendeBasicUsed）。
 *     · 视为使用的基本牌 = 六种基本牌（普通杀 / 火杀 / 雷杀 / 闪 / 桃 / 酒），
 *       各自守使用限制：桃须已受伤、酒本回合未用、杀须还有出杀次数且有合法
 *       目标；**【闪】与【渐营】同口径：出牌阶段一般不能主动使用，选项置灰**
 *       （用户确认）。虚拟牌走 useSha({consumed:true}) / healPlayer / 酒 记账。
 *     · 累计张数 / 已给目标 / 基本牌机会记在 player.rendeCount / rendeTargets /
 *       rendeBasicUsed，出牌阶段开始（resetPlayScoped）清空。
 *     · AI 主动发动（只在给 AI 视角的队友时）按优先级：①自身体力未满给队友
 *       两张牌后视为使用【桃】；②自身没杀给队友两张牌后视为使用【杀】。
 *       给牌优先级：队友有诸葛连弩且能杀到敌方 → 优先给杀；队友体力不满 →
 *       优先给桃；优先给队友手牌里没有的牌（详见 aiRendePlan 注释）。
 *
 *   激将（主公技，**仅 SGS.isLord(player) 时可用**；目前无身份局）
 *     · 当你需要使用或打出【杀】时，可以令其他蜀势力角色选择是否打出一张
 *       【杀】（视为由你使用或打出）。响应侧走 lordAssistRespond 钩子：
 *       主公可要求替出（human 先 askOptional 确认；AI 自己手里有杀时先出
 *       自己的），按主公下家起的行动顺序依次询问其他存活蜀势力角色
 *       （复用 Game.askRespond，含其自身转化技）；响应者真牌照常展示 /
 *       弃置并通知其回合外出牌。
 *     · 出牌阶段也可以点技能按钮【激将】主动使用【杀】：选目标 → 依次问
 *       蜀势力角色 → 取得实体【杀】后以 `useSha(..., {supplier: 响应者})`
 *       视为由刘备使用（计数 / 距离 / 伤害都按刘备算，牌归响应者弃置）。
 *     · 每回合限一次：其他蜀势力角色于**其回合外**使用 / 打出 / 替刘备
 *       使用或打出【杀】时，其可以令刘备摸一张牌。Game.noteCardPlayed()
 *       广播 onOtherPlayedOutOfTurn 钩子；记账 player.jijiangDrawUsed
 *       （所有人每回合重置 resetTurnScoped）。
 *
 * 立绘 assets/characters/SHU-LiuBei.webp（先按命名预设，素材后补）；
 * 语音 SHU-LiuBei_RenDe0 / _JiJiang0（缺失时 Audio 探测失败静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const FACTION = '蜀';
  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };
  const seatKey = (p) => String(p && p.seat);

  /** 其他存活角色（不含自己） */
  const aliveOthers = (game, player) => ((game && game.players) || [])
    .filter((p) => p && p !== player && !p.isDead());

  /**
   * 同势力（蜀）其他存活角色，按「主公下家起」的行动顺序排列。
   */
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

  /** 这名角色手里有没有能当【杀】打出的牌（含龙胆这类转化） */
  function hasShaCard(p) {
    if (!p || p.dead) return false;
    return (p.hand || []).some((c) => c && (
      SGS.Cards.isSha(c.type) ||
      (typeof p.canUseAsSha === 'function' && p.canUseAsSha(c))));
  }

  /* ── 仁德 ─────────────────────────────────────────────────── */

  /** 「视为使用基本牌」的六选一：可执行性按此刻局面置灰（同渐营口径） */
  function basicChoices(player, game) {
    const shaOk = player.canPlaySha() &&
      game.listTargets(player, { type: 'sha' }, 'sha').length > 0;
    const taoOk = (player.hp || 0) < (player.maxHp || 0);
    const jiuOk = !player.jiuUsed;
    return SGS.Cards.BASIC_TYPES.map((t) => ({
      label: '视为使用【' + SGS.Cards.nameOf(t) + '】', value: t,
      // ★【闪】不能在出牌阶段主动使用（与【渐营】同口径：置灰不藏）
      disabled: t === 'shan' ? true
        : t === 'tao' ? !taoOk
          : t === 'jiu' ? !jiuOk
            : SGS.Cards.isSha(t) ? !shaOk : false
    }));
  }

  /**
   * 视为使用一张基本牌（无实体牌）：
   *   杀 / 火杀 / 雷杀 → 虚拟牌走 useSha({consumed:true})；
   *   桃 → healPlayer；酒 → 置 jiuUsed / jiuBuff；闪 → 不可主动使用（不会到这）。
   */
  async function useVirtualBasic(game, player, type) {
    if (!SGS.Cards.BASIC_TYPES.includes(type) || type === 'shan') return false;
    const name = SGS.Cards.nameOf(type);
    if (SGS.Cards.isSha(type)) {
      if (!player.canPlaySha()) return false;
      if (!game.listTargets(player, { type: 'sha' }, 'sha').length) return false;
      const virt = {
        id: SGS.uid('rende'), virtual: true, type: type, name: name,
        suit: '', rank: '', color: null, category: 'basic',
        damageType: SGS.Cards.damageTypeOf({ type: type })
      };
      log(player.name + '【仁德】：视为使用一张【' + name + '】。', 'sha');
      if (typeof game.playCardVoice === 'function') game.playCardVoice(player, virt, type);
      const ok = await game.useSha(player, virt, false, null,
        { consumed: true, skillName: '仁德' });
      return ok !== false;
    }
    if (type === 'tao') {
      if ((player.hp || 0) >= (player.maxHp || 0)) return false;
      log(player.name + '【仁德】：视为使用一张【桃】。', 'heal');
      if (typeof game.healPlayer === 'function') await game.healPlayer(player, 1);
      else player.hp = Math.min(player.maxHp, player.hp + 1);
      log(player.name + ' 回复 1 点体力，至 ' + player.hp + '/' + player.maxHp + '。', 'heal');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(200);
      return true;
    }
    if (type === 'jiu') {
      if (player.jiuUsed) return false;
      player.jiuUsed = true;
      player.jiuBuff = true;
      log(player.name + '【仁德】：视为使用一张【酒】，本回合下一张【杀】伤害 +1。', 'sys');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(200);
      return true;
    }
    return false;
  }

  /**
   * 交给目标若干手牌（一次性：背面朝上、多张部分重叠，同时起飞同时落地；
   * 离开自己的手牌区、目标手牌数 +）。没有批量能力时退回逐张飞。
   */
  async function giveHandCards(game, player, target, cards) {
    const list = (cards || []).filter(Boolean);
    if (!list.length) return;
    if (typeof game.presentHandBatch === 'function') {
      await game.presentHandBatch(player, target, list);
    } else {
      for (const card of list) {
        await game.presentCard(card, player, {
          dest: target.isHuman ? 'hand' : 'ai-hero',
          toPlayer: target,
          faceDown: !target.isHuman,
          stackIndex: list.indexOf(card), stackCount: list.length,
          onArrive: () => {
            player.removeCard(card.id);
            target.hand.push(card);
            if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
          }
        });
      }
    }
    if (typeof game.noteHandGained === 'function') game.noteHandGained(target);
  }

  /** 仁德选目标（其他存活、且本阶段还没收到过仁德给牌的角色） */
  function rendeTargets(game, player) {
    const used = player.rendeTargets || {};
    return aliveOthers(game, player).filter((p) => !used[seatKey(p)]);
  }

  /* ── 仁德 AI（用户口径） ──────────────────────────────────────
   * 发动优先级（每出牌阶段因 rendeBasicUsed 自然只主动触发一次）：
   *   1. 自身体力未满：给一名队友两张牌，然后视为使用【桃】；
   *   2. 自身没【杀】（含转化杀，hasShaCard 口径）：给一名队友两张牌，
   *      然后视为使用【杀】（须还有出杀次数且有合法目标）。
   * 给牌内容优先级（对选中的队友，挑前 2 张）：
   *   1. 队友装备【诸葛连弩】且攻击范围内有敌方角色 → 优先给【杀】；
   *   2. 队友体力不满 → 优先给【桃】；
   *   3. 优先给队友手牌里没有的牌名（兜底才给其余牌，同档给价值较低者）。
   * 只在「给出去的对象是 AI 视角的队友」时发动，1v1 没有队友不主动给敌人。
   */
  function cardNameOf(card) {
    if (!card) return '';
    return (SGS.Cards && typeof SGS.Cards.effName === 'function')
      ? SGS.Cards.effName(card) : (card.name || '');
  }

  function aiIsMate(game, player, p) {
    if (!p || p === player || p.dead) return false;
    if (game.ai && typeof game.ai.isTeammate === 'function') {
      return !!game.ai.isTeammate(player, p) &&
        !(typeof game.ai.isEnemy === 'function' && game.ai.isEnemy(player, p));
    }
    return !!(game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(player, p));
  }

  function aiIsFoeOf(game, observer, p) {
    if (!p || p === observer) return false;
    if (game.ai && typeof game.ai.isEnemy === 'function') {
      return !!game.ai.isEnemy(observer, p);
    }
    return !(game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(observer, p));
  }

  /** 队友装备了诸葛连弩，且其【杀】攻击范围内有敌方角色 */
  function mateNuCanSha(game, mate) {
    if (!mate || !mate.equips || !mate.equips.weapon ||
        mate.equips.weapon.type !== 'zhugeliannu') return false;
    if (typeof game.listTargets !== 'function') return false;
    const targets = game.listTargets(mate, { type: 'sha' }, 'sha') || [];
    return targets.some((e) => aiIsFoeOf(game, mate, e));
  }

  function aiRendePlan(game, player) {
    if (!game || !player || player.dead || game.over) return null;
    if (player.rendeBasicUsed) return null;
    const hand = (player.hand || []).slice();
    if (hand.length < 2) return null;

    // 发动优先级：①未满血给牌出桃 → ②自身没杀给牌出杀（后者要求虚拟杀可执行）
    let type = null;
    if ((player.hp || 0) < (player.maxHp || 0)) {
      type = 'tao';
    } else if (!hasShaCard(player) && typeof player.canPlaySha === 'function' &&
               player.canPlaySha() &&
               typeof game.listTargets === 'function' &&
               game.listTargets(player, { type: 'sha' }, 'sha').length > 0) {
      type = 'sha';
    }
    if (!type) return null;

    // 只在队友里挑；逐个评估「最贴合给牌优先级的两张牌」，选最契合的队友
    const mates = rendeTargets(game, player).filter((p) => aiIsMate(game, player, p));
    if (!mates.length) return null;
    const discIds = (game.ai && typeof game.ai.pickDiscards === 'function')
      ? (game.ai.pickDiscards(player, hand.length) || []) : [];
    const discRank = (c) => {
      const i = discIds.indexOf(c.id);
      return i >= 0 ? i : 999;
    };
    const WEIGHT = [16, 8, 4, 1];   // 档位 0/1/2/3 的匹配权重（越大越贴合前三条）
    let best = null;
    mates.forEach((mate) => {
      const mateNames = (mate.hand || []).map(cardNameOf);
      const nuReady = mateNuCanSha(game, mate);
      const tierOf = (c) => {
        if (nuReady && SGS.Cards.isSha(c.type)) return 0;
        if ((mate.hp || 0) < (mate.maxHp || 0) && c.type === 'tao') return 1;
        if (mateNames.indexOf(cardNameOf(c)) < 0) return 2;
        return 3;
      };
      const sorted = hand.slice().sort((a, b) => {
        const ta = tierOf(a), tb = tierOf(b);
        return (ta - tb) || (discRank(a) - discRank(b));
      });
      const chosen = sorted.slice(0, 2);
      if (chosen.length < 2) return;
      const score = WEIGHT[tierOf(chosen[0])] + WEIGHT[tierOf(chosen[1])];
      if (!best || score > best.score) {
        best = { target: mate, cards: chosen, type: type, score: score };
      }
    });
    return best ? { target: best.target, cards: best.cards, type: best.type } : null;
  }

  async function runRende(game, player) {
    if (!player || player.dead || game.over) return false;
    if (!(player.hand || []).length) return false;
    const pool = rendeTargets(game, player);
    if (!pool.length) return false;

    let target = null;
    let cards = [];
    let aiBasicPref = null;
    if (!SGS.isDecider(player)) {
      const plan = aiRendePlan(game, player);
      if (!plan) return false;
      target = plan.target;
      cards = plan.cards.slice();
      aiBasicPref = plan.type;
    } else {
      const probe = { name: '仁德', type: 'skill', id: SGS.uid('rende') };
      target = await game.selectTarget(player, probe, pool, {
        hint: '【仁德】：请选择一名其他角色，将手牌交给其。',
        cancelLabel: '取消'
      });
      if (!target || target.dead || game.over) return false;
      if ((player.rendeTargets || {})[seatKey(target)]) return false;
      if (!(player.hand || []).length) return false;

      // 选要交出的手牌（至少 1 张、至多全部手牌；可取消）
      let ids = null;
      if (game.ui && typeof game.ui.waitPick === 'function') {
        const res = await game.ui.waitPick(player, game, {
          need: 1,
          minPick: 1, maxPick: player.hand.length,
          confirmLabel: '交给',
          cancelLabel: '取消',
          hint: '【仁德】：请点选要交给 ' + target.name + ' 的手牌（至少 1 张，最多 ' +
            player.hand.length + ' 张），再点【交给】。'
        });
        ids = Array.isArray(res) ? res.slice() : (res ? [res] : []);
      }
      (ids || []).forEach((id) => {
        const c = (player.hand || []).find((x) => x && x.id === id);
        if (c && cards.indexOf(c) < 0) cards.push(c);
      });
    }
    if (!target || target.dead || game.over) return false;
    if ((player.rendeTargets || {})[seatKey(target)]) return false;
    if (!cards.length) return false;          // 取消 / 没选牌：不发动

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '仁德');
    if (!player.rendeTargets) player.rendeTargets = {};
    player.rendeTargets[seatKey(target)] = true;
    player.rendeCount = (player.rendeCount || 0) + cards.length;

    log(player.name + ' 发动【仁德】，将 ' + cards.length + ' 张手牌交给 ' +
      target.name + '。', 'sys');
    await giveHandCards(game, player, target, cards);
    // ★ 军争线索池 · 技能（正面）：仁德把牌交给目标 = 对目标有利
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'help', 1);
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);

    // ★ 本阶段累计给出的牌数首次达到 2 张 → 视为使用一张基本牌（本阶段一次）
    if (!player.rendeBasicUsed && player.rendeCount >= 2) {
      player.rendeBasicUsed = true;
      const choices = basicChoices(player, game);
      let type = null;
      if (SGS.isDecider(player)) {
        type = await game.askChoice(player, {
          name: '仁德',
          desc: '【仁德】：你本阶段以此法给出的牌达到 2 张，是否视为使用一张基本牌？',
          choices: choices,
          cancelLabel: '不发动'
        });
      } else {
        // AI：优先用 aiRendePlan 定好的虚拟牌（优先1桃 / 优先2杀），不可用时兜底
        const ok = (v) => choices.some((c) => c.value === v && !c.disabled);
        if (aiBasicPref && ok(aiBasicPref)) type = aiBasicPref;
        else type = ok('tao') ? 'tao' : (ok('sha') ? 'sha' : (ok('jiu') ? 'jiu' : null));
      }
      if (type) await useVirtualBasic(game, player, type);
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 激将（主公技） ───────────────────────────────────────── */

  /** 依次向可响应的同势力帮手询问一张【杀】/【闪】；返回 {helper, res} 或 null */
  async function gatherAllyCard(game, lord, need, reason, helpers) {
    for (const helper of helpers) {
      if (!helper || helper.isDead() || game.over) continue;
      const res = await game.askRespond(helper, need, reason, { lordAssist: lord });
      if (res) return { helper: helper, res: res };
      if (game.over || lord.dead) return null;
    }
    return null;
  }

  /**
   * 响应者替主公打出实体牌：展示 / 离手 / 弃置都作用在响应者身上，
   * 并通知其「回合外打出」；返回 {helper, card} 或 null（虚拟响应时不消耗）。
   */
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

  /** 出牌阶段点【激将】：选目标 → 问蜀势力角色要杀 → 视为刘备使用 */
  async function runJijiangPlay(game, player) {
    if (!SGS.isLord(player) || player.dead || game.over) return false;
    if (!player.canPlaySha()) return false;
    const probe = {
      id: SGS.uid('jijiang'), type: 'sha', name: '杀',
      suit: '', rank: '', color: null, category: 'basic'
    };
    const targets = game.listTargets(player, probe, 'sha');
    if (!targets.length) return false;
    const target = await game.selectTarget(player, probe, targets, {
      hint: '【激将】：请选择这张【杀】的目标。',
      cancelLabel: '取消'
    });
    if (!target || target.dead || game.over) return false;

    const helpers = allies(game, player).filter(hasShaCard);
    if (!helpers.length) return false;
    const got = await gatherAllyCard(game, player, 'sha', '激将', helpers);
    if (!got) {
      log('没有蜀势力角色响应【激将】。', 'warn');
      return false;
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '激将');
    const helper = got.helper;

    if (got.res.virtual) {
      // 帮手以技能 / 武器视为打出（如丈八蛇矛）：视为刘备使用普通【杀】
      const virt = {
        id: SGS.uid('jijiang'), virtual: true, type: 'sha', name: '杀',
        suit: '', rank: '', color: null, category: 'basic', damageType: 'normal'
      };
      log(player.name + '【激将】：' + helper.name + ' 替其打出一张【杀】，' +
        '视为由 ' + player.name + ' 使用。', 'sha');
      const ok = await game.useSha(player, virt, false, target,
        { consumed: true, skillName: '激将' });
      return ok !== false;
    }
    const card = got.res.card;
    if (!card) return false;
    log(player.name + '【激将】：' + helper.name + ' 打出一张【' + card.name +
      '】，视为由 ' + player.name + ' 对 ' + target.name + ' 使用。', 'sha');
    const ok = await game.useSha(player, card, !!got.res.viaSkill, target, {
      supplier: helper,
      skillName: '激将',
      convertTo: SGS.Cards.isSha(card.type) ? undefined : 'sha'
    });
    return ok !== false;
  }

  /** —— 角色数据 —— */
  const data = {
    id: 'liubei',
    name: '刘备',
    displayName: '刘备',
    introName: '刘备',
    title: '乱世的枭雄',
    faction: '蜀',
    image: 'LiuBei.webp',    // → SHU-LiuBei.webp
    maxHp: 4,
    avatar: '备',
    gender: 'male',
    pickLead: true            // 选将界面：蜀势力排在最前（用户口径）
  };

  const skill = {
    name: '仁德',
    titles: '仁德 · 激将',
    desc: '仁德：出牌阶段，每名角色限一次，你可以交给一名其他角色任意张手牌。' +
      '当你本阶段以此法给出第二张牌时，你可以视为使用一张基本牌。｜' +
      '激将（主公技）：其他蜀势力角色可以在你需要时代替你使用或打出【杀】' +
      '（视为由你使用或打出）。每回合限一次，其他蜀势力角色于其回合外使用、' +
      '打出或替你使用或打出【杀】时，其可以令你摸一张牌。',
    active: true,

    actions: [
      {
        name: '仁德',
        scenes: ['play'],
        once: false,           // 「每名角色限一次」由 rendeTargets 管
        announce: false,       // 选完目标与牌后再播（取消不响）
        usable(player, scene, game) {
          if (!player || player.dead || !game) return false;
          if (!(player.hand || []).length) return false;
          if (!rendeTargets(game, player).length) return false;
          if (!SGS.isDecider(player)) return !!aiRendePlan(game, player);
          return true;
        },
        aiChoice(game, player) {
          return aiRendePlan(game, player) ? '仁德' : null;
        },
        async run(game, player) {
          return await runRende(game, player);
        }
      },
      {
        name: '激将',
        scenes: ['play'],
        once: false,           // 不限次数（只受出杀次数 / 帮手手牌限制）
        announce: false,       // 拿到帮手响应后再播
        usable(player, scene, game) {
          if (!player || player.dead || !game) return false;
          if (!SGS.isLord(player)) return false;         // 主公技：仅主公身份
          if (!player.canPlaySha()) return false;
          if (!game.listTargets(player, { type: 'sha' }, 'sha').length) return false;
          return allies(game, player).some(hasShaCard);
        },
        async run(game, player) {
          return await runJijiangPlay(game, player);
        }
      }
    ],

    /**
     * 主公技【激将】：主公需要「打出 / 使用」【杀】时的响应替代。
     * 仅主公身份 + 有其他能出杀的蜀势力角色时可用；返回虚拟响应，
     * 实体牌由响应者弃置（下游按 virtual 不再对主公扣牌）。
     */
    async lordAssistRespond(player, game, need, reason, opts) {
      if (need !== 'sha') return null;
      if (!SGS.isLord(player) || player.dead || game.over) return null;
      if (opts && opts.lordAssist) return null;          // 防嵌套
      const helpers = allies(game, player).filter(hasShaCard);
      if (!helpers.length) return null;
      if (SGS.isDecider(player)) {
        const yes = await game.askOptional(player, {
          name: '激将', context: 'jijiang',
          desc: '【激将】：是否令其他蜀势力角色替你打出【杀】？',
          yes: '发动【激将】', no: '不发动'
        });
        if (!yes) return null;
      } else if (hasShaCard(player)) {
        // AI 主公自己手里有【杀】：先出自己的，不白问同势力
        return null;
      }
      const got = await gatherAllyCard(game, player, 'sha', reason || '杀', helpers);
      if (!got) return null;
      const used = await consumeAllyCard(game, got.helper, 'sha', got.res);
      if (!used) return null;
      const helper = got.helper;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '激将');
      log(helper.name + ' 响应【激将】，替 ' + player.name + ' 打出一张【杀】。', 'sha');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      return {
        card: null, viaSkill: true, virtual: true,
        sourceName: '激将',
        virtualText: helper.name + ' 替 ' + player.name + ' 打出【杀】'
      };
    },

    /**
     * 主公技【激将】附加：其他蜀势力角色于其回合外使用 / 打出 / 替主公
     * 使用或打出【杀】时，其可以令主公摸一张牌（每回合限一次）。
     */
    async onOtherPlayedOutOfTurn(owner, game, actor, card, how, effType) {
      if (!owner || owner.dead || game.over) return;
      if (!SGS.isLord(owner)) return;
      if (!actor || actor === owner || actor.dead) return;
      if (!actor.char || actor.char.faction !== FACTION) return;
      if (!SGS.Cards.isSha(effType || (card && card.type))) return;
      if (owner.jijiangDrawUsed) return;                 // 每回合限一次
      let yes = true;
      if (SGS.isDecider(actor)) {
        yes = await game.askOptional(actor, {
          name: '激将', context: 'jijiang',
          desc: '【激将】：是否令 ' + owner.name + ' 摸一张牌？',
          yes: '令其摸一张', no: '不发动'
        });
      }
      if (!yes) return;
      owner.jijiangDrawUsed = true;
      if (typeof game.announceSkill === 'function') game.announceSkill(owner, '激将');
      log(actor.name + ' 令 ' + owner.name + ' 摸一张牌（【激将】）。', 'sys');
      await game.drawCards(owner, 1);
    },

    /** 与日志兜底同口径的已失去技能判断（目前无可失去锁定技，保持接口） */
    lost(player, name) {
      return !!(player && (player.lostSkills || []).indexOf(name) >= 0);
    }
  };

  Characters.liubei = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
