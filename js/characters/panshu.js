/**
 * characters/panshu.js
 * 【吴】潘淑 —— 体力 3，女，称号「江东神女」，双技能「威仪 / 锦织」。
 *
 * 技能契约（角色文件内聚实现，主循环 / UI / AI 只认统一钩子）：
 *
 *   威仪（每名角色限一次，被动触发）
 *     · 当一名角色受到伤害后：Game.damage() 对**受伤者自己**调 onDamaged、
 *       对场上其他存活角色调 onOtherDamaged —— 两条都收口到 weiyiTrigger()。
 *     · 体力比较（按**触发当时**的体力）：
 *         · 其体力 ≥ 你 → 你可以令其失去 1 点体力（走 Game.loseHp，不是伤害）；
 *         · 其体力 ≤ 你 → 你可以令其回复 1 点体力。
 *       ★ 相等时两个条件都成立 → 由潘淑**任选一项**（用户口径）。
 *     · 「每名角色限一次」按**目标**记账（player.weiyiUsed[seat]，整局不清）。
 *
 *   锦织（需要使用 / 打出基本牌时的虚拟转化）
 *     · 弃置 X 张颜色相同的牌（X = 本轮发动次数，含本次、从 1 起计，
 *       与【镜转】的 Y 同口径），然后摸一张牌，视为你使用 / 打出此基本牌。
 *     · 三个入口：
 *         ① 响应【闪】/【杀】：Game._askRespondInner() 调 hook('jinzhiRespond')
 *            → 返回虚拟响应，与【八卦阵】同形状（下游不弃牌 / 不移手）；
 *         ② 濒死求【桃】：技能按钮（actions 的 brink 场景）→ 付代价 + 回 1 点；
 *            ★ 自己濒死时可以选「当【桃】」或「当【酒】」（酒按「濒死视为
 *              桃」的口径同样回 1 点）；他人濒死走 canRescueOthers /
 *              rescueOthers（Game.askOthersForTao 里问，救的是濒死者）；
 *         ③ 出牌阶段使用基本牌：技能按钮（actions 的 play 场景）→ 选一种
 *            基本牌（杀 / 火杀 / 雷杀 / 桃 / 酒，与【渐营】同口径）→ 虚拟
 *            【杀】走 Game.useSha（consumed 模式）/ 虚拟【桃】直接回血 /
 *            虚拟【酒】置 jiuBuff。
 *     · X 由 Game.advanceTurn() 在轮次递增时对所有角色 resetRound() 清零。
 *     · ★ 颜色约束只针对「本次发动」：每次发动各自独立选色，与上一次发动
 *       无关；本轮第一次发动 X=1（弃 1 张同色牌，任意颜色一张即可），
 *       第二次 X=2（弃 2 张同色牌）……
 *
 * 立绘 assets/characters/WU-PanShu.webp；语音 WU-PanShu_WeiYi0 / _JinZhi0
 * （文件后补，Audio.probeVoice 探测失败会静默跳过）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** —— 角色数据 —— */
  const data = {
    id: 'panshu',
    name: '潘淑',
    displayName: '潘淑',
    title: '江东神女',
    faction: '吴',
    image: 'PanShu.webp',     // → WU-PanShu.webp
    maxHp: 3,
    avatar: '潘',
    gender: 'female'
  };

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  /* ── 小工具 ────────────────────────────────────────────────── */

  /** 「牌」= 手牌 + 装备区 */
  function allCards(player) {
    if (!player) return [];
    if (SGS.Zones && typeof SGS.Zones.conversionCards === 'function') {
      return SGS.Zones.conversionCards(player).map((e) => e.card);
    }
    return (player.hand || []).slice();
  }

  function colorOf(card) {
    if (!card) return '';
    if (card.color) return card.color;
    const s = card.suit;
    return (s === '\u2665' || s === '\u2666') ? 'red'
      : (s === '\u2660' || s === '\u2663') ? 'black' : '';
  }

  const isAlly = (game, me, who) => {
    if (!who) return false;
    if (who === me) return true;
    // ★ 军争：按 AI 推断（不透视暗置身份）；其他模式仍按真实阵营
    if (typeof SGS.aiAlly === 'function') return !!SGS.aiAlly(game, me, who);
    return !!(game && game.teamMode && typeof game.isTeammate === 'function' &&
      game.isTeammate(me, who));
  };

  /** 【锦织】本次要弃的牌数 = 本轮第几次发动（含本次，从 1 起计） */
  function jinzhiCost(player) {
    const used = Math.max(0, Math.floor(Number(player && player.jinzhiCount) || 0));
    return used + 1;   // jinzhiCount 存此前已发动次数；本次 X = 已发动次数 + 1
  }

  /**
   * AI 出牌阶段当杀时选哪种杀：敌方有【藤甲】就换火杀（火伤 +1），
   * 否则普通【杀】（不吃【藤甲】的「普通杀无效」也不怕【仁王盾】红色问题）。
   */
  function aiShaType(game, player) {
    const foes = ((game && game.players) || []).filter(
      (p) => p && !p.dead && !isAlly(game, player, p));
    const tengjia = foes.some((p) => p.equips && p.equips.armor &&
      p.equips.armor.type === 'tengjia');
    return tengjia ? 'huosha' : 'sha';
  }

  /** 某颜色的可用素材 */
  function colorPool(player, color) {
    return allCards(player).filter((c) => colorOf(c) === color);
  }

  /** 现在付得起 X 张吗（X 从 1 起计；x <= 0 仅作兜底恒真） */
  function canPayCost(player, x) {
    if (x <= 0) return true;
    return ['red', 'black'].some((col) => colorPool(player, col).length >= x);
  }

  /** 选一个「付得起、且这批牌最不值钱」的颜色 */
  function chooseColor(player, x) {
    if (x <= 0) return '';
    const cands = ['red', 'black'].filter((c) => colorPool(player, c).length >= x);
    if (!cands.length) return '';
    const value = (c) => {
      const t = c && c.type;
      if (t === 'tao' || t === 'jiu') return 9;
      if (SGS.Cards.isTrick(t)) return 3;
      if (SGS.Cards.isEquip(t)) return 4;
      return 5;
    };
    return cands.sort((a, b) => {
      const sa = colorPool(player, a).map(value).sort((x1, y1) => x1 - y1);
      const sb = colorPool(player, b).map(value).sort((x1, y1) => x1 - y1);
      let sumA = 0, sumB = 0;
      for (let i = 0; i < x; i++) { sumA += sa[i] || 0; sumB += sb[i] || 0; }
      return sumA - sumB;
    })[0];
  }

  /**
   * 支付【锦织】的代价：弃 X 张同色牌 → 摸一张牌 → 本轮发动次数 +1。
   * ★ X = 本次发动是第几次（含本次，从 1 起计，与【镜转】的 Y 同口径）：
   *   本轮第一次发动 X=1，第二次 X=2……
   * ★ 颜色只约束「本次发动」：每次发动独立，与上一次发动弃了什么颜色无关。
   *   X ≥ 1 时真人点选任意 X 张，所选牌彼此同色即可（本次第一张牌定本次的颜色，
   *   选完第一张后仅放行同色牌；取消后重选可换颜色 / 取消则本次不发动）。
   *   AI 每次独立选一个付得起的颜色取最不值钱的牌。
   * @returns {Promise<boolean>} 是否支付成功
   */
  async function payJinzhi(game, player, x) {
    if (!canPayCost(player, x)) return false;
    if (x > 0) {
      let color = '';
      let chosen = null;
      if (SGS.isDecider(player) && game.ui &&
          typeof game.ui.waitPick === 'function') {
        // 本次可选的素材 = 手牌 + 装备区的全部牌（两种颜色都先放行，
        // 由本次点选的第一张牌决定本次颜色，不继承上一次的选色）
        const all = allCards(player);
        const byId = {};
        all.forEach((c) => { if (c && c.id != null) byId[String(c.id)] = c; });
        const pickedColor = (pd) => {
          if (!pd) return '';
          const sel = Array.isArray(pd.selected) ? pd.selected : [];
          const eq = Array.isArray(pd.equipSelected) ? pd.equipSelected : [];
          const firstId = sel.length ? sel[0] : (eq.length ? eq[0] : null);
          const first = firstId != null ? byId[String(firstId)] : null;
          return first ? colorOf(first) : '';
        };
        const ids = await game.ui.waitPick(player, game, {
          minPick: x, maxPick: x, allowEquip: true,
          confirmLabel: '发动', cancelLabel: '取消',
          rejectHint: '【锦织】：本次弃置的牌必须颜色相同。',
          filter: (c, pd) => {
            if (!c) return false;
            const col = colorOf(c);
            if (col !== 'red' && col !== 'black') return false;
            // X=1 时任意一张都满足「颜色相同」，无需锁定颜色（可直接换选）
            if (x <= 1) return true;
            const fixed = pickedColor(pd);
            return fixed ? col === fixed : true;
          },
          hint: x === 1
            ? '【锦织】：请点选 1 张牌弃置。'
            : '【锦织】：请点选 ' + x + ' 张颜色相同的牌弃置' +
              '（第一张定本次颜色）。'
        });
        if (!ids || !ids.length) return false;
        chosen = (Array.isArray(ids) ? ids : [ids])
          .map((id) => byId[String(id)]).filter(Boolean);
        if (chosen.length !== x) return false;
        color = colorOf(chosen[0]);
        if (!color || chosen.some((c) => colorOf(c) !== color)) return false;
      } else {
        // AI：每次独立选一个付得起的颜色，按 value 从小到大取最不值钱的
        color = chooseColor(player, x);
        if (!color) return false;
        const pool = colorPool(player, color);
        chosen = pool.slice().sort((a, b) => {
          const rank = (c) => {
            const t = c && c.type;
            if (t === 'tao' || t === 'jiu') return 9;
            if (SGS.Cards.isTrick(t)) return 3;
            if (SGS.Cards.isEquip(t)) return 4;
            return 5;
          };
          return rank(a) - rank(b);
        }).slice(0, x);
      }
      for (const card of chosen) {
        await game.presentCard(card, player, {
          dest: 'showcase', note: '锦织弃置'
        });
        if (typeof game.discardConsumed === 'function') {
          await game.discardConsumed(player, card, { discard: true });
        } else {
          player.removeCard(card.id);
          game.deck.discard(card);
        }
      }
      log(player.name + '【锦织】：弃置 ' + chosen.length + ' 张' +
        (color === 'red' ? '红色' : '黑色') + '牌（' +
        chosen.map((c) => '【' + c.name + '】').join('') + '）。', 'sys');
    }
    // 然后摸一张牌
    const got = await game.drawCards(player, 1);
    player.jinzhiCount = x;   // 本轮已发动次数 = 本次的 X（从 1 起计）
    log(player.name + '【锦织】：摸 ' + got.length + ' 张牌。', 'sys');
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    await SGS.sleep(160);
    return true;
  }

  /* ── 技能实现 ────────────────────────────────────────────── */

  const skill = {
    name: '威仪',
    titles: '威仪 · 锦织',
    desc: '威仪：每名角色限一次，当一名角色受到伤害后，若其体力值不小于你，' +
          '你可以令其失去1点体力；若其体力值不大于你，你可以令其回复1点体力。｜' +
          '锦织：当你需要使用或打出基本牌时，你可以弃置X张颜色相同的牌' +
          '（X为你本轮发动本技能的次数），然后摸一张牌，视为你使用或打出此基本牌。',
    active: true,

    /* ── 威仪 ─────────────────────────────────────────────── */

    /** 自己受到伤害后（Game.damage 对受伤者本人调） */
    async onDamaged(game, player, count, info) {
      await weiyiTrigger(game, player, player);
    },

    /** 其他角色受到伤害后（广播钩子） */
    async onOtherDamaged(player, game, target, amount, info) {
      if (!target || target === player) return;
      await weiyiTrigger(game, player, target);
    },

    /* ── 锦织：响应阶段的虚拟基本牌 ────────────────────────── */

    async jinzhiRespond(player, game, need, reason, opts) {
      if (!player || player.dead || game.over) return null;
      if (need !== 'shan' && need !== 'sha') return null;
      const x = jinzhiCost(player);
      if (!canPayCost(player, x)) return null;
      const name = SGS.Cards.nameOf(need);
      // AI：只在手里确实没有能响应的实体牌时才发动（本轮 X 从 1 起，
      // 每次都要弃牌），免得为一两张闪把整手牌弃光。
      if (!SGS.isDecider(player)) {
        const hasReal = allCards(player).some(
          (c) => SGS.Cards.matchesRespond(c, need));
        if (hasReal) return null;
      }
      const yes = await game.askOptional(player, {
        name: '锦织', context: 'jinzhi',
        desc: '【锦织】：是否弃置 ' + x + ' 张颜色相同的牌，然后摸一张牌，' +
          '视为你打出【' + name + '】？',
        yes: '发动【锦织】', no: '不发动'
      });
      if (!yes) return null;
      if (typeof game.announceSkill === 'function') {
        game.announceSkill(player, '锦织');
      }
      const ok = await payJinzhi(game, player, x);
      if (!ok) return null;
      log(player.name + ' 发动【锦织】，视为打出【' + name + '】。', 'sys');
      return {
        card: null, viaSkill: true, virtual: true, sourceName: '锦织',
        virtualText: '发动【锦织】，视为打出【' + name + '】'
      };
    },

    /* ── 锦织：救其他濒死角色（当【桃】） ──────────────────── */

    /**
     * ★ 其他角色濒死时能否用【锦织】当【桃】救他（Game.askOthersForTao 的
     *   候选过滤）：只判断「付得起本次代价」，值不值得由 rescueOthers 决定。
     */
    canRescueOthers(player, game, target) {
      if (!player || player.dead || !target || target === player) return false;
      if (target.dead || (game && game.over)) return false;
      return canPayCost(player, jinzhiCost(player));
    },

    /**
     * ★ 用【锦织】当【桃】救其他濒死角色：询问（真人）/ 决策（AI）→ 付代价
     *   → 目标回复 1 点体力。返回 true = 已救（Game.askOthersForTao 据此
     *   跳过这名角色，继续问下一个）。
     *   AI 口径：只在代价很便宜（X ≤ 1）且救的是友方时动手，留着牌给自己。
     */
    async rescueOthers(player, game, target) {
      if (!skill.canRescueOthers(player, game, target)) return false;
      const x = jinzhiCost(player);
      if (!SGS.isDecider(player)) {
        if (x > 1 || !isAlly(game, player, target)) return false;
      } else {
        const yes = await game.askOptional(player, {
          name: '锦织', context: 'jinzhi',
          desc: '【锦织】：是否弃置 ' + x + ' 张颜色相同的牌，然后摸一张牌，' +
            '视为对 ' + target.name + ' 使用【桃】？',
          yes: '发动【锦织】', no: '不发动'
        });
        if (!yes) return false;
      }
      if (typeof game.announceSkill === 'function') {
        game.announceSkill(player, '锦织');
      }
      if (!await payJinzhi(game, player, x)) return false;
      log(player.name + ' 发动【锦织】，视为对 ' + target.name + ' 使用【桃】。', 'heal');
      if (typeof game.healPlayer === 'function') await game.healPlayer(target, 1);
      else target.hp = Math.min(target.maxHp, target.hp + 1);
      log(target.name + ' 体力恢复至 ' + Math.max(0, target.hp) +
        '/' + target.maxHp + '。', 'heal');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      await SGS.sleep(220);
      return true;
    },

    /* ── 锦织：出牌阶段 / 濒死阶段（技能按钮） ─────────────── */

    actions: [
      {
        name: '锦织',
        scenes: ['play', 'brink'],
        once: false,        // 不限次数，代价是 X 张同色牌（本轮累计）
        announce: false,
        usable(player, scene, game) {
          if (!player || player.dead) return false;
          const x = jinzhiCost(player);
          if (!canPayCost(player, x)) return false;
          // 濒死场景：自救（当作【桃】）
          if (scene === 'brink') return player.hp <= 0;
          // 出牌阶段：至少有一种能用的基本牌（杀 / 桃 / 酒）
          const shaOk = player.canPlaySha() &&
            (game && typeof game.listTargets === 'function'
              ? game.listTargets(player, { type: 'sha' }, 'sha').length > 0
              : true);
          const taoOk = player.hp < player.maxHp;
          const jiuOk = !player.jiuUsed;
          return shaOk || taoOk || jiuOk;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '锦织', scene, game)) return null;
          // AI 只在「本轮首次发动（X=1，只弃 1 张）」且手里缺基本牌时用，避免白弃好牌
          const x = jinzhiCost(player);
          if (x > 1) return null;
          if (scene === 'brink') return '锦织';
          if (player.hp < player.maxHp && player.hp <= 1) return '锦织';
          return null;
        },
        async run(game, player, scene) {
          const x = jinzhiCost(player);
          if (scene === 'brink') {
            // ★ 自己濒死：既可以当【桃】也可以当【酒】自救 —— 按「处于濒死
            //   状态时使用【酒】视为使用一张【桃】」的口径，两者都只回复
            //   1 点体力，区别只在牌名 / 语音 / 日志。
            let type = 'tao';
            if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
              const pick = await game.askChoice(player, {
                name: '锦织',
                desc: '【锦织】：将这次发动当作哪张牌自救？',
                choices: [
                  { label: '当【桃】自救', value: 'tao' },
                  { label: '当【酒】自救', value: 'jiu' }
                ]
              });
              if (!pick) return false;
              type = pick;
            }
            if (!await payJinzhi(game, player, x)) return false;
            if (typeof game.announceSkill === 'function') {
              game.announceSkill(player, '锦织');
            }
            const nm = SGS.Cards.nameOf(type);
            log(player.name + ' 发动【锦织】，视为使用【' + nm + '】自救。', 'heal');
            if (typeof game.healPlayer === 'function') await game.healPlayer(player, 1);
            else player.hp = Math.min(player.maxHp, player.hp + 1);
            log(player.name + ' 体力恢复至 ' + player.hp + '/' + player.maxHp + '。', 'heal');
            if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
            await SGS.sleep(220);
            return true;
          }

          // 出牌阶段：选一种基本牌（闪在出牌阶段没有意义，不提供）
          const shaOk = player.canPlaySha() &&
            (typeof game.listTargets === 'function'
              ? game.listTargets(player, { type: 'sha' }, 'sha').length > 0 : true);
          const taoOk = player.hp < player.maxHp;
          const jiuOk = !player.jiuUsed;
          let type = null;
          if (!SGS.isDecider(player)) {
            // ★ 和【渐营】一样可选火杀 / 雷杀：敌方有【藤甲】时改打火杀
            type = shaOk ? aiShaType(game, player)
              : (taoOk ? 'tao' : (jiuOk ? 'jiu' : null));
          } else {
            // ★ 选项在操作区直接显示（与之前的渐营同款）；【闪】在出牌阶段无法使用 →
            //   置灰而不是藏起来；非锁定技保留操作区取消。
            type = await game.askChoice(player, {
              name: '锦织',
              desc: '【锦织】：将这次发动当作哪一张基本牌使用？',
              cancelLabel: '取消',
              choices: SGS.Cards.BASIC_TYPES.map((t) => ({
                label: '当【' + SGS.Cards.nameOf(t) + '】使用', value: t,
                disabled: t === 'shan' ? true
                  : t === 'tao' ? !taoOk
                    : t === 'jiu' ? !jiuOk
                      : SGS.Cards.isSha(t) ? !shaOk : false
              }))
            });
          }
          if (!type) return false;
          if (!await payJinzhi(game, player, x)) return false;
          if (typeof game.announceSkill === 'function') {
            game.announceSkill(player, '锦织');
          }
          const virt = {
            id: SGS.uid('jinzhi'), virtual: true, type: type,
            name: SGS.Cards.nameOf(type), suit: '', rank: '',
            color: null, category: 'basic',
            damageType: SGS.Cards.damageTypeOf({ type: type })
          };
          log(player.name + ' 发动【锦织】，视为使用【' + virt.name + '】。', 'sys');

          if (SGS.Cards.isSha(type)) {
            // ★ 虚拟【杀】：consumed 模式跳过飞行 / 离手 / 使用记录，
            //   目标、距离、防具、【闪】、伤害全部走正常的 useSha 流程。
            if (typeof game.playCardVoice === 'function') {
              game.playCardVoice(player, virt, type);
            }
            const ok = await game.useSha(player, virt, false, null,
              { consumed: true, skillName: '锦织' });
            return ok !== false;
          }
          if (type === 'tao') {
            if (typeof game.healPlayer === 'function') await game.healPlayer(player, 1);
            else player.hp = Math.min(player.maxHp, player.hp + 1);
            log(player.name + ' 体力恢复至 ' + player.hp + '/' + player.maxHp + '。', 'heal');
          } else if (type === 'jiu') {
            player.jiuUsed = true;
            player.jiuBuff = true;
            log(player.name + ' 视为使用【酒】，本回合下一张【杀】伤害 +1。', 'sys');
          }
          if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
          await SGS.sleep(200);
          return true;
        }
      }
    ]
  };

  /**
   * 威仪的一次触发：按「触发当时」的体力比较，相等时由潘淑任选一项。
   */
  async function weiyiTrigger(game, owner, target) {
    if (!game || !owner || !target) return;
    if (owner.dead || target.dead || game.over) return;
    if (owner === target && owner.hp <= 0) return;
    const used = owner.weiyiUsed || (owner.weiyiUsed = {});
    if (used[target.seat]) return;
    const ge = target.hp >= owner.hp;      // 不小于你 → 令其失去 1 点体力
    const le = target.hp <= owner.hp;      // 不大于你 → 令其回复 1 点体力
    if (!ge && !le) return;

    let mode = null;
    if (!SGS.isDecider(owner)) {
      // ★ AI 口径：对自己 / 队友只用来回血，对敌方只用来扣血；
      //   两项都达不成（例如队友体力比你高只能扣血、敌方体力比你低只能回血、
      //   或目标已满血回不了）就干脆不发动，不浪费「每名角色限一次」。
      if (isAlly(game, owner, target)) {
        mode = (le && target.hp < target.maxHp) ? 'heal' : null;
      } else {
        mode = ge ? 'lose' : null;
      }
      if (!mode) return;
    } else if (ge && le) {
      // 相等：两项都满足 → 任选一项（用户口径）
      const pick = await game.askChoice(owner, {
        name: '威仪',
        desc: '【威仪】：' + target.name + ' 的体力值与你相等（' +
          owner.hp + '），请选择一项。',
        choices: [
          { label: '令其失去 1 点体力', value: 'lose' },
          { label: '令其回复 1 点体力', value: 'heal' },
          { label: '不发动', value: 'no' }
        ]
      });
      if (!pick || pick === 'no') return;
      mode = pick;
    } else {
      mode = ge ? 'lose' : 'heal';
      const yes = await game.askOptional(owner, {
        name: '威仪', context: 'weiyi',
        desc: '【威仪】：' + target.name + '（体力 ' + target.hp + '）受到伤害后，' +
          (mode === 'lose'
            ? '其体力不小于你（' + owner.hp + '），是否令其失去 1 点体力？'
            : '其体力不大于你（' + owner.hp + '），是否令其回复 1 点体力？'),
        yes: mode === 'lose' ? '令其失去 1 点体力' : '令其回复 1 点体力',
        no: '不发动'
      });
      if (!yes) return;
    }
    if (!mode) return;
    used[target.seat] = true;
    if (typeof game.announceSkill === 'function') {
      game.announceSkill(owner, '威仪');
    }
    if (mode === 'lose') {
      log(owner.name + ' 发动【威仪】，令 ' + target.name + ' 失去 1 点体力。', 'dmg');
      if (typeof game.loseHp === 'function') {
        await game.loseHp(target, 1, { reason: '威仪', source: owner });
      } else {
        target.hp -= 1;
        if (target.hp <= 0 && typeof game.brink === 'function') await game.brink(target);
      }
    } else {
      log(owner.name + ' 发动【威仪】，令 ' + target.name + ' 回复 1 点体力。', 'heal');
      if (typeof game.healPlayer === 'function') await game.healPlayer(target, 1);
      else target.hp = Math.min(target.maxHp, target.hp + 1);
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    }
    // ★ 军争线索池：威仪对目标回血 = 正面效果（help），令其失去体力 = 负面效果（hurt）
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(owner, target, mode === 'lose' ? 'hurt' : 'help', 1);
    }
  }

  Characters.panshu = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
