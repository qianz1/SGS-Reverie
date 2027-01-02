/**
 * characters/zhangsong.js
 * 【蜀】张松 —— 体力 3，男，称号「跻路踌躇」，双技能「强识 / 献图」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   强识
 *     · 出牌阶段开始时（skill.onPlayPhaseStart，Game.phasePlay 在 resetPlayScoped
 *       之后直接调用，签名 (game, player)）：可以观看一名其他角色（须有手牌）的
 *       手牌并展示其中一张牌；本阶段你使用与此牌**类别**（基本 / 锦囊 / 装备）相同
 *       的牌时，可以摸一张牌（用户口径 2027-01-01：按牌的类别，不按牌名）。
 *     · 观看复用 ui.waitPeekHand（与【攻心】同一套面板）；展示走 presentCard
 *       `keepInHand: true`（只是亮出来，牌仍留在目标手里）。
 *     · 本阶段的类别记在 player.qiangshiCategory（null 或 'basic'|'trick'|'equip'），
 *       每次自己的出牌阶段开始先清空；摸牌在 skill.onPlayCard（Game.noteUsedCard
 *       在所有使用入口统一回调，按 current.asType 取类别）。
 *     · 「可以摸一张牌」：每次使用都触发、每次询问是否摸（用户口径 2027-01-01；
 *       真人走 askOptional；AI 默认摸）。
 *     · AI（SGS.ZhangSongAI）：「观看谁 + 展示哪种类别」联合打分（按本阶段真打
 *       得出去的该类牌数 + 敌方情报分），强识=装备时多余装备也放行。
 *
 *   献图
 *     · 其他角色的出牌阶段开始时（Game 的 onOtherPlayPhaseStart 广播钩子，
 *       实现签名 (player, game, actor)）：你可以摸至多两张牌（选择摸 1 或 2 张，
 *       取消 = 不发动；不能摸 0），然后交给该角色等量牌（手牌 + 装备区均可，
 *       用户口径 2027-01-01）。
 *     · 记账：player.xiantuPending = { actorSeat, count }（整局单份，每次该角色
 *       出牌阶段开始会重置，阶段结束由 onOtherPlayPhaseEnd 消费并清空）。
 *     · 此阶段结束时（Game.finishPlayPhase 广播 onOtherPlayPhaseEnd，实现签名
 *       (player, game, actor)）：若该角色本阶段「造成伤害」合计（Game.damage
 *       记录在 player.playPhaseDamageDealt，绝情只是失去体力不算）小于交给其的
 *       牌数 → 张松失去 1 点体力（走 Game.loseHp，原因 '献图'）。
 *     · 交给牌：presentHandBatch（手牌 / 装备区统一离场），装备区牌另走
 *       Game.onEquipmentLost（白银狮子 / 枭姬等照常结算）。
 *     · AI（SGS.ZhangSongAI）：只对队友；按「期望净收益 = 摸牌 + 交牌净用处 −
 *       自己掉血代价 × 掉血概率」决定不发动 / 摸 1 / 摸 2（2027-01-01 改：不再
 *       要求「几乎不掉血」优先，张松自己那 1 点体力按统一量纲计成本、与收益均衡）；
 *       交牌按「对 actor 的用处 − 自己舍不得」挑。
 *
 * 立绘 assets/characters/SHU-ZhangSong.webp；
 * 语音 SHU-ZhangSong_QiangShi0 / _XianTu0 / _ZhenWang（后补，探测失败静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /** —— 角色数据 —— */
  const data = {
    id: 'zhangsong',
    name: '张松',
    displayName: '张松',
    title: '跻路踌躇',
    faction: '蜀',
    image: 'ZhangSong.webp',   // → SHU-ZhangSong.webp
    maxHp: 3,
    avatar: '松',
    gender: 'male'
  };

  const CAT_NAME = { basic: '基本牌', trick: '锦囊牌', equip: '装备牌' };

  function isAlive(p) {
    return !!(p && !p.dead && !(typeof p.isDead === 'function' && p.isDead()));
  }

  const isAlly = (game, me, who) => {
    if (!who) return false;
    if (who === me) return true;
    if (typeof SGS.aiAlly === 'function') return !!SGS.aiAlly(game, me, who);
    return !!(game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(me, who));
  };

  /** 自己的全部牌 = 手牌 + 装备区（【献图】可交手牌与装备） */
  function allOwnCards(player) {
    const hand = (player && Array.isArray(player.hand)) ? player.hand.slice() : [];
    const equips = (SGS.Equipment && typeof SGS.Equipment.allCards === 'function')
      ? (SGS.Equipment.allCards(player) || []) : [];
    return hand.concat(equips);
  }

  /** 把若干张牌（手牌 / 装备区均可）交给 target */
  async function transferCards(game, player, target, cards) {
    const fromEquip = cards.filter((c) => {
      const entry = (SGS.Zones && typeof SGS.Zones.find === 'function')
        ? SGS.Zones.find(player, c.id) : null;
      return !!(entry && entry.zone === 'equip');
    });
    if (typeof game.presentHandBatch === 'function') {
      await game.presentHandBatch(player, target, cards);
    } else {
      for (const card of cards) {
        if (typeof player.removeCard === 'function') player.removeCard(card.id);
        else if (Array.isArray(player.hand)) {
          const i = player.hand.indexOf(card);
          if (i >= 0) player.hand.splice(i, 1);
        }
        if (Array.isArray(target.hand) && target.hand.indexOf(card) < 0) {
          target.hand.push(card);
        }
      }
    }
    if (typeof game.noteHandGained === 'function') game.noteHandGained(target);
    // 装备区的牌交出去了 = 自己失去装备（白银狮子回血 / 枭姬摸牌照常结算）
    for (const card of fromEquip) {
      if (typeof game.onEquipmentLost === 'function') {
        await game.onEquipmentLost(player, card);
      }
    }
  }

  /* ── 强识 AI ─────────────────────────────────────────────── */

  /** AI 选观看目标：优先敌方、手牌最多；没有敌方就选友方 */
  function aiPickQiangshiTarget(game, player, pool) {
    const foes = pool.filter((p) => !isAlly(game, player, p));
    const cand = foes.length ? foes : pool;
    if (!cand.length) return null;
    return cand.slice().sort((a, b) =>
      ((b.hand || []).length - (a.hand || []).length) || ((b.hp || 0) - (a.hp || 0)))[0];
  }

  /** AI 选展示哪张：展示「自己手里该类别牌最多」的那一类里的第一张 */
  function aiPickQiangshiCard(game, player, target) {
    const hand = (target && target.hand) || [];
    if (!hand.length) return null;
    const own = { basic: 0, trick: 0, equip: 0 };
    ((player && player.hand) || []).forEach((c) => {
      const cat = SGS.Cards.categoryOf(c);
      if (cat in own) own[cat]++;
    });
    const score = (c) => own[SGS.Cards.categoryOf(c)] || 0;
    return hand.slice().sort((a, b) => score(b) - score(a))[0] || hand[0];
  }

  /* ── 技能对象 ─────────────────────────────────────────────── */

  const skill = {
    name: '强识',
    titles: '强识 · 献图',
    desc: '强识：出牌阶段开始时，你可以观看一名其他角色的手牌并展示其中一张牌，' +
          '然后你本阶段使用此类别的牌时可摸一张牌。｜' +
          '献图：其他角色出牌阶段开始时，你可以摸至多两张牌，然后交给其等量牌。' +
          '此阶段结束时，若其造成伤害小于你以此法交给其的牌数，你失去1点体力。',

    /* ── 强识：出牌阶段开始时观看并展示 ──────────────────────── */

    async onPlayPhaseStart(game, player) {
      if (!player) return;
      player.qiangshiCategory = null;
      if (!game || game.over || player.dead) return;
      const pool = (game.players || []).filter((p) =>
        p && p !== player && isAlive(p) && (p.hand || []).length > 0);
      if (!pool.length) return;

      let target = null;
      let aiShown = null;
      if (!SGS.isDecider(player)) {
        // 专属 AI：观看谁 + 展示哪种类别联合打分（没有收益时返回 null = 不发动）
        if (SGS.ZhangSongAI && typeof SGS.ZhangSongAI.qiangshiPick === 'function') {
          const pick = SGS.ZhangSongAI.qiangshiPick(game, player, pool);
          if (pick && pick.target) { target = pick.target; aiShown = pick.card || null; }
        } else {
          target = aiPickQiangshiTarget(game, player, pool);
        }
        if (!target) return;
      } else {
        const yes = await game.askOptional(player, {
          name: '强识', context: 'qiangshi',
          desc: '【强识】：是否观看一名其他角色的手牌并展示其中一张牌？' +
            '本阶段你使用与此牌类别相同的牌时，可以摸一张牌。',
          yes: '发动【强识】', no: '不发动'
        });
        if (!yes || game.over || player.dead) return;
        const probe = {
          name: '强识', type: 'skill',
          id: (typeof SGS.uid === 'function') ? SGS.uid('qiangshi') : 'qiangshi'
        };
        target = await game.selectTarget(player, probe, pool, {
          hint: '【强识】：请选择一名其他角色，观看其手牌并展示其中一张。',
          cancelLabel: '取消'
        });
        if (!target || !isAlive(target) || game.over) return;
      }

      const hand = (target.hand || []).slice();
      if (!hand.length) return;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '强识');
      log(player.name + ' 发动【强识】，观看 ' + target.name + ' 的手牌。', 'sys');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(160);

      let shown = null;
      if (!SGS.isDecider(player)) {
        shown = (aiShown && hand.indexOf(aiShown) >= 0) ? aiShown
          : aiPickQiangshiCard(game, player, target);
      } else if (game.ui && typeof game.ui.waitPeekHand === 'function') {
        const id = await game.ui.waitPeekHand(player, game, {
          target: target,
          cards: hand,
          title: '强识 · 查看 ' + target.name + ' 的手牌',
          sub: '点选一张牌公开展示。本阶段你使用与此牌类别相同的牌时，可以摸一张牌。',
          confirmLabel: '展示',
          hint: '【强识】：观看 ' + target.name + ' 的手牌，点选一张牌展示。'
        });
        if (id != null) {
          shown = hand.find((c) => String(c.id) === String(id)) || null;
        }
      }
      if (!shown) {
        log(player.name + ' 没有展示【强识】的牌。', 'sys');
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
        return;
      }
      const cat = SGS.Cards.categoryOf(shown);
      player.qiangshiCategory = cat;
      await game.presentCard(shown, target, {
        dest: 'showcase', note: '强识展示', keepInHand: true,
        from: target.isHuman ? undefined : 'hero'
      });
      log(target.name + ' 展示了手牌中的【' + shown.name + '】（' + (CAT_NAME[cat] || cat) +
        '）。' + player.name + ' 本阶段使用' + (CAT_NAME[cat] || cat) + '时，每次可以摸一张牌。', 'show');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(220);
    },

    /**
     * 强识：本阶段使用与展示牌同类别（基本 / 锦囊 / 装备）的牌时摸一张。
     * 默认自动摸（顶栏「强识自动摸牌」默认勾选）；取消勾选后每次询问是否摸。
     * AI / 托管（isDecider 为 false）自动摸。
     */
    async onPlayCard(game, player, current, previous) {
      const cat = player && player.qiangshiCategory;
      if (!cat || !current) return;
      const asType = current.asType || (current.card && current.card.type) || '';
      if (SGS.Cards.categoryOf(asType) !== cat) return;
      const nm = SGS.Cards.nameOf(asType) || (current.card && current.card.name) || '牌';
      if (SGS.isDecider(player) && !SGS.skillAutoEnabled('强识')) {
        const yes = await game.askOptional(player, {
          name: '强识', context: 'qiangshi',
          desc: '【强识】：你使用的【' + nm + '】与展示牌同为' + (CAT_NAME[cat] || cat) +
            '，是否摸一张牌？',
          yes: '摸一张牌', no: '不摸'
        });
        if (!yes) {
          log(player.name + ' 放弃发动【强识】摸牌。', 'sys');
          return;
        }
      }
      log(player.name + ' 发动【强识】：使用的【' + nm + '】与展示牌同为' +
        (CAT_NAME[cat] || cat) + '，摸一张牌。', 'sys');
      const got = await game.drawCards(player, 1);
      log(player.name + '【强识】摸了 ' + got.length + ' 张牌。', 'sys');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    },

    /** 强识：本阶段结束（类别只在本次出牌阶段有效） */
    onPlayPhaseEnd(game, player) {
      if (player) player.qiangshiCategory = null;
    },

    /* ── 献图：其他角色出牌阶段开始时摸牌并交给其 ─────────────── */

    async onOtherPlayPhaseStart(player, game, actor) {
      if (!game || !player || !actor || player === actor) return;
      if (player.dead || actor.dead || game.over || game.aborted) return;
      player.xiantuPending = null;   // 清掉任何异常残留的旧待结算

      let n = 0;
      if (!SGS.isDecider(player)) {
        if (SGS.ZhangSongAI && typeof SGS.ZhangSongAI.xiantuCount === 'function') {
          // 专属 AI：只对队友、按 actor 的伤害期望决定 0 / 1 / 2
          n = SGS.ZhangSongAI.xiantuCount(game, player, actor) || 0;
          if (!n) return;
        } else {
          // 简单 AI：只给队友，摸 2 张交 2 张
          if (!isAlly(game, player, actor)) return;
          n = 2;
        }
      } else {
        const pick = await game.askChoice(player, {
          name: '献图',
          desc: '【献图】：' + actor.name + ' 的出牌阶段开始时，你可以摸至多两张牌，' +
            '然后交给其等量牌。此阶段结束时，若其造成伤害小于你交给其的牌数，你失去 1 点体力。',
          choices: [
            { label: '摸 1 张并交给其 1 张', value: 1 },
            { label: '摸 2 张并交给其 2 张', value: 2 }
          ],
          cancelLabel: '不发动'
        });
        if (!pick) {
          log(player.name + ' 放弃发动【献图】。', 'sys');
          return;
        }
        n = Number(pick);
        if (n !== 1 && n !== 2) return;
      }
      if (game.over || game.aborted || player.dead || actor.dead) return;

      if (typeof game.announceSkill === 'function') game.announceSkill(player, '献图');
      log(player.name + ' 发动【献图】：摸 ' + n + ' 张牌，然后交给 ' + actor.name +
        ' ' + n + ' 张牌。', 'sys');
      await game.drawCards(player, n);
      if (game.over || game.aborted || player.dead || actor.dead) return;

      // 选牌：手牌 + 装备区，恰好 n 张
      const all = allOwnCards(player);
      let cards = [];
      if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
        const res = await game.ui.waitPick(player, game, {
          need: n, minPick: n, maxPick: n, allowEquip: true, noCancel: true,
          confirmLabel: '交给',
          hint: '【献图】：请点选 ' + n + ' 张牌交给 ' + actor.name + '（手牌 / 装备均可）。'
        });
        const ids = Array.isArray(res) ? res : (res ? [res] : []);
        ids.forEach((id) => {
          const c = all.find((x) => String(x.id) === String(id));
          if (c && cards.indexOf(c) < 0) cards.push(c);
        });
      } else if (SGS.ZhangSongAI && typeof SGS.ZhangSongAI.xiantuGive === 'function') {
        // 专属 AI：交「对 actor 最有用 − 自己最舍不得」的 n 张（手牌 + 装备区）
        const picked = SGS.ZhangSongAI.xiantuGive(game, player, actor, n) || [];
        picked.forEach((c) => {
          if (c && cards.indexOf(c) < 0 && cards.length < n) cards.push(c);
        });
      } else {
        // AI：按弃牌排序挑最不值钱的 n 张（手牌 + 装备区）
        const ids = (game.ai && typeof game.ai.pickDiscards === 'function')
          ? (game.ai.pickDiscards(player, n) || []) : [];
        ids.forEach((id) => {
          const c = all.find((x) => String(x.id) === String(id));
          if (c && cards.indexOf(c) < 0) cards.push(c);
        });
      }
      // 兜底补足 / 截断（保证恰好交出 n 张）
      if (cards.length !== n) {
        for (const c of all) {
          if (cards.length >= n) break;
          if (cards.indexOf(c) < 0) cards.push(c);
        }
        cards = cards.slice(0, n);
      }
      if (cards.length !== n) return;

      await transferCards(game, player, actor, cards);
      player.xiantuPending = { actorSeat: actor.seat, count: cards.length };
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(160);
    },

    /** 献图：该角色出牌阶段结束时结算（造成伤害 < 交给的牌数 → 失去 1 点体力） */
    async onOtherPlayPhaseEnd(player, game, actor) {
      const pending = player && player.xiantuPending;
      if (!player || !pending || !actor) return;
      if (pending.actorSeat !== actor.seat) return;
      player.xiantuPending = null;
      if (player.dead || game.over || game.aborted) return;
      const dealt = Math.max(0, Number(actor.playPhaseDamageDealt) || 0);
      if (dealt < pending.count) {
        log('【献图】：' + actor.name + ' 本阶段造成 ' + dealt + ' 点伤害，小于交给其的 ' +
          pending.count + ' 张牌，' + player.name + ' 失去 1 点体力。', 'warn');
        if (typeof game.loseHp === 'function') {
          await game.loseHp(player, 1, { reason: '献图', source: null });
        } else {
          player.hp -= 1;
          if (player.hp <= 0 && typeof game.brink === 'function') await game.brink(player);
        }
      } else {
        log('【献图】：' + actor.name + ' 本阶段造成 ' + dealt + ' 点伤害，不小于交给其的 ' +
          pending.count + ' 张牌，' + player.name + ' 无需失去体力。', 'sys');
      }
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    },

    /** 自己阵亡：清掉未结算的献图 */
    onSelfDeath(player, game) {
      if (player) player.xiantuPending = null;
    }
  };

  /* ======================================================================
   * 张松专属 AI：SGS.ZhangSongAI
   *   强识 / 献图 都不改动出牌顺序，所以不写整段出牌阶段控制器，只对外给四个决策：
   *
   *   · qiangshiPick(game, player, pool) → { target, card, cat, score } | null
   *     出牌阶段开始时「观看谁 + 展示哪种类别」的联合决策：枚举 (目标, 其手里
   *     出现的类别) 打分 —— usable(类别) × (1 + 0.6 × dens) + 情报分。
   *     usable 按「本阶段真打得出去」数（闪 / 满血桃 / 打不到人的杀不算基本牌；
   *     锦囊走 AI.trickCandidates + canUse；装备按能穿的张数），不是牌面张数。
   *     敌方优先（公开敌方一张牌无额外代价）；没有任何收益时不白亮队友的牌。
   *   · surplusEquip(game, player, own) → 牌 | null
   *     强识类别 = 装备时，同槽「多余装备」也放行（装 1 张 + 强识摸 1 张 = 不亏牌）：
   *     只换不比自己身上差的那件（同名 / 品质 ≥ / 连弩特例 / 低血换白银狮子）。
   *     由 ai.js 的 pickEquipCard 在常规选装之后调用。
   *   · xiantuCount(game, player, actor) → 0 | 1 | 2
   *     献图发不发动、摸几张：只对队友；对 n = 1, 2 各算期望净收益（统一量纲，2027-01-02 修订口径：
   *     **1 点体力 = 2.0、1 张未知牌 = 1.0、对面受 1 点伤害 = 2.0**，与 data/sellblood-values.js 同源）：
   *       收益 = 伤害 × 2.0（actor 本阶段「确定命中」的伤害：已扣【闪】的杀 + 酒，S.trickFactor=0 不吃锦囊期望）
   *            + 1.0 × n（献图摸 n 张给 n 张，团队净增 n 张未知牌）
   *            + 进攻型武将加成（data/xiantu-targets.js：flat + perCard × n）
   *            + 高价值锦囊额外收益（2027-01-02：张松当前手牌里每有 1 张 顺手牵羊 / 过河拆桥 / 无中生有 / 决斗 / 火攻，
   *              +1.0，封顶 +2.0；S.highTrickBonus / highTrickCap）
   *       代价 = P(actor 本阶段伤害 < n) × 张松自己失去 1 点体力的代价（= 2.0；1 血且无【桃】× hp1NoTao；
   *        带卖血技则扣卖血表 own）
   *       例：actor 能打 1 点伤害、给 2 张牌 → 2 + 2 − 2 = 2（纯赚）；能打 2 点 → 4 + 2 = 6（不掉血）。
   *     净收益最大的 n 且 > minNet (1.6) 才发动。
   *     概率 = 杀命中（已扣闪，含酒）当确定部分 + 锦囊 / 过牌期望按泊松估；
   *     不再用「E ≥ 1.8 / 0.9 才发动、1 血绝不发动」的保守硬门槛。
   *   · xiantuGive(game, player, actor, n) → 牌数组（恰好 n 张）
   *     交牌 = 「对 actor 的用处 − 自己舍不得」：actor 能落地的杀 / 有杀时的酒 /
   *     受伤时的桃 / 空槽装备 / 能用的锦囊加分；自己这边**只有【闪】和【无懈可击】**
   *     按 pickDiscards 序位扣分（2027-01-02 口径），其余牌成本 0。
   *     2027-01-02：actor 手里没【杀】时，能落地的【杀】升为最高价值（S.shaNoSha = 2.4）；
   *     高价值锦囊（顺手牵羊 / 过河拆桥 / 无中生有 / 决斗 / 火攻，可用时）次之（S.highTrickGive = 1.8）。
   * ====================================================================== */
  const ZS_AI = (function () {
    // 160 张牌堆的静态类别密度（85 基本 / 50 锦囊 / 25 装备）——
    // 强识每用一张同类牌摸 1 张，摸到同类还能接着用，密度只做轻量的续链估计。
    const DENS = { basic: 85 / 160, trick: 50 / 160, equip: 25 / 160 };
    const CATS = ['basic', 'trick', 'equip'];
    // 献图：期望净收益口径（2027-01-01 改：不再用「E ≥ 阈值 = 几乎不掉血」的保守门槛，
    //   而是「收益 − 期望掉血代价」）。
    //   2027-01-02 统一量纲（用户口径）：1 点体力 = 2.0、1 张未知牌 = 1.0、对面受 1 点伤害 = 2.0
    //   → 「1 血换 2 张未知牌」= 打平，2 张以上才赚；本模块全部评分 = 2027-01-01 晚三轮口径 ×2。
    //   （下面 jiu / wuzhong / juedou 等是「伤害点数」期望，不是价值分，不进 ×2；只有乘 S.DMG 后才成为价值。）
    const S = {
      HP: 2.0,                         // 1 点体力（掉 1 滴血 = −2.0）
      CARD: 1.0,                       // 1 张未知牌（献图交给队友 1 张 = +1.0）
      DMG: 2.0,                        // 对面受 1 点伤害 = +2.0
      trickFactor: 0,                  // 锦囊 / 过牌期望伤害计入「收益」的系数（0 = 只算确定的杀 / 酒命中；1 = 连期望一起算）
      // 2027-01-02：张松自己手牌里的「高价值锦囊」每有 1 张，献图收益额外 +1.0（封顶 +2.0）——
      //   这些牌能大幅提高造成伤害的概率：顺手牵羊 / 过河拆桥（拆闪拆桃）、无中生有（摸牌）、决斗 / 火攻（直伤）。
      highTrickBonus: 1.0,
      highTrickCap: 2.0,
      // 交牌时：队友手里没【杀】→ 能落地的【杀】是最高价值牌（shaNoSha），其次高价值锦囊（highTrickGive）。
      shaNoSha: 2.4,
      highTrickGive: 1.8,
      hp1NoTao: 3.0,                   // 1 血且手里没【桃】时掉血 = 濒死，代价 = HP × 3.0（有桃按 HP）
      varScale: 1.0,                   // 锦囊部分泊松离散度（1 = 均值）
      riskScale: 1.0,                  // P(伤害不足) 的保守放大系数（封顶 1）
      minNet: 1.6,                     // 净收益 > minNet 才发动（≈ 要「稳定净赚 ≥ 1.6」才出手，滤掉擦边赌）
      useOffense: true,                // 是否吃 data/xiantu-targets.js 的进攻型武将加成
      jiu: 1.0, wuzhong: 0.3,          // actorDamageParts 的期望「伤害点数」（点，不是价值分）
      juedou: 0.45, nanman: 0.45, wanjian: 0.45, huogong: 0.45, jiedao: 0.25
    };

    // 高价值锦囊（能大幅提高造成伤害概率）：每有 1 张献图收益 +1.0（上限 +2.0）；交牌时优先级仅次于「队友没杀时给的杀」
    const HIGH_TRICKS = ['shunshou', 'guohe', 'wuzhong', 'juedou', 'huogong'];
    // 交牌时张松「自己舍不得」的牌只保留【闪】和【无懈可击】（2027-01-02 口径），其余牌舍不得成本 = 0
    const KEEP_TYPES = ['shan', 'wuxiekeji'];

    const isEquip = (c) => !!(c && SGS.Cards && SGS.Cards.isEquip(c.type));
    const blocked = (ai, who, card) => !!(ai && typeof ai.heartBlocked === 'function' &&
      ai.heartBlocked(who, card));

    /* ── 装备品质（同槽替换用）────────────────────────────────── */

    function equipPower(card) {
      if (!card) return 0;
      const e = (SGS.Cards && typeof SGS.Cards.equipOf === 'function')
        ? (SGS.Cards.equipOf(card.type) || {}) : {};
      if (e.slot === 'weapon') {
        let v = (e.range || 1) * 0.8;
        if (e.unlimitedSha) v += 1.6;   // 诸葛连弩：多刀
        if (e.guanshi) v += 0.6;        // 贯石斧：强命
        if (e.qinglong) v += 0.6;
        if (e.qilin) v += 0.5;
        if (e.zhangba) v += 0.4;
        if (e.hanbing) v += 0.4;
        if (e.cixiong) v += 0.3;
        if (e.guding) v += 0.3;
        if (e.fangtian) v += 0.2;
        return v;
      }
      if (e.slot === 'armor') {
        if (e.bagua) return 3.0;             // 八卦阵
        if (e.blocksBlackSha) return 2.4;    // 仁王盾
        if (e.loseHeal) return 2.2;          // 白银狮子
        if (e.fireVulnerable) return 1.8;    // 藤甲
        return 2.0;
      }
      return 1.0;                            // 坐骑：同槽效果等价
    }

    /** 同槽替换是不是「不亏」：同名平换 / 品质不降 / 连弩特例 / 低血换白银狮子 */
    function replaceOk(player, cur, card) {
      if (!cur || !card) return false;
      if (cur.type === card.type) return true;
      if (card.type === 'zhugeliannu') {
        const shaN = (player.hand || []).filter((c) => c && SGS.Cards.isSha(c.type)).length;
        const seeker = SGS.Equipment && SGS.Equipment.wantsCrossbow &&
          SGS.Equipment.wantsCrossbow(player);
        if (shaN >= 2 || seeker) return true;
      }
      if (cur.type === 'baiyinshizi' && (player.hp || 0) * 2 < (player.maxHp || 0)) return true;
      return equipPower(card) >= equipPower(cur);
    }

    /**
     * ★ 强识 = 装备时，手里同槽「多余装备」里挑一张打得出去的（ai.js pickEquipCard 用）。
     *   只处理「槽里已有装备」的情况：空槽 / 连弩 / 白银狮子的常规换装已经由
     *   pickEquipCard 自己的逻辑先选了。挑品质最低的那张先打（不依赖 pickDiscards，
     *   避免 pickDiscards → pickEquipCard → 这里 → pickDiscards 的递归）。
     */
    function surplusEquip(game, player, own) {
      if (!player || !SGS.Equipment || typeof SGS.Equipment.slotOf !== 'function') return null;
      const hand = (own || (player.hand || []).filter(isEquip)).filter(Boolean);
      const eq = player.equips || {};
      const cands = hand.filter((c) => {
        const slot = SGS.Equipment.slotOf(c.type);
        if (!slot) return false;
        const cur = eq[slot];
        if (!cur) return false;
        return replaceOk(player, cur, c);
      });
      if (!cands.length) return null;
      cands.sort((a, b) => equipPower(a) - equipPower(b));
      return cands[0];
    }

    /* ── 强识：各类别「本阶段真打得出去」的张数 ──────────────── */

    function usableBasic(game, player, ai) {
      if (!ai) return 0;
      const hand = (player.hand || []).filter(Boolean);
      let n = 0;
      const targets = (typeof ai.shaTargets === 'function') ? (ai.shaTargets(game, player) || []) : [];
      const canSha = targets.length > 0 &&
        (typeof player.canPlaySha !== 'function' || player.canPlaySha());
      if (canSha) {
        const shaCards = hand.filter((c) => typeof player.canUseAsSha === 'function' &&
          player.canUseAsSha(c) && !blocked(ai, player, c) &&
          targets.some((t) => ai.shaLandsOn(player, t, c)));
        const left = ai.shaPlaysLeft(player);
        n += isFinite(left) ? Math.min(shaCards.length, left) : shaCards.length;
      }
      // 桃：受伤才吃得下（最多补到体力上限）
      const hurt = Math.max(0, (player.maxHp || 0) - (player.hp || 0));
      if (hurt > 0) n += Math.min(hand.filter((c) => c.type === 'tao').length, hurt);
      // 酒：能落地出杀才喝（每回合限一次）
      if (canSha && !player.jiuUsed &&
          hand.some((c) => c.type === 'jiu' && !blocked(ai, player, c))) n += 1;
      return n;
    }

    function usableTrick(game, player, ai) {
      if (!ai || !SGS.Tricks || typeof ai.trickCandidates !== 'function') return 0;
      const list = ai.trickCandidates(game, player) || [];
      return list.filter((c) => SGS.Tricks.canUse(game, player, c).ok).length;
    }

    function usableEquip(game, player, ai) {
      if (!player || !SGS.Equipment || typeof SGS.Equipment.slotOf !== 'function') return 0;
      const hand = (player.hand || []).filter((c) => isEquip(c) && !blocked(ai, player, c));
      const eq = player.equips || {};
      const bySlot = {};
      hand.forEach((c) => {
        const s = SGS.Equipment.slotOf(c.type);
        if (s) (bySlot[s] = bySlot[s] || []).push(c);
      });
      let n = 0;
      Object.keys(bySlot).forEach((s) => {
        const list = bySlot[s];
        const cur = eq[s];
        if (!cur) {
          // 空槽：先用最好的一件占上，其余同槽件只有「不亏」才换得动
          const best = list.slice().sort((a, b) => equipPower(b) - equipPower(a))[0];
          n += 1;
          list.forEach((c) => { if (c !== best && replaceOk(player, best, c)) n += 1; });
          return;
        }
        n += list.filter((c) => replaceOk(player, cur, c)).length;
      });
      return n;
    }

    function usableOf(game, player, ai) {
      return {
        basic: usableBasic(game, player, ai),
        trick: usableTrick(game, player, ai),
        equip: usableEquip(game, player, ai)
      };
    }

    /**
     * 强识：观看谁 + 展示哪种类别（= 本阶段摸牌类别）的联合决策。
     * 返回 { target, card }（card 是 target 手里的那张展示牌）；null = 不发动。
     */
    function qiangshiPick(game, player, pool) {
      if (!game || !player) return null;
      const ai = game.ai || null;
      const list = (pool || []).filter((p) => p && p !== player && (p.hand || []).length > 0);
      if (!list.length) return null;
      const usable = usableOf(game, player, ai);
      const cands = [];
      list.forEach((t) => {
        const foe = (ai && typeof ai.isEnemy === 'function')
          ? ai.isEnemy(player, t) : !isAlly(game, player, t);
        const hand = t.hand || [];
        const first = {};
        hand.forEach((c) => {
          const k = SGS.Cards.categoryOf(c);
          if (k && !first[k]) first[k] = c;
        });
        CATS.forEach((cat) => {
          const card = first[cat];
          if (!card) return;
          const u = usable[cat] || 0;
          // 没有任何收益又只能看队友的牌 → 白白亮出队友手牌，放弃
          if (u <= 0 && !foe) return;
          const score = u * (1 + 0.6 * (DENS[cat] || 0)) +
            (foe ? 0.3 : 0) + 0.05 * hand.length;
          cands.push({
            target: t, card: card, cat: cat, score: score,
            foe: foe ? 1 : 0, handN: hand.length, order: cands.length
          });
        });
      });
      if (!cands.length) return null;
      cands.sort((a, b) => (b.score - a.score) || (b.foe - a.foe) ||
        (b.handN - a.handN) || (a.order - b.order));
      const w = cands[0];
      return { target: w.target, card: w.card, cat: w.cat, score: w.score };
    }

    /* ── 献图：actor 本出牌阶段的伤害期望 ──────────────────────── */

    function trickOk(game, actor, ai, type) {
      if (!SGS.Tricks || typeof SGS.Tricks.canUse !== 'function') return false;
      const chk = SGS.Tricks.canUse(game, actor, { type: type, name: SGS.Cards.nameOf(type) });
      if (!chk || !chk.ok) return false;
      if (game.teamMode && ai && typeof ai.isEnemy === 'function') {
        const ts = (chk.targets || []).filter((t) => t && t !== actor);
        if (ts.length) return ts.some((t) => ai.isEnemy(actor, t));
      }
      return true;
    }

    /** 这张牌在 p 手里能不能当【无懈可击】用（含看破 / 龙魂之类转化技） */
    function canWuxie(c, p) {
      if (!c) return false;
      if (c.type === 'wuxiekeji') return true;
      return !!(p && typeof p.canUseAsType === 'function' && p.canUseAsType(c, 'wuxiekeji'));
    }

    function hasShaCard(p) {
      return ((p && p.hand) || []).some((c) => c && SGS.Cards.isSha(c.type));
    }

    /** 这张牌在 p 手里能不能当【杀】用（天然杀 / 火杀 / 雷杀 + 龙胆等转化） */
    function canShaWith(p, c) {
      if (!p || !c) return false;
      if (typeof p.canUseAsSha === 'function') return !!p.canUseAsSha(c);
      return !!(SGS.Cards && SGS.Cards.isSha(c.type));
    }

    /** p 当前手牌里有没有能用的【杀】（不含即将收到的献图牌） */
    function actorHasSha(p) {
      return ((p && p.hand) || []).some((c) => canShaWith(p, c));
    }

    /** 张松自己当前手牌里的高价值锦囊张数（顺手牵羊 / 过河拆桥 / 无中生有 / 决斗 / 火攻） */
    function highTrickCount(player) {
      const hand = (player && player.hand) || [];
      return hand.filter((c) => c && HIGH_TRICKS.indexOf(c.type) >= 0).length;
    }

    /** 献图的「高价值锦囊」额外收益：每张 +highTrickBonus(1.0)，封顶 highTrickCap(2.0) */
    function highTrickGain(player) {
      const cnt = highTrickCount(player);
      if (!cnt) return 0;
      return Math.min(S.highTrickCap, S.highTrickBonus * cnt);
    }

    /**
     * actor 本出牌阶段能造成多少伤害（期望，单位：点）。
     * extra：张松准备交给 actor 的牌 —— 也按 actor 的手牌一样参与估算
     * （献图是先交牌、actor 再出牌）。
     * 口径按「同种子 A/B 的失败样本」校准过：
     *   · 杀：命中张数 = 落地杀数 − 目标手里的闪（八卦阵 +0.5）；
     *   · 酒：只在 actor 2 血以上才加（1 血 actor 会先把酒 / 桃拿去保命）；
     *   · 南蛮 / 万箭：按敌方真实手牌逐人判（有杀 / 有闪 / 藤甲就躲掉），不做固定期望；
     *   · 锦囊合计再按「敌方手里能当无懈可击用的牌数」打折（1 张 ×0.55，2 张 ×0.35，≥3 张 ×0.25）。
     */
    function actorDamage(game, actor, ai, extra) {
      return actorDamageParts(game, actor, ai, extra).total;
    }

    /** actorDamage 的拆分版：{ sha（已扣闪的确定命中 + 酒）, trick（伤害锦囊 / 过牌的期望）, total } */
    function actorDamageParts(game, actor, ai, extra) {
      if (!game || !actor || actor.dead || !ai) return { sha: 0, trick: 0, total: 0 };
      const hand = (actor.hand || []).filter(Boolean).concat((extra || []).filter(Boolean));
      const armorOf = (p) => (SGS.Equipment && typeof SGS.Equipment.armorSpec === 'function')
        ? SGS.Equipment.armorSpec(p) : null;
      const has = (type) => hand.some((c) => c.type === type);
      const foes = (game.teamMode && typeof ai.enemiesOf === 'function')
        ? (ai.enemiesOf(actor) || []).filter((p) => p && !p.dead && p !== actor) : [];
      let dmg = 0;
      // ① 杀：能落地才有伤害；对手手里的【闪】/ 八卦阵按张数抵扣命中
      const targets = (typeof ai.shaTargets === 'function') ? (ai.shaTargets(game, actor) || []) : [];
      const canSha = targets.length > 0 &&
        (typeof actor.canPlaySha !== 'function' || actor.canPlaySha());
      if (canSha) {
        const shaCards = hand.filter((c) => typeof actor.canUseAsSha === 'function' &&
          actor.canUseAsSha(c) && !blocked(ai, actor, c) &&
          targets.some((t) => ai.shaLandsOn(actor, t, c)));
        let left = ai.shaPlaysLeft(actor);
        const crossNow = actor.equips && actor.equips.weapon &&
          actor.equips.weapon.type === 'zhugeliannu';
        if (!crossNow && hand.some((c) => c.type === 'zhugeliannu')) left = Infinity;
        const shaN = isFinite(left) ? Math.min(shaCards.length, left) : shaCards.length;
        if (shaN > 0) {
          let hits = 0;
          targets.forEach((t) => {
            let dodge = (t.hand || []).filter((c) => typeof t.canUseAsShan === 'function' &&
              t.canUseAsShan(c)).length;
            const spec = armorOf(t);
            if (spec && spec.bagua) dodge += 0.5;
            hits = Math.max(hits, Math.max(0, shaN - dodge));
          });
          dmg += hits;
          if (hits > 0 && !actor.jiuUsed && (actor.hp || 0) > 1 &&
              hand.some((c) => c.type === 'jiu' && !blocked(ai, actor, c))) {
            dmg += S.jiu;   // 酒杀 +1：actor 的 AI 有能落地的杀就会先喝酒（见 shouldJiuBeforeSha）
          }
        }
      }
      // ② 伤害锦囊 / 过牌（无中生有摸 2 张，折一点后续伤害）
      let trick = 0;
      if (has('juedou') && trickOk(game, actor, ai, 'juedou')) trick += S.juedou;
      if (has('huogong') && trickOk(game, actor, ai, 'huogong')) trick += S.huogong;
      if (has('jiedaosharen') && trickOk(game, actor, ai, 'jiedaosharen')) trick += S.jiedao;
      ['nanman', 'wanjian'].forEach((type) => {
        if (!has(type) || !trickOk(game, actor, ai, type)) return;
        if (!foes.length) { trick += S[type]; return; }
        let hits = 0;
        foes.forEach((f) => {
          const spec = armorOf(f);
          if (spec && spec.blocksAOE) return;                 // 藤甲：南蛮 / 万箭都不吃
          if (type === 'nanman') {
            if (!hasShaCard(f)) hits += 1;                    // 手里没【杀】→ 必吃
            return;
          }
          const shan = (f.hand || []).filter((c) => typeof f.canUseAsShan === 'function' &&
            f.canUseAsShan(c)).length;
          if (shan > 0) return;
          hits += (spec && spec.bagua) ? 0.5 : 1;
        });
        trick += hits * 0.85;
      });
      if (has('wuzhong') && trickOk(game, actor, ai, 'wuzhong')) trick += S.wuzhong;
      if (trick > 0) {
        let wx = 0;
        foes.forEach((f) => {
          (f.hand || []).forEach((c) => { if (canWuxie(c, f)) wx++; });
        });
        trick *= wx >= 3 ? 0.25 : (wx === 2 ? 0.35 : (wx === 1 ? 0.55 : 1));
      }
      return { sha: dmg, trick: trick, total: dmg + trick };
    }

    /* ── 献图：交牌打分 ───────────────────────────────────────── */

    /**
     * 这张牌交给 actor 后，在 actor 本出牌阶段有多有用（0 = 基本用不上）。
     * actorNoSha：actor 当前手里没有能用的【杀】（献图前的判断）——
     *   此时能落地的【杀】升为最高价值（S.shaNoSha = 2.4），高价值锦囊次之（S.highTrickGive = 1.8）。
     */
    function usableToActor(game, actor, card, ai, actorNoSha) {
      if (!card) return 0;
      const targets = (typeof ai.shaTargets === 'function') ? (ai.shaTargets(game, actor) || []) : [];
      const canSha = targets.length > 0 &&
        (typeof actor.canPlaySha !== 'function' || actor.canPlaySha());
      if (typeof actor.canUseAsSha === 'function' && actor.canUseAsSha(card)) {
        if (!canSha) return 0.1;
        if (!targets.some((t) => ai.shaLandsOn(actor, t, card))) return 0.2;
        return (actorNoSha && S.shaNoSha > 1.6) ? S.shaNoSha : 1.6;
      }
      const type = card.type;
      const locked = blocked(ai, actor, card);
      if (type === 'jiu') return (canSha && !actor.jiuUsed && !locked) ? 0.8 : 0.1;
      if (type === 'tao') {
        if ((actor.hp || 0) >= (actor.maxHp || 0)) return 0.1;
        return (actor.hp || 0) <= 1 ? 3.2 : 2.4;   // 1 血队友的桃 = 保命
      }
      if (type === 'shan') return 0.5;
      if (type === 'wuxiekeji') return 0.6;
      if (isEquip(card)) {
        const slot = SGS.Equipment && SGS.Equipment.slotOf(card.type);
        return (slot && !(actor.equips && actor.equips[slot])) ? 1.0 : 0.1;
      }
      if (SGS.Cards.isTrick(type)) {
        const chk = (SGS.Tricks && typeof SGS.Tricks.canUse === 'function')
          ? SGS.Tricks.canUse(game, actor, card) : null;
        if (chk && chk.ok) {
          if (S.highTrickGive > 0 && HIGH_TRICKS.indexOf(type) >= 0) return S.highTrickGive;
          return ['juedou', 'huogong', 'nanman', 'wanjian', 'wuzhong'].indexOf(type) >= 0 ? 1.2 : 0.9;
        }
        return 0.1;
      }
      return 0.2;
    }

    /** 交给 actor 1 张牌的进攻型武将额外加成（data/xiantu-targets.js；无表 / 关闭 → 0） */
    function offensePerCard(actor) {
      if (!S.useOffense || !SGS.XianTuTargets || typeof SGS.XianTuTargets.perCard !== 'function') return 0;
      const v = Number(SGS.XianTuTargets.perCard(actor));
      return isFinite(v) ? v : 0;
    }

    /** 对 actor 发动一次献图的固定额外加成（data/xiantu-targets.js；无表 / 关闭 → 0） */
    function offenseFlat(actor) {
      if (!S.useOffense || !SGS.XianTuTargets || typeof SGS.XianTuTargets.flat !== 'function') return 0;
      const v = Number(SGS.XianTuTargets.flat(actor));
      return isFinite(v) ? v : 0;
    }

    /**
     * 交牌打分（按 s 从高到低）：s = 对 actor 的用处 − 自己舍不得。
     * 自己这边**只有【闪】和【无懈可击】**舍不得（2027-01-02 口径）：按 pickDiscards
     * 弃牌序位折算 0 ~ 1.8 的成本；其余牌（含锦囊 / 杀 / 桃 / 装备区里的牌）成本一律为 0，
     * 完全按「对 actor 的用处」排序。
     */
    function giveScored(game, player, actor) {
      const ai = game.ai || null;
      const pool = allOwnCards(player);
      if (!pool.length) return [];
      const order = (ai && typeof ai.pickDiscards === 'function')
        ? (ai.pickDiscards(player, (player.hand || []).length) || []).map(String) : [];
      const L = Math.max(1, order.length);
      const costOf = (card) => {
        if (!card || KEEP_TYPES.indexOf(card.type) < 0) return 0;   // 只舍不得 闪 / 无懈可击
        const idx = order.indexOf(String(card.id));
        if (idx >= 0) return ((idx + 0.5) / L) * 1.8;   // 0 ~ 1.8
        return 1.2;                                     // 兜底（闪 / 无懈通常在弃牌序位内）
      };
      // 进攻型 perCard 对每张牌都是同一常数、不改交牌排序（只影响「献不献 / 摸几张」→ 计入 xiantuCount）
      const actorNoSha = !actorHasSha(actor);
      const scored = pool.map((card, i) => ({
        card: card, i: i,
        s: (ai ? usableToActor(game, actor, card, ai, actorNoSha) : 0) - costOf(card)
      }));
      scored.sort((a, b) => (b.s - a.s) || (a.i - b.i));
      return scored;
    }

    /** 献图交哪 n 张 */
    function xiantuGive(game, player, actor, n) {
      if (!game || !player || !actor || !(n > 0)) return [];
      return giveScored(game, player, actor).slice(0, n).map((x) => x.card);
    }

    /* ── 献图：期望净收益（收益 vs 自己的掉血代价）────────────── */

    /**
     * 张松自己失去 1 点体力的代价（统一量纲 1 点体力 = S.HP = 2.0；2027-01-02 用户口径）：
     *   hp ≥ 2 → 2.0；hp = 1 且手里有【桃】→ 2.0；hp = 1 且没有【桃】（濒死）→ 2.0 × hp1NoTao (3.0) = 6.0。
     *   若他自己带卖血 / 受伤收益类技能（通用卖血表 own > 0）则从代价里扣掉 ——
     *   掉血对他反而是收益的那部分。
     */
    function selfHpCost(game, player, ai) {
      if (!player) return S.HP;
      const hp = player.hp || 0;
      const hand = player.hand || [];
      const hasTao = hand.some((c) => c && c.type === 'tao');
      let c = S.HP;
      if (hp <= 1 && !hasTao) c = S.HP * S.hp1NoTao;
      try {
        if (SGS.SellBloodValues && typeof SGS.SellBloodValues.own === 'function') {
          const own = Number(SGS.SellBloodValues.own(player, 1, false,
            { game: game, player: player, ai: ai, noCard: true }));
          if (isFinite(own)) c = Math.max(0, c - own);
        }
      } catch (e) { /* 卖血表异常不影响献图决策 */ }
      return c;
    }

    /**
     * actor 本阶段造成的伤害 D < n 的概率：sha 部分当作已扣过【闪】的确定伤害 D0，
     * 锦囊 / 过牌部分按均值 = trick × varScale 的泊松分布估（相互独立）。
     */
    function probBelow(parts, n) {
      const d0 = Math.max(0, (parts && parts.sha) || 0);
      if (d0 >= n - 1e-9) return 0;
      const need = Math.ceil(n - d0 - 1e-9);
      const lam = Math.max(0, ((parts && parts.trick) || 0) * S.varScale);
      let p = 0, term = Math.exp(-lam);
      for (let k = 0; k < need; k++) {
        if (k > 0) term *= lam / k;
        p += term;
      }
      // riskScale：对「杀命中」估计过于乐观的保守系数（P 统一放大，封顶 1）
      return Math.max(0, Math.min(1, p * S.riskScale));
    }

    /**
     * 献图发不发动、摸几张：0 = 不发动，1 / 2 = 摸几张交几张。
     *   · 只对队友；张松自己 0 血 / 已阵亡 → 0；
     *   · 对 n = 1, 2 各算一遍「净收益」（统一量纲：1 点体力 = 2.0、1 张未知牌 = 1.0、对面 1 点伤害 = 2.0）：
     *       收益 = S.DMG × 确定命中伤害（parts.sha = 已扣【闪】的杀 + 酒；parts.trick × trickFactor(0)）
     *            + S.CARD × n（献图摸 n 张、给出 n 张 → 团队净增 n 张未知牌 = 1.0 × n）
     *            + 进攻型武将加成（offenseFlat + offensePerCard × n，见 data/xiantu-targets.js）
     *            + 高价值锦囊额外收益（张松当前手牌中 顺手牵羊/过河拆桥/无中生有/决斗/火攻 每张 +1.0，封顶 +2.0）
     *       代价 = P(actor 本阶段伤害 < n) × selfHpCost（掉 1 滴血 = 2.0）
     *     例：actor 能打 1 点伤害、给 2 张 → 2 + 2 − 2 = 2（纯赚）；能打 2 点 → 4 + 2 = 6（不掉血）。
     *     净收益最大的 n 且 > minNet (1.6) 才发动。
     */
    function xiantuCount(game, player, actor) {
      if (!game || !player || !actor || actor === player) return 0;
      if (player.dead || actor.dead || game.over || game.aborted) return 0;
      const ai = game.ai || null;
      if (!ai) return 0;
      if (!isAlly(game, player, actor)) return 0;
      if ((player.hp || 0) <= 0) return 0;
      const hpCost = selfHpCost(game, player, ai);
      const offFlat = offenseFlat(actor);
      const offPer = offensePerCard(actor);
      const trickBonus = highTrickGain(player);
      let best = 0, bestNet = S.minNet;
      for (let n = 1; n <= 2; n++) {
        const gift = xiantuGive(game, player, actor, n);
        if (gift.length < n) continue;
        const parts = actorDamageParts(game, actor, ai, gift);
        // 收益里的「对面受伤害」= 确定命中部分（已扣【闪】的杀 + 酒），锦囊期望伤害只进风险不进收益
        //   （S.trickFactor 默认 0：锦囊「能打出来」不确定，不当成已到手的伤害；调 1 = 连期望一起算）
        const expDmg = Math.max(0, Number(parts.sha) || 0) +
          S.trickFactor * Math.max(0, Number(parts.trick) || 0);
        // 2027-01-02 额外收益：张松自己手牌里的高价值锦囊每张 +1.0（封顶 +2.0）
        const gain = S.DMG * expDmg + S.CARD * n + offFlat + offPer * n + trickBonus;
        const risk = probBelow(parts, n) * hpCost;
        const net = gain - risk;
        if (net > bestNet) { bestNet = net; best = n; }
      }
      return best;
    }

    return {
      CFG: S,
      qiangshiPick: qiangshiPick,
      surplusEquip: surplusEquip,
      equipPower: equipPower,
      xiantuCount: xiantuCount,
      xiantuGive: xiantuGive,
      giveScored: giveScored,
      usableToActor: usableToActor,
      actorHasSha: actorHasSha,
      highTrickCount: highTrickCount,
      highTrickGain: highTrickGain,
      actorDamage: actorDamage,
      actorDamageParts: actorDamageParts,
      selfHpCost: selfHpCost,
      probBelow: probBelow
    };
  })();
  SGS.ZhangSongAI = ZS_AI;

  Characters.zhangsong = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
