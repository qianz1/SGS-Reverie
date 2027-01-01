/**
 * characters/lvmeng.js
 * 【吴】吕蒙 —— 体力 4，男，称号「士别三日」，
 * 三技能「克己 / 勤学 / 博图」+ 觉醒获得「☆攻心」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   克己
 *     · 若你未于本回合出牌阶段使用或打出过【杀】，你可以跳过弃牌阶段。
 *     · 记账：player.kejiShaUsed —— 使用走 Game.noteUsedCard（isSha(asType)），
 *       打出走 Game.askRespond 收尾；回合开始时 resetTurn 清零。
 *     · 询问在 Game.phaseDiscard 开头（askOptional，**每次都问**，用户口径）；
 *       AI 走 ai.askOptional 默认同意 → 自动跳过。
 *
 *   勤学（觉醒技，准备阶段或结束阶段）
 *     · 条件：手牌数 ≥ 体力值 + 2。减少 1 点体力上限（当前体力随之封顶），
 *       然后二选一：回复 1 点体力 / 摸两张牌，最后获得【攻心】。
 *     · 两个时机都会检查（准备阶段 onPrepare、结束阶段 onEnd），
 *       觉醒后 qinxueAwakened 置位，同回合的另一个时机不再触发。
 *     · AI 口径（用户口径）：减上限后体力未满 → 回复 1 点；否则摸两张。
 *
 *   博图
 *     · 每轮限 X 次（X = 存活角色数，至多 3）：回合结束后，若本回合
 *       **全场**置入弃牌堆的牌包含四种花色，可以执行一个额外回合。
 *     · 花色统计：Deck.discard 是唯一入堆口，Game 挂 onDiscard 收进
 *       game.turnDiscardSuits（Set），每个回合开始清空（含额外回合）。
 *     · 额外回合：Game.runTurn 尾部调 hook('botuExtraTurn')，返回 true =
 *       不推进座次、主循环再跑一次自己的回合（同一轮内，可连锁）。
 *
 *   ☆攻心（勤学获得）
 *     · 出牌阶段限一次：观看一名其他角色的手牌，然后可以展示其中一张
 *       ♥ 牌并选择一项：①弃置此牌；②将此牌置于牌堆顶。
 *     · 「可以展示」→ 面板取消 = 不展示；目标手里没有 ♥ 牌 → 观看后直接结束。
 *     · 观看复用 ui.waitPeekHand（标题 / 副标题可定制）。
 *
 * 专属 AI：SGS.LvMengAI（文件末尾的 LM_AI 工厂）——
 *   · 出牌阶段：ai.js 的 playLvmeng 循环问 nextAction（勤学保留线 / 杀开关 /
 *     博图花色 / 铁索重铸）；
 *   · 弃牌阶段：【克己】询问走 kejiSkip（平时跳过；弃牌能凑齐四花色换博图时
 *     才放弃克己，pickDiscards 优先弃缺花色的牌）；
 *   · 响应层：kejiShaHold（南蛮 / 决斗要【杀】时保克己）；
 *   · 勤学二选一 qinxuePick、攻心 gongxinTarget / gongxinHeart / gongxinChoice。
 *
 * 立绘 assets/characters/WU-LvMeng.webp；
 * 语音 WU-LvMeng_KeJi0 / _QinXue0 / _BoTu0 / _GongXin0（后补，探测失败静默）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const HEART = '\u2665';   // ♥
  const SUITS = ['\u2660', '\u2665', '\u2663', '\u2666'];

  /** —— 角色数据 —— */
  const data = {
    id: 'lvmeng',
    name: '吕蒙',
    displayName: '吕蒙',
    title: '士别三日',
    faction: '吴',
    image: 'LvMeng.webp',     // → WU-LvMeng.webp
    maxHp: 4,
    avatar: '蒙',
    gender: 'male'
  };

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /* ── 小工具 ────────────────────────────────────────────────── */

  /** 对决：AI / 判定用；teamMode 下走 game.isTeammate，单机恒为敌方 */
  function isEnemy(game, me, who) {
    if (!who || who === me) return false;
    if (game && game.ai && typeof game.ai.isEnemy === 'function') {
      return game.ai.isEnemy(me, who);
    }
    if (game && game.teamMode && typeof game.isTeammate === 'function' &&
        game.isTeammate(me, who)) return false;
    return true;
  }

  /** 本回合置入弃牌堆的牌是否包含四种花色（Game 维护的全场统计） */
  function fourSuits(game) {
    const set = game && game.turnDiscardSuits;
    if (!set || typeof set.has !== 'function') return false;
    return SUITS.every((s) => set.has(s));
  }

  /* ── 勤学（觉醒） ─────────────────────────────────────────── */

  async function qinxue(game, player) {
    if (!player || player.dead || game.over || player.qinxueAwakened) return false;
    if ((player.hand || []).length < (player.hp || 0) + 2) return false;

    player.qinxueAwakened = true;
    const beforeMax = player.maxHp;
    player.maxHp = Math.max(0, (player.maxHp || 0) - 1);
    if (player.hp > player.maxHp) player.hp = player.maxHp;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '勤学');
    log(player.name + ' 觉醒【勤学】：手牌 ' + (player.hand || []).length +
      ' 张，体力上限 ' + beforeMax + '→' + player.maxHp + '。', 'sys');

    // ★ 二选一：回复 1 点体力 / 摸两张牌（满血时回复项置灰）
    let pick = null;
    if (SGS.isDecider(player)) {
      pick = await game.askChoice(player, {
        name: '勤学',
        desc: '【勤学】：请选择一项。',
        choices: [
          { label: '回复 1 点体力', value: 'heal',
            disabled: player.hp >= player.maxHp },
          { label: '摸两张牌', value: 'draw' }
        ]
      });
    } else if (SGS.LvMengAI && typeof SGS.LvMengAI.qinxuePick === 'function') {
      // ★ 吕蒙专属 AI（SGS.LvMengAI.qinxuePick）：满血/残血/手牌量统一判断
      pick = SGS.LvMengAI.qinxuePick(game, player);
    } else {
      // ★ 兜底 AI 口径（用户口径）：体力未满先回复，否则摸两张
      pick = (player.hp < player.maxHp) ? 'heal' : 'draw';
    }
    if (pick === 'heal') {
      await game.healPlayer(player, 1);
      log(player.name + ' 回复 1 点体力，至 ' + player.hp + '/' +
        player.maxHp + '。', 'heal');
    } else {
      const got = await game.drawCards(player, 2);
      log(player.name + ' 摸了 ' + got.length + ' 张牌。', 'sys');
    }

    if (typeof player.acquireSkill === 'function') player.acquireSkill('攻心');
    log(player.name + ' 获得技能【攻心】。', 'sys');
    if (game.ui && typeof game.ui.refreshActions === 'function') {
      game.ui.refreshActions();
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(240);
    return true;
  }

  /* ── 博图（额外回合） ─────────────────────────────────────── */

  async function runBotu(player, game) {
    if (!player || player.dead || !game || game.over) return false;
    const alive = (game.players || []).filter((q) => q && !q.isDead()).length;
    const max = Math.min(3, Math.max(1, alive));
    if ((player.botuUsed || 0) >= max) return false;
    if (!fourSuits(game)) return false;

    const go = await game.askOptional(player, {
      name: '博图',
      desc: '【博图】：本回合置入弃牌堆的牌包含四种花色，' +
        '是否执行一个额外回合？（本轮还可发动 ' +
        (max - (player.botuUsed || 0)) + ' 次）',
      yes: '执行额外回合', no: '不发动'
    });
    if (!go) return false;

    player.botuUsed = (player.botuUsed || 0) + 1;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '博图');
    log(player.name + ' 发动【博图】（本轮第 ' + player.botuUsed + '/' + max +
      ' 次），执行一个额外回合。', 'sys');
    return true;
  }

  /* ── ☆攻心（观看手牌） ───────────────────────────────────── */

  /** AI 展示哪张 ♥：优先桃（最值钱），其次闪 / 杀 */
  function aiPickHeart(target) {
    const hearts = ((target && target.hand) || []).filter((c) => c && c.suit === HEART);
    if (!hearts.length) return null;
    const rank = (c) => c.type === 'tao' ? 0 : c.type === 'shan' ? 1
      : c.type === 'sha' ? 2 : c.type === 'jiu' ? 3 : 4;
    return hearts.slice().sort((a, b) => rank(a) - rank(b))[0];
  }

  async function runGongxin(game, player) {
    if (!player || player.dead || game.over) return false;
    const pool = (game.players || []).filter((p) => p && p !== player &&
      !p.isDead() && (p.hand || []).length > 0);
    if (!pool.length) {
      log('【攻心】：没有可观看手牌的其他角色。', 'warn');
      return false;
    }

    // ① 选一名其他角色
    let target = null;
    if (SGS.isDecider(player)) {
      const probe = { name: '攻心', type: 'skill', id: SGS.uid('gongxin') };
      target = await game.selectTarget(player, probe, pool, {
        hint: '【攻心】：请选择一名其他角色，观看其手牌。',
        cancelLabel: '取消'
      });
    } else {
      // ★ AI 口径在 SGS.LvMengAI.gongxinTarget：只对敌方发动（没有敌方就不看
      //   队友的手牌），敌方里优先手牌多、其次残血
      const pick = (SGS.LvMengAI && typeof SGS.LvMengAI.gongxinTarget === 'function')
        ? SGS.LvMengAI.gongxinTarget(game, player, pool)
        : pool.find((p) => isEnemy(game, player, p)) || null;
      target = pick || null;
    }
    if (!target) return false;

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '攻心');
    player.gongxinUsed = true;
    log(player.name + ' 发动【攻心】，观看 ' + target.name + ' 的手牌。', 'sys');
    // ★ 军争线索池 · 技能（负面）：攻心对目标手牌施压 = 敌对线索
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'hurt', 1);
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(200);

    // ② 观看手牌 → 选一张 ♥ 展示（可以放弃）
    let heart = null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPeekHand === 'function') {
      for (let guard = 0; guard < 5; guard++) {
        const id = await game.ui.waitPeekHand(player, game, {
          target: target,
          cards: (target.hand || []).slice(),
          title: '攻心 · 查看 ' + target.name + ' 的手牌',
          sub: '点选一张 ♥ 牌展示，再点【展示】；也可以点【取消】不展示。',
          confirmLabel: '展示',
          hint: '【攻心】：观看 ' + target.name + ' 的手牌，' +
            '点选一张 ♥ 牌展示（或取消）。'
        });
        if (!id) { heart = null; break; }
        const c = (target.hand || []).find((x) => String(x.id) === String(id));
        if (c && c.suit === HEART) { heart = c; break; }
        log('【攻心】：只能展示一张 ♥ 牌，请重新选择。', 'warn');
      }
    } else {
      heart = (SGS.LvMengAI && typeof SGS.LvMengAI.gongxinHeart === 'function')
        ? SGS.LvMengAI.gongxinHeart(game, player, target) : aiPickHeart(target);
    }
    if (!heart) {
      const hasHeart = (target.hand || []).some((c) => c.suit === HEART);
      log(hasHeart ? player.name + ' 没有展示【攻心】的 ♥ 牌。'
        : target.name + ' 的手牌里没有 ♥ 牌。', 'sys');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      return true;
    }

    log(target.name + ' 展示了手牌中的【' + heart.name + '】（♥）。', 'show');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(200);

    // ③ 二选一：弃置 / 置于牌堆顶
    let choice = null;
    if (SGS.isDecider(player)) {
      choice = await game.askChoice(player, {
        name: '攻心',
        desc: '【攻心】：展示 ' + target.name + ' 的一张 ♥ 牌【' + heart.name +
          '】，请选择一项。',
        choices: [
          { label: '弃置此牌', value: 'discard' },
          { label: '将此牌置于牌堆顶', value: 'top' }
        ]
      });
    } else {
      // AI：敌方就弃掉他这张牌；队友则放回牌堆顶（不损失队友的牌）
      choice = (SGS.LvMengAI && typeof SGS.LvMengAI.gongxinChoice === 'function')
        ? SGS.LvMengAI.gongxinChoice(game, player, target)
        : (isEnemy(game, player, target) ? 'discard' : 'top');
    }

    if (choice === 'top') {
      const i = (target.hand || []).findIndex((c) => c.id === heart.id);
      if (i >= 0) target.hand.splice(i, 1);
      // ★ 牌堆顶 = drawPile 的最后一个元素（Deck.draw 用 pop）
      game.deck.drawPile.push(heart);
      log(player.name + ' 将【' + heart.name + '】置于牌堆顶。', 'sys');
    } else {
      // 默认弃置（取消 / 无界面兜底都按弃置收尾）
      await game.presentCard(heart, target, { dest: 'showcase', note: '攻心展示' });
      await game.discardConsumed(target, heart, { discard: true });
      log(player.name + ' 弃置了 ' + target.name + ' 的【' + heart.name + '】。', 'sys');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(200);
    return true;
  }

  /* ── 派生技能【攻心】 ─────────────────────────────────────── */

  const fragments = {
    '攻心': {
      name: '攻心',
      titles: '\u2606攻心',
      desc: '\u2606攻心：出牌阶段限一次，你可以观看一名其他角色的手牌，' +
        '然后你可以展示其中一张♥牌并选择一项：1.弃置此牌；' +
        '2.将此牌置于牌堆顶。',
      actions: [
        {
          name: '攻心',
          scenes: ['play'],
          once: false,       // 「出牌阶段限一次」由 player.gongxinUsed 记账
          announce: false,   // 选完目标再播技能大字
          usable(player, scene, game) {
            if (!player || !game || player.dead) return false;
            if (!player.hasSkill('攻心')) return false;
            if (player.gongxinUsed) return false;
            const pool = (game.players || []).filter((p) => p && p !== player &&
              !p.isDead() && (p.hand || []).length > 0);
            if (!pool.length) return false;
            // AI 只对敌方发动：没有敌方手牌可看就不亮
            if (!SGS.isDecider(player) &&
                !pool.some((p) => isEnemy(game, player, p))) return false;
            return true;
          },
          async run(game, player) {
            return await runGongxin(game, player);
          }
        }
      ]
    }
  };

  /* ── 主技能对象 ───────────────────────────────────────────── */

  const skill = {
    name: '克己',
    titles: '克己 · 勤学 · 博图',
    desc: '克己：若你未于本回合出牌阶段使用或打出过【杀】，你可以跳过弃牌阶段。｜' +
      '勤学（觉醒技）：准备阶段或结束阶段，若你的手牌数比体力值多2或更多，' +
      '你减少1点体力上限，回复1点体力或摸两张牌，然后获得“攻心”。｜' +
      '博图：每轮限X次（X为存活角色数且至多3），回合结束后，' +
      '若本回合置入弃牌堆的牌包含四种花色，你可以执行一个额外回合。｜' +
      fragments['攻心'].desc,
    active: true,

    fragments: fragments,

    /** 准备阶段：勤学觉醒判定（phasePrepare 以 (game, player) 调用） */
    async onPrepare(game, player) {
      return await qinxue(game, player);
    },

    /** 结束阶段：勤学觉醒判定（player.hook('onEnd', game) → (player, game)） */
    async onEnd(player, game) {
      return await qinxue(game, player);
    },

    /**
     * 回合结束后（Game.runTurn 尾部）：博图判定。
     * hook 派发第一参恒为玩家本人。
     */
    async botuExtraTurn(player, game) {
      return await runBotu(player, game);
    }
  };

  /* ======================================================================
   * 吕蒙专属 AI：SGS.LvMengAI
   *   克己 / 勤学 / 博图 三个技能互相咬着，专属 AI 要管的是三个「开关」：
   *     不用【杀】→ 克己跳弃牌 → 手牌攒到 体力 + 2 → 勤学觉醒得【攻心】；
   *     本回合全场置入弃牌堆凑齐四花色 → 博图额外回合（额外回合重新
   *     算一回合：又能用杀、又能克己、准备阶段还能再判一次勤学）。
   *
   *   · 出牌阶段 nextAction(game, player, ai)：每步问「下一张用哪张 / 收手」
   *     —— 由 ai.js 的 playLvmeng 循环执行（useLvmengAction）。
   *       ① 勤学保留线 floor：未觉醒且手牌 ≥ 体力 + 2 时，不把牌用到线以下
   *          （摸牌类锦囊 / 桃 / 重铸例外），把觉醒留给结束阶段；
   *       ② 杀开关 allowSha：手牌超上限时出【杀】= 放弃克己 = 弃掉超限的牌。
   *          未觉醒 → 先不出杀，攒到 体力 + 2 觉醒（最多忍一两个回合）；
   *          已觉醒 / 能斩杀 → 照常进攻；
   *       ③ 博图花色 suitValue：还没进弃牌堆的花色优先用，差最后一门时
   *          加成最大；用不掉的【铁索连环】重铸换牌（重铸也算置入弃牌堆）。
   *   · 弃牌阶段 kejiSkip(game, player)：AI.askOptional 的「克己」询问 ——
   *     平时跳过弃牌；只有「弃掉超限的那几张正好凑齐四花色、且这些牌不
   *     值钱」时才放弃克己，换一个博图额外回合（pickDiscards 会优先弃
   *     缺花色的牌：player._lvmengSuitDiscard）。
   *   · 响应层 kejiShaHold(game, player, opts)：南蛮 / 决斗要【杀】时，
   *     超限牌多且不会被打死 → 宁可硬吃、保住克己。
   *   · 勤学二选一 qinxuePick、攻心 gongxinTarget / gongxinHeart /
   *     gongxinChoice：角色文件里的 AI 分支委托到这里。
   * ====================================================================== */
  const LM_AI = (function () {
    // 锦囊的通用出牌优先级（与 AI.pickTrick 的 priority 表同口径：越小越先用）
    const TRICK_TIER = {
      wuzhong: 0, wugufengdeng: 0.5, huogong: 0.6, lebusishu: 0.9,
      bingliangcunduan: 0.95, shandian: 1, taoyuan: 1, shunshou: 2, guohe: 3,
      juedou: 4, wanjian: 5, nanman: 6, jiedaosharen: 8, tiesuolianhuan: 8.5
    };
    // 用掉这张牌后手牌数的净变化（缺省 -1 = 纯消耗；0 = 换牌；+1 = 净摸一张）
    const NET_HAND = { wuzhong: 1, wugufengdeng: 0, shunshou: 0 };

    function aliveCount(game) {
      return ((game && game.players) || []).filter((p) => p && !(typeof p.isDead === 'function'
        ? p.isDead() : p.dead)).length;
    }

    /** 本轮【博图】还能发动几次（每轮限 X 次，X = 存活角色数且至多 3） */
    function botuLeft(game, player) {
      const max = Math.min(3, Math.max(1, aliveCount(game)));
      return Math.max(0, max - (player.botuUsed || 0));
    }

    /** 本回合还没进弃牌堆的花色（game.turnDiscardSuits 是全场统计） */
    function missingSuits(game) {
      const set = game && game.turnDiscardSuits;
      return SUITS.filter((s) => !(set && typeof set.has === 'function' && set.has(s)));
    }

    function handLimitOf(player) {
      return (typeof player.handLimit === 'number') ? player.handLimit : (player.hp || 0);
    }

    /**
     * 出牌阶段状态：
     *   · floor = 勤学保留线 —— 未觉醒且手牌已够「体力 + 2」时等于该阈值
     *     （结束阶段马上要判觉醒，别把牌打到线以下）；其余 0 = 不保留
     *   · botuAvail = 本轮还能不能发动博图（次数用完就不追花色了）
     */
    function stateOf(game, player) {
      const hand = (player.hand || []).length;
      const hp = player.hp || 0;
      const awakened = !!player.qinxueAwakened;
      return {
        hand: hand, hp: hp, limit: handLimitOf(player), awakened: awakened,
        missing: missingSuits(game),
        botuAvail: botuLeft(game, player) > 0,
        floor: (!awakened && hand >= hp + 2) ? (hp + 2) : 0
      };
    }

    /** 场上有没有能一刀打死的残血敌人（hp ≤ 1 且没有护甲挡这一下） */
    function lethalAvailable(game, player, ai) {
      if (!ai || typeof ai.shaTargets !== 'function') return false;
      const targets = ai.shaTargets(game, player) || [];
      return targets.some((t) => t && t !== player &&
        (typeof ai.isEnemy !== 'function' || ai.isEnemy(player, t)) &&
        (t.hp || 0) <= 1 && !((t.armor || 0) > 0));
    }

    /**
     * 出牌阶段能不能出【杀】（克己开关）：
     *   · 本回合已经出过杀 / 没学克己 / 手牌没超上限 → 照常出（克己无牌可保）；
     *   · 能直接打死残血敌人 → 照常出（斩杀优先）；
     *   · 已觉醒 → 照常进攻（觉醒后手牌就是用来花的，一直屯着永远赢不了）；
     *   · 未觉醒且手牌超上限 → 这回合先不出杀，留着克己攒到 体力 + 2 觉醒
     *     （最多忍一两个回合；觉醒前只靠锦囊 / 桃 / 博图输出）。
     */
    function allowSha(game, player, ai) {
      if (!player || typeof player.hasSkill !== 'function' || !player.hasSkill('克己')) {
        return true;
      }
      if (player.kejiShaUsed) return true;
      if ((player.hand || []).length <= handLimitOf(player)) return true;
      if (lethalAvailable(game, player, ai)) return true;
      if (player.qinxueAwakened) return true;
      return false;
    }

    /** 缺的花色给这张牌加多少分（越接近齐四花色越值钱；装备不进弃牌堆 → 不算） */
    function suitValue(st, suit) {
      if (!suit || !st.botuAvail) return 0;
      if (st.missing.indexOf(suit) < 0) return 0;
      const n = st.missing.length;
      if (n <= 1) return 16;
      if (n === 2) return 6;
      if (n === 3) return 3;
      return 1;
    }

    /**
     * 出牌阶段规划器：返回「下一步该做的动作」或 null（收手）。
     *   动作：{ kind:'tao'|'equip'|'trick'|'jiu'|'sha'|'reforge', card }
     *   候选集合沿用通用 AI 的可用性口径（trickCandidates、shouldJiuBeforeSha、
     *   canUseAsSha / shaLandsOn…）；规划器只决定「先打哪张、打不打、什么时候收手」。
     */
    function nextAction(game, player, ai) {
      if (!game || !player || player.dead || game.over || game.aborted) return null;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('克己')) return null;
      ai = ai || game.ai;
      if (!ai) return null;
      const hand = (player.hand || []).filter(Boolean);
      if (!hand.length) return null;

      const st = stateOf(game, player);
      const cands = [];
      const add = (o) => { if (o && o.card) cands.push(o); };

      // 1) 桃：受伤才吃（force —— 回血优先于攒牌觉醒）
      if ((player.hp || 0) < (player.maxHp || 0)) {
        hand.forEach((c) => {
          if (c.type === 'tao') {
            add({ kind: 'tao', card: c, tier: 0, net: -1, force: true,
              suitW: suitValue(st, c.suit) });
          }
        });
      }

      // 2) 装备：填空槽 / 顶连弩 / 残血换白银狮子（口径同 pickEquipCard）
      const eq = player.equips || {};
      const equipApi = SGS.Equipment || {};
      hand.forEach((c) => {
        if (!SGS.Cards.isEquip(c.type)) return;
        const slot = (typeof equipApi.slotOf === 'function') ? equipApi.slotOf(c.type) : null;
        if (!slot) return;
        const cur = eq[slot];
        let ok = !cur;
        if (!ok && c.type === 'zhugeliannu' && cur.type !== 'zhugeliannu' &&
            typeof equipApi.wantsCrossbow === 'function' && equipApi.wantsCrossbow(player)) ok = true;
        if (!ok && slot === 'armor' && cur && cur.type === 'baiyinshizi' &&
            (player.hp || 0) * 2 < (player.maxHp || 0)) ok = true;
        // 装备进装备区、不进弃牌堆 → 不凑博图花色（suitW = 0）
        if (ok) add({ kind: 'equip', card: c, tier: 0.5, net: -1, suitW: 0 });
      });

      // 3) 锦囊（与 pickTrick 同一套过滤 + canUse 校验）
      const singleFoe = (typeof ai.enemiesOf === 'function') &&
        ai.enemiesOf(player).length === 1;
      const tricks = (typeof ai.trickCandidates === 'function')
        ? ai.trickCandidates(game, player) : [];
      tricks.forEach((c) => {
        // 只剩一个敌人时【铁索连环】连不出传导 → 不留作锦囊，走下面的重铸
        if (singleFoe && c.type === 'tiesuolianhuan') return;
        if (SGS.Tricks && SGS.Tricks.canUse(game, player, c).ok) {
          const net = (c.type in NET_HAND) ? NET_HAND[c.type] : -1;
          add({
            kind: 'trick', card: c,
            tier: (TRICK_TIER[c.type] != null) ? TRICK_TIER[c.type] : 9,
            net: net, suitW: suitValue(st, c.suit)
          });
        }
      });

      // 3.5) 铁索重铸：用不掉的【铁索连环】换一张
      //      重铸 = 置入弃牌堆（也算博图花色）、净手牌不变（net 0，保留线允许）
      if (typeof game.reforge === 'function') {
        hand.forEach((c) => {
          if (!c || c.type !== 'tiesuolianhuan') return;
          const asTrick = tricks.some((t) => t === c);
          if (asTrick && !singleFoe) return;      // 能正常当锦囊用就不重铸
          add({ kind: 'reforge', card: c, tier: 5.5, net: 0,
            suitW: suitValue(st, c.suit) });
        });
      }

      // 克己开关：杀（和它前面的酒）放不放行；勤学保留线：net 为负、会把
      // 手牌打到线以下的动作一律不选（斩杀 / 桃 force 例外）
      const passFloor = (act) => act.force || st.floor <= 0 ||
        st.hand + (act.net || 0) >= st.floor;
      const shaOk = allowSha(game, player, ai);
      const lethal = lethalAvailable(game, player, ai);

      // 4) 酒：出杀前喝（口径同 shouldJiuBeforeSha）；这回合不打杀就不喝
      if (shaOk && !player.jiuUsed && typeof ai.shouldJiuBeforeSha === 'function' &&
          ai.shouldJiuBeforeSha(game, player)) {
        const jiu = ai.pickJiu(player);
        if (jiu) add({ kind: 'jiu', card: jiu, tier: 2, net: -1,
          suitW: suitValue(st, jiu.suit) });
      }

      // 5) 杀：克己开关放行、且能落地（口径同 pickUsableSha）
      if (shaOk && typeof player.canPlaySha === 'function' && player.canPlaySha() &&
          typeof ai.shaTargets === 'function') {
        const targets = ai.shaTargets(game, player);
        if (targets.length) {
          hand.forEach((c) => {
            if (!player.canUseAsSha(c)) return;
            if (typeof ai.heartBlocked === 'function' && ai.heartBlocked(player, c)) return;
            if (!targets.some((t) => ai.shaLandsOn(player, t, c))) return;
            add({ kind: 'sha', card: c, tier: 3, net: -1, force: lethal,
              suitW: suitValue(st, c.suit) });
          });
        }
      }

      // 勤学保留线：会把手牌打到线以下的（非桃 / 非摸牌锦囊 / 非重铸）不选
      let best = null, bestScore = -Infinity;
      cands.forEach((act) => {
        if (!passFloor(act)) return;
        const sc = -(act.tier || 0) + (act.suitW || 0) + (act.force ? 20 : 0);
        if (sc > bestScore) { bestScore = sc; best = act; }
      });
      return best;
    }

    /**
     * 弃牌阶段的【克己】决定：true = 跳过弃牌，false = 放弃克己正常弃牌。
     *   平时一律跳过（保牌 = 勤学 + 下回合手牌）；唯一例外：
     *     手牌只超上限 ≤ 2 张（代价小）、博图次数还有、且「最该弃的那几张」
     *     正好能把缺的花色补齐 → 放弃克己，弃牌凑四花色换额外回合。
     *     （超限多 / 缺花色得靠好牌来凑 → 不换，保牌要紧。）
     *   决定放弃时挂上 player._lvmengSuitDiscard = 缺花色列表，
     *   AI.pickDiscards 在弃牌阶段会把缺花色的牌排到前面先弃。
     */
    function kejiSkip(game, player) {
      if (!player) return true;
      player._lvmengSuitDiscard = null;
      if (!game || typeof player.hasSkill !== 'function' || !player.hasSkill('克己')) return true;
      const hand = player.hand || [];
      const over = hand.length - handLimitOf(player);
      if (over <= 0) return true;                     // 没超上限：跳不跳都一样
      if (over > 2) return true;                      // 超限太多：弃牌的代价已经超过一个额外回合
      if (botuLeft(game, player) <= 0) return true;   // 本轮博图次数用完
      const st = stateOf(game, player);
      if (!st.missing.length) return true;            // 已经四花色：照跳
      if (st.missing.length > over) return true;      // 超限的牌不够补齐所有缺花色
      if (!st.missing.every((suit) => hand.some((c) => c && c.suit === suit))) {
        return true;                                  // 缺的花色手里没有
      }
      // 弃牌代价：按通用弃牌顺序，最该弃的 over 张就得覆盖所有缺花色
      // （否则等于为了凑花色去弃好牌）
      const ai = game.ai;
      let order = [];
      if (ai && typeof ai.pickDiscards === 'function') {
        order = ai.pickDiscards(player, hand.length) || [];
      }
      const byId = {};
      hand.forEach((c) => { if (c) byId[String(c.id)] = c; });
      const top = order.slice(0, over).map((id) => byId[String(id)]).filter(Boolean);
      if (!st.missing.every((suit) => top.some((c) => c.suit === suit))) return true;
      player._lvmengSuitDiscard = st.missing.slice();
      return false;
    }

    /**
     * 响应【杀】类要求（南蛮入侵 / 对敌决斗，need==='sha'）时，要不要为了
     * 保住克己而不打出【杀】：true = 不出（硬吃 1 点伤害）。
     *   条件：本回合还没出过杀、手牌超上限够多（saved ≥ 2 或已到勤学门槛）、
     *   不会被打死（hp ≥ 2）、非借刀、非无双、非队友决斗。
     */
    function kejiShaHold(game, player, opts) {
      if (!game || !player || player.dead) return false;
      if (typeof player.hasSkill !== 'function' || !player.hasSkill('克己')) return false;
      if (player.kejiShaUsed) return false;
      opts = opts || {};
      if (opts.borrow) return false;                  // 借刀不是伤害
      if (opts.wushuang) return false;
      if (opts.duelWith && game.ai && typeof game.ai.isTeammate === 'function' &&
          game.ai.isTeammate(player, opts.duelWith)) return false;
      if ((player.hp || 0) <= 1) return false;        // 再吃要死 → 正常出杀
      const saved = (player.hand || []).length - handLimitOf(player);
      if (saved <= 0) return false;
      const nearAwake = !player.qinxueAwakened &&
        (player.hand || []).length >= (player.hp || 0) + 2;
      return saved >= 2 || nearAwake;
    }

    /** 【勤学】觉醒二选一：'heal' 回 1 点体力 / 'draw' 摸两张 */
    function qinxuePick(game, player) {
      const hp = (player && player.hp) || 0;
      const maxHp = (player && player.maxHp) || 0;
      if (hp >= maxHp) return 'draw';
      if (hp <= 2) return 'heal';                     // 残血先保命
      return ((player.hand || []).length <= hp) ? 'heal' : 'draw';
    }

    /** 【攻心】目标：敌方里手牌多者优先、其次残血；没有敌人可看就放弃 */
    function gongxinTarget(game, player, pool) {
      const foes = (pool || []).filter((p) => p && p !== player &&
        (p.hand || []).length > 0 && isEnemy(game, player, p));
      if (!foes.length) return null;
      foes.sort((a, b) => ((b.hand || []).length - (a.hand || []).length) ||
        ((a.hp || 0) - (b.hp || 0)));
      return foes[0];
    }

    /** 【攻心】展示哪张 ♥：桃 > 无懈 > 闪 > 酒 > 杀 > 其它 */
    function gongxinHeart(game, player, target) {
      const hearts = ((target && target.hand) || []).filter((c) => c && c.suit === HEART);
      if (!hearts.length) return null;
      const order = { tao: 0, wuxiekeji: 1, shan: 2, jiu: 3, sha: 4, huosha: 4, leisha: 4 };
      const rank = (c) => (order[c.type] != null ? order[c.type] : 5);
      return hearts.slice().sort((a, b) => rank(a) - rank(b))[0];
    }

    /** 【攻心】展示之后：敌方弃置（断牌），队友置顶（把牌还回去） */
    function gongxinChoice(game, player, target) {
      return isEnemy(game, player, target) ? 'discard' : 'top';
    }

    return {
      botuLeft: botuLeft,
      missingSuits: missingSuits,
      stateOf: stateOf,
      allowSha: allowSha,
      nextAction: nextAction,
      kejiSkip: kejiSkip,
      kejiShaHold: kejiShaHold,
      qinxuePick: qinxuePick,
      gongxinTarget: gongxinTarget,
      gongxinHeart: gongxinHeart,
      gongxinChoice: gongxinChoice
    };
  })();
  SGS.LvMengAI = LM_AI;

  Characters.lvmeng = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
