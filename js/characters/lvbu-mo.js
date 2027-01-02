/**
 * characters/lvbu-mo.js
 * 【群】魔吕布 —— 体力 4，男，称号「荡宇的捷拳」。三技能：夺炁 / 狂魔 / 罡拳。
 * 文件名与族角色同款「名字-形态」写法（`lvbu-mo` = 吕布·魔）；`char.id` 仍是
 * 'molvbu'（联机 / 快照 / 立绘语音前缀都不动），`char.name` 是唯一名「魔吕布」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   夺炁（锁定技）
 *     · 一号位首个回合开始前，你执行一个不能使用延时锦囊牌的额外出牌阶段：
 *       Game.run() 在主循环前调 hook('onBeforeFirstTurn') → Game.extraPlayTurn()
 *       以「独立回合、仅出牌阶段」执行（回合内 actor=魔吕布；结束清理后当前
 *       座次还原，再从一号位正常开始第 1 轮；该额外回合的伤害不计入第 1 轮
 *       「狂魔」的「本轮造成过伤害」，见 game.extraPlayTurnFlag）。
 *       不能使用延时锦囊：Game.extraPlayTurn 置 game.forbidDelayedTrick，
 *       Tricks.canUse() 拒绝所有延时锦囊（含转化当延时锦囊）。
 *     · 所有角色的初始手牌称为「炁」：Game.dealStartHands() 给起手牌写
 *       `card.qi = 座位号`（归属；牌进弃牌堆 / 被顺走 / 洗回牌堆都保留）。
 *       UI 只在自己的手牌区给这类牌显示「炁」角标（像荀攸「新组合」）。
 *     · 你每回合对一名角色首次造成伤害后，你获得其一张「炁」：
 *       hook('onDamageDealt') → 按目标座位记 duoqiHitSeats（每回合每个目标一次，
 *       回合开始 resetTurnScoped 清空）。「炁」可从任意区域（手牌 / 装备 / 判定 /
 *       弃牌堆 / 牌堆，含被他人拿走的）随机拿一张（排除已经被移出游戏的牌，
 *       即不在任何区域里的破军牌）；不弹选牌面板（AI / 真人同样随机自动）。
 *     · ★ 牌局记录不显示拿到的「炁」具体是哪张牌（用户口径 2026-12-28）：
 *       夺炁日志只写「获得其一张「炁」」、狂魔击杀日志只写「获得其所有「炁」
 *       （N 张）」，都不列牌名（手牌是暗信息）。
 *
 *   狂魔
 *     · 出牌阶段可入魔一次（整局一次）：skill.actions → 选一名其他存活角色，
 *       你与其成为「狂」角色（各挂一枚「狂」标记，kuangActive / kuangSeat）。
 *     · 每回合对彼此首次造成的伤害 +1：Game.damage() 询问双方
 *       hook('damagePairAmp')（自己打狂搭档首次 +1 / 狂搭档打自己首次 +1，
 *       各自每回合一次，resetTurnScoped 清；铁索传导的伤害同样可以吃到）。
 *     · 击杀对方后，获得对方所有「炁」：Game.onDeath → hook('onOtherDeath')，
 *       killer===自己且死者是当前狂搭档 → 收集对方名下全部「炁」加入手牌。
 *     · 「狂」角色死亡后，你重新指定：同一处（onOtherDeath）立刻重新指定一名
 *       其他存活角色（强制、不提供取消）；没有其他存活角色时暂空；胜负已定
 *       不再触发。
 *       ★ 重新指定 = 换成**新的一对**「狂」：本回合「对彼此首次伤害 +1」的次数
 *         重新起算（kuangDealFirst / kuangTakeFirst 清零 —— 用户口径
 *         2026-12-28；否则旧搭档已经把这一回合的 +1 用掉，新搭档这回合再也
 *         吃不到）。
 *     · 入魔后每轮结束时，若本轮你未造成过伤害，你失去 1 点体力：
 *       Game.advanceTurn() 轮次推进前 hook('onRoundEnd') → kuangRoundDealt
 *       （额外回合的伤害不计入；resetRound 清空）为 false 时 game.loseHp(1)。
 *
 *   罡拳（转化技）
 *     · 上一张「使用」的牌为「炁」→ 可将一张装备牌（手牌 / 装备区）当
 *       指定相邻角色为目标的火【杀】使用；否则 → 可将一张锦囊牌当【决斗】使用。
 *     · 「上一张牌」跨回合保留：hook('onUseCardBeforeSettle') 记录
 *       player.lastUsedWasQi = !!(card.qi != null)（仅 how==='use'，打出不算；
 *       牌被转化使用时看实体素材牌）。初始无记录 = 走「决斗」分支。
 *     · 相邻角色 = 存活角色左右邻座（SGS.adjacentPlayers，不算坐骑 / 武器范围）；
 *       相邻的两名角色全部成为这张火【杀】的目标。
 *     · 火杀分支只能在**自己出牌阶段主动使用**（conversion scenes: ['play']）：
 *       不能用于「打出」（南蛮入侵 / 决斗要打出【杀】），也不能用于响应
 *       借刀杀人（借刀只指定一名被杀目标，与火杀固定以相邻角色为目标不符）。
 *       决斗分支同样仅出牌阶段可用。
 *
 * 立绘 assets/characters/QUN-MO-LvBu.mp4（视频立绘：静音循环自动播放）；
 * 语音预设 QUN-MO-LvBu_DuoQi0 / _KuangMo0 / _GangQuan0 / _ZhenWang（素材后补自动生效）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };
  const aliveOthers = (game, player, exclude) => ((game && game.players) || [])
    .filter((p) => p && p !== player && p !== exclude && !p.dead &&
      !(typeof p.isDead === 'function' && p.isDead()));

  function hasSkill(player, name) {
    return !!(player && typeof player.hasSkill === 'function' &&
      player.hasSkill(name));
  }

  /* ── 「炁」：初始手牌上的归属标记（card.qi = 座位号） ─────────────── */

  function qiSeatOf(card) {
    return card && card.qi != null ? String(card.qi) : null;
  }

  /** 某角色名下的所有「炁」牌所在位置（任意区域；移出游戏的破军牌不在区域里） */
  function qiLocations(game, ownerSeat) {
    const seat = String(ownerSeat);
    const out = [];
    const seen = new Set();
    const add = (card, loc) => {
      if (!card || seen.has(String(card.id))) return;
      if (qiSeatOf(card) !== seat) return;
      seen.add(String(card.id));
      out.push({ card: card, loc: loc });
    };
    (game.players || []).forEach((p) => {
      if (!p) return;
      (p.hand || []).forEach((c) =>
        add(c, { kind: 'player', player: p, zone: 'hand' }));
      if (p.equips) {
        ['weapon', 'armor', 'horsePlus', 'horseMinus'].forEach((k) => {
          if (p.equips[k]) {
            add(p.equips[k], { kind: 'player', player: p, zone: 'equip', slot: k });
          }
        });
      }
      (p.delayed || []).forEach((c) =>
        add(c, { kind: 'player', player: p, zone: 'delayed' }));
    });
    const deck = game.deck || {};
    if (Array.isArray(deck.discardPile)) {
      deck.discardPile.forEach((c) => add(c, { kind: 'pile', pile: 'discardPile' }));
    }
    if (Array.isArray(deck.drawPile)) {
      deck.drawPile.forEach((c) => add(c, { kind: 'pile', pile: 'drawPile' }));
    }
    return out;
  }

  /** 这张牌是否已经在某角色自己的区域里（已经属于他，不用再「获得」） */
  function ownedBy(player, card) {
    if (!player || !card) return false;
    const id = String(card.id);
    if ((player.hand || []).some((c) => c && String(c.id) === id)) return true;
    if (player.equips && ['weapon', 'armor', 'horsePlus', 'horseMinus']
      .some((k) => player.equips[k] && String(player.equips[k].id) === id)) return true;
    if ((player.delayed || []).some((c) => c && String(c.id) === id)) return true;
    return false;
  }

  /** 从所在位置移走这张牌（不改体力 / 不触发加牌；装备失去由调用方结算） */
  async function takeQiCard(game, loc) {
    if (!loc || !loc.card) return false;
    const card = loc.card;
    const id = String(card.id);
    if (loc.kind === 'pile') {
      const deck = game.deck || {};
      const pile = deck[loc.pile];
      if (!Array.isArray(pile)) return false;
      const i = pile.findIndex((c) => c && String(c.id) === id);
      if (i < 0) return false;
      pile.splice(i, 1);
      return true;
    }
    const p = loc.player;
    if (!p) return false;
    if (SGS.Zones && typeof SGS.Zones.take === 'function') {
      const got = SGS.Zones.take(p, card.id);
      if (got) return true;
    }
    if (loc.zone === 'hand') {
      const i = (p.hand || []).findIndex((c) => c && String(c.id) === id);
      if (i >= 0) { p.hand.splice(i, 1); return true; }
      return false;
    }
    if (loc.zone === 'equip') {
      if (SGS.Equipment && typeof SGS.Equipment.unmount === 'function') {
        SGS.Equipment.unmount(p, card.id);
        return true;
      }
      return false;
    }
    if (loc.zone === 'delayed') {
      const i = (p.delayed || []).findIndex((c) => c && String(c.id) === id);
      if (i >= 0) { p.delayed.splice(i, 1); return true; }
    }
    return false;
  }

  /** 按位置列表逐张拿到自己手里（走 gainCardsToHand 一次性摸牌动画） */
  async function gainQiLocations(game, player, list) {
    const cards = [];
    for (const item of list) {
      if (!item || !item.card) continue;
      // qiLocations 每项是 { card, loc }；takeQiCard 需要同一对象上同时有 card
      // 与位置信息（kind / player / zone / pile），这里合并后再传。
      const loc = Object.assign({ card: item.card }, item.loc || {});
      const ok = await takeQiCard(game, loc);
      if (!ok) continue;
      // 失去装备区里的牌：白银狮子回血等照常结算
      if (item.loc.kind === 'player' && item.loc.zone === 'equip' &&
          typeof game.onEquipmentLost === 'function') {
        try { await game.onEquipmentLost(item.loc.player, item.card); } catch (e) { /* 忽略 */ }
      }
      cards.push(item.card);
    }
    if (!cards.length) return [];
    if (typeof game.gainCardsToHand === 'function') {
      await game.gainCardsToHand(player, cards);
    } else {
      if (!Array.isArray(player.hand)) player.hand = [];
      cards.forEach((c) => {
        if (!player.hand.some((h) => h && String(h.id) === String(c.id))) player.hand.push(c);
      });
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    }
    if (typeof game.noteHandGained === 'function') game.noteHandGained(player);
    return cards;
  }

  /** 随机获得目标名下的一张「炁」（任意区域，排除自己已有的） */
  async function gainOneQi(game, player, target) {
    if (!game || !player || !target) return null;
    const list = qiLocations(game, target.seat)
      .filter((x) => x && !ownedBy(player, x.card));
    if (!list.length) return null;
    const idx = Math.floor(Math.random() * list.length);
    const got = await gainQiLocations(game, player, [list[idx]]);
    return got[0] || null;
  }

  /** 获得目标名下的全部「炁」（狂魔击杀奖励） */
  async function gainAllQi(game, player, target) {
    if (!game || !player || !target) return [];
    const list = qiLocations(game, target.seat)
      .filter((x) => x && !ownedBy(player, x.card));
    if (!list.length) return [];
    return await gainQiLocations(game, player, list);
  }

  /* ── 「狂」角色：座位查找 / 标记 / 选择 / 重新指定 ─────────────────── */

  const KUANG_MARK = '狂';

  function kuangTargetOf(game, player) {
    if (!player || player.kuangSeat == null || !game || !Array.isArray(game.players)) {
      return null;
    }
    return game.players.find((p) => p && String(p.seat) === String(player.kuangSeat)) || null;
  }

  function clearKuangMark(p) {
    if (p && p.marks && p.marks[KUANG_MARK]) delete p.marks[KUANG_MARK];
  }

  function setKuangMarks(game, player, target) {
    const old = kuangTargetOf(game, player);
    if (old && old !== target) clearKuangMark(old);
    if (!target) { clearKuangMark(player); return; }
    const desc = '与魔吕布互为「狂」角色：每回合对彼此首次造成的伤害+1；魔吕布击杀对方后获得其所有「炁」';
    if (!player.marks) player.marks = {};
    player.marks[KUANG_MARK] = { suit: '狂', tone: 'kuang', prefix: '狂魔', desc: desc };
    if (!target.marks) target.marks = {};
    target.marks[KUANG_MARK] = { suit: '狂', tone: 'kuang', prefix: '狂魔', desc: desc };
    if (game && game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /** 选一名「狂」角色：真人走角色点选（forced 时不给取消）；AI 优先敌方 */
  async function chooseKuangTarget(game, player, exclude, forced) {
    const others = aliveOthers(game, player, exclude);
    if (!others.length) return null;
    if (SGS.isDecider(player)) {
      // ★ 单人选择目标：与【先辅】同款单目标选择器（game.selectTarget →
      //   UI.waitTarget 点角色卡直接确定），不再借用铁索连环的多目标点选界面。
      if (game.ui && typeof game.selectTarget === 'function') {
        const probe = { id: 'kuangmo', name: '狂魔', type: 'skill' };
        const hint = forced
          ? '【狂魔】：「狂」角色已阵亡，请重新指定一名其他角色为「狂」。'
          : '【狂魔】：请点选一名其他角色，你与其成为「狂」角色（每回合对彼此首次伤害+1）。';
        const pick = await game.selectTarget(player, probe, others, {
          hint: hint,
          // 强制重选不提供取消（不显示取消按钮）
          noCancel: !!forced
        });
        if (pick && others.indexOf(pick) >= 0) return pick;
      }
      // 强制重选时绝不落空：UI 不可用 / 意外无返回时按敌方优先级兜底
      return forced ? sortKuangCandidates(game, player, others)[0] : null;
    }
    return sortKuangCandidates(game, player, others)[0] || null;
  }

  function sortKuangCandidates(game, player, others) {
    const ai = game && game.ai;
    // ★（AI 优化 · 方案②）搭档评分：优先 SGS.MoLvBuAI.kuangTargetScore
    //   （敌方看「残余炁 / 残血 / 对方卖血技能是负分」，队友只有卖血给牌
    //   收益够高才值得绑定成「狂」）；模块缺失时退回旧排序。
    if (SGS.MoLvBuAI && typeof SGS.MoLvBuAI.kuangTargetScore === 'function') {
      const score = (p) => SGS.MoLvBuAI.kuangTargetScore(game, player, p, ai);
      return others.slice().sort((a, b) =>
        (score(b) - score(a)) || (a.hp || 0) - (b.hp || 0) ||
        (b.maxHp || 0) - (a.maxHp || 0));
    }
    const isEnemy = (p) => {
      if (ai && typeof ai.isEnemy === 'function') return ai.isEnemy(player, p);
      if (game && game.teamMode && typeof game.isTeammate === 'function') {
        return !game.isTeammate(player, p);
      }
      return p !== player;
    };
    const tier = (p) => {
      if (ai && typeof ai.targetPriority === 'function') {
        const n = Number(ai.targetPriority(player, p));
        if (isFinite(n)) return n;
      }
      return 0;
    };
    return others.slice().sort((a, b) => {
      const ea = isEnemy(a) ? 0 : 1, eb = isEnemy(b) ? 0 : 1;
      if (ea !== eb) return ea - eb;
      const ta = tier(a), tb = tier(b);
      if (ta !== tb) return ta - tb;
      return (a.hp || 0) - (b.hp || 0) || (b.maxHp || 0) - (a.maxHp || 0);
    });
  }

  async function redesignateKuang(game, player, dead) {
    if (!player || player.dead) return;
    clearKuangMark(player);
    if (dead) clearKuangMark(dead);
    // ★ 换了「狂」搭档 = 新的一对：本回合「对彼此首次伤害 +1」的次数重新起算
    //   （用户口径 2026-12-28）。否则旧搭档已经吃过这一回合的 +1，新搭档这回合
    //   就再也吃不到，与「每回合对彼此首次造成的伤害 +1」的直觉不符。
    player.kuangDealFirst = false;
    player.kuangTakeFirst = false;
    const target = await chooseKuangTarget(game, player, dead, true);
    if (!target) {
      player.kuangSeat = null;
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      log(player.name + ' 需要重新指定「狂」角色，但场上已无其他存活角色。', 'warn');
      return;
    }
    player.kuangSeat = target.seat;
    setKuangMarks(game, player, target);
    log('【狂魔】：' + player.name + ' 重新指定 ' + target.name + ' 为「狂」角色。', 'sys');
  }

  /* ── 角色数据 / 技能对象 ─────────────────────────────────────────── */

  const data = {
    id: 'molvbu',
    name: '魔吕布',          // 规则层 / 日志 / 技能文案用的完整名（与群·吕布区分）
    displayName: '吕布',     // ★ 角色框里写的名字：「魔」是形态，名字仍是吕布
    form: '魔',              // ★ 形态名，写在角色框内名字前面（汉仪魏碑字体）
    title: '荡宇的捷拳',
    faction: '群',
    image: 'QUN-MO-LvBu.mp4',     // 视频立绘；语音统一前缀仍为 QUN-MO-LvBu
    maxHp: 4,
    avatar: '魔',
    gender: 'male'
  };

  const skill = {
    name: '罡拳',
    titles: '夺炁 · 狂魔 · 罡拳',
    desc: '夺炁（锁定技）：一号位首个回合开始前，你执行一个不能使用延时锦囊牌的额外出牌阶段。' +
      '所有角色的初始手牌称为“炁”。你每回合对一名角色首次造成伤害后，你获得其一张“炁”。｜' +
      '狂魔：出牌阶段，你可以入魔并选择一名其他角色，你与其成为“狂”角色，' +
      '每回合对彼此首次造成的伤害+1；击杀对方后，获得对方所有“炁”。“狂”角色死亡后，你重新指定。' +
      '入魔后，每轮结束时，若本轮你未造成过伤害，你失去1点体力。｜' +
      '罡拳：若你使用的上一张牌为“炁”，你可以将一张装备牌当指定相邻角色为目标的火【杀】使用；' +
      '否则，你可以将一张锦囊牌当【决斗】使用。',
    active: true,

    /* ── 夺炁：开局前额外出牌阶段 ─────────────────────────────── */
    async onBeforeFirstTurn(player, game) {
      if (!player || player.dead || !game || !hasSkill(player, '夺炁')) return;
      if (game.over || game.aborted) return;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '夺炁');
      log(player.name + ' 发动【夺炁】，在一号位首个回合开始前执行额外出牌阶段。', 'sys');
      if (typeof game.extraPlayTurn === 'function') {
        await game.extraPlayTurn(player, { noDelayed: true, beforeRound1: true });
      }
    },

    /* ── 夺炁：每回合对每个目标首次伤害后拿一张「炁」 ───────────── */
    async onDamageDealt(player, game, target, total, info) {
      if (!player || player.dead || !game || game.over || !target) return;
      // 狂魔：本轮造成过伤害（开局前额外回合不计入第 1 轮）
      if (!game.extraPlayTurnFlag) player.kuangRoundDealt = true;
      if (!player.duoqiHitSeats || typeof player.duoqiHitSeats !== 'object') {
        player.duoqiHitSeats = {};
      }
      const key = String(target.seat);
      if (player.duoqiHitSeats[key]) return;
      player.duoqiHitSeats[key] = true;
      if (!hasSkill(player, '夺炁')) return;
      const got = await gainOneQi(game, player, target);
      if (!got) return;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '夺炁');
      log('【夺炁】：' + player.name + ' 对 ' + target.name +
        ' 首次造成伤害，获得其一张「炁」。', 'sys');   // ★ 牌局记录不写是哪张牌（用户口径 2026-12-28：不显示炁牌具体是什么）
    },

    /* ── 狂魔：入魔 + 选择「狂」角色 ──────────────────────────── */
    actions: [
      {
        name: '狂魔',
        scenes: ['play'],
        once: false,          // 整局一次由 player.kuangActive 记账
        announce: false,      // 选完目标后再播技能大字 / 语音
        usable(player, scene, game) {
          if (!player || player.dead || !player.hasSkill ||
              !player.hasSkill('狂魔')) return false;
          if (player.kuangActive) return false;
          return aliveOthers(game, player, null).length > 0;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '狂魔', scene, game)) return null;
          // ★（AI 优化 · 方案②）入魔时机：不再有主动技就秒入 —— 本回合
          //   打得出伤害才入魔（打不出就留到后面的出牌阶段，免得入魔后
          //   轮末没造成伤害白掉 1 点体力）。夺炁额外回合与正常回合同一判据。
          if (SGS.MoLvBuAI && typeof SGS.MoLvBuAI.shouldEnterMo === 'function') {
            return SGS.MoLvBuAI.shouldEnterMo(game, player, game.ai) ? '狂魔' : null;
          }
          return '狂魔';
        },
        async run(game, player) {
          if (!player || player.dead || player.kuangActive) return false;
          if (!aliveOthers(game, player, null).length) return false;
          const target = await chooseKuangTarget(game, player, null, false);
          if (!target) return false;
          player.kuangActive = true;
          player.kuangSeat = target.seat;
          player.kuangDealFirst = false;
          player.kuangTakeFirst = false;
          setKuangMarks(game, player, target);
          if (typeof game.announceSkill === 'function') game.announceSkill(player, '狂魔');
          log(player.name + ' 入魔，与 ' + target.name + ' 成为「狂」角色。', 'sys');
          return true;
        }
      }
    ],

    /* ── 狂魔：每回合对彼此首次伤害 +1（来源侧 / 受击侧都走同一钩子） ── */
    async damagePairAmp(player, game, other, dmgType, opts, role) {
      if (!player || player.dead || !other || !player.kuangActive) return 0;
      if (!hasSkill(player, '狂魔')) return 0;
      const mate = kuangTargetOf(game, player);
      if (!mate || other !== mate || mate.dead) return 0;
      if (role === 'target') {
        if (player.kuangTakeFirst) return 0;
        player.kuangTakeFirst = true;
      } else {
        if (player.kuangDealFirst) return 0;
        player.kuangDealFirst = true;
      }
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '狂魔');
      return 1;
    },

    /**
     * ★ 只读预览（【寒冰剑】AI 判断「这次杀会不会打出 ≥2 伤害」用）：
     * 与 damagePairAmp 同一判定，但**不记**「本回合首次」标记（kuangDealFirst /
     * kuangTakeFirst 不动）—— 只回答「这次伤害若照常结算，会不会 +1」。
     */
    previewDamageBonus(player, game, other, dmgType, opts, role) {
      if (!player || player.dead || !other || !player.kuangActive) return 0;
      if (!hasSkill(player, '狂魔')) return 0;
      const mate = kuangTargetOf(game, player);
      if (!mate || other !== mate || mate.dead) return 0;
      if (role === 'target') return player.kuangTakeFirst ? 0 : 1;
      return player.kuangDealFirst ? 0 : 1;
    },

    /* ── 狂魔：「狂」角色死亡后 → 击杀拿全部炁 + 重新指定 ───────── */
    async onOtherDeath(player, game, dead, killer) {
      if (!player || player.dead || !dead || !game || !player.kuangActive) return;
      if (!hasSkill(player, '狂魔')) return;
      const target = kuangTargetOf(game, player);
      if (!target || String(target.seat) !== String(dead.seat)) return;
      // 击杀对方 → 获得对方所有「炁」
      if (killer === player) {
        const got = await gainAllQi(game, player, dead);
        if (got.length) {
          log('【狂魔】：' + player.name + ' 击杀了「狂」角色 ' + dead.name +
            '，获得其所有「炁」（' + got.length + ' 张）。', 'sys');
          // ★ 牌局记录不写具体是哪几张牌（用户口径 2026-12-28：不显示炁牌具体是什么）
        }
      }
      await redesignateKuang(game, player, dead);
    },

    async onSelfDeath(player, game) {
      if (!player) return;
      const target = kuangTargetOf(game, player);
      if (target) clearKuangMark(target);
      clearKuangMark(player);
      player.kuangSeat = null;
    },

    /* ── 狂魔：入魔后每轮结束时未造成伤害 → 失去 1 点体力 ───────── */
    async onRoundEnd(player, game) {
      if (!player || player.dead || !game || game.over) return;
      if (!player.kuangActive || !hasSkill(player, '狂魔')) return;
      if (player.kuangRoundDealt) return;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '狂魔');
      log('【狂魔】：' + player.name + ' 本轮未造成过伤害，失去 1 点体力。', 'dmg');
      if (typeof game.loseHp === 'function') {
        await game.loseHp(player, 1, { reason: '狂魔' });
      } else {
        player.hp -= 1;
      }
    },

    /* ── 罡拳：转化（装备→火杀 / 锦囊→决斗） ─────────────────── */
    conversions: [
      {
        // ★ 仅出牌阶段主动「使用」：不能当「打出」响应（南蛮入侵 / 决斗），
        //   也不能用于借刀杀人的出杀响应（借刀只指定一名目标，火杀固定打相邻角色）。
        from: 'equip', to: 'sha', asType: 'huosha',
        scenes: ['play'], skill: '罡拳',
        adjacentOnly: true,
        label: '装备牌当火【杀】（相邻角色）'
      },
      {
        from: 'trick', to: 'juedou',
        scenes: ['play'], skill: '罡拳',
        label: '锦囊牌当【决斗】'
      }
    ],

    asType(player, card, to) {
      if (!player || !card || !hasSkill(player, '罡拳')) return false;
      const lastQi = !!player.lastUsedWasQi;
      if (to === 'sha' || to === 'huosha') {
        return lastQi && SGS.Cards.isEquip(card.type);
      }
      if (to === 'juedou') {
        return !lastQi && SGS.Cards.isTrick(card.type);
      }
      return false;
    },

    /** 上一张「使用」的牌是否为「炁」（跨回合保留；打出不算） */
    async onUseCardBeforeSettle(player, game, card, info) {
      if (!player || player.dead) return;
      if (info && info.how === 'play') return;
      player.lastUsedWasQi = !!(card && card.qi != null);
    }
  };

  /* =====================================================================
   * 魔吕布 AI（SGS.MoLvBuAI）：【罡拳】出牌顺序优化（「抢跑」）
   *
   *   ai.js 的 useCards 是「吃桃 → 装备 → 锦囊 → 酒 → 杀」的通用节奏，每一步
   *   都会改写 player.lastUsedWasQi（上一张「使用」的牌是不是「炁」）。等通用
   *   流程走到最后一步（9.5 useGangquan）时：
   *     · 「上一张是炁 → 装备当火杀」的窗口早被第 2 步穿装备 / 第 3 步锦囊 /
   *       第 4 步酒冲掉了（同种子实测：阶段开始已可火杀的 46 次里只打出来 3 次）；
   *     · 只剩「锦囊当决斗」偶尔能成，而且素材还会把顺手 / 过河 / 乐 / 兵粮
   *       这类高价值锦囊白白花掉。
   *   本模块只管【罡拳】这一条线，不改整体出牌顺序：
   *   · ai.js 在 useCards 开头（吃桃之前）与出杀之前各调一次 tryGangquanRush；
   *   · 9.5 的 useGangquan 也改为调用本模块（收尾兜底）。
   *
   *   导出：
   *   ★ 量纲（2027-01-02 修订，与 data/sellblood-values.js 同源）：**1 点体力 = 2.0、
   *     1 张未知牌 = 1.0、对面受 1 点伤害 = 2.0**（本模块全部评分 = 旧 1.0/0.5/1.0 口径 ×2，
   *     卖血表系数（×0.8 / ×1.5）不变；equipPower 只做品质排序，量纲无关，不变）。
   *   · nextAction(game, player, ai) → { kind:'huosha', mat, plan }
   *       | { kind:'jiu'|'tao'|'equip'|'trick', card } | null
   *     ① 上一张为炁 → 直接火杀（fireAction：净收益够才打）；
   *     ② 否则看手里有没有「炁」牌能把状态翻成 true 并立刻接上火杀：
   *        炁酒（喝下去既是炁又给火杀 +1 伤）> 炁桃（受伤时）> 炁装备（不降级
   *        地穿上）> 可用的炁锦囊；每一步都用 potentialFire 口径验过「值才打」。
   *   · fireAction(game, player, ai) → { mat, cost, gain, loss, net } | null
   *     火杀评估：相邻每个目标按「能不能落地（ai.shaLandsOn）+ 手里能当【闪】
   *     的张数（八卦阵算 0.5）+ 藤甲火伤 +1 / 酒 +1」算命中概率；
   *     敌人一刀值 = 伤害点数 × 2.0 +（狂魔：对搭档首次伤害 +1 已含在伤害点数里）+
   *     （夺炁：本回合还没伤害过的敌人首次伤害拿一张「炁」+1.2）+（残血可收 +0.9）；
   *     队友一刀 = 掉血代价（普通 2.0 / 只剩 1 血 5.2 / 主公 6.0）。
   *     ★ 邻座有队友不再一票否决：敌方期望 − 队友误伤期望 − 素材代价
   *       ≥ T.minNet (0.2) 就照打（队友手里有【闪】躲得掉 → 误伤期望按概率衰减）。
   *     素材 = 可当火杀的装备里 matCost 最低的一张：同槽多余装备 0.3 最便宜；
   *     空槽能穿的 / 身上穿着的按 1.0 + 0.7×装备品质；连弩（手里还有多张杀 /
   *     想吃连弩的角色）与残血时的白银狮子绝不拆（cost 18）。
   *   · duelAction(game, player, ai) → { mat, target } | null
   *     决斗：只打「对手杀数 ≤ 我方杀数」的敌人（对手先出杀 → 我方杀数 ≥ 对方
   *     才赢），优先狂搭档 / 对方杀少 / 血少；素材排除高价值锦囊（无中 / 无懈 /
   *     桃园 / 五谷 / 顺手 / 过河 / 乐 / 兵粮），优先炁锦囊（决斗结算完仍是
   *     「上一张为炁」→ 能接火杀）。
   * ===================================================================== */
  const MLB_AI = (function () {
    const T = {
      dmg: 2.0,         // 1 点伤害 = 2.0（量纲：1 点体力 = 2.0、1 张未知牌 = 1.0）
      minNet: 0.2,      // 火杀净收益门槛：敌方期望 − 队友误伤期望 − 素材代价 ≥ 它才打
      allyHp: 2.0,      // 队友被火杀命中掉 1 血的代价
      allyLow: 5.2,     // 队友只剩 1 血（会被打进濒死 / 被收掉）的代价
      allyLord: 6.0,    // 队友是主公（军争）的代价
      allyKill: 80,     // 会打死队友（含主公）的代价 —— 基本等于「绝不」
      allyDuoqi: 1.0,   // 打队友也能触发夺炁（队友名下还有炁 → 白拿一张）
      duoqi: 1.2,       // 夺炁：本回合还没被夺炁过的敌人 → 首次伤害白拿一张「炁」
      kuang: 2.0,       // 已并入伤害点数（对狂搭档首次伤害 +1 = 2.0），旧值保留作参照
      lethal: 0.9,      // 命中即可收掉（实际掉血 ≥ 其体力）
      killKuangBase: 2.4,    // 击杀「狂」搭档的基础加成（获得其全部炁 + 重新指定）
      killKuangPerQi: 0.8,   // 击杀「狂」搭档时每张残余「炁」的加成（最多 4 张初始牌）
      kuangAdj: 2.0,         // 狂搭档评分的「相邻」加成（罡拳火杀只能打相邻 → +1 伤得打得到）
      maxMat: 3.8       // 素材代价硬上限（再贵就不拆了）
    };
    // ★（01-01）卖血 / 给牌技能收益表已独立成通用文件 `data/sellblood-values.js`
    //   （`SGS.SellBloodValues`：称象 / 筹策 / 归心 / 穿屋 / 反馈 / 奸雄 / 放逐 / 真仪·勾陈）；
    //   本模块的 sellBloodGain 只是转发，数值全部改那个文件。
    //   沮授【矢北】（本回合首次受伤回 1 血）是「掉血抵扣」不是卖血收益，仍写在 allyHitCost 里。
    // 决斗素材绝不花的锦囊（原实现只排了前 4 种，实测顺手 / 过河 / 乐 / 兵粮也被当素材烧了）
    const AVOID_TRICK = ['wuzhong', 'wuxiekeji', 'taoyuan', 'wugufengdeng',
      'shunshou', 'guohe', 'lebusishu', 'bingliangcunduan'];
    // 决斗素材同档排序（越小越先当素材）：闪电 > 铁索 > 伤害锦囊 > 其它
    const TRICK_RANK = {
      shandian: 0, tiesuolianhuan: 1, juedou: 2, nanman: 2, wanjian: 2,
      huogong: 2, jiedaosharen: 2
    };
    // 「炁」锦囊当触发牌时的先后（与 ai.pickTrick 的优先级同表）
    const TRIGGER_TRICK_PRI = {
      wuzhong: 0, wugufengdeng: 0.5, huogong: 0.6, lebusishu: 0.9,
      bingliangcunduan: 0.95, shandian: 1, taoyuan: 1, shunshou: 2, guohe: 3,
      juedou: 4, wanjian: 5, nanman: 6, jiedaosharen: 8, tiesuolianhuan: 8.5
    };

    // 传入牌型字符串（'qinggangjian' 等）——调用处统一写 isEquip(c.type)
    const isEquip = (type) => !!(type && SGS.Cards && SGS.Cards.isEquip(type));
    const qiOf = (c) => !!(c && c.qi != null);

    /* ── 装备品质（与张松 AI 的 equipPower 同口径，独立一份免得跨角色依赖）── */

    function equipPower(card) {
      if (!card) return 0;
      const e = (SGS.Cards && typeof SGS.Cards.equipOf === 'function')
        ? (SGS.Cards.equipOf(card.type) || {}) : {};
      if (e.slot === 'weapon') {
        let v = (e.range || 1) * 0.8;
        if (e.unlimitedSha) v += 1.6;   // 诸葛连弩：多刀
        if (e.guanshi) v += 0.6;
        if (e.qinglong) v += 0.6;
        if (e.qilin) v += 0.5;
        if (e.zhangba) v += 0.4;
        if (e.hanbing) v += 0.4;
        if (e.cixiong) v += 0.3;
        if (e.guding) v += 0.3;
        if (e.fangtian) v += 0.2;
        return v;
      }
      if (e.slot === 'armor') {
        if (e.bagua) return 3.0;             // 八卦阵
        if (e.blocksBlackSha) return 2.4;    // 仁王盾
        if (e.loseHeal) return 2.2;          // 白银狮子
        if (e.fireVulnerable) return 1.8;    // 藤甲
        return 2.0;
      }
      return 1.0;                            // 坐骑：同槽效果等价
    }

    /* ── 小工具 ─────────────────────────────────────────────────────── */

    function armorOf(p) {
      return (SGS.Equipment && typeof SGS.Equipment.armorSpec === 'function')
        ? SGS.Equipment.armorSpec(p) : null;
    }

    function isEnemyOf(ai, player, t) {
      if (ai && typeof ai.isEnemy === 'function') return ai.isEnemy(player, t);
      return t !== player;
    }

    /** 目标手里能当【闪】的牌数（八卦阵额外算 0.5 张） */
    function dodgeOf(t) {
      let d = 0;
      (t.hand || []).forEach((c) => {
        if (c && typeof t.canUseAsShan === 'function' && t.canUseAsShan(c)) d++;
      });
      const sp = armorOf(t);
      if (sp && sp.bagua) d += 0.5;
      return d;
    }

    /** 相邻角色（存活、可被选为目标）——与引擎 useSha 的 adjacentOnly 同口径 */
    function adjOf(game, player) {
      return (SGS.adjacentPlayers(game, player) || []).filter((t) => t && !t.dead &&
        !(typeof t.hook === 'function' &&
          t.hook('cannotBeTarget', game, player, { type: 'sha' }, 'sha')));
    }

    /** 目标名下还剩几张「炁」（未被魔吕布自己拿走的）—— 0 张时夺炁 / 击杀拿炁都不成立 */
    function qiLeftOf(game, player, t) {
      if (!game || !player || !t || t.seat == null) return 0;
      try {
        return qiLocations(game, t.seat).filter((x) => x && x.card && !ownedBy(player, x.card)).length;
      } catch (e) { return 0; }
    }

    /**
     * 角色挨 dmg 点伤害时「卖血 / 给牌」技能带来的收益 —— **从魔吕布（我方）视角、已按敌我翻转**：
     *   正 = 打这一下对我方有利；负 = 对我方不利（详情见 `sellBloodGain` 上方注释）。
     * 数值全部在通用表 `data/sellblood-values.js`（`SGS.SellBloodValues.gain(t, dmg, isFire, ctx)`）：
     *   称象 2.6/伤、筹策 2.4/伤、反馈 2.2/伤、奸雄 2.2/次（无牌 1.0）、放逐 2.4/次、真仪·勾陈 3.0/次（属性伤 + 有勾陈标记）、
     *   穿屋 = 1.0 × 张华攻击范围（上限 3.0，穿屋已失则 0）、
     *   归心 = 每个敌方角色 2.0 − 每个己方其他角色（含魔吕布）0.6，奇数次翻面 −2.0，逐点结算。
     * 表里的数都是「被打者自己受伤能赚多少」的量级（正数），正负由 `gain()` 按
     * `ai.isEnemy(魔吕布, t)` 统一翻转：t 是队友 → 正；t 是敌人 → 负。
     * ctx 带上 game / player，动态项（归心数人头、穿屋看攻击范围）与敌我翻转才拿得到场上信息。
     */
    function sellBloodGain(t, dmg, isFire, ctx) {
      if (!t || typeof t.hasSkill !== 'function' || !(dmg > 0)) return 0;
      const SV = SGS.SellBloodValues;
      if (!SV || typeof SV.gain !== 'function') return 0;
      return SV.gain(t, dmg, isFire, ctx || {});
    }

    /** 火杀命中敌人一刀值多少（伤害点数 × T.dmg + 夺炁首伤 + 残血可收 + 击杀狂搭档拿全部炁） */
    function enemyHitValue(game, player, t, dmg) {
      let v = dmg * T.dmg;
      const hit = player.duoqiHitSeats || {};
      const qiN = qiLeftOf(game, player, t);
      if (!hit[String(t.seat)] && qiN > 0) v += T.duoqi;     // 名下没炁了就不再白拿
      const hpLoss = Math.max(0, dmg - Math.max(0, t.armor || 0));
      if (hpLoss >= (t.hp || 0) && hpLoss > 0) {
        v += T.lethal;
        // 狂魔：击杀「狂」搭档 → 一次拿走其名下所有残余「炁」（最多 4 张初始牌）
        if (player.kuangActive && String(player.kuangSeat) === String(t.seat) && qiN > 0) {
          v += T.killKuangBase + T.killKuangPerQi * qiN;
        }
      }
      return v;
    }

    /**
     * 火杀误伤队友一刀的代价（★ 方案① 追加：把队友自身价值算进去）：
     *   ① 先扣护甲（被护甲吃掉的部分不掉血）→ 掉血 hpLoss；
     *   ② 【矢北】沮授本回合首次受伤回复 1 点体力 → 首次掉血再减 1；
     *   ③ 掉血 × 每点代价（2.0；队友 ≤ 1 血 5.2；主公 6.0）；掉血 ≥ 其体力（会打死队友）→ 80；
     *   ④ 减去卖血 / 给牌技能的队伍收益（sellBloodGain）—— 收益高到盖过掉血时返回负数
     *      （此时由 evalHuosha 计入「收益」侧，即打队友反而赚）。
     */
    function allyHitCost(game, player, t, dmg, isFire) {
      const armor = Math.max(0, t.armor || 0);
      let hpLoss = Math.max(0, dmg - armor);
      if (hpLoss > 0 && typeof t.hasSkill === 'function' && t.hasSkill('矢北') &&
          !((t.turnDamageCount || 0) > 0)) {
        hpLoss = Math.max(0, hpLoss - 1);        // 矢北：本回合首次受伤回 1 血
      }
      if (hpLoss >= (t.hp || 0)) {
        if (hpLoss > 0) return T.allyKill;       // 会打死队友 —— 绝不
        hpLoss = 0;
      }
      let c = (t.hp || 0) <= 1 ? T.allyLow : T.allyHp;
      if (t.isLord || t.identity === 'lord') c = Math.max(c, T.allyLord);
      let cost = hpLoss * c;
      // 潘淑【威仪】队友：受伤者体力 ≤ 潘淑体力时可令其回复 1 点（每名角色限一次）
      if (isFire && game) {
        const pan = (game.players || []).find((p) => p && p !== player && p !== t && !p.dead &&
          typeof p.hasSkill === 'function' && p.hasSkill('威仪'));
        if (pan && isEnemyOf(game.ai, player, pan) === false && (pan.hp || 0) >= (t.hp || 0)) {
          cost = Math.max(0, cost - T.allyHp);   // 潘淑把这一刀回上去
        }
      }
      cost -= sellBloodGain(t, dmg, isFire, { game: game, player: player, ai: game && game.ai });
      return cost;
    }

    /**
     * 火杀期望：相邻每个目标按「能不能落地 + 出手里能当闪的张数（八卦 0.5）」算命中概率；
     * 命中后按「伤害（1 + 酒 + 藤甲 + 对狂搭档首伤 +1）」（对狂搭档的 +1 同样落在队友身上）。
     *   · 敌人：enemyHitValue（dmg + 夺炁 + 残血收人头 + 击杀狂搭档拿全部炁）
     *   · 队友：allyHitCost（护甲 / 矢北 / 卖血技能收益都算进去，可为负 = 反而赚）
     *           + 魔吕布自己的【夺炁】（打队友首伤同样拿其一张炁）计 allyDuoqi
     */
    function evalHuosha(game, player, ai, mat, extraJiu) {
      const eff = { type: 'huosha', damageType: 'fire', color: mat && mat.color, suit: mat && mat.suit };
      const adj = adjOf(game, player);
      const baseDmg = 1 + ((player.jiuBuff || extraJiu) ? 1 : 0);
      let gain = 0, loss = 0;
      adj.forEach((t) => {
        if (!ai || typeof ai.shaLandsOn !== 'function' || !ai.shaLandsOn(player, t, eff)) return;
        const p = Math.max(0, 1 - Math.min(1, dodgeOf(t)));
        if (p <= 0) return;
        const sp = armorOf(t);
        let dmg = baseDmg + ((sp && sp.fireVulnerable) ? 1 : 0);   // 藤甲：火伤 +1
        if (player.kuangActive && String(player.kuangSeat) === String(t.seat) &&
            !player.kuangDealFirst) dmg += 1;                       // 狂魔：对狂搭档首次伤害 +1
        if (isEnemyOf(ai, player, t)) {
          gain += p * enemyHitValue(game, player, t, dmg);
        } else {
          const c = allyHitCost(game, player, t, dmg, true);
          if (c >= 0) loss += p * c; else gain += p * (-c);
          // 夺炁：对队友首次伤害照样拿其一张「炁」（队友名下还有炁才成立）
          if (!(player.duoqiHitSeats || {})[String(t.seat)] && qiLeftOf(game, player, t) > 0) {
            gain += p * T.allyDuoqi;
          }
        }
      });
      return { gain: gain, loss: loss, adj: adj };
    }

    /** 装备区 + 手牌里所有装备牌（罡拳火杀的素材候选） */
    function equipMats(player) {
      const pool = (SGS.Zones && typeof SGS.Zones.conversionCards === 'function')
        ? SGS.Zones.conversionCards(player).map((e) => e.card)
        : (player.hand || []).slice();
      return (pool || []).filter((c) => c && isEquip(c.type));
    }

    /**
     * 这张装备当火杀素材的「机会成本」（越大越舍不得）：
     *   · 同槽已经有不比它差的装备 → 多余装备 0.3（最便宜）；
     *   · 能换掉身上更差的 → 换装牌，按品质差算；
     *   · 空槽能穿的 / 身上正穿着的 → 1.0 + 0.7 × 装备品质；
     *   · 连弩（多杀核心）与残血时的白银狮子 → 18（不拆）。
     */
    function matCost(player, c) {
      const slot = (SGS.Equipment && SGS.Equipment.slotOf) ? SGS.Equipment.slotOf(c.type) : null;
      const cur = (slot && player.equips) ? player.equips[slot] : null;
      const pw = equipPower(c);
      const inHand = (player.hand || []).indexOf(c) >= 0;
      if (inHand) {
        if (cur && cur.type !== c.type && equipPower(cur) < pw) {
          return 0.9 + 0.5 * (pw - equipPower(cur));
        }
        if (cur) return 0.3;             // 同名 / 身上已有更好的 → 多余装备
        return 1.0 + 0.7 * pw;           // 空槽：本来能穿
      }
      // 身上穿着的
      if (c.type === 'zhugeliannu') {
        const shaN = (player.hand || []).filter((x) => x && SGS.Cards.isSha(x.type)).length;
        const seeker = SGS.Equipment && SGS.Equipment.wantsCrossbow &&
          SGS.Equipment.wantsCrossbow(player);
        if (shaN >= 2 || seeker) return 18;   // 多刀核心
      }
      if (c.type === 'baiyinshizi' && (player.hp || 0) * 2 < (player.maxHp || 0)) return 18;
      return 1.0 + 0.7 * pw;
    }

    /** 穿上这件装备不会降级：空槽 / 同名 / 品质不低于身上那件 */
    function wearOk(player, c) {
      const slot = (SGS.Equipment && SGS.Equipment.slotOf) ? SGS.Equipment.slotOf(c.type) : null;
      if (!slot) return false;
      const cur = player.equips ? player.equips[slot] : null;
      if (!cur) return true;
      if (cur.type === c.type) return true;
      return equipPower(c) >= equipPower(cur);
    }

    /** 选出最优素材并算净收益（不管 lastUsedWasQi / 出杀次数 —— 那是调用方的事） */
    function pickFire(game, player, ai, extraJiu) {
      if (!adjOf(game, player).length) return null;
      const mats = equipMats(player);
      if (!mats.length) return null;
      let best = null;
      mats.forEach((c) => {
        const cost = matCost(player, c) - (qiOf(c) ? 0.1 : 0);   // 炁素材略优先（打完还是炁）
        if (!best || cost < best.cost) best = { mat: c, cost: cost };
      });
      if (!best || best.cost > T.maxMat) return null;
      const ev = evalHuosha(game, player, ai, best.mat, extraJiu);
      const net = ev.gain - ev.loss - best.cost;
      return { mat: best.mat, cost: best.cost, gain: ev.gain, loss: ev.loss, net: net };
    }

    /** 火杀动作（要求此刻 lastUsedWasQi = true 且还有出杀次数） */
    function fireAction(game, player, ai) {
      if (!player || player.dead || !game || game.over) return null;
      if (!player.lastUsedWasQi) return null;
      if (typeof player.canPlaySha === 'function' && !player.canPlaySha()) return null;
      const r = pickFire(game, player, ai, false);
      if (!r || r.gain <= 0 || r.net < T.minNet) return null;
      return r;
    }

    /**
     * 抢跑下一步：{ kind:'huosha', mat, plan } | { kind:'jiu'|'tao'|'equip'|'trick', card } | null
     */
    function nextAction(game, player, ai) {
      if (!player || player.dead || !game || game.over) return null;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('罡拳')) return null;
      if (player.lastUsedWasQi) {
        const f = fireAction(game, player, ai);
        return f ? { kind: 'huosha', mat: f.mat, plan: f } : null;
      }
      // 还没「炁」：看能不能先打一张「炁」牌把状态翻成 true、紧接着接火杀
      if (typeof player.canPlaySha === 'function' && !player.canPlaySha()) return null;
      const hand = player.hand || [];
      const qiCards = hand.filter(qiOf);
      if (!qiCards.length) return null;
      const blocked = (c) => !!(ai && typeof ai.heartBlocked === 'function' && ai.heartBlocked(player, c));
      // ① 炁酒：还没喝酒 / 没酒 buff——喝下去既是炁又给火杀 +1 伤（按喝了酒重算）
      if (!player.jiuUsed && !player.jiuBuff) {
        const jiu = qiCards.find((c) => c.type === 'jiu' && !blocked(c));
        if (jiu) {
          const pj = pickFire(game, player, ai, true);
          if (pj && pj.gain > 0 && pj.net >= T.minNet) return { kind: 'jiu', card: jiu };
        }
      }
      // 其余触发牌按「当前状态」验一次：打完能接上值的火杀才铺垫
      const pre = pickFire(game, player, ai, false);
      if (!pre || pre.gain <= 0 || pre.net < T.minNet) return null;
      // ② 炁桃：受伤时（满血吃不了）
      if ((player.hp || 0) < (player.maxHp || 0)) {
        const tao = qiCards.find((c) => c.type === 'tao' && !blocked(c));
        if (tao) return { kind: 'tao', card: tao };
      }
      // ③ 炁装备：穿上去不降级（穿完它自己就在装备区，照样能当火杀素材）
      const eq = qiCards.find((c) => isEquip(c.type) && wearOk(player, c) && !blocked(c));
      if (eq) return { kind: 'equip', card: eq };
      // ④ 炁锦囊：合法且 AI 认为值得打（trickWorthForTeam），按 pickTrick 的优先级挑
      const trickOk = (c) => {
        if (!SGS.Cards.isTrick(c.type)) return false;
        if (c.type === 'wuxiekeji') return false;
        const chk = SGS.Tricks.canUse(game, player, c);
        if (!chk || !chk.ok) return false;
        if (ai && typeof ai.trickWorthForTeam === 'function' &&
            !ai.trickWorthForTeam(game, player, c)) return false;
        return true;
      };
      const trList = qiCards.filter((c) => trickOk(c))
        .sort((a, b) => (TRIGGER_TRICK_PRI[a.type] ?? 9) - (TRIGGER_TRICK_PRI[b.type] ?? 9));
      if (trList.length) return { kind: 'trick', card: trList[0] };
      return null;
    }

    /**
     * 决斗动作（lastUsedWasQi = false 时的分支）：
     *   目标：只打「对手手牌【杀】数 ≤ 我方可用杀数」的敌人（对手先出杀，我方
     *   杀数 ≥ 对方才赢）；评分（越小越优先，量纲 1 点体力/1 点伤害 = 2.0）：
     *     − 击杀「狂」搭档且其名下还有炁 → 一次拿走全部（最多 4 张初始牌）
     *     − 狂搭档首次伤害 +1（2.0）/ 夺炁还没拿过的（1.2，且其名下还有炁）
     *     + 对方杀数 × 0.9 + 体力 × 0.6（杀少、血少优先）
     *   素材：排除高价值锦囊；炁锦囊优先（决斗完还能接火杀）→ 闪电 → 铁索 →
     *   其它伤害锦囊；同档按 ai.pickDiscards 的弃牌序位。
     */
    function duelAction(game, player, ai) {
      if (!player || player.dead || !game || game.over) return null;
      if (player.lastUsedWasQi) return null;
      const hand = player.hand || [];
      const tricks = hand.filter((c) => c && SGS.Cards.isTrick(c.type) &&
        AVOID_TRICK.indexOf(c.type) < 0 &&
        typeof player.canUseAsType === 'function' && player.canUseAsType(c, 'juedou'));
      if (!tricks.length) return null;
      const legal = SGS.Tricks.canUse(game, player, { type: 'juedou', name: '决斗' });
      if (!legal || !legal.ok || !legal.targets || !legal.targets.length) return null;
      const foes = legal.targets.filter((t) => t && t !== player && !t.dead &&
        isEnemyOf(ai, player, t));
      if (!foes.length) return null;
      const mySha = hand.filter((c) => c &&
        typeof player.canUseAsSha === 'function' && player.canUseAsSha(c)).length;
      const shaOf = (t) => (t.hand || []).filter((c) => c && SGS.Cards.isSha(c.type)).length;
      const cand = foes.filter((t) => shaOf(t) <= mySha);
      if (!cand.length) return null;
      const hitSeats = player.duoqiHitSeats || {};
      const scoreOf = (t) => {
        let sc = 0;
        const qiN = qiLeftOf(game, player, t);
        const isKuang = player.kuangActive && String(player.kuangSeat) === String(t.seat);
        const hp = (t.hp || 0) - Math.max(0, t.armor || 0);   // 决斗 1 伤：护甲吃掉则打不死
        if (isKuang && !player.kuangDealFirst) sc -= 2.0;              // 狂搭档首次 +1 伤（= 2.0）
        if (!hitSeats[String(t.seat)] && qiN > 0) sc -= 1.2;            // 夺炁还没拿过（1 张牌 = 1.0，略溢价）
        if (isKuang && hp <= 1 && qiN > 0) sc -= (T.killKuangBase + T.killKuangPerQi * qiN);
        sc += shaOf(t) * 0.9 + (t.hp || 0) * 0.6;
        return sc;
      };
      cand.sort((a, b) => (scoreOf(a) - scoreOf(b)) ||
        (b.maxHp || 0) - (a.maxHp || 0));
      const target = cand[0];
      const order = (ai && typeof ai.pickDiscards === 'function')
        ? (ai.pickDiscards(player, hand.length) || []) : [];
      const pos = (c) => {
        const i = order.findIndex((id) => String(id) === String(c.id));
        return i < 0 ? 999 : i;
      };
      const ranked = tricks.slice().sort((a, b) => {
        const qa = qiOf(a) ? 0 : 1, qb = qiOf(b) ? 0 : 1;
        if (qa !== qb) return qa - qb;
        const ra = TRICK_RANK[a.type] ?? 3, rb = TRICK_RANK[b.type] ?? 3;
        if (ra !== rb) return ra - rb;
        return pos(a) - pos(b);
      });
      return { mat: ranked[0], target: target };
    }

    /* ══════════════════════════════════════════════════════════════════
     * ★ 方案②：狂魔入魔时机（b）+ 搭档评分（可考虑卖血 / 给牌队友）
     * ══════════════════════════════════════════════════════════════════ */

    /**
     * 本回合能不能造成伤害（入魔判据，夺炁额外回合与正常回合同一口径）：
     *   ① 罡拳火杀此刻就位（lastUsedWasQi && 火杀净收益达标）或可铺垫（炁牌 → 火杀）；
     *   ② 罡拳决斗有合格目标（对手杀数 ≤ 我方）；
     *   ③ 手里有能落地的【杀】（ai.canLandSha）；
     *   ④ 手里有能放的伤害锦囊（南蛮 / 万箭 / 火攻 / 决斗，canUse.ok 且 trickWorthForTeam）。
     */
    function canDealDamageThisTurn(game, player, ai) {
      if (!game || !player || player.dead || game.over) return false;
      const A = ai || game.ai;
      if (nextAction(game, player, A)) return true;
      if (A && typeof A.canLandSha === 'function' && A.canLandSha(game, player)) return true;
      const hand = player.hand || [];
      return hand.some((c) => {
        if (!c || !SGS.Cards.isTrick(c.type)) return false;
        if (['nanman', 'wanjian', 'huogong', 'juedou'].indexOf(c.type) < 0) return false;
        const chk = SGS.Tricks.canUse(game, player, c);
        if (!chk || !chk.ok) return false;
        if (A && typeof A.trickWorthForTeam === 'function' && !A.trickWorthForTeam(game, player, c)) return false;
        return true;
      });
    }

    /** 入魔时机：本回合打得出伤害才入魔（打不出就等到后面的出牌阶段） */
    function shouldEnterMo(game, player, ai) {
      if (!player || player.kuangActive) return false;
      return canDealDamageThisTurn(game, player, ai);
    }

    /**
     * 狂魔搭档评分（越大越优先；量纲 1 点体力 = 2.0、1 张牌 = 1.0）：
     *   · 敌人：基础 6.0 + 残余炁（击杀一次拿走）×0.36 + 已损体力×0.30
     *           − 卖血收益×0.8（表值与 sc 同为 2.0 量纲，系数不变）
     *           − 军争 targetPriority×0.5 − 矢北 0.8；
     *   · 队友（仅 ai.isTeammate 认定）：1.2 + 卖血收益×1.5，卖血收益 < 0.8 再 −3.0
     *           （没卖血能力的不绑）；主公 −4.0；自己 ≤ 2 血 −1.6（怕队友的狂 +1 反噬）；
     *   · 军争身份未定的（isTeammate 为假）一律 −10（不把不确定的人绑成「狂」）。
     */
    function kuangTargetScore(game, player, t, ai) {
      if (!t || t === player || t.dead || !game) return -999;
      const A = ai || game.ai;
      // ★ 相邻加成：魔吕布的【罡拳】火杀只能打相邻角色（全伤害 +1 的收益要靠这一刀打出来），
      //   实测（2v2 同种子 80 局）：绑非相邻的敌人当「狂」→ 胜率 25%，绑相邻的 → 53%。
      const adj = (SGS.adjacentPlayers ? (SGS.adjacentPlayers(game, player) || []) : []);
      const isAdj = adj.indexOf(t) >= 0;
      const isEnemy = isEnemyOf(A, player, t);
      if (isEnemy) {
        let sc = 6.0;
        const qiN = qiLeftOf(game, player, t);
        sc += qiN * 0.36;                                   // 击杀后一次拿走其剩余炁
        sc += Math.max(0, (t.maxHp || 0) - (t.hp || 0)) * 0.30;   // 残血更好击杀
        // 敌方卖血技 → 给他 +1 伤是送牌：sellBloodGain 对敌人返回负值（他赚 = 我方亏），
        //   sc 越大越不优先，所以这里是「+= 负值」= 扣分
        sc += sellBloodGain(t, 1, false, { game: game, player: player, ai: A }) * 0.8;
        if (A && typeof A.targetPriority === 'function') {
          const tp = Number(A.targetPriority(player, t));
          if (isFinite(tp)) sc -= tp * 0.5;
        }
        if (typeof t.hasSkill === 'function' && t.hasSkill('矢北')) sc -= 0.8;
        if (isAdj) sc += T.kuangAdj;
        return sc;
      }
      const isMate = !!(A && typeof A.isTeammate === 'function' && A.isTeammate(player, t));
      if (!isMate) return -10;                              // 军争身份未定 → 不当狂
      const sb = sellBloodGain(t, 1, false, { game: game, player: player, ai: A });
      let sc = 1.2 + sb * 1.5 + (isAdj ? T.kuangAdj : 0);
      if (sb < 0.8) sc -= 3.0;                              // 没有卖血收益的队友基本不绑
      if (t.isLord || t.identity === 'lord') sc -= 4.0;     // 主公不绑
      if ((player.hp || 0) <= 2) sc -= 1.6;                 // 自己残血：怕狂 +1 反噬
      return sc;
    }

    /* ══════════════════════════════════════════════════════════════════
     * ★ 方案③：夺炁目标摊开 + 击杀狂搭档一次拿全部炁
     *   targetScore(game, player, t, ai)：game.js selectTarget 的 AI 排序里，
     *   魔吕布的「单目标选择」
     *   （杀 / 决斗 / 火攻 / 借刀 …）综合评分（越小越优先；量纲 1 点体力 = 2.0）：
     *     体力 × 2.0（原有口径：残血优先）
     *     − 2.4  本回合还没夺过炁、且其名下还有炁（摊开伤害，每人都摸一张）
     *     − 3.0  这一下能收掉（掉血 ≥ 体力，含护甲抵扣）
     *     − 1.2  狂搭档首次伤害 +1（= 2.0 伤）
     *     − (3.0 + 1.0×残余炁)  能击杀狂搭档 → 一次拿走其全部「炁」（最多 4 张）
     *   非敌方（军争未定身份）只按体力排，不加任何夺炁分。
     *   （game.js selectTarget 的 sortKey = targetPriority × 40 + targetScore，档位权重同步 ×2）
     * ══════════════════════════════════════════════════════════════════ */
    function targetScore(game, player, t, ai) {
      if (!t) return 0;
      let sc = (t.hp || 0) * 2.0;
      if (!player || player.dead) return sc;
      const A = ai || (game && game.ai);
      if (!isEnemyOf(A, player, t)) return sc;
      const qiN = qiLeftOf(game, player, t);
      const armor = Math.max(0, t.armor || 0);
      const hpLoss = Math.max(0, 1 - armor);
      const lethal = hpLoss >= (t.hp || 0);
      if (!((player.duoqiHitSeats || {})[String(t.seat)]) && qiN > 0) sc -= 2.4;
      if (lethal) sc -= 3.0;
      if (player.kuangActive && String(player.kuangSeat) === String(t.seat)) {
        if (!player.kuangDealFirst) sc -= 1.2;
        if (lethal && qiN > 0) sc -= (3.0 + 1.0 * qiN);
      }
      return sc;
    }

    /* ══════════════════════════════════════════════════════════════════
     * ★ 方案④：pickDiscards 保炁
     *   qiKeepValue(player, card) > 0 → 弃牌阶段把手里带「炁」的牌往后排
     *   （抵掉同样数值的 rank：非炁的杀先弃、炁杀留住）。实测决定是否启用，
     *   由 ai.js pickDiscards 读取；值为 0 即不保。
     * ══════════════════════════════════════════════════════════════════ */
    /**
     * 弃牌阶段是否「保炁」（把手里带「炁」的牌往后排，留给罡拳当铺垫素材）：
     *   同种子 A/B 200 对 ×4 模式实测（胜局合计）：不保 542 / 保炁（0.9）538
     *   —— 持平略偏不保（保炁让 2v2 火杀 416→426 次，但胜局没多），按实测取 0（不保）。
     *   机制保留：`SGS.MoLvBuAI.setQiKeep(v)` 可随时打开（ai.js pickDiscards 动态读）。
     */
    let QI_KEEP = 0;
    function qiKeepValue(player, card) {
      if (!(QI_KEEP > 0)) return 0;
      if (!player || !card || card.qi == null) return 0;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('夺炁')) return 0;
      return QI_KEEP;
    }

    return {
      nextAction: nextAction,
      fireAction: fireAction,
      duelAction: duelAction,
      evalHuosha: evalHuosha,
      matCost: matCost,
      equipPower: equipPower,
      // ★ 方案① 追加：打队友的队友价值评估（卖血技 / 护甲 / 矢北 / 夺炁）
      sellBloodGain: sellBloodGain,
      allyHitCost: allyHitCost,
      // ★ 方案②：入魔时机 + 搭档评分
      canDealDamageThisTurn: canDealDamageThisTurn,
      shouldEnterMo: shouldEnterMo,
      kuangTargetScore: kuangTargetScore,
      // ★ 方案③：夺炁目标摊开
      targetScore: targetScore,
      // ★ 方案④：保炁
      qiKeepValue: qiKeepValue,
      setQiKeep: function (v) { QI_KEEP = Number(v) || 0; },
      getQiKeep: function () { return QI_KEEP; }
    };
  })();
  SGS.MoLvBuAI = MLB_AI;

  Characters[data.id] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
