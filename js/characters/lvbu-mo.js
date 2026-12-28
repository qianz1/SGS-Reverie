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

  Characters[data.id] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
