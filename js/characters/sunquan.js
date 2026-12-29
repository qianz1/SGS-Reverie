/**
 * characters/sunquan.js
 * 【吴】孙权 —— 体力 4，性别男，称号「年轻的贤君」，技能「制衡 / 救援」。
 *
 * 技能契约（角色文件内聚实现）：
 *
 *   制衡（出牌阶段限一次，主动技按钮）
 *     · 弃置任意张牌（手牌 + 装备区，不含判定区；至少 1 张），然后摸等量张牌；
 *       若你以此法弃置了**所有手牌**，额外摸一张牌。
 *     · 「弃置了所有手牌」口径（标准）：发动时手牌数 > 0，且弃置后手牌为 0
 *       （手牌原本为 0、只弃装备 → 不算）。
 *     · 状态 player.zhihengUsed，出牌阶段开始（resetPlayScoped）清空；
 *       联机快照 TURN_STATE_FLAGS。
 *     · 真人：waitPick（allowEquip，min 1 ~ max 全部牌）；AI：手牌超过体力时
 *       弃掉超出部分里价值最低的手牌（不弃装备）。
 *
 *   救援（主公技，**仅 SGS.isLord(player) 时可用**；目前无身份局）
 *     · 其他吴势力角色于**其回合内**回复体力时，若其体力值（**回复前**）
 *       不小于你，则其可以改为令你回复 1 点体力，然后其摸一张牌。
 *     · 接入点：Game.healPlayer()「**回复体力时**」（真正加血之前、体力变化事件
 *       之前）逐个询问其他角色的 healReplace 钩子（返回 true = 本次原始回复取消）；由**回复者**决定是否发动
 *       （真人 askOptional；AI 仅在你未满血时同意）。
 *     · 状态无需记账（每次回复时判定）。
 *
 * 立绘 assets/characters/WU-SunQuan.webp（素材后补）；
 * 语音 WU-SunQuan_ZhiHeng0 / _JiuYuan0（缺失时 Audio 探测失败静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const FACTION = '吴';
  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /* ── 制衡 ─────────────────────────────────────────────────── */

  async function runZhiheng(game, player) {
    if (!player || player.dead || game.over || player.zhihengUsed) return false;
    const entries = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
      ? SGS.Zones.disposable(player) : [];
    if (!entries.length) return false;
    const handBefore = (player.hand || []).length;
    let ids = null;
    if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
      const res = await game.ui.waitPick(player, game, {
        need: 1,
        minPick: 1, maxPick: entries.length,
        allowEquip: true,
        confirmLabel: '制衡',
        cancelLabel: '取消',
        hint: '【制衡】：请点选要弃置的牌（手牌或装备牌，至少 1 张、至多 ' +
          entries.length + ' 张），再点【制衡】。'
      });
      ids = Array.isArray(res) ? res.slice() : (res ? [res] : []);
    } else {
      // AI：手牌数超过当前体力时才制衡，弃掉超出部分里价值最低的手牌
      const over = handBefore - Math.max(1, player.hp || 1);
      if (over <= 0) return false;
      const pick = (game.ai && typeof game.ai.pickDiscards === 'function')
        ? game.ai.pickDiscards(player, over) : [];
      ids = Array.isArray(pick) ? pick.slice() : [];
    }
    const picked = [];
    (ids || []).forEach((id) => {
      const hit = entries.find((e) => String(e.id) === String(id));
      if (hit && picked.indexOf(hit) < 0) picked.push(hit);
    });
    if (!picked.length) return false;            // 取消 / 没选牌：不发动

    player.zhihengUsed = true;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '制衡');
    const cards = picked.map((e) => e.card);
    const discardedHand = picked.filter((e) => e.zone === 'hand').length;
    await game.presentCards(cards, player, {
      dest: 'showcase', note: '制衡弃置',
      from: player.isHuman ? undefined : 'hero'
    });
    for (const e of picked) {
      await game.discardConsumed(player, e.card, { discard: true });
    }
    const handAfter = (player.hand || []).length;
    // 「弃置了所有手牌」：原本有手牌，且弃完手牌区为空（只弃装备不算）
    const bonus = (handBefore > 0 && handAfter === 0 &&
      discardedHand === handBefore) ? 1 : 0;
    const drawN = picked.length + bonus;
    log(player.name + ' 发动【制衡】，弃置 ' + picked.length + ' 张牌' +
      (bonus ? '（弃置了所有手牌，额外摸一张）' : '') +
      '，摸 ' + drawN + ' 张牌。', 'sys');
    const got = await game.drawCards(player, drawN);
    log(player.name + ' 摸了 ' + got.length + ' 张牌。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 救援（主公技） ───────────────────────────────────────── */

  /**
   * 其他吴势力角色于其回合内回复体力时（体力变化事件之前）：若其体力值（回复前）不小于
   * 孙权，其可以改为令孙权回复 1 点体力，然后其摸一张牌。
   * 返回 true = 已改为救援（原始回复取消）。
   */
  async function jiuyuanReplace(owner, game, target, amount) {
    if (!owner || owner.dead || !target || target.dead || game.over) return false;
    if (!SGS.isLord(owner)) return false;              // 主公技：仅主公身份
    if (typeof owner.hasSkill === 'function' && !owner.hasSkill('救援')) return false;
    if (target === owner) return false;                // 必须是「其他」吴势力角色
    if (!target.char || target.char.faction !== FACTION) return false;
    // 「于其回合内」：当前回合角色就是正在回复的这名吴将
    if (game.actor !== target) return false;
    // 「若其体力值不小于你」：按**回复前**的体力值判断（用户确认）
    if ((target.hp || 0) < (owner.hp || 0)) return false;

    let yes;
    if (SGS.isDecider(target)) {
      yes = await game.askOptional(target, {
        name: '救援', context: 'jiuyuan',
        desc: '【救援】：是否改为令 ' + owner.name + ' 回复 1 点体力，然后你摸一张牌？',
        yes: '改为发动【救援】', no: '不发动'
      });
    } else {
      // AI：孙权未满血才值得把自己的回复让给他（换一张牌）
      yes = (owner.hp || 0) < (owner.maxHp || 0);
    }
    if (!yes) return false;
    if (typeof game.announceSkill === 'function') game.announceSkill(owner, '救援');
    log(target.name + ' 回复体力时发动【救援】：改为令 ' + owner.name +
      ' 回复 1 点体力，然后 ' + target.name + ' 摸一张牌。', 'heal');
    // 令孙权回复 1 点体力（玩家=owner，不会再进入「其他角色」的救援判定）
    if (typeof game.healPlayer === 'function') await game.healPlayer(owner, 1);
    else owner.hp = Math.min(owner.maxHp, owner.hp + 1);
    log(owner.name + ' 回复体力至 ' + Math.max(0, owner.hp) + '/' + owner.maxHp + '。', 'heal');
    await game.drawCards(target, 1);
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /** —— 角色数据 —— */
  const data = {
    id: 'sunquan',
    name: '孙权',
    displayName: '孙权',
    introName: '孙权',
    title: '年轻的贤君',
    faction: '吴',
    image: 'SunQuan.webp',  // → WU-SunQuan.webp
    maxHp: 4,
    avatar: '权',
    gender: 'male',
    pickLead: true          // 选将界面：吴势力排在最前（用户口径）
  };

  const skill = {
    name: '制衡',
    titles: '制衡 · 救援',
    desc: '制衡：出牌阶段限一次，你可以弃置任意张牌，然后摸等量张牌，' +
      '若你以此法弃置了所有手牌，你额外摸一张牌。｜' +
      '救援（主公技）：其他吴势力角色于其回合内回复体力时，若其体力值' +
      '不小于你，则其可以改为令你回复1点体力，然后其摸一张牌。',
    active: true,

    actions: [
      {
        name: '制衡',
        scenes: ['play'],
        once: false,           // 「出牌阶段限一次」由 player.zhihengUsed 管
        announce: false,       // 选完牌真正发动后再播（取消不响）
        usable(player, scene, game) {
          if (!player || player.dead || !game) return false;
          if (player.zhihengUsed) return false;
          const has = (player.hand || []).length > 0 ||
            !!(SGS.Equipment && typeof SGS.Equipment.allCards === 'function' &&
               SGS.Equipment.allCards(player).length);
          if (!has) return false;
          return true;
        },
        async run(game, player) {
          return await runZhiheng(game, player);
        }
      }
    ],

    /**
     * 主公技【救援】：其他吴势力角色在其回合内回复体力时（体力变化事件之前）
     * 调用（Game.healPlayer → healReplace 钩子）。返回 true = 改为救援。
     */
    async healReplace(owner, game, target, amount) {
      return await jiuyuanReplace(owner, game, target, amount);
    }
  };

  Characters.sunquan = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
