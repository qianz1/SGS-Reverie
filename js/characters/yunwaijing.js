/**
 * characters/yunwaijing.js — 羽生幻世 · 云外镜（幻，2/3 男）
 *
 * 技能：
 *   镜转：出牌阶段限一次，摸 X 张牌 → 将体力调整至 X → 弃置 Y 张牌
 *         （X = 已损失体力值且至少 1；Y = 此技能发动次数）；
 *         若皆如此做：Y 为奇数可获得【净空】，Y 为偶数可令一名角色获得【浮生】。
 *   相生：每回合限一次，体力变化后可以重铸所有红色/黑色手牌，并令体力上限 +1/-1，
 *         同时将【净空】的伤害改为火焰/雷电（红 → 火焰，黑 → 雷电；整局保留，
 *         由 player.jingkongDmgType = 'normal'|'fire'|'thunder' 记录）。
 *   皆空（锁定技）：游戏开始时获得 2 点护甲；当体力上限变为 3 时，视为未发动
 *         武将牌上的技能（镜转限次 + 发动次数 Y + 相生限次 + 净空限定技全部复位）。
 *   ☆净空（限定技）：弃置所有手牌，对一名角色造成 X-1 点伤害，然后摸 X 张牌
 *         （伤害属性由【相生】决定：普通 / 火焰 / 雷电）。
 *   ☆浮生（锁定技）：当你成为锦囊牌（含延时锦囊）的目标时，摸一张牌或回复 1 点体力。
 *
 * ★ 用户口径（2026-12-30）：
 *   · 幻是新势力（FACTION_PINYIN 幻 = HUAN），不进入 AI 选将池（演武除外）；
 *   · 专属 AI（SGS.YunWaiJingAI + AI.playYunwaijing）：出牌阶段 = 3 回合前瞻的
 *     规划器（技能引擎 ↔ 用牌 交替），详见下方「专属 AI」段注释；
 *   · 镜转：可弃的牌不足 Y 张时弃光全部牌，但不算「皆如此做」→ 不获得技能；
 *   · 相生：只有手里有红色或黑色手牌才能发动；红 → 上限+1、净空改火焰，黑 → 上限-1、净空改雷电
 *     （后一次覆盖前一次，整局保留；皆空不复位）；上限降低后体力超出则压到新上限；「调整体力」走 Game.adjustHp 体力变化事件；
 *   · 净空：没有手牌不能发动；X=1（0 点伤害）时不选目标、直接摸 X 张牌；
 *   · 浮生：「一名角色」含自己，选目标时自动排除已拥有浮生者，全都有则直接跳过；
 *     延时锦囊（乐不思蜀 / 兵粮寸断 / 闪电）置入判定区也算「成为锦囊牌的目标」。
 *
 * 语音素材命名（后补自动生效）：HUAN-YunWaiJing_JingZhuan0.webm / XiangSheng0 /
 *   JieKong0 / JingKong0 / FuSheng0.webm（另阵亡 ZhenWang）。
 */
(function (global) {
  const SGS = global.SGS;
  if (!SGS) return;
  SGS.Characters = SGS.Characters || {};

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /** 牌的颜色：'red' / 'black' / ''（以 card.color 为准，缺省按花色推断） */
  function colorOf(card) {
    if (!card) return '';
    if (card.color) return card.color;
    const s = card.suit;
    if (s === '\u2665' || s === '\u2666') return 'red';
    return s ? 'black' : '';
  }

  function isAlive(p) {
    return !!(p && !p.dead && !(typeof p.isDead === 'function' && p.isDead()));
  }

  /** 【净空】当前伤害属性：'normal'（默认）/ 'fire'（相生·红）/ 'thunder'（相生·黑） */
  const ELEMENT_NAME = { normal: '', fire: '火焰', thunder: '雷电' };
  function jingkongElement(player) {
    const t = player && player.jingkongDmgType;
    return (t === 'fire' || t === 'thunder') ? t : 'normal';
  }

  /* ── 皆空：体力上限变为 3 → 视为未发动武将牌上的技能 ───────────────── */

  /**
   * 把云外镜「武将牌上的技能」的已发动状态全部复位：
   *   · 镜转：本阶段限一次 + 发动次数 Y 归零（下次发动按 Y = 1 重新计）；
   *   · 相生：本回合限一次；
   *   · 净空：限定技（usedSkillActions['净空']）。
   * 已获得的【净空】/【浮生】技能本身保留（只清「已发动」，不失去技能）。
   */
  function resetGeneralSkills(game, player) {
    player.jingzhuanUsed = false;
    player.jingzhuanCount = 0;
    player.xiangshengUsed = false;
    if (player.usedSkillActions && player.usedSkillActions['净空']) {
      player.usedSkillActions['净空'] = false;
    }
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '皆空');
    log('【皆空】：' + player.name + ' 的体力上限变为 3，视为未发动武将牌上的技能。', 'sys');
  }

  /* ── 相生：每回合限一次，体力变化后重铸一色手牌并改体力上限 ────────── */

  async function runXiangSheng(game, player) {
    if (!player || player.dead || game.over || game.aborted) return;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('相生')) return;
    if (player.xiangshengUsed) return;
    const hand = (player.hand || []).slice();
    const reds = hand.filter((c) => colorOf(c) === 'red');
    const blacks = hand.filter((c) => colorOf(c) === 'black');
    // 相生有牌才能发动（手里没有红/黑手牌 → 直接不询问）
    if (!reds.length && !blacks.length) return;

    let pick = null;
    if (SGS.isDecider(player)) {
      const choices = [];
      if (reds.length) {
        choices.push({
          label: '红色（' + reds.length + '张）：上限+1 · 净空→火焰',
          value: 'red'
        });
      }
      if (blacks.length) {
        choices.push({
          label: '黑色（' + blacks.length + '张）：上限-1 · 净空→雷电',
          value: 'black'
        });
      }
      pick = await game.askChoice(player, {
        name: '相生',
        desc: '【相生】：你的体力变化后，可以重铸所有红色或黑色手牌，令你的体力上限+1/-1，并将【净空】改为火焰/雷电伤害。',
        choices: choices,
        cancelLabel: '不发动'
      });
    } else {
      // 专属 AI：红 / 黑 / 不发动 三选一，按 3 回合前瞻规划器的分数挑（SGS.YunWaiJingAI）
      pick = YWJ_AI.xiangShengPick(game, player);
      await SGS.sleep(60);
    }
    if (pick !== 'red' && pick !== 'black') return;
    const batch = pick === 'red' ? reds : blacks;
    if (!batch.length) return;

    player.xiangshengUsed = true;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '相生');
    const newElement = pick === 'red' ? 'fire' : 'thunder';
    player.jingkongDmgType = newElement;
    log('【相生】：' + player.name + ' 重铸所有' + (pick === 'red' ? '红色' : '黑色') +
      '手牌（' + batch.length + ' 张），令体力上限' + (pick === 'red' ? '+1' : '-1') +
      '，将【净空】改为' + ELEMENT_NAME[newElement] + '伤害。', 'sys');

    // 重铸这一色所有手牌（2027-01-01 改：多张牌一次性全部置入弃牌堆、
    // 一次性摸等量的牌，不再逐张「弃一张摸一张」）。
    // 重铸不是「弃置」（不触发【法箓】）；先全部移出再统一摸牌，
    // 所以新摸到的牌不在 batch 里，也不会被重铸。
    const toReforge = [];
    for (const c of batch) {
      if (!c || (player.hand || []).indexOf(c) < 0) continue;
      await game.presentCard(c, player, { dest: 'showcase', note: '相生重铸' });
      toReforge.push(c);
    }
    const done = [];
    for (const c of toReforge) {
      if (!c || (player.hand || []).indexOf(c) < 0) continue;
      const removed = player.removeCard(c.id);
      const real = removed || c;
      game.deck.discard(real);
      done.push(real);
    }
    if (done.length > 0) {
      if (game.over || game.aborted) return;
      if (typeof game.settleHandBelowX === 'function') await game.settleHandBelowX();
      const got = await game.drawCards(player, done.length);
      log(player.name + ' 重铸 ' + done.length + ' 张牌（一次性置入弃牌堆），摸了 ' +
        got.length + ' 张牌。', 'sys');
      if (game.over || game.aborted || player.dead) return;
    }

    // 令你的体力上限 +1 / -1
    const beforeMax = player.maxHp;
    if (pick === 'red') player.maxHp = (player.maxHp || 0) + 1;
    else player.maxHp = Math.max(0, (player.maxHp || 0) - 1);
    // 上限降低后体力超出 → 压到新上限（与【勤学】/【昭讨】同口径，不额外触发体力变化）
    if (player.hp > player.maxHp) player.hp = player.maxHp;
    log(player.name + ' 的体力上限由 ' + beforeMax + ' 变为 ' + player.maxHp +
      '（当前体力 ' + Math.max(0, player.hp) + '/' + player.maxHp + '）。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(200);

    // 皆空：当你的体力上限变为 3 时，视为未发动武将牌上的技能
    // （相生每次只 ±1，变成 3 说明确实是从 2 / 4 变到 3）
    if (!game.over && !game.aborted && !player.dead && player.maxHp === 3) {
      resetGeneralSkills(game, player);
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    }
  }

  /* ── 浮生：当你成为锦囊牌的目标时，摸一张牌或回复 1 点体力 ─────────── */

  async function triggerFuSheng(game, player, user, card, info) {
    if (!player || player.dead || !game || game.over || game.aborted) return;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('浮生')) return;
    const cardName = (info && info.cardName) || (card && card.name) || '锦囊牌';
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '浮生');

    const canHeal = (player.hp || 0) < (player.maxHp || 0);
    let pick = 'draw';
    if (canHeal) {
      if (SGS.isDecider(player)) {
        pick = await game.askChoice(player, {
          name: '浮生',
          desc: '【浮生】：你成为【' + cardName + '】的目标，请选择一项。',
          choices: [
            { label: '摸一张牌', value: 'draw' },
            { label: '回复 1 点体力', value: 'heal' }
          ]
        });
        if (pick !== 'heal') pick = 'draw';
      } else {
        // 专属 AI：比较「回复 1 点（体力变化→相生待定）」与「摸 1 张」的规划分数；
        // 传入 user / card / info，让 AI 认得出是哪种锦囊（伤害型要先估命中与后果）
        pick = YWJ_AI.fuShengPick(game, player, { user: user, card: card, info: info });
        await SGS.sleep(60);
      }
    }

    if (pick === 'heal' && canHeal && !game.over && !game.aborted && !player.dead) {
      const got = await game.healPlayer(player, 1);
      if (got > 0) {
        log('【浮生】：' + player.name + ' 回复 ' + got + ' 点体力，至 ' +
          player.hp + '/' + player.maxHp + '。', 'heal');
      } else if (!game.over && !game.aborted && !player.dead) {
        await game.drawCards(player, 1);
        log('【浮生】：' + player.name + ' 摸一张牌。', 'sys');
      }
    } else if (!game.over && !game.aborted && !player.dead) {
      await game.drawCards(player, 1);
      log('【浮生】：' + player.name + ' 成为【' + cardName + '】的目标，摸一张牌。', 'sys');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    if (typeof game.waitHandBelowXSettled === 'function') await game.waitHandBelowXSettled();
  }

  /* ── 镜转：出牌阶段限一次 ────────────────────────────────────────── */

  async function runJingZhuan(game, player) {
    if (!player || player.dead || game.over || game.aborted) return false;
    if (player.jingzhuanUsed) return false;

    // X = 已损失体力值且至少为 1（发动时算一次，摸牌与调整体力共用）
    const lost = Math.max(0, (player.maxHp || 0) - (player.hp || 0));
    const X = Math.max(1, lost);
    // Y = 此次发动是第几次（含本次）
    const Y = (player.jingzhuanCount || 0) + 1;

    // ★ 先记账：本次调整体力时若触发【相生】把上限变成 3，【皆空】会把
    //   这些状态清零（视为未发动）；局部变量 Y 仍按本次的发动序号计算。
    player.jingzhuanUsed = true;
    player.jingzhuanCount = Y;

    log(player.name + ' 发动【镜转】（第 ' + Y + ' 次）：摸 ' + X + ' 张牌，将体力调整至 ' +
      X + '，然后弃置 ' + Y + ' 张牌。', 'sys');

    // ① 摸 X 张牌
    await game.drawCards(player, X);
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);

    // ② 将体力调整至 X（走体力变化事件，可触发【相生】）
    if (!game.over && !game.aborted && !player.dead) {
      if (typeof game.adjustHp === 'function') {
        await game.adjustHp(player, X, { reason: '镜转' });
      } else if (player.hp !== X) {
        player.hp = Math.max(0, Math.min(player.maxHp, X));
      }
    }
    if (game.over || game.aborted || player.dead) return true;

    // ③ 弃置 Y 张牌（手牌 + 装备区，不含判定区）
    const entries = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
      ? SGS.Zones.disposable(player) : [];
    const need = Math.min(Y, entries.length);    // 不足 Y 张时只能弃光
    const picked = [];
    if (need > 0) {
      let ids = null;
      if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
        const hint = '【镜转】：请点选 ' + need + ' 张牌弃置（手牌或装备牌）' +
          (entries.length < Y ? '；可弃的牌不足 ' + Y + ' 张，只能全部弃置' : '') + '。';
        ids = await game.ui.waitPick(player, game, {
          need: need, minPick: need, maxPick: need,
          allowEquip: true,
          confirmLabel: '弃置',
          hint: hint
        });
      } else if (game.ai && typeof game.ai.pickDiscards === 'function') {
        ids = game.ai.pickDiscards(player, need);
      }
      if (!ids) ids = [];
      if (!Array.isArray(ids)) ids = [ids];
      ids.forEach((id) => {
        const e = entries.find((en) => String(en.id) === String(id));
        if (e && picked.indexOf(e) < 0) picked.push(e);
      });
      // 强制弃满（选牌界面异常返回不足时兜底补齐）
      for (const e of entries) {
        if (picked.length >= need) break;
        if (picked.indexOf(e) < 0) picked.push(e);
      }
    }
    const cards = picked.map((e) => e.card);
    if (cards.length) {
      await game.presentCards(cards, player, {
        dest: 'showcase', note: '镜转弃置',
        from: player.isHuman ? undefined : 'hero'
      });
      for (const c of cards) await game.discardConsumed(player, c, { discard: true });
      log(player.name + ' 弃置 ' + cards.length + ' 张牌（' +
        cards.map((c) => c.name).join('、') + '）。', 'sys');
    } else {
      log(player.name + ' 没有牌可弃置。', 'sys');
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);

    // ④「若皆如此做」（弃满了 Y 张）才按 Y 的奇偶获得技能
    const allDone = cards.length >= Y;
    if (!allDone) {
      log('【镜转】：可弃置的牌不足 ' + Y + ' 张，不获得【净空】/【浮生】。', 'sys');
    } else if (Y % 2 === 1) {
      // 奇数：你可以获得「净空」（已有净空则直接跳过，不询问）
      if (typeof player.hasSkill !== 'function' || !player.hasSkill('净空')) {
        let yes = false;
        if (SGS.isDecider(player)) {
          yes = await game.askOptional(player, {
            name: '镜转', context: 'jingzhuan-gain-jingkong',
            desc: '【镜转】（第 ' + Y + ' 次发动，奇数）：是否获得【净空】（限定技）？',
            yes: '获得【净空】', no: '不获得'
          });
        } else {
          yes = true;   // AI 简单口径：能拿就拿
        }
        if (yes && !game.over && !game.aborted && !player.dead) {
          if (typeof player.acquireSkill === 'function') player.acquireSkill('净空');
          log(player.name + ' 因【镜转】获得【净空】。', 'sys');
          if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
        }
      }
    } else {
      // 偶数：你可以令一名角色获得「浮生」——候选自动排除已有浮生者，
      // 所有存活角色都有则直接跳过、不询问。
      const cands = (game.players || []).filter((p) => isAlive(p) &&
        !(typeof p.hasSkill === 'function' && p.hasSkill('浮生')));
      if (cands.length) {
        let target = null;
        if (SGS.isDecider(player)) {
          const probe = { name: '镜转', type: 'skill', id: SGS.uid('jingzhuan') };
          target = await game.selectTarget(player, probe, cands, {
            hint: '【镜转】（第 ' + Y + ' 次发动，偶数）：请选择一名角色，令其获得【浮生】。',
            cancelLabel: '不赋予'
          });
        } else {
          // 专属 AI：自己缺→自己；否则→队友里手牌最少的；敌人不送（送浮生=对面被锦囊指定就摸牌/回血）
          target = YWJ_AI.fuShengTarget(game, player);
          await SGS.sleep(60);
        }
        if (target && isAlive(target) && !game.over && !game.aborted) {
          let ok = false;
          if (typeof target.acquireSkill === 'function') ok = target.acquireSkill('浮生');
          if (ok) {
            log(player.name + ' 因【镜转】令 ' + target.name + ' 获得【浮生】。', 'sys');
            if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
          }
        }
      }
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 净空：限定技，出牌阶段 ──────────────────────────────────────── */

  async function runJingKong(game, player) {
    if (!player || player.dead || game.over || game.aborted) return false;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('净空')) return false;
    if (player.usedSkillActions && player.usedSkillActions['净空']) return false;
    const hand = (player.hand || []).slice();
    // 净空：没有手牌不能发动
    if (!hand.length) return false;

    // X = 已损失体力值且至少为 1（发动时算一次）
    const X = Math.max(1, (player.maxHp || 0) - (player.hp || 0));
    const dmg = X - 1;
    // 伤害属性：默认普通；【相生】后改为火焰（红）/ 雷电（黑）
    const element = jingkongElement(player);
    const elementName = ELEMENT_NAME[element];

    // 目标：只有 X-1 > 0 才需要选目标（X=1 → 0 点伤害：不选目标、不结算）
    let target = null;
    if (dmg > 0) {
      const cands = (game.players || []).filter(isAlive);
      if (!cands.length) return false;
      if (SGS.isDecider(player)) {
        const probe = { name: '净空', type: 'skill', id: SGS.uid('jingkong') };
        target = await game.selectTarget(player, probe, cands, {
          hint: '【净空】：请选择一名角色，对其造成 ' + dmg + ' 点' + elementName +
            '伤害；然后你摸 ' + X + ' 张牌。',
          cancelLabel: '取消'
        });
      } else {
        // 专属 AI：计划要打自己（2 血死区破局等）就打自己；否则按「能打死 →
        // 雷电·连环 → 体力+护甲最低」挑敌方（见 SGS.YunWaiJingAI.jingKongTarget）
        target = YWJ_AI.jingKongTarget(game, player);
        await SGS.sleep(60);
      }
      if (!target) return false;   // 取消选目标：不发动、不消耗限定技
    }

    // 已确定发动：先记限定技已用（皆空可以把它复位）
    if (!player.usedSkillActions) player.usedSkillActions = {};
    player.usedSkillActions['净空'] = true;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '净空');
    log('【净空】：' + player.name + ' 弃置所有手牌（' + hand.length + ' 张），' +
      (dmg > 0 && target ? '对 ' + target.name + ' 造成 ' + dmg + ' 点' + elementName + '伤害，' : '') +
      '然后摸 ' + X + ' 张牌。', 'sys');

    // ① 弃置所有手牌（走「弃置」，法箓 / 伤逝等照常结算）
    await game.presentCards(hand, player, {
      dest: 'showcase', note: '净空弃置',
      from: player.isHuman ? undefined : 'hero'
    });
    let discarded = 0;
    for (const c of hand) {
      if ((player.hand || []).indexOf(c) >= 0) {
        await game.discardConsumed(player, c, { discard: true });
        discarded++;
      }
    }
    log(player.name + ' 弃置了 ' + discarded + ' 张手牌。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);

    // ② 对一名角色造成 X-1 点伤害（属性由【相生】决定：普通 / 火焰 / 雷电）
    if (dmg > 0 && target && isAlive(target) && !game.over && !game.aborted) {
      await game.damage(target, player, dmg, element, { reason: '净空' });
    }

    // ③ 然后摸 X 张牌
    if (!game.over && !game.aborted && !player.dead) {
      const got = await game.drawCards(player, X);
      log(player.name + ' 摸了 ' + got.length + ' 张牌。', 'sys');
    }
    if (typeof game.waitHandBelowXSettled === 'function') await game.waitHandBelowXSettled();
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /* ── 派生技能（☆ 选将卡可见、局内未获得前隐藏）──────────────────── */

  const fragments = {
    '净空': {
      name: '净空',
      titles: '☆净空',
      desc: '☆净空（限定技）：出牌阶段，你可以弃置所有手牌，对一名角色造成' +
        'X-1点伤害（X为你已损失的体力值且至少为1），然后摸X张牌。',
      actions: [{
        name: '净空',
        scenes: ['play'],
        once: false,       // 限定技由 usedSkillActions['净空'] 记账（皆空可复位）
        announce: false,   // 选完目标（或确认发动）后由 run 自己播一次
        usable(player, scene, game) {
          if (!player || player.dead) return false;
          if (typeof player.hasSkill === 'function' && !player.hasSkill('净空')) return false;
          if (player.usedSkillActions && player.usedSkillActions['净空']) return false;
          if (!(player.hand || []).length) return false;   // 没有手牌不能发动
          return true;
        },
        aiChoice(game, player, scene) {
          // ★ 专属 AI：规划器（SGS.YunWaiJingAI.nextAction）计划的第一步是【净空】才发动
          const act = YWJ_AI.nextAction(game, player);
          return (act && act.name === '净空') ? '净空' : null;
        },
        // ★（AI）用牌保留线也要挂在【净空】上：镜转用掉之后「镜转」action 不再
        //   可用，只挂镜转的话 handFloor 会拿不到 → useCards 把牌用光 → 空手
        //   发动不了净空（净空要先弃光手牌，必须至少留 1 张）。
        aiHandFloor(game, player) {
          return YWJ_AI.handFloor(game, player);
        },
        async run(game, player) {
          return await runJingKong(game, player);
        }
      }]
    },
    '浮生': {
      name: '浮生',
      titles: '☆浮生',
      desc: '☆浮生（锁定技）：当你成为锦囊牌的目标时，你摸一张牌或回复1点体力。',
      /**
       * ★「成为锦囊牌的目标时」（含普通锦囊与延时锦囊）。
       *   可由任意角色获得：Player.acquireSkill 找不到自己角色的 fragment 时会
       *   到全部角色里找同名 fragment（浮生定义在这里）。
       */
      async onBecomeTrickTarget(player, game, user, card, info) {
        await triggerFuSheng(game, player, user, card, info);
      }
    }
  };

  /* ══════════════════════════════════════════════════════════════════
   * 专属 AI（SGS.YunWaiJingAI）—— 出牌阶段的「前瞻规划器」
   *
   * 为什么不是几条 if/else：云外镜的出牌阶段是一台互相咬合的引擎，
   *   净空（弃光手牌 · 伤害 = 已损体力-1 · 摸 X）
   *     ← 相生（体力变化后 · 上限 ±1 · 上限变 3 → 皆空重置一切）
   *       ← 镜转（把体力调到缺失值 X · 弃第 Y 张 · 奇数次给净空 / 偶数次给浮生）
   * 先镜转还是先净空、相生选红还是黑、要不要吃桃把血从 1 调到 2（4/2 是死区：
   * 镜转调不动体力 → 相生不触发）、2 血没有护甲时要不要净空打自己破局……
   * 单点规则推不出正确的顺序，所以做成「抽象状态 + 3 回合前瞻」的规划器：
   *
   *   · 抽象状态只留引擎要用的量：
   *       M 体力上限 / h 体力 / a 护甲 / C 镜转已发动次数（下次 Y = C+1）/
   *       zt 本阶段已镜转 / xs 本回合已相生 / jk 净空已用 /
   *       ownJK 有净空 / ownFS 有浮生 / n 手牌数 / tao 桃数 / hg 火攻数 /
   *       eq 装备区牌数 / giftLeft 还没浮生的其他存活角色数 /
   *       canR·canB 手牌里有没有红·黑（只用于相生合法性）/
   *       pend 本回合体力刚变化过、相生还没定（相生「三选一」的待定态）。
   *   · 回合内动作：镜转 J / 净空打敌方 KE / 净空打自己 KS / 相生 XB·XR·X0 /
   *     吃桃 T / 火攻自己 F / 结束回合 end。
   *   · 回合切换：弃牌到体力上限 → 下回合摸 2 张 → zt、xs 复位（和引擎一致）。
   *   · 评分：伤害 × 10 + 送出的浮生 × 4，每往后一回合折现 γ = 0.85（同样的
   *     伤害越早打越好）；回合末按 体力·护甲·手牌·装备 计价，死区
   *     （M = 2h，镜转调不动体力）重罚。
   *
   * 每个决策点都重算一次（1~3ms），取计划的第一步：
   *   · 镜转 / 净空 的 aiChoice：计划首步是 J / KE·KS 才发动；
   *   · 浮生：比较「回复 1 点（进相生待定，按三选一展开）」与「摸 1 张」；
   *   · 相生：红 / 黑 / 不发动 三选一，挑评分最高的；
   *   · 净空目标：计划要打自己就打自己，否则按「能打死 → 雷电·连环 →
   *     体力+护甲最低」挑敌方；
   *   · 镜转给的浮生：自己缺就自己，其次队友，敌人一律不送。
   * AI 的执行端在 js/ai.js：AI.playYunwaijing（用牌 ↔ 技能引擎 交替）、
   * useYunwaijing（按 nextAction 连续执行技能动作）、useCards 里经
   * skill.aiSkipTao 跳过自动吃桃（桃的时机归规划器管）。
   *
   * ★ 口径：计划里「摸到牌就当两色都有」（乐观假设），真实手牌的红黑只做
   *   合法性兜底 —— 要的那色手里没有，就在能用的选项里重挑（另一色 / 不发动）。
   * ★ 口径：回合外的决策（敌方回合里体力被打掉、被桃园回血等）只用来定
   *   相生/浮生；不是自己的出牌阶段时 zt 按「未镜转」算（下个出牌阶段会重置）。
   * ══════════════════════════════════════════════════════════════════ */
  const YWJ_AI = (function () {
    /* 评分权重：伤害 / 浮生 / 体力 / 护甲 / 手牌 / 装备 */
    const W = { dmg: 10, gift: 4, hp: 2.4, armor: 1.6, hand: 0.6, eq: 1.2 };
    const GAMMA = 0.85;   // 每往后一回合折现一次
    const TURNS = 3;      // 前瞻：本回合 + 之后两回合

    function has(p, name) {
      return !!(p && typeof p.hasSkill === 'function' && p.hasSkill(name));
    }

    function clone(s) {
      return {
        M: s.M, h: s.h, a: s.a, C: s.C, zt: s.zt, xs: s.xs, jk: s.jk,
        ownJK: s.ownJK, ownFS: s.ownFS, n: s.n, tao: s.tao, hg: s.hg, eq: s.eq,
        giftLeft: s.giftLeft, canR: s.canR, canB: s.canB, pend: s.pend,
        fv: s.fv, cap1: s.cap1, jkType: s.jkType
      };
    }

    function stateKey(s) {
      return [s.M, s.h, s.a, s.C, s.zt ? 1 : 0, s.xs ? 1 : 0, s.jk ? 1 : 0,
        s.ownJK ? 1 : 0, s.ownFS ? 1 : 0, Math.min(s.n, 20), Math.min(s.tao, 3),
        Math.min(s.hg, 2), Math.min(s.eq, 4), Math.min(s.giftLeft, 4),
        s.pend ? 1 : 0, s.canR ? 1 : 0, s.canB ? 1 : 0,
        s.fv || 0, s.cap1 ? 1 : 0, s.jkType || 'n'].join(',');
    }

    /** 自己挨火焰伤害时的装备修正（与 Game.damage 的 ② 段同口径）：
     *  【藤甲】火焰 +1 → fv；【白银狮子】把大于 1 点的伤害压到 1 → cap1。
     *  火攻自己、火焰【净空】打自己都要过这一层（否则藤甲会把自己烧死）。 */
    function selfFireMod(player) {
      let fv = 0, cap1 = false;
      const E = SGS.Equipment;
      if (E && typeof E.fireDamageBonus === 'function') fv = Math.max(0, Number(E.fireDamageBonus(player)) || 0);
      if (E && typeof E.damageCap === 'function') cap1 = Number(E.damageCap(player)) <= 1;
      return { fv, cap1 };
    }

    /** 从真实 player / game 读出抽象状态 */
    function readState(game, player) {
      const hand = (player && player.hand) || [];
      let red = 0, black = 0, tao = 0, hg = 0;
      for (const c of hand) {
        const col = colorOf(c);
        if (col === 'red') red++;
        else if (col === 'black') black++;
        if (c && c.type === 'tao') tao++;
        if (c && c.type === 'huogong') hg++;
      }
      let eq = 0;
      if (SGS.Zones && typeof SGS.Zones.disposable === 'function') {
        eq = Math.max(0, SGS.Zones.disposable(player).length - hand.length);
      }
      let giftLeft = 0;
      const ps = (game && game.players) || [];
      for (const p of ps) {
        if (!p || p === player || !isAlive(p)) continue;
        if (has(p, '浮生')) continue;
        giftLeft++;
      }
      const inPlay = !!(game && game.phase === 'play' && game.actor === player);
      const fm = selfFireMod(player);
      return {
        M: player.maxHp || 0,
        h: player.hp || 0,
        a: Math.max(0, player.armor || 0),
        C: player.jingzhuanCount || 0,
        // 不是自己的出牌阶段：jt 是上一阶段留下的旧值，下个出牌阶段会重置
        zt: inPlay ? !!player.jingzhuanUsed : false,
        xs: !!player.xiangshengUsed,
        jk: !!(player.usedSkillActions && player.usedSkillActions['净空']),
        ownJK: has(player, '净空'),
        ownFS: has(player, '浮生'),
        n: hand.length,
        tao, hg, eq, giftLeft,
        canR: red > 0, canB: black > 0,
        pend: false,
        fv: fm.fv, cap1: fm.cap1,
        jkType: player.jingkongDmgType || 'normal'
      };
    }

    /**
     * 相生（体力变化后三选一里的红 / 黑两支）：重铸一色手牌 → 上限 ±1 →
     * 上限降到 3 时【皆空】把镜转限次、Y、相生、净空全部复位。
     * 上限降低后体力超出 → 压到新上限（与引擎同口径，不额外触发体力变化）。
     */
    function xiangShengStep(s, col) {
      if (!s || !s.pend || s.xs || s.n < 1) return null;
      const M2 = s.M + (col === 'R' ? 1 : -1);
      if (M2 < 1) return null;
      const t = clone(s);
      t.M = M2;
      t.xs = true;
      t.pend = false;
      if (t.h > t.M) t.h = t.M;
      if (t.M === 3) {
        // 皆空：视为未发动武将牌上的技能
        t.C = 0;
        t.zt = false;
        t.xs = false;
        t.pend = false;
        if (t.ownJK) t.jk = false;
      }
      return t;
    }

    /** 当前抽象状态下的全部后继动作 */
    function nextStates(s) {
      const out = [];
      // 相生：本回合体力刚变化过（pend）才能选红 / 黑 / 不发动
      if (s.pend && !s.xs) {
        if (s.n >= 1) {
          if (s.canB) { const t = xiangShengStep(s, 'B'); if (t) out.push({ st: t, tag: 'XB' }); }
          if (s.canR) { const t = xiangShengStep(s, 'R'); if (t) out.push({ st: t, tag: 'XR' }); }
        }
        const t = clone(s);
        t.pend = false;
        out.push({ st: t, tag: 'X0' });
      }
      // 镜转：摸 X → 体力调到 X →（体力变化 → pend）→ 弃 Y 张 → 奇数给净空 / 偶数给浮生
      if (!s.zt) {
        const X = Math.max(1, s.M - s.h);
        const Y = s.C + 1;
        const t = clone(s);
        t.n += X; t.zt = true; t.C = Y;
        t.canR = true; t.canB = true;      // 摸了 X≥1 张：两色按「都可能」乐观估计
        const h0 = t.h;
        if (X !== h0) t.h = Math.min(X, t.M);
        t.pend = (t.h !== h0) && !t.xs && t.n >= 1;
        const allDone = (t.n + t.eq) >= Y; // 可弃的牌够不够 Y 张（不够 → 弃光也不给技能）
        const fromHand = Math.min(Y, t.n);
        t.n -= fromHand;
        if (Y > fromHand) t.eq = Math.max(0, t.eq - (Y - fromHand));
        let giftGain = 0;
        if (allDone) {
          if (Y % 2 === 1) {
            if (!t.ownJK) { t.ownJK = true; t.jk = false; }      // 获得净空（可用）
          } else if (!t.ownFS) { t.ownFS = true; giftGain = 1; }  // 自己没浮生 → 给自己
          else if (t.giftLeft > 0) { t.giftLeft--; giftGain = 1; } // 否则送队友
        }
        out.push({ st: t, tag: 'J', giftGain: giftGain });
      }
      // 净空：先弃光手牌 → 造成 X-1 伤害 → 摸 X 张
      if (s.ownJK && !s.jk && s.n >= 1) {
        const X = Math.max(1, s.M - s.h);
        const d = X - 1;
        if (d > 0) {
          // 打敌方：伤害计入评分
          let t = clone(s);
          t.jk = true; t.n = X; t.pend = false; t.canR = true; t.canB = true;
          out.push({ st: t, tag: 'KE', dmgGain: d });
          // 打自己：护甲先吃；★ 伤害时手牌已经弃光 → 相生不触发（无 pend）
          //   火焰净空 + 自己的【藤甲】→ 伤害 +fv；【白银狮子】把 >1 压到 1
          //   （与 Game.damage ② 段同口径）
          let sd = d;
          if ((s.jkType === 'fire') && (s.fv || 0) > 0) sd += s.fv;
          if (s.cap1 && sd > 1) sd = 1;
          t = clone(s);
          t.jk = true;
          const ab = Math.min(t.a, sd);
          t.a -= ab;
          const rem = sd - ab;
          if (rem < t.h) {   // 会把自己打进濒死的分支不参与规划（手牌弃光，救不回来）
            if (rem > 0) t.h -= rem;
            t.n = X; t.pend = false; t.canR = true; t.canB = true;
            out.push({ st: t, tag: 'KS' });
          }
        }
      }
      // 吃桃：回 1 点体力（体力变化 → pend）
      if (s.tao >= 1 && s.h < s.M && s.n >= 1) {
        const t = clone(s);
        t.n -= 1; t.tao -= 1; t.h = Math.min(t.M, t.h + 1);
        t.pend = !t.xs && t.n >= 1;
        out.push({ st: t, tag: 'T' });
      }
      // 火攻自己：1 点火焰伤害（护甲先吃），弃 1 张同花色手牌
      //   ★ 实际伤害要过装备修正：【藤甲】火焰 +1、【白银狮子】封顶 1
      //     （fe 是真实点数 —— 旧版按 1 点算，穿藤甲时自己把自己烧死过）
      if (s.hg >= 1 && s.n >= 2) {
        let fe = 1 + (s.fv || 0);
        if (s.cap1 && fe > 1) fe = 1;
        const t = clone(s);
        t.n -= 2; t.hg -= 1;
        const ab = Math.min(t.a, fe);
        t.a -= ab;
        const rem = fe - ab;
        if (rem <= 0) { t.pend = false; out.push({ st: t, tag: 'F' }); }
        else if (rem < t.h) {   // 会把自己打进濒死的分支不要（手牌已经被火攻＋同花色弃牌用掉）
          t.h -= rem;
          t.pend = !t.xs && t.n >= 1;
          out.push({ st: t, tag: 'F' });
        }
      }
      return out;
    }

    /** 回合结束 → 下回合开始（弃牌到体力上限 → 摸 2 张 → 阶段/回合限次复位） */
    function endTurnState(s) {
      const t = clone(s);
      t.n = Math.min(t.n, t.h);
      t.n = Math.min(t.n + 2, 20);
      t.zt = false;
      t.xs = false;
      t.pend = false;
      return t;
    }

    /** 回合末（立刻收手）的静态评分 */
    function endValue(s) {
      let v = W.hp * Math.min(s.h, 5) + W.armor * Math.min(s.a, 3) +
        W.hand * Math.min(s.n, s.h) + W.eq * Math.min(s.eq, 4);
      return v - trapPenalty(s);
    }

    /**
     * ★ 死区 / 残废上限的代价：
     *   死区 M = 2h（4/2、2/1、1/1 型）：镜转 X = M-h = h → 体力调不动 →
     *   相生不触发、净空 d = 0，只剩「吃桃 / 挨打 / 浮生回血」才能脱身；
     *   M < 3 没有皆空；M ≤ 1 更是无解。
     *   ⚠ 这类代价必须**每个回合末**都算（solve 的 end 分支），不是只在终点算：
     *     只在终点算时，「压在 2/1 靠桃爬回 3」的路线中途不挨罚 → 能和
     *     「4/1 稳态」打平，AI 就会去赌那颗桃（实战里把自己压成 2/1 的根源）。
     */
    function trapPenalty(s) {
      let p = 0;
      if (s.M === 2 * s.h) p += 10;
      if (s.M < 3) p += 3;
      if (s.M <= 1) p += 12;
      return p;
    }

    /** 规划：从抽象状态 s 出发（turnsLeft 回合内）能拿到的最高总分与动作序列 */
    function solve(s, turnsLeft, memo) {
      const k = stateKey(s) + '|' + turnsLeft;
      const hit = memo.get(k);
      if (hit) return hit;
      // ★ 同分偏向「现在就动手」而不是 end：死区里「立刻吃桃 → 相生 → 皆空」
      //   和「结束回合、下回合再吃」常常精确同分（3 回合前瞻在终点截断），
      //   旧写法 end 先占位、动作要 strict > 才顶得掉 → 桃在手上却不吃，
      //   白白 2 血 1 甲熬过对面回合（实测局 #39：4/2 有桃 xs=0 却选 end）。
      const EPS_ACT = 1e-6;
      let best;
      if (turnsLeft <= 1) {
        best = { score: endValue(s), path: ['end'] };
      } else {
        const r = solve(endTurnState(s), turnsLeft - 1, memo);
        // ★ 中途回合末的陷阱代价也要扣（见 trapPenalty 注释）
        best = { score: GAMMA * r.score - trapPenalty(s) * 0.85 - EPS_ACT,
          path: ['end'].concat(r.path) };
      }
      for (const nx of nextStates(s)) {
        const r = solve(nx.st, turnsLeft, memo);
        const sc = r.score + W.dmg * (nx.dmgGain || 0) + W.gift * (nx.giftGain || 0);
        if (sc > best.score + 1e-9) best = { score: sc, path: [nx.tag].concat(r.path) };
      }
      memo.set(k, best);
      return best;
    }

    /** 体力变化后（pend）的相生三选一：按引擎真正的决策顺序展开取最高分 */
    function bestXiangScore(s, memo) {
      let v = solve(Object.assign(clone(s), { pend: false }), TURNS, memo).score;
      if (s.n >= 1) {
        if (s.canB) {
          const t = xiangShengStep(s, 'B');
          if (t) v = Math.max(v, solve(t, TURNS, memo).score);
        }
        if (s.canR) {
          const t = xiangShengStep(s, 'R');
          if (t) v = Math.max(v, solve(t, TURNS, memo).score);
        }
      }
      return v;
    }

    /* ── 对外的决策接口 ──────────────────────────────────────────── */

    /**
     * ★（AI）用牌保留线（挂在【镜转】action 的 aiHandFloor 上，AI.useCards 每次
     *   用牌前会问一次）：计划首步是 镜转 / 净空 时，**至少留 1 张手牌别用掉**。
     *   为什么：规划器只有「手牌 ≥ 1」时才愿意走 J —— n = 0 时镜转摸到的 X 张
     *   当场就被弃 Y 张弃光了，净空也变成空手用不出来，模型评下来会选 `end`
     *   （「等下一回合摸 2 张再来」）。而 AI 的出牌阶段是「先用牌 → 再技能」，
     *   useCards 一旦把最后一张也打掉，就变成「打光 → 规划器选 end → 下回合
     *   再打光」的死循环：镜转永远发动不了。
     *   （实测：M3h3 空手 → end；n = 1/2/3 → 一律 J。所以留 1 张就够接上 J。）
     */
    function handFloor(game, player) {
      if (!game || !player || player.dead || game.over || game.aborted) return 0;
      if (!(game.phase === 'play' && game.actor === player)) return 0;
      const s = readState(game, player);
      if (s.n < 1) return 0;
      const first = solve(s, TURNS, new Map()).path[0];
      return (first === 'J' || first === 'KE' || first === 'KS') ? 1 : 0;
    }

    /** 出牌阶段规划：返回此刻该执行的第一步（null = 没有技能动作，交给 useCards 用牌） */
    function nextAction(game, player) {
      if (!game || !player || player.dead || game.over || game.aborted) return null;
      if (!(game.phase === 'play' && game.actor === player)) return null;
      const s = readState(game, player);
      const first = solve(s, TURNS, new Map()).path[0];
      if (first === 'J') return { kind: 'J', name: '镜转' };
      if (first === 'KE' || first === 'KS') {
        return { kind: 'K', name: '净空', side: first === 'KS' ? 'self' : 'enemy' };
      }
      if (first === 'T') {
        const card = (player.hand || []).find((c) => c && c.type === 'tao');
        if (card) return { kind: 'T', name: '桃', card: card };
      }
      if (first === 'F') {
        const card = (player.hand || []).find((c) => c && c.type === 'huogong');
        if (card) return { kind: 'F', name: '火攻', card: card };
      }
      return null;
    }

    /** 相生（runXiangSheng 的 AI 分支）：'red' / 'black' / null（不发动） */
    function xiangShengPick(game, player) {
      if (!game || !player) return null;
      const hand = (player.hand || []).slice();
      const reds = hand.filter((c) => colorOf(c) === 'red').length;
      const blacks = hand.filter((c) => colorOf(c) === 'black').length;
      if (!reds && !blacks) return null;
      const s = readState(game, player);
      if (s.xs || s.n < 1) return null;
      s.pend = true;
      const memo = new Map();
      let bestCol = null;
      let bestVal = solve(Object.assign(clone(s), { pend: false }), TURNS, memo).score;
      // 先算红（安全方向：上限 +1），再算黑：**同分时红赢**（strict >）——
      // 过去黑先算，2/1 靠桃爬回 3 与 4/1 稳态同分时就会走黑
      if (reds > 0) {
        const t = xiangShengStep(s, 'R');
        if (t) {
          const v = solve(t, TURNS, memo).score;
          if (v > bestVal + 1e-6) { bestVal = v; bestCol = 'red'; }
        }
      }
      if (blacks > 0) {
        const t = xiangShengStep(s, 'B');
        if (t) {
          const v = solve(t, TURNS, memo).score;
          if (v > bestVal + 1e-6) { bestVal = v; bestCol = 'black'; }
        }
      }
      return bestCol;
    }

    /* ── 浮生 · 伤害型锦囊：估「这一下打不打得中」与「掉完之后的处境」 ── */

    /** 手里能当【杀】/【闪】回应的牌数（含转化；不算装备区） */
    function respCount(player, kind) {
      const hand = (player && player.hand) || [];
      let n = 0;
      for (const c of hand) {
        if (!c) continue;
        if (kind === 'sha') {
          if ((SGS.Cards.isSha && SGS.Cards.isSha(c.type)) ||
              (typeof player.canUseAsSha === 'function' && player.canUseAsSha(c))) n++;
        } else if (kind === 'shan') {
          if (c.type === 'shan' ||
              (typeof player.canUseAsShan === 'function' && player.canUseAsShan(c))) n++;
        }
      }
      return n;
    }

    /** 进入濒死时己方（自己 + 队友）手里有几张救命牌：自己【桃】/【酒】、队友【桃】 */
    function rescueCount(game, player) {
      let n = 0;
      for (const p of ((game && game.players) || [])) {
        if (!p || !isAlive(p)) continue;
        const ally = p === player ||
          (typeof SGS.aiAlly === 'function' && SGS.aiAlly(game, player, p));
        if (!ally) continue;
        for (const c of (p.hand || [])) {
          if (!c) continue;
          if (c.type === 'tao') n++;
          else if (p === player && c.type === 'jiu') n++;   // 【酒】只能救自己
        }
      }
      return n;
    }

    /**
     * 这张成为目标的锦囊会不会打到云外镜：返回 { p: 0~1 命中概率, dmg: 实掉体力 }。
     * 只算「这一下」：护甲先吃、【藤甲】火焰 +1 / 南蛮万箭无效、【白银狮子】封顶 1。
     *   · 南蛮：手里有【杀】→ 必挡住；万箭：有【闪】→ 必挡住（【八卦阵】再 50%）；
     *   · 决斗：自家【杀】数 ≤ 对方【杀】数 → 判输挨 1；
     *   · 火攻：对方手里有同花色牌的粗估 p = 1 − 0.75^n，藤甲再 +1；
     *   · 借刀：自己有武器（被借刀者）→ 不挨伤害；否则是被杀目标 → 看手里【闪】；
     *   · 其余（乐 / 兵 / 闪电 / 铁索 / 无中…）→ 这一下不打人，p = 0。
     */
    function incomingHit(game, player, ctx) {
      const none = { p: 0, dmg: 0 };
      if (!game || !player || !ctx) return none;
      const card = ctx.card || null;
      const info = ctx.info || {};
      const user = ctx.user || null;
      const type = info.asType || (card && card.type) || null;
      if (!type) return none;
      const E = SGS.Equipment || {};
      const armorPts = Math.max(0, player.armor || 0);
      const fm = selfFireMod(player);              // 藤甲 +1 / 白银狮子封顶
      const realDmg = (base) => {
        let d = base;
        if (d > 0 && fm.cap1) d = Math.min(d, 1);
        return Math.max(0, d - armorPts);          // 护甲先吃
      };
      const aoeBlocked = (reason) =>
        !!E.blocksAOE && E.blocksAOE(player, reason);
      const isSha = (c) => !!(c && SGS.Cards.isSha && SGS.Cards.isSha(c.type));
      switch (type) {
        case 'nanman': {
          if (aoeBlocked('南蛮入侵')) return none;
          if (respCount(player, 'sha') > 0) return none;
          return { p: 1, dmg: realDmg(1) };
        }
        case 'wanjian': {
          if (aoeBlocked('万箭齐发')) return none;
          if (respCount(player, 'shan') > 0) return none;
          const bagua = !!(player.equips && player.equips.armor &&
            player.equips.armor.type === 'baguazhen');
          return { p: bagua ? 0.5 : 1, dmg: realDmg(1) };
        }
        case 'juedou': {
          const mine = respCount(player, 'sha');
          const his = (user && user.hand ? user.hand : []).filter(isSha).length;
          if (mine > his) return none;
          return { p: 1, dmg: realDmg(1) };
        }
        case 'huogong': {
          const n = (user && user.hand ? user.hand : []).length;
          if (!((player.hand || []).length) || n <= 0) return none;
          const reach = 1 - Math.pow(0.75, n);
          return { p: reach, dmg: realDmg(1 + fm.fv) };
        }
        case 'jiedaosharen': {
          if (!!(player.equips && player.equips.weapon)) return none;  // 被借刀的人：丢武器不挨打
          if (respCount(player, 'shan') > 0) return none;
          return { p: 1, dmg: realDmg(1) };
        }
        default:
          return none;
      }
    }

    /** 浮生（triggerFuSheng 的 AI 分支）：'heal' 回复 1 点 / 'draw' 摸 1 张 */
    function fuShengPick(game, player, ctx) {
      if (!game || !player) return 'draw';
      const s = readState(game, player);
      if (s.h >= s.M) return 'draw';
      // ★ 死区（M = 2h：2/1、4/2…）：回复 1 点 = 脱离死区的正解（体力一变化
      //   就掀相生，红→上限+1 / 黑→到 3 触发皆空复位），对面回合前能站回 2-3 血。
      //   模型里「摸 1 张、等出牌阶段再吃桃」与这次回复同价（那颗桃一样能换成
      //   这次回复，差 1 张牌），但看不见「对面回合前先脱离 1-2 血死区」的保命
      //   价值 —— 所以死区里直接选回复。
      if (s.M === 2 * s.h) return 'heal';
      // ★ 伤害型锦囊（南蛮 / 万箭 / 决斗 / 火攻 / 借刀…）：先估「这一下打不打得中」，
      //   再看真掉体力后的处境 —— 会进濒死且己方救不回来、或正好掉进死区（M = 2h）→
      //   这次就回复，把这一下扛掉。命中率不到一半（如【八卦阵】50%）才看模型分。
      const hit = incomingHit(game, player, ctx);
      if (hit.p >= 0.5 && hit.dmg > 0) {
        const after = s.h - hit.dmg;                   // 选「摸牌」时挨完这一下剩的血
        if (after <= 0) {
          if (rescueCount(game, player) <= 0) return 'heal';   // 进濒死且救不回来
        } else if (s.M === 2 * after) {
          return 'heal';                             // 正好落进死区（4/3 挨 1 → 4/2，6/4 → 6/3）
        }
      }
      const memo = new Map();
      // 摸一张
      const d = clone(s);
      d.n += 1;
      d.canR = true;
      d.canB = (d.n >= 1);
      const vDraw = solve(d, TURNS, memo).score;
      // 回复 1 点 → 体力变化 → 进相生待定（引擎会马上来问 xiangShengPick）
      const h = clone(s);
      h.h = Math.min(s.M, s.h + 1);
      h.pend = !h.xs && h.n >= 1;
      const vHeal = h.pend ? bestXiangScore(h, memo) : solve(h, TURNS, memo).score;
      return vHeal > vDraw + 1e-6 ? 'heal' : 'draw';
    }

    /** 镜转（第偶数次）给的浮生给谁：自己缺→自己；否则→队友里手牌最少的；敌人不送 */
    function fuShengTarget(game, player) {
      if (!game || !player) return null;
      const cands = (game.players || []).filter((p) => isAlive(p) && !has(p, '浮生'));
      if (!cands.length) return null;
      if (cands.indexOf(player) >= 0) return player;
      const allies = cands.filter((p) => typeof SGS.aiAlly === 'function' &&
        SGS.aiAlly(game, player, p));
      if (!allies.length) return null;
      allies.sort((a, b) => ((a.hand || []).length - (b.hand || []).length) ||
        ((a.hp || 0) - (b.hp || 0)));
      return allies[0];
    }

    /**
     * 净空目标（runJingKong 的 AI 分支）：
     *   · 计划首步是 KS（2 血死区破局等）→ 打自己；
     *   · 否则打敌方：能打死的最优先 → 雷电打连环（传导）→ 体力+护甲最低 →
     *     体力上限最高（威胁最大）。
     */
    function jingKongTarget(game, player) {
      if (!game || !player) return null;
      const s = readState(game, player);
      if (game.phase === 'play' && game.actor === player &&
          solve(s, TURNS, new Map()).path[0] === 'KS') {
        return player;
      }
      const d = Math.max(1, s.M - s.h) - 1;
      const element = jingkongElement(player);
      const foes = (game.players || []).filter((p) => isAlive(p) && p !== player &&
        !(typeof SGS.aiAlly === 'function' && SGS.aiAlly(game, player, p)));
      if (!foes.length) return player;   // 没有敌人：只能打自己（或没得打）
      const effDmg = (p) => d + ((element === 'fire' && has(p, '藤甲')) ? 1 : 0);
      const lethal = (p) => effDmg(p) >= (p.hp || 0) + Math.max(0, p.armor || 0);
      foes.sort((a, b) => {
        const la = lethal(a) ? 1 : 0, lb = lethal(b) ? 1 : 0;
        if (la !== lb) return lb - la;
        const ca = (element === 'thunder' && a.chained) ? 1 : 0;
        const cb = (element === 'thunder' && b.chained) ? 1 : 0;
        if (ca !== cb) return cb - ca;
        const sa = (a.hp || 0) + Math.max(0, a.armor || 0);
        const sb = (b.hp || 0) + Math.max(0, b.armor || 0);
        if (sa !== sb) return sa - sb;
        return (b.maxHp || 0) - (a.maxHp || 0);
      });
      return foes[0];
    }

    return {
      nextAction: nextAction,
      xiangShengPick: xiangShengPick,
      fuShengPick: fuShengPick,
      fuShengTarget: fuShengTarget,
      jingKongTarget: jingKongTarget,
      handFloor: handFloor,
      // 调试用：读状态 / 规划
      readState: readState,
      plan: function (game, player) {
        const s = readState(game, player);
        return solve(s, TURNS, new Map());
      }
    };
  })();
  SGS.YunWaiJingAI = YWJ_AI;

  /* ── 角色数据 ──────────────────────────────────────────────────────── */

  const data = {
    id: 'yunwaijing',
    name: '云外镜',
    displayName: '云外镜',
    introName: '云外镜',
    title: '羽生幻世',
    faction: '幻',
    image: 'YunWaiJing.webp',   // → HUAN-YunWaiJing.webp
    maxHp: 3,
    hp: 2,                      // ★ 初始体力 2 / 体力上限 3
    avatar: '镜',
    gender: 'male'
  };

  const skill = {
    name: '镜转',
    titles: '镜转 · 相生 · 皆空',
    desc: '镜转：出牌阶段限一次，你可以摸X张牌，将体力调整至X（X为你已损失的' +
      '体力值且至少为1），然后弃置Y张牌（Y为此技能发动次数）。若皆如此做，且Y为：' +
      '奇数，你可以获得“净空”；偶数，你可以令一名角色获得“浮生”。｜' +
      '相生：每回合限一次，当你的体力值变化后，你可以重铸所有红色/黑色手牌，' +
      '令你的体力上限+1/-1，并将“净空”改为火焰/雷电伤害。｜' +
      '皆空（锁定技）：游戏开始时，你获得2点护甲。当你的体力上限变为3时，' +
      '你视为未发动武将牌上的技能。｜' +
      fragments['净空'].desc + '｜' + fragments['浮生'].desc,
    active: true,
    fragments: fragments,
    /**
     * ★（AI）吃桃时机归专属规划器管：AI.useCards 的第 1 / 3.2 步「受伤就吃桃」
     *   见到这个钩子就跳过（对云外镜来说吃桃会改体力 = 改【净空】的 X，还会触发
     *   【相生】，是引擎的一部分 —— 什么时候吃由 SGS.YunWaiJingAI 决定，
     *   见 AI.useYunwaijing 的 T 动作）。
     */
    aiSkipTao() { return true; },
    actions: [{
      name: '镜转',
      scenes: ['play'],
      once: false,       // 「出牌阶段限一次」由 player.jingzhuanUsed 管（皆空会复位）
      usable(player) {
        return !!player && !player.dead && !player.jingzhuanUsed;
      },
      aiChoice(game, player, scene) {
        // ★ 专属 AI：规划器（SGS.YunWaiJingAI.nextAction）计划的第一步是【镜转】才发动
        const act = YWJ_AI.nextAction(game, player);
        return (act && act.name === '镜转') ? '镜转' : null;
      },
      /** ★（AI）用牌保留线：计划首步是镜转 / 净空时至少留 1 张手牌（否则打光后规划器选 end，永远接不上） */
      aiHandFloor(game, player) {
        return YWJ_AI.handFloor(game, player);
      },
      async run(game, player) {
        return await runJingZhuan(game, player);
      }
    }],

    /** ★ 皆空（锁定技）：游戏开始时，获得 2 点护甲（同步钩子：开局一次性初始化） */
    onGameStart(player, game) {
      if (!player || player.dead || !game || game.over) return;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('皆空')) return;
      if (typeof game.gainArmor === 'function') game.gainArmor(player, 2);
      log('【皆空】：' + player.name + ' 获得 2 点护甲。', 'sys');
    },

    /** ★ 相生：每回合限一次，当你的体力变化后 */
    async onHpChanged(player, game, delta, reason) {
      await runXiangSheng(game, player, delta, reason);
    }
  };

  data.skill = skill;
  SGS.Characters[data.id] = data;
})(typeof window !== 'undefined' ? window : globalThis);