/**
 * characters/lvbu.js
 * 【群】吕布 —— 体力 5，性别男，称号「武的化身」，技能「无双 / 利驭」。
 *
 * 技能契约（与庞统 / 张春华 / 黄盖同款：角色文件内聚实现，主循环 / UI / AI
 * 只认统一钩子）：
 *   无双（锁定技）
 *     · shaShanCount()=2：目标需要连续打出 2 张【闪】才能抵消你的【杀】。
 *       Game.useSha() 逐张询问、逐张结算（每张都独立触发【八卦阵】/【涯角】），
 *       只打得出 1 张就命中；【诈降】的「红杀不能被闪响应」优先于本技能。
 *     · duelRespondCount()=2：与你【决斗】的角色每一轮都要连续打出 2 张【杀】。
 *       Tricks.resolveDuel() 每轮向「上一手出杀的一方」询问本值 —— 只约束
 *       对手，吕布自己仍只需 1 张。
 *     · extraDamageOncePerTurn()=1（每回合限一次）：对手这一手**没有**使用或
 *       打出【杀】/【闪】时，此【杀】或【决斗】对其造成的伤害 +1。
 *       条件在调用方判定（useSha 看这一手一张【闪】都没打出、resolveDuel 看
 *       这次决斗里一张【杀】都没打出），角色技能只负责「每回合」的记账：
 *       用 `round:current` 标识本回合，同一回合里只有第一次生效。
 *       ★ 只在真的即将造成伤害时才索取 —— 被【闪】完全抵消 / 被【寒冰剑】
 *         防止伤害都不会白白用掉这一回合的一次。
 *   利驭（使用【杀】造成伤害后，可以）
 *     · onShaHit()：被【闪】完全抵消 / 被【寒冰剑】防止伤害都不会触发。
 *       获得该角色**区域里**（手牌 / 装备 / 判定区）的一张牌；
 *         - 拿到的不是装备牌 → 该角色摸一张牌；
 *         - 拿到的是装备牌   → 该角色指定另一名角色（不含自己与吕布），
 *           吕布视为对其使用一张【决斗】（走 Tricks.use，可被【无懈可击】抵消）。
 *           ★ AI（以及真人点「随机指定」时的兜底）优先指定**吕布那边的人** ——
 *             对手的队友就是「敌方其他角色」，等于让吕布去打自己人。
 *           ★ 配套：AI 吕布**有存活队友**时优先拿**非装备牌**（`ai.liyuPreferPool`），
 *             有手牌 / 判定区的牌可选就不去拿装备，避免白送对手一次「打吕布队友」
 *             的机会；只有装备可选、或吕布孤军（1v1 / 斗地主地主）时照拿。
 *       1v1 里没有「另一名角色」可选，因此只为「拿牌 + 对方摸一张」。
 *
 * 立绘按规则应为 assets/characters/QUN-LvBu.webp；素材缺失时 UI 现有的
 * probeArt() 会自动回退到 CSS 绘制，不影响规则与交互。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const Characters = SGS.Characters || (SGS.Characters = {});

  /** 一张「视为使用的【决斗】」：只用于目标 / 结算，牌堆里不存在这张牌 */
  const makeDuel = () => ({
    id: SGS.uid('virtual'), type: 'juedou', name: '决斗',
    suit: '', rank: '', color: null, category: 'trick'
  });

  /** —— 角色数据 —— */
  const data = {
    id: 'lvbu',
    name: '吕布',
    displayName: '吕布',
    introName: '吕布',
    title: '武的化身',
    faction: '群',
    image: 'LvBu.webp',   // → QUN-LvBu.webp（素材缺失时回退 CSS 立绘）
    maxHp: 5,
    avatar: '吕',
    gender: 'male'
  };

  const skill = {
    name: '无双',
    titles: '无双 · 利驭',
    desc: '无双（锁定技）：你使用的【杀】需两张【闪】才能抵消；' +
          '与你【决斗】的角色每次需要打出两张【杀】。' +
          '每回合限一次，若其未使用或打出【杀】或【闪】，' +
          '此【杀】或【决斗】对其造成的伤害+1。｜' +
          '利驭：当你使用【杀】对一名其他角色造成伤害后，你可以获得其区域里的' +
          '一张牌，若获得的牌不为装备牌，其摸一张牌；否则你视为对其选择的' +
          '另一名角色使用一张【决斗】。',
    active: false,

    /** 【无双】：目标需要 2 张【闪】 */
    shaShanCount(player, game /* , target, card */) {
      // 每张【杀】都要提醒一次（与【咆哮】用杀时报大字同款）；
      // ui.skillFX 自带 700ms 去重，连发多张杀不会叠成一片。
      if (game && player && typeof game.announceSkill === 'function') {
        game.announceSkill(player, '无双');
      }
      return 2;
    },

    /** 【无双】：对手每轮【决斗】需要连续打出 2 张【杀】 */
    duelRespondCount(player, game, responder) {
      // 决斗里这张钩子每轮都会被问一次（吕布 → 对手 → 吕布…），所以按
      // 「对手 + 时间窗」记账：同一场决斗只播一次大字 / 语音，别每轮刷屏；
      // 换一场决斗（间隔超过下面这个窗口）再播。
      const now = Date.now();
      const prev = player && player.wushuangDuel;
      const sameDuel = prev && prev.who === responder &&
        now - prev.t < 4000;
      if (player) player.wushuangDuel = { who: responder, t: now };
      if (!sameDuel && game && player &&
          typeof game.announceSkill === 'function') {
        game.announceSkill(player, '无双');
      }
      return 2;
    },

    /**
     * 【无双】追加条款：「每回合限一次，若其未使用或打出【杀】或【闪】，
     * 此【杀】或【决斗】对其造成的伤害 +1」。
     * 调用方（Game.useSha / Tricks.resolveDuel）已经确认「其这一手没打出
     * 【杀】/【闪】」，这里只负责「每回合限一次」：用「回合轮次 + 当前行动者」
     * 作为这一回合的标识，同一回合里第二张【杀】/ 第二次【决斗】不再加。
     */
    extraDamageOncePerTurn(player, game, target, kind) {
      if (!game || !player) return 0;
      const key = (game.round || 0) + ':' + (game.current || 0);
      if (player.wushuangBonusTurn === key) return 0;
      player.wushuangBonusTurn = key;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '无双');
      if (SGS.log) {
        SGS.log('【无双】：' + (target ? target.name + ' ' : '') +
          '这一手没有使用或打出【杀】/【闪】，此' +
          (kind === 'duel' ? '【决斗】' : '【杀】') + '对其造成的伤害 +1。', 'dmg');
      }
      return 1;
    },

    /** 【利驭】：使用【杀】造成伤害后，获得目标区域里的一张牌 */
    async onShaHit(player, game, target, info) {
      if (!game || !player || !target || player.dead || target.dead) return;
      const pool = (SGS.Zones && typeof SGS.Zones.list === 'function')
        ? SGS.Zones.list(target) : [];
      if (!pool.length) {
        if (SGS.log) {
          SGS.log(target.name + ' 的区域里没有牌，【利驭】无法发动。', 'sys');
        }
        return;
      }

      // ★ AI：先按「可拿牌」口径预检（与拆顺同一套 SGS.Zones.stealPool）——
      //   敌方手里只有判定区的牌（乐 / 兵 / 闪电）时不去拿（等于替他解控），
      //   一张能拿的都没有就干脆不发动【利驭】。真人不受此限制。
      if (!SGS.isDecider(player) && SGS.Zones &&
          typeof SGS.Zones.stealPool === 'function') {
        const ally = typeof SGS.aiAlly === 'function'
          ? SGS.aiAlly(game, player, target)
          : !!(game.isTeammate && game.isTeammate(player, target));
        // ★ AI 走 game.ai.stealPool：队友判定区的【闪电】按局势评估要不要拆
        const pool = (game.ai && typeof game.ai.stealPool === 'function')
          ? game.ai.stealPool(game, player, target)
          : SGS.Zones.stealPool(target, ally);
        if (!pool.length) {
          if (SGS.log) {
            SGS.log(target.name + ' 没有可获得的牌（判定区的牌不拿），' +
              '不发动【利驭】。', 'sys');
          }
          return;
        }
      }

      // 「可以」类：真人默认询问（顶栏可勾「利驭自动发动」跳过这一步）
      if (SGS.isDecider(player) && !SGS.skillAutoEnabled('利驭')) {
        const yes = await game.askOptional(player, {
          name: '利驭',
          context: 'liyu',
          desc: '【利驭】：是否获得 ' + target.name + ' 区域里的一张牌？' +
            '（拿到的若不是装备牌，' + target.name + ' 摸一张牌；' +
            '若是装备牌，' + target.name + ' 指定一名其他角色，你视为对其使用【决斗】）',
          yes: '发动【利驭】', no: '不发动',
          target: target
        });
        if (!yes) {
          if (SGS.log) SGS.log(player.name + ' 放弃发动【利驭】。', 'sys');
          return;
        }
      }

      if (typeof game.announceSkill === 'function') game.announceSkill(player, '利驭');
      if (SGS.log) {
        // 不写「发动【利驭】」：技能大字已由 announceSkill 播过
        SGS.log(player.name + '【利驭】：获得 ' + target.name +
          ' 区域里的一张牌。', 'sys');
      }

      // 选牌：区域 = 手牌区 + 装备区 + 判定区（「区域里」三区都算）
      const entries = await game.pickDisposables(player, target, 1, {
        name: '利驭', type: 'liyu', includeDelayed: true,
        // ★ AI：候选人选同样走「拆 / 顺」口径（敌方不拿判定区的牌）
        steal: true,
        hint: '【利驭】：请在上方目标牌区（手牌 / 装备 / 判定区）选一张牌获得。'
      });
      const entry = entries[0];
      if (!entry || !entry.card) return;
      const card = entry.card;

      // 加入吕布手牌：手牌区来源背面朝上（除非全场公开），装备 / 判定区正面
      await game.presentCard(card, target, {
        from: 'hero',
        dest: player.isHuman ? 'hand' : 'ai-hero',
        toPlayer: player,
        faceDown: player.isHuman ? false : !entry.faceUp,
        onArrive: () => {
          player.hand.push(card);
          game.ui.render(game);
        }
      });
      if (SGS.log) {
        SGS.log(player.name + ' 获得了 ' + target.name + ' 的【' +
          SGS.Zones.zoneText(entry) + '·' + card.name + '】。', 'sys');
      }
      // 拿走装备区的牌也算「失去装备」（白银狮子回血等）
      if (entry.zone === 'equip' && typeof game.onEquipmentLost === 'function') {
        await game.onEquipmentLost(target, card);
      }
      // ★ 军争线索池 · 技能：利驭拿判定区的牌 = 替目标解控（正面 help）；
      //   拿手牌 / 装备区 = 对目标不利（负面 hurt）
      if (typeof game.noteIdentityTell === 'function') {
        game.noteIdentityTell(player, target,
          entry.zone === 'delayed' ? 'help' : 'hurt', 1);
      }

      // ★ 不是装备牌 → 该角色摸一张牌
      if (card.category !== 'equip') {
        await game.drawCards(target, 1);
        if (SGS.log) {
          SGS.log('【利驭】：获得的牌不是装备牌，' + target.name + ' 摸一张牌。', 'sys');
        }
        return;
      }

      // ★ 是装备牌 → 该角色指定另一名角色，吕布视为对其使用【决斗】
      const chosen = await pickDuelVictim(game, player, target);
      if (!chosen) {
        if (SGS.log) {
          SGS.log('【利驭】：没有可供指定「另一名角色」的目标，不产生【决斗】。', 'sys');
        }
        return;
      }
      const duel = makeDuel();
      if (SGS.log) {
        SGS.log('【利驭】：' + target.name + ' 指定 ' + chosen.name +
          '，' + player.name + ' 视为对其使用一张【决斗】。', 'sys');
      }
      if (SGS.Tricks && typeof SGS.Tricks.use === 'function') {
        await SGS.Tricks.use(game, player, duel, {
          realCard: duel, chosenTargets: [chosen], skillName: '利驭'
        });
      }
    },

    shaLimit(player, defaultLimit) {
      return defaultLimit;
    }
  };

  /**
   * 【利驭】的「另一名角色」：由被伤害的角色自己指定。
   *  · 不能是自己，也不能是吕布（否则就成了吕布与自己【决斗】）
   *  · 真人 → 点高亮的角色卡；AI（以及真人点「随机指定」时的兜底）→
   *    **优先指定「吕布那边的人」**：对被指定方来说那才是敌方 ——
   *    等于让吕布去和自己的队友【决斗】，我方不吃亏；没有这种人（1v1 / 斗地主
   *    吕布单阵营）时退化成「血最少的那个」。
   */
  async function pickDuelVictim(game, player, target) {
    const cands = (game.players || []).filter((p) =>
      p && !p.isDead() && p !== target && p !== player);
    if (!cands.length) return null;
    const probe = makeDuel();
    probe.name = '决斗（由 ' + target.name + ' 指定）';
    const fallback = () => {
      // ★ 站位口径：以**选择方**（被拿走牌的角色）的阵营判断谁是「敌方」——
      //   吕布的队友就是选择方的敌方，优先让他们挨这一张【决斗】。
      let pool = cands;
      if (game && game.ai && typeof game.ai.isEnemy === 'function') {
        const foes = cands.filter((p) => game.ai.isEnemy(target, p));
        if (foes.length) pool = foes;
      } else if (typeof game.isTeammate === 'function') {
        const foes = cands.filter((p) => !(typeof SGS.aiAlly === 'function'
          ? SGS.aiAlly(game, target, p) : game.isTeammate(target, p)));
        if (foes.length) pool = foes;
      }
      pool = pool.slice().sort((a, b) => (a.hp || 0) - (b.hp || 0));
      return pool[0] || cands[0];
    };
    if (SGS.isDecider(target)) {
      const picked = await game.selectTarget(target, probe, cands, {
        cancelLabel: '随机指定',
        hint: '【利驭】：请选择一名其他角色，' + player.name +
          ' 视为对其使用一张【决斗】。'
      });
      if (picked) return picked;
      // ★ 这是「必须指定」的效果：玩家点了「随机指定」→ 替他挑一个，
      //   不能借取消按钮把这次【决斗】吞掉。
      return fallback();
    }
    await SGS.sleep(80);
    return fallback();
  }

  Characters.lvbu = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
