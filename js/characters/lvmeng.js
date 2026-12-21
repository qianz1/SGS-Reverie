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
    } else {
      // ★ AI 口径（用户口径）：体力未满先回复，否则摸两张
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
      // ★ AI：只对敌方发动（没有敌方就不看队友的手牌）
      target = pool.find((p) => isEnemy(game, player, p)) || null;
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
      heart = aiPickHeart(target);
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
      choice = isEnemy(game, player, target) ? 'discard' : 'top';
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

  Characters.lvmeng = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
