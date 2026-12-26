/**
 * characters/caopi.js
 * 【魏】曹丕 —— 体力 3，男，称号「霸业的继承者」，技能「行殇 / 放逐 / 颂威」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   行殇（当其他角色死亡时，可以）
 *     · 获得阵亡角色**手牌 + 装备区**的全部牌（用户口径：不含判定区）。
 *       Game.onDeath 在清空三区之前把这两区的牌记在 dead.deathCards；
 *       这些牌先随阵亡弃置进了弃牌堆，这里从弃牌堆取回（已被其他死亡
 *       技能拿走的牌不在弃牌堆里 → 取不到、跳过）。
 *     · 走 onOtherDeath 钩子（阵亡弃牌与军争奖惩之后；该死亡直接导致
 *       对局结束时胜负已定、不触发 —— 用户口径）。
 *     · 真人每次询问（顶栏「行殇自动发动」可勾选跳过）；AI 一律发动。
 *
 *   放逐（当你受到伤害后，可以）
 *     · 每次受到伤害结算一次（一次 2 点伤害也只触发一次，不按点数拆；
 *       用户口径）；X = 已损失的体力值 = maxHp - hp（不低于 0）。
 *     · 令一名**其他**存活角色翻面（正面 ↔ 背面）并摸 X 张牌。
 *     · 真人为「是否发动 → 点选目标」两步（取消视为未发动、不播报）；
 *       AI：优先把未翻面的敌人翻到背面（跳过其下个回合）；没有这种敌人
 *       时把已翻面的队友翻回正面（取消其跳过回合并补牌）；都不划算就不发动。
 *     · 军争线索：目标翻到背面记负面（hurt）、翻回正面记正面（help）。
 *
 *   颂威（主公技；仅 SGS.isLord 为真时可用）
 *     · 其他魏势力角色的黑色判定牌生效后（改判后的最终判定牌为黑色即算，
 *       不论判定有没有命中；乐 / 兵 / 闪电 / 八卦阵 / 洛神 / 筹策 / 雷击等
 *       一切判定都算），**由该魏势力角色**决定是否令曹丕摸一张牌。
 *     · 接入点：Judge.run 在判定牌生效后向其他存活角色广播
 *       onOtherJudgeCard 钩子（保留判定牌的【洛神】判定同样触发）。
 *     · 真人（做判定的魏势力角色）每次询问；AI 认为曹丕是敌方则拒绝，
 *       否则同意。成功时记军争正面线索（判定者 → 主公）。
 *
 * 立绘 assets/characters/WEI-CaoPi.webp（素材已存在）；
 * 语音 WEI-CaoPi_XingShang0 / _FangZhu0 / _SongWei0 / _ZhenWang
 *（素材后补自动生效，探测失败静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const FACTION = '魏';
  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };
  const cardName = (c) => '【' + ((c && c.name) || '?') + '】';

  function hasSkill(player, name) {
    return !!(player && typeof player.hasSkill === 'function' &&
      player.hasSkill(name));
  }

  /** 其他存活角色（不含自己；尚未真正阵亡的濒死角色也不算存活） */
  function aliveOthers(game, player) {
    return ((game && game.players) || []).filter((p) => p && p !== player &&
      !p.dead && !(typeof p.isDead === 'function' && p.isDead()));
  }

  /** 在弃牌堆里按同一对象 / 同 id 定位一张牌 */
  function pileIndexOf(pile, card) {
    return pile.findIndex((x) => x === card ||
      (x && card && String(x.id) === String(card.id)));
  }

  /* ── 行殇 ────────────────────────────────────────────────── */

  async function runXingshang(game, player, dead) {
    if (!player || player.dead || !dead || game.over || game.aborted) return false;
    const list = (Array.isArray(dead.deathCards) ? dead.deathCards : [])
      .filter((c) => c && !c.virtual);
    const pile = game.deck && game.deck.discardPile;
    if (!list.length || !Array.isArray(pile)) return false;
    // 仍在弃牌堆里的才拿得到（已被其他死亡技能取走的牌跳过）
    const avail = list.filter((c) => pileIndexOf(pile, c) >= 0);
    if (!avail.length) return false;

    if (SGS.isDecider(player) && !SGS.skillAutoEnabled('行殇')) {
      const yes = await game.askOptional(player, {
        name: '行殇', context: 'xingshang',
        desc: '【行殇】：' + dead.name + ' 阵亡，是否获得其所有牌（共 ' +
          avail.length + ' 张：' + avail.map(cardName).join('') + '）？',
        yes: '发动【行殇】', no: '不发动'
      });
      if (!yes) {
        log(player.name + ' 放弃发动【行殇】。', 'sys');
        return false;
      }
    }
    if (game.aborted || game.over || player.dead) return false;

    const got = [];
    for (const c of avail) {
      const i = pileIndexOf(pile, c);
      if (i < 0) continue;
      pile.splice(i, 1);
      got.push(c);
    }
    if (!got.length) return false;

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '行殇');
    log(player.name + ' 发动【行殇】，获得 ' + dead.name + ' 的所有牌（' +
      got.length + ' 张：' + got.map(cardName).join('') + '）。', 'sys');

    // 一次性收入手牌：与摸牌 / 奸雄同款动画（真人正面插入 / AI 牌背叠放飞入）
    if (typeof game.gainCardsToHand === 'function') {
      await game.gainCardsToHand(player, got);
      if (game.aborted) return false;
    } else {
      if (!Array.isArray(player.hand)) player.hand = [];
      got.forEach((c) => {
        if (!player.hand.some((h) => h && String(h.id) === String(c.id))) {
          player.hand.push(c);
        }
      });
    }
    // 【和衷】「0 → 1」复查
    if (typeof game.noteHandGained === 'function') game.noteHandGained(player);
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 放逐 ────────────────────────────────────────────────── */

  function lostHpOf(player) {
    return Math.max(0, (Number(player.maxHp) || 0) - (Number(player.hp) || 0));
  }

  /**
   * AI 选放逐目标：翻到背面 = 跳过其下个回合、翻回正面 = 恢复（并摸牌）。
   *   · 未翻面的敌方：最优先（军争按 targetPriority 挑威胁大的）；
   *   · 已翻面的友方：次优先（帮他翻回来并补牌）；
   *   · 已翻面的敌方 / 未翻面的友方：倒忙，不选；
   *   · 所有候选都是倒忙 → 返回 null（不发动）。
   */
  function aiPickFangzhuTarget(game, player, cands) {
    const ai = game && game.ai;
    let best = null;
    let bestScore = 0;
    for (const t of cands) {
      const ally = (typeof SGS.aiAlly === 'function')
        ? !!SGS.aiAlly(game, player, t) : false;
      let score;
      if (ally) {
        score = t.flipped ? 50 : -50;
      } else if (t.flipped) {
        score = -100;
      } else {
        score = 100;
        if (ai && typeof ai.targetPriority === 'function') {
          const tier = Number(ai.targetPriority(player, t)) || 0;
          score -= Math.min(30, Math.max(0, tier) * 10);
        }
      }
      if (!best || score > bestScore) { best = t; bestScore = score; }
    }
    return bestScore > 0 ? best : null;
  }

  async function runFangzhu(game, player) {
    if (!player || player.dead || game.over || game.aborted) return false;
    const cands = aliveOthers(game, player);
    if (!cands.length) return false;
    const x = lostHpOf(player);
    let target = null;

    if (SGS.isDecider(player)) {
      if (!SGS.skillAutoEnabled('放逐')) {
        const yes = await game.askOptional(player, {
          name: '放逐', context: 'fangzhu',
          desc: '【放逐】：你已损失 ' + x + ' 点体力，是否令一名其他角色翻面并摸 ' +
            x + ' 张牌？',
          yes: '发动【放逐】', no: '不发动'
        });
        if (!yes) {
          log(player.name + ' 放弃发动【放逐】。', 'sys');
          return false;
        }
      }
      if (game.aborted || game.over) return false;
      if (game.ui && typeof game.selectTarget === 'function') {
        const probe = { name: '放逐', type: 'skill', id: SGS.uid('fangzhu') };
        target = await game.selectTarget(player, probe, cands, {
          hint: '【放逐】：请选择一名其他角色，令其翻面并摸 ' + x + ' 张牌。',
          cancelLabel: '取消'
        });
        if (!target) {
          log(player.name + ' 放弃发动【放逐】。', 'sys');
          return false;
        }
      }
    } else {
      target = aiPickFangzhuTarget(game, player, cands);
    }
    if (!target || target.dead || game.aborted || game.over) return false;

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '放逐');
    const flipped = (typeof target.flip === 'function')
      ? !!target.flip() : !!(target.flipped = !target.flipped);
    log(player.name + ' 发动【放逐】，令 ' + target.name + ' 翻面（' +
      (flipped ? '背面朝上' : '正面朝上') + '）' +
      (x > 0 ? '并摸 ' + x + ' 张牌' : '') + '。', 'sys');
    if (x > 0) await game.drawCards(target, x);
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(player, target, flipped ? 'hurt' : 'help', 1);
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 颂威（主公技） ───────────────────────────────────────── */

  async function runSongwei(lord, game, judged, card, ctx) {
    if (!lord || lord.dead || !judged || judged === lord || judged.dead) return false;
    if (!ctx || ctx.color !== 'black') return false;
    if (!SGS.isLord(lord) || !hasSkill(lord, '颂威')) return false;
    if (!judged.char || judged.char.faction !== FACTION) return false;

    const text = (card.rank || '') + (card.suit || '') +
      (card.name ? ' ' + cardName(card) : '');
    let yes = true;
    if (SGS.isDecider(judged)) {
      yes = await game.askOptional(judged, {
        name: '颂威', context: 'songwei',
        desc: '【颂威】：黑色判定牌【' + text + '】（' + (ctx.reason || '判定') +
          '）生效后，是否令 ' + lord.name + ' 摸一张牌？',
        yes: '令其摸一张', no: '不发动'
      });
    } else if (game.ai && typeof game.ai.isEnemy === 'function' &&
               game.ai.isEnemy(judged, lord)) {
      // AI 判断曹丕是敌方 → 不资敌
      yes = false;
    }
    if (!yes) return false;
    if (game.aborted || game.over || lord.dead) return false;

    if (typeof game.announceSkill === 'function') game.announceSkill(lord, '颂威');
    log(judged.name + ' 令 ' + lord.name + ' 摸一张牌（【颂威】）。', 'sys');
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(judged, lord, 'help', 1);
    }
    await game.drawCards(lord, 1);
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 角色数据 ────────────────────────────────────────────── */

  const data = {
    id: 'caopi',
    name: '曹丕',
    displayName: '曹丕',
    title: '霸业的继承者',
    faction: '魏',
    image: 'CaoPi.webp',        // → WEI-CaoPi.webp
    maxHp: 3,
    avatar: '丕',
    gender: 'male'
  };

  const skill = {
    name: '行殇',
    titles: '行殇 · 放逐 · 颂威',
    desc: '行殇：当其他角色死亡时，你可以获得其所有牌。｜' +
      '放逐：当你受到伤害后，你可以令一名其他角色翻面并摸X张牌（X为你已损失的体力值）。｜' +
      '颂威（主公技）：其他魏势力角色的黑色判定牌生效后，其可以令你摸一张牌。',
    active: false,

    /** 【行殇】：其他角色阵亡后（Game.onDeath → onOtherDeath） */
    async onOtherDeath(player, game, dead, killer) {
      if (!player || player.dead || !dead || !game || game.over || game.aborted) return;
      if (!hasSkill(player, '行殇')) return;
      await runXingshang(game, player, dead);
    },

    /** 【放逐】：受到伤害后（Game.damage 在濒死 / 阵亡结算之后调；每次伤害一次） */
    async onDamaged(game, player, count, info) {
      if (!player || player.dead || !game || game.over || game.aborted) return;
      if (!hasSkill(player, '放逐')) return;
      await runFangzhu(game, player);
    },

    /** 【颂威】：其他角色的判定牌生效后（Judge.run 广播；自己判定不触发） */
    async onOtherJudgeCard(player, game, judged, card, ctx) {
      if (!player || player.dead || !game || game.over || game.aborted) return;
      await runSongwei(player, game, judged, card, ctx);
    }
  };

  Characters.caopi = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
