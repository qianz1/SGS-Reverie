/**
 * characters/xusheng.js
 * 【吴】徐盛 —— 体力 4，男，称号「誓卫吴疆」，技能「破军」。
 *
 * 技能契约（角色文件内聚实现，主循环 / Game 钩子 / AI 只认统一钩子）：
 *
 *   破军（当你使用【杀】指定目标后，可以；伤害 +1 为锁定部分）
 *     · 指定目标后（Game.useSha → hook('onShaTargeted')，目标已确定，含
 *       【流离】转移后的最终目标、防具判定 / 询问【闪】之前；方天画戟的每个
 *       额外目标也各触发一次）：可选择徐盛（真人自己选 / AI 自动选）将目标
 *       至多 X 张牌（手牌 + 装备区，不含判定区；X = 目标当前体力值）移出游戏，
 *       直到本回合结束（可不选满 / 不选）。
 *       - ★ AI 不发动：目标是队友时跳过（含【流离】把这张【杀】转移给徐盛的
 *         队友 —— 例：徐盛杀大乔、大乔流离给徐盛的队友；也含借刀杀队友的
 *         `friendly`）。真人仍出选牌 / 不发动面板。
 *       - 手牌按牌背暗选、装备区明牌（复用目标牌区面板，`atMost` 模式）；
 *       - 移出装备区的牌按「失去装备」结算（【白银狮子】回血 / 【枭姬】等）；
 *       - 移出的牌不属于任何区域也不进牌堆，暂存 game._removedCards（记 holder=徐盛）；
 *       - 过渡动画：移出时牌从目标手牌/装备区飞向**目标自己的角色框**
 *         （目标本人视角即右下角角色框，可见牌面；其他角色视角落点相同
 *         但一律背面朝上），缩小淡出（UI.exileCards）；此后破军牌背面朝上
 *         扣置在目标角色框上，右下角显示「破军x」徽标（点击查看破军牌面板，
 *         仅原主可见牌面）；回合结束归还时从**目标自己的角色框**起飞
 *         （真人 flipInsertIntoHand 插入手牌动画 / AI 牌背叠放飞回其角色框，
 *         UI.returnExiledCards）；
 *       - 回合结束（Game.runTurn 收尾 returnRemovedCards）：目标仍存活则重新
 *         获得这些牌（进入其手牌）；目标已阵亡则置入弃牌堆。
 *     · 伤害 +1（锁定）：徐盛使用的【杀】造成伤害时，若受伤角色的
 *       手牌数 ≤ 徐盛手牌数 **且** 装备区牌数 ≤ 徐盛装备区牌数，此伤害 +1
 *       （在移出牌之后判定；由 Game.damage 调 hook('shaDamageAmp') 叠加，
 *       与【古锭刀】/玉清同层、在【白银狮子】减伤之前）。
 *       - 铁索连环传导的伤害同样携带 opts.sha：每个被传导角色按自己当时的
 *         手牌 / 装备数独立判定，满足条件也 +1。
 *
 * 立绘 assets/characters/WU-XuSheng.webp；
 * 语音 WU-XuSheng_PoJun0 / _ZhenWang（素材后补自动生效）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  function hasSkill(player, name) {
    return !!(player && typeof player.hasSkill === 'function' &&
      player.hasSkill(name));
  }

  function equipCount(p) {
    if (!p || !p.equips) return 0;
    let n = 0;
    ['weapon', 'armor', 'horsePlus', 'horseMinus'].forEach((k) => {
      if (p.equips[k]) n++;
    });
    return n;
  }

  /** 破军伤害 +1 的条件：目标手牌数、装备数都不大于徐盛 */
  function qualifies(attacker, target) {
    if (!attacker || !target || attacker === target) return false;
    return (target.hand || []).length <= (attacker.hand || []).length &&
      equipCount(target) <= equipCount(attacker);
  }

  /** 友方判定：军争按 AI 的身份推断，其他模式按公开阵营（与其它角色 AI 同口径） */
  function isAlly(game, player, other) {
    if (!other) return false;
    if (other === player) return true;
    if (typeof SGS.aiAlly === 'function') return !!SGS.aiAlly(game, player, other);
    if (game && game.ai && typeof game.ai.isTeammate === 'function') {
      return !!game.ai.isTeammate(player, other);
    }
    return !!(game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(player, other));
  }

  /** AI 选牌：优先拆防具 / 手牌，其次武器 / 坐骑，尽量选满至多 X 张 */
  function aiPickCards(pool, maxPick) {
    const rank = (e) => {
      if (e.zone === 'equip' && e.zoneKey === 'armor') return 0;
      if (e.zone === 'hand') return 1;
      if (e.zone === 'equip' && e.zoneKey === 'weapon') return 2;
      return 3;
    };
    return pool.slice().sort((a, b) => rank(a) - rank(b)).slice(0, maxPick);
  }

  async function pickCards(game, player, target, maxPick) {
    const pool = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
      ? SGS.Zones.disposable(target) : [];
    if (!pool.length || maxPick <= 0) return [];
    if (SGS.isDecider(player) && game.ui &&
        typeof game.ui.waitTrickCard === 'function') {
      const ids = await game.ui.waitTrickCard(game, player, target,
        { name: '破军', type: 'pojun' },
        {
          need: maxPick,
          atMost: true,            // 可选 0 ~ maxPick 张，确认时允许不选
          excludeDelayed: true,    // 仅手牌 + 装备区
          allowCancel: true,
          cancelLabel: '不发动',
          hint: '【破军】：请点选至多 ' + maxPick +
            ' 张牌移出游戏（手牌暗选、装备明牌，可不选），回合结束时归还。'
        });
      if (!ids) return [];       // 取消 / 不发动
      const arr = Array.isArray(ids) ? ids : [ids];
      const live = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
        ? SGS.Zones.disposable(target) : [];
      return arr.map((id) => live.find((e) => String(e.id) === String(id)))
        .filter(Boolean);
    }
    return aiPickCards(pool, maxPick);
  }

  async function pojunRemove(game, player, target) {
    if (!player || !target || player === target || target.dead) return;
    const x = Math.max(0, Math.floor(Number(target.hp) || 0));
    if (x <= 0) return;
    const pool = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
      ? SGS.Zones.disposable(target) : [];
    if (!pool.length) return;
    const maxPick = Math.min(x, pool.length);
    const chosen = await pickCards(game, player, target, maxPick);
    if (!chosen || !chosen.length) return;

    const taken = [];
    for (const entry of chosen) {
      const live = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
        ? SGS.Zones.disposable(target).find((e) => String(e.id) === String(entry.id))
        : null;
      if (!live) continue;
      const got = SGS.Zones.take(target, live.id);
      if (!got) continue;
      taken.push(got);
      if (!Array.isArray(game._removedCards)) game._removedCards = [];
      game._removedCards.push({
        owner: target, card: got.card, zone: got.zone, zoneKey: got.zoneKey,
        holder: player          // ★ 移出期间由徐盛保管（回合结束从他角色框归还）
      });
      // ★ 移出装备区的牌按「失去装备」结算（白银狮子回血 / 枭姬等）
      if (got.zone === 'equip' && typeof game.onEquipmentLost === 'function') {
        await game.onEquipmentLost(target, got.card);
      }
    }
    if (!taken.length) return;
    // ★ 过渡动画：被移出的牌从目标手牌 / 装备区飞向**目标自己的角色框**
    //   （目标本人视角即右下角；其他角色视角落点相同但背面朝上）并缩小
    //   淡出「扣置在角色框上」（右下角「破军x」徽标由 UI.renderSide 绘制，
    //   点击查看破军牌面板）；状态此时已从原区域移除，但尚未 render，仍能
    //   按 id 找到旧 DOM 作为起飞点。holder（徐盛）仅登记保管者，
    //   回合结束归还动画同样从目标自己的角色框起飞。
    const removedCards = taken.map((x) => x.card);
    const entries = taken.map((x) => ({
      zone: x.zone, zoneKey: x.zoneKey, faceUp: !!x.faceUp,
      faceDown: x.zone === 'hand' && !(target && target.isHuman)
    }));
    let anim = null;
    if (game.ui && typeof game.ui.exileCards === 'function') {
      try {
        anim = game.ui.exileCards(removedCards, target, player, {
          entries,
          // 含暗手牌时广播帧隐藏牌面（只有提供者即原主能看到正面）
          faceDown: taken.some((x) => x.zone === 'hand')
        });
      } catch (e) { anim = null; }
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '破军');
    log('【破军】：' + player.name + ' 将 ' + target.name + ' 的 ' +
      taken.length + ' 张牌移出游戏，直到回合结束。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    if (anim && typeof anim.then === 'function') {
      try { await anim; } catch (e) { /* 动画失败不影响结算 */ }
    } else {
      await SGS.sleep(220);
    }
  }

  const data = {
    id: 'xusheng',
    name: '徐盛',
    displayName: '徐盛',
    title: '誓卫吴疆',
    faction: '吴',
    image: 'XuSheng.webp',    // → WU-XuSheng.webp
    maxHp: 4,
    avatar: '盛',
    gender: 'male'
  };

  const skill = {
    name: '破军',
    titles: '破军',
    desc: '当你使用【杀】指定目标后，你可以将其至多X张牌移出游戏直到回合结束' +
      '（X为其体力值）。你使用的【杀】对手牌区与装备区内牌数皆不大于你的角色造成的伤害+1。',
    active: false,

    /** 【杀】指定目标后：可选移出目标至多 X 张牌 */
    async onShaTargeted(player, game, target, card, opts) {
      if (!player || !target || !game || player === target || target.dead) return;
      if (!hasSkill(player, '破军')) return;
      // ★【借刀杀人】被迫对队友出杀（friendly）：AI 不发动破军（不移走队友的
      //   牌）；真人仍有自己的选牌 / 不发动面板。
      // ★ 目标可能不是徐盛自己挑的（用户口径 2026-12-28）：【杀】指定目标后
      //   才问破军，此前大乔【流离】可以把这张【杀】转移给**徐盛的队友**
      //   （转移后的最终目标才是 onShaTargeted 的 target）→ AI 同样不发动
      //   破军，不给队友拆牌。伤害 +1 是锁定部分，照常按 qualifies 判定。
      if (!SGS.isDecider(player) &&
          ((opts && opts.friendly) || isAlly(game, player, target))) return;
      await pojunRemove(game, player, target);
    },

    /** 破军伤害 +1（初始杀伤害 + 铁索传导伤害逐个目标判定） */
    shaDamageAmp(player, game, target, opts) {
      if (!player || !target || player === target) return 0;
      if (!hasSkill(player, '破军')) return 0;
      if (!opts || !opts.sha) return 0;
      return qualifies(player, target) ? 1 : 0;
    },

    /**
     * ★ 只读预览（【寒冰剑】AI 判断「这次杀会不会打出 ≥2 伤害」用）：
     * 破军 +1 是锁定部分、条件只看当前手牌 / 装备数 → 与 shaDamageAmp 同判定，
     * 不产生任何副作用（不翻牌、不移牌、不写日志）。
     */
    previewDamageBonus(player, game, other, dmgType, opts, role) {
      if (role !== 'source') return 0;
      if (!player || !other || player === other) return 0;
      if (!hasSkill(player, '破军')) return 0;
      if (!opts || !opts.sha) return 0;
      return qualifies(player, other) ? 1 : 0;
    }
  };

  Characters[data.id] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
