/**
 * characters/jushou.js
 * 【群】沮授 —— 体力 2/3（初始体力 / 体力上限），称号「监军谋国」，双技能「渐营」+「矢北」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *   渐营（含「可以」，主动转化走右下技能按钮）
 *     ① 出牌阶段每使用一张牌，若与此阶段「上一张使用的牌」花色或点数相同，
 *        摸一张牌：Game.noteUsedCard() 把 current / previous 交给
 *        onPlayCard()，这里判断后调用 Game.drawCards()（同款摸牌动画）。
 *        ★ 默认自动发动；顶栏取消「渐营自动摸牌」后改为询问是否发动。
 *     ② 出牌阶段限一次，可将一张牌当「任意一张基本牌」使用：
 *        六种基本牌 = 杀 / 闪 / 桃 / 酒 / 火杀 / 雷杀（Cards.BASIC_TYPES），
 *        但【闪】只能在被要求「打出」时用，出牌阶段**置灰**（点不进去）；
 *        真正可用的只有杀 / 火杀 / 雷杀 / 桃 / 酒。
 *        ★ 描述写「牌」= 手牌 + 装备区（不含判定区），技能选牌模式下
 *          可直接点装备栏选取素材，离场走 Game.discardConsumed()。
 *        玩家点技能按钮 → 选牌 → 在六种里选一种 → Game.useConvertedBasic()；
 *        AI 用 basicChoice() 直接挑一种，走同一个入口。
 *        转化后的牌**点数与原牌一致**；若本阶段上一张使用的牌有花色，
 *        则此牌花色视为与上一张相同（花色覆盖在 useConvertedBasic 里完成）。
 *   矢北（锁定技，2026-12-30 改动）
 *     · 游戏开始时：获得 3 点护甲（onGameStart → Game.gainArmor，上限 5）。
 *       有护甲时因受到伤害而「体力变化时」先扣护甲（Game.damage ③ 新机制）。
 *     · Game.damage() 每次伤害后回调 onDamaged(game, player, count)：
 *       本回合第 1 次 → 回复 1 点体力；
 *       此后本回合每次（第 2、3、4… 次）→ 失去 1 点体力，没有次数上限。
 *       计数由 Game.runTurn() 每回合清零；失去体力可能触发濒死。
 *
 * AI（文件末尾的 JU_AI 工厂，挂到 SGS.JuShouAI；执行端在 js/ai.js）：
 *   · 出牌阶段 playJushou：每步问 SGS.JuShouAI.nextAction「下一张出哪张最接得上」，
 *     把「桃 / 装备 / 锦囊 / 酒 / 杀 / 印牌」都当候选的渐营链规划器；
 *   · 响应层 AI.respondNeed：SGS.JuShouAI.shibeiEat 判断这一下值不值得硬吃
 *     （本回合首伤回 1 血 + 护甲兜得住 → 省一张闪；第 2 次起一律不卖）。
 *
 * 立绘：assets/characters/QUN-JuShou.webp（core.js 自动补势力前缀）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const BASIC = SGS.Cards && SGS.Cards.BASIC_TYPES
    ? SGS.Cards.BASIC_TYPES : ['sha', 'shan', 'tao', 'jiu', 'huosha', 'leisha'];

  /** —— 角色数据 —— */
  const data = {
    id: 'jushou',
    name: '沮授',
    displayName: '沮授',
    title: '监军谋国',
    faction: '群',
    image: 'JuShou.webp',   // → QUN-JuShou.webp
    maxHp: 3,
    hp: 2,        // ★ 初始体力 2（上限 3 → 2/3）；Player 构造函数认这个字段
    avatar: '沮',
    gender: 'male'
  };

  /** —— 技能实现 —— */
  const skill = {
    name: '渐营',
    titles: '渐营 · 矢北',
    desc: '渐营：当你于出牌阶段使用牌时，若此牌与你于此阶段使用的上一张牌花色或点数相同，则你可以摸一张牌；' +
          '出牌阶段限一次，你可以将一张牌当任意一张基本牌使用，若你于本阶段使用的上一张牌有花色，则此牌花色视为与该牌相同。｜' +
          '矢北（锁定技）：游戏开始时，你获得3点护甲。当你每回合首次受到伤害后，你回复1点体力，此后你本回合每次受到伤害后均失去1点体力。',
    active: true,

    /** 矢北：游戏开始时，你获得 3 点护甲（上限 5；见 SGS.ARMOR_MAX） */
    onGameStart(player, game) {
      if (!player || typeof game.gainArmor !== 'function') return;
      const got = game.gainArmor(player, 3);
      if (SGS.log && got > 0) {
        SGS.log(player.name + ' 发动【矢北】：游戏开始时获得 ' + got +
          ' 点护甲（护甲 ' + player.armor + '/' +
          ((typeof SGS.ARMOR_MAX === 'number') ? SGS.ARMOR_MAX : 5) + '）。', 'sys');
      }
    },

    /** ② 出牌阶段限一次的「当任意基本牌」 */
    conversions: [
      {
        from: 'any', to: 'basic', scenes: ['play'], skill: '渐营',
        // ★【青龙偃月刀】追加杀的时机仍在出牌阶段，选牌界面用 play 场景
        //   + need ['sha','basic'] 放行，无需另设场景（否则龙魂 / 龙胆
        //   这些 scenes:['play','respond'] 的转化会在青龙界面被误排除）。
        label: '当任意基本牌'
      }
    ],

    /**
     * 复核「这张牌能否当作 to 使用」。
     * 只放行 to==='basic'（任意牌都可当素材），其余一律 false ——
     * 避免渐营的万能转化误伤 canUseAsSha / 无懈响应等其它判定。
     */
    asType(player, card, to) {
      return !!card && to === 'basic';
    },

    /**
     * ① 渐营摸牌：与上一张使用的牌同花色或同点数 → 摸一张牌。
     * 默认自动发动（不询问，与旧行为一致）；顶栏取消「渐营自动摸牌」后，
     * 到点改为询问是否发动（只问真人；AI / 托管由 ai.askOptional 决策）。
     * current / previous 都是 {card, suit, rank, asType}，花色已按「视为」规则覆盖。
     */
    async onPlayCard(game, player, current, previous) {
      if (!previous) return;
      const sameSuit = !!current.suit && !!previous.suit &&
        current.suit === previous.suit;
      const sameRank = !!current.rank && !!previous.rank &&
        String(current.rank) === String(previous.rank);
      if (!sameSuit && !sameRank) return;
      const reason = sameSuit
        ? '花色相同（' + current.suit + '）' : '点数相同（' + current.rank + '）';
      if (!SGS.skillAutoEnabled('渐营') && SGS.isDecider(player)) {
        const uiBusy = !!(game.ui && game.ui.pending);
        if (!uiBusy) {
          const ok = await game.askOptional(player, {
            name: '渐营', context: 'jianying',
            desc: '【渐营】：本张与上一张使用的牌' + reason + '，是否摸一张牌？',
            yes: '发动', no: '不发动'
          });
          if (!ok) {
            if (SGS.log) SGS.log(player.name + ' 放弃发动【渐营】。', 'sys');
            return;
          }
        }
      }
      if (SGS.log) {
        SGS.log(player.name + ' 发动【渐营】：本张与上一张使用的牌' +
          reason + '，摸一张牌。', 'sys');
      }
      const got = await game.drawCards(player, 1);
      if (SGS.log) SGS.log(player.name + '【渐营】摸了 ' + got.length + ' 张牌。', 'sys');
    },

    /**
     * AI 用：渐营限一次转化时选哪种基本牌。
     * ★ 与规划器 SGS.JuShouAI.convertType 同口径（AI 走 playJushou 时由规划器
     *   把转化当成候选动作一起打分；这里留给通用流程 / 其它调用方兜底）。
     */
    basicChoice(game, player) {
      if (SGS.JuShouAI && typeof SGS.JuShouAI.convertType === 'function') {
        return SGS.JuShouAI.convertType(game, player);
      }
      // 兜底（SGS.JuShouAI 未加载时）：有能打到的目标且还有杀次数 → 当【杀】
      const targets = (game && typeof game.listTargets === 'function')
        ? game.listTargets(player, { type: 'sha' }, 'sha') : [];
      if (player.canPlaySha() && targets.length) return 'sha';
      // 受伤 → 当【桃】
      if (player.hp < player.maxHp && player.hand.some((c) => c.id)) return 'tao';
      // 还有杀次数且没喝过酒 → 当【酒】
      if (player.canPlaySha() && !player.jiuUsed) return 'jiu';
      return null;
    },

    /** 矢北：本回合第 1 次受伤回 1 血，此后每次受伤都失去 1 点体力（无次数上限） */
    async onDamaged(game, player, count, info) {
      if (count === 1) {
        if (player.hp >= player.maxHp) {
          if (SGS.log) SGS.log(player.name + ' 发动【矢北】，但体力已满，无需回复。', 'sys');
          return;
        }
        // ★ 统一加血入口：矢北第一次受伤回血也走 07 号加血音效
        if (typeof game.healPlayer === 'function') {
          await game.healPlayer(player, 1);
        } else {
          player.hp = Math.min(player.maxHp, player.hp + 1);
          try { if (SGS.Audio && SGS.Audio.playHeal) SGS.Audio.playHeal(); } catch (e) {}
        }
        if (SGS.log) {
          SGS.log(player.name + ' 发动【矢北】：本回合第一次受到伤害，回复 1 点体力，至 ' +
            player.hp + '/' + player.maxHp + '。', 'heal');
        }
        game.ui.render(game);
        await SGS.sleep(220);
        return;
      }
      // ★ 此后每一次（第 2、3、4… 次）都再失去 1 点体力，不再只算第二次
      player.hp -= 1;
      // ★ 失去体力统一走 08【体失】（与 Game.loseHp 同一条音效轨）
      try { if (SGS.Audio && SGS.Audio.playSelfHurt) SGS.Audio.playSelfHurt(); } catch (e) {}
      // 直接失血使 X 变大 → 复查【伤逝】的「手牌数 < X」条件
      if (typeof game.checkHandBelowX === 'function') {
        await game.checkHandBelowX(player);
      }
      if (SGS.log) {
        SGS.log(player.name + ' 发动【矢北】：本回合第 ' + count +
          ' 次受到伤害，失去 1 点体力，至 ' +
          Math.max(0, player.hp) + '/' + player.maxHp + '。', 'dmg');
      }
      game.ui.render(game);
      await SGS.sleep(220);
    },

    // 渐营不改变出杀次数
    shaLimit(player, defaultLimit) {
      return defaultLimit;
    }
  };

  /* ======================================================================
   * 沮授专属 AI：SGS.JuShouAI
   *   · nextAction(game, player, ai)：出牌阶段的「渐营链」规划器。
   *     渐营按「同花色 / 同点数」串牌，出牌顺序直接决定本阶段多摸几张。
   *     规划器把「此刻能用的每一张牌」都当候选，用贪心链 + 牌堆密度先验打分：
   *       得分 = 接上上一张 ×100 + 接上后还能续几张 ×12 + 链尾密度 ×10
   *              + 摸牌类锦囊的额外收益 − 牌序位次 − 素材成本
   *     最高分的那个候选就是「下一步该用的牌」，由 ai.js 的 playJushou 执行；
   *     本阶段还没出过牌时没有「上一张」，自然退化成「挑一条最长的链开局」。
   *   · convertType(game, player, ai, suitOverride)：渐营限一次「当任意基本牌」
   *     挑哪种（杀家族 → 桃 → 酒），skill.basicChoice 委托到这里保证同口径。
   *   · shibeiEat(game, player, opts)：矢北卖血判断 —— AI.respondNeed 询问
   *     「这一下值不值得硬吃（不出闪 / 不出杀）」。
   * ====================================================================== */
  const JU_AI = (function () {
    // ---------- 牌堆密度先验（只用整副牌堆的静态构成，不偷看 drawPile 顺序） ----------
    let _density = null;
    function density() {
      if (_density) return _density;
      const t = { suit: {}, rank: {}, both: {}, total: 1 };
      const deck = (SGS.Cards && typeof SGS.Cards.buildDeck === 'function')
        ? SGS.Cards.buildDeck() : [];
      t.total = deck.length || 1;
      deck.forEach((c) => {
        if (!c) return;
        const r = String(c.rank == null ? '' : c.rank);
        if (c.suit) t.suit[c.suit] = (t.suit[c.suit] || 0) + 1;
        if (r) t.rank[r] = (t.rank[r] || 0) + 1;
        if (c.suit && r) t.both[c.suit + '|' + r] = (t.both[c.suit + '|' + r] || 0) + 1;
      });
      _density = t;
      return t;
    }

    /** 打出一张 (suit, rank) 的牌后，下一张摸到的牌能「接上」的概率 */
    function pFollow(suit, rank) {
      const t = density();
      let n = 0;
      if (suit) n += t.suit[suit] || 0;
      if (rank != null && rank !== '') n += t.rank[String(rank)] || 0;
      if (suit && rank != null && rank !== '') n -= t.both[suit + '|' + String(rank)] || 0;
      return n / t.total;
    }

    /** 渐营的「同花色或同点数」 */
    function hits(suit, rank, s, r) {
      if (s && suit && suit === s) return true;
      if (r != null && r !== '' && rank != null && rank !== '' &&
          String(rank) === String(r)) return true;
      return false;
    }

    /**
     * 从「上一张 = (s, r)」出发，用 nodes（还能用的牌的 {suit, rank} 投影）
     * 贪心续链，返回最多还能触发几次【渐营】。
     * 每一步在「接得上的牌」里挑：接上之后剩余可接数最多的那张
     * （1 步前瞻 + 链尾牌堆密度）。
     * ★ shaBudget = 本回合还能出几张【杀】：杀节点（isSha）用完额度后不可再选
     *   —— 不这样算会把「没连弩的 1 次出杀」当成能连出好几张杀，高估链长。
     */
    function chainLen(nodes, s, r, shaBudget) {
      let pool = nodes.slice();
      let cs = s, cr = r, n = 0;
      let budget = (shaBudget == null) ? Infinity : shaBudget;
      while (pool.length) {
        const fit = pool.filter((x) => !(x.isSha && budget <= 0) &&
          hits(x.suit, x.rank, cs, cr));
        if (!fit.length) break;
        let pick = null, best = -Infinity;
        fit.forEach((h) => {
          const after = budget - (h.isSha ? 1 : 0);
          let deg = 0;
          pool.forEach((x) => {
            if (x === h || (x.isSha && after <= 0)) return;
            if (hits(x.suit, x.rank, h.suit, h.rank)) deg++;
          });
          const sc = deg + pFollow(h.suit, h.rank) * 4;
          if (sc > best) { best = sc; pick = h; }
        });
        pool = pool.filter((x) => x !== pick);
        if (pick.isSha) budget--;
        cs = pick.suit; cr = pick.rank; n++;
      }
      return n;
    }

    // 锦囊的通用出牌优先级（与 AI.pickTrick 的 priority 表同口径：越小越先用）
    const TRICK_TIER = {
      wuzhong: 0, wugufengdeng: 0.5, huogong: 0.6, lebusishu: 0.9,
      bingliangcunduan: 0.95, shandian: 1, taoyuan: 1, shunshou: 2, guohe: 3,
      juedou: 4, wanjian: 5, nanman: 6, jiedaosharen: 8, tiesuolianhuan: 8.5
    };
    // 摸牌类锦囊的额外收益：越早打，越可能多抽到「接得上」的新牌
    const DRAW_BONUS = { wuzhong: 6, wugufengdeng: 2 };

    function colorOfSuit(suit) {
      if (suit === '\u2665' || suit === '\u2666') return 'red';
      if (suit === '\u2660' || suit === '\u2663') return 'black';
      return null;
    }

    /**
     * 【渐营】限一次的「当任意基本牌」：此刻当哪种基本牌最划算？
     *   口径：能杀就【杀】（在 杀 / 火杀 / 雷杀 里挑一种打得穿的）→ 受伤【桃】→【酒】。
     *   suitOverride = 转化后「视为」的花色（上一张的花色或素材自身花色），
     *   用于判断 仁王盾 / 藤甲 挡不挡。
     * @returns {string|null} 'sha' | 'huosha' | 'leisha' | 'tao' | 'jiu' | null
     */
    function convertType(game, player, ai, suitOverride) {
      ai = ai || (game && game.ai);
      if (!game || !player || !ai) return null;
      const canSha = typeof player.canPlaySha === 'function' && player.canPlaySha();
      const targets = (canSha && typeof ai.shaTargets === 'function')
        ? ai.shaTargets(game, player) : [];
      if (targets.length) {
        const color = colorOfSuit(suitOverride || '');
        for (const t of ['sha', 'huosha', 'leisha']) {
          const probe = { type: t, color: color };
          if (targets.some((tg) => ai.shaLandsOn(player, tg, probe))) return t;
        }
      }
      if ((player.hp || 0) < (player.maxHp || 0)) return 'tao';
      if (canSha && targets.length && !player.jiuUsed) return 'jiu';
      return null;
    }

    /**
     * 出牌阶段规划器：返回「下一步该做的动作」或 null（没得打了）。
     *   动作：{ kind:'tao'|'equip'|'trick'|'jiu'|'sha', card }
     *         { kind:'convert', card, material, type }   —— 渐营印牌
     *   候选集合刻意不发明新规则：桃 / 装备 / 锦囊 / 酒 / 杀 是否「此刻可用」
     *   全部沿用通用 AI 的口径（trickCandidates、shouldJiuBeforeSha、canUseAsSha…），
     *   规划器只做一件事 —— 在这些本来就打算用的牌里，挑一张「最接得上」的先打。
     */
    function nextAction(game, player, ai) {
      if (!game || !player || player.dead || game.over || game.aborted) return null;
      ai = ai || game.ai;
      if (!ai) return null;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('渐营')) return null;
      const hand = (player.hand || []).filter(Boolean);
      if (!hand.length) return null;

      const last = (typeof ai.jianyingKey === 'function') ? ai.jianyingKey(player) : null;
      const ls = last ? (last.suit || '') : '';
      const lr = last ? String(last.rank == null ? '' : last.rank) : '';

      const cands = [];
      const add = (o) => {
        if (o && o.card && (o.suit || o.rank)) cands.push(o);
      };

      // 1) 桃（受伤才吃，口径同 useCards 第 1 步）
      if ((player.hp || 0) < (player.maxHp || 0)) {
        hand.forEach((c) => {
          if (c.type === 'tao') add({ kind: 'tao', card: c, suit: c.suit, rank: c.rank, tier: 0 });
        });
      }

      // 2) 装备（填空槽 / 顶连弩 / 残血换白银狮子 —— 口径同 pickEquipCard）
      const eq = player.equips || {};
      const equipApi = SGS.Equipment || {};
      hand.forEach((c) => {
        if (!SGS.Cards.isEquip(c.type)) return;
        const slot = (typeof equipApi.slotOf === 'function') ? equipApi.slotOf(c.type) : null;
        if (!slot) return;
        const cur = eq[slot];
        let ok = !cur;
        if (!ok && c.type === 'zhugeliannu' && cur.type !== 'zhugeliannu' &&
            typeof equipApi.wantsCrossbow === 'function' && equipApi.wantsCrossbow(player)) ok = true;
        if (!ok && slot === 'armor' && cur && cur.type === 'baiyinshizi' &&
            (player.hp || 0) * 2 < (player.maxHp || 0)) ok = true;
        if (ok) add({ kind: 'equip', card: c, suit: c.suit, rank: c.rank, tier: 0.5 });
      });

      // 3) 锦囊（与 pickTrick 同一套「值不值得用」过滤 + canUse 校验）
      const tricks = (typeof ai.trickCandidates === 'function')
        ? ai.trickCandidates(game, player) : [];
      tricks.forEach((c) => {
        if (SGS.Tricks && SGS.Tricks.canUse(game, player, c).ok) {
          add({
            kind: 'trick', card: c, suit: c.suit, rank: c.rank,
            tier: (TRICK_TIER[c.type] != null) ? TRICK_TIER[c.type] : 9,
            bonus: DRAW_BONUS[c.type] || 0
          });
        }
      });

      // 4) 酒（能落地才喝、留给最后一张 —— 口径同 shouldJiuBeforeSha）
      if (!player.jiuUsed && typeof ai.shouldJiuBeforeSha === 'function' &&
          ai.shouldJiuBeforeSha(game, player)) {
        const jiu = ai.pickJiu(player);
        if (jiu) add({ kind: 'jiu', card: jiu, suit: jiu.suit, rank: jiu.rank, tier: 2 });
      }

      // 5) 杀（能落地才出 —— 口径同 pickUsableSha）
      if (typeof player.canPlaySha === 'function' && player.canPlaySha() &&
          typeof ai.shaTargets === 'function') {
        const targets = ai.shaTargets(game, player);
        if (targets.length) {
          hand.forEach((c) => {
            if (!player.canUseAsSha(c)) return;
            if (typeof ai.heartBlocked === 'function' && ai.heartBlocked(player, c)) return;
            if (!targets.some((t) => ai.shaLandsOn(player, t, c))) return;
            add({ kind: 'sha', card: c, suit: c.suit, rank: c.rank, tier: 3 });
          });
        }
      }

      // 6) 印牌（渐营出牌阶段限一次：一张牌当任意基本牌，花色视同上一张）
      if (!player.jianyingUsed && typeof game.useConvertedBasic === 'function') {
        const order = (typeof ai.pickDiscards === 'function')
          ? (ai.pickDiscards(player, hand.length) || []) : [];
        const costIdx = {};
        order.forEach((id, i) => { costIdx[String(id)] = i; });
        // 转化后的「视为花色」只取决于 (上一张花色 || 素材花色)，同花色共用一次
        // convertType 判定（shaTargets / shaLandsOn 不必每张素材各问一遍）。
        const typeBySuit = {};
        hand.forEach((m) => {
          if (!m) return;
          const suit = ls || m.suit || '';
          if (!(suit in typeBySuit)) typeBySuit[suit] = convertType(game, player, ai, suit);
          const type = typeBySuit[suit];
          if (!type) return;
          add({
            kind: 'convert', card: m, material: m, type: type,
            suit: suit, rank: m.rank, tier: 4,
            // 素材越「该弃」越便宜（pickDiscards 顺序 = 最没用 → 最该留）
            penalty: (costIdx[String(m.id)] || 0) * 0.35
          });
        });
      }

      if (!cands.length) return null;

      // 本回合还剩几次出杀（没连弩 = 1 − 已用）：续链模拟里杀节点要花额度
      const shaBudget = (typeof ai.shaPlaysLeft === 'function')
        ? ai.shaPlaysLeft(player) : 1;

      // 续链模拟的节点池：此刻能真实打出的牌（印牌是「一次性资源」，不进池）
      const playNodes = [];
      cands.forEach((c) => {
        if (c.kind !== 'convert') {
          playNodes.push({
            id: String(c.card.id), suit: c.suit, rank: c.rank,
            isSha: c.kind === 'sha'
          });
        }
      });

      let best = null, bestScore = -Infinity;
      cands.forEach((act) => {
        const hit = (last && hits(act.suit, act.rank, ls, lr)) ? 1 : 0;
        const rest = playNodes.filter((n) => n.id !== String(act.card.id));
        const usesSha = act.kind === 'sha' ||
          (act.kind === 'convert' && SGS.Cards.isSha(act.type));
        const chain = chainLen(rest, act.suit, act.rank,
          isFinite(shaBudget) ? shaBudget - (usesSha ? 1 : 0) : Infinity);
        const dens = pFollow(act.suit, act.rank);
        const sc = hit * 100 + chain * 12 + dens * 10 + (act.bonus || 0)
          - (act.tier || 0) * 0.2 - (act.penalty || 0);
        if (sc > bestScore) { bestScore = sc; best = act; }
      });
      return best;
    }

    /**
     * 本回合「还会不会再挨一下」的粗概率（只有当前回合角色能主动出伤害牌）。
     *   杀 ≈ 30/160 → 单张 0.19；其它伤害牌（决斗 3 + 南蛮 3 + 万箭 1 + 火攻 3 + 借刀 2）
     *   = 12/160 → 单张 0.075。连弩 → 每张手牌都可能是【杀】；否则只剩没用的那一次。
     */
    function remainingThreat(game, player) {
      const actor = game && game.actor;
      if (!actor || actor === player || actor.dead) return 0;
      const hand = (actor.hand || []).length;
      if (hand <= 0) return 0;
      const weapon = actor.equips && actor.equips.weapon;
      const crossbow = !!(weapon && weapon.type === 'zhugeliannu');
      const shaLeft = crossbow ? hand : Math.max(0, 1 - (actor.shaUsed || 0));
      const pSha = shaLeft > 0 ? 1 - Math.pow(0.81, hand) : 0;
      const pOther = 1 - Math.pow(0.925, hand);
      return 1 - (1 - pSha) * (1 - pOther);
    }

    /**
     * ★【矢北】卖血判断：这一次「不出闪 / 不出杀」硬吃伤害，划不划算？
     *   收益 = 首伤回血 − 实际掉血 + 省下一张响应牌(≈0.8) − 护甲消耗 − 后续风险。
     *   只在本回合还没受过伤（第 2 次起是「失去 1 点体力」、护甲不挡）、
     *   吃了不会进濒死、且期望收益为正时才卖。true = 不响应、直接吃。
     */
    function shibeiEat(game, player, opts) {
      if (!game || !player || player.dead) return false;
      if (typeof player.hasSkill !== 'function' || !player.hasSkill('矢北')) return false;
      // ① 本回合已经受过伤：再吃一下是「失去 1 点体力」（护甲不挡）→ 不卖
      if ((player.turnDamageCount || 0) >= 1) return false;
      // ② 【无双】没出闪会加伤 → 实际点数不是 opts.dmg，不赌
      if (opts && opts.wushuang) return false;
      const dmg = Math.max(1, Number(opts && opts.dmg) || 1);
      const armor = Math.max(0, Number(player.armor) || 0);
      const absorbed = Math.min(armor, dmg);
      const hpLoss = dmg - absorbed;
      // ③ 会进濒死 / 直接阵亡 → 不卖
      if ((player.hp || 0) - hpLoss <= 0) return false;
      // ④ 首伤回血只有「掉血后不满血」才真的回得上
      const heal = ((player.hp || 0) - hpLoss < (player.maxHp || 0)) ? 1 : 0;
      // ⑤ 期望收益为正才卖
      const gain = (heal - hpLoss) + 0.8 - absorbed - remainingThreat(game, player);
      return gain > 0;
    }

    return {
      density: density,
      pFollow: pFollow,
      hits: hits,
      chainLen: chainLen,
      convertType: convertType,
      nextAction: nextAction,
      remainingThreat: remainingThreat,
      shibeiEat: shibeiEat
    };
  })();
  SGS.JuShouAI = JU_AI;

  Characters.jushou = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
