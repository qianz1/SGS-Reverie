/**
 * ai.js
 * 简易 AI：出牌阶段吃桃 / 用锦囊 / 出杀，响应杀时找闪，弃牌阶段保留高价值牌。
 * 所有选牌都通过 player 的技能钩子，因此 AI 也能正确使用【龙胆】等转化技能；
 * 锦囊使用前会走 SGS.Tricks.canUse() 的目标与距离校验。
 *
 * ★【杀】落地预检：距离判定会因坐骑（±1 马）/ 武器攻击范围变化，
 *   AI 在喝【酒】或进入出杀循环前，必须先用与真实出杀完全一致的
 *   Game.listTargets(..., 'sha') 确认「确实有能打到的目标」，并跳过会被
 *   【仁王盾】/【藤甲】完全无效的杀，避免加伤与手牌被白白浪费。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  class AI {
    constructor(game) {
      this.game = game;
    }

    /**
     * 【龙魂】这类「按花色 / 场景」的主动转化：找到第一个符合 scenes + to
     * 的转化项，再从「牌」范围（手牌 + 装备区，不含判定区）挑一张可转化素材。
     * AI 不需要点技能按钮，但走的仍是 Player.canUseAsType() 的同一套复核，
     * 因此不会绕过技能把普通牌乱转化；装备区素材离场由 Game.discardConsumed()
     * 统一处理。
     */
    /**
     * ★（AI 优化）鬼金羊【长星】燃料保护：playGuijinyang 在 defer 时机先用牌、
     *   后用剩余黑牌发长星时，临时把 1 张黑手牌记在 _protectCardId 上，各选牌
     *   函数（锦囊 / 装备 / 酒 / 杀 / 丈八 / 转化 / 铁索重铸）一律跳过它；
     *   useCards 结束即清空（try/finally），不影响其它角色。
     */
    isProtectedCard(card) {
      return !!(this._protectCardId && card &&
        String(card.id) === String(this._protectCardId));
    }

    pickConverted(player, scenes, to) {
      const conv = (player.skill && player.skill.conversions || []).find(
        (c) => (c.scenes || []).indexOf(scenes) >= 0 && c.to === to
      );
      if (!conv || typeof player.canUseAsType !== 'function') return null;
      const pool = (SGS.Zones && typeof SGS.Zones.conversionCards === 'function')
        ? SGS.Zones.conversionCards(player).map((e) => e.card)
        : (player.hand || []).slice();
      const card = pool.find(
        (c) => !this.isProtectedCard(c) &&
          SGS.Cards.matchesFrom(c, conv.from) && player.canUseAsType(c, to) &&
          // ★ 神赵云「♥ 少于三张」时 ♥ 牌只留给【桃】用（to === 'tao'）
          !(scenes === 'play' && to !== 'tao' && this.heartBlocked(player, c))
      );
      return card ? { card: card, conversion: conv } : null;
    }

    /**
     * ★【龙魂】♥ 当【桃】：神赵云手里的 ♥ 牌就是半条命。
     *   规则口径（AI）：当他手里的 ♥ 牌**少于三张**时，出牌阶段一律不再把
     *   ♥ 牌当别的牌使用或打出 —— 真正的【桃】、以及「♥ 当【桃】」的龙魂
     *   转化不受限制；弃牌阶段同样最后才弃 ♥（见 pickDiscards）。
     *   返回 true = 现在处于「♥ 冻结」状态。
     */
    heartLocked(player) {
      const sk = player && player.skill;
      if (!sk || String(sk.titles || '').indexOf('龙魂') < 0) return false;
      const pool = (SGS.Zones && typeof SGS.Zones.conversionCards === 'function')
        ? SGS.Zones.conversionCards(player).map((e) => e.card)
        : (player.hand || []);
      return pool.filter((c) => c && c.suit === '\u2665').length < 3;
    }

    /** 这张牌此刻是否被「♥ 少于三张」锁住（不能当别的牌用掉） */
    heartBlocked(player, card) {
      return !!(card && card.suit === '\u2665' && this.heartLocked(player));
    }

    /**
     * ★（AI 优化）【荀攸·百出】「新组合」：这张手牌的花色 + 类型（基本 / 装备）
     *   组合本局尚未使用过（与手牌区「新组合」角标同源：skill.handBadge）。
     *   AI 优先用这类基本牌 / 装备牌，结算时即可记录一张新的锦囊牌。
     */
    baichuNewCombo(player, card) {
      if (!player || !card) return false;
      const sk = player.skill;
      if (!sk || typeof sk.handBadge !== 'function') return false;
      if (SGS.Cards.isTrick(card.type || '')) return false;  // 只认基本牌 / 装备牌
      let badge = null;
      try { badge = sk.handBadge(player, card); } catch (e) { badge = null; }
      return badge === '新组合';
    }

    /** 候选牌里优先取「新组合」的那张（没有就按原顺序取第一张） */
    pickNewComboFirst(player, list) {
      const arr = (list || []).filter(Boolean);
      if (!arr.length) return null;
      return arr.find((c) => this.baichuNewCombo(player, c)) || arr[0] || null;
    }

    /**
     * ★（AI 优化）拆 / 顺类（过河拆桥 / 顺手牵羊 / 利驭…）对某名目标的**可拿牌口径**：
     *   在 SGS.Zones.stealPool 之上再按局势管一件事 —— **队友判定区的【闪电】该不该拆**。
     *   · 目标是自己人 → 判定区（乐 / 兵 / 闪电）可拆；
     *   · 目标是敌人 → 手牌 / 装备区才可拆（不替他解控）；
     *   · 队友判定区里的【闪电】：按局势评估（对齐 lightningWorthUsing 的放雷口径）——
     *       劣势 → 闪电是我们要的赌雷 → 不拆；
     *       优势 / 均势 → 闪电是埋在自家头上的雷 → 拆；
     *       己方有改判角色（自己 / 队友带【鬼才】）→ 判定能控，不帮（旧口径）。
     *   与 UI 的自动选牌共用 SGS.Zones.stealPool 的原始集合，只多这一层过滤。
     */
    stealPool(game, user, target, allowDelayed) {
      if (!SGS.Zones || typeof SGS.Zones.stealPool !== 'function') return [];
      const g = game || this.game;
      const ally = (typeof SGS.aiAlly === 'function')
        ? !!SGS.aiAlly(g, user, target)
        : !!(g && g.teamMode && typeof g.isTeammate === 'function' &&
          g.isTeammate(user, target));
      let pool = SGS.Zones.stealPool(target, ally, allowDelayed);
      if (!ally || !pool.length) return pool;
      const me = user || (g && g.actor);
      const effType = (c) => (SGS.Cards && typeof SGS.Cards.effType === 'function'
        ? SGS.Cards.effType(c) : (c && c.type));
      return pool.filter((e) => {
        const c = e && e.card;
        if (!c || e.zone !== 'delayed') return true;
        if (effType(c) !== 'shandian') return true;
        return this.shouldRemoveLightning(g, me, target);
      });
    }

    /**
     * ★ 队友判定区里的【闪电】要不要帮拆（stealPool 用）：
     *   · 队友自己能改判，或己方（自己 / 队友）有改判角色 → 判定可控，不帮；
     *   · 己方劣势 → 闪电是我们要的赌雷（对齐 lightningWorthUsing）→ 不拆；
     *   · 其余（优势 / 均势）→ 埋在自家判定区的雷 → 拆。
     */
    shouldRemoveLightning(game, user, target) {
      if (target && this.isJudgeHacker(target)) return false;
      if (user && this.hasAllyJudgeHack(user)) return false;
      if (!user) return false;
      return this.sideAdvantage(user) >= 0;
    }

    /**
     * ★ 拆顺类（【顺手牵羊】/【过河拆桥】）此刻有没有「该拆的牌」的目标：
     *   · 敌人 → 只认手牌区 / 装备区（绝不替他拆判定区里的乐 / 兵 / 闪电）；
     *   · 队友 → 只认判定区（帮他解控），能改判的队友（【鬼才】）不用帮；
     *     判定区里的【闪电】按局势评估（见 stealPool / shouldRemoveLightning）。
     *   一个都没有就别用这张牌 —— 宁可不用，也不拆队友的手牌。
     */
    hasStealTarget(game, player, card) {
      if (!game || typeof game.listTargets !== 'function') return false;
      const targets = game.listTargets(player, card) || [];
      return targets.some((t) => {
        const ally = this.isTeammate(player, t);
        if (ally && this.isJudgeHacker(t)) return false;
        return this.stealPool(game, player, t).length > 0;
      });
    }

    /* ---------------- 军争：不完全信息（信念推断） ----------------
     * ★ AI 与真人玩家掌握同样的信息：自己的身份、公开的主公、阵亡亮出的身份、
     *   以及场上公开可见的定向行为（谁对谁用了杀 / 敌对锦囊、谁出桃救了谁）。
     *   暗置身份在阵亡前对 AI 一律不可见 —— 所有阵营判断 / 选目标 / 求桃 /
     *   无懈 / 技能选人全部走下面的后验概率推断，而不是直接读 p.identity。
     *   2v2 / 斗地主 / 1v1 的阵容本来就是公开的，仍按真实 team 判断。
     */

    /** 公开可知的身份：自己 / 主公 / 已亮明（阵亡必亮） */
    knownRole(observer, p) {
      if (!observer || !p) return null;
      const g = this.game;
      if (!g || !g.identityMode) return p.identity || null;
      if (p === observer) return observer.identity || null;
      if (p.identity === 'lord' || p.isLord) return 'lord';
      if (p.identityRevealed) return p.identity || null;
      // ★ 只认真正阵亡的 p.dead：hp<=0 的濒死状态还没有亮身份（isDead() 把
      //   濒死也算 true，拿它当「已阵亡」会在求桃阶段泄露身份）
      if (p.dead) return p.identity || null;
      return null;
    }

    /**
     * 本局身份配置（各身份人数，公开信息 —— 只告诉「有几个」，不泄露「谁是」）：
     *   · 标准 5 / 8 人局 = SGS.Junzheng.COUNTS；
     *   · ★ 军争演武可自定义身份分布 → 按本局实际身份统计，保证 AI 的信念推断
     *     与演武摆出的配置一致（标准局结果与 COUNTS 完全相同）。
     */
    jzConfig() {
      const g = this.game;
      if (!g || !g.players) return { lord: 1, loyal: 0, rebel: 0, renegade: 0 };
      const out = { lord: 0, loyal: 0, rebel: 0, renegade: 0 };
      let allKnown = g.players.length > 0;
      g.players.forEach((p) => {
        if (!p || !Object.prototype.hasOwnProperty.call(out, p.identity)) {
          allKnown = false;
          return;
        }
        out[p.identity]++;
      });
      if (allKnown) return out;
      const conf = SGS.Junzheng && SGS.Junzheng.COUNTS &&
        SGS.Junzheng.COUNTS[g.players.length];
      if (conf) return conf;
      const n = Math.max(1, g.players.length);
      const rest = Math.max(0, n - 1);
      const renegade = rest >= 4 ? 1 : 0;
      const loyal = Math.max(0, Math.floor((rest - renegade) / 3));
      const rebel = Math.max(0, rest - renegade - loyal);
      return { lord: 1, loyal: loyal, rebel: rebel, renegade: renegade };
    }

    /**
     * ★ 对观察者 observer 的「身份后验」：对符合标准人数配置、且满足公开已知
     *   身份（自己 / 主公 / 已亮出）的所有角色分配方案做精确枚举，按公开行为
     *   线索打分（softmax）后归一化。
     *   返回 { probs:[每位角色→{lord,loyal,rebel,renegade} 概率],
     *          counts:{ lord,loyal,rebel,renegade,zhuzhong,total 期望存活数},
     *          assignments }
     * 结果按「存活 / 亮明状态 + 线索版本」缓存；玩家真实隐藏身份不参与计算。
     */
    beliefOf(observer) {
      const g = this.game;
      if (!observer || !g || !g.identityMode || !Array.isArray(g.players)) return null;
      const ps = g.players;
      const intel = g._jzIntel || { events: [], version: 0 };
      const sig = ps.map((p) => {
        if (!p) return '-';
        if (p.dead) return 'D' + (p.identity || '');
        if (p.identity === 'lord' || p.isLord) return 'L';
        if (p.identityRevealed) return 'R' + (p.identity || '');
        return '?';
      }).join(',') + '|' + (observer.identity || '') + '|' + (intel.version || 0);
      const cache = g._jzBeliefCache || (g._jzBeliefCache = {});
      const ckey = String(observer.seat != null ? observer.seat : ps.indexOf(observer));
      const hit = cache[ckey];
      if (hit && hit.sig === sig) return hit.data;

      const conf = this.jzConfig();
      const remain = {
        loyal: conf.loyal || 0, rebel: conf.rebel || 0, renegade: conf.renegade || 0
      };
      const known = {};
      const unknown = [];
      ps.forEach((p, i) => {
        const r = this.knownRole(observer, p);
        if (r) {
          known[i] = r;
          if (remain[r] != null) remain[r]--;
        } else {
          unknown.push(i);
        }
      });
      const bad = remain.loyal < 0 || remain.rebel < 0 || remain.renegade < 0 ||
        (remain.loyal + remain.rebel + remain.renegade) !== unknown.length;
      let assignments = [];
      const probs = ps.map(() => ({ lord: 0, loyal: 0, rebel: 0, renegade: 0 }));
      if (bad) {
        // 异常数据（非标准人数自测）：只按公开可知 + 未知按反贼兜底，不读暗置身份
        const roles = ps.map((p, i) => known[i] || 'rebel');
        assignments = [roles];
        roles.forEach((r, i) => { probs[i][r] = 1; });
      } else {
        const cur = {};
        const rec = (idx) => {
          if (idx === unknown.length) {
            assignments.push(ps.map((_, i) => known[i] || cur[i]));
            return;
          }
          const seat = unknown[idx];
          ['loyal', 'rebel', 'renegade'].forEach((r) => {
            if (remain[r] <= 0) return;
            remain[r]--;
            cur[seat] = r;
            rec(idx + 1);
            remain[r]++;
          });
          delete cur[seat];
        };
        rec(0);
        const events = intel.events || [];
        const aliveCount = ps.filter((p) => p && !p.dead).length;
        const idxOf = new Map();
        ps.forEach((p, i) => { if (p) idxOf.set(p, i); });
        const camp = (r) => (SGS.Junzheng && typeof SGS.Junzheng.campOf === 'function')
          ? SGS.Junzheng.campOf(r) : (r === 'lord' || r === 'loyal' ? 'lord' : r);
        const scores = assignments.map((roles) => {
          let sc = 0;
          for (const ev of events) {
            if (!ev) continue;
            const ia = idxOf.get(ev.a), ib = idxOf.get(ev.b);
            if (ia == null || ib == null) continue;
            const ra = roles[ia], rb = roles[ib];
            if (!ra || !rb) continue;
            const w = Number(ev.w) > 0 ? Number(ev.w) : 1;
            if (ev.kind === 'ally') {
              if (ra === 'renegade') {
                // 内奸非终局救主公是平衡策略，不算同阵营；救其他人极反常
                if (rb === 'lord') sc += (aliveCount > 2 ? 0.15 : -1.5) * w;
                else sc -= 1.2 * w;
              } else if (camp(ra) === camp(rb)) sc += 1.6 * w;
              else sc -= 1.2 * w;
            } else {
              // attack：同阵营不会主动攻击；敌对行为与「不同阵营」一致
              if (camp(ra) === camp(rb)) sc -= 2.4 * w;
              else if (ra === 'renegade' && rb === 'lord') {
                sc += (aliveCount <= 2 ? 1.2 : -1.6) * w;
              } else sc += 0.5 * w;
            }
          }
          return sc;
        });
        let maxSc = -Infinity;
        scores.forEach((s) => { if (s > maxSc) maxSc = s; });
        const weights = scores.map((s) => Math.exp(s - maxSc));
        let total = 0;
        weights.forEach((w) => { total += w; });
        if (!(total > 0)) { weights.fill(1); total = weights.length; }
        assignments.forEach((roles, ai) => {
          const w = weights[ai] / total;
          for (let i = 0; i < roles.length; i++) probs[i][roles[i]] += w;
        });
      }
      ps.forEach((p, i) => {
        if (!known[i]) return;
        ['lord', 'loyal', 'rebel', 'renegade'].forEach((r) => {
          probs[i][r] = known[i] === r ? 1 : 0;
        });
      });
      const counts = {
        lord: 0, loyal: 0, rebel: 0, renegade: 0, zhuzhong: 0, total: 0
      };
      ps.forEach((p, i) => {
        if (!p || p.dead) return;
        counts.total++;
        counts.lord += probs[i].lord;
        counts.loyal += probs[i].loyal;
        counts.rebel += probs[i].rebel;
        counts.renegade += probs[i].renegade;
      });
      counts.zhuzhong = counts.lord + counts.loyal;
      const data = { probs: probs, counts: counts, assignments: assignments };
      cache[ckey] = { sig: sig, data: data };
      return data;
    }

    /** 观察者眼里目标各身份的后验概率 */
    beliefProbs(observer, target) {
      const g = this.game;
      if (!g || !g.identityMode || !observer || !target) return null;
      const b = this.beliefOf(observer);
      if (!b) return null;
      const i = g.players.indexOf(target);
      return i >= 0 ? b.probs[i] : null;
    }

    /** 两名角色是否同阵营（2v2 等按真实 team；军争按观察者信念） */
    isTeammate(a, b) {
      const g = this.game;
      if (!a || !b) return false;
      if (a === b) return true;
      if (!g || !g.identityMode) {
        return !!(g && typeof g.isTeammate === 'function' && g.isTeammate(a, b));
      }
      const ra = a.identity;
      if (!ra) return false;
      if (ra === 'renegade') return false;          // 内奸没有队友
      const kb = this.knownRole(a, b);
      const camp = (r) => (SGS.Junzheng && typeof SGS.Junzheng.campOf === 'function')
        ? SGS.Junzheng.campOf(r) : r;
      if (kb) return camp(ra) === camp(kb);
      const p = this.beliefProbs(a, b);
      if (!p) return false;
      if (ra === 'rebel') return (p.rebel || 0) > 0.55;
      return ((p.lord || 0) + (p.loyal || 0)) > 0.55;
    }

    /**
     * 从 observer 视角判断两名其他角色是否像同阵营（借刀杀人挑内耗目标等）。
     * 军争按 observer 的联合后验（独立边际近似）；其他模式按真实 team。
     */
    believesAllies(observer, a, b) {
      const g = this.game;
      if (!a || !b) return false;
      if (a === b) return true;
      if (!g || !g.identityMode) {
        return !!(g && typeof g.isTeammate === 'function' && g.isTeammate(a, b));
      }
      const bels = this.beliefOf(observer);
      if (!bels) return false;
      const ia = g.players.indexOf(a), ib = g.players.indexOf(b);
      if (ia < 0 || ib < 0) return false;
      const pa = bels.probs[ia], pb = bels.probs[ib];
      const c = (r) => (r === 'lord' || r === 'loyal') ? 'lord' : r;
      let same = 0;
      ['lord', 'loyal', 'rebel', 'renegade'].forEach((r1) => {
        const p1 = pa[r1] || 0;
        if (!p1) return;
        ['lord', 'loyal', 'rebel', 'renegade'].forEach((r2) => {
          const p2 = pb[r2] || 0;
          if (p2 && c(r1) === c(r2)) same += p1 * p2;
        });
      });
      return same > 0.55;
    }

    /**
     * ★ 军争（身份局）存活身份期望计数：按观察者的后验概率求和。
     *   用于决定 AI 的进攻优先级与内奸是否出手救主公（不再透视暗置身份）。
     */
    identityCounts(observer) {
      const g = this.game;
      const c = { lord: 0, loyal: 0, rebel: 0, renegade: 0, zhuzhong: 0, total: 0 };
      if (!g || !g.identityMode || !g.players) return c;
      const b = observer ? this.beliefOf(observer) : null;
      if (b) {
        c.lord = b.counts.lord; c.loyal = b.counts.loyal;
        c.rebel = b.counts.rebel; c.renegade = b.counts.renegade;
        c.zhuzhong = c.lord + c.loyal; c.total = b.counts.total;
        return c;
      }
      // 无观察者：只统计公开身份（主公 / 已亮出）
      g.players.forEach((p) => {
        if (!p || p.dead) return;
        c.total++;
        const r = (p.identity === 'lord' || p.isLord) ? 'lord'
          : (p.identityRevealed ? p.identity : null);
        if (r && c[r] != null) c[r]++;
      });
      c.zhuzhong = c.lord + c.loyal;
      return c;
    }

    /** 内奸面对主公：是否场上仅剩自己和主公两人（其余角色全部阵亡；公开信息） */
    identityLordOnlyLeft(attacker, lord) {
      const g = this.game;
      if (!g || !g.identityMode) return true;
      const alive = (g.players || []).filter((p) => p && !p.dead);
      return alive.every((p) => p === attacker || p === lord);
    }

    /**
     * 两名角色是否敌对：
     *   · 2v2 / 斗地主 / 1v1：非同阵营即敌对；
     *   · 军争：内奸在场上除自己和主公外还有别人时，不把主公当作进攻目标；
     *     仅剩内奸与主公时才把主公视为敌人；对其他隐藏身份按观察者信念判定。
     */
    isEnemy(a, b) {
      const g = this.game;
      if (!a || !b) return false;
      if (a === b) return false;
      if (!g || !g.identityMode) return !this.isTeammate(a, b);
      if (a.identity === 'renegade') {
        if (b.identity === 'lord' || b.isLord) return this.identityLordOnlyLeft(a, b);
        return true;
      }
      return !this.isTeammate(a, b);
    }

    /**
     * ★ 军争 AI 进攻优先级（数字越小越优先；同档再按残血 / 体力上限决出）：
     *   · 内奸：反贼数 > 主忠数 → 优先反贼，其次忠臣；反贼数 < 主忠数 → 优先忠臣，
     *     其次反贼；主忠相等 → 反贼 / 忠臣同档。主公仅在只剩自己与主公时可打。
     *   · 反贼：反贼数 > 主忠数 → 其他所有阵营同档（主公 / 忠臣 / 内奸）；
     *     反贼数 ≤ 主忠数 → 优先集火主公，其次忠臣，再其次内奸。
     *   · 主公 / 忠臣：反贼数 < 主忠数 → 其他所有阵营同档（反贼 / 内奸）；
     *     反贼数 ≥ 主忠数 → 优先反贼，其次内奸。
     *   ★ 军争下 R/L 与目标身份均取 AI 的后验（含行为线索），按期望优先级加权；
     *     目标身份未知时返回各可能身份优先级的概率加权平均。
     *   非军争模式一律返回 0（保持原来的选目标顺序）。
     */
    targetPriority(player, target) {
      const g = this.game;
      if (!g || !g.identityMode || !player || !target || player === target) return 0;
      const role = player.identity;
      if (!role) return 0;
      const b = this.beliefOf(player);
      const counts = b ? b.counts : this.identityCounts(player);
      const R = counts.rebel || 0, L = (counts.lord || 0) + (counts.loyal || 0);
      const ti = g.players.indexOf(target);
      let tp = (b && ti >= 0) ? b.probs[ti] : null;
      if (!tp) {
        tp = { lord: 0, loyal: 0, rebel: 0, renegade: 0 };
        if (target.identity) tp[target.identity] = 1;
      }
      const onlyLeft = this.identityLordOnlyLeft(player, target);
      const prioOf = (tRole) => {
        if (role === 'renegade') {
          if (tRole === 'lord') return onlyLeft ? 1 : 99;
          if (tRole !== 'loyal' && tRole !== 'rebel') return 3;
          if (R > L) return tRole === 'rebel' ? 1 : 2;
          if (R < L) return tRole === 'loyal' ? 1 : 2;
          return 1;
        }
        if (role === 'rebel') {
          if (R > L) {
            return (tRole === 'lord' || tRole === 'loyal' || tRole === 'renegade') ? 1 : 3;
          }
          if (tRole === 'lord') return 1;
          if (tRole === 'loyal') return 2;
          return 3;
        }
        // 主公 / 忠臣
        if (R >= L) {
          if (tRole === 'rebel') return 1;
          if (tRole === 'renegade') return 2;
          return 3;
        }
        return (tRole === 'rebel' || tRole === 'renegade') ? 1 : 3;
      };
      let sum = 0, psum = 0;
      ['lord', 'loyal', 'rebel', 'renegade'].forEach((r) => {
        const pr = tp[r] || 0;
        if (pr <= 0) return;
        sum += pr * prioOf(r);
        psum += pr;
      });
      return psum > 0 ? sum / psum : 0;
    }

    /** 同阵营的存活队友 */
    alliesOf(player) {
      const g = this.game;
      if (!g || !g.teamMode || !g.players) return [];
      return g.players.filter((p) => p && p !== player && !p.dead &&
        !p.isDead() && this.isTeammate(player, p));
    }
    /** 敌方存活角色 */
    enemiesOf(player) {
      const g = this.game;
      if (!g || !g.players) return [];
      return g.players.filter((p) => p && p !== player && !p.dead &&
        !p.isDead() && this.isEnemy(player, p));
    }

    /**
     * ★ 处于连环状态的「友方」人数（**包含自己**）。
     *   用途：【闪电】的判定伤害是**雷电**属性，会沿铁索传给所有被连的角色 ——
     *   己方被连了两人及以上时用闪电，等于给自己埋一颗传导雷。
     *   非组队模式（1v1）里「友方」只有自己，返回 0/1。
     */
    chainedAllyCount(player) {
      if (!player) return 0;
      let n = player.chained ? 1 : 0;
      this.alliesOf(player).forEach((m) => { if (m && m.chained) n++; });
      return n;
    }

    /**
     * ★【闪电】此刻是不是「自伤牌」：敌方有改判角色（【鬼才】能把判定改成
     *   ♠2~9 劈自己），或己方已被连了两人及以上（雷电伤害会顺着铁索传开）。
     */
    lightningIsTrap(player) {
      return this.hasEnemyJudgeHack(player) || this.chainedAllyCount(player) >= 2;
    }

    /** 这名角色有没有存活的队友（2v2 / 斗地主的农民；1v1 与地主恒 false） */
    hasAliveTeammate(player) {
      return this.alliesOf(player).length > 0;
    }

    /**
     * ★（AI 优化）这张牌在**出牌阶段**是不是根本用不出去（俗称「死牌」）。
     *   用途：敌方只剩一人时，把【铁索连环】重铸换牌 —— 换掉的这张必须
     *   本来就是用不掉的牌（♣【闪】/ ♣【无懈可击】/ 打不到人的【杀】/
     *   满血时的【桃】/ 已喝过酒的【酒】/ 不满足条件的锦囊），
     *   绝不能为了重铸把 ♣【杀】、♣【桃】、♣ 装备这种好牌烧掉。
     *   ★ 与 pickTrick 的口径保持一致：AI 主动不会用的牌（自伤【闪电】、
     *     没得拆的顺手 / 顺拆、没有目标的火攻、白给对手回血的桃园）同样算死牌。
     */
    cardWastedInPlay(game, player, card) {
      if (!card) return true;
      const type = card.type;
      // 【闪】/【无懈可击】出牌阶段没有主动使用的入口
      if (type === 'shan' || type === 'wuxiekeji') return true;
      if (SGS.Cards.isSha(type)) {
        return !(typeof player.canPlaySha === 'function' && player.canPlaySha()) ||
          this.shaTargets(game, player).length === 0;
      }
      if (type === 'tao') return (player.hp || 0) >= (player.maxHp || 0);
      if (type === 'jiu') return !!player.jiuUsed;
      if (SGS.Cards.isEquip(type)) return false;        // 装备总能穿，留着
      if (!SGS.Cards.isTrick(type)) return false;
      if (!SGS.Tricks.canUse(game, player, card).ok) return true;
      if (type === 'shandian' && this.lightningIsTrap(player)) return true;
      if ((type === 'shunshou' || type === 'guohe') &&
          !this.hasStealTarget(game, player, card)) return true;
      if (type === 'huogong' && !this.huogongTargets(game, player, card).length) return true;
      if (type === 'taoyuan' && (player.hp || 0) >= (player.maxHp || 0)) return true;
      return false;
    }

    /**
     * ★（AI 优化）敌方只剩一人时，优先**重铸**【铁索连环】。
     *   只有一名敌人时连环几乎没有收益：敌人只能被连一个人（没有第二名
     *   角色可供传导），把自己连上又等于把属性伤害引回自己身上 ——
     *   不如弃掉摸一张（重铸不视为使用，不消耗出牌阶段任何次数）。
     *   · 手上有真【铁索连环】→ 直接重铸；
     *   · 【连环】（庞统）转化 → **只重铸本来就用不出去的 ♣ 牌**，
     *     ♣【杀】/♣【桃】/♣ 装备 / 能用的 ♣ 锦囊一律留着正常用。
     *   返回 `{ card, opts }` 或 null（opts 里的 skillName 让 UI 播技能语音）。
     */
    pickReforgeTiesuo(game, player) {
      if (!game || !player || !player.hand || !player.hand.length) return null;
      // 敌方存活人数必须恰好 1；一个敌人都没有（已分出胜负）也不重铸
      if (this.enemiesOf(player).length !== 1) return null;
      // ① 真【铁索连环】：直接重铸（优先用真牌，转化素材留给别处）
      const real = player.hand.find((c) => c && c.type === 'tiesuolianhuan' &&
        !this.isProtectedCard(c));
      if (real) return { card: real, opts: {} };
      // ②【连环】♣ 转化重铸：只挑「用不掉」的那张
      const sk = player.skill || {};
      const conv = (sk.conversions || []).find(
        (c) => c.to === 'tiesuolianhuan' && c.reforge);
      if (!conv || typeof player.canUseAsType !== 'function') return null;
      const card = player.hand.find((c) => c && !this.isProtectedCard(c) &&
        SGS.Cards.matchesFrom(c, conv.from) &&
        player.canUseAsType(c, 'tiesuolianhuan') &&
        this.cardWastedInPlay(game, player, c));
      if (!card) return null;
      return {
        card: card,
        opts: { skillName: conv.skill || '连环' }
      };
    }

    /**
     * ★【利驭】选牌口径（`game.pickDisposables({type:'liyu'})` 与
     *   `ui.trickZoneFilter` 共用）：吕布拿到**装备牌**时会触发「被拿牌的角色
     *   指定另一名角色，吕布视为对其使用【决斗】」—— 而对方一定会指「吕布那边
     *   的人」（见 `lvbu.pickDuelVictim`），等于替对手打自己的队友。
     *   所以**吕布有存活队友**、且目标区域里有**非装备牌**可选时，优先拿非装备牌
     *   （手牌 / 判定区）；没有非装备牌、或吕布孤军（1v1 / 斗地主地主）时照常可选。
     * @returns {Array} 收窄后的候选（顺序不变）
     */
    liyuPreferPool(game, user, entries) {
      const list = (entries || []).slice();
      if (!list.length) return list;
      if (!this.hasAliveTeammate(user)) return list;    // 孤军 → 装备照拿
      const nonEquip = list.filter((e) => !(e.card && e.card.category === 'equip'));
      return nonEquip.length ? nonEquip : list;
    }

    /**
     * ★ 这名角色有没有改判能力（司马懿【鬼才】等）。
     *   规则层统一走 SGS.Judge.canModifyJudge()，AI 只认这一个口径。
     */
    isJudgeHacker(p) {
      if (SGS.Judge && typeof SGS.Judge.canModifyJudge === 'function') {
        return SGS.Judge.canModifyJudge(p);
      }
      return !!(p && p.skill && typeof p.skill.modifyJudge === 'function');
    }

    /**
     * ★ 敌方阵营里有没有「改判」角色（司马懿【鬼才】）？
     *   【闪电】的判定牌一旦能被对手改写，就等于给自己埋雷 ——
     *   判定区里的闪电会一直传，迟早轮到自己吃 ♠2~9 的 3 点雷电伤害。
     *   判定：角色技能自带 modifyJudge，或全局注册了改判 modifier。
     */
    hasEnemyJudgeHack(player) {
      if (SGS.Judge && SGS.Judge.modifiers && SGS.Judge.modifiers.length) return true;
      return this.enemiesOf(player).some((p) => this.isJudgeHacker(p));
    }

    /**
     * ★（AI 优化）局势分：己方（自己 + 同阵营存活队友）与敌方（存活敌人）
     *   的战力差 —— 每人记「体力×2 + 手牌数 + 已装备件数」。
     *   diff > 0 己方优势，< 0 己方劣势（【闪电】/【铁索连环】按这个分档决策）。
     */
    sideStrength(player) {
      const g = this.game;
      let mine = 0, foes = 0;
      (g && g.players || []).forEach((p) => {
        if (!p || p.dead || (typeof p.isDead === 'function' && p.isDead())) return;
        const eq = p.equips ? Object.keys(p.equips).filter((k) => p.equips[k]).length : 0;
        const s = (p.hp || 0) * 2 + ((p.hand || []).length) + eq;
        if (p === player || this.isTeammate(player, p)) mine += s;
        else foes += s;
      });
      return { mine, foes, diff: mine - foes };
    }

    /** ★ 己方局势：+1 优势 / 0 均势 / -1 劣势（战力差绝对值 ≥ 2，约 1 点体力） */
    sideAdvantage(player) {
      const d = this.sideStrength(player).diff;
      if (d >= 2) return 1;
      if (d <= -2) return -1;
      return 0;
    }

    /** 己方（自己 / 队友）有没有改判角色（【鬼才】等） */
    hasAllyJudgeHack(player) {
      if (this.isJudgeHacker(player)) return true;
      return this.alliesOf(player).some((p) => this.isJudgeHacker(p));
    }

    /**
     * ★（AI 优化）【闪电】此刻值不值得放：
     *   · lightningIsTrap（敌方改判 / 己方被连 ≥2）→ 绝不使用；
     *   · 己方有改判角色（自己 / 队友有【鬼才】）→ 判定能自己控，不受局势限制；
     *   · 其余只在**己方劣势**时放雷 —— 均势 / 优势不主动往判定区里埋雷。
     */
    lightningWorthUsing(player) {
      if (this.lightningIsTrap(player)) return false;
      if (this.hasAllyJudgeHack(player)) return true;
      return this.sideAdvantage(player) < 0;
    }

    /**
     * ★（AI 优化）【铁索连环】的 AI 目标（selectTargets 的 chain 分支与
     *   pickTrick 的价值过滤共用这一口径）：
     *   · 劣势：先解开己方（含自己）的连环状态（自己 → 残血优先，最多 max 名），
     *     名额没用完再连未连环的敌人；
     *   · 优势 / 均势：只连未连环的敌人（不连自己 / 队友）；
     *   · 1v1（无队友、仅一个敌人）：保持旧口径 [自己, 敌人]（配合【火攻】自己）；
     *     劣势时先解自己的连环，其次只连敌人（不自连）。
     *   返回 [] = 这张牌此刻没有划算的用法（别用）。
     */
    tiesuoTargets(game, user, targets, max) {
      const list = (targets || []).filter((p) => p && !p.dead &&
        !(typeof p.isDead === 'function' && p.isDead()));
      if (!list.length) return [];
      const cap = Math.max(1, Number(max) || 2);
      const mateOf = (p) => p === user || this.isTeammate(user, p);
      const mates = list.filter(mateOf);
      const foes = list.filter((p) => !mateOf(p));
      const solo = mates.length <= 1 && foes.length <= 1;
      const adv = this.sideAdvantage(user);
      const foeSort = (a, b) => (this.targetPriority(user, a) - this.targetPriority(user, b)) ||
        ((a.hp || 0) - (b.hp || 0));
      const unFoes = foes.filter((p) => !p.chained).sort(foeSort);
      const picks = [];
      if (adv < 0) {
        // 劣势：先解己方连环（自己优先，其次残血），名额有余再连敌方
        const own = mates.filter((p) => p.chained)
          .sort((a, b) => ((a === user ? 0 : 1) - (b === user ? 0 : 1)) || ((a.hp || 0) - (b.hp || 0)));
        own.slice(0, cap).forEach((p) => picks.push(p));
        unFoes.slice(0, cap - picks.length).forEach((p) => picks.push(p));
      } else if (solo) {
        // 1v1 / 孤军：旧口径 [自己, 未连环的敌人]
        if (unFoes.length) { picks.push(user); picks.push(unFoes[0]); }
        else if (user.chained) picks.push(user);
      } else {
        unFoes.slice(0, cap).forEach((p) => picks.push(p));
      }
      return picks.slice(0, cap);
    }

    /** 【铁索连环】此刻有没有值得连的目标（pickTrick 的价值过滤） */
    tiesuoWorth(player, card) {
      const game = this.game;
      if (!game || !player || typeof game.listTargets !== 'function') return true;
      const probe = (card && card.type === 'tiesuolianhuan') ? card : { type: 'tiesuolianhuan' };
      const targets = game.listTargets(player, probe) || [];
      if (!targets.length) return false;
      const t = (SGS.Cards && typeof SGS.Cards.targetOf === 'function')
        ? SGS.Cards.targetOf('tiesuolianhuan') : null;
      const bonus = (typeof player.hook === 'function')
        ? (Number(player.hook('chainTargetBonus')) || 0) : 0;
      const max = ((t && t.maxTargets) || 2) + bonus;
      return this.tiesuoTargets(game, player, targets, max).length > 0;
    }

    /**
     * ★ 军争：按「这名 AI 自己掌握的信息」判断是否愿意救濒死者：
     *   · 内奸：只可能救主公（且公开信息里除自己与主公外还有别人存活）；
     *   · 反贼：只有推断对方是反贼（同阵营后验 > 0.55）时才救；
     *   · 主公 / 忠臣：只有推断对方属于主忠阵营时才救。
     *   不再直接读被救者的暗置 identity —— 与玩家一样靠公开身份 + 行为线索。
     */
    shouldRescue(savior, dying) {
      const g = this.game;
      if (!savior || !dying || savior === dying) return false;
      if (!g || !g.identityMode) {
        return !!(g && typeof g.isTeammate === 'function' && g.isTeammate(savior, dying));
      }
      const role = savior.identity;
      if (role === 'renegade') {
        if (this.knownRole(savior, dying) === 'lord') {
          // ★ 只统计真正未阵亡（p.dead）的其他角色：此时 dying 正在濒死，
          //   hp<=0 但还没阵亡（isDead() 会把濒死算成 true，不能拿来数）
          const others = (g.players || []).filter((p) => p && p !== savior && p !== dying &&
            !p.dead);
          return others.length > 0;
        }
        return false;
      }
      const p = this.beliefProbs(savior, dying);
      if (!p) return false;
      if (role === 'rebel') return (p.rebel || 0) > 0.55;
      return ((p.lord || 0) + (p.loyal || 0)) > 0.55;
    }

    /**
     * ★ 濒死求桃：只有队友（军争为「推断为队友」）才救。
     *   返回实体【桃】；没有 / 不愿救 → null。
     */
    saveBrink(savior, dying) {
      if (!savior || !dying || !this.game || !this.game.teamMode) return null;
      if (dying.hp > 0 || dying.dead || dying === savior) return null;
      // ★ 军争：按 AI 掌握的公开信息 + 行为线索推断，不透视暗置身份
      if (!this.shouldRescue(savior, dying)) return null;
      const real = (savior.hand || []).find((c) => c && c.type === 'tao');
      if (real) return real;
      // ★ 转化的【桃】也是【桃】（【龙魂】♥ 当【桃】）：
      //   没有真桃时用一张可转化的牌救队友，规则层按【桃】结算。
      const conv = this.pickConverted(savior, 'brink', 'tao');
      return conv ? conv.card : null;
    }

    /** 出牌阶段 */
    async playPhase(player) {
      const g = this.game;

      // ★（AI 优化）云外镜：专属出牌阶段控制器（技能引擎 ↔ 用牌 交替，见
      //   playYunwaijing）。决策口径全在角色文件 yunwaijing.js 的规划器
      //   SGS.YunWaiJingAI —— 这里不再走下面通用的「吃桃 → 装备 → 锦囊 → 杀」
      //   节奏（云外镜的吃桃时机、镜转 / 相生 / 净空 / 皆空连锁都由它算）。
      if (SGS.YunWaiJingAI && typeof player.hasSkill === 'function' &&
          player.hasSkill('镜转')) {
        await this.playYunwaijing(player);
        return;
      }

      // ★（AI 优化）沮授：专属出牌阶段控制器（渐营链规划，见 playJushou）。
      //   渐营的出牌顺序直接决定本阶段摸几张：规划器 SGS.JuShouAI.nextAction
      //   在「此刻所有能用的牌」里挑最接得上上一张的那张 → 一轮一轮执行。
      if (SGS.JuShouAI && typeof player.hasSkill === 'function' &&
          player.hasSkill('渐营')) {
        await this.playJushou(player);
        return;
      }

      // ★（AI 优化）吕蒙：专属出牌阶段控制器（克己 / 勤学 / 博图 规划，见
      //   playLvmeng）。通用节奏「有杀必出」会让他永远拿不到克己、觉醒不了：
      //   规划器 SGS.LvMengAI.nextAction 自己决定出哪张、要不要收手。
      if (SGS.LvMengAI && typeof player.hasSkill === 'function' &&
          player.hasSkill('克己')) {
        await this.playLvmeng(player);
        return;
      }

      // ★（AI 优化）鬼金羊：专属出牌阶段控制器（长星时机 ↔ 用牌 交替，见
      //   playGuijinyang）。通用节奏会在出牌阶段一开始就发长星、把满是价值
      //   的黑牌一起弃光；规划器 SGS.GuiJinYangAI.longxingPlan 先算收益 −
      //   成本，再决定「立刻发 / 先用牌再用剩余黑牌发 / 不发」。
      //   （longxing 子开关关闭时走通用流程 → 旧占位 aiChoice / 目标选择。）
      if (SGS.GuiJinYangAI && SGS.GuiJinYangAI.enabled('longxing') &&
          typeof player.hasSkill === 'function' && player.hasSkill('长星')) {
        await this.playGuijinyang(player);
        return;
      }

      // 0) 一次性主动技（【涅槃】）：角色文件自己决定时机，规则层走统一入口
      //    ★ aiLast：**手牌无可使用时才发动**的主动技 —— 【涅槃】（弃光三个
      //      区域再重来）、【翦灭】（弃牌比大小）都属于「先把能用的牌都用掉
      //      才划算」，记下来留到出牌阶段末尾（第 10 步）再发动。
      //    ★【三陈】：弃牌类型均不同时技能「视为未发动」，同回合可以接着发动
      //      （角色文件里先自己、再队友），所以这里改成小循环而不是只问一次；
      //      限一次 / 限定技用完后 canUseSkillAction 会变 false，循环自然结束。
      //    ★ aiAfterEquip：**等装备牌用完之后**才发动的主动技（【结姻】）——
      //      先把手里的装备穿起来，再把装备区里用不上的那件送给队友。
      //    ★ aiAfterCards：**牌用到无可用时**才发动的主动技（【晏如】）——
      //      留到第 11 步；发动完再回头打一轮牌，然后接着问第二次。
      let deferredAction = null;
      for (let step = 0; step < 4; step++) {
        const action = SGS.availableSkillActions(player, 'play', g).find((a) => {
          if (a.aiAfterEquip) return false;      // 留到第 2.5 步
          if (a.aiAfterCards) return false;      // 留到第 11 步
          const name = typeof a.aiChoice === 'function'
            ? a.aiChoice(g, player, 'play') : a.name;
          return name === a.name;
        });
        if (!action) break;
        if (action.aiLast) { deferredAction = action.name; break; }
        const done = await g.useSkillAction(player, action.name, 'play');
        if (g.over) return;
        // 取消 / 没有合法目标（done === false）→ 再试也是白问，直接收手；
        // 用完还有效（【三陈】视为未发动）→ 继续下一轮。
        if (done === false) break;
        if (!SGS.canUseSkillAction(player, action.name, 'play', g)) break;
        await SGS.sleep(200);
      }

      // 0.5) ★（AI 优化）【破竹】：时机 = 「【三陈】之后、开始用牌之前」。
      //      先手一刀【出其不意】把伤害打出去，再按正常顺序用牌；
      //      三陈刚把手牌整理过，素材/目标都最合适。
      await this.usePozhu(player);
      if (g.over || player.dead) return;

      // 1)~9) 用牌：吃桃 → 装备 → 锦囊 → 转化 → 出杀。
      //       ★ 抽成 useCards()，让 aiAfterCards 类技能（【晏如】）能
      //       「牌用到无可用 → 发动技能 → 再打一轮牌」，见第 11 步。
      await this.useCards(player);

      // 9.6) ★（AI 优化）【吴苋·移荣】：牌打到无可用之后再评估一次 ——
      //      手牌降下来就摸回上限（摸 → 上限-1）、有溢出就弃掉最没用的
      //      抬上限（弃 → 上限+1），为【贵相】瞄准 5/6 档；发动后重跑
      //      useCards 把新摸到的牌用掉，再评估（每出牌阶段限两次）。
      await this.useWuxianYirong(player);
      if (g.over || player.dead) return;

      // 10) 末尾一次性主动技（【涅槃】）：牌都打完了再弃光重来，
      //     否则刚摸到的三张会跟着被弃掉。
      if (deferredAction && !g.over && !player.dead &&
          SGS.canUseSkillAction(player, deferredAction, 'play', g)) {
        await g.useSkillAction(player, deferredAction, 'play');
      }

      // 11) aiAfterCards：**牌用到无可用时才发动**的主动技（【晏如】）。
      //     发动后（摸牌 / 弃牌改变了手牌）回到第 1~9 步再打一轮牌，然后
      //     再问一次 —— 费祎「奇偶各一次」因此会分成两次、隔着用牌发动：
      //     先用牌用到无可用 → 晏如一次 → 再用牌用到无可用 → 晏如第二次。
      for (let round = 0; round < 3; round++) {
        if (g.over || player.dead) return;
        const action = SGS.availableSkillActions(player, 'play', g).find((a) => {
          if (!a.aiAfterCards) return false;
          const name = typeof a.aiChoice === 'function'
            ? a.aiChoice(g, player, 'play') : a.name;
          return name === a.name;
        });
        if (!action) break;
        const done = await g.useSkillAction(player, action.name, 'play');
        if (g.over || done === false) break;
        await SGS.sleep(200);
        await this.useCards(player);
      }
    }

    /**
     * ★（AI 优化）【吴苋·移荣】：出牌阶段的补牌 / 滤牌 / 手牌上限规划。
     *   出牌前由通用 step 0 主动技循环经 aiChoice 触发；用牌后由这里接手
     *   （牌打完手牌变少 → 移荣摸回上限；有溢出 → 弃掉最没用的抬上限）。
     *   每次发动后重跑 useCards 把新摸到的牌用掉，再重新评估（每出牌阶段
     *   最多两次，yirongCount 由 skill.onPlayPhaseStart 复位）。
     *   决策口径全在角色文件 wuxian-zu.js（aiChoice → aiWantYirong →
     *   planYirong：长期档位规划 —— 5 档成对引擎、第 5 阶段（原弃牌）能升
     *   6 就单弃升 6 解锁第 6 阶段出牌、6 档单摸回 5、L < 4 一律升档、≥7 降回）。
     *   ★ 弃牌方向（手牌 > 上限）：step 0 先不发动，useCards 按 aiHandFloor
     *     的保留线（手牌上限+1）把牌用到只剩这么多就收手，再由这里带
     *     `{afterCards:true}` 发动 —— 只弃 1 张最没用的牌就抬上限。
     *   ★ 成对补牌 / 换牌（同一出牌阶段连发两发，见 planYirong）：第二发紧跟
     *     第一发打完（内层循环），整组完成后才回到 useCards。
     */
    async useWuxianYirong(player) {
      const g = this.game;
      if (!g || !player || player.dead || g.over) return;
      if (typeof player.hasSkill !== 'function' || !player.hasSkill('移荣')) return;
      for (let guard = 0; guard < 4; guard++) {
        if (g.over || player.dead) return;
        if (!SGS.canUseSkillAction(player, '移荣', 'play', g)) return;
        const action = SGS.findSkillAction(player, '移荣', 'play', g);
        if (!action || typeof action.aiChoice !== 'function') return;
        // ★ afterCards：本次在 useCards 之后问 → 所有档位照常判断
        if (!action.aiChoice(g, player, 'play', { afterCards: true })) return;
        // ★ 成对连发要原子完成：发完一发先别再问一次，还要连发就立刻打第二发
        //   （不插 useCards —— 否则手牌一变就凑不成对，上限会停在半路）。
        //   整组（1~2 发）打完再接着用牌。
        for (let round = 0; round < 3; round++) {
          const done = await g.useSkillAction(player, '移荣', 'play');
          if (g.over || player.dead || done === false) return;
          await SGS.sleep(200);
          if (g.over || player.dead) return;
          if (SGS.canUseSkillAction(player, '移荣', 'play', g) &&
              action.aiChoice(g, player, 'play', { afterCards: true })) continue;
          break;
        }
        await this.useCards(player);
      }
    }

    /**
     * ★（AI 优化）云外镜：专属出牌阶段控制器 ——「用牌 ↔ 技能引擎」交替。
     *   通用 AI 的节奏（吃桃 → 装备 → 锦囊 → 杀）对云外镜不成立：
     *     · 吃【桃】会改体力 = 改【净空】的 X、还会触发【相生】→ 时机归专属
     *       规划器管（useCards 经 skill.aiSkipTao 跳过两步自动吃桃）；
     *     · 【净空】弃光手牌再摸 X 张 → 动手前先把手里能用的牌用掉（装备 /
     *       杀 / 锦囊），摸到的新牌接着用 → 技能与用牌必须交替；
     *     · 【镜转】/【相生】/【皆空】/【净空】是一串互相咬合的连锁，每一步
     *       都由 yunwaijing.js 的规划器（SGS.YunWaiJingAI.nextAction，
     *       3 回合前瞻）现算。
     *   循环：useCards 用牌 → useYunwaijing 连续执行技能动作（镜转 / 净空 /
     *   吃桃 / 火攻自己）直到计划首步不是这些；任一环节又摸了牌就再来一轮，
     *   两头都没动作才收手。
     */
    async playYunwaijing(player) {
      const g = this.game;
      if (!g || !player || player.dead || g.over) return;
      for (let round = 0; round < 6; round++) {
        if (g.over || g.aborted || player.dead) return;
        await this.useCards(player);                    // ① 先把能用的牌用掉
        if (g.over || g.aborted || player.dead) return;
        const acted = await this.useYunwaijing(player); // ② 技能引擎
        if (g.over || g.aborted || player.dead) return;
        if (!acted) return;                             // ③ 没有技能动作 → 出牌阶段结束
      }
      // 兜底：循环跑满 6 轮 → 把最后摸到、还没用的牌打完
      if (!g.over && !g.aborted && !player.dead) await this.useCards(player);
    }

    /**
     * ★ 云外镜的技能引擎执行端：按 SGS.YunWaiJingAI.nextAction 一步一算，
     *   连续执行到计划首步不是技能动作为止（返回是否执行过至少一步）。
     *     · kind 'J' → 镜转（useSkillAction 走统一入口，相生由 runXiangSheng 问 AI）
     *     · kind 'K' → 净空（目标在 runJingKong 的 AI 分支里取 jingKongTarget）
     *     · kind 'T' → 吃桃（手牌里的实体【桃】；回血后会触发相生的 AI 决策）
     *     · kind 'F' → 火攻自己（chosenTargets 直接指定自己；AI 火攻规则本来
     *                  只允许「2 血以上且连环」才烧自己，这里绕过选目标）
     */
    async useYunwaijing(player) {
      const g = this.game;
      const YWJ = SGS.YunWaiJingAI;
      if (!YWJ || !g || !player || g.over || g.aborted || player.dead) return false;
      if (typeof player.hasSkill !== 'function' || !player.hasSkill('镜转')) return false;
      let acted = false;
      for (let guard = 0; guard < 12; guard++) {
        if (g.over || g.aborted || player.dead) break;
        const act = YWJ.nextAction(g, player);
        if (!act) break;
        if (act.kind === 'K') {
          // ★（AI）净空要「弃置所有手牌」→ 发动前先把手里能用的牌用出去，
          //   只留最后 1 张当发动条件（useCards 的保留线 handFloor 在计划首步
          //   是净空时恰好留 1 张）。镜转摸到的一把新牌同理：先打牌再净空。
          //   用牌可能改体力（桃）→ 规划重算，下一步听新计划。
          await this.useCards(player);
          if (g.over || g.aborted || player.dead) break;
          if (player.hand.length <= 0) break;
          const act2 = YWJ.nextAction(g, player);
          if (!act2) break;
          if (act2.kind !== 'K') continue;
        }
        if (act.kind === 'J' || act.kind === 'K') {
          if (!SGS.canUseSkillAction(player, act.name, 'play', g)) break;
          const done = await g.useSkillAction(player, act.name, 'play');
          if (g.over || g.aborted || player.dead) break;
          if (done === false) break;
          acted = true;
        } else if (act.kind === 'T') {
          if (!act.card || (player.hand || []).indexOf(act.card) < 0) break;
          const before = player.hp;
          await g.useTao(player, act.card);
          if (g.over || g.aborted) break;
          if (player.hp <= before) break;   // 没吃进去（无效 / 被改判）→ 别原地打转
          acted = true;
        } else if (act.kind === 'F') {
          if (!act.card || (player.hand || []).indexOf(act.card) < 0) break;
          // ★ 安全阀：火攻自己的**实际**伤害（藤甲火焰 +1、白银狮子封顶 1、护甲先吃）
          //   必须小于当前体力 —— 否则会把自己打濒死，不做
          //   （规划器已经按这个口径算过，这里再拦一道，防中途装备变化）
          const E = SGS.Equipment || {};
          let fd = 1 + (typeof E.fireDamageBonus === 'function'
            ? Math.max(0, Number(E.fireDamageBonus(player)) || 0) : 0);
          if (typeof E.damageCap === 'function') {
            const cap = Number(E.damageCap(player));
            if (isFinite(cap) && fd > cap) fd = cap;
          }
          if (fd - Math.min(Math.max(0, player.armor || 0), fd) >= player.hp) break;
          const ok = await SGS.Tricks.use(g, player, act.card, { chosenTargets: [player] });
          if (!ok) break;
          acted = true;
        } else break;
        await SGS.sleep(180);
      }
      return acted;
    }

    /**
     * ★（AI 优化）用牌保留线：角色技能可在 action 上声明
     *   `aiHandFloor(game, player)` → 返回手牌数下限（0 = 不保留）。
     *   AI.useCards 用牌时若「再用掉 n 张手牌会跌破下限」就收手，把牌留给
     *   技能（吴苋【移荣】弃牌方向：把牌用到手牌上限+1 张就停，再弃 1 张
     *   抬上限，而不是提前把还能用的牌一起弃掉）。
     */
    aiHandFloor(player) {
      const g = this.game;
      if (!g || !player || player.dead) return 0;
      if (typeof SGS.availableSkillActions !== 'function') return 0;
      let floor = 0;
      const acts = SGS.availableSkillActions(player, 'play', g) || [];
      for (const a of acts) {
        if (!a || typeof a.aiHandFloor !== 'function') continue;
        const f = Number(a.aiHandFloor(g, player)) || 0;
        if (f > floor) floor = f;
      }
      // ★ 兜底：专属 AI 的保留线（云外镜【镜转】/【净空】）—— 镜转用过之后
      //   「镜转」action 不可用、挂钩会拿不到；只要云外镜还在场就问一次，
      //   别让 useCards 把手牌用光（空手发动不了净空）。
      if (floor <= 0 && SGS.YunWaiJingAI &&
          typeof SGS.YunWaiJingAI.handFloor === 'function' &&
          typeof player.hasSkill === 'function' && player.hasSkill('镜转')) {
        floor = Math.max(0, Number(SGS.YunWaiJingAI.handFloor(g, player)) || 0);
      }
      return floor;
    }

    /**
     * ★【沮授】专属出牌阶段控制器：渐营「同花色 / 同点数」链排序。
     *   循环问 SGS.JuShouAI.nextAction「下一步出哪张」，执行完再问，直到没得打；
     *   每步都重新看手牌（渐营 / 无中摸到的新牌立刻参与下一步打分）。
     *   规划器没覆盖的收尾（丈八蛇矛、铁索重铸等通用流程）交回 useCards 兜底。
     */
    async playJushou(player) {
      const g = this.game;
      const JS = SGS.JuShouAI;
      // 进度指纹：手牌 / 本阶段用牌记录 / 渐营·酒·杀的次数 / 装备区 —— 任何一步
      // 生效都会变。没变 = 规则层没接受这一步（选不到目标等）→ 收手交回通用流程。
      const sig = () => [
        (player.hand || []).length, (player.playLog || []).length,
        player.jianyingUsed ? 1 : 0, player.jiuUsed ? 1 : 0, player.shaUsed || 0,
        Object.keys(player.equips || {}).filter((k) => player.equips[k]).length
      ].join(':');
      for (let step = 0; step < 40; step++) {
        if (g.over || g.aborted || player.dead) return;
        const act = JS.nextAction(g, player, this);
        if (!act) break;
        const before = sig();
        await this.useJushouAction(player, act);
        if (sig() === before) break;
        await SGS.sleep(240);
      }
      if (!g.over && !g.aborted && !player.dead) await this.useCards(player);
    }

    /** 执行 SGS.JuShouAI.nextAction 给出的一个动作；返回是否真的执行了 */
    async useJushouAction(player, act) {
      const g = this.game;
      if (!act || !act.card) return false;
      switch (act.kind) {
        case 'tao':
          await g.useTao(player, act.card);
          return true;
        case 'equip':
          await g.useEquip(player, act.card);
          return true;
        case 'trick':
          return !!(await SGS.Tricks.use(g, player, act.card));
        case 'jiu':
          await g.useJiu(player, act.card);
          return true;
        case 'sha':
          await g.useSha(player, act.card, undefined, null);
          return true;
        case 'convert':
          return !!(await g.useConvertedBasic(player, act.material, act.type));
        default:
          return false;
      }
    }

    /**
     * ★【吕蒙】专属出牌阶段控制器：克己 / 勤学 / 博图 三个开关。
     *   · 先发动主动技（勤学觉醒后的【攻心】：看手牌、不花手牌）；
     *   · 再循环问 SGS.LvMengAI.nextAction「下一步用哪张 / 是否收手」：
     *       - 勤学保留线：手牌已够 体力 + 2 时不打到线以下（规划器直接不返回）；
     *       - 杀开关：手牌超上限时先不出杀（保克己），除非能斩杀；
     *       - 博图花色：缺的花色优先用 / 铁索重铸。
     *   · 每步用手牌 id 串 / 装备数做进度指纹，动作前后没变 = 规则层没接受
     *     → 收手（不调用 useCards 兜底：通用流程「有杀必出」会绕过克己开关）。
     */
    async playLvmeng(player) {
      const g = this.game;
      if (!g || !player || player.dead || g.over) return;
      const LM = SGS.LvMengAI;
      // 0) 主动技（☆攻心）：觉醒后出牌阶段限一次
      for (let round = 0; round < 2; round++) {
        if (g.over || g.aborted || player.dead) return;
        const action = SGS.availableSkillActions(player, 'play', g).find((a) => {
          if (a.aiAfterEquip || a.aiAfterCards || a.aiLast) return false;
          const name = typeof a.aiChoice === 'function'
            ? a.aiChoice(g, player, 'play') : a.name;
          return name === a.name;
        });
        if (!action) break;
        const done = await g.useSkillAction(player, action.name, 'play');
        if (g.over || g.aborted || player.dead) return;
        if (done === false) break;
        if (!SGS.canUseSkillAction(player, action.name, 'play', g)) break;
        await SGS.sleep(200);
      }
      // 1)~) 用牌：每步重新问规划器
      const sig = () => (player.hand || [])
        .map((c) => String(c && c.id)).join(',') + '|' +
        Object.keys(player.equips || {}).filter((k) => player.equips[k]).length;
      for (let step = 0; step < 30; step++) {
        if (g.over || g.aborted || player.dead) return;
        const act = LM.nextAction(g, player, this);
        if (!act) break;
        const before = sig();
        const ok = await this.useLvmengAction(player, act);
        if (!ok) break;
        if (sig() === before) break;
        await SGS.sleep(240);
      }
    }

    /**
     * ★（AI 优化）鬼金羊：专属出牌阶段控制器（长星时机 ↔ 用牌 交替）。
     *   规划器 SGS.GuiJinYangAI.longxingPlan 给出时机：
     *     · now   —— 救回被翻面的友方 / 自己，或敌方目标收益已覆盖当前黑牌
     *                成本：先发长星（新摸的 2 张马上能接着用），再走通用 useCards；
     *     · defer —— 黑牌此刻还有用牌价值：先 useCards 兑现，再用剩余黑牌
     *                （多为用不出去的死牌 / 超出杀次数的杀）重评，够赚就发长星
     *                并接着把新摸的牌用掉；
     *     · null  —— 本轮不发，照常 useCards。
     *   「发不发 / 选谁」始终由 pickLongxingTarget 统一裁决（usable 与
     *   runChangxing 内都调它），这里只管时机与顺序。
     */
    async playGuijinyang(player) {
      const g = this.game;
      const GJ = SGS.GuiJinYangAI;
      if (!g || !player || player.dead || g.over || g.aborted) return;
      const plan = (GJ && typeof GJ.longxingPlan === 'function')
        ? GJ.longxingPlan(g, player) : null;
      const cast = async () => {
        if (!SGS.canUseSkillAction(player, '长星', 'play', g)) return false;
        const ok = await g.useSkillAction(player, '长星', 'play');
        if (g.over || g.aborted || player.dead) return false;
        return ok !== false;
      };
      // ① 立即发动：救回翻面友方 / 自己；或收益已覆盖当前黑牌成本
      if (plan && plan.when === 'now') {
        await cast();
        if (g.over || g.aborted || player.dead) return;
        await this.useCards(player);
        return;
      }
      // ② 先用牌兑现黑牌价值（defer：先保护 1 张「长星燃料」不被 useCards 用掉，
      //    保证牌用完后还有黑牌可发长星 —— 选最不值得现在打出去的那张）
      let fuelId = null;
      if (plan && plan.when === 'defer' && typeof GJ.longxingFuel === 'function') {
        const fuel = GJ.longxingFuel(g, player);
        if (fuel && !player.dead) fuelId = String(fuel.id);
      }
      this._protectCardId = fuelId;
      try {
        await this.useCards(player);
      } finally {
        this._protectCardId = null;
      }
      if (g.over || g.aborted || player.dead) return;
      // ③ 牌用到无可用后：剩余黑牌多是死牌 / 超额杀，重评长星；发了再把新摸的用掉
      if (plan && plan.when === 'defer' &&
          GJ && typeof GJ.pickLongxingTargetNow === 'function' &&
          GJ.pickLongxingTargetNow(g, player)) {
        const ok = await cast();
        if (g.over || g.aborted || player.dead) return;
        if (ok) await this.useCards(player);
      }
    }

    /** 执行 SGS.LvMengAI.nextAction 给出的一个动作；返回是否真的执行了 */
    async useLvmengAction(player, act) {
      const g = this.game;
      if (!act || !act.card) return false;
      switch (act.kind) {
        case 'tao':
          await g.useTao(player, act.card);
          return true;
        case 'equip':
          await g.useEquip(player, act.card);
          return true;
        case 'trick':
          return !!(await SGS.Tricks.use(g, player, act.card));
        case 'jiu':
          await g.useJiu(player, act.card);
          return true;
        case 'sha':
          await g.useSha(player, act.card, undefined, null);
          return true;
        case 'reforge':
          if (typeof g.reforge !== 'function') return false;
          await g.reforge(player, act.card, act.opts || {});
          return true;
        default:
          return false;
      }
    }

    /**
     * 出牌阶段的「用牌」部分（原第 1~9 步）：吃桃 / 装备（含 2.5 步的
     * aiAfterEquip 主动技）/ 锦囊 / 各种转化 / 出杀。
     * ★ 抽成独立方法是为了让 aiAfterCards 类技能（【晏如】）能反复调用它：
     *   牌用到无可用 → 发动技能 → 再打一轮牌 → 再问一次。
     */
    async useCards(player) {
      const g = this.game;

      // ★（AI 优化）用牌保留线：角色技能可在 action 上声明 aiHandFloor
      //   （吴苋【移荣】弃牌方向：手牌用到上限+1 就收手，留给移荣只弃 1 张
      //   抬上限）。hold = 0 无限制；canUse(n) = 再主动用掉 n 张手牌后
      //   手牌数仍不低于保留线才允许用。
      const hold = this.aiHandFloor(player);
      const canUse = (n) => hold <= 0 ||
        ((player.hand || []).length - (n || 1)) >= hold;

      // ★（AI 优化）魔吕布·罡拳「抢跑」（见 tryGangquanRush / SGS.MoLvBuAI）：
      //   进阶段「上一张是炁」的状态还在 → 趁早把火杀打出去；或者手里有「炁」
      //   牌能铺垫（炁酒 / 炁桃 / 炁装备 / 炁锦囊）→ 先打它再接火杀。
      //   不然第 1 步吃桃、第 2 步装备、第 3 步锦囊、第 4 步酒都会把状态冲掉。
      if (SGS.MoLvBuAI && typeof player.hasSkill === 'function' &&
          player.hasSkill('罡拳') && canUse(1)) {
        await this.tryGangquanRush(player);
        if (g.over || player.dead) return;
      }

      // 1) 受伤就吃桃（满血不吃）；★【龙魂】没有真【桃】时可用 ♥ 当【桃】
      //    ★ 吃桃不受用牌保留线（canUse）限制：回血优先于存牌升上限
      // ★ 云外镜：吃桃时机由专属规划器管（skill.aiSkipTao）→ 两步自动吃桃都跳过
      const skipTao = !!(player.skill && typeof player.skill.aiSkipTao === 'function' &&
        player.skill.aiSkipTao(g, player));
      let guard = 0;
      while (!skipTao && player.hp < player.maxHp && guard++ < 10) {
        // ★【百出】新组合的【桃】优先吃
        const tao = this.pickNewComboFirst(player, player.findByType('tao'));
        const converted = tao ? null : this.pickConverted(player, 'play', 'tao');
        if (!tao && !converted) break;
        if (tao) {
          await g.useTao(player, tao);
        } else {
          await g.useTao(player, converted.card, {
            asName: '桃', skillName: player.skill.name
          });
        }
        await SGS.sleep(350);
        if (g.over) return;
      }

      // 2) 装备：四件都是锁定技，装上立即生效；优先填还没有装备的空槽
      //    （诸葛连弩能解除杀次数限制，所以要在出杀之前挂上）。
      //    ★ 三条主动换装例外（攒够杀的连弩 / 低于半血的【白银狮子】）见
      //      pickEquipCard 的注释。
      guard = 0;
      while (guard++ < 6) {
        const card = this.pickEquipCard(player);
        if (!card || !canUse(1)) break;
        await g.useEquip(player, card);
        await SGS.sleep(280);
        if (g.over) return;
      }

      // 2.5) 装备用完之后的主动技（【结姻】）：
      //      先把可以穿的装备都穿上（当回合立刻生效），再把装备区里
      //      「队友缺的那一件」置入队友装备区（自己还能靠【枭姬】摸两张）。
      for (let step = 0; step < 2; step++) {
        if (!canUse(1)) break;
        const action = SGS.availableSkillActions(player, 'play', g).find((a) => {
          if (!a.aiAfterEquip) return false;
          const name = typeof a.aiChoice === 'function'
            ? a.aiChoice(g, player, 'play') : a.name;
          return name === a.name;
        });
        if (!action) break;
        const done = await g.useSkillAction(player, action.name, 'play');
        if (g.over) return;
        if (done === false) break;
        // ★（AI 优化）【结姻】发动之后立刻补穿装备：
        //   结姻可能把装备区的牌送给队友（槽位空出来）、也可能靠【枭姬】
        //   摸到新装备 —— 手上这些「装备区缺的那一件」当回合就穿上，
        //   别一路攥到弃牌阶段。口径与第 2 步完全一致（pickEquipCard）。
        let reequip = 0;
        while (reequip++ < 4) {
          const eq = this.pickEquipCard(player);
          if (!eq || !canUse(1)) break;
          await g.useEquip(player, eq);
          await SGS.sleep(240);
          if (g.over) return;
        }
        if (!SGS.canUseSkillAction(player, action.name, 'play', g)) break;
        await SGS.sleep(200);
      }

      // 2.8) ★（AI 优化）敌方只剩一人：先把【铁索连环】重铸换掉。
      //      连环只能在多名角色之间传导伤害，单敌人时几乎没有收益；
      //      重铸不视为使用、不占用任何次数，还能换一张可能更好的牌。
      //      （【连环】转化只重铸本来用不掉的 ♣ 牌，详见 pickReforgeTiesuo）
      guard = 0;
      while (guard++ < 3 && typeof g.reforge === 'function') {
        const pick = this.pickReforgeTiesuo(g, player);
        if (!pick) break;
        await g.reforge(player, pick.card, pick.opts);
        await SGS.sleep(300);
        if (g.over) return;
      }

      // 3) 用锦囊：无中生有 > 火攻 > 借刀杀人 > 桃园结义 > 顺手牵羊 >
      //    过河拆桥 > 决斗 > 万箭齐发 > 南蛮入侵。guard 兜底防止连环摸牌拖长出牌阶段。
      guard = 0;
      while (guard++ < 12) {
        const card = this.pickTrick(g, player);
        if (!card || !canUse(1)) break;
        const ok = await SGS.Tricks.use(g, player, card);
        if (!ok) break;
        await SGS.sleep(350);
        if (g.over) return;
      }

      // 3.2) ★（AI 优化）顺来的牌当回合就用掉。
      //      【顺手牵羊】可能顺来【诸葛连弩】/【桃】这类「本该在第 1~2 步用」
      //      的牌，那两步已经过去了 —— 不补这一轮就会攥在手里到弃牌阶段。
      //      只补「吃桃 / 穿装备」：锦囊由第 3 步的循环自动重挑，
      //      杀 / 酒在第 4~5 步，都会自然用掉。
      //      ★ 口径与第 1~2 步完全一致（pickEquipCard / useTao），
      //        所以不会违背角色自己的出牌策略（♥ 冻结、连弩优先等）。
      guard = 0;
      while (!skipTao && guard++ < 6 && player.hp < player.maxHp) {
        const tao = this.pickNewComboFirst(player, player.findByType('tao'));
        if (!tao) break;
        await g.useTao(player, tao);
        await SGS.sleep(300);
        if (g.over) return;
      }
      guard = 0;
      while (guard++ < 6) {
        const card = this.pickEquipCard(player);
        if (!card || !canUse(1)) break;
        await g.useEquip(player, card);
        await SGS.sleep(280);
        if (g.over) return;
      }

      // 3.5)【连环】：♣ 牌（含装备区）当【铁索连环】使用，走真锦囊同一个入口
      if (canUse(1) && (player.skill.conversions || []).some((c) => c.to === 'tiesuolianhuan')) {
        const conv = this.pickConverted(player, 'play', 'tiesuolianhuan');
        if (conv) {
          const asCard = Object.assign({}, conv.card, {
            type: 'tiesuolianhuan', name: '铁索连环', viaSkill: true
          });
          if (SGS.Tricks.canUse(g, player, asCard).ok) {
            await SGS.Tricks.use(g, player, asCard, {
              realCard: conv.card, asName: '铁索连环', asType: 'tiesuolianhuan',
              skillName: '连环'
            });
            await SGS.sleep(350);
            if (g.over) return;
          }
        }
      }

      // 3.8) ★（AI 优化）魔吕布·罡拳「抢跑」第二次：装备 / 锦囊都打完后再看一眼 ——
      //      最后一张用的是「炁」（新穿的炁装备 / 用掉的炁锦囊 / 摸到再用的炁牌）→
      //      直接装备当火杀；或者手里还剩能用出去的「炁」牌 → 先铺垫再火杀。
      //      赶在第 4 步喝酒 / 第 5 步出杀之前：抢掉出杀次数之前把火杀打出去。
      if (SGS.MoLvBuAI && typeof player.hasSkill === 'function' &&
          player.hasSkill('罡拳') && canUse(1)) {
        await this.tryGangquanRush(player);
        if (g.over || player.dead) return;
      }

      // 4) 出杀前喝【酒】：本回合限一次，为下一张【杀】伤害 +1。
      //    ★ 必须先确认这张杀真的能打出去：坐骑 / 武器会改变距离，
      //      防具也可能让杀完全无效。打不到就不喝，否则 jiuBuff 会在
      //      回合重置时被清空，白白浪费一张【酒】。
      //    ★ 多刀 + 多杀时酒要留给**最后一张**（见 shouldJiuBeforeSha）：这里
      //      只处理「现在就喝」的情况，留给最后一张的那次由第 5 步循环补。
      if (canUse(1) && this.shouldJiuBeforeSha(g, player)) {
        const jiu = this.pickJiu(player);
        if (jiu) {
          await g.useJiu(player, jiu);
          await SGS.sleep(300);
          if (g.over) return;
        }
      }

      // 5) 能落地才出杀（张飞 / 诸葛连弩 上限为 Infinity，会一直出到没牌）。
      //    每次循环重新预检：出掉一张杀后，剩下的牌可能全被防具挡下，
      //    或目标已阵亡，此时应立刻收手而不是空转 guard 次。
      guard = 0;
      while (guard++ < 20 && canUse(1)) {
        const card = this.pickUsableSha(g, player);
        if (!card) break;
        // ★ 酒留给最后一张：轮到「打完这张之后再没有能落地的【杀】」时补喝
        //   （酒 + 杀共吃掉 2 张手牌，保留线要放得下两张）
        if (canUse(2) && this.shouldJiuBeforeSha(g, player)) {
          const jiu = this.pickJiu(player);
          if (jiu) {
            await g.useJiu(player, jiu);
            await SGS.sleep(300);
            if (g.over) return;
          }
        }
        await g.useSha(player, card, undefined, null,
          this.bihunAiMode(player) ? { friendly: true } : undefined);
        await SGS.sleep(400);
        if (g.over) return;
      }

      // 6)【丈八蛇矛】：普通杀都打完后，还有出杀次数、两张以上手牌、
      //    且存在距离内目标时，把两张手牌当【杀】继续用。
      //    ★ 还有能落地的真【杀】时不用丈八（性价比低，且会白扔两张牌）；
      //      转化前逐对试算颜色，跳过会被【仁王盾】/【藤甲】完全无效的组合。
      //    AI 不需要点武器栏，直接调用与玩家同一个 Game.useZhangbaSha() 入口。
      guard = 0;
      while (guard++ < 8 && SGS.Equipment && SGS.Equipment.hasZhangba(player) &&
             player.canPlaySha() && player.hand.length >= 2 && canUse(2) &&
             this.shaTargets(g, player).length > 0) {
        if (this.pickUsableSha(g, player)) break;   // 真杀能打 → 先打真杀
        const pair = this.pickZhangbaCards(g, player);
        if (!pair) break;                            // 所有组合都被防具挡下 → 不浪费牌
        await g.useZhangbaSha(player, pair);
        await SGS.sleep(400);
        if (g.over) return;
      }

      // 7)【龙魂】♦ 当火【杀】：真杀与丈八都用完后，仍有出杀次数且手里
      //    有 ♦ 牌时补一刀。转化杀带火焰伤害，能破【藤甲】并按火焰结算，
      //    因此预检时用「火杀」的属性去查目标防具。
      guard = 0;
      while (guard++ < 8 && canUse(1) && player.canPlaySha() &&
             this.shaTargets(g, player).length > 0) {
        const converted = this.pickConverted(player, 'play', 'sha');
        if (!converted || !converted.conversion.asType ||
            converted.conversion.adjacentOnly) break;  // 只认带属性牌型的转化；罡拳另走 useGangquan
        const c = converted.card;
        const eff = {
          type: converted.conversion.asType,
          damageType: SGS.Cards.damageTypeOf({ type: converted.conversion.asType }),
          color: c.color, suit: c.suit
        };
        if (!this.shaTargets(g, player).some((t) => this.shaLandsOn(player, t, eff))) break;
        await g.useSha(player, c, true, null, {
          convertTo: converted.conversion.asType,
          skillName: player.skill.name
        });
        await SGS.sleep(400);
        if (g.over) return;
      }

      // 8)【火计】红色手牌当【火攻】：目标有手牌且合法性通过才用，
      //    转化牌只用于目标判定，飞牌 / 弃置仍用原来那张红色牌。
      //    放在锦囊循环之后、出杀之前，避免占掉真锦囊的优先顺序。
      if (SGS.Tricks && typeof SGS.Tricks.use === 'function' &&
          (player.skill.conversions || []).some((c) => c.to === 'huogong')) {
        guard = 0;
        while (guard++ < 4 && !g.over && canUse(2)) {
          const conv = this.pickConverted(player, 'play', 'huogong');
          if (!conv) break;
          const asCard = Object.assign({}, conv.card, {
            type: 'huogong', name: '火攻'
          });
          if (!SGS.Tricks.canUse(g, player, asCard).ok) break;
          // ★ 合法目标先按 AI 口径过一遍（火攻自己只有「体力 ≥ 2 且连环」才允许），
          //   一个都没有 → 这张牌没法用，收手（1v1 / 2v2 同一口径）。
          const ts = this.huogongTargets(g, player, asCard);
          if (!ts.length) break;
          if (!this.bihunAiMode(player) && g.teamMode && !ts.some((t) => this.isEnemy(player, t))) break;
          // ★ 火攻的后续结算要先「展示目标一张手牌」再「弃置一张同色手牌」
          //   才能造成伤害：发动后若手里一张牌都不剩，等于白扔一张素材。
          //   所以按「付掉素材后还剩几张手牌」判：素材来自手牌就减 1，
          //   来自装备区则手牌数不变。剩 0 张 → 不发动。
          const materialInHand = (player.hand || []).indexOf(conv.card) >= 0;
          const handLeft = (player.hand || []).length - (materialInHand ? 1 : 0);
          if (handLeft < 1) break;
          const ok = await SGS.Tricks.use(g, player, asCard, {
            realCard: conv.card, asName: '火攻', asType: 'huogong',
            skillName: '火计'
          });
          if (!ok) break;
          await SGS.sleep(350);
        }
      }

      // 9)【渐营】出牌阶段限一次，把一张牌当「任意一张基本牌」使用。
      //    由角色文件的 basicChoice() 挑牌型，走与玩家同一个入口；
      //    优先挑手里价值最低的一张当素材，不要把高价值锦囊 / 桃浪费掉。
      if (!player.jianyingUsed && canUse(1) && typeof g.useConvertedBasic === 'function' &&
          player.skill && typeof player.skill.basicChoice === 'function' &&
          player.hand.length > 1) {
        const type = player.skill.basicChoice(g, player);
        if (type) {
          const material = this.pickJianyingMaterial(player);
          if (material) {
            await g.useConvertedBasic(player, material, type);
            await SGS.sleep(350);
          }
        }
      }

      // 9.5)【罡拳】（魔吕布）：上一张使用牌为「炁」→ 装备牌当火【杀】打相邻敌人；
      //      否则 → 锦囊牌当【决斗】。每次只走一步，循环里按最新上一张牌切换分支。
      if (!g.over && !player.dead && canUse(1)) await this.useGangquan(player);
    }

    /**
     * ★（AI 优化）魔吕布·罡拳「抢跑」：把「上一张是炁 → 装备牌当火杀」的窗口
     *   从 useCards 末尾（9.5）提到最前面 —— 通用流程第 1 步吃桃、第 2 步穿装备、
     *   第 3 步锦囊、第 4 步喝酒都会改写 player.lastUsedWasQi，等走到 9.5 时机
     *   早没了（同种子实测：阶段开始已可火杀的 46 次里只打出来 3 次）。
     *   每一步都问 SGS.MoLvBuAI.nextAction：
     *     · 已满足火杀（lastUsedWasQi = true）→ 用「机会成本最低的装备」打火杀；
     *     · 还没满足、但手里有「炁」牌可当触发牌（炁酒 > 炁桃 > 炁装备 > 炁锦囊）
     *       → 先把它打出去（状态翻成「上一张 = 炁」），下一拍自动接火杀；
     *     · 邻座有队友也照打：评估 敌方期望 − 队友误伤期望 − 素材代价 ≥ 阈值 才打。
     *   由 useCards 开头（吃桃前）与出杀之前各调用一次；9.5 的 useGangquan 兜底。
     */
    async tryGangquanRush(player) {
      const g = this.game;
      const M = SGS.MoLvBuAI;
      if (!M || !g || !player || player.dead || g.over) return;
      if (typeof player.hasSkill !== 'function' || !player.hasSkill('罡拳')) return;
      const sig = () => [player.lastUsedWasQi ? 1 : 0, (player.hand || []).length,
        player.shaUsed || 0, player.hp || 0, player.jiuUsed ? 1 : 0,
        player.jiuBuff ? 1 : 0].join(',');
      for (let guard = 0; guard < 6; guard++) {
        if (g.over || player.dead) return;
        const act = M.nextAction(g, player, this);
        if (!act) return;
        const before = sig();
        if (act.kind === 'huosha') {
          const ok = await g.useSha(player, act.mat, true, null, {
            convertTo: 'huosha', skillName: '罡拳', adjacentOnly: true
          });
          if (!ok) return;
        } else if (act.kind === 'jiu') {
          await g.useJiu(player, act.card);
        } else if (act.kind === 'tao') {
          await g.useTao(player, act.card);
        } else if (act.kind === 'equip') {
          await g.useEquip(player, act.card);
        } else if (act.kind === 'trick') {
          const ok = await SGS.Tricks.use(g, player, act.card);
          if (!ok) return;
        } else return;
        await SGS.sleep(360);
        if (g.over || player.dead) return;
        if (sig() === before) return;    // 状态没变 → 收手，防止空转
      }
    }

    /**
     * ★【罡拳】收尾（步骤 9.5）：通用牌都打完后按 player.lastUsedWasQi 走对应分支。
     *   真正「抢跑」的部分在 useCards 开头 / 出杀前的 tryGangquanRush；这里兜底。
     *   口径统一交给 SGS.MoLvBuAI（魔吕布角色文件）：
     *     · 火杀 → fireAction：相邻每个目标按命中概率算期望，邻座有队友时
     *       比较「敌方收益 vs 队友掉血代价 + 素材代价」，净收益够才打；
     *     · 决斗 → duelAction：只打杀数不高于我方的敌人（对手先出杀），素材不花
     *       顺手 / 过河 / 乐 / 兵粮 / 无中 / 无懈 这些高价值锦囊，炁锦囊优先
     *       （决斗完 lastUsedWasQi 还是 true → 还能接火杀）。
     */
    async useGangquan(player) {
      const g = this.game;
      const M = SGS.MoLvBuAI;
      if (!M || !g || !player || player.dead || g.over) return;
      if (typeof player.hasSkill !== 'function' || !player.hasSkill('罡拳')) return;
      for (let guard = 0; guard < 4; guard++) {
        if (g.over || player.dead) return;
        if (player.lastUsedWasQi) {
          // —— 装备牌当火【杀】（相邻角色全部成为目标，不再二选一）——
          const f = M.fireAction(g, player, this);
          if (!f) return;
          const ok = await g.useSha(player, f.mat, true, null, {
            convertTo: 'huosha', skillName: '罡拳', adjacentOnly: true
          });
          if (!ok) return;
          await SGS.sleep(380);
          continue;
        }
        // —— 锦囊牌当【决斗】——
        const d = M.duelAction(g, player, this);
        if (!d) return;
        const asCard = Object.assign({}, d.mat, {
          type: 'juedou', name: '决斗', viaSkill: true
        });
        if (!SGS.Tricks.canUse(g, player, asCard).ok) return;
        const ok = await SGS.Tricks.use(g, player, asCard, {
          realCard: d.mat, asName: '决斗', asType: 'juedou',
          skillName: '罡拳', chosenTargets: [d.target]
        });
        if (!ok) return;
        await SGS.sleep(380);
      }
    }

    /**
     * 【渐营】素材牌：优先挑「当前手里最没用」的一张（与 pickDiscards 同口径），
     * 保证不会把刚摸到的锦囊 / 桃 / 酒当素材白白转化掉。
     */
    pickJianyingMaterial(player) {
      const ids = this.pickDiscards(player, Math.min(1, player.hand.length));
      return ids.length ? player.hand.find((c) => c.id === ids[0]) : null;
    }

    /**
     * ★【渐营】的「上一张使用的牌」：返回 {suit, rank}，没有该技能 /
     *   本阶段还没出过牌 → null。用于出牌时的排序偏好。
     */
    jianyingKey(player) {
      const sk = player && player.skill;
      if (!sk || String(sk.titles || '').indexOf('渐营') < 0) return null;
      const log = player.playLog;
      if (!log || !log.length) return null;
      const last = log[log.length - 1] || {};
      const suit = last.suit || '';
      const rank = last.rank ? String(last.rank) : '';
      return (suit || rank) ? { suit: suit, rank: rank } : null;
    }

    /** 这张牌能否触发【渐营】（与上一张同花色或同点数） */
    jianyingHit(player, card) {
      const key = this.jianyingKey(player);
      if (!key || !card) return false;
      if (key.suit && card.suit === key.suit) return true;
      if (key.rank && card.rank != null && String(card.rank) === key.rank) return true;
      return false;
    }

    /** 张华 AI【弼昏】限制期：剑合循环后仍持有【弼昏】（未被穿屋失去） */
    bihunAiMode(player) {
      const g = this.game;
      return !!(g && typeof g.bihunAiRestrict === 'function' &&
        g.bihunAiRestrict(player));
    }

    /**
     * 【弼昏】限制期锦囊可用性过滤：
     *   · 不使用 AOE（all / all-others：南蛮、万箭、桃园、五谷）；
     *   · 其他锦囊必须有「队友或自己」合法目标（借刀需两名目标组合均非敌方），
     *     绝不为打敌方而使用。
     */
    bihunTrickWorth(game, player, card) {
      if (!game || !player || !card || !SGS.Cards) return false;
      const mode = SGS.Cards.targetOf(card.type).mode;
      if (mode === 'all' || mode === 'all-others') return false;
      if (SGS.Tricks && typeof SGS.Tricks.canUse === 'function' &&
          !SGS.Tricks.canUse(game, player, card).ok) return false;
      if (mode === 'self') return true;
      const list = (typeof game.listTargets === 'function')
        ? game.listTargets(player, card) : [];
      const nonFoe = (p) => (typeof game.bihunNonFoe === 'function'
        ? game.bihunNonFoe(player, p)
        : !!(p === player || (this.isTeammate(player, p) && !this.isEnemy(player, p))));
      if (mode === 'borrow') {
        for (const first of list) {
          if (!nonFoe(first)) continue;
          const secs = game.listTargets(first, { type: 'sha' }, 'sha').filter(nonFoe);
          if (secs.length) return true;
        }
        return false;
      }
      return list.some((t) => t && nonFoe(t));
    }

    /**
     * ★ 此刻「值得用」的锦囊候选（未排序、未做 canUse 校验）。
     *   抽出来给沮授的渐营链规划器用：它要在多张锦囊里挑「最接得上」的那张，
     *   需要看到整份候选名单，而不是 pickTrick 返回的第一张。
     */
    trickCandidates(game, player) {
      const team = !!(game && game.teamMode);
      const bihun = this.bihunAiMode(player);
      return player.hand
        .filter((c) => SGS.Cards.isTrick(c.type))
        // 规则上桃园结义全场满血也能用；AI 只是「自己满血时不白白送回血」
        // 的决策（会连对手一起治），不影响 canUse() 的合法性判定。
        // ★ 2v2：自己满血但队友受伤时仍可开（价值由 taoyuanWorthForTeam 判）。
        .filter((c) => bihun || team || !(c.type === 'taoyuan' && player.hp >= player.maxHp))
        // ★ 张华【弼昏】限制期：不走常规打敌方价值判断，改走弼昏专用过滤
        //   （不用 AOE；只挑有队友/自己合法目标的锦囊）。
        .filter((c) => bihun ? this.bihunTrickWorth(game, player, c)
          : (!team || this.trickWorthForTeam(game, player, c)))
        // ★ 云外镜：开【桃园结义】前先看会不会把自己回进死区（1/4 → 2/4，
        //   M = 2h：镜转调不动体力 / 相生不触发 / 净空 d = 0）→ 宁可不开。
        //   1v1 不走 trickWorthForTeam，所以这条单独放在这里（两种模式都管）。
        .filter((c) => bihun || c.type !== 'taoyuan' || !this.ywjTaoyuanTrap(player))
        // ★ 敌方有司马懿（【鬼才】可改判）时绝不使用【闪电】：判定牌能被改成
        //   ♠2~9，电死的是自己。
        // ★ 己方（含自己）已被连了两人及以上时也不用：闪电判定造成的是
        //   **雷电**伤害，会沿铁索把伤害传导给所有被连的友方。
        // ★ 其余按局势：己方有改判角色（自己 / 队友有【鬼才】）不受限；
        //   否则只在己方劣势时放雷（见 lightningWorthUsing）。
        .filter((c) => !(c.type === 'shandian' && !this.lightningWorthUsing(player)))
        // ★（AI 优化）【铁索连环】：没有划算的目标（优势时敌方都已连环 /
        //   劣势时己方都解开了）就不用 —— 别白扔一张牌（见 tiesuoTargets）。
        .filter((c) => bihun || c.type !== 'tiesuolianhuan' || this.tiesuoWorth(player, c))
        // ★ 神赵云【龙魂】：♥ 牌少于三张时锁在手里当【桃】，不当锦囊用掉
        .filter((c) => !this.heartBlocked(player, c))
        // ★ 拆顺类：目标身上没有「该拆的牌」时不用（1v1 同样适用）——
        //   敌人只有判定区的牌、队友只有非判定区的牌，都算没得拆。
        .filter((c) => bihun || (c.type !== 'shunshou' && c.type !== 'guohe') ||
          this.hasStealTarget(game, player, c))
        // ★【火攻】：没有合法目标（敌方全没手牌、自己又不能烧）时不用 ——
        //   1v1 同样适用，旧版会退化成「烧自己」。
        .filter((c) => bihun || c.type !== 'huogong' ||
          this.huogongTargets(game, player, c).length > 0);
    }

    /** 选一张此刻确实可用的锦囊（已过目标 / 距离校验） */
    pickTrick(game, player) {
      // ★ 数值越大越晚用。【借刀杀人】/【铁索连环】价值最低 —— 收益依赖
      //   别人的手牌 / 站位，AI 一律放到所有锦囊的最后才考虑。
      const priority = {
        wuzhong: 0, wugufengdeng: 0.5, huogong: 0.6,
        lebusishu: 0.9, bingliangcunduan: 0.95, shandian: 1,
        taoyuan: 1, shunshou: 2, guohe: 3,
        juedou: 4, wanjian: 5, nanman: 6,
        jiedaosharen: 8, tiesuolianhuan: 8.5
      };
      const list = this.trickCandidates(game, player)
        .filter((c) => !this.isProtectedCard(c))
        // ★【渐营】：能接上「上一张牌」花色 / 点数的锦囊优先，先把摸牌链跑起来
        .sort((a, b) => {
          const ja = this.jianyingHit(player, a) ? 0 : 1;
          const jb = this.jianyingHit(player, b) ? 0 : 1;
          if (ja !== jb) return ja - jb;
          return (priority[a.type] ?? 9) - (priority[b.type] ?? 9);
        });
      // ★（AI 优化）费祎【和衷】：手里挂有「大于 X / 小于 Y」参照点数时，把「多结算」
      //   机会优先留给高价值锦囊，并可推迟铁索 / 借刀等低收益锦囊偷吃加成（决策口径
      //   全在 feiyi.js 的 SGS.FeiYiAI；返回 undefined = 未启用，走下方通用逻辑）。
        if (SGS.FeiYiAI && typeof SGS.FeiYiAI.pickTrick === 'function' &&
            typeof player.hasSkill === 'function' && player.hasSkill('和衷')) {
        const fyCard = SGS.FeiYiAI.pickTrick(game, player, this);
        if (fyCard !== undefined) return fyCard || null;
      }
      return list.find((c) => SGS.Tricks.canUse(game, player, c).ok) || null;
    }

    /**
     * ★ 2v2 锦囊价值判断：不伤害队友、不为难队友，只对敌人用。
     *   · 单体伤害 / 拆牌类：至少有一名敌方合法目标才用（顺手 / 过河在
     *     只剩队友可指时直接放弃，绝不拆自己人）；
     *   · 群体伤害（万箭 / 南蛮）：队友会被打到且血少 / 无响应牌时不用；
     *   · 桃园结义：己方缺的血多于敌方才用（否则等于替对手回血）。
     */
    trickWorthForTeam(game, player, card) {
      const single = ['huogong', 'juedou', 'shunshou', 'guohe', 'jiedaosharen',
        'lebusishu', 'bingliangcunduan'];
      if (single.indexOf(card.type) >= 0) {
        // ★（AI 优化）顺手牵羊 / 过河拆桥：只打「真的有该拆的牌」的目标 ——
        //   敌人只拆手牌 / 装备区（不替他拆判定区里的乐 / 兵 / 闪电），
        //   队友只拆判定区（帮他解控；能改判的队友【鬼才】不用帮）。
        //   一个符合条件的目标都没有 → 宁可不用这张牌。
        if (card.type === 'shunshou' || card.type === 'guohe') {
          return this.hasStealTarget(game, player, card);
        }
        // ★【火攻】：自己只有「体力 ≥ 2 且连环」时才算合法目标（见
        //   huogongTargets），所以敌方没手牌时也不会退化成烧自己。
        const targets = card.type === 'huogong'
          ? this.huogongTargets(game, player, card)
          : game.listTargets(player, card);
        return targets.some((t) => this.isEnemy(player, t));
      }
      if (card.type === 'wanjian' || card.type === 'nanman') {
        return this.aoeWorthForTeam(game, player, card);
      }
      if (card.type === 'taoyuan') return this.taoyuanWorthForTeam(game, player);
      // 无中生有 / 五谷丰登 / 铁索连环 / 闪电：默认可用
      return true;
    }

    /** 群体伤害是否划算：队友会被打且没有自保能力时放弃 */
    aoeWorthForTeam(game, player, card) {
      const reason = card.type === 'wanjian' ? '万箭齐发' : '南蛮入侵';
      const need = card.type === 'wanjian' ? 'shan' : 'sha';
      let mates = this.alliesOf(player)
        .filter((m) => !(SGS.Equipment && SGS.Equipment.blocksAOE(m, reason)));
      // ★ 军争内奸：场上还有别人时把主公当「不能误伤的人」——主公会被打死 /
      //   没有响应牌时同样不用群体伤害锦囊；仅剩自己和主公时才可放心用。
      if (game && game.identityMode && player && player.identity === 'renegade') {
        const lord = (game.players || []).find((p) => p && p.identity === 'lord' &&
          !p.dead && !(typeof p.isDead === 'function' && p.isDead()));
        if (lord && !this.identityLordOnlyLeft(player, lord) &&
            !(SGS.Equipment && SGS.Equipment.blocksAOE(lord, reason))) {
          mates = mates.concat([lord]);
        }
      }
      if (!mates.length) return true;
      return mates.every((m) => {
        if (m.hp <= 1) return false;                    // 队友会被打死 → 不用
        const hand = m.hand || [];
        return hand.some((c) => need === 'shan'
          ? (typeof m.canUseAsShan === 'function' && m.canUseAsShan(c))
          : (typeof m.canUseAsSha === 'function' && m.canUseAsSha(c)));
      });
    }

    /**
     * ★ 云外镜开【桃园结义】会不会把自己回进死区：
     *   M = 2(h + 1)（1/4 → 2/4、6/3 → 6/4 …）—— 死区里镜转调不动体力、
     *   相生不触发、净空 d = 0，只能靠桃 / 挨打 / 浮生脱身 → 不开桃园。
     *   反例：4/2（已在死区）→ 4/3，是脱身，不拦。
     */
    ywjTaoyuanTrap(player) {
      if (!player || !SGS.YunWaiJingAI || typeof player.hasSkill !== 'function' ||
          !player.hasSkill('镜转')) return false;
      const h = player.hp || 0, M = player.maxHp || 0;
      return h < M && M === 2 * (h + 1);
    }

    /** 桃园结义：己方缺失体力总和 > 敌方时才用；云外镜不想被回进死区 */
    taoyuanWorthForTeam(game, player) {
      // ★ 云外镜：桃园回血也会改自己的体力 —— 1/4 回成 2/4 正好落进死区
      //   （M = 2h：镜转调不动体力、相生不触发、净空 d = 0）→ 宁可不开。
      if (this.ywjTaoyuanTrap(player)) return false;
      let ally = 0, foe = 0;
      (game.players || []).forEach((p) => {
        if (!p || p.dead || p.isDead()) return;
        const miss = Math.max(0, (p.maxHp || 0) - (p.hp || 0));
        if (this.isTeammate(player, p)) ally += miss;
        else foe += miss;
      });
      return ally > foe;
    }

    /** 选一张能当【杀】的牌：杀家族（普通杀 / 火杀 / 雷杀）优先，其次技能转化牌 */
    pickSha(player) {
      const list = player.hand.filter((c) => player.canUseAsSha(c));
      const score = (c) => (SGS.Cards.isSha(c.type) ? 0 : 1);
      list.sort((a, b) => score(a) - score(b));
      return list[0] || null;
    }

    /**
     * ★【火攻】烧自己是否划算：只有「体力 ≥ 2 且自己处于连环状态」才允许 ——
     *   火攻自己是为了配合【铁索连环】把属性伤害传导给敌人；血不满 2 点
     *   烧自己可能直接被打进濒死，连环也没连上时纯属自残。
     */
    canHuogongSelf(player) {
      return !!(player && (player.hp || 0) >= 2 && player.chained);
    }

    /**
     * ★【火攻】的合法目标（AI 口径）：在 `Game.listTargets` 的基础上按上面
     *   那条口径把自己剔掉。返回空数组 = 这张【火攻】没有合法目标，别用。
     */
    huogongTargets(game, player, card) {
      if (!game || !player || typeof game.listTargets !== 'function') return [];
      const probe = card && card.type === 'huogong'
        ? card : { type: 'huogong', name: '火攻' };
      const list = game.listTargets(player, probe, 'huogong') || [];
      if (this.bihunAiMode(player)) {
        // 【弼昏】限制期火攻：只看非敌方目标（队友优先、其次自己由 selectTarget 排序）
        return list.filter((t) => (typeof game.bihunNonFoe === 'function')
          ? game.bihunNonFoe(player, t)
          : (t === player || this.isTeammate(player, t)));
      }
      return list.filter((t) => t !== player || this.canHuogongSelf(player));
    }

    /**
     * 本回合该装哪张装备（返回牌，或 null 表示不装了）。
     *   默认口径：只填空槽 —— 装上就是收益，不折腾已经挂着的装备。
     *   三条「主动换装」的例外（与「只填空槽」冲突时以例外为准）：
     *   ① 【诸葛连弩】：手里攒着两张以上【杀】（或张春华 / 沮授这类靠连弩
     *      多刀的角色）时，连弩的价值远高于现有武器 → 直接顶掉；
     *   ② 【白银狮子】：体力低于一半时，用一张手牌里的防具顶掉它 ——
     *      失去白银狮子回 1 点体力，换上的防具通常也更耐用；
     *   ③ 神赵云：♥ 牌少于三张时 ♥ 装备锁在手里当【桃】，不装上。
     */
    pickEquipCard(player) {
      if (!player || !player.hand) return null;
      const equips = player.equips || {};
      const own = player.hand.filter((c) => SGS.Cards.isEquip(c.type))
        .filter((c) => !this.heartBlocked(player, c))
        .filter((c) => !this.isProtectedCard(c));
      if (!own.length) return null;

      const equipped = equips.weapon;
      const cross = own.find((c) => c.type === 'zhugeliannu');
      if (cross && !(equipped && equipped.type === 'zhugeliannu')) {
        // 手里的【杀】够多 → 连弩就是本回合的爆发点（不计被 ♥ 锁住的杀）
        const shaInHand = (player.hand || []).filter((c) =>
          c && SGS.Cards.isSha(c.type) && !this.heartBlocked(player, c)).length;
        const seeker = SGS.Equipment && SGS.Equipment.wantsCrossbow &&
          SGS.Equipment.wantsCrossbow(player);
        if (shaInHand >= 2 || seeker) return cross;
      }

      // ★【白银狮子】：体力低于一半（hp × 2 < maxHp）时换一张手牌里的防具，
      //   顺手把「失去白银狮子回复 1 点体力」赚下来。手牌里的另一张白银狮子
      //   也照换不误 —— 白得多回 1 点体力。
      const armor = equips.armor;
      if (armor && armor.type === 'baiyinshizi' &&
          (player.hp || 0) * 2 < (player.maxHp || 0)) {
        const armors = own.filter((c) => SGS.Equipment.slotOf(c.type) === 'armor');
        if (armors.length) {
          return armors.find((c) => c.type !== 'baiyinshizi') || armors[0];
        }
      }
      const slotOf = SGS.Equipment.slotOf;
      const empty = own.filter((c) => !equips[slotOf(c.type)]);
      if (empty.length) return this.pickNewComboFirst(player, empty);
      // ★（AI 优化）【百出】新组合装备牌：装备槽已满也优先顶掉一件来触发
      //   【百出】记录新组合（本回合还要用的【诸葛连弩】不让位）。
      const crossbowNeeded = !!(equipped && equipped.type === 'zhugeliannu' &&
        (((player.hand || []).filter((c) => c && SGS.Cards.isSha(c.type) &&
          !this.heartBlocked(player, c)).length >= 2) ||
          (SGS.Equipment && SGS.Equipment.wantsCrossbow &&
            SGS.Equipment.wantsCrossbow(player))));
      const fresh = own.filter((c) => this.baichuNewCombo(player, c) &&
        !(crossbowNeeded && slotOf(c.type) === 'weapon'));
      if (fresh.length) return fresh[0];
      // ★【张松·强识】：本阶段摸牌类别 = 装备牌 → 同槽「多余装备」也放行
      //   （装 1 张 + 强识摸 1 张 = 不亏牌）。只换不比自己身上差的那件
      //   （同名 / 品质 ≥ / 连弩特例 / 低血换白银狮子：见 SGS.ZhangSongAI.surplusEquip）。
      if (player.qiangshiCategory === 'equip' && SGS.ZhangSongAI &&
          typeof SGS.ZhangSongAI.surplusEquip === 'function') {
        const sur = SGS.ZhangSongAI.surplusEquip(this.game, player, own);
        if (sur) return sur;
      }
      return null;
    }

    /**
     * 当前所有「【杀】能打到的合法目标」。
     * 直接复用 Game.listTargets(..., 'sha')，与真实出杀走的是同一套判定：
     * 座位距离 + 目标身上的 +1 马 + 自己身上的 -1 马 + 武器攻击范围，
     * 也覆盖将来扩展到多人局的情况。传 'sha' 作为 asType，龙胆把【闪】
     * 当【杀】时也会按【杀】的目标规则算，而不是牌面【闪】的 self。
     */
    shaTargets(game, player) {
      if (!game || typeof game.listTargets !== 'function') return [];
      const all = game.listTargets(player, { type: 'sha' }, 'sha');
      // ★ 张华【弼昏】限制期：杀只以队友（非敌方）为目标，绝不指定敌方
      if (this.bihunAiMode(player)) {
        return all.filter((t) => t && t !== player &&
          this.isTeammate(player, t) && !this.isEnemy(player, t));
      }
      // ★ 2v2：只把敌人当作【杀】的合法目标 —— 打到队友等于自伤，
      //   距离内没有敌人时宁可不出杀（宁缺毋滥）。
      if (game.teamMode) return all.filter((t) => this.isEnemy(player, t));
      return all;
    }

    /**
     * 这张杀打到该目标会不会被防具完全无效（连闪都不用问、不造成伤害）。
     * ★【朱雀羽扇】：普通【杀】可改为火【杀】，AI 会发动该「可以」技能，
     *   所以预检时按火杀属性查防具 —— 否则对手装藤甲时，AI 会误以为
     *   普通杀打不出去而不喝【酒】、不出杀，白白浪费进攻机会。
     * ★【青釭剑】：锁定技无视目标防具，任何杀都能落地。
     */
    shaLandsOn(player, target, card) {
      if (SGS.Equipment && SGS.Equipment.ignoresArmor(player)) return true;
      const eff = (card.type === 'sha' && SGS.Equipment &&
                   SGS.Equipment.weaponFlag(player, 'zhuque'))
        ? Object.assign({}, card, { damageType: 'fire' }) : card;
      return !(SGS.Equipment && SGS.Equipment.blockingArmor(target, eff));
    }

    /**
     * 「可以」类装备技能的 AI 决策（八卦阵 / 朱雀羽扇 / 寒冰剑）。
     * 八卦阵判定免费，朱雀羽扇改火杀对藤甲目标能破防，一律发动。
     * ★ 寒冰剑：能弃两张牌时才发动（比 1 点伤害划算）；只有一张可弃时
     *   宁可照常造成伤害，避免用 1 点伤害换 1 张牌。
     *   ★ 酒杀 / 加伤杀（本次伤害 ≥ 2）一律不发动 —— 2 点伤害 > 弃两张牌。
     */
    async askOptional(player, opts) {
      opts = opts || {};
      // ★【吕蒙·克己】：平时默认跳过弃牌；只有「弃掉超限的那几张正好能把
      //   本回合弃牌堆凑齐四花色、换一个博图额外回合」时才放弃（见 kejiSkip）。
      if (opts.name === '克己' && SGS.LvMengAI &&
          typeof SGS.LvMengAI.kejiSkip === 'function') {
        return !!SGS.LvMengAI.kejiSkip(this.game, player);
      }
      // ★【借刀杀人】被迫对**队友**使用【杀】：不发动任何额外有害 / 干扰效果
      //   （青龙偃月刀连续杀、贯石斧强命、麒麟弓拆坐骑、雌雄双股剑、
      //     朱雀羽扇改火杀、寒冰剑拆牌…）—— 让队友安心出一张【闪】抵消。
      if (opts.friendly) return false;
      if (opts.context === 'hanbing') {
        // ★ 这次【杀】能造成 1 点以上伤害（opts.dmg ≥ 2，Game 传的是
        //   shaDamagePreview 的**实际预计伤害**：含酒 / 无双 / 藤甲 / 古锭刀 /
        //   咆哮 / 玉清 / 破军 / 狂魔，白银狮子封顶）→ 不发动寒冰剑：
        //   弃两张牌换 2 点及以上伤害不划算（用户口径 2026-12-28）。
        if ((opts.dmg || 1) >= 2) return false;
        // 直接看「这次杀指定的目标」有几张可弃牌，多人局也不会被别人干扰
        const t = opts.target;
        const n = (t && SGS.Zones) ? SGS.Zones.disposable(t).length : 0;
        return n >= 2;
      }
      return true;
    }

    /**
     * 这张锦囊对目标是否「有害」（用于组队 / 斗地主的无懈决策）。
     * ★ 第二个参数是「牌名兜底」：转化使用的锦囊（【破竹】→【出其不意】）
     *   在某些旧调用点会把**素材牌**当 card 传进来（type 仍是杀 / 闪），
     *   只看 type 会把【出其不意】误判成「无害牌」，进而对敌人打出的
     *   「有益牌」逻辑出手，等于替敌人挡了自己的伤害。牌名兜底堵住这条。
     */
    harmfulTrick(card, cardName) {
      const list = ['wanjian', 'nanman', 'juedou', 'huogong', 'chubuyi',
        'shunshou', 'guohe', 'lebusishu', 'bingliangcunduan', 'jiedaosharen',
        // ★ 铁索本身不掉血，但「被连住」等于把属性伤害放大到自己身上，
        //   对目标方是明确的负面效果。缺了它，己方 AI（如神赵云）会把
        //   「队友对敌方用的铁索」当成有益锦囊去【无懈可击】抵消 —— 帮了敌人。
        'tiesuolianhuan'];
      if (card && list.indexOf(card.type) >= 0) return true;
      const name = String(cardName || (card && (card.asName || card.name)) || '');
      return !!name && ['出其不意', '万箭齐发', '南蛮入侵', '决斗', '火攻', '顺手牵羊',
        '过河拆桥', '乐不思蜀', '兵粮寸断', '借刀杀人', '铁索连环'].indexOf(name) >= 0;
    }

    /**
     * 无懈响应：手里有【无懈可击】就使用（包括抵消别人的无懈）。
     * 「本轮不使用」只给玩家侧作为省时按钮，AI 不做整体放弃。
     */
    askWuXie(player, opts) {
      const g = this.game;
      // ★【闪电】是一张「害处记在判定区主人身上」的延时锦囊：它会沿座次
      //   一路传递，原使用者（card.delayedSource）早已不是关键，只看
      //   「现在闪电在谁的判定区（opts.target）」属于敌方还是我方。
      //   所以不套用下面「不对自己使用的牌无懈」「队友出的牌算配合」两条
      //   豁免（自己先前放出的闪电转一圈回到自己头上时照样要无懈）。
      const effType = (opts && opts.card)
        ? ((SGS.Cards && typeof SGS.Cards.effType === 'function')
            ? SGS.Cards.effType(opts.card) : opts.card.type)
        : '';
      const isLightning = effType === 'shandian' ||
        !!(opts && opts.cardName === '闪电');
      // 不对自己使用的锦囊 / 自己刚打出的无懈使用无懈，避免白白送牌
      if (!isLightning && opts && opts.source === player) return null;
      // ★ 2v2：只做「保护队友」或「破坏敌人收益」的无懈，不做反效果操作。
      //   期望状态（negated）：
      //     · 队友 / 自己 → 有害锦囊要被抵消，有益锦囊不要被抵消；
      //     · 敌人        → 有害锦囊放行，有益锦囊要抵消。
      //   当前状态已经等于期望时就不出无懈（包括「反无懈」的来回链）。
      //   ★【闪电】对判定区主人是 3 点雷电伤害（负面）：
      //     我方判定区 → 抵消保队友；敌方判定区 → 放行（不替敌人挡雷）。
      if (g && g.teamMode && opts && opts.card) {
        const harmful = isLightning ||
          this.harmfulTrick(opts.card, opts.cardName);
        const target = opts.target || opts.user;
        const mine = target ? this.isTeammate(player, target) : false;
        // ★ 锦囊是队友打出的、且正在生效中：即使指向我方，也当配合处理，
        //   不去抵消（【铁索连环】连自己人再传导伤害是常见配合）。
        //   注意只在 negated=false 时跳过 —— 队友的牌被敌人无懈时，
        //   仍然要按下面的逻辑出手把它救回来。
        //   ★【闪电】不看原使用者（判定区主人可能只是「接手」了队友早先
        //     放出的闪电），由 target 的阵营决定。
        if (!isLightning && !opts.negated && opts.user &&
            opts.user !== player && this.isTeammate(player, opts.user)) {
          return null;
        }
        const wantNegated = mine ? harmful : !harmful;
        if (!!opts.negated === wantNegated) return null;
      }
      const real = (player.hand || []).find((c) => c.type === 'wuxiekeji');
      if (real) return real;
      // ★【龙魂】♠ 当【无懈可击】：回传转化对象，由规则层统一校验花色
      const converted = this.pickConverted(player, 'wuxie', 'wuxiekeji');
      return converted ? {
        card: converted.card, viaSkill: true,
        conversion: converted.conversion, scene: 'wuxie'
      } : null;
    }

    /**
     * 通用二选一：作为【雌雄双股剑】目标时，手牌多就弃一张、少就令对方摸牌。
     */
    async askChoice(player, opts) {
      // ★【渐营】等面板里被置灰的选项，AI 同样不能选
      const choices = ((opts && opts.choices) || []).filter((c) => !c.disabled);
      // ★【涅槃】三选一：场上已有两名及以上敌人处于连环状态时选【火计】——
      //   火攻是火焰伤害，一次能沿铁索传导给所有被连的敌人，收益最高。
      if (opts && opts.name === '涅槃') {
        const fire = choices.find((c) => c.value === '火计');
        const chainedFoes = this.enemiesOf(player).filter((p) => p.chained).length;
        if (fire && chainedFoes >= 2) return '火计';
      }
      // ★ 斗地主【共苦】：伤得重（差 2 点及以上，或只剩 1 血）先回血，
      //   否则补两张牌 —— 农民残血时回复比摸牌更能撑到队友打赢。
      if (opts && opts.name === '共苦') {
        const heal = choices.find((c) => c.value === 'heal');
        const draw2 = choices.find((c) => c.value === 'draw');
        const wounded = (player.maxHp - player.hp) >= 2 || player.hp <= 1;
        if (heal && wounded) return heal.value;
        if (draw2) return draw2.value;
      }
      const discard = choices.find((c) => c.value === 'discard');
      const draw = choices.find((c) => c.value === 'draw');
      if (discard && player.hand.length > 2) return discard.value;
      if (draw) return draw.value;
      return choices.length ? choices[0].value : null;
    }

    /**
     * 本回合能否真正把一张【杀】打出去：
     *   ① 还有出杀次数；② 存在距离内的合法目标；
     *   ③ 手里至少有一张杀不会被该目标的防具完全挡下。
     * 【酒】只在三项都成立时才喝，避免加伤被浪费。
     */
    canLandSha(game, player) {
      if (!player.canPlaySha()) return false;
      const targets = this.shaTargets(game, player);
      if (!targets.length) return false;
      return player.hand.some((c) =>
        player.canUseAsSha(c) && !this.heartBlocked(player, c) &&
        targets.some((t) => this.shaLandsOn(player, t, c))
      );
    }

    /** 本回合还能打几张【杀】（上限 − 已用；【咆哮】/【诸葛连弩】为 Infinity） */
    shaPlaysLeft(player) {
      const limit = (player && typeof player.shaLimit === 'function')
        ? player.shaLimit() : 1;
      if (!isFinite(limit)) return Infinity;
      return Math.max(0, limit - ((player && player.shaUsed) || 0));
    }

    /** 手里能喝的【酒】（神赵云 ♥ 冻结时 ♥ 的【酒】也锁着） */
    pickJiu(player) {
      const list = (player && typeof player.findByType === 'function')
        ? player.findByType('jiu') : [];
      const ok = (list || []).filter((c) => !this.heartBlocked(player, c) &&
        !this.isProtectedCard(c));
      // ★【百出】新组合的【酒】优先喝
      return this.pickNewComboFirst(player, ok);
    }

    /**
     * ★ 这一次（这张【杀】之前）要不要喝【酒】？
     *   · 本回合已经喝过 / 次数用光 / 没有能落地的【杀】或目标 → 不喝；
     *   · **本回合还能出 ≥2 张【杀】**且**手里有 ≥2 张能落地的【杀】**时，
     *     酒留给**最后一张** —— 前面几张先把对手的【闪】（【无双】要两张）
     *     逼掉，最后这一刀带 +1 伤害最容易见血；判据是「打出它之后再没有
     *     能落地的【杀】」（`landable.length === 1`）；
     *   · 其余情况（只能出一刀 / 手里只有一张杀）→ 能落地就先喝，
     *     不浪费这回合的加伤。
     *   ⚠️ 第 4 步（出杀循环之前）与第 5 步（每张杀之前）共用这一个判据：
     *   前者负责「现在就喝」，后者负责「留到最后一张」。
     */
    shouldJiuBeforeSha(game, player) {
      if (!player || player.jiuUsed) return false;
      if (!this.pickJiu(player)) return false;
      if (!player.canPlaySha()) return false;
      const targets = this.shaTargets(game, player);
      if (!targets.length) return false;
      const landable = (player.hand || []).filter((c) =>
        player.canUseAsSha(c) && !this.heartBlocked(player, c) &&
        targets.some((t) => this.shaLandsOn(player, t, c)));
      if (!landable.length) return false;
      if (landable.length >= 2 && this.shaPlaysLeft(player) >= 2) {
        return landable.length === 1;      // 多刀多杀 → 只给最后一张配酒
      }
      return true;
    }

    /**
     * 挑一张此刻真正能落地的杀（真杀优先，其次技能转化牌）。
     * 跳过会被【仁王盾】/【藤甲】完全无效的牌：例如手里有普通杀 + 火杀、
     * 对手装藤甲时，会选火杀而不是白白打掉普通杀。
     */
    pickUsableSha(game, player) {
      if (!player.canPlaySha()) return null;
      const targets = this.shaTargets(game, player);
      if (!targets.length) return null;
      const usable = player.hand
        .filter((c) => player.canUseAsSha(c))
        // ★ 神赵云【龙魂】：♥ 牌少于三张时不当【杀】打出去
        .filter((c) => !this.heartBlocked(player, c))
        .filter((c) => !this.isProtectedCard(c))
        .filter((c) => targets.some((t) => this.shaLandsOn(player, t, c)));
      const score = (c) => (SGS.Cards.isSha(c.type) ? 0 : 1);
      // ★【百出】新组合的【杀】优先；其次【渐营】接花色 / 点数；再其后真杀优先
      usable.sort((a, b) => {
        const fa = this.baichuNewCombo(player, a) ? 0 : 1;
        const fb = this.baichuNewCombo(player, b) ? 0 : 1;
        if (fa !== fb) return fa - fb;
        const ja = this.jianyingHit(player, a) ? 0 : 1;
        const jb = this.jianyingHit(player, b) ? 0 : 1;
        if (ja !== jb) return ja - jb;
        return score(a) - score(b);
      });
      return usable[0] || null;
    }

    /**
     * ★【丈八蛇矛】转化前的有效性预检：穷选手牌两两组合，算出转化杀的颜色，
     *   用与真实出杀一致的 Game.listTargets() / Equipment.blockingArmor() 判断
     *   这一对能不能至少对一名目标生效。
     *   · 两黑 → 黑杀，会被【仁王盾】挡下（直接跳过）
     *   · 两红 → 红杀、一红一黑 → 无色，仁王盾都挡不住（优先两红）
     *   · 转化杀是普通杀，【藤甲】目标一律挡下；装了【青釭剑】则无视防具
     * 返回选好的两张实体牌，没有任何有效组合时返回 null（AI 不用丈八）。
     */
    pickZhangbaCards(game, player) {
      if (!SGS.Equipment || !SGS.Equipment.hasZhangba(player)) return null;
      // ★ 神赵云【龙魂】：♥ 牌锁在手里当【桃】，不拿来凑丈八的两张素材
      const hand = (player.hand || []).filter(Boolean)
        .filter((c) => !this.heartBlocked(player, c))
        .filter((c) => !this.isProtectedCard(c));
      if (hand.length < 2) return null;
      const targets = this.shaTargets(game, player);
      if (!targets.length) return null;
      const ignoreArmor = SGS.Equipment.ignoresArmor(player);
      const candidates = [];
      for (let i = 0; i < hand.length; i++) {
        for (let j = i + 1; j < hand.length; j++) {
          const pair = [hand[i], hand[j]];
          const color = SGS.Cards.zhangbaShaColor(pair);
          const asSha = {
            type: 'sha', name: '杀', category: 'basic',
            damageType: 'normal', color: color, suit: '', rank: '',
            zhangba: true
          };
          const lands = ignoreArmor ||
            targets.some((t) => !SGS.Equipment.blockingArmor(t, asSha));
          if (!lands) continue;
          // 两红最稳（红杀），其次一红一黑（无色），两黑只有在无视防具时才入选
          const rank = color === 'red' ? 2 : (color === null ? 1 : 0);
          candidates.push({ pair: pair, rank: rank, order: i * 100 + j });
        }
      }
      if (!candidates.length) return null;
      candidates.sort((a, b) => b.rank - a.rank || a.order - b.order);
      return candidates[0].pair;
    }

    /**
     * ★（AI 优化）1 体力时挨这一下能进濒死自救、还白赚【绝境】两张 ——
     *   那么就别拿能当【桃】的 ♥ 牌去挡这 1 点伤害。
     *   仅当：体力正好 1 + 本次伤害正好 1 + 手里有 ♥ 牌能当【桃】自救
     *   （【龙魂】♥→桃）才成立；其它情形（2 点伤害会直接死、没桃可救、
     *   体力 > 1）一律照常出【闪】。
     */
    shouldHoldHeartForBrink(player, opts) {
      if (!player || player.dead) return false;
      // ★ 只对**神赵云**生效：【龙魂】把 ♥ 当【桃】，1 血时挨一下进濒死还能
      //   连摸两张，所以宁可硬吃也不浪费 ♥【闪】。别的角色（张琪瑛【后土】
      //   ♥ 当桃、华佗之类）没有这个「濒死摸两张」的收益，能闪就闪。
      if (!player.char || player.char.id !== 'shenzhaoyun') return false;
      if ((player.hp || 0) !== 1) return false;
      if (!opts || opts.dmg !== 1) return false;
      // 【无双】这类「一张闪都没出就加伤」的杀不硬吃（可能直接 2 点致死）
      if (opts.wushuang) return false;
      const hearts = (player.hand || []).filter((c) => c && c.suit === '\u2665');
      if (!hearts.length) return false;
      return hearts.some((c) => (c.type === 'tao') ||
        (typeof player.canUseAsType === 'function' && !!player.canUseAsType(c, 'tao')));
    }

    /** 响应【杀】/【万箭齐发】：选一张能当【闪】的牌，真闪优先 */
    async respondSha(target, opts) {
      let list = target.hand.filter((c) => target.canUseAsShan(c));
      // ★ 神赵云 1 体力：♥【闪】留着当【桃】，优先用别的【闪】；
      //   只有 ♥ 闪可出时干脆不出，挨这一下进濒死自救（还能连摸两张）。
      if (this.shouldHoldHeartForBrink(target, opts)) {
        const other = list.filter((c) => c.suit !== '\u2665');
        if (!other.length) return null;
        list = other;
      }
      const score = (c) => (c.type === 'shan' ? 0 : 1);
      // ★【百出】新组合的【闪】优先用（响应【杀】使用【闪】同样触发百出）
      list.sort((a, b) => {
        const fa = this.baichuNewCombo(target, a) ? 0 : 1;
        const fb = this.baichuNewCombo(target, b) ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return score(a) - score(b);
      });
      return list[0] || null;
    }

    /**
     * ★【借刀杀人】：这名角色（被要求杀队友时）手里够不够打出【闪】。
     *   统计「能当【闪】打出的手牌」：真【闪】、龙胆（杀当闪）、龙魂 ♣ 当闪
     *   等经 asShan / asType 复核的牌；八卦阵判定不一定成功，不算进来。
     */
    allyShanCount(mate) {
      if (!mate) return 0;
      const hand = mate.hand || [];
      return hand.filter((c) => c && (
        (typeof mate.canUseAsShan === 'function' && mate.canUseAsShan(c)) ||
        (typeof mate.canUseAsType === 'function' && mate.canUseAsType(c, 'shan'))
      )).length;
    }

    /**
     * 这张【杀】要求目标打出几张【闪】抵消。
     * 只认角色文件自己重载的 shaShanCount（当前仅【无双】= 2）；
     * 不直接调 hook —— 那会播技能大字，放弃出杀时不该白播。
     */
    shaShanNeed(player) {
      const sk = player && player.skill;
      if (sk && typeof sk.shaShanCount === 'function' &&
          (typeof player.hasSkill !== 'function' || player.hasSkill(sk.name))) {
        return 2;
      }
      return 1;
    }

    /**
     * 通用响应：按 need 找一张能打出的牌（'shan' / 'sha'）。
     * 万箭齐发要【闪】、南蛮入侵 / 决斗要【杀】，龙胆等转化技能由
     * canUseAsShan / canUseAsSha 钩子自动包含，因此 AI 也会正确转化。
     */
    async respondNeed(player, need, opts) {
      opts = opts || {};
      if (need === 'sha') {
        // ★【借刀杀人】：被要求对**队友**使用【杀】时 ——
        //     · 队友没有【闪】→ 不出杀（宁可把武器交给借刀使用者，
        //       也不砍没有闪的队友；【无双】要 2 张闪时按张数算）；
        //     · 队友有【闪】→ 正常出杀；随后 resolveBorrow 给这张杀打
        //       friendly 标记，AI 不再发动破军 / 青龙偃月刀 / 贯石斧 /
        //       玉清增伤等有害效果。
        if (opts.borrow && opts.borrow.other &&
            this.isTeammate(player, opts.borrow.other)) {
          const mate = opts.borrow.other;
          if (this.allyShanCount(mate) < this.shaShanNeed(player)) return null;
        }
        // ★（AI 优化）队友之间互相【决斗】（典型是貂蝉【离间】）：
        //   优先保证**血量较低**的队友赢 —— 伤害落在血多的一方身上；
        //   血量相同则都不出【杀】（不白白浪费牌，交给先被问的一方吃伤害）。
        if (opts.duelWith && this.duelTeammateShouldYield(player, opts.duelWith)) {
          return null;
        }
        // ★【沮授·矢北】卖血：南蛮入侵 / 决斗（对敌）的伤害同样算「受到伤害」——
        //   这一下硬吃更划算时就不出【杀】（借刀杀人不是伤害，不在此列）。
        if (!opts.borrow &&
            !(opts.duelWith && this.isTeammate(player, opts.duelWith)) &&
            SGS.JuShouAI && SGS.JuShouAI.shibeiEat(this.game, player, opts)) {
          return null;
        }
        // ★【吕蒙·克己】：南蛮入侵 / 对敌决斗要【杀】时，手牌超上限够多且
        //   不会被打死 → 宁可硬吃这一下，保住克己（kejiShaHold）。
        if (!opts.borrow &&
            !(opts.duelWith && this.isTeammate(player, opts.duelWith)) &&
            SGS.LvMengAI && SGS.LvMengAI.kejiShaHold(this.game, player, opts)) {
          return null;
        }
        const real = this.pickSha(player);
        if (real) return real;
        // ★【龙魂】♦ 当火【杀】：响应南蛮入侵 / 决斗时打出的【杀】不造成伤害，
        //   按普通杀响应即可；Game.askRespond 会自动把非杀家族的牌标为转化。
        // ★【罡拳】装备牌当火【杀】仅在出牌阶段可用（scenes:['play']）：
        //   南蛮入侵 / 决斗的「打出」与借刀杀人的响应都不在 respond 转化列表里，
        //   这里不会选到装备牌，手里没有真【杀】就只能承受 / 交武器。
        const dragon = this.pickConverted(player, 'respond', 'sha');
        if (dragon && dragon.conversion.asType) return dragon.card;
        // ★【丈八蛇矛】：没有杀时，若装了蛇矛且还有两张手牌，返回主动转化标记。
        //   Game.askRespond() 会据此调用 zhangbaRespond() 移手 / 弃置并返回虚拟响应。
        if (SGS.Equipment && SGS.Equipment.hasZhangba(player) && player.hand.length >= 2) {
          return { zhangba: true, cards: player.hand.slice(0, 2) };
        }
        return null;
      }
      // ★【沮授·矢北】卖血：杀 / 万箭齐发要【闪】时，判断这一下值不值得硬吃
      //   （本回合首伤回 1 血 + 护甲兜得住 → 省一张闪；卖之前已兜底不会进濒死）。
      if (SGS.JuShouAI && SGS.JuShouAI.shibeiEat(this.game, player, opts)) return null;
      const holdHeart = this.shouldHoldHeartForBrink(player, opts);
      const real = await this.respondSha(player, opts);
      if (real) return real;
      // ★ 手里只有 ♥【闪】、且该留着当【桃】：这一下就不挡了（见 shouldHoldHeartForBrink）
      if (holdHeart) return null;
      // ★【龙魂】♣ 当【闪】
      const dragon = this.pickConverted(player, 'respond', 'shan');
      return dragon ? dragon.card : null;
    }

    /**
     * ★（AI 优化）队友互殴的【决斗】里，这一方要不要「让牌」（不出【杀】）。
     *   目标：让**血量较低**的队友赢 —— 伤害打在血多的一方，少掉一个人头。
     *   · 自己血量 > 对手 → 让（不出杀，让血少的队友赢）；
     *   · 自己血量 < 对手 → 不让（正常出杀，把对手的杀耗掉）；
     *   · 血量相同 → 也让（两边都不出杀，不浪费牌）。
     */
    duelTeammateShouldYield(player, foe) {
      if (!player || !foe || foe === player) return false;
      if (!this.isTeammate(player, foe)) return false;
      return (player.hp || 0) >= (foe.hp || 0);
    }

    /**
     * ★（AI 优化）【破竹】（杜预 ☆昭讨获得）：时机在「【三陈】之后、用牌之前」。
     *   第一次：挑一名血少 / 手牌少的敌人，用手牌转化【出其不意】；
     *   连发：上一次**造成了伤害** → 换一张「与上次展示牌花色不同」的手牌
     *     （保证这一刀必然命中），对**同一目标**再发动一次，并让【出其不意】
     *     按上次的位置翻牌（目标挪过牌序也照旧翻那一张）。
     *   未造成伤害 → 本回合【破竹】失效（pozuDisabled），立刻收手。
     */
    async usePozhu(player) {
      const g = this.game;
      for (let guard = 0; guard < 4; guard++) {
        if (g.over || player.dead) return;
        if (player.pozhuDisabled) return;
        // ★ 每回合从「第一次」开始：不沿用上一回合记住的目标 / 位置
        if (guard === 0) player.pozhuLast = null;
        const pick = this.pickPozhuCard(g, player);
        if (!pick) return;
        const ok = await SGS.Tricks.use(g, player, pick.asCard, {
          realCard: pick.card, asName: '出其不意', asType: 'chubuyi',
          skillName: '破竹',
          // 与真人同一时机：目标确定之后才播技能大字 / 语音
          announceSkill: '破竹',
          chosenTargets: [pick.target]
        });
        if (!ok) return;
        const last = player.pozhuLast;
        if (!last || !last.dealt) return;    // 同花色 / 被无懈 → 本回合失效
        await SGS.sleep(350);
      }
    }

    /** 配合 usePozhu：选素材与目标（连发时沿用上次的目标与翻牌位置） */
    pickPozhuCard(game, player) {
      const conv = ((player.skill && player.skill.conversions) || [])
        .find((c) => c.to === 'chubuyi');
      if (!conv) return null;
      const last = player.pozhuLast;
      const chain = !!(last && last.dealt && last.target &&
        last.target !== player && !last.target.isDead() &&
        (last.target.hand || []).length);
      const pool = (player.hand || []).filter((c) => c &&
        typeof player.canUseAsType === 'function' &&
        player.canUseAsType(c, 'chubuyi'));
      if (!pool.length) return null;
      // 连发必须换花色：与上次被翻出来的牌同花色 → 必然落空、技能反而失效
      const card = chain
        ? pool.find((c) => String(c.suit || '') !== String(last.suit || ''))
        : pool[0];
      if (!card) return null;
      const asCard = Object.assign({}, card, {
        type: 'chubuyi', name: '出其不意', viaSkill: true
      });
      const legal = SGS.Tricks.canUse(game, player, asCard);
      if (!legal.ok || !legal.targets || !legal.targets.length) return null;
      let target = null;
      if (chain) {
        // 连发沿用上次的目标，但必须仍是敌人（阵亡 / 阵营变化就不再追打）
        target = legal.targets.find((t) => t === last.target &&
          this.isEnemy(player, t)) || null;
      }
      if (!target) {
        // 第一次（或上次的目标已经不合法）：优先血少 / 手牌少的敌人
        const foes = legal.targets.filter((t) => this.isEnemy(player, t));
        // ★ 2026-12-31 修 bug：没有可进攻的敌人时**任何模式都不发动**。
        //   以前只在军争（identityMode）里 return null，2v2 / 斗地主里 foes 为空
        //   会退化成 legal.targets → AI 把【破竹·出其不意】砸到队友身上。
        if (!foes.length) return null;
        const cands = foes.slice();
        cands.sort((a, b) => ((a.hp || 0) - (b.hp || 0)) ||
          (((a.hand || []).length) - ((b.hand || []).length)));
        target = cands[0];
      }
      if (!target) return null;
      if (chain && last.index != null) asCard.revealIndex = last.index;
      return { card, asCard, target };
    }

    /** 弃牌阶段：rank 越大越先被弃（等价于优先保留 锦囊 / 桃 / 酒 > 闪 / 杀） */
    pickDiscards(player, n) {
      const rank = {
        wuzhong: 0, shunshou: 0, guohe: 0, juedou: 0,
        wanjian: 0, nanman: 0, taoyuan: 0, tao: 0, jiu: 0,
        huogong: 0,
        wugufengdeng: 0,
        // ★【借刀杀人】/【铁索连环】AI 价值最低（出牌阶段也是最后才用），
        //   弃牌时比【杀】还先扔。
        jiedaosharen: 2.2, tiesuolianhuan: 2.2,
        shan: 1, sha: 2,
        // 属性杀比普通杀略优先保留（rank 越大越先弃）：火杀能破【藤甲】
        huosha: 1.8, leisha: 1.8
      };
      // ★（AI 优化）「用不掉的牌」= 价值最低、弃牌优先级最高（rank 9，比【闪】还先扔）：
      //   · 【闪电】：此刻 AI 不会用它（lightningWorthUsing 为假 —— 敌方有改判 /
      //     己方被连 ≥2 / 均势或优势且己方无改判角色），判定伤害是雷电属性、
      //     还会沿铁索传导给友方，比【闪】还没用；
      //   · 【借刀杀人】：此刻用不出去（canUse 不 OK，或 2v2 / 军争里没有敌方
      //     合法目标），与用不掉的【闪电】同级；还能用的借刀杀人仍是 2.2。
      const jiedaoDead = (c) => {
        if (!c || c.type !== 'jiedaosharen' || !SGS.Tricks) return false;
        const g = this.game;
        const chk = typeof SGS.Tricks.canUse === 'function'
          ? SGS.Tricks.canUse(g, player, c) : null;
        if (chk && !chk.ok) return true;
        if (g && g.teamMode) {
          const ts = (chk && chk.targets) || (typeof g.listTargets === 'function'
            ? g.listTargets(player, c) : []);
          if (!ts.some((t) => this.isEnemy(player, t))) return true;
        }
        return false;
      };
      const deadCard = (c) => {
        if (!c) return false;
        if (c.type === 'shandian') return !this.lightningWorthUsing(player);
        if (c.type === 'jiedaosharen') return jiedaoDead(c);
        return false;
      };
      // ★（AI 优化）装备区**同槽已有装备**时，手里这件就是重复件 ——
      //   再穿也穿不上去，弃牌阶段优先扔掉（排在【杀】之前）。
      //   · 这一轮仍会拿来换装的那张不算（连弩 / 残血换白银狮子），
      //     直接问 pickEquipCard 要答案，避免两套口径打架；
      //   · 「独立决策」优先：能当【桃】的牌（神赵云 ♥）由下面的 savesLife
      //     先判一档，不会因为这条被弃掉。
      const wpick = this.pickEquipCard(player);
      const dupEquip = (c) => {
        if (!c || !SGS.Cards.isEquip(c.type) || !SGS.Equipment) return false;
        if (wpick && String(wpick.id) === String(c.id)) return false;
        const slot = SGS.Equipment.slotOf(c.type);
        return !!(slot && player.equips && player.equips[slot]);
      };
      // ★（AI 优化 · 魔吕布方案④）保炁：手里带「炁」的牌是【罡拳】的铺垫素材
      //   （打出去就把 lastUsedWasQi 翻成 true → 接火杀），弃牌时抵掉 rank（往后排）。
      //   取值 / 是否启用由 SGS.MoLvBuAI.qiKeepValue 决定（A/B 实测后定的），
      //   返回 0 即不保；其它角色恒为 0。
      const qiKeep = (c) => (SGS.MoLvBuAI && typeof SGS.MoLvBuAI.qiKeepValue === 'function')
        ? Number(SGS.MoLvBuAI.qiKeepValue(player, c) || 0) : 0;
      const rankOf = (c) => {
        const base = (dupEquip(c) ? 2.5
          : deadCard(c) ? 9
            : (rank[c && c.type] ?? 1));
        const qk = qiKeep(c);
        return qk > 0 ? base - qk : base;
      };
      // ★【藏拙】：本回合未用锦囊时锦囊牌不计入手牌上限，AI 弃牌应优先
      //   从「计入上限」的牌里挑 —— 否则弃了免计牌，有效张数不变，主循环
      //   会再问一次，白白多弃牌。
      const exempt = (c) => (typeof player.hook === 'function')
        ? !!player.hook('handLimitExempt', c) : false;
      // ★ 能当【桃】用的牌 = 半条命，永远最后才弃。
      //   典型是【龙魂】：♥ 可以当【桃】，旧版按「闪 / 杀」的普通价值排序，
      //   手牌一多就把红桃闪、红桃杀先弃掉了，濒死时反而没牌自救。
      //   ★ 神赵云「♥ 少于三张」时整局都按这条保留红桃牌（AI.heartLocked），
      //   与出牌阶段的「♥ 冻结」配套：不用掉、也不弃掉。
      const savesLife = (c) => {
        if (!c) return false;
        if (c.type === 'tao') return true;
        return typeof player.canUseAsType === 'function' &&
          !!player.canUseAsType(c, 'tao');
      };
      // ★ 队友只剩 1 点体力时，手里**唯一**的那张【桃】是留给他的救命牌：
      //   自己血还够（>1）就绝不能在弃牌阶段丢掉。这里单独提一档，
      //   排到所有牌的最后（比其它同为 0 档的锦囊更靠后）。
      const mateAtOne = (this.alliesOf(player) || []).some((m) => m && m.hp === 1);
      const taoInHand = (player.hand || []).filter((c) => c && c.type === 'tao').length;
      const keepTaoForMate = mateAtOne && taoInHand === 1 && player.hp > 1;
      const taoTie = (c) => (keepTaoForMate && c && c.type === 'tao') ? 1 : 0;
      const scored = player.hand.slice();
      // ★【吕蒙·博图】：kejiSkip 决定「放弃克己、弃牌凑四花色」时挂上的缺花色
      //   列表 —— 弃牌阶段优先弃这些花色的牌（排在救队友 / 保命牌之后、
      //   普通价值排序之前）。只在弃牌阶段生效，其它调用点不受影响。
      const lvmengSuits = (SGS.LvMengAI && this.game && this.game.phase === 'discard' &&
        this.game.actor === player && Array.isArray(player._lvmengSuitDiscard) &&
        player._lvmengSuitDiscard.length) ? player._lvmengSuitDiscard : null;
      scored.sort((a, b) => {
        const ea = exempt(a) ? 1 : 0, eb = exempt(b) ? 1 : 0;
        if (ea !== eb) return ea - eb;   // 非免计牌在前，优先弃它
        const ka = taoTie(a), kb = taoTie(b);
        if (ka !== kb) return ka - kb;   // 救队友的桃排到最后
        const sa = savesLife(a) ? 1 : 0, sb = savesLife(b) ? 1 : 0;
        if (sa !== sb) return sa - sb;   // 能当桃的排后面（最后才弃）
        if (lvmengSuits) {
          const la = lvmengSuits.indexOf(a.suit) >= 0 ? 1 : 0;
          const lb = lvmengSuits.indexOf(b.suit) >= 0 ? 1 : 0;
          if (la !== lb) return lb - la; // 缺花色的牌先弃（凑博图）
        }
        const ra = rankOf(a), rb = rankOf(b);
        if (ra !== rb) return rb - ra;
        // 同档（多为 0 档的锦囊）：真【桃】再往后挪一格，避免与锦囊并列时
        // 因为数组顺序被先弃掉
        const ta = a.type === 'tao' ? 1 : 0, tb = b.type === 'tao' ? 1 : 0;
        return ta - tb;
      });
      return scored.slice(0, n).map((c) => c.id);
    }

    /**
     * ★【三陈】配合：优先弃置「基本 / 锦囊 / 装备」类型各不相同的牌。
     * 类型均不同时【三陈】视为未发动、目标再摸一张，且杜预能更快累积
     * 发动次数觉醒【昭讨】。每组内仍按 pickDiscards 的价值排序，
     * 取最不值钱的那张（装备区的牌排在后面，尽量先弃手牌）。
     * 类型凑不齐 n 种时退回普通弃牌。
     */
    pickDiscardsDistinct(player, n, pool) {
      n = n || 3;
      const hand = (player.hand || []).slice();
      const src = (pool && pool.length) ? pool.slice() : hand.slice();
      const ids = this.pickDiscards(player, hand.length) || [];
      const ranked = ids
        .map((id) => hand.find((c) => String(c.id) === String(id)))
        .filter(Boolean);
      src.forEach((c) => { if (c && ranked.indexOf(c) < 0) ranked.push(c); });
      const seen = {};
      const out = [];
      for (const c of ranked) {
        const kind = (c && c.category) || 'basic';
        if (seen[kind]) continue;
        seen[kind] = true;
        out.push(c);
        if (out.length >= n) break;
      }
      if (out.length < n) return this.pickDiscards(player, n);
      return out.map((c) => c.id);
    }

    /**
     * 濒死：【桃】优先，其次【酒】（次数不限，每张回复 1 点）；
     * ★【龙魂】都没有时，可用一张 ♥ 牌当【桃】自救，回传技能转化对象，
     *   Game.brink() 会校验花色 / 技能钩子后按【桃】结算。
     */
    async brink(player) {
      // ★【百出】新组合的【桃】/【酒】优先（濒死使用同样触发百出）
      const real = this.pickNewComboFirst(player, player.findByType('tao')) ||
        this.pickNewComboFirst(player, player.findByType('jiu'));
      if (real) return real;
      const converted = this.pickConverted(player, 'brink', 'tao');
      if (converted) {
        return {
          card: converted.card, viaSkill: true,
          conversion: converted.conversion, scene: 'brink'
        };
      }
      // ★ 没桃没酒时考虑【涅槃】这类濒死一次性主动技
      for (const action of SGS.availableSkillActions(player, 'brink')) {
        const name = typeof action.aiChoice === 'function'
          ? action.aiChoice(this.game, player, 'brink') : action.name;
        if (name === action.name) {
          return { type: 'skillAction', name: name, scene: 'brink' };
        }
      }
      return null;
    }
  }

  /**
   * ★ 角色技能 AI 口径的统一「是否视为友方」：
   *   军争走各 AI 对隐藏身份的推断（AI.isTeammate，与玩家一样不透视暗置身份）；
   *   2v2 / 斗地主 / 1v1 仍按公开的真实阵营。
   */
  SGS.aiAlly = function (game, player, other) {
    if (!game || !player || !other) return false;
    if (player === other) return true;
    if (game.ai && typeof game.ai.isTeammate === 'function') {
      return !!game.ai.isTeammate(player, other);
    }
    if (!game.identityMode && typeof game.isTeammate === 'function') {
      return !!game.isTeammate(player, other);
    }
    return false;
  };

  SGS.AI = AI;
})(typeof window !== 'undefined' ? window : globalThis);
