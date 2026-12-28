/**
 * characters/zhangqiying.js
 * 【群】张琪瑛 —— 体力 3，女，称号「禳祷西东」，三技能「法箓 / 真仪 / 点化」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   法箓（锁定技）
 *     · onGameStart(game, player)：游戏开始时获得 ♠紫微 / ♣后土 / ♥玉清 / ♦勾陈
 *       四种标记（每种限 1 枚，统称「法箓」标记）。
 *     · onCardsDiscarded(player, game, cards)：当自己的牌**因弃置**置入弃牌堆后，
 *       按这些牌的花色补齐对应标记。只统计「弃置」—— 使用 / 打出的牌不算
 *       （规则层用 `discardConsumed(..., { discard: true })` 与 `noteDiscards()`
 *       两种入口区分，见 game.js）。
 *     · 标记存在 `player.marks = { 名称: { suit, tone, desc } }`，UI 由
 *       `ui.renderMarks()` 画在角色框右侧内沿（竖排玉牌，悬停看说明）。
 *
 *   真仪（对应时机「可以」弃置对应标记，执行对应效果）
 *     · 紫微：一张判定牌生效前，将判定**结果**改为 ♠5 或 ♥5
 *       → modifyJudge() 返回 `{ judgeOverride: { suit, rank } }`：
 *         ★ 只改结果、不改牌 —— 判定牌仍是牌堆顶那张（真实花色点数不变、
 *         照常进弃牌堆 / 照常被【洛神】拿走），只把「生效 / 失效」按新结果算
 *         （judge.js 把覆盖值套在副本上交给 isEffective，原牌一字不改）。
 *         ★ 真人：**触发即问**（`game.askOptional`，不看判定归谁、结果对谁有利），
 *         先问是否发动，再 `game.askChoice` 在 ♥5 / ♠5 里挑。
 *         AI：只在「改完能把结果翻成对自己有利」时才花标记，优先 ♠5。
 *     · 后土：当你于回合外需要使用【桃】时，将一张牌当【桃】使用
 *       → conversions（from 'any' → tao，仅 brink 场景）+ asType 里用
 *         `player.faluMyTurn` 卡「回合外」；用完后由 Game 的
 *         `hook('onRescueTao')` 通知这里消耗标记。
 *     · 玉清：当你造成伤害时，令此伤害 +1
 *       → damageAmp()（与【古锭刀】同一时点，在【白银狮子】减伤之前）。
 *     · 勾陈：当你受到属性伤害后，从牌堆中随机获得三种类别的牌各一张
 *       → onDamaged()，info.dmgType 为 fire / thunder 时触发。
 *
 *   点化（准备阶段或结束阶段）
 *     · 观看牌堆顶 X 张（X = 标记数），以任意顺序置于牌堆顶或牌堆底。
 *       → onPrepare() / onEnd()，复用【观星】的两排排序面板
 *         （`ui.waitGuanying(..., { title: '点化' })`）；AI 自己排序：
 *         自己（或队友）接下来要摸牌就把好牌放顶，否则把差牌放顶。
 *
 * 立绘 assets/characters/QUN-ZhangQiYing.webp（core.js 按势力自动补前缀，
 * 缺图时 UI 的 probeArt() 回退到 CSS 卡面，不影响规则）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const SPADE = '\u2660';    // ♠
  const CLUB = '\u2663';     // ♣
  const HEART = '\u2665';    // ♥
  const DIAMOND = '\u2666';  // ♦

  /** 四象法箓：花色 → 标记名 / 配色 / 效果说明（顺序即 UI 里的竖排顺序） */
  const MARKS = [
    { name: '紫微', suit: SPADE, tone: 'ziwei',
      desc: '一张判定牌生效前，将结果改为 ♠5 或 ♥5' },
    { name: '后土', suit: CLUB, tone: 'houtu',
      desc: '回合外需要使用【桃】时，将一张牌当【桃】使用' },
    { name: '玉清', suit: HEART, tone: 'yuqing',
      desc: '你造成伤害时，令此伤害 +1' },
    { name: '勾陈', suit: DIAMOND, tone: 'gouchen',
      desc: '你受到属性伤害后，随机获得三种类别的牌各一张' }
  ];
  const MARK_BY_SUIT = {};
  MARKS.forEach((m) => { MARK_BY_SUIT[m.suit] = m; });

  /** 判定「生效」对判定者**有利**的时机（其余按「生效 = 不利」处理） */
  const JUDGE_GOOD = ['八卦阵', '八阵', '洛神', '反馈'];
  /** 点化 / 排序时用的粗略牌价值（越大越好） */
  const CARD_VALUE = {
    tao: 100, wuzhong: 92, wugu: 70, sha: 66, shan: 62, jiu: 58,
    huosha: 60, leisha: 60, juedou: 44, shunshou: 46, guohe: 44,
    wanjian: 40, nanman: 40, huogong: 40, wuxiekeji: 56,
    lebusishu: 36, bingliangcunduan: 34, taoyuan: 32,
    jiedaosharen: 8, tiesuolianhuan: 8, shandian: 6
  };

  /* ── 标记工具 ──────────────────────────────────────────────── */

  function hasMark(player, name) {
    return !!(player && player.marks && player.marks[name]);
  }

  function markCount(player) {
    return (player && player.marks) ? Object.keys(player.marks).length : 0;
  }

  function markList(player) {
    return MARKS.filter((m) => hasMark(player, m.name));
  }

  /** 获得一枚标记（已有则忽略），返回是否真的新获得 */
  function addMark(player, name) {
    const def = MARKS.find((m) => m.name === name);
    if (!player || !def || hasMark(player, name)) return false;
    if (!player.marks) player.marks = {};
    player.marks[name] = { suit: def.suit, tone: def.tone, desc: def.desc };
    return true;
  }

  /** 弃置一枚标记，返回是否真的弃掉了 */
  function takeMark(player, name) {
    if (!hasMark(player, name)) return false;
    delete player.marks[name];
    return true;
  }

  const log = (msg, cls) => { if (SGS.log) SGS.log(msg, cls); };
  const render = (game) => {
    if (game && game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  };

  /* ── 紫微：只改「判定结果」，判定牌本身不变 ──────────────── */

  /** 网格 / 候选结果的花色行顺序（与界面一致：♠ ♥ ♣ ♦） */
  const SUIT_ORDER = [SPADE, HEART, CLUB, DIAMOND];
  /** 点数从左到右的顺序（A → K） */
  const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

  function suitColor(suit) {
    return (suit === HEART || suit === DIAMOND) ? 'red' : 'black';
  }

  /** 一格判定结果；非法组合返回 null */
  function makeResult(suit, rank) {
    const r = String(rank == null ? '' : rank).toUpperCase();
    if (SUIT_ORDER.indexOf(suit) < 0 || RANKS.indexOf(r) < 0) return null;
    return { suit: suit, rank: r, color: suitColor(suit) };
  }

  /**
   * ★ 这一格结果会让判定「生效」吗？
   *   把结果套在判定牌的**副本**上交给 ctx.isEffective —— 原牌一字不改
   *   （真实花色点数、归属、去向都不受影响）。
   */
  function resultEffective(ctx, card, res) {
    const view = Object.assign({}, card, {
      suit: res.suit, rank: res.rank, color: res.color
    });
    return !!ctx.isEffective(view, res.color);
  }

  /** 52 种判定结果（行优先：花色 × 点数，与界面网格一一对应） */
  /* 说明：紫微只在 ♠5 / ♥5 之间选（玩家三选一），所以这里只留构造工具。 */

  /* ── 勾陈：随机三种类别的牌各一张 ─────────────────────────── */

  async function drawByCategories(game, player) {
    const deck = game.deck;
    const pile = (deck && deck.drawPile) || [];
    const cats = ['basic', 'trick', 'equip'];
    const picked = [];
    for (const cat of cats) {
      const idxs = [];
      for (let i = 0; i < pile.length; i++) {
        const c = pile[i];
        if (c && c.category === cat && picked.indexOf(c) < 0) idxs.push(i);
      }
      if (!idxs.length) continue;
      picked.push(pile[idxs[Math.floor(Math.random() * idxs.length)]]);
    }
    if (!picked.length) return [];
    picked.forEach((c) => {
      const i = pile.indexOf(c);
      if (i >= 0) pile.splice(i, 1);
    });
    // 与摸牌同款动画：真人走插入手牌动画，AI 飞向角色框
    let handled = false;
    if (game.ui && typeof game.ui.animateDraw === 'function') {
      handled = await game.ui.animateDraw(picked, player, game);
    }
    if (!handled) {
      picked.forEach((c) => player.hand.push(c));
      render(game);
    }
    return picked;
  }

  /* ── 点化：牌堆顶排序 ────────────────────────────────────── */

  function cardValue(c) {
    if (!c) return 0;
    if (CARD_VALUE[c.type] != null) return CARD_VALUE[c.type];
    if (SGS.Cards && SGS.Cards.isEquip(c.type)) return 50;
    return 30;
  }

  async function dianhua(game, player, phase) {
    const x = markCount(player);
    if (!x) return;
    const pile = (game.deck && game.deck.drawPile) || [];
    const n = Math.min(x, pile.length);
    if (!n) return;

    // 「可以」：真人先问一句（AI 视为自动发动 —— 纯看牌 + 排序，无副作用）
    if (SGS.isDecider(player)) {
      const yes = await game.askOptional(player, {
        name: '点化',
        desc: '【点化】（' + phase + '）：是否观看牌堆顶 ' + n +
          ' 张牌（法箓标记 ' + x + ' 枚），并按任意顺序置于牌堆顶或牌堆底？',
        yes: '发动【点化】', no: '不发动'
      });
      if (!yes) return;
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '点化');

    const cards = game.deck.draw(n);
    if (!cards.length) return;
    let top = [];
    let bottom = [];
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitGuanying === 'function') {
      const res = await game.ui.waitGuanying(game, player, cards, {
        title: '点化',
        tip: '观看牌堆顶 ' + cards.length + ' 张',
        hint: '【点化】：调整牌序，把牌分到「牌堆顶 / 牌堆底」，排好后点【确认】。'
      });
      const ids = (list) => (Array.isArray(list) ? list : []);
      const byId = {};
      cards.forEach((c) => { byId[String(c.id)] = c; });
      top = ids(res && res.top).map((id) => byId[String(id)]).filter(Boolean);
      bottom = ids(res && res.bottom).map((id) => byId[String(id)]).filter(Boolean);
      // 兜底：没被分到任何一排的牌放回牌堆顶（不丢牌）
      cards.forEach((c) => {
        if (top.indexOf(c) < 0 && bottom.indexOf(c) < 0) top.push(c);
      });
    } else {
      // AI：自己（或队友）接下来摸牌 → 好牌放顶；否则把差牌放顶，好牌压底
      const sorted = cards.slice().sort((a, b) => cardValue(b) - cardValue(a));
      const next = (typeof game.turnOrderFrom === 'function')
        ? game.turnOrderFrom(player, false)[0] : null;
      const allyNext = !next || next === player ||
        SGS.aiAlly(game, player, next);
      const goodOnTop = phase === '准备阶段' || allyNext;
      const keep = Math.min(2, sorted.length);   // 前两张决定下一次摸牌
      if (goodOnTop) {
        top = sorted.slice(0, keep);
        bottom = sorted.slice(keep);
      } else {
        top = sorted.slice(-keep).reverse();     // 最差的在最上面
        bottom = sorted.slice(0, sorted.length - keep);
      }
    }
    if (top.length) game.deck.putOnTop(top);
    if (bottom.length) game.deck.putBottom(bottom);
    log(player.name + ' 发动【点化】，观看牌堆顶 ' + cards.length +
      ' 张牌并重新排列（牌堆顶 ' + top.length + ' 张 / 牌堆底 ' +
      bottom.length + ' 张）。', 'sys');
    render(game);
  }

  /* ── 角色数据 ────────────────────────────────────────────── */

  const data = {
    id: 'zhangqiying',
    name: '张琪瑛',
    displayName: '张琪瑛',
    introName: '张琪瑛',
    title: '禳祷西东',
    faction: '群',
    image: 'ZhangQiYing.webp',   // → QUN-ZhangQiYing.webp
    maxHp: 3,
    avatar: '张',
    gender: 'female'
  };

  /* ── 技能实现 ────────────────────────────────────────────── */

  const skill = {
    name: '真仪',
    titles: '法箓 · 真仪 · 点化',
    desc: '法箓（锁定技）：当你的牌因弃置而置入弃牌堆后，根据这些牌的花色，你获得对应标记：' +
          '♠，“紫微”；♣，“后土”；♥，“玉清”；♦，“勾陈”' +
          '（每种标记限拥有1枚，均称为“法箓”标记）。游戏开始时，你获得以上四种标记。｜' +
          '真仪：你可以于对应时机弃对应标记并执行对应效果：' +
          '“紫微”，当一张判定牌生效前，将结果改为♠5或♥5；' +
          '“后土”，当你于回合外需要使用【桃】时，将一张牌当【桃】使用；' +
          '“玉清”，当你造成伤害时，令此伤害+1；' +
          '“勾陈”，当你受到属性伤害后，从牌堆中随机获得三种类别的牌各一张。｜' +
          '点化：准备阶段或结束阶段，你可以观看牌堆顶的X张牌（X为你的“法箓”标记数），' +
          '然后将这些牌以任意顺序置于牌堆顶或牌堆底。',
    // 有 conversions（后土）→ ui 会给一个「真仪」技能按钮（仅濒死场景出现）
    active: true,

    /* ── 法箓 ─────────────────────────────────────────────── */

    onGameStart(player) {
      let gained = 0;
      MARKS.forEach((m) => { if (addMark(player, m.name)) gained++; });
      if (gained) {
        log(player.name + ' 发动【法箓】，获得 ♠紫微 / ♣后土 / ♥玉清 / ♦勾陈 四枚法箓标记。', 'sys');
        // ★ 开局语音：Game 构造时 ui.bindGame 还没跑（main.js 是先建局再绑定），
        //   日志兜底的 maybeSkillFX 认不到局面 —— 这里直接播【法箓】语音。
        //   横幅不在这里弹（此时战场还没渲染，会闪在选将层上）。
        try {
          if (SGS.Audio && typeof SGS.Audio.playSkill === 'function') {
            SGS.Audio.playSkill(player, '法箓');
          }
        } catch (e) { /* 音频失败不影响开局 */ }
      }
    },

    onCardsDiscarded(player, game, cards) {
      if (!player || player.dead) return;
      const gained = [];
      (cards || []).forEach((c) => {
        const def = MARK_BY_SUIT[c && c.suit];
        if (!def) return;
        if (addMark(player, def.name)) gained.push(def);
      });
      if (!gained.length) return;
      log(player.name + '【法箓】：弃置的牌里有 ' +
        gained.map((m) => m.suit).join('') + '，获得标记 ' +
        gained.map((m) => m.suit + m.name).join('、') + '。', 'sys');
      render(game);
    },

    /* ── 真仪 · 后土（回合外把一张牌当【桃】） ─────────────── */

    conversions: [
      {
        from: 'any', to: 'tao', scenes: ['brink'], skill: '真仪',
        label: '一张牌当【桃】（后土）'
      }
    ],

    /** 「回合外」+ 有后土标记才能把牌当【桃】 */
    asType(player, card, to) {
      if (to !== 'tao') return false;
      if (!hasMark(player, '后土')) return false;
      // ★ 回合内 = 从自己的准备阶段到结束阶段（onPrepare / onEnd 维护）
      return !player.faluMyTurn;
    },

    /** 用「一张牌当【桃】」救人 / 自救成功后，消耗后土标记 */
    onRescueTao(player, game, target, used) {
      if (!used || !used.card) return;
      if (used.card.type === 'tao') return;      // 真【桃】不耗标记
      if (!takeMark(player, '后土')) return;
      log(player.name + ' 弃置「后土」标记，将【' + used.card.name + '】当【桃】' +
        (target && target !== player ? '对 ' + target.name + ' 使用' : '自救') + '。', 'sys');
      render(game);
    },

    /* ── 真仪 · 紫微（只改判定结果，判定牌不变） ────────── */

    async modifyJudge(player, game, judged, card, ctx) {
      if (!hasMark(player, '紫微')) return null;
      if (!ctx || typeof ctx.isEffective !== 'function') return null;
      if (!judged) return null;
      const ally = judged === player ||
        (typeof SGS.aiAlly === 'function'
          ? SGS.aiAlly(game, player, judged)
          : !!(game && game.isTeammate && game.isTeammate(player, judged)));
      const good = JUDGE_GOOD.indexOf(String(ctx.reason || '')) >= 0;
      // ★ 只是 AI 的「值不值得花标记」判断，**不是**询问条件 ——
      //   真人只要「一张判定牌生效前」就必问，敌友 / 利害一概不管。
      const want = good ? ally : !ally;
      // 当前判定结果（可能已经被别的改判改过 —— 读 ctx.result，牌仍是 card）
      const cur = (ctx && ctx.result) ||
        { suit: card.suit, rank: card.rank, color: suitColor(card.suit) };
      const options = [makeResult(HEART, '5'), makeResult(SPADE, '5')];
      // 当前是否「生效」：优先用 Judge.run 算好的 ctx.current（含别人先改的结果）
      const curEff = (ctx && typeof ctx.current === 'boolean')
        ? ctx.current
        : resultEffective(ctx, card, cur);

      let pick = null;
      if (SGS.isDecider(player)) {
        // ★ 触发即询问：只要「一张判定牌生效前」就必问一次，
        //   不看当前结果对自己是否有利、判定是谁的（敌友 / 利害一概不管）。
        const yes = await game.askOptional(player, {
          name: '紫微',
          desc: '【真仪·紫微】：' + judged.name + ' 的【' + (ctx.reason || '判定') +
            '】判定牌为【' + (card.suit || '') + (card.rank || '') + ' ' +
            (card.name || '') + '】，是否弃置「紫微」标记改判定结果？',
          yes: '发动【真仪·紫微】', no: '不发动'
        });
        if (!yes) {
          log(player.name + ' 放弃发动【真仪·紫微】。', 'sys');
          return null;
        }
        // ★ 再细化：♥5 / ♠5 / 取消（取消 = 不改判、不耗标记）
        const value = (typeof game.askChoice === 'function')
          ? await game.askChoice(player, {
            name: '紫微',
            desc: '【真仪·紫微】：把 ' + judged.name + ' 的【' +
              (ctx.reason || '判定') + '】判定结果改为：',
            choices: [
              { label: '改为 \u26655', value: { suit: HEART, rank: '5' } },
              { label: '改为 \u26605', value: { suit: SPADE, rank: '5' } },
              { label: '取消', value: null }
            ]
          })
          : { suit: HEART, rank: '5' };
        pick = value ? makeResult(value.suit, value.rank) : null;
        if (!pick) {
          log(player.name + '【真仪·紫微】：取消改判，未弃置标记。', 'sys');
          return null;
        }
      } else {
        // AI：结果已经合意 / 改完也翻不过来 → 不花标记；能翻则优先 ♠5（标记本色）
        if (curEff === want) return null;
        const good2 = options.filter(
          (res) => resultEffective(ctx, card, res) === want);
        if (!good2.length) return null;
        pick = good2.find((res) => res.suit === SPADE) || good2[0];
      }
      if (!pick) return null;

      if (!takeMark(player, '紫微')) return null;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '真仪');
      log(player.name + ' 弃置「紫微」标记，将 ' + judged.name + ' 的【' +
        (ctx.reason || '判定') + '】判定结果改为 ' + pick.suit + pick.rank +
        '（判定牌仍为 ' + (card.suit || '') + (card.rank || '') + '）。', 'sys');
      render(game);
      // ★ 只交结果：判定牌不动、不进弃牌堆，由 Judge.run 统一处理
      return { judgeOverride: { suit: pick.suit, rank: pick.rank } };
    },

    /* ── 真仪 · 玉清（自己造成的伤害 +1） ─────────────────── */

    async damageAmp(player, game, target, dmgType, opts) {
      if (!hasMark(player, '玉清')) return 0;
      if (!target || target === player) return 0;
      // ★【借刀杀人】被迫对队友出杀（friendly）：AI 不发动增伤（真人仍可自选）
      if (opts && opts.friendly && !SGS.isDecider(player)) return 0;
      // 【白银狮子】会把 1 点以上的伤害压到 1 点：加了也白加，标记留着
      const cap = (SGS.Equipment && typeof SGS.Equipment.damageCap === 'function')
        ? SGS.Equipment.damageCap(target) : Infinity;
      if (cap <= 1) return 0;
      if (SGS.isDecider(player)) {
        const yes = await game.askOptional(player, {
          name: '玉清',
          desc: '【真仪·玉清】：是否弃置「玉清」标记，令对 ' + target.name +
            ' 的这次伤害 +1？',
          yes: '发动【玉清】', no: '不发动'
        });
        if (!yes) return 0;
      } else if (game && game.teamMode && typeof SGS.aiAlly === 'function' &&
                 SGS.aiAlly(game, player, target)) {
        return 0;     // AI 不会为一点伤害浪费标记在队友身上（军争按推断）
      }
      if (!takeMark(player, '玉清')) return 0;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '真仪');
      log(player.name + ' 弃置「玉清」标记，令对 ' + target.name + ' 的伤害 +1。', 'sys');
      // ★ 军争线索池 · 技能（负面）：玉清加伤目标 = 敌对线索
      if (typeof game.noteIdentityTell === 'function') {
        game.noteIdentityTell(player, target, 'hurt', 1);
      }
      render(game);
      return 1;
    },

    /**
     * ★ 只读预览（【寒冰剑】AI 判断「这次杀会不会打出 ≥2 伤害」用）：
     * 有「玉清」标记、目标是敌人（AI 不会给队友加伤）、且不是会被【白银
     * 狮子】压到 1 点的情况 → AI 会弃标记加伤，预览算 +1。**不弃标记**。
     */
    previewDamageBonus(player, game, other, dmgType, opts, role) {
      if (role !== 'source') return 0;
      if (!hasMark(player, '玉清')) return 0;
      if (!other || other === player) return 0;
      // 【借刀杀人】被迫对队友出杀（friendly）：AI 不加伤
      if (opts && opts.friendly && !SGS.isDecider(player)) return 0;
      // 【白银狮子】会把伤害压到 1 点：加了也白加，AI 不会用
      const cap = (SGS.Equipment && typeof SGS.Equipment.damageCap === 'function')
        ? SGS.Equipment.damageCap(other) : Infinity;
      if (cap <= 1) return 0;
      // AI 不会为一点伤害把标记浪费在队友身上（军争按身份推断）
      if (!SGS.isDecider(player) && game && game.teamMode &&
          typeof SGS.aiAlly === 'function' && SGS.aiAlly(game, player, other)) {
        return 0;
      }
      return 1;
    },

    /* ── 真仪 · 勾陈（受属性伤害后补牌） ──────────────────── */

    async onDamaged(game, player, count, info) {
      if (!hasMark(player, '勾陈')) return;
      const t = info && info.dmgType;
      if (t !== 'fire' && t !== 'thunder') return;
      if (SGS.isDecider(player)) {
        const yes = await game.askOptional(player, {
          name: '勾陈',
          desc: '【真仪·勾陈】：是否弃置「勾陈」标记，从牌堆中随机获得' +
            '基本牌 / 锦囊牌 / 装备牌各一张？',
          yes: '发动【勾陈】', no: '不发动'
        });
        if (!yes) return;
      }
      if (!takeMark(player, '勾陈')) return;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '真仪');
      log(player.name + ' 受到' + (t === 'fire' ? '火焰' : '雷电') +
        '伤害，弃置「勾陈」标记，随机获得三种类别的牌各一张。', 'sys');
      const got = await drawByCategories(game, player);
      if (SGS.log && got.length) {
        SGS.log(player.name + '【勾陈】获得 ' + got.length + ' 张牌（' +
          got.map((c) => c.category === 'basic' ? '基本' :
            c.category === 'trick' ? '锦囊' : '装备').join(' / ') + '），手牌 ' +
          player.hand.length + ' 张。', 'sys');
      }
      render(game);
    },

    /* ── 点化 ────────────────────────────────────────────── */

    async onPrepare(game, player) {
      // 回合内 = 准备阶段 → 结束阶段（后土只能在回合外用）
      player.faluMyTurn = true;
      await dianhua(game, player, '准备阶段');
    },

    async onEnd(player, game) {
      await dianhua(game, player, '结束阶段');
      player.faluMyTurn = false;
    }
  };

  Characters.zhangqiying = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
