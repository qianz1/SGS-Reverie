/**
 * characters/xuncai-zu.js
 * 【群·族】荀采 —— 体力 3，女，族「颍川荀氏」，称号「怀刃自誓」，
 * 四技能「烈誓 / 点盏 / 还阴 / 蹈节」。
 *
 * ★「（族）」是形态不是名字：角色名照常写「荀采」；族属性写在 char.clan，
 *   立绘 / 语音前缀为 QUN-ZU-XunCai（factionPinyin('群') + image）。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   烈誓（出牌阶段主动技，**不限次数**——用户口径）
 *     · 你选一项并结算；然后令一名角色（**含自己**，无「其他角色」限制）
 *       从**剩余两项**中选一项并结算（「另一项」= another）。
 *     · 三项：①废除判定区并受到**荀采**造成的 1 点火焰伤害（谁选谁受伤，
 *       伤害来源恒为荀采）；②弃置自己所有【闪】；③弃置自己所有【杀】。
 *     · ★ 付不出代价的选项**置灰**（各自手里没有【闪】/【杀】时，含荀采
 *       自己）；自己三项都不能执行 → 技能按钮置灰。被指定的角色若剩余
 *       两项都不能执行 → 无事发生。
 *     · ★ 第一次选择的面板带「取消」，点了等于没发动（尚未结算任何一项）。
 *     · ★ AI（aiAfterCards：牌用到无可用时才发动）：
 *       满足「自己与至少一名敌方连环 + 体力不小于 1 或有桃 / 酒」→ 选第一项
 *       （废除判定区 + 自伤引火，沿铁索烧到被连的敌人）；否则选第二 / 三项
 *       （弃闪 / 弃杀，优先少弃自己的牌）；然后令**手牌最多的敌方**选另一项。
 *     · 「废除判定区」= 整局：已有判定牌直接置入弃牌堆（不算弃置），
 *       之后不能再成为延时锦囊牌的目标（Game.listTargets 源头排除）；
 *       判定区位置显示一个「禁」字印记（judgeMarkHTML）。
 *
 *   点盏（锁定技）
 *     · 每轮**每种花色**首次**使用一张该花色的牌、并且这张牌完整结算完毕后**
 *       （Game.settleUsedCard → onUseCardSettled，不限阶段）：
 *       ① 令此牌**唯一目标**（同张华【弼昏】口径：targets 恰好一名）进入连环状态；
 *       ② 重铸此花色**所有**手牌（多张一次性全部置入弃牌堆、一次性摸等量牌，不算弃置）；
 *       ③ 「若皆如此做」（横置了角色 且 重铸了牌）→ 你摸一张牌。
 *     · ★ 装备牌的目标 = 使用者自己；此时牌已在装备区，**不会重铸它自己**。
 *     · ★【闪】的目标是即将抵消的【杀】、【无懈可击】的目标是即将抵消的
 *       锦囊牌（目标是一张「牌」而不是角色 → game.js 传 targets: []）：
 *       这两张牌没有「唯一目标角色」，不会横置任何人（只重铸 / 摸牌）。
 *     · ★ 锦囊被【无懈可击】抵消也算「使用了这张牌」，照常触发。
 *     · 花色记账 player.dianzhanSuits（resetRound 每轮清零）。
 *
 *   还阴（锁定技）
 *     · 进入濒死状态时（Game.brink 开头、询问救援之前）把手牌摸至四张
 *       （不小于 4 则不摸）。
 *
 *   蹈节（宗族技，锁定技）
 *     · 每回合（所有人的每回合，resetTurnScoped 清零）首次使用**非伤害、
 *       非延时锦囊牌**结算完毕后（同一个 onUseCardSettled，牌在弃牌堆）：
 *       你失去 1 点体力**或**一个锁定技（永久，player.loseSkill），
 *       然后令一名**同族**角色（char.clan 相同，含自己）获得此牌。
 *     · ★ 即使只有自己一名同族，也照常进行目标选择。
 *     · 伤害锦囊 = 决斗 / 南蛮入侵 / 万箭齐发 / 火攻 / 出其不意。
 *     · ★ 与【点盏】同一张牌同时触发时，由玩家选择先发动哪个。
 *
 * 立绘 assets/characters/QUN-ZU-XunCai.webp；
 * 语音 QUN-ZU-XunCai_LieShi0 / _DianZhan0 / _HuanYin0 / _DaoJie0
 * （文件后补，Audio.probeVoice 探测失败会静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const SHAN = 'shan';
  /** 自己的锁定技（【蹈节】失去的对象，按界面展示顺序） */
  const LOCK_SKILLS = ['点盏', '还阴', '蹈节'];

  /** —— 角色数据 —— */
  const data = {
    id: 'xuncai-zu',
    name: '荀采',
    displayName: '荀采',
    form: '族',              // ★ 形态名：角色框内写在「荀采」前面
    title: '怀刃自誓',
    faction: '群',
    clan: '颍川荀氏',        // 「族」形态（同族判定用）
    image: 'QUN-ZU-XunCai.webp',   // 直接写全前缀（'QUN-' 开头原样使用）
    maxHp: 3,
    avatar: '采',
    gender: 'female'
  };

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /* ── 烈誓 ─────────────────────────────────────────────────── */

  /** 三项的标准文案（value 恒定：ban / shan / sha） */
  function pickLabel(value) {
    if (value === 'ban') return '废除判定区，受到荀采造成的 1 点火焰伤害';
    if (value === SHAN) return '弃置所有【闪】';
    return '弃置所有【杀】';
  }

  /** 手里有没有这种牌（弃闪 / 弃杀的可执行性） */
  function hasType(chooser, type) {
    return !!(chooser && (chooser.hand || []).some((c) => c && c.type === type));
  }

  /**
   * 三项的可用性：**付不出代价的选项直接置灰**（含荀采自己）——
   *   · 判定区已废除 → 第 1 项无事可做；
   *   · 没有【闪】→ 不能选「弃置所有【闪】」；
   *   · 没有【杀】→ 不能选「弃置所有【杀】」。
   */
  function pickChoices(chooser) {
    return ['ban', SHAN, 'sha'].map((v) => ({
      label: pickLabel(v),
      value: v,
      disabled: (v === 'ban' && !!(chooser && chooser.delayedBanned)) ||
        (v === SHAN && !hasType(chooser, SHAN)) ||
        (v === 'sha' && !hasType(chooser, 'sha'))
    }));
  }

  /** 这个角色是否至少还有一项能执行 */
  function canPickAny(chooser) {
    return pickChoices(chooser).some((c) => !c.disabled);
  }

  /** 弃置某角色手里所有满足条件的牌（弃置 → discard:true，法箓类照常触发） */
  async function discardAll(game, chooser, filter, note) {
    const cards = (chooser.hand || []).filter(filter);
    if (!cards.length) {
      log(chooser.name + ' 没有可弃置的' + note + '。', 'sys');
      return 0;
    }
    await game.presentCards(cards, chooser, { dest: 'showcase', note: '烈誓弃置' });
    for (const c of cards) await game.discardConsumed(chooser, c, { discard: true });
    log(chooser.name + ' 弃置了 ' + cards.length + ' 张' + note + '。', 'sys');
    return cards.length;
  }

  /** 结算某一项：谁选谁执行；火焰伤害的来源**恒为荀采**（使用者） */
  async function resolvePick(game, user, chooser, pick) {
    if (!chooser || chooser.dead) return;
    if (pick === 'ban') {
      await game.banDelayedZone(chooser);
      if (game.over || chooser.dead) return;
      log(chooser.name + ' 受到 ' + user.name + ' 造成的 1 点火焰伤害。', 'dmg');
      await game.damage(chooser, user, 1, 'fire');
    } else if (pick === SHAN) {
      await discardAll(game, chooser, (c) => c && c.type === SHAN, '【闪】');
    } else {
      await discardAll(game, chooser, (c) => c && SGS.Cards.isSha(c.type), '【杀】');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /** AI 替（敌方）目标选剩余项：能废判定区就选 1（受伤 + 废区最痛），
   *  否则弃其手里更多的一种（闪 / 杀）。 */
  function aiPickSecond(target, choices) {
    const usable = choices.filter((c) => !c.disabled);
    const ban = usable.find((c) => c.value === 'ban');
    if (ban) return 'ban';
    const hand = (target && target.hand) || [];
    const nShan = hand.filter((c) => c.type === SHAN).length;
    const nSha = hand.filter((c) => SGS.Cards.isSha(c.type)).length;
    const shan = usable.find((c) => c.value === SHAN);
    const sha = usable.find((c) => c.value === 'sha');
    if (shan && sha) return nShan >= nSha ? SHAN : 'sha';
    return usable.length ? usable[0].value : null;
  }

  /* ── 烈誓 AI ─────────────────────────────────────────────── */

  /** 存活敌方（阵营口径与 AI 的 isEnemy 一致） */
  function aliveEnemies(game, player) {
    const list = (game.players || []).filter((p) => p && p !== player &&
      (typeof p.isDead === 'function' ? !p.isDead() : !p.dead));
    return list.filter((p) => (game.ai && typeof game.ai.isEnemy === 'function')
      ? game.ai.isEnemy(player, p)
      : !(game.teamMode && typeof game.isTeammate === 'function' &&
        game.isTeammate(player, p)));
  }

  /** 令「手牌最多的敌方」选择另一项（并列时优先体力更低者） */
  function aiPickTarget(game, player) {
    const foes = aliveEnemies(game, player);
    if (!foes.length) return null;
    return foes.slice().sort((a, b) =>
      (((b.hand || []).length - (a.hand || []).length) ||
        ((a.hp || 0) - (b.hp || 0))))[0];
  }

  function hasTaoOrJiu(player) {
    return !!(player && (player.hand || []).some((c) => c &&
      (c.type === 'tao' || c.type === 'jiu')));
  }

  /** AI 选第一项（废除判定区＋自伤引火）的条件：
   *  自己处于连环状态、至少一名敌方处于连环状态、体力不小于 1 或有桃 / 酒。 */
  function aiWantBan(game, player) {
    if (!player || player.delayedBanned) return false;
    if (!player.chained) return false;
    if (!aliveEnemies(game, player).some((p) => p.chained)) return false;
    return (player.hp || 0) >= 1 || hasTaoOrJiu(player);
  }

  /** AI 不选第一项时从第二项（弃闪）/ 第三项（弃杀）里挑：先少弃自己的牌，
   *  一样多时把敌人手里更多的那种留给他弃。 */
  function aiPickDiscard(game, player, usable) {
    const shan = usable.find((c) => c.value === SHAN);
    const sha = usable.find((c) => c.value === 'sha');
    if (!shan && !sha) return null;
    if (!shan) return 'sha';
    if (!sha) return SHAN;
    const hand = player.hand || [];
    const nShan = hand.filter((c) => c && c.type === SHAN).length;
    const nSha = hand.filter((c) => c && SGS.Cards.isSha(c.type)).length;
    if (nShan !== nSha) return nShan < nSha ? SHAN : 'sha';
    const foe = aiPickTarget(game, player);
    const fh = (foe && foe.hand) || [];
    const fShan = fh.filter((c) => c && c.type === SHAN).length;
    const fSha = fh.filter((c) => c && SGS.Cards.isSha(c.type)).length;
    return fSha >= fShan ? SHAN : 'sha';   // 选「弃闪」→ 对方只能选「弃杀」
  }

  /** AI 本次发动【烈誓】自己选的第一项；null = 不该发动 */
  function aiPickFirst(game, player) {
    const usable = pickChoices(player).filter((c) => !c.disabled);
    if (!usable.length) return null;
    const canBan = usable.some((c) => c.value === 'ban');
    if (canBan && aiWantBan(game, player)) return 'ban';
    return aiPickDiscard(game, player, usable);
  }

  async function runLieShi(game, player) {
    if (!player || player.dead || game.over) return false;
    if (!canPickAny(player)) {
      log(player.name + ' 三项都无法执行，不能发动【烈誓】。', 'warn');
      return false;
    }
    // ① 自己先选一项（发动前的第一面板可以取消：此时还没有结算任何一项）
    //    ★ AI 不走 askChoice：按 aiPickFirst 的口径选（第一项有条件才选）
    let first = null;
    if (SGS.isDecider(player)) {
      first = await game.askChoice(player, {
        name: '烈誓',
        desc: '【烈誓】：请选择一项（随后令一名角色选择另一项）。',
        choices: pickChoices(player),
        cancelLabel: '取消'
      });
    } else {
      first = aiPickFirst(game, player);
    }
    if (!first) return false;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '烈誓');
    log(player.name + ' 发动【烈誓】，选择：' + pickLabel(first) + '。', 'sys');
    await resolvePick(game, player, player, first);
    if (game.over || player.dead) return true;

    // ② 令一名角色（含自己）从剩余两项中选
    const pool = (game.players || []).filter((p) => p && !p.isDead());
    const probe = { name: '烈誓', type: 'skill', id: SGS.uid('lieshi') };
    let target = null;
    if (SGS.isDecider(player)) {
      target = await game.selectTarget(player, probe, pool, {
        hint: '【烈誓】：请选择一名角色，令其选择另一项。',
        cancelLabel: '取消'
      });
    } else {
      // ★ AI：令「手牌最多的敌方」选择另一项
      target = aiPickTarget(game, player);
    }
    if (!target) return true;

    const rest = ['ban', SHAN, 'sha'].filter((v) => v !== first);
    const choices = pickChoices(target).filter((c) => rest.indexOf(c.value) >= 0);
    const usable = choices.filter((c) => !c.disabled);
    // ★ 剩余两项都付不出代价 → 无事发生（不再弹一个全是灰按钮的面板）
    if (!usable.length) {
      log('【烈誓】：' + target.name + ' 剩余两项都无法执行，无事发生。', 'sys');
      return true;
    }
    // ★ 军争线索池 · 技能（负面）：烈誓令目标从剩余负面选项中选一项 = 敌对线索
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'hurt', 1);
    }
    let second = null;
    if (SGS.isDecider(target)) {
      second = await game.askChoice(target, {
        name: '烈誓',
        desc: '【烈誓】：' + player.name + ' 令你选择一项。',
        choices: choices
      });
    } else {
      second = aiPickSecond(target, choices);
    }
    if (!second || !usable.some((c) => c.value === second)) {
      second = usable[0].value;
    }
    if (!second) return true;
    log(target.name + ' 选择：' + pickLabel(second) + '。', 'sys');
    await resolvePick(game, player, target, second);
    return true;
  }

  /* ── 点盏 ─────────────────────────────────────────────────── */

  /** 这一张牌是否满足【点盏】的触发条件（用于「先发动哪个」的排序判断） */
  function canDianzhan(player, info) {
    if (!player || player.dead) return false;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('点盏')) return false;
    const suit = (info && info.suit) || '';
    if (!suit) return false;                       // 虚拟牌 / 无花色：不触发
    return !(player.dianzhanSuits && player.dianzhanSuits[suit]);
  }

  async function dianzhan(game, player, card, info) {
    if (!canDianzhan(player, info)) return;
    const suit = (info && info.suit) || (card && card.suit) || '';
    if (!player.dianzhanSuits) player.dianzhanSuits = {};
    player.dianzhanSuits[suit] = true;             // 本轮这个花色已经触发过
    // ★ 锁定技自动触发也要走 announceSkill：大字横幅 + 技能语音
    //   （QUN-ZU-XunCai_DianZhan0；素材未提供时 Audio 层静默跳过）
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '点盏');

    const targets = (info && info.targets) || [];
    let chained = false;
    if (targets.length === 1 && targets[0] && !targets[0].dead) {
      const t = targets[0];
      if (!t.chained) {
        t.chained = true;
        log('【点盏】：' + t.name + ' 进入连环状态。', 'sys');
      } else {
        log('【点盏】：' + t.name + ' 已处于连环状态。', 'sys');
      }
      chained = true;             // 已连环也算「令其进入连环状态」执行过
    }

    // ★ 重铸此花色所有**手牌**（2027-01-01 改：多张牌一次性全部置入弃牌堆、
    //   一次性摸等量的牌，不再逐张「弃一张摸一张」）。
    //   此时这张刚使用的牌已经离开手牌区（杀 / 桃 / 锦囊在弃牌堆，装备在
    //   装备区），所以**它自己不会被重铸**。重铸不是弃置，不触发【法箓】。
    const same = (player.hand || []).filter((c) => c.suit === suit);
    const toReforge = [];
    for (const c of same) {
      if (!(player.hand || []).some((x) => x.id === c.id)) continue;
      await game.presentCard(c, player, { dest: 'showcase', note: '点盏重铸' });
      toReforge.push(c);
    }
    const done = [];
    for (const c of toReforge) {
      // 展示中途可能被插入结算移走：只重铸仍在手里的
      if (!(player.hand || []).some((x) => x.id === c.id)) continue;
      const removed = player.removeCard(c.id);
      const real = removed || c;
      game.deck.discard(real);
      done.push(real);
    }
    const reforged = done.length;
    if (reforged > 0) {
      // 手牌一次性减少后，统一做一次「手牌数变为 1」的插入结算判定
      if (typeof game.settleHandBelowX === 'function') await game.settleHandBelowX();
      const got = await game.drawCards(player, reforged);
      log(player.name + ' 重铸 ' + reforged + ' 张牌（一次性置入弃牌堆），摸了 ' +
        got.length + ' 张牌。', 'sys');
    }

    if (chained && reforged > 0) {
      const got = await game.drawCards(player, 1);
      log('【点盏】：既横置了角色又重铸了牌，' + player.name + ' 摸 ' +
        got.length + ' 张牌。', 'sys');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /* ── 还阴 ─────────────────────────────────────────────────── */

  async function haiyin(game, player) {
    if (!player || player.dead) return;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('还阴')) return;
    const hand = (player.hand || []).length;
    if (hand >= 4) return;
    // ★ 锁定技自动触发也要走 announceSkill（大字 + QUN-ZU-XunCai_HuanYin0 语音）
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '还阴');
    const got = await game.drawCards(player, 4 - hand);
    log('【还阴】：' + player.name + ' 将手牌摸至四张（+' + got.length + '）。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(160);
  }

  /* ── 蹈节 ─────────────────────────────────────────────────── */

  /**
   * 宗族技【蹈节】的通用流程统一在 js/clanskills/daojie.js（SGS.DaoJie）：
   * 触发条件 / 失去体力或锁定技 / 同族目标选择 / 弃牌堆取回飞牌 / 日志文案
   * 与荀攸及后续颍川荀氏角色完全一致；这里只声明本角色可失去的锁定技。
   */
  function canDaojie(player, card, info) {
    return SGS.DaoJie.can(player, card, info);
  }

  async function daojie(game, player, card, info) {
    return await SGS.DaoJie.run(game, player, card, info, { locks: LOCK_SKILLS });
  }

  /* ── 「使用牌后」：点盏 / 蹈节 ───────────────────────────── */

  /**
   * 同一张牌结算完毕后，【点盏】与【蹈节】可能同时触发 —— 由**玩家选择
   * 先发动哪个**（用户口径）。两个技能的判定都重新做一遍（先发动的那个
   * 可能让后一个不再成立：例如【蹈节】选择永久失去【点盏】）。
   */
  async function settleUse(game, player, card, info) {
    if (!player || player.dead || !game || game.over) return;
    const names = [];
    if (canDianzhan(player, info)) names.push('点盏');
    if (canDaojie(player, card, info)) names.push('蹈节');
    if (!names.length) return;
    let order = names;
    if (names.length > 1 && SGS.isDecider(player)) {
      const first = await game.askChoice(player, {
        name: '使用牌后',
        desc: '【点盏】与【蹈节】同时触发，请选择先发动哪个。',
        choices: names.map((n) => ({ label: '先发动【' + n + '】', value: n }))
      });
      if (first === names[1]) order = [names[1], names[0]];
    }
    for (const name of order) {
      if (name === '点盏' && canDianzhan(player, info)) {
        await dianzhan(game, player, card, info);
      } else if (name === '蹈节' && canDaojie(player, card, info)) {
        await daojie(game, player, card, info);
      }
      if (!player || player.dead || game.over) return;
    }
  }

  /* ── 技能对象 ─────────────────────────────────────────────── */

  const skill = {
    name: '烈誓',
    titles: '烈誓 · 点盏 · 还阴 · 蹈节',
    desc: '烈誓：出牌阶段，你可以选择一项：1.废除判定区并受到你的1点火焰伤害；' +
      '2.弃置所有【闪】；3.弃置所有【杀】。然后令一名角色选择另一项。｜' +
      '点盏（锁定技）：当你每轮首次使用一种花色的牌后，你令此牌唯一目标进入连环状态' +
      '并重铸此花色所有手牌，若皆如此做，你摸一张牌。｜' +
      '还阴（锁定技）：当你进入濒死状态时，你将手牌摸至四张。｜' +
      '蹈节（宗族技，锁定技）：当你每回合首次使用非伤害锦囊牌后，' +
      '你失去1点体力或一个锁定技令一名同族角色获得此牌。',
    active: true,

    actions: [
      {
        name: '烈誓',
        scenes: ['play'],
        once: false,          // 不限次数（用户口径）
        announce: false,      // 选完第一项再播技能大字
        aiAfterCards: true,   // AI 等牌用到无可用时再发动（第 11 步）
        usable(player, scene, game) {
          if (!player || player.dead || !game) return false;
          // ★ 三项都付不出代价（判定区已废除 + 没有闪 + 没有杀）→ 按钮置灰
          return canPickAny(player);
        },
        aiChoice(game, player, scene) {
          if (!game || !player || player.dead) return null;
          if (!SGS.canUseSkillAction(player, '烈誓', scene || 'play', game)) return null;
          return aiPickFirst(game, player) ? '烈誓' : null;
        },
        async run(game, player) {
          return await runLieShi(game, player);
        }
      }
    ],

    /**
     * 「使用一张牌**结算完毕**后」（不限阶段）：点盏 + 蹈节。
     * 时机 = 牌的效果已经全部走完（【杀】过完闪 / 伤害，锦囊过多轮结算，
     * 装备已落到装备区）；被【无懈可击】抵消同样算「使用了这张牌」。
     */
    async onUseCardSettled(player, game, card, info) {
      return await settleUse(game, player, card, info);
    },

    /** 进入濒死时（Game.brink 开头，早于询问救援） */
    async onBrinkState(game, player, state) {
      if (state !== 'enter') return;
      return await haiyin(game, player);
    },

    /**
     * ★【蹈节】永久失去的锁定技：UI 的技能按钮直接隐藏
     *   （ui.isSkillLost 会问这个钩子；不再以灰色占位出现）。
     */
    lost(player, name) {
      return SGS.DaoJie.isLost(player, name);
    }
  };

  Characters['xuncai-zu'] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
