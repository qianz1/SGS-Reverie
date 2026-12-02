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
    return true;
  }

  /** —— 技能实现 —— */
  const skill = {
    name: '反馈',
    titles: '反馈 · 鬼才',
    desc: '反馈：当你受到1点伤害后，你可以判定，若结果为♥，你获得一名其他角色的' +
          '一张牌；否则你获得伤害来源的一张牌。｜' +
          '鬼才：当一名角色的判定牌生效前，你可以打出一张牌代替之，' +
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

      // 「可以」：真人默认询问（顶栏可勾「鬼才自动改判」跳过）
      if (SGS.isDecider(player) && !SGS.skillAutoEnabled('鬼才')) {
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

      const picked = await pickJudgeCard(game, player);
      if (!picked) {
        if (SGS.log) SGS.log(player.name + ' 没有选择改判牌，【鬼才】取消。', 'warn');
        return null;
      }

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
          game.healPlayer(player, 1);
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
  };

  Characters.simayi = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
