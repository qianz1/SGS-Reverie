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
 *   皆空（锁定技）：游戏开始时获得 1 点护甲；当体力上限变为 3 时，视为未发动
 *         武将牌上的技能（镜转限次 + 发动次数 Y + 相生限次 + 净空限定技全部复位）。
 *   ☆净空（限定技）：弃置所有手牌，对一名角色造成 X-1 点伤害，然后摸 X 张牌
 *         （伤害属性由【相生】决定：普通 / 火焰 / 雷电）。
 *   ☆浮生（锁定技）：当你成为锦囊牌（含延时锦囊）的目标时，摸一张牌或回复 1 点体力。
 *
 * ★ 用户口径（2026-12-30）：
 *   · 幻是新势力（FACTION_PINYIN 幻 = HUAN），不进入 AI 选将池（演武除外）；
 *   · 暂无云外镜主动技能的专属 AI（aiChoice 返回 null，AI 不主动发动）；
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
      // AI：简单口径 —— 有红牌优先红色（上限+1），否则黑色
      pick = reds.length ? 'red' : 'black';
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

    // 重铸这一色所有手牌：逐张置入弃牌堆并摸一张（重铸不是「弃置」；
    // 重铸过程中新摸到的牌不在 batch 里，不会再被重铸）。
    for (const c of batch) {
      if (!c || (player.hand || []).indexOf(c) < 0) continue;
      await game.presentCard(c, player, { dest: 'showcase', note: '相生重铸' });
      await game.discardConsumed(player, c);
      log(player.name + ' 重铸【' + c.name + '】，摸一张牌。', 'sys');
      await game.drawCards(player, 1);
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
        // AI：受伤就回复，否则摸牌
        pick = 'heal';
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
          // AI 简单口径：自己缺就给自己，否则给队友，再次随机一名候选
          target = cands.indexOf(player) >= 0 ? player
            : (cands.find((p) => typeof SGS.aiAlly === 'function' &&
                SGS.aiAlly(game, player, p)) || cands[0]);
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
        // AI 简单口径（无专属 AI）：挑敌方体力最低者，没有敌人则选第一个人
        const foes = cands.filter((p) => p !== player &&
          !(typeof SGS.aiAlly === 'function' && SGS.aiAlly(game, player, p)));
        foes.sort((a, b) => (a.hp - b.hp) || ((b.maxHp || 0) - (a.maxHp || 0)));
        target = foes[0] || cands[0];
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
          // ★ 暂无云外镜主动技能的专属 AI：AI 不主动发动（沙盒里 AI 拿到云外镜时跳过）
          return null;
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
      '皆空（锁定技）：游戏开始时，你获得1点护甲。当你的体力上限变为3时，' +
      '你视为未发动武将牌上的技能。｜' +
      fragments['净空'].desc + '｜' + fragments['浮生'].desc,
    active: true,
    fragments: fragments,
    actions: [{
      name: '镜转',
      scenes: ['play'],
      once: false,       // 「出牌阶段限一次」由 player.jingzhuanUsed 管（皆空会复位）
      usable(player) {
        return !!player && !player.dead && !player.jingzhuanUsed;
      },
      aiChoice(game, player, scene) {
        // ★ 暂无云外镜主动技能的专属 AI：AI 不主动发动（沙盒里 AI 拿到云外镜时跳过）
        return null;
      },
      async run(game, player) {
        return await runJingZhuan(game, player);
      }
    }],

    /** ★ 皆空（锁定技）：游戏开始时，获得 1 点护甲（同步钩子：开局一次性初始化） */
    onGameStart(player, game) {
      if (!player || player.dead || !game || game.over) return;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('皆空')) return;
      if (typeof game.gainArmor === 'function') game.gainArmor(player, 1);
      log('【皆空】：' + player.name + ' 获得 1 点护甲。', 'sys');
    },

    /** ★ 相生：每回合限一次，当你的体力变化后 */
    async onHpChanged(player, game, delta, reason) {
      await runXiangSheng(game, player, delta, reason);
    }
  };

  data.skill = skill;
  SGS.Characters[data.id] = data;
})(typeof window !== 'undefined' ? window : globalThis);