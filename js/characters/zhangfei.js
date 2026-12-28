/**
 * characters/zhangfei.js
 * 【张飞】的角色数据 + 技能【咆哮】【替身】实现（单角色单文件）。
 *
 * 新增角色时：复制本文件，改 data，并实现 skill 里的钩子即可，
 * 主循环会自动读取 SGS.Characters 下的所有角色。
 *
 * 技能钩子契约（player.js 会调用，未实现的钩子走默认规则）：
 *   shaLimit(player, defaultLimit) -> 本回合【杀】可用次数，默认 1
 *   asSha(player, card)            -> 该手牌能否当作【杀】使用，默认仅杀
 *   asShan(player, card)           -> 该手牌能否当作【闪】打出，默认仅闪
 *   onShaDodged(player, game, target, res)
 *                                  -> 自己的【杀】被【闪】抵消后（Game.useSha）
 *   consumeShaDamageBonus(player, game, target)
 *                                  -> 【杀】造成伤害时追加的点数（Game.damage）
 *   onPrepare(game, player)        -> 准备阶段（Game.phasePrepare）
 * ★ 前两个经 Player.hook() 分发，第一个参数是玩家本人；
 *   onPrepare 与 onDamaged 同款，由 Game 直接以 (game, player) 调用。
 *
 * ── 本次调整（2026-11）────────────────────────────────────────
 *   咆哮（锁定技）：
 *     · 使用【杀】无次数限制（原有效果保留）；
 *     · 【杀】被其他角色使用【闪】抵消后，本回合**下一次**【杀】造成伤害时 +1，
 *       可反复触发、无上限（2 张杀被 2 张闪抵消 → 第 3 张杀伤害 +2）。
 *   替身（限定技）：准备阶段，可将体力回复至上限，然后摸 X 张牌
 *     （X = 实际回复的体力值）。每局一次。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** —— 角色数据 —— */
  const data = {
    id: 'zhangfei',
    name: '张飞',
    title: '万夫不当',
    faction: '蜀',       // 角色框左上角的势力标识
    image: 'SHU-ZhangFei.webp',  // 势力前缀 + 名字拼音；加载失败回退到 CSS 绘制
    maxHp: 4,
    avatar: '张',
    gender: 'male'       // 【雌雄双股剑】异性判定用
  };

  /**
   * 【替身】限定技：准备阶段发动。
   * 先回复体力至上限，再按「实际回复的点数」摸牌。
   */
  async function tishen(game, player) {
    const before = player.hp;
    const healed = (typeof game.healPlayer === 'function')
      ? await game.healPlayer(player, Math.max(0, player.maxHp - player.hp))
      : 0;
    if (typeof game.ui === 'object' && game.ui && typeof game.ui.render === 'function') {
      game.ui.render(game);
    }
    if (SGS.log) {
      SGS.log(player.name + '【替身】：体力由 ' + before + ' 回复至 ' +
        player.hp + '/' + player.maxHp + '（回复 ' + healed + ' 点）。', 'heal');
    }
    if (healed > 0 && typeof game.drawCards === 'function') {
      const got = await game.drawCards(player, healed);
      if (SGS.log) {
        SGS.log(player.name + '【替身】摸 ' + got.length + ' 张牌。', 'sys');
      }
    }
    if (typeof game.ui === 'object' && game.ui && typeof game.ui.render === 'function') {
      game.ui.render(game);
    }
    await SGS.sleep(220);
    return true;
  }

  /** —— 技能实现 —— */
  const skill = {
    name: '咆哮',
    titles: '咆哮 · 替身',   // 技能按钮位列出全部技能
    desc: '咆哮（锁定技）：你使用【杀】无次数限制；当你使用的【杀】被其他角色' +
          '使用【闪】抵消后，你本回合下一次使用【杀】造成伤害时，此伤害+1。｜' +
          '替身（限定技）：准备阶段，你可以将体力回复至上限，然后摸X张牌，' +
          'X为你回复的体力值。',
    active: false,

    // ── 咆哮：无限出杀 ──────────────────────────────────────
    // 覆盖默认的「每回合 1 张杀」限制
    shaLimit(/* player, defaultLimit */) {
      return Infinity;
    },

    // 咆哮不改变牌的转化；【杀】家族（普通杀 / 火杀 / 雷杀）都能当杀
    asSha(player, card) {
      return SGS.Cards.isSha(card.type);
    },

    // 只有真正的【闪】能响应杀
    asShan(player, card) {
      return card.type === 'shan';
    },

    /**
     * 被【闪】抵消：累计一层 +1。
     * ★ 用 player.paoxiaoStack 记录，回合开始（Player.resetTurn）清零。
     *   【贯石斧】让这次杀照样造成伤害时 Game 不会调用本钩子 —— 那不算「抵消」。
     * ★ 参数顺序：经 player.hook() 分发，第一个参数是玩家本人。
     */
    onShaDodged(player, game, target, res) {
      player.paoxiaoStack = (player.paoxiaoStack || 0) + 1;
      if (SGS.log) {
        SGS.log(player.name + '【咆哮】：本回合下一次【杀】伤害 +' +
          player.paoxiaoStack + '（已被【闪】抵消 ' + player.paoxiaoStack + ' 次）。', 'sha');
      }
    },

    /**
     * 【杀】造成伤害时把累计的加伤一次性用完并清零。
     * 返回 0 表示没有累计（不影响【古锭刀】等其他加伤）。
     * ★ 参数顺序：经 player.hook() 分发，第一个参数是玩家本人。
     */
    consumeShaDamageBonus(player /* , game, target */) {
      const n = player.paoxiaoStack || 0;
      if (n <= 0) return 0;
      player.paoxiaoStack = 0;
      return n;
    },

    /**
     * ★ 只读预览（【寒冰剑】AI 判断「这次杀会不会打出 ≥2 伤害」用）：
     * 返回咆哮当前累计的加伤层数，**不清零**。
     * 参数顺序同 consumeShaDamageBonus 之外的钩子：经 player.hook 分发，
     * 第一个参数恒为玩家本人；role === 'source' 才生效（只有自己用的杀吃咆哮）。
     */
    previewDamageBonus(player, game, other, dmgType, opts, role) {
      if (role !== 'source' || !opts || !opts.sha) return 0;
      return Math.max(0, Number(player.paoxiaoStack) || 0);
    },

    // ── 替身：准备阶段限定技 ────────────────────────────────
    actions: [
      {
        name: '替身',
        scenes: ['prepare'],
        async run(game, player) {
          return await tishen(game, player);
        }
      }
    ],

    /**
     * 准备阶段的询问入口。
     * ★ 限定技是玩家的「一次机会」，所以即使满血也只在有收益时询问：
     *   满血时 X = 0，发动没有意义，直接跳过（不消耗每局一次的额度）。
     * AI 通过 ai.askOptional 默认同意，等价于「残血就发动」。
     */
    async onPrepare(game, player) {
      if (!player || player.dead || !game || game.over) return;
      if (!SGS.canUseSkillAction(player, '替身', 'prepare')) return;
      if (player.hp >= player.maxHp) return;   // 满血发动只会摸 0 张
      const missing = player.maxHp - player.hp;
      const yes = await game.askOptional(player, {
        name: '替身',
        context: 'tishen',
        desc: '【替身】（限定技）：是否将体力回复至上限，然后摸 ' +
          missing + ' 张牌？（X = 回复的体力值）',
        yes: '发动【替身】', no: '不发动'
      });
      if (!yes) {
        if (SGS.log) SGS.log(player.name + ' 放弃发动【替身】。', 'sys');
        return;
      }
      await game.useSkillAction(player, '替身', 'prepare');
    }
  };

  Characters.zhangfei = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
