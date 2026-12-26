/**
 * js/clanskills/muyin.js — 宗族技【穆荫】统一实现（陈留吴氏共用）。
 *
 * 所有拥有【穆荫】的宗族角色共用同一套表现与结算（与 daojie.js 同构）：
 *   · 时机：持有者**自己回合开始时**（Game.runTurn 翻面跳过判断之后、
 *     六个阶段遍历之前，由 `player.hook('onTurnStart', game)` 触发）。
 *     翻面跳过整回合不触发；第 1 阶段即使被【贵相】改成出牌阶段也不影响。
 *   · 目标：一名**手牌上限严格小于全场存活角色最大手牌上限**的同族
 *     （char.clan 相同）存活角色，**含自己**（并列全场最大算「为全场最大」，
 *     不能选）。没有合法目标时不询问。
 *   · 效果：目标手牌上限永久 +1（累加进 target.handLimitExtra，
 *     Player.handLimit 统一计算并钳制最低为 0）。
 *   · 选择权：真人（SGS.isDecider）先弹目标选择，可取消（取消 = 不发动）；
 *     AI 自己未达全场最大时优先给自己，否则给候选中手牌上限最低的同族。
 *     ★【吴苋·贵相】例外（aiPickTarget）：自己的手牌上限已达 5 时不再给
 *       自己 +1（5→6 会把贵相的「弃牌阶段改出牌」挪成「结束阶段改出牌」，
 *       ≥6 更会离开 1~6 的替换档位）；自己的上限是 2 且全场最大上限 ≤3
 *       时也不给自己（升到 3 会落进「摸牌阶段被改成出牌阶段」的无摸牌陷阱，
 *       又没有更高的上限能再抬）—— 有别的同族候选就给上限最低的同族，
 *       没有就放弃发动。
 *   · 文案：所有同族角色共用同一套提示 / 日志文案；语音播持有者自己的
 *     「穆荫」语音（SKILL_PINYIN 已登记 MuYin，缺失时静默跳过）。
 *
 * 角色侧接入（只需两处）：
 *   1) titles / desc 中带上「穆荫」；
 *   2) `onTurnStart(player, game)` 里 `return await SGS.MuYin.run(game, player);`
 *      （onTurnStart 是 A 类钩子，经 player.hook 分发，第一参恒为持有者本人）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /** 是否拥有【穆荫】且当前存活可发动 */
  function can(player) {
    if (!player || player.dead) return false;
    if (typeof player.hasSkill !== 'function' || !player.hasSkill('穆荫')) return false;
    return true;
  }

  /** 可选同族目标：char.clan 相同（含自己；无 clan 字段时兜底只含自己）且手牌上限非全场最大 */
  function candidates(game, player) {
    if (!player || !game || !Array.isArray(game.players)) return [];
    const alive = game.players.filter((q) => q && !q.dead);
    if (!alive.length) return [];
    const maxLimit = Math.max.apply(null, alive.map((q) => q.handLimit));
    const clan = player.char && player.char.clan;
    return alive.filter((q) => q.handLimit < maxLimit &&
      (clan ? (q.char && q.char.clan === clan) : (q === player)));
  }

  /**
   * ★ AI 目标选择（见头注释）：默认自己未达全场最大时给自己；但【贵相】
   *   持有者：上限已达 5 避开自己（5→6 离开弃牌替换档 / ≥6 脱离 1~6 档位）；
   *   上限是 2 且全场最大上限 ≤3 也避开自己（升 3 卡进无摸牌陷阱）。
   *   有别的同族候选就给上限最低的，没有就返回 null（本次不发动）。
   */
  function aiPickTarget(player, pool, game) {
    if (!Array.isArray(pool) || !pool.length) return null;
    const guixiang = typeof player.hasSkill === 'function' &&
      player.hasSkill('贵相');
    if (pool.indexOf(player) >= 0) {
      const selfLimit = player.handLimit;
      let maxLimit = selfLimit;
      if (game && Array.isArray(game.players)) {
        for (const q of game.players) {
          if (q && !q.dead && (q.handLimit || 0) > maxLimit) maxLimit = q.handLimit;
        }
      }
      const selfBlocked = guixiang &&
        (selfLimit >= 5 || (selfLimit === 2 && maxLimit <= 3));
      if (!selfBlocked) return player;
    }
    const others = pool.filter((q) => q && q !== player);
    if (!others.length) return null;
    return others.slice().sort((a, b) => a.handLimit - b.handLimit)[0];
  }

  /**
   * 完整执行一次【穆荫】（在持有者回合开始时调用）。
   * @returns {Promise<boolean>} true = 已实际发动并加成了上限
   */
  async function run(game, player) {
    if (!can(player) || !game || game.over) return false;
    if (game.actor !== player) return false;   // 只在自己的回合开始时触发
    const pool = candidates(game, player);
    if (!pool.length) return false;

    let target = null;
    if (SGS.isDecider(player) && typeof game.selectTarget === 'function') {
      const probe = { name: '穆荫', type: 'skill', id: SGS.uid('muyin') };
      target = await game.selectTarget(player, probe, pool, {
        hint: '【穆荫】：请选择一名手牌上限不为全场最大的同族角色，' +
          '令其手牌上限+1（可不选直接取消）。'
      });
    } else {
      // AI：自己未达全场最大上限时优先给自己，否则给手牌上限最低的候选同族
      target = aiPickTarget(player, pool, game);
    }
    if (!target || target.dead || pool.indexOf(target) < 0) return false;

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '穆荫');
    target.handLimitExtra = (target.handLimitExtra || 0) + 1;
    log(player.name + ' 发动【穆荫】：' + target.name + ' 的手牌上限+1（当前 ' +
      target.handLimit + '）。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    // ★ 军争线索池 · 技能（正面）：穆荫给同族加上限 = 对目标有利
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, 'help', 1);
    }
    return true;
  }

  SGS.MuYin = {
    can,
    candidates,
    run
  };
})(typeof window !== 'undefined' ? window : globalThis);
