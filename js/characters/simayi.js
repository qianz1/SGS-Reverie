/**
 * characters/simayi.js
 * 【魏】司马懿 —— 体力 3，男，称号「狼顾之鬼」，双技能「反馈 / 鬼才」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   反馈（受到伤害后，「可以」类 → 默认询问）
 *     · onDamaged(game, player, count, info)：**每 1 点伤害结算一次** ——
 *       受到 2 点伤害就判定两次、拿两次（两次都可以单独放弃），
 *       与曹冲【称象】同口径（次数取 info.amount）。
 *       ♥ → 获得**一名其他角色**的一张牌（自己挑目标、挑牌）；
 *       否则 → 获得**伤害来源**的一张牌（来源已阵亡 / 无来源则跳过）。
 *     · 判定走 SGS.Judge.run()，与【八卦阵】同一套亮牌 / 改判 / 弃牌流程。
 *
 *   鬼才（判定牌生效前改判，锁定机会 → 默认询问）
 *     · modifyJudge(player, game, judged, card, ctx)：由 SGS.Judge.run()
 *       在「亮出判定牌」之后、结算效果之前询问 —— ★ 顺序是从**当前回合
 *       角色**开始按逆时针、只问一轮，每人各有一次改判机会（别人改过
 *       也不影响你再改，但同一个人不会被反复问）。返回替代的判定牌
 *       （已从手牌打出、进弃牌堆）表示改判，返回 null 表示不干预。
 *     · 替代牌为 ♥ → 自己回复 1 点体力；为 ♣ → 自己摸两张牌。
 *     · 与【看破】一样是「打出一张牌」：**手牌或装备区**的牌都能改（不限花色），
 *       打出的装备牌照常结算「失去装备」（【白银狮子】回血等）。
 *     · ★ AI（非决策者）不走询问，由 aiJudgePick 自己判断：
 *         队友（含自己）的乐 / 兵 / 闪电 → 改成失效；敌人的正要失效 → 改成生效；
 *         队友【洛神】红色 → 改成黑色；自己的【反馈】→ 完全不管当前判定牌的花色，
 *         手里有 ♥ 就改成 ♥、没有 ♥ 用 ♣，两种花色都改不了才不改判。
 *       「生不生效」由 Judge.run 透传的 ctx.isEffective(card, color) 判定。
 *       ★ 自己排在这一轮改判的**后面**时，一律以 `ctx.current` / `ctx.result`
 *       为准（已经把前面别人的改判、【真仪·紫微】的结果覆盖算进去）——
 *       别人改得不合自己利益就再改一次；只看 card.suit 会看漏、该改不改。
 *
 * 立绘 assets/characters/WEI-SiMaYi.webp；语音 WEI-SiMaYi_*.webm。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const Characters = SGS.Characters || (SGS.Characters = {});

  const HEART = '\u2665';
  const CLUB = '\u2663';

  /** —— 角色数据 —— */
  const data = {
    id: 'simayi',
    name: '司马懿',
    displayName: '司马懿',
    title: '狼顾之鬼',
    faction: '魏',
    image: 'SiMaYi.webp',   // → WEI-SiMaYi.webp
    maxHp: 3,
    avatar: '司',
    gender: 'male'
  };

  /** 存活的其他角色（反馈的「一名其他角色」候选） */
  function others(game, player) {
    return (game && game.players || []).filter((p) =>
      p && !p.dead && p !== player &&
      (SGS.Zones && typeof SGS.Zones.disposable === 'function'
        ? SGS.Zones.disposable(p).length > 0
        : (p.hand || []).length > 0));
  }

  /** 这张牌的花色是否为目标花色（兼容手工构造的测试牌） */
  function suitIs(card, suit) {
    if (!card) return false;
    return card.suit === suit;
  }

  /**
   * 让玩家点选一张**牌**（鬼才改判用）。
   * ★「牌」= 手牌区 + 装备区四槽，不含判定区 —— 与【龙魂】/【渐营】/【看破】
   *   等「将一张牌当…」的技能同一口径（SGS.Zones.conversionCards）；
   *   打出的装备牌照常结算「失去装备」（【白银狮子】回血等，见 discardConsumed）。
   * 假界面 / 测试桩没有 waitPick 时退化为优先最后一张手牌。
   */
  async function pickJudgeCard(game, player, opts) {
    const pool = (SGS.Zones && typeof SGS.Zones.conversionCards === 'function')
      ? SGS.Zones.conversionCards(player).map((e) => e.card)
      : (player.hand || []).slice();
    if (!pool.length) return null;
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitPick === 'function') {
      const id = await game.ui.waitPick(player, game, Object.assign({
        need: 1,
        allowEquip: true,       // 左侧装备区的牌也能点
        filter: (c) => !!c && pool.some((h) => String(h.id) === String(c.id)),
        confirmLabel: '打出改判', cancelLabel: '不发动',
        hint: '【鬼才】：请点选一张牌（手牌或装备区）打出，代替当前的判定牌。'
      }, opts || {}));
      if (!id) return null;
      return pool.find((c) => String(c.id) === String(id)) || null;
    }
    // AI / 无界面桩：优先打手牌（别把已装备的牌白送），没手牌才动装备区
    const hand = player.hand || [];
    if (hand.length) return hand[hand.length - 1];
    return pool[pool.length - 1];
  }

  /**
   * 【反馈】单次结算（每 1 点伤害触发一次）：
   *   「可以」询问 → 判定 → ♥ 选一名其他角色拿其一张牌；否则拿伤害来源的一张牌。
   * 返回是否真的拿到了牌（仅供日志 / 调试，调用方不依赖）。
   */
  async function fankuiOnce(game, player, source, seq) {
    // 没有来源、来源已死、且场上也没有别人 —— 拿了也没意义
    const cands = others(game, player);
    if (!source && !cands.length) return false;

    // 「可以」：真人默认询问（顶栏可勾「反馈自动发动」跳过）
    if (SGS.isDecider(player) && !SGS.skillAutoEnabled('反馈')) {
      // 多点伤害会问多次，标上「第几次」避免被当成重复弹窗
      const nth = (seq && seq.total > 1)
        ? '（第 ' + seq.index + '/' + seq.total + ' 次）' : '';
      const yes = await game.askOptional(player, {
        name: '反馈',
        desc: '【反馈】' + nth + '：是否发动判定？♥ 可获得一名其他角色的一张牌，' +
          '否则获得伤害来源' + (source ? '（' + source.name + '）' : '') +
          '的一张牌。',
        yes: '发动【反馈】', no: '不发动'
      });
      if (!yes) {
        if (SGS.log) SGS.log(player.name + ' 放弃发动【反馈】。', 'sys');
        return false;
      }
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '反馈');

    const jr = await SGS.Judge.run(game, player, {
      reason: '反馈',
      isEffective: (c) => suitIs(c, HEART)
    });
    const heart = !!(jr && jr.effective);
    if (SGS.log) {
      SGS.log('【反馈】：判定为' + (heart ? '♥' : '非♥') + '，' +
        (heart ? '获得一名其他角色的一张牌。'
          : '获得伤害来源的一张牌。'), 'sys');
    }

    if (heart) {
      if (!cands.length) {
        if (SGS.log) SGS.log('场上没有可拿牌的其他角色。', 'warn');
        return false;
      }
      const probe = { name: '反馈', type: 'skill', id: SGS.uid('fankui') };
      const target = await game.selectTarget(player, probe, cands, {
        cancelLabel: '放弃获得',
        hint: '【反馈】：请选择一名其他角色，获得其一张牌。'
      });
      if (!target) return false;
      await game.gainCardFrom(player, target, { name: '反馈' });
      // ★ 军争线索池 · 技能（负面）：反馈拿走目标一张牌 = 敌对线索
      if (typeof game.noteIdentityTell === 'function') {
        game.noteIdentityTell(player, target, 'hurt', 1);
      }
      return true;
    }

    // 非 ♥：拿伤害来源的牌
    if (!source || source.dead) {
      if (SGS.log) SGS.log('伤害来源已不在场，【反馈】无法获得牌。', 'warn');
      return false;
    }
    const has = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
      ? SGS.Zones.disposable(source).length > 0
      : (source.hand || []).length > 0;
    if (!has) {
      if (SGS.log) SGS.log(source.name + ' 没有可获得的牌。', 'warn');
      return false;
    }
    await game.gainCardFrom(player, source, { name: '反馈' });
    // ★ 军争线索池 · 技能（负面）：反馈拿走伤害来源一张牌 = 敌对线索
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, source, 'hurt', 1);
    }
    return true;
  }

  /* ── AI 改判口径（【鬼才】） ───────────────────────────────── */

  /** 延时锦囊的三种判定原因（走「按阵营决定想不想让它生效」那一套） */
  const DELAYED = ['乐不思蜀', '兵粮寸断', '闪电'];

  /** 这名角色算不算「我方」：自己，或 2v2 的队友 */
  function isAlly(game, player, who) {
    if (!who) return false;
    if (who === player) return true;
    // ★ 军争：按 AI 推断（不透视暗置身份）；其他模式仍按真实阵营
    if (typeof SGS.aiAlly === 'function') return !!SGS.aiAlly(game, player, who);
    return !!(game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(player, who));
  }

  /**
   * 候选改判牌（手牌 + 装备区），按「AI 眼里最没用的先扔」排序：
   *   · 手牌用 ai.pickDiscards 的价值表排序（先扔杀 / 闪，桃和锦囊最后）；
   *   · 装备区的牌排在最后 —— 打出去会失去装备（【枭姬】/【白银狮子】另有结算），
   *     通常比扔一张手牌更亏。
   */
  function judgeCandidates(game, player) {
    const pool = (SGS.Zones && typeof SGS.Zones.conversionCards === 'function')
      ? SGS.Zones.conversionCards(player).map((e) => e.card).filter(Boolean)
      : (player.hand || []).slice();
    const hand = player.hand || [];
    const ai = game && game.ai;
    if (!ai || typeof ai.pickDiscards !== 'function' || !hand.length) return pool;
    const ids = ai.pickDiscards(player, hand.length) || [];
    const ranked = [];
    ids.forEach((id) => {
      const c = pool.find((x) => String(x.id) === String(id));
      if (c && ranked.indexOf(c) < 0) ranked.push(c);
    });
    pool.forEach((c) => { if (ranked.indexOf(c) < 0) ranked.push(c); });
    return ranked;
  }

  /**
   * ★ AI 的【鬼才】决策：返回要打出的改判牌，null = 不改判。
   *
   *   ① 队友（含自己）的【洛神】：判定为红色 → 改成黑色（让他继续拿牌、继续判定）；
   *   ② 自己的【反馈】：**不看当前判定牌的花色** —— 优先改成 ♥（回 1 点体力 +
   *      任选一名其他角色拿牌），没有 ♥ 就改 ♣（摸两张 + 拿来源一张）；
   *      两种花色都没有可打出的牌才不改（判定已经是 ♥ 也照样再打成 ♥）；
   *   ③【乐不思蜀】/【兵粮寸断】/【闪电】：
   *      · 判定者是队友（含自己）：想让它**失效** —— 现在会生效就改掉；
   *      · 判定者是敌人：想让它**生效** —— 现在会失效就改成生效；
   *      · 已经是要的结果就不浪费牌。
   *   其余判定（【八卦阵】等）AI 不插手。
   */
  function aiJudgePick(game, player, judged, card, ctx) {
    const cands = judgeCandidates(game, player);
    if (!cands.length) return null;
    const reason = (ctx && ctx.reason) || '';
    // ★ 判据签名是 (card, color)（【洛神】只认颜色），第二个参数必须一起传
    const eff = (c) => (ctx && typeof ctx.isEffective === 'function')
      ? !!ctx.isEffective(c, SGS.Judge.colorOf(c)) : false;
    // ★ 当前判定「生效吗」：优先读 Judge.run 给的 ctx.current —— 它已经把
    //   别人（如【真仪·紫微】改写判定结果）的改判算进去了。
    //   只看 card.suit 会在「别人先改过」时误判成「现状正好」，于是该改不改。
    const curEff = (ctx && typeof ctx.current === 'boolean') ? ctx.current : eff(card);
    const ally = isAlly(game, player, judged);

    // ① 队友的【洛神】：红色（失效）→ 改黑
    if (reason === '洛神') {
      if (!ally) return null;
      if (curEff) return null;                    // 已经是黑色 → 不改
      return cands.find((c) => eff(c)) || null;
    }

    // ② 自己的【反馈】：**完全不看当前判定牌的花色** —— 只要手里有 ♥ 就改成 ♥
    //    （回 1 点体力 + 任选一名其他角色拿牌），没有 ♥ 就用 ♣（摸两张 + 拿来源一张），
    //    两种花色都改不了才不改判。
    if (reason === '反馈') {
      if (judged !== player) return null;
      return cands.find((c) => suitIs(c, HEART)) ||
        cands.find((c) => suitIs(c, CLUB)) || null;
    }

    // ③ 兵粮寸断 / 乐不思蜀 / 闪电：按阵营决定想要「生效」还是「失效」
    if (DELAYED.indexOf(reason) < 0) return null;
    const want = !ally;                           // 队友 → 失效；敌人 → 生效
    if (curEff === want) return null;             // 已经是要的结果
    return cands.find((c) => eff(c) === want) || null;
  }

  /**
   * 打出改判牌并结算【鬼才】的花色追加效果（♥ 回复 1 点 / ♣ 摸两张）。
   * 真人 / AI 两条路共用，保证「离手、失去装备、技能大字、语音」完全一致。
   */
  async function commitJudgeCard(game, player, picked) {
    // 打出这张牌：飞入展示区 → 离场 → 进弃牌堆（判定系统会再把它当判定牌展示）
    // ★ 装备区的牌离场由 discardConsumed() 统一结算「失去装备」。
    await game.presentCard(picked, player, {
      dest: 'showcase', note: '鬼才改判'
    });
    await game.discardConsumed(player, picked);
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '鬼才');
    if (SGS.log) {
      SGS.log(player.name + ' 发动【鬼才】，打出【' + picked.name +
        '】代替判定牌。', 'sys');
    }

    // 花色追加效果
    if (suitIs(picked, HEART)) {
      if (player.hp < player.maxHp) {
        await game.healPlayer(player, 1);
        if (SGS.log) {
          SGS.log('【鬼才】：打出的是♥，' + player.name + ' 回复 1 点体力至 ' +
            player.hp + '/' + player.maxHp + '。', 'heal');
        }
      } else if (SGS.log) {
        SGS.log('【鬼才】：打出的是♥，但体力已满，无需回复。', 'sys');
      }
    } else if (suitIs(picked, CLUB)) {
      await game.drawCards(player, 2);
      if (SGS.log) SGS.log('【鬼才】：打出的是♣，' + player.name + ' 摸两张牌。', 'sys');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return picked;
  }

  /** —— 技能实现 —— */
  const skill = {
    name: '反馈',
    titles: '反馈 · 鬼才',
    desc: '反馈：当你受到1点伤害后，你可以判定，若结果为♥，你获得一名其他角色的' +
          '一张牌；否则你获得伤害来源的一张牌。｜' +
          '鬼才：当一张判定牌生效前，你可以打出一张牌代替之，' +
          '然后若此牌为：♥，你回复1点体力；♣，你摸两张牌。',
    active: false,   // 两个技能都不需要主动点按钮

    /* ── 反馈：受伤后判定拿牌 ──────────────────────────────── */

    /**
     * ★「当你受到1点伤害后」是**每 1 点伤害触发一次**的节奏（与曹冲【称象】
     *   同口径）：受到 2 点伤害就结算两次 —— 两次判定、两次拿牌，
     *   每一次都可以单独放弃。总伤害数取 info.amount（Game.damage 传入），
     *   第三个参数 count 是「本回合第几次受伤」，不是点数，不能拿来当次数。
     */
    async onDamaged(game, player, count, info) {
      if (!game || !player || player.dead || game.over) return;
      const amount = Math.floor((info && info.amount) || 0);
      if (amount < 1) return;
      const source = (info && info.source) || null;
      for (let i = 0; i < amount; i++) {
        if (!game || game.over || player.dead) return;
        await fankuiOnce(game, player, source, { index: i + 1, total: amount });
      }
    },

    /* ── 鬼才：判定牌生效前改判 ────────────────────────────── */

    async modifyJudge(player, game, judged, card, ctx) {
      if (!game || !player || player.dead || game.over) return null;
      // 素材是「牌」（手牌 + 装备区），手牌空但装备区有牌时照样可以改判
      const hasCard = (SGS.Zones && typeof SGS.Zones.hasConversionCard === 'function')
        ? SGS.Zones.hasConversionCard(player)
        : (player.hand || []).length > 0;
      if (!hasCard) return null;

      let picked = null;
      if (!SGS.isDecider(player)) {
        // ★ AI：自己判断「该不该改、改成什么花色」，再挑一张最不心疼的牌
        picked = aiJudgePick(game, player, judged, card, ctx);
        if (!picked) return null;
        return await commitJudgeCard(game, player, picked);
      }

      // 「可以」：真人默认询问（顶栏可勾「鬼才自动改判」跳过）
      if (!SGS.skillAutoEnabled('鬼才')) {
        const yes = await game.askOptional(player, {
          name: '鬼才',
          desc: '【鬼才】：' + (judged === player ? '你' : judged.name) +
            ' 的【' + (ctx && ctx.reason || '判定') + '】判定牌为【' +
            (card && (card.suit || '') + (card.rank || '')) + ' ' +
            (card && card.name) + '】，是否打出一张牌代替之？',
          yes: '发动【鬼才】', no: '不发动'
        });
        if (!yes) {
          if (SGS.log) SGS.log(player.name + ' 放弃发动【鬼才】。', 'sys');
          return null;
        }
      }

      picked = await pickJudgeCard(game, player);
      if (!picked) {
        if (SGS.log) SGS.log(player.name + ' 没有选择改判牌，【鬼才】取消。', 'warn');
        return null;
      }
      return await commitJudgeCard(game, player, picked);
    }
  };

  Characters.simayi = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
