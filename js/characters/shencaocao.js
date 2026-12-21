/**
 * characters/shencaocao.js
 * 【神】曹操 —— 体力 3，称号「超世之英杰」，双技能「归心 / 飞影」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *   归心（「可以」类触发技，受到 1 点伤害后）
 *     · 随机获得**每名其他角色区域内的**一张牌（区域 = 手牌 + 装备区 + 判定区），
 *       然后自己翻面。锁定技以外的部分都要先问真人（顶栏可勾「归心自动发动」）。
 *     · ★ 拿牌顺序 = **逆时针**：从神曹操的下家开始依次摸（`turnOrderFrom`）。
 *     · ★「受到 1 点伤害后」= 按点数拆成 x 次独立触发：受到 2 点伤害就结算
 *       两次归心（各问一次 / 各拿一轮 / 各翻一次面，翻两次就翻回正面）。
 *     · ★ 时机由 Game.damage() 在濒死 / 阵亡结算**之后**调用 onDamaged；
 *       被打进濒死要先求桃，救回来才触发；阵亡（target.dead）不触发。
 *     · 拿走的是判定区的牌（乐不思蜀 / 兵粮寸断 / 闪电）→ 等于替对方解控；
 *       拿走装备区的牌 → 走 Game.onEquipmentLost()（【白银狮子】回血等）。
 *     · 「然后你翻面」：翻面后下一个回合开始时翻回正面并**跳过该回合**
 *       （见 Game.runTurn），所以这是实打实的代价，AI 由 ai.askOptional 决定。
 *   飞影（锁定技）
 *     · distanceToMe(player, from) → 其他角色计算与「我」的距离 +1。
 *       由 Game.distance() 在坐骑修正之后叠加，不询问、不进技能按钮。
 *       参数顺序经 player.hook() 分发，第一个参数恒为玩家本人。
 *
 * 立绘 assets/characters/SHEN-CaoCao.webp（素材已存在）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  /** 目标「区域内」的全部牌：手牌 + 装备区四槽 + 判定区 */
  function zoneCards(player) {
    return (SGS.Zones && typeof SGS.Zones.list === 'function')
      ? SGS.Zones.list(player) : [];
  }

  /**
   * 随机取走目标区域内的一张牌。
   * ★ 用全区域真随机（不只是手牌）：归心原意就是「区域」，判定区头上的
   *   乐 / 兵 / 闪电同样可以被摸走；随机落点由 Math.random 决定，与
   *   Zones.takeRandom 的「优先手牌」口径不同，这里按技能原文来。
   * @returns {object|null} SGS.Zones 条目（zone / zoneKey / label / faceUp / card）
   */
  function takeRandomFromAnyZone(target) {
    const pool = zoneCards(target);
    if (!pool.length) return null;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return SGS.Zones.take(target, pick.id);
  }

  /**
   * 把归心拿到的这张牌交给神曹操。
   * ★ 落点与顺手牵羊同款：本地真人正面插入手牌；其他角色（含联机客机视角）
   *   飞向角色框，由联机层按 `toPlayer` 决定谁能看正面。
   */
  async function gainCard(game, player, entry, owner) {
    await game.presentCard(entry.card, owner, {
      from: 'hero',
      dest: player.isHuman ? 'hand' : 'ai-hero',
      toPlayer: player,
      // 判定区 / 装备区的牌本来就是明牌 → 正面；暗手牌按 faceUp 判定
      faceDown: player.isHuman ? false : !entry.faceUp,
      onArrive: () => {
        player.hand.push(entry.card);
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      }
    });
    // ★【和衷】的「0 → 1」也算法：拿牌让手牌数变成 1 时同样要触发
    if (typeof game.noteHandGained === 'function') game.noteHandGained(player);
  }

  /**
   * 发动一次【归心】：**逆时针**（从自己的下家起）对每名其他角色随机摸走
   * 一张区域牌，最后翻面。没有任何牌可拿时也照常翻面（技能原文「然后你翻面」）。
   * @returns {Promise<number>} 实际拿到几张
   */
  async function guixinOnce(game, player) {
    // ★ 拿牌顺序 = **逆时针**：从「神曹操的下家」开始，按座位逆时针依次摸。
    //   项目里 `Game.turnOrderFrom(p, false)` 就是这条口径（与铁索传导 /
    //   群体锦囊同一套），不能用 players.filter 的固定座位顺序 —— 那样
    //   等于永远从 1 号位开始，神曹操坐在中间时顺序就错了。
    const order = (typeof game.turnOrderFrom === 'function')
      ? game.turnOrderFrom(player, false)
      : (game.players || []).filter((p) => p && p !== player);
    const others = order.filter((p) => p && p !== player && !p.dead);
    let gained = 0;
    for (const target of others) {
      const entry = takeRandomFromAnyZone(target);
      if (!entry) continue;
      await gainCard(game, player, entry, target);
      gained += 1;
      if (SGS.log) {
        SGS.log(player.name + ' 发动【归心】，获得 ' + target.name + ' 的【' +
          SGS.Zones.zoneText(entry) + '·' + entry.card.name + '】。', 'sys');
      }
      // ★ 拿走装备区的牌 = 该角色「失去装备区里的一张牌」（【白银狮子】回血等）
      if (entry.zone === 'equip' && typeof game.onEquipmentLost === 'function') {
        await game.onEquipmentLost(target, entry.card);
      }
      // ★ 军争线索池 · 技能（负面）：归心对每名其他角色各拿一张牌（无差别，
      //   作用面覆盖全场 → 只算弱信号 0.5）
      if (typeof game.noteIdentityTell === 'function') {
        game.noteIdentityTell(player, target, 'hurt', 0.5);
      }
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    }
    // ★「然后你翻面」：一张都没拿到也照翻（其他人都空手的极端情况）
    const flipped = player.flip();
    if (SGS.log) {
      SGS.log(player.name + ' 因【归心】翻面（' +
        (flipped ? '背面朝上' : '正面朝上') + '）' +
        (gained ? '，共获得 ' + gained + ' 张牌' : '') + '。', 'sys');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(200);
    return gained;
  }

  /** —— 角色数据 —— */
  const data = {
    id: 'shencaocao',
    name: '神曹操',       // 日志 / 选将区分用的完整名
    displayName: '曹操',  // ★ 角色框里只写名字（势力由左上角标识表示）
    title: '超世之英杰',
    faction: '神',
    image: 'SHEN-CaoCao.webp',
    maxHp: 3,
    avatar: '神',
    gender: 'male'
  };

  /** —— 技能实现 —— */
  const skill = {
    // 技能按钮（右下）与日志里的短名；选将界面用 titles 展示双技能
    name: '归心',
    titles: '归心 · 飞影',
    desc: '归心：当你受到1点伤害后，你可以随机获得每名其他角色区域内的一张牌，' +
          '然后你翻面。｜' +
          '飞影（锁定技）：其他角色计算与你的距离+1。',
    // 归心不是主动技（没有技能按钮），飞影是锁定技
    active: false,

    /* ── 归心：受到 1 点伤害后 ──────────────────────────────── */

    /**
     * ★ 每 1 点伤害各触发一次：受 2 点 → 连做两次归心（各问一次、各拿一轮、
     *   各翻一次面 → 翻两次就翻回正面），与官方「每点各结算一次」一致。
     * ★ 时机由 Game.damage() 在濒死 / 阵亡结算之后调用：被打进濒死要先求桃，
     *   救回来才触发；已阵亡 / 对局已结束不触发。
     */
    async onDamaged(game, player, count, info) {
      const amount = Math.floor((info && info.amount) || 0);
      if (!player || player.dead || !game || game.over || amount < 1) return;
      // 其他人都没有任何牌 → 拿不到东西，只剩「翻面」的代价：不询问、不发动
      const hasCards = (game.players || []).some((p) => p &&
        p !== player && !p.dead && zoneCards(p).length > 0);
      if (!hasCards) return;

      for (let i = 0; i < amount; i++) {
        if (player.dead || game.over) return;
        // ★ 非锁定技「你可以」：真人先问（顶栏勾了「归心自动发动」则跳过）。
        //   AI / 托管不询问，由 ai.askOptional 决策（默认发动）。
        if (SGS.isDecider(player) && !SGS.skillAutoEnabled('归心')) {
          const ok = await game.askOptional(player, {
            name: '归心',
            context: 'guixin',
            desc: '【归心】：是否随机获得每名其他角色区域内的一张牌？' +
              '（结算后你翻面：下次回合开始时翻回正面，并跳过该回合）',
            yes: '发动', no: '不发动'
          });
          if (!ok) {
            if (SGS.log) SGS.log(player.name + ' 放弃发动【归心】。', 'sys');
            return;
          }
        }
        if (typeof game.announceSkill === 'function') {
          game.announceSkill(player, '归心');
        }
        await guixinOnce(game, player);
      }
    },

    /* ── 飞影：锁定技 ────────────────────────────────────────── */

    /**
     * 其他角色计算与「我」的距离 +1。
     * 由 Game.distance() 在坐骑（+1 马 / -1 马）修正之后叠加，锁定技不询问。
     * @param {object} player 技能持有者（被算距离的一方）
     * @param {object} from   发起计算的对方
     */
    distanceToMe(player, from) {
      return 1;
    },

    // 归心 / 飞影都不改变出杀次数
    shaLimit(player, defaultLimit) {
      return defaultLimit;
    }
  };

  SGS.Characters = SGS.Characters || {};
  SGS.Characters.shencaocao = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
