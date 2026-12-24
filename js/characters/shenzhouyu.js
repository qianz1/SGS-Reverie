/**
 * characters/shenzhouyu.js
 * 【神】周瑜 —— 体力 4，男，称号「赤壁的火神」，技能「琴音 / 业炎」。
 *
 * 技能契约（角色文件内聚实现）：
 *
 *   琴音（弃牌阶段结束时，若你本阶段弃置过至少两张手牌，可以）
 *     · 由 Game.phaseDiscard 在弃牌结算完毕、伤逝复查之后调用
 *       hook('onDiscardPhaseEnd', game, player)；本阶段弃置的手牌数记在
 *       player.discardPhaseHandCount（阶段开头清零、实际弃牌后累加）。
 *     · ≥2 张时询问：① 令所有角色各回复1点体力；② 令所有角色各失去1点体力；
 *       非锁定技，可取消（不发动）。
 *     · 「所有角色」= 当前全部存活角色（含自己），从当前回合角色起按行动
 *       顺序依次结算；回复走 healPlayer（含救援等改写与回血动画），失去
 *       体力走 loseHp（不是伤害，不触发受伤后技能；照常进入濒死 / 阵亡）。
 *
 *   业炎（限定技，出牌阶段，主动技按钮）
 *     · 选择 1~3 名角色（含自己）→ 按所选顺序逐名分配伤害点数（每人至少
 *       1 点、合计至多 3 点；可取消）。
 *     · 若对某名角色分配 ≥2 点（「大业炎」）：须先弃置四张花色各不相同的
 *       手牌并失去 3 点体力。无法凑齐四花色时，分配 2/3 点的选项置灰，
 *       仍可发动小业炎（每名目标 1 点）。代价选牌可取消（取消 = 不发动、
 *       不消耗限定技、不弃牌不掉血）。
 *     · 失去 3 点体力按常规结算（濒死先求桃）：若因此阵亡 / 对局结束，
 *       后续伤害不再结算；被救回则继续造成伤害。
 *     · 每名目标造成**一次**「所分配点数」的火焰伤害（2/3 点是一次伤害，
 *       不是拆成多次 1 点）；伤害来源为神周瑜，走 Game.damage(..., 'fire')。
 *     · 限定技每局一次：player.usedSkillActions['业炎']。
 *
 * 立绘 assets/characters/SHEN-ZhouYu.webp（素材后补）；
 * 语音 SHEN-ZhouYu_QinYin0 / _YeYan0 / _ZhenWang（素材后补自动生效，
 * SKILL_PINYIN 已预登记）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };
  const SUITS = ['\u2660', '\u2665', '\u2663', '\u2666'];

  function hasSkill(player, name) {
    return !!(player && typeof player.hasSkill === 'function' &&
      player.hasSkill(name));
  }

  function alivePlayers(game) {
    return ((game && game.players) || []).filter((p) => p && !p.dead);
  }

  function isEnemyOf(game, player, other) {
    if (!player || !other || player === other) return false;
    if (game && game.ai && typeof game.ai.isEnemy === 'function') {
      try { return !!game.ai.isEnemy(player, other); } catch (e) { /* 忽略 */ }
    }
    if (game && typeof game.isTeammate === 'function') {
      return !game.isTeammate(player, other);
    }
    return true;
  }

  function suitOf(card) {
    return String((card && card.suit) || '');
  }

  /** 能否支付大业炎代价：手牌里四种花色各至少一张 */
  function canPayBig(player) {
    if (!player || !Array.isArray(player.hand)) return false;
    const have = {};
    player.hand.forEach((c) => { const s = suitOf(c); if (s) have[s] = true; });
    return SUITS.every((s) => have[s]);
  }

  /** AI 选四张不同花色手牌：按 pickDiscards 的价值顺序，每个花色取最不值钱的一张 */
  function aiPickBigCost(game, player) {
    const hand = (player && player.hand) || [];
    if (!canPayBig(player)) return null;
    let ids = [];
    if (game && game.ai && typeof game.ai.pickDiscards === 'function') {
      try { ids = game.ai.pickDiscards(player, hand.length) || []; }
      catch (e) { ids = []; }
    }
    const rank = (c) => {
      const i = ids.indexOf(c.id);
      return i < 0 ? 99 : i;
    };
    const ordered = hand.slice().sort((a, b) => rank(a) - rank(b));
    const chosen = [];
    const used = {};
    for (const c of ordered) {
      const s = suitOf(c);
      if (!s || used[s]) continue;
      used[s] = true;
      chosen.push(c);
      if (chosen.length === 4) break;
    }
    return chosen.length === 4 ? chosen : null;
  }

  /** 真人选大业炎的四张弃牌：手牌区点选四张花色各不相同的牌；取消返回 null */
  async function pickBigCost(game, player) {
    if (!canPayBig(player)) return null;
    if (!SGS.isDecider(player)) return aiPickBigCost(game, player);
    if (!game.ui || typeof game.ui.waitPick !== 'function') {
      return aiPickBigCost(game, player);
    }
    const filter = (c, pd) => {
      if (!c) return false;
      const s = suitOf(c);
      if (!s) return false;
      const sel = (pd && pd.selected) || [];
      if (sel.indexOf(c.id) >= 0) return true;
      return !sel.some((id) => {
        const h = (player.hand || []).find((x) => x && x.id === id);
        return h && suitOf(h) === s;
      });
    };
    const picked = await game.ui.waitPick(player, game, {
      need: 4, minPick: 4, maxPick: 4,
      filter,
      confirmLabel: '弃置并失去3点体力',
      cancelLabel: '取消',
      rejectHint: '须弃置四张花色各不相同的手牌。',
      hint: '【业炎】：须弃置四张花色各不相同的手牌并失去3点体力，请点选四张牌。'
    });
    const ids = Array.isArray(picked) ? picked : (picked ? [picked] : []);
    if (ids.length < 4) return null;
    const cards = ids.map((id) =>
      (player.hand || []).find((c) => c && String(c.id) === String(id)))
      .filter(Boolean);
    if (cards.length < 4) return null;
    const seen = {};
    for (const c of cards) {
      const s = suitOf(c);
      if (!s || seen[s]) return null;
      seen[s] = true;
    }
    return SUITS.every((s) => seen[s]) ? cards : null;
  }

  /** 大业炎代价：先弃置四张不同花色手牌，再失去 3 点体力（常规濒死求桃） */
  async function payBigCost(game, player, cards) {
    if (!cards || cards.length !== 4) return false;
    if (typeof game.presentCards === 'function') {
      await game.presentCards(cards, player, {
        dest: 'showcase', note: '业炎弃置',
        from: player.isHuman ? undefined : 'hero'
      });
    }
    for (const card of cards) {
      await game.discardConsumed(player, card, { discard: true });
    }
    log(player.name + ' 为【业炎】弃置四张花色各不相同的手牌：' +
      cards.map((c) => '【' + c.name + '】').join('') + '，并失去3点体力。', 'sys');
    if (typeof game.loseHp === 'function') {
      await game.loseHp(player, 3, { reason: '业炎' });
    } else {
      player.hp -= 3;
    }
    return true;
  }

  /** 逐名目标造成一次「所分配点数」的火焰伤害 */
  async function dealYeyan(game, player, alloc) {
    for (const item of alloc) {
      if (!item || !item.target) continue;
      if (game.over || game.aborted) break;
      const t = item.target;
      if (t.dead || item.points <= 0) continue;
      await game.damage(t, player, item.points, 'fire', { reason: '业炎' });
    }
  }

  /** 小业炎 AI 方案：至多 3 名敌人各 1 点 */
  function aiSmallPlan(game, player) {
    const enemies = alivePlayers(game).filter((p) =>
      p !== player && isEnemyOf(game, player, p));
    if (!enemies.length) return null;
    const tier = (p) => (game.ai && typeof game.ai.targetPriority === 'function')
      ? game.ai.targetPriority(player, p) : 0;
    enemies.sort((a, b) => (tier(a) - tier(b)) ||
      (a.hp || 0) - (b.hp || 0) || (b.maxHp || 0) - (a.maxHp || 0));
    return enemies.slice(0, 3).map((t) => ({ target: t, points: 1 }));
  }

  /** AI 业炎方案：安全时（体力>3 且四花色齐全）可考虑大业炎，否则小业炎 */
  function aiYeyanPlan(game, player) {
    const small = aiSmallPlan(game, player);
    if (!small) return null;
    if (canPayBig(player) && (Number(player.hp) || 0) > 3) {
      const enemies = small.map((x) => x.target);
      if (enemies.length) {
        const first = enemies[0];
        const second = enemies[1];
        let alloc;
        if (!second) {
          alloc = [{ target: first, points: 3 }];
        } else if ((Number(first.hp) || 0) <= 2) {
          alloc = [{ target: first, points: 2 }, { target: second, points: 1 }];
        } else {
          alloc = [{ target: first, points: 3 }];
        }
        return { alloc, big: true };
      }
    }
    return { alloc: small, big: false };
  }

  /** AI 琴音：回复倾向友方掉血；失去体力倾向打击敌方残血 */
  function aiQinyinPick(game, player) {
    let heal = 0;
    let lose = 0;
    alivePlayers(game).forEach((p) => {
      if (p === player || !isEnemyOf(game, player, p)) {
        const missing = Math.max(0, (Number(p.maxHp) || 0) - (Number(p.hp) || 0));
        heal += missing;
        if (p.hp <= 1) lose -= 5;
        else if (p.hp <= 2) lose -= 1;
      } else {
        lose += p.hp <= 1 ? 4 : (p.hp <= 2 ? 2 : 1);
      }
    });
    if (lose >= 2 && lose >= heal) return 'lose';
    if (heal > 0) return 'heal';
    return null;
  }

  /* ── 琴音：弃牌阶段结束时 ─────────────────────────────────── */

  async function qinyin(game, player) {
    if (!player || player.dead || !game || game.over) return;
    if (!hasSkill(player, '琴音')) return;
    const count = Math.floor(Number(player.discardPhaseHandCount) || 0);
    if (count < 2) return;
    let pick = null;
    if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
      pick = await game.askChoice(player, {
        name: '琴音',
        desc: '【琴音】：你本阶段弃置了 ' + count +
          ' 张手牌，请选择一项（或取消）。',
        cancelLabel: '不发动',
        choices: [
          { label: '令所有角色各回复1点体力', value: 'heal' },
          { label: '令所有角色各失去1点体力', value: 'lose' }
        ]
      });
    } else {
      pick = aiQinyinPick(game, player);
    }
    if (pick !== 'heal' && pick !== 'lose') {
      if (SGS.isDecider(player)) log(player.name + ' 放弃发动【琴音】。', 'sys');
      return;
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '琴音');
    const order = (typeof game.turnOrderFrom === 'function')
      ? game.turnOrderFrom(player, true)
      : alivePlayers(game);
    const targets = order.filter((p) => p && !p.dead);

    if (pick === 'heal') {
      log(player.name + ' 发动【琴音】，令所有角色各回复1点体力。', 'heal');
      for (const t of targets) {
        if (!t || t.dead || game.over) continue;
        if (typeof game.healPlayer === 'function') await game.healPlayer(t, 1);
        else t.hp = Math.min(t.maxHp, (t.hp || 0) + 1);
      }
    } else {
      log(player.name + ' 发动【琴音】，令所有角色各失去1点体力。', 'dmg');
      for (const t of targets) {
        if (!t || t.dead || game.over) continue;
        if (typeof game.loseHp === 'function') {
          await game.loseHp(t, 1, { reason: '琴音' });
        } else {
          t.hp -= 1;
        }
      }
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(220);
  }

  /* ── 业炎：限定技主动技 ───────────────────────────────────── */

  async function yeyan(game, player) {
    if (!player || player.dead || !hasSkill(player, '业炎')) return false;
    if (player.usedSkillActions && player.usedSkillActions['业炎']) return false;
    const alive = alivePlayers(game);
    if (!alive.length) return false;

    let alloc = null;
    let big = false;
    let presetCost = null;

    if (!SGS.isDecider(player)) {
      const plan = aiYeyanPlan(game, player);
      if (!plan) return false;
      alloc = plan.alloc;
      big = plan.big;
      if (big) {
        presetCost = aiPickBigCost(game, player);
        if (!presetCost) {
          // 兜底：付不出则退回小业炎
          alloc = aiSmallPlan(game, player);
          big = false;
        }
      }
      if (!alloc || !alloc.length) return false;
    } else {
      const probe = { id: 'yeyan', name: '业炎', type: 'skill' };
      let picks = null;
      if (game.ui && typeof game.ui.waitChainTargets === 'function') {
        picks = await game.ui.waitChainTargets(player, probe, alive, game, 1, 3,
          '【业炎】：请点选至多三名角色（可点自己），再点操作区【确认】。');
      }
      if (!picks || !picks.length) return false;
      picks = picks.slice(0, 3);
      const chosen = [];
      let remaining = 3;
      for (let i = 0; i < picks.length; i++) {
        const after = picks.length - i - 1;
        const maxForThis = Math.max(1, remaining - after);
        const canBig = canPayBig(player);
        const choices = [];
        for (let k = 1; k <= maxForThis; k++) {
          choices.push({
            label: '对其分配' + k + '点火焰伤害' +
              (k >= 2 && !canBig ? '（缺少四张花色各不相同的手牌）' : ''),
            value: k,
            disabled: k >= 2 && !canBig
          });
        }
        const k = await game.askChoice(player, {
          name: '业炎',
          desc: '【业炎】：请为 ' + picks[i].name + ' 分配伤害点数' +
            '（合计至多3点，已分配 ' + (3 - remaining) + ' 点）。',
          cancelLabel: '取消',
          choices
        });
        const pts = Math.floor(Number(k) || 0);
        if (!pts || pts < 1 || pts > maxForThis) return false;
        chosen.push({ target: picks[i], points: pts });
        remaining -= pts;
      }
      alloc = chosen;
      big = alloc.some((x) => x.points >= 2);
    }

    let costCards = null;
    if (big) {
      costCards = presetCost || await pickBigCost(game, player);
      if (!costCards) {
        log(player.name + ' 无法为【业炎】弃置四张花色各不相同的手牌，取消发动。', 'warn');
        return false;
      }
    }

    // 已确认发动：消耗限定技、播技能大字 / 语音
    if (!player.usedSkillActions) player.usedSkillActions = {};
    player.usedSkillActions['业炎'] = true;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '业炎');
    if (game.ui && typeof game.ui.showTargetLines === 'function' && alloc.length) {
      try {
        const ts = alloc.map((x) => x.target).filter((t) => t);
        if (ts.length) game.ui.showTargetLines(player, ts);
      } catch (e) { /* 表现层失败不影响结算 */ }
    }
    log(player.name + ' 发动【业炎】，对 ' +
      alloc.map((x) => x.target.name + ' 分配 ' + x.points + ' 点火焰伤害').join('、') + '。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(180);

    if (big) {
      await payBigCost(game, player, costCards);
      // 失去 3 点体力进入濒死按常规求桃：未救回（阵亡 / 对局结束）则不再造成伤害
      if (!player || player.dead || game.over) return true;
    }

    await dealYeyan(game, player, alloc);
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(220);
    return true;
  }

  /* ── 角色数据 / 技能对象 ─────────────────────────────────── */

  const data = {
    id: 'shenzhouyu',
    name: '神周瑜',
    displayName: '周瑜',
    title: '赤壁的火神',
    faction: '神',
    image: 'SHEN-ZhouYu.webp',
    maxHp: 4,
    avatar: '神',
    gender: 'male'
  };

  const skill = {
    name: '琴音',
    titles: '琴音 · 业炎',
    desc: '琴音：弃牌阶段结束时，若你本阶段弃置过至少两张手牌，' +
      '你可以选择令所有角色：1.各回复1点体力；2.各失去1点体力。｜' +
      '业炎（限定技）：出牌阶段，你可以选择至多三名角色，' +
      '对其造成共计至多3点火焰伤害。若你将对一名角色分配至少2点伤害，' +
      '你须先弃置四张花色各不相同的手牌并失去3点体力。',
    active: true,

    /** 弃牌阶段结束时：【琴音】 */
    async onDiscardPhaseEnd(player, game) {
      return await qinyin(game, player);
    },

    actions: [
      {
        name: '业炎',
        scenes: ['play'],
        once: false,          // 限定技：由 usedSkillActions['业炎'] 记账
        announce: false,      // 选完目标与分配后再播技能大字 / 语音
        usable(player, scene, game) {
          if (!player || player.dead) return false;
          if (player.usedSkillActions &&
              player.usedSkillActions['业炎']) return false;
          return alivePlayers(game).length > 0;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '业炎', scene, game)) return null;
          const plan = aiYeyanPlan(game, player);
          return plan && plan.alloc && plan.alloc.length ? '业炎' : null;
        },
        async run(game, player) {
          return await yeyan(game, player);
        }
      }
    ]
  };

  Characters[data.id] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
