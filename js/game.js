/**
 * game.js
 * 游戏主循环：一个回合严格走完六个阶段，回合结束后切换给对手。
 *
 *   准备 → 判定 → 摸牌 → 出牌 → 弃牌 → 结束
 *
 * 规则结算（杀 / 闪 / 桃 / 酒、伤害、濒死、胜负、通用响应）也集中在这里；
 * 七种锦囊的效果在 tricks.js，本文件只负责转交与公共结算流程。
 * 玩家交互通过 ui.js 提供的 Promise 挂起，AI 决策由 ai.js 驱动，
 * 因此主循环本身是清晰、线性的 async 流程。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  class Game {
    /**
     * @param {SGS.UI} ui 界面对象
     * @param {string} humanCharId 玩家选择的角色 id，另一个角色自动分配给 AI
     * @param {object} [opts] { mode, rng }
     *   mode：座次规则的模式 id。'1v1' → 按场上人数随机分配 1..N 序号；
     *         未登记 / 不传 → 保持给定顺序（自测与联机客机由主机指定座次）。
     *   rng ：可注入随机源，联机时主机把同一 seed 发给两端，座次与牌序一致。
     *   remoteCharId / remote：联机时第二个座位由远端玩家执掌，角色由
     *         客机选定后下发；isRemote=true 让它走「远程 UI」而不是 AI。
     *   uiRouter：联机时挂一个路由器，把所有 waitXXX 按决策者自动分发到
     *         本地 UI 或远程 UI；其余展示方法原样转给本地 UI。规则层因此
     *         完全不知道有网络，单机路径一行不变。
     */
    constructor(ui, humanCharId, opts) {
      opts = opts || {};
      this.localUI = ui;                       // 真实界面（主机自己看的）
      this.ui = opts.uiRouter || ui;           // 决策入口（联机时被路由）
      this.mode = opts.mode || null;
      this.deck = new SGS.Deck();
      // ★「移出游戏直到回合结束」（徐盛【破军】）：不属于任何区域 / 牌堆的牌暂存于此
      this._removedCards = [];
      // ★【博图】（吕蒙）：「本回合置入弃牌堆的牌包含四种花色」——统计**全场**。
      //   Deck.discard 是唯一入堆口（使用 / 打出 / 弃置 / 重铸 / 判定 / 阵亡弃置…），
      //   这里挂回调收集花色；每个回合开始时（runTurn 开头）清空重来。
      this.turnDiscardSuits = new Set();
      this.deck.onDiscard = (cards) => {
        (cards || []).forEach((c) => {
          if (c && c.suit) this.turnDiscardSuits.add(c.suit);
        });
      };

      const chars = SGS.Characters;
      const humanChar = chars[humanCharId] || chars.zhangfei;
      // ★ 1v1 模式：AI 从「除玩家已选之外」的全部武将里随机挑一个；
      //   未指定 mode 的自测入口保持原来的确定性（首个不同角色），
      //   联机则由主机下发 remoteCharId，绝不本地随机覆盖。
      // ★ 幻势力（云外镜）不进入 AI 的选将池（演武除外，用户口径 2026-12-30）：
      //   玩家自己仍可从选将界面选到云外镜；这里的 others 只给 AI 随机 / 凑阵用。
      const others = Object.keys(chars).map((k) => chars[k])
        .filter((c) => c && c.id !== humanChar.id && c.faction !== '幻');
      // ★ 斗地主也算「多阵营」：地主 A / 农民 B，复用 2v2 的队友、阵营、
      //   胜负与拆顺口径；两者差别只在起手牌 / 座次 / 身份技能，下面逐处区分。
      this.ddzMode = this.mode === 'ddz';
      // ★ 军争（身份局）：5 人 / 8 人，身份 = 主忠 / 反贼 / 内奸多阵营。
      //   复用 team 字段做阵营（camp）判断，但胜负 / 奖惩 / 亮身份完全不同。
      this.junzhengMode = this.mode === 'junzheng';
      this.identityMode = this.junzhengMode;
      const teamMode = this.mode === '2v2' || this.ddzMode || this.junzhengMode;
      this.teamMode = teamMode;
      let aiChar = (opts.remoteCharId && chars[opts.remoteCharId]) || null;
      if (!aiChar && this.mode === '1v1' && others.length) {
        const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
        const idx = Math.max(0, Math.min(others.length - 1,
          Math.floor(rng() * others.length)));
        aiChar = others[idx];
      }
      aiChar = aiChar || others[0] || chars.zhaoyun;

      // ★★ 2v2 联机：房主已经排好「四个人 + 各自武将 + 固定座位」，
      //   通过 opts.roster 直接建人，不再随机座次 / 随机武将：
      //   roster = [{ charId, seat, isHuman, isRemote, nickname }, …]
      //   这样房主与三台客机看到的座位、阵营、昵称完全一致。
      if (Array.isArray(opts.roster) && opts.roster.length) {
        this.players = opts.roster.map((r) => {
          const c = chars[r.charId] || humanChar;
          const p = new SGS.Player(c, !!r.isHuman);
          p.seat = r.seat;
          p.nickname = r.nickname || '';
          p.isRemote = !p.isHuman && !!r.isRemote;
          if (this.mode === '2v2') p.team = SGS.teamOfSeat(p.seat);
          if (this.identityMode) {
            p.identity = r.identity || null;
            p.isLord = p.identity === 'lord';
            p.identityRevealed = p.isLord;
            p.team = (SGS.Junzheng ? SGS.Junzheng.campOf(p.identity) : '') || p.team;
          }
          return p;
        }).sort((a, b) => a.seat - b.seat);
        this.human = this.players.find((p) => p.isHuman) || this.players[0];
        this.aiPlayer = this.players.find((p) => !p.isHuman) || this.players[1];
      } else {
      this.human = new SGS.Player(humanChar, true);
      let roster;
      if (this.mode === '2v2') {
        // ★ 2v2：一共四人。AI 从「玩家已选之外」的将池里随机取三个
        //   互不相同的角色；联机时由主机按座位下发 aiCharIds（其余位置是
        //   真人，仍然由主机统一决定武将，保证两端一致）。
        const preset = Array.isArray(opts.remoteCharIds) ? opts.remoteCharIds : [];
        const pool = SGS.shuffleWith(others.slice(),
          typeof opts.rng === 'function' ? opts.rng : Math.random);
        const picks = [];
        for (let i = 0; i < 3; i++) {
          const want = preset[i] && chars[preset[i]];
          const c = want || pool.find((x) => picks.indexOf(x) < 0);
          if (c) picks.push(c);
        }
        roster = [this.human].concat(picks.map((c) => new SGS.Player(c, false)));
        this.aiPlayer = roster[1];
      } else if (this.ddzMode) {
        // ★ 斗地主（单机）：一共三人，玩家 + 两名 AI，武将互不相同。
        //   座位：叫地主的人坐一号位；没叫（opts.landlord !== 'human'）时
        //   随机挑一名 AI 当地主，玩家自己随机落在 2 / 3 号位。
        const ddzRng = typeof opts.rng === 'function' ? opts.rng : Math.random;
        const pool = SGS.shuffleWith(others.slice(), ddzRng);
        const a1 = new SGS.Player(pool[0] || chars.zhaoyun, false);
        const a2 = new SGS.Player(pool[1] || chars.zhenfu || chars.zhaoyun, false);
        const lordIsHuman = opts.landlord === 'human';
        const humanSeat = lordIsHuman ? 1 : (ddzRng() < 0.5 ? 2 : 3);
        this.human.seat = humanSeat;
        if (lordIsHuman) {
          a1.seat = 2;
          a2.seat = 3;
        } else {
          const lordIsAi1 = ddzRng() < 0.5;
          (lordIsAi1 ? a1 : a2).seat = 1;
          (lordIsAi1 ? a2 : a1).seat = humanSeat === 2 ? 3 : 2;
        }
        this.aiPlayer = a1;
        roster = [this.human, a1, a2];
      } else {
        this.aiPlayer = new SGS.Player(aiChar, false);
        roster = [this.human, this.aiPlayer];
      }
      if (opts.remote) this.aiPlayer.isRemote = true;
      // players 数组即逆时针行动顺序，按座位号升序：一号位在下标 0。
      // ★ 座次由模式规则分派：1v1 把 1..N 序号随机分配给场上角色，
      //   所以先手可能是玩家也可能是 AI；human / aiPlayer 引用始终不变，
      //   UI 仍按下=玩家、上=AI 布局，只是两者的座位号会互换。
      //   未登记模式（含不传 opts 的自测入口）保持原顺序，结果完全确定。
      this.players = roster;
      if (typeof SGS.assignSeats === 'function') {
        this.players = SGS.assignSeats(this.players, this.mode, opts.rng);
      }
      this.players.forEach((p, i) => {
        if (!p.seat) p.seat = i + 1;
        // ★ 2v2 阵营跟着座位号走（1/4 = A，2/3 = B）；其它模式不设置，
        //   identityOf() 会退回「主 / 敌」。
        if (this.mode === '2v2') p.team = SGS.teamOfSeat(p.seat);
      });
      }
      // ★ 斗地主：按座位定身份（一号位 = 地主），挂上模式技能并补体力上限。
      if (this.ddzMode) this.applyDdzRoles(opts);
      // ★ 军争：按 roster.identity 定阵营 / 主公（体力上限 +1、初始体力 +1）。
      if (this.identityMode) this.applyJunzhengRoles();
      // ★【伤逝】桥接：Player.removeCard() 移走手牌后回到这里复查
      //   「手牌数 < X」；同时保留失血时的复查（X 变大也会让条件成立）。
      //   ★ 这里只【排队】，不在当前同步栈里立刻摸牌 —— 见 queueHandBelowX。
      this._handBelowXPending = [];
      this._handBelowXFlush = null;
      // ★【和衷】的「手牌数变为 1」复查与【伤逝】共用同一条延后队列，
      //   这里只记「谁需要查 onHandOne」，flush 时一并处理。
      this._handOnePending = [];
      // ★ 手牌离手的唯一收口（Player.removeCard 回调）：
      //   ① 通知【伤逝】复查「手牌数 < X」；
      //   ② 手牌**恰好归零**时通知【空城】这类锁定技（发动时机 + 语音）。
      //      removeCard 之后为空就一定是「刚刚归零」—— 想再变空必须先摸牌，
      //      所以不会重复触发；阵亡弃牌走 onDeath（dead 已置位、直接清空数组），
      //      不会误播。
      SGS.onHandRemoved = (player) => {
        this.queueHandBelowX(player);
        if (!player || player.dead) return;
        const left = (player.hand || []).length;
        if (!left) {
          if (typeof player.hook === 'function') player.hook('onHandEmpty', this);
          return;
        }
        // ★ 手牌**恰好剩一张**的那一刻（【和衷】）：与【伤逝】同一条延后
        //   队列 —— removeCard 往往发生在别人那套动画中间，立刻摸牌 / 弹
        //   询问会插进对方的流程（详见 queueHandBelowX 的注释）。
        if (left === 1) this.queueHandOne(player);
      };
      this.ai = new SGS.AI(this);

      this.current = 0;   // 0 = 一号位（先手），不再恒为玩家
      this.round = 1;
      this.phase = null;
      // ★ 阶段位置（【吴苋·贵相】的范围口径 / 其 AI 规划用）：当前阶段在
      //   SGS.PHASES 里的槽位（-1 = 不在标准六阶段中，如【夺炁】的额外出牌
      //   阶段）与「本回合在本阶段之前实际进行的阶段数」（被跳过的不计）。
      this.turnPhaseSlot = -1;
      this.turnPhaseOrdinal = 0;
      // ★ 回合级全局记账（都属于「本回合」口径，每个回合开始时清空）：
      //   · turnNameUse：本回合每种**牌名**被使用了多少次（荀彧【定安】的
      //     「一个牌名的牌每回合第二次被使用后」直接读这个计数）；
      //   · turnBrink：本回合是否有角色进入过濒死状态（【定安】的附加条件）；
      //   · turnDamagedSeats：本回合受到过伤害的角色座位（【抚宁】的
      //     「数量大于本回合受到过伤害的角色数」）。
      this.turnNameUse = Object.create(null);
      this.turnBrink = false;
      this.turnDamagedSeats = new Set();
      this.over = false;

      this.dealStartHands();
      // ★ 开局一次性钩子（张琪瑛【法箓】：游戏开始时获得四种标记）。
      //   同步调用：这里只初始化状态，不需要动画 / 询问。
      this.players.forEach((p) => {
        if (!p || typeof p.hook !== 'function') return;
        try { p.hook('onGameStart', this); } catch (e) { /* 角色初始化的异常不影响开局 */ }
      });
    }

    get actor() {
      return this.players[this.current];
    }

    /**
     * ★ 斗地主身份结算：一号位 = 地主（team 'A'），二 / 三号位 = 农民（team 'B'）。
     *
     *   · 地主：体力上限 +1、初始体力 +1，获得【飞扬】【跋扈】；
     *   · 农民：获得【共苦】（队友阵亡时二选一）。
     *   · 阵营仍用 2v2 的 A / B，因此队友手牌互看、拆顺目标口径、
     *     一方全灭判负等逻辑全部原样复用，不需要另写一套。
     *
     * ★ 只在这里挂技能，绝不改 char.skill —— 同一名武将可能在别的对局里
     *   以普通身份出场（联机两端共用角色表）。
     */
    applyDdzRoles() {
      const list = this.players || [];
      const lord = list.find((p) => Number(p.seat) === 1) || list[0];
      list.forEach((p) => {
        const isLord = p === lord;
        p.role = isLord ? 'landlord' : 'farmer';
        p.team = isLord ? 'A' : 'B';
        p.modeSkills = isLord ? ['飞扬', '跋扈'] : ['共苦'];
      });
      if (lord) {
        // ★ 地主（2026-12-30 口径）：体力上限 +1 且**初始体力 +1**（不是回满）——
        //   沮授 2/3 当地主 → 3/4；普通满血角色 maxHp 与 hp 都 +1 仍为满血。
        const baseHp = (typeof lord.hp === 'number') ? lord.hp : (lord.maxHp || 4);
        lord.maxHp = (lord.maxHp || 4) + 1;
        lord.hp = Math.min(lord.maxHp, baseHp + 1);
        this.landlord = lord;
      }
      this.landlord = lord || null;
    }

    /**
     * ★ 军争（身份局）身份结算：
     *   · identity：'lord' / 'loyal' / 'rebel' / 'renegade'（由开局 roster 下发）；
     *   · 阵营 team：主忠 = 'lord'，反贼 = 'rebel'，内奸 = 'renegade'（各自独立）；
     *     既有 isTeammate / teammatesOf 等规则层判断复用真实阵营 —— 主公与忠臣
     *     同阵营，反贼之间同阵营，内奸独立；★ AI 的阵营判断另走不完全信息
     *     信念推断（AI.isTeammate / isEnemy / targetPriority / shouldRescue），
     *     不直接读取暗置身份，与真人玩家掌握的信息一致；
     *   · 主公（一号位）体力上限 +1、初始体力 +1（不是回满）；isLord = true（主公技开关）；
     *   · 仅主公身份公开，其余身份在阵亡时亮出。
     */
    applyJunzhengRoles() {
      // ★ 新一局清空「公开行为线索」与 AI 身份信念缓存
      this._jzIntel = { events: [], version: 0 };
      this._jzBeliefCache = {};
      const list = this.players || [];
      list.forEach((p) => {
        if (!p) return;
        if (!p.identity) p.identity = Number(p.seat) === 1 ? 'lord' : 'rebel';
        p.isLord = p.identity === 'lord';
        p.identityRevealed = p.isLord;
        p.team = (SGS.Junzheng ? SGS.Junzheng.campOf(p.identity) : '') || p.team;
      });
      const lord = list.find((p) => p && p.identity === 'lord') ||
        list.find((p) => Number(p.seat) === 1) || null;
      if (lord) {
        lord.isLord = true;
        lord.identity = 'lord';
        lord.identityRevealed = true;
        // ★ 主公（2026-12-30 口径）：体力上限 +1 且**初始体力 +1**（不是回满）——
        //   沮授 2/3 当主公 → 3/4；普通满血角色 maxHp 与 hp 都 +1 仍为满血。
        const baseHp = (typeof lord.hp === 'number') ? lord.hp : (lord.maxHp || 4);
        lord.maxHp = (lord.maxHp || 4) + 1;
        lord.hp = Math.min(lord.maxHp, baseHp + 1);
        this.lord = lord;
      }
    }

    /**
     * ★ 这个座位的决策要不要「问人」：本地真人走本地 UI，远端玩家走
     *   路由器转发的远程 UI，两者都挂起 Promise；只有纯 AI 才走 ai.askXXX。
     *   单机时 isRemote 恒为 undefined，结果与原来逐字一致。
     */
    isDecider(player) {
      return SGS.isDecider(player);
    }

    foeOf(player) {
      return player === this.human ? this.aiPlayer : this.human;
    }

    /** 两名角色是否同阵营（2v2）；非组队模式恒为 false（自己除外） */
    isTeammate(a, b) {
      if (!a || !b) return false;
      if (a === b) return true;
      return !!(this.teamMode && a.team && b.team && a.team === b.team);
    }

    /**
     * ★ 军争（身份局）：某角色是否愿意在他人濒死时使用【桃】相救。
     *   · 军争：AI 不再透视暗置身份 —— 走 ai.shouldRescue() 按公开信息 +
     *     行为线索推断（与玩家一样的不完全信息）；内奸救主公 / 各阵营救
     *     推断出的队友的既有策略都在那里。
     *   · 2v2 / 斗地主：同阵营照常相救。
     */
    willingToRescue(savior, target) {
      if (!savior || !target || savior === target) return false;
      if (this.identityMode) {
        if (this.ai && typeof this.ai.shouldRescue === 'function') {
          return !!this.ai.shouldRescue(savior, target);
        }
        // 无 AI 实例的极简环境：只按公开身份判断，不读暗置身份
        const known = (p) => (p === savior || p.identity === 'lord' || p.isLord ||
          p.identityRevealed || p.dead) ? p.identity : null;
        const kt = known(target);
        if (savior.identity === 'renegade') {
          if (kt === 'lord') {
            return (this.players || []).some((p) => p && p !== savior &&
              p !== target && !p.dead && !p.isDead());
          }
          return false;
        }
        if (!kt) return false;
        return SGS.Junzheng && SGS.Junzheng.campOf(savior.identity) ===
          SGS.Junzheng.campOf(kt);
      }
      return this.isTeammate(savior, target);
    }

    /**
     * ★ 军争「公开可见的行为线索池」：供 AI 推断隐藏身份（不完全信息博弈）。
     *   AI 不再直接读其他角色的 identity —— 只能看到公开发生的行为。
     *   线索按「对目标的效果」分两类（事件里 kind 归一为 attack / ally）：
     *     · 负面（'hurt' / 'attack'）：【杀】、决斗 / 火攻 / 出其不意 / 借刀 /
     *       乐 / 兵等负面锦囊、拆/顺手牌或装备区的牌、对目标不利的技能
     *       （如翦灭 / 雷击 / 剑合 / 威仪扣血 / 反馈 / 攻心 / 利驭拿牌…）；
     *     · 正面（'help' / 'ally'）：【桃】/ 技能救援、桃园结义 / 五谷丰登、
     *       拆/顺判定区的牌（替目标解控）、对目标有利的技能
     *       （如结姻 / 仁德 / 仁心 / 三陈 / 黄天 / 救援 / 威仪回血 / 蹈节…）。
     *   线索事件存于 this._jzIntel，AI.beliefOf() 据此做后验推断。
     */
    noteIdentityTell(actor, target, kind, weight) {
      if (!this.identityMode || !actor || !target || actor === target) return;
      const w = (weight == null) ? 1 : Number(weight);
      if (!(w > 0)) return;
      // help/ally = 正面；hurt/attack（及其它）= 负面；存储保持旧字段兼容
      const norm = (kind === 'help' || kind === 'ally') ? 'ally' : 'attack';
      const intel = this._jzIntel || (this._jzIntel = { events: [], version: 0 });
      intel.events.push({ kind: norm, a: actor, b: target, w: w });
      intel.version++;
    }

    /** 同阵营的其它角色（2v2）；非组队模式返回空数组 */
    teammatesOf(player, aliveOnly) {
      if (!this.teamMode || !player || !player.team) return [];
      return (this.players || []).filter((p) => p && p !== player &&
        p.team === player.team && (!aliveOnly || !p.dead));
    }
    /** 该阵营是否还有存活角色 */
    teamAlive(team) {
      return (this.players || []).some((p) => p && p.team === team && !p.dead);
    }
    /**
     * ★ 2v2 胜负：任一方的两名角色全部阵亡 → 另一方获胜。
     *   返回获胜阵营（'A' / 'B'），还没有阵营全灭时返回 null。
     */
    wipedTeam() {
      if (!this.teamMode) return null;
      const teams = ['A', 'B'];
      const alive = teams.filter((t) => this.teamAlive(t));
      return alive.length === 1 ? alive[0] : (alive.length === 0 ? 'none' : null);
    }

    /**
     * ★ 技能发动动画的统一入口。
     * 绝大多数技能由 ui.log() 从「XX 发动【技能】」日志兜底自动播横幅；
     * 少数没有这类日志的锁定技（看破 / 藏拙等）在这里显式播一次。
     * 假 UI（headless 自测）没有这个方法时静默跳过，不影响规则结算。
     */
    announceSkill(player, name) {
      if (this.aborted) return;
      if (this.ui && typeof this.ui.skillFX === 'function') {
        this.ui.skillFX(player, name);
      }
    }

    /**
     * 两名角色的距离（三国杀标准判定）。
     * 基础值取座位圈两个方向中较短的一侧：SGS.seatDistance(n, i, j)。
     * 其上叠加坐骑修正：
     *   【绝影】(+1 马) 装备在**目标**身上 → 别人算到他的距离 +1；
     *   【赤兔】(-1 马) 装备在**使用者**身上 → 他算到别人的距离 -1。
     * 既读角色上的 distanceBonus / distanceReduce 字段（早期预留接口，普通对象
     * 测试桩可直接赋值），也读 equipment.js 的真实装备，二者可叠加。
     * 不同角色之间距离最小为 1。
     */
    distance(from, to) {
      if (from === to) return 0;
      // ★ 阵亡角色不再占用座位：距离只在「存活角色围成的圈」上计算，
      //   因此阵亡者两侧的两人自动相邻（距离 1）。座位号本身不变 ——
      //   回合顺序、身份显示仍按原座次。
      const alive = (this.players || []).filter((p) => p && !p.dead);
      let i = alive.indexOf(from);
      let j = alive.indexOf(to);
      let d;
      if (i >= 0 && j >= 0) {
        d = SGS.seatDistance(alive.length, i, j);
      } else {
        // 兜底（阵亡者自己参与的距离查询，理论上不会出现）：用原座圈
        const n = this.players.length;
        i = this.players.indexOf(from);
        j = this.players.indexOf(to);
        d = SGS.seatDistance(n, i, j);
      }
      const bonus = (to.distanceBonus || 0) +
        (SGS.Equipment ? SGS.Equipment.distanceBonus(to) : 0);
      const reduce = (from.distanceReduce || 0) +
        (SGS.Equipment ? SGS.Equipment.distanceReduce(from) : 0);
      // ★ 角色技能的距离修正（【飞影】锁定技：其他角色计算与你的距离 +1）。
      //   与坐骑同层叠加，锁定技不询问；缺省钩子返回 0。
      const skillBonus = (typeof to.hook === 'function')
        ? (Number(to.hook('distanceToMe', from)) || 0) : 0;
      const skillReduce = (typeof from.hook === 'function')
        ? (Number(from.hook('distanceFromMe', to)) || 0) : 0;
      d += bonus - reduce + skillBonus - skillReduce;
      return Math.max(1, d);
    }

    /**
     * 列出这张牌当前所有合法目标（按 players 的逆时针顺序）。
     * 依据 cards.js 的 target 元数据：
     *   self        → [使用者]
     *   all         → 全场所有存活角色（含自己，如桃园结义）
     *   all-others  → 所有其他存活角色（万箭齐发 / 南蛮入侵）
     *   other       → 按 maxDistance / needCards / needWeapon 筛出的其他角色（需显式点一名）；
     *                 needCards 判定的是「任意区域有牌」（手牌 / 装备区 / 判定区）
     *   any         → 可含使用者本人，按 needHand 筛（火攻）
     *   borrow      → 其他 + 装备区有武器（借刀杀人）
     *   chain       → 所有存活角色，含自己（铁索连环，选 1~2 名）
     *
     * asType：这张牌「实际当作」什么牌来用。龙胆把【闪】当【杀】时，
     * 目标规则必须按【杀】（other / 距离 1）而不是牌面【闪】（self）来算，
     * 否则合法目标会错成使用者自己、对手卡点不动。普通牌不传即按牌面判定。
     */
    listTargets(user, card, asType) {
      // ★ 转化牌（【国色】♦ 当【乐不思蜀】）：按当作的牌型算目标规则
      const type = asType || SGS.Cards.effType(card);
      const t = SGS.Cards.targetOf(type);
      if (t.mode === 'self') {
        // ★【闪电】同一角色判定区只能有一张；自己已有闪电时不能使用
        if (type === 'shandian' &&
            (user.delayed || []).some((c) => SGS.Cards.effType(c) === 'shandian')) return [];
        // ★【烈誓】（荀采）：判定区被废除 → 不能再成为延时锦囊牌的目标
        if (SGS.Cards.isDelayed(type) && user.delayedBanned) return [];
        return [user];
      }
      if (t.mode === 'all') return this.players.filter((p) => !p.isDead());
      if (t.mode === 'all-others') return this.players.filter((p) => p !== user && !p.isDead());
      let maxD = t.maxDistance === undefined ? Infinity : t.maxDistance;
      // ★【杀】的合法距离 = 使用者当前的**武器攻击范围**（无武器默认 1），
      //   而不是牌面写死的 1。诸葛连弩范围仍是 1；范围 2~5 的武器已接入，
      //   这里会自动放宽。顺手牵羊的「距离 1」不受武器影响。
      if (SGS.Cards.isSha(asType || card.type)) {
        maxD = SGS.Equipment ? SGS.Equipment.attackRange(user) : 1;
        // ★【诈降】：本阶段使用红色【杀】无距离限制 —— 由角色技能判断，
        //   命中时把距离上限放开为无限（武器范围仍照常算，只是不再限制）。
        if (typeof user.hook === 'function' &&
            user.hook('shaIgnoreDistance', this, card, asType || card.type)) {
          maxD = Infinity;
        }
      }
      // ★ 同一角色判定区不能同时有两张同类延时锦囊：从目标列表源头排除
      const delayedDup = (type === 'lebusishu' || type === 'bingliangcunduan' ||
        type === 'shandian');
      const ok = (p) =>
        !p.isDead() &&
        // ★【烈誓】：判定区已废除的角色不能再成为延时锦囊牌的目标
        !(SGS.Cards.isDelayed(type) && p.delayedBanned) &&
        (!delayedDup ||
          !(p.delayed || []).some((c) => SGS.Cards.effType(c) === type)) &&
        (!t.needCards || SGS.Zones.hasAny(p)) &&
        (!t.needHand || (p.hand && p.hand.length > 0)) &&
        (!t.needWeapon || !!(p.equips && p.equips.weapon)) &&
        // ★【空城】这类「不能成为目标」的锁定技：从候选池源头排除
        //   （没有手牌时不能成为【杀】/【决斗】的目标）
        !(typeof p.hook === 'function' &&
          p.hook('cannotBeTarget', this, user, card, type)) &&
        this.distance(user, p) <= maxD;
      // ★【火攻】的「任意角色」包括使用者自己（mode 'any'）。
      if (t.mode === 'any') return this.players.filter(ok);
      // ★【铁索连环】可选 1~2 名任意存活角色（含自己），这里先列出全部候选，
      //   具体选几名由 selectTargets 的 chain 分支负责。
      if (t.mode === 'chain') return this.players.filter((p) => !p.isDead());
      return this.players.filter((p) => p !== user && ok(p));
    }

    /**
     * 选中一名目标（即使 1v1 也必须显式点一次，不自动指定）。
     * 玩家侧挂起在 ui.waitTarget（点高亮的角色卡），AI 侧自动取首个合法目标。
     * 选定后发起黄色直线动画：从选择方向目标方画出，再自选择方开始渐消失；
     * 动画自行播放不阻塞后续结算，因此可与【顺手牵羊】面板叠加显示。
     * @returns {Promise<object|null>} null = 玩家取消（牌不消耗）
     */
    /** AI 张华【弼昏】限制期：剑合循环后仍持有（未被穿屋失去）【弼昏】的 AI 角色 */
    bihunAiRestrict(user) {
      if (!user || user.dead || SGS.isDecider(user)) return false;
      if (typeof user.hasSkill !== 'function' || !user.hasSkill('弼昏')) return false;
      return !(user.zhanghuaState && user.zhanghuaState.off &&
        user.zhanghuaState.off['弼昏']);
    }

    /** 弼昏限制期「非敌方」判定：自己，或 AI 视角的同阵营队友（排除敌方） */
    bihunNonFoe(user, p) {
      if (!user || !p || p.dead) return false;
      if (p === user) return true;
      const foe = (this.ai && typeof this.ai.isEnemy === 'function')
        ? this.ai.isEnemy(user, p) : !(this.teamMode && this.isTeammate(user, p));
      if (foe) return false;
      const mate = (this.ai && typeof this.ai.isTeammate === 'function')
        ? this.ai.isTeammate(user, p) : (this.teamMode && this.isTeammate(user, p));
      return !!mate;
    }

    async selectTarget(user, card, targets, opts) {
      if (!targets || !targets.length) return null;
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      let target;
      if (SGS.isDecider(user)) {
        target = await this.ui.waitTarget(user, card, targets, this, opts);
      } else if (this.bihunAiRestrict(user) && !(card && card.type === 'skill')) {
        // ★【弼昏】限制期（仅限制「用牌」选目标；剑合等 skill 探测牌不拦，
        //   保证剑合循环先正常打完再进入用牌限制）：优先队友，其次自己；没有非敌方目标就直接取消
        //   （宁可这张牌留手/不用直至进弃牌阶段，也不指定敌方目标）。
        const mates = targets.filter((p) => p && p !== user && this.bihunNonFoe(user, p));
        const selfs = targets.filter((p) => p === user);
        target = mates[0] || selfs[0] || null;
        if (!target) return null;
      } else {
        // AI 对「可选自己也可选别人」的牌（火攻）优先打对手；
        // ★ 2v2：绝不指向队友 —— 先在非队友里挑，都不可选时才退回原列表；
        //   同阵营优先打残血的那个（更像人）。
        const others = targets.filter((p) => p !== user);
        let pool = others.length ? others : targets;
        // ★【火攻】可以烧自己（mode 'any'）：AI 只在「体力 ≥ 2 且自己处于
        //   连环状态」时才允许（配合属性伤害传导才划算）；否则把自己从候选里
        //   去掉 —— 一个目标都不剩就让这张牌作废（宁可不用，也不自残）。
        if (card.type === 'huogong') {
          const selfOk = (user.hp || 0) >= 2 && !!user.chained;
          pool = pool.filter((p) => p !== user || selfOk);
          if (!pool.length) return null;
        }
        // ★（AI 优化）顺手牵羊 / 过河拆桥：队友判定区有牌时**优先**帮他拆掉
        //   乐不思蜀 / 兵粮寸断 / 闪电（这是唯一该对队友用这两张牌的情况）。
        //   ★ 能改判的队友（司马懿【鬼才】）不在此列：判定牌他自己能改，
        //   队友判定区里的【闪电】对他甚至是好事，替拆等于白扔一张牌。
        const isSteal = card.type === 'shunshou' || card.type === 'guohe';
        const canModify = (p) => !!(SGS.Judge &&
          typeof SGS.Judge.canModifyJudge === 'function') &&
          SGS.Judge.canModifyJudge(p);
        // ★ 军争：AI 不透视身份 —— 「队友」一律按 AI 的推断（非军争沿用真实 team）
        const allyOf = (p) => (this.ai && typeof this.ai.isTeammate === 'function')
          ? this.ai.isTeammate(user, p) : this.isTeammate(user, p);
        // ★ 拆顺类先按「可拆的牌」收窄候选（SGS.Zones.stealPool，与 AI / UI 同源）：
        //   敌人只拆手牌 / 装备区（不替他拆判定区里的乐 / 兵 / 闪电），
        //   队友只拆判定区（帮他解控）。筛完一个都没有 → 宁可不使用这张牌。
        //   ★ AI 的 stealPool 多一层：队友判定区的【闪电】按局势评估要不要拆
        //     （劣势留着当赌雷，优势 / 均势拆掉；己方有改判不帮）。
        const stealPoolOf = (p) => (this.ai && typeof this.ai.stealPool === 'function')
          ? this.ai.stealPool(this, user, p)
          : SGS.Zones.stealPool(p, allyOf(p));
        if (isSteal && SGS.Zones && typeof SGS.Zones.stealPool === 'function') {
          pool = pool.filter((p) => stealPoolOf(p).length > 0);
          if (!pool.length) return null;
        }
        const aiFoe = (p) => (this.ai && typeof this.ai.isEnemy === 'function')
          ? this.ai.isEnemy(user, p) : !this.isTeammate(user, p);
        const clearMate = (isSteal && this.teamMode)
          ? pool.find((p) => allyOf(p) && !canModify(p) && stealPoolOf(p).length > 0)
          : null;
        if (clearMate) {
          // 只拆队友判定区那一张，不再走「挑残血敌人」的兜底
          target = clearMate;
          pool = [clearMate];
        } else if (this.teamMode) {
          const foes = pool.filter(aiFoe);
          if (foes.length) pool = foes;
          else if (this.ai && typeof this.ai.harmfulTrick === 'function' &&
                   (this.ai.harmfulTrick(card) ||
                    (SGS.Cards && SGS.Cards.isSha(card.type)))) {
            // ★ 2v2：有害单体锦囊 / **【杀】**（含转化杀）没有任何敌方合法
            //   目标时宁可不用，也绝不回头打队友。
            //   ★ 军争：内奸在其他人存活时不把主公当攻击目标（aiFoe 已排除），
            //     只剩内奸与主公时才会选主公。
            return null;
          }
        }
        // ★ 军争 AI 进攻优先级：先按身份局势分档（targetPriority 越小越优先），
        //   同档再按残血优先；非军争模式所有目标同档（0），顺序与旧版一致。
        const tierOf = (p) => (this.ai && typeof this.ai.targetPriority === 'function')
          ? this.ai.targetPriority(user, p) : 0;
        // ★（AI 优化 · 魔吕布方案③）夺炁目标摊开：魔吕布选单目标时改用
        //   SGS.MoLvBuAI.targetScore（残血 + 夺炁没拿过 / 能收掉 / 狂搭档
        //   首伤 / 击杀狂搭档拿全部炁）；其它角色仍按 (hp, maxHp)。
        //   targetScore 量纲：1 点体力 = 2.0（2027-01-02 统一量纲修订），档位权重 ×40 同步放大。
        const moAI = (SGS.MoLvBuAI && typeof SGS.MoLvBuAI.targetScore === 'function' &&
          user && typeof user.hasSkill === 'function' && user.hasSkill('夺炁'))
          ? SGS.MoLvBuAI : null;
        const sortKey = (p) => (tierOf(p) * 40) +
          (moAI ? moAI.targetScore(this, user, p, this.ai) : (p.hp || 0));
        pool = pool.slice().sort((a, b) =>
          (sortKey(a) - sortKey(b)) || ((b.maxHp || 0) - (a.maxHp || 0)));
        target = target || pool[0] || targets[0];
        await SGS.sleep(60);
      }
      if (!target) return null;
      // ★【火攻】自己为目标时不拉黄线
      if (target !== user && this.ui.showTargetLine) this.ui.showTargetLine(user, target);
      await SGS.sleep(user.isHuman ? 300 : 100); // 让「发起」段先画出来
      return target;
    }

    /**
     * 解析一张牌的全部目标（可能一对多），统一供锦囊使用。
     *  - self                 → [使用者]，不选目标、不画线
     *  - all / all-others     → 自动对全体合法目标生效，不弹选择；
     *                           从使用者向**每个**其他目标各拉一条黄线（一对多）
     *  - other                → 沿用 selectTarget 显式点一名，画一条黄线
     *  - any                  → 显式点一名（可为自己），自己为目标时不画线
     *  - borrow               → 一次点两名：借刀目标 + 攻击范围内另一名；
     *                           先画使用者→目标，再画目标→另一名
     *  - chain                → 一次点 1~2 名（可含自己），向每名目标各画一条线
     * @returns {Promise<Array>} 目标数组；空数组 = 玩家取消 / 无合法目标（牌不消耗）
     */
    /**
     * ★ 两名角色之间的两条黄线（【借刀杀人】/【离间】共用）：
     *   第一条「发起者 → 第一人」走默认轨道，第二条「第一人 → 第二人」走
     *   平行轨道（lane:1），避免 1v1 或近距时两条线完全重叠看不见。
     */
    async showTwoTargetLines(user, first, second) {
      if (!this.ui || typeof this.ui.showTargetLine !== 'function') return;
      if (first && first !== user) {
        this.ui.showTargetLine(user, first);
        await SGS.sleep(user && user.isHuman ? 300 : 100);
      }
      if (second && second !== first) {
        this.ui.showTargetLine(first, second, { lane: 1 });
        await SGS.sleep(user && user.isHuman ? 300 : 100);
      }
    }

    async selectTargets(user, card, targets) {
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      const mode = SGS.Cards.targetOf(card.type).mode;
      if (mode === 'self') return targets && targets.length ? targets : [user];
      if (mode === 'borrow') {
        let picks = null;
        if (SGS.isDecider(user)) {
          // ★ 与【铁索连环】共用同一套多人点选界面：一次点两名 → 点【确认】。
          //   pickSpec='borrow' 让界面在选完第一人后，把候选换成
          //   其【杀】的攻击范围（含使用者自己），语义与旧版两步点选一致。
          if (this.ui && typeof this.ui.waitChainTargets === 'function') {
            picks = await this.ui.waitChainTargets(user, card, targets, this, 2, 2,
              '【' + card.name + '】请点选两名角色：先点持有武器的角色，' +
              '再点其攻击范围内的【杀】目标（可点你自己的角色框），最后点【确认】。',
              { pickSpec: { kind: 'borrow' } });
          }
        } else if (targets.length) {
          if (this.bihunAiRestrict(user)) {
            // ★【弼昏】限制期借刀：借刀者与出杀对象都须是非敌方（队友/自己）
            for (const f of targets) {
              if (picks || !this.bihunNonFoe(user, f)) continue;
              const secs = this.listTargets(f, { type: 'sha' }, 'sha')
                .filter((p) => this.bihunNonFoe(user, p));
              if (secs.length) picks = [f, secs[0]];
            }
          } else {
          // ★ 2v2：优先借敌人的刀；【杀】目标优先挑「被借刀者的队友」
          //   （让他们内耗），其次任何不是自己的角色，最后才轮到自己。
          let first = targets[0];
          if (this.teamMode) {
            const foes = targets.filter((p) =>
              (this.ai && typeof this.ai.isEnemy === 'function')
                ? this.ai.isEnemy(user, p) : !this.isTeammate(user, p));
            if (foes.length) {
              const tierOf = (p) => (this.ai && typeof this.ai.targetPriority === 'function')
                ? this.ai.targetPriority(user, p) : 0;
              foes.sort((a, b) => (tierOf(a) - tierOf(b)) ||
                (a.hp || 0) - (b.hp || 0));
              first = foes[0];
            }
          }
          const seconds = this.listTargets(first, { type: 'sha' }, 'sha');
          let second;
          if (this.teamMode) {
            // ★ 军争：AI 不知道 first 的真实阵营 —— 用自己视角「像同阵营」推断
            const sameAsFirst = (p) => (this.identityMode && this.ai &&
              typeof this.ai.believesAllies === 'function')
              ? this.ai.believesAllies(user, first, p) : this.isTeammate(first, p);
            second = seconds.find((p) => p !== user && sameAsFirst(p)) ||
              seconds.find((p) => p !== user) || seconds.find((p) => p === user);
          } else {
            second = seconds.find((p) => p === user) || seconds[0];
          }
          if (second) picks = [first, second];
          }
        }
        if (!picks || picks.length < 2) return [];
        const [target, other] = picks;
        // ★ 复核：第二名必须真的在第一人的【杀】范围内（联机 / 假界面的
        //   选择器可能只做了「点两个」而没有这一步约束），不合格就按取消处理。
        const legal = this.listTargets(target, { type: 'sha' }, 'sha');
        if (legal.indexOf(other) < 0) {
          if (SGS.log) {
            SGS.log(other.name + ' 不在 ' + target.name +
              ' 的【杀】范围内，【借刀杀人】取消。', 'warn');
          }
          return [];
        }
        await this.showTwoTargetLines(user, target, other);
        return [target, other];
      }
      if (mode === 'chain') {
        // ★【铁索连环】：玩家一次点 1~2 名（含自己），点击顺序即目标顺序；
        //   AI 默认连对手，多人局会把自己也连上以放大属性伤害传导。
        const t = SGS.Cards.targetOf(card.type);
        const min = t.minTargets || 1;
        // ★【连环】：使用【铁索连环】可多指定一名角色（2 → 3）；
        //   hook 默认 0，普通角色行为完全不变。
        const bonus = (user && typeof user.hook === 'function')
          ? (user.hook('chainTargetBonus') || 0) : 0;
        const max = (t.maxTargets || 2) + bonus;
        let picks = null;
        if (SGS.isDecider(user)) {
          if (this.ui && typeof this.ui.waitChainTargets === 'function') {
            picks = await this.ui.waitChainTargets(user, card, targets, this, min, max);
          }
        } else if (targets.length) {
          if (this.bihunAiRestrict(user)) {
            // ★【弼昏】限制期铁索：只连未连环的队友与自己（队友在前、自己在后）
            const mates = targets.filter((p) => p && p !== user &&
              this.bihunNonFoe(user, p) && !p.chained);
            const selfs = targets.filter((p) => p === user && !p.chained);
            picks = mates.concat(selfs).slice(0, max);
          } else if (this.ai && typeof this.ai.tiesuoTargets === 'function') {
            // ★（AI 优化）按局势分档（口径在 ai.js 的 tiesuoTargets）：
            //   · 劣势 → 先解开己方（含自己）的连环状态，名额有余再连未连环的敌人；
            //   · 优势 / 均势 → 只连未连环的敌人（不连自己 / 队友）；
            //   · 1v1 → 旧口径 [自己, 敌人]（配合【火攻】自己），劣势时不自连。
            picks = this.ai.tiesuoTargets(this, user, targets, max);
          } else if (this.teamMode) {
            // ★ 2v2：只连敌人，绝不自连 / 连队友（属性伤害会溅到自己人）；
            //   ★ 已处于连环状态的敌人不再重复指定 —— 再连一次没有任何收益，
            //     只会浪费一张【铁索连环】和一次多目标名额。
            //   ★ 军争：内奸在其他人存活时同样不连主公（ai.isEnemy 口径）。
            const foes = targets.filter((p) =>
              ((this.ai && typeof this.ai.isEnemy === 'function')
                ? this.ai.isEnemy(user, p) : !this.isTeammate(user, p)) &&
              !p.chained);
            if (this.ai && typeof this.ai.targetPriority === 'function') {
              foes.sort((a, b) => (this.ai.targetPriority(user, a) -
                this.ai.targetPriority(user, b)) || (a.hp || 0) - (b.hp || 0));
            }
            picks = foes.slice(0, max);
          } else {
            // ★ 1v1：敌方已经连环时同样不再浪费这张牌（返回 [] 让牌不消耗）
            const foe = targets.find((p) => p !== user && !p.chained);
            picks = foe ? [user, foe] : [];
          }
        }
        if (!picks || picks.length < min) return [];
        picks = picks.slice(0, max);
        // ★【连环】：真·铁索连环（非♣转化）多连一人时补一条发动记录，
        //   UI.log 会统一兜底播技能大字 + SHU-PangTong_LianHuan.webm
        if (bonus > 0 && picks.length > (t.maxTargets || 2) &&
            !card.viaSkill && SGS.log) {
          const skName = (user.skill && user.skill.chainTargetSkill) || '连环';
          SGS.log(user.name + ' 发动【' + skName +
            '】，使用【铁索连环】额外指定一名角色为目标。', 'sys');
        }
        // 向每名目标（除自己）拉一条黄线，表示铁索连到这些人
        if (this.ui && typeof this.ui.showTargetLines === 'function') {
          this.ui.showTargetLines(user, picks);
        }
        await SGS.sleep(user.isHuman ? 260 : 100);
        return picks;
      }
      if (mode === 'all' || mode === 'all-others') {
        if (this.bihunAiRestrict(user)) return [];   // 弼昏限制期不用 AOE 锦囊
        if (!targets || !targets.length) return [];
        // ★ 一对多：向每个其他目标各画一条黄线（1v1 只有一条，多人局自动散开）
        if (this.ui && typeof this.ui.showTargetLines === 'function') {
          this.ui.showTargetLines(user, targets);
        } else if (this.ui && typeof this.ui.showTargetLine === 'function') {
          targets.forEach((p) => { if (p !== user) this.ui.showTargetLine(user, p); });
        }
        await SGS.sleep(user.isHuman ? 260 : 100); // 让「发起」段先画出来
        return targets;
      }
      const t = await this.selectTarget(user, card, targets);
      return t ? [t] : [];
    }

    /**
     * 统一的「卡牌出场」入口：让 ui.js 把这张牌从来源平滑移动到目的地，
     * 动画结束后落到展示区（或手牌区）。无动画能力（自测假界面）时直接落地，
     * 保证规则结算不受影响。
     *
     * opts：
     *   from      'hero' 强制从角色框出发（被拆 / 被牵的牌）；
     *             'equip' 从对应装备槽出发（被同槽替换下来的旧装备）
     *   dest      'showcase'（默认）| 'hand' | 'ai-hero' | 'equip'
     *   slot      dest==='equip'（或 from==='equip'）时的装备槽 key（weapon / armor / horsePlus / horseMinus）
     *   toPlayer  dest==='equip' 时装备落到谁身上
     *   faceDown  true = 移动过程中背面朝上（仅 AI 获得牌 / 其它背面场景；
     *             dest==='hand' 即玩家获得牌时一律正面，不受此值影响）
     *   asName    当作某牌时展示的小标签（「当作【闪】」）
     *   note      展示区同一位置的自定义说明（「替换弃置」等）
     *   onArrive  到达后的自定义回调（用于「收进手牌 / 装上装备」这类状态变更）
     */
    /**
     * ★ 角色「使用」或「打出」一张实体牌时的牌语音统一入口。
     * 刻意不放在 presentCard() 里：那个方法还负责判定亮牌、五谷亮牌、
     * 被拆/被牵、弃牌、装备替换、火攻展示等「牌出场但不是使用/打出」的
     * 场合，会误播。只在下面几个语义明确的时点调用：
     *   · applyPlay   出牌阶段的桃 / 酒 / 装备 / 基本牌转化
     *   · useSha / Tricks.use  目标确定之后再播（杀 / 锦囊，取消选目标不播）
     *   · askRespond  打出【闪】/【杀】响应（含 AOE、决斗）
     *   · askWuXie    使用或转化使用【无懈可击】
     *   · brink       濒死用【桃】/【酒】自救
     *   · 转化技      渐营当基本牌 / 丈八蛇矛两张牌当【杀】
     * Audio 层再用 card.id + url 短时去重，保证同一次使用只播一次。
     * 八卦阵判定这类「虚拟响应」没有实体牌，不播。
     */
    playCardVoice(player, card, asType) {
      // ★ 旧局已中止（重开 / 退出）：残留的结算链不许再出声 ——
      //   否则重开后新局会一直听到上一局决斗里连续的【杀】语音。
      if (this.aborted) return;
      if (!player || (!card && !asType)) return;
      const type = asType || (card && card.type) || null;
      if (!type) return;
      try {
        if (SGS.Audio && typeof SGS.Audio.playCard === 'function') {
          SGS.Audio.playCard(player, type, card);
        }
      } catch (e) { /* 音频失败不影响结算 */ }
    }

    /** 受到伤害的作用音效：按伤害属性 + 最终点数 + 来源（火攻 / 闪电）选文件 */
    playDamageSound(dmgType, amount, opts) {
      if (this.aborted) return;      // 同上：旧局的音效一律不再播
      try {
        if (SGS.Audio && typeof SGS.Audio.playDamage === 'function') {
          SGS.Audio.playDamage(dmgType, amount, opts || {});
        }
      } catch (e) { /* 音频失败不影响结算 */ }
    }

    /**
     * ★ 获得护甲（2026-12-30 新机制）：每名角色护甲上限 SGS.ARMOR_MAX = 5。
     *   护甲不是体力：不参与「当前体力 / 体力上限」的判定（濒死、手牌上限、
     *   桃是否可用等仍看 hp），只在因「受到伤害」而「体力变化时」先于体力
     *   被扣减（见 Game.damage ③ 体力变化事件）。
     * @returns {number} 实际获得的护甲点数（封顶后）
     */
    gainArmor(player, amount) {
      if (!player || player.dead) return 0;
      const cap = (typeof SGS.ARMOR_MAX === 'number') ? SGS.ARMOR_MAX : 5;
      const before = Math.max(0, Math.min(cap, player.armor || 0));
      const after = Math.max(0, Math.min(cap, before + (amount || 0)));
      player.armor = after;
      return after - before;
    }

    /**
     * ★ 回复体力的唯一入口：所有形式（桃 / 濒死酒自救 / 桃园结义 /
     *   白银狮子失去 / 矢北）都走这里，保证「加血」音效不漏、不重复。
     *   只在体力真正增加时播；满血 / 已到上限时不播，也不溢出。
     * ★ 回复体力事件流程（2026-12-29 用户口径，顺序不可调换）：
     *   回复体力前（占位：目前无技能钩子）
     *   → 回复体力时（孙权【救援】healReplace：可把本次回复改写掉）
     *   → 体力变化事件（体力变化前 → 体力变化时：加血 →
     *     体力变化后：音效/特效、荀彧【抚宁】onHpChanged）
     *   →（濒死结算：回复体力本身不会引发；濒死求桃中的回复由 brink 循环继续判定）
     *   → 回复体力后（其他角色：戏志才【先辅】onOtherHealed）。
     * @returns {number} 实际回复点数
     */
    async healPlayer(player, amount) {
      if (this.aborted) return 0;    // 旧局已中止：不再改体力 / 播加血音效
      if (!player) return 0;
      amount = amount || 1;
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      // ── 回复体力前：占位（目前无技能钩子；预留给「回复成立前」类效果）──
      // ── 回复体力时：「回复体力改为…」钩子（孙权主公技【救援】）──────────
      //   在真正加血之前询问**其他角色**的技能（「回复体力时」先于「体力变化时」）；
      //   返回 true = 本次回复已被改写成别的效果（通常由钩子自己完成：
      //   令主公回复体力 + 回复者摸牌），这里不再加血、不播加血音效，返回 0。
      if (Array.isArray(this.players)) {
        // ★ 同一时机多名角色（孙权【救援】等）：从当前回合角色起逆时针依次询问
        for (const q of this.sameTimingOrder()) {
          if (!q || q === player || q.dead) continue;
          if (!q.skill || typeof q.hook !== 'function') continue;
          let replaced = false;
          try {
            replaced = await q.hook('healReplace', this, player, amount);
          } catch (e) { replaced = false; }
          if (replaced) return 0;
        }
      }
      // ── 体力变化事件（回复体力内嵌）──────────────────────────────
      //   体力变化前：占位（暂无技能钩子；预留给「加血前」类效果）
      //   体力变化时：回复体力（不超过体力上限）
      const before = player.hp;
      player.hp = Math.min(player.maxHp, player.hp + amount);
      const gained = player.hp - before;
      //   体力变化后：音效 / 特效 → 体力变化后钩子（荀彧【抚宁】onHpChanged）
      if (gained > 0) {
        try {
          if (SGS.Audio && typeof SGS.Audio.playHeal === 'function') SGS.Audio.playHeal();
        } catch (e) { /* 音频失败不影响结算 */ }
        // ★ 回复体力动画（绿色 / 金色闪光 + 光环 + 上升光点 + +N 飘字）
        if (this.ui && typeof this.ui.showHealFX === 'function') {
          try { this.ui.showHealFX(player, gained); } catch (e) { /* 动画失败不影响结算 */ }
        }
      }
      // ★「体力值变化后」（荀彧【抚宁】）：回复同样算一次变化
      if (gained > 0) await this.noteHpChanged(player, gained, 'heal');
      // ── 回复体力后：「其他角色回复体力后」（戏志才【先辅】）────────────
      //   在体力变化事件之后（濒死求桃中的回复由 brink 循环继续判定）；
      //   同步通知，不 await —— 先辅的回应只做「改体力 + 写日志 + render」。
      if (gained > 0 && Array.isArray(this.players)) {
        // ★ 同一时机多名角色（戏志才【先辅】等）：从当前回合角色起逆时针依次结算
        for (const q of this.sameTimingOrder()) {
          if (!q || q === player || q.dead) continue;
          if (!q.skill || typeof q.hook !== 'function') continue;
          // ★ 钩子统一 await（【先辅】等可能继续连锁回复；不再假定同步）
          try { await q.hook('onOtherHealed', this, player, gained); } catch (e) { /* 忽略 */ }
        }
      }
      return gained;
    }

    /**
     * ★「体力值变化后」的统一通知（荀彧【抚宁】：「每轮你的体力值首次变化后」）。
     * 三个改体力的入口各自在结算完之后调一次：
     *   · Game.damage（受到伤害）→ delta 为负；
     *   · Game.loseHp（失去体力，含【绝情】）→ delta 为负；
     *   · Game.healPlayer（回复体力）→ delta 为正。
     * ★ 只在「真正变化了」且本人还活着、对局未结束时通知。
     * ★ 体力减少（受伤 / 失去体力）时即使这一下把人打到 0 点（濒死）也照常
     *   通知 —— 伤害事件流程（2026-12-29）：体力变化后（抚宁）在**濒死结算
     *   之前**，交给同色牌回复的 1 点体力可能直接把自己拉回 1 点、免于濒死。
     *   回复体力（delta > 0）时仍跳过 hp <= 0（还在濒死抢救中途、尚未脱离濒死）。
     * @param {object} player 体力变化的角色
     * @param {number} delta  变化量（负 = 减少）
     * @param {string} reason 'damage' | 'loseHp' | 'heal' | 技能名
     */
    async noteHpChanged(player, delta, reason) {
      if (!player || player.dead || !delta) return;
      if (this.over || this.aborted) return;
      if (typeof player.hp !== 'number') return;
      if (delta > 0 && player.hp <= 0) return;
      if (typeof player.hook !== 'function') return;
      try {
        await player.hook('onHpChanged', this, delta, reason || '');
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          try { console.warn('[hp] 体力变化后钩子异常', e); } catch (e2) { /* 忽略 */ }
        }
      }
    }

    /**
     * ★「调整体力」：把角色的当前体力直接改为目标值（夹在 0..maxHp 之间）。
     *   只走「体力变化事件」——体力变化前（占位）→ 体力变化时：直接改写 hp →
     *   体力变化后：音效 / 飘字、伤逝复查、onHpChanged（荀彧【抚宁】、云外镜【相生】）。
     *   不走伤害 / 回复体力结算：不扣护甲、不吃加伤减伤、不触发救援 / 先辅 /
     *   「受到伤害后」等专属钩子。云外镜【镜转】「将体力调整至 X」用。
     *   ★ 镜转传进来的 X 恒 ≥ 1，不会把人调整到 0（本方法不做濒死结算）。
     * @param {object} player 调整体力的角色
     * @param {number} targetHp 目标体力值
     * @param {object} opts { reason: 技能名（日志 / onHpChanged 用） }
     * @returns {Promise<number>} 实际变化量（正 = 增加，负 = 减少；0 = 未变化）
     */
    async adjustHp(player, targetHp, opts) {
      opts = opts || {};
      if (this.aborted) return 0;
      if (!player || player.dead) return 0;
      await this.waitHandBelowXSettled();
      targetHp = Math.floor(Number(targetHp));
      if (!Number.isFinite(targetHp)) return 0;
      targetHp = Math.max(0, Math.min(player.maxHp, targetHp));
      const before = player.hp;
      if (targetHp === before) return 0;
      // ── 体力变化前：占位（目前无技能钩子）──────────────────────────
      // ── 体力变化时：直接调整体力 ───────────────────────────────────
      player.hp = targetHp;
      const delta = targetHp - before;
      // ── 体力变化后：音效 / 特效 ────────────────────────────────────
      if (delta > 0) {
        try {
          if (SGS.Audio && typeof SGS.Audio.playHeal === 'function') SGS.Audio.playHeal();
        } catch (e) { /* 音频失败不影响结算 */ }
        if (this.ui && typeof this.ui.showHealFX === 'function') {
          try { this.ui.showHealFX(player, delta); } catch (e) { /* 动画失败不影响结算 */ }
        }
      } else {
        // 减少：体失音效 + 受击抖动 + 飘字（与失去体力同款，不是伤害）
        this.playDamageSound('normal', -delta, { sound: 'self' });
        if (this.ui && typeof this.ui.shakeHero === 'function') {
          try { this.ui.shakeHero(player, -delta, 'normal'); } catch (e) { /* 动画失败不影响结算 */ }
        }
      }
      if (SGS.log) {
        SGS.log(player.name + ' 将体力调整至 ' + targetHp +
          (opts.reason ? '（【' + opts.reason + '】）' : '') + '，体力 ' +
          Math.max(0, player.hp) + '/' + player.maxHp + '。', delta > 0 ? 'heal' : 'dmg');
      }
      // ★【伤逝】复查「手牌数 < X」：体力变小 → X 变大，与失去体力同一时机
      if (delta < 0) await this.checkHandBelowX(player, { direct: true });
      if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
      await SGS.sleep(220);
      // ★「体力值变化后」：抚宁 / 相生都在这里被通知
      await this.noteHpChanged(player, delta, opts.reason || 'adjustHp');
      return delta;
    }

    /**
     * ★「失去体力」的唯一入口（与「受到伤害」严格区分）。
     * 【苦肉】/【绝情】/【矢北】这类效果都用这里，保证：
     *   · 不吃【藤甲】火焰加伤、【白银狮子】减伤 —— 失去体力不是伤害；
     *   · 不触发「受到伤害后」钩子（onDamaged），也不做铁索属性传导；
     *   · 照常做【伤逝】的「手牌数 < X」复查与濒死 / 阵亡结算。
     * ★ 失去体力事件流程（2026-12-29 用户口径，顺序不可调换）：
     *   失去体力前（占位：目前无技能钩子）→ 失去体力时 →
     *   体力变化事件（体力变化前 → 体力变化时：扣体力 →
     *     体力变化后：音效/飘字、伤逝复查、荀彧【抚宁】onHpChanged）→
     *   濒死结算（含阵亡 / 胜负）→ 失去体力后（黄盖【诈降】onHpLost）。
     * 一次失去多点体力只结算一次 onHpLost（与「失去1点体力后」的官方口径一致）。
     * @param {object} target 失去体力的角色
     * @param {number} amount 点数（默认 1）
     * @param {object} opts   { reason, source }：reason 只用于日志文案
     * @returns {Promise<number>} 实际失去的点数
     */
    async loseHp(target, amount, opts) {
      opts = opts || {};
      amount = amount || 1;
      // ── 失去体力前：占位（目前无技能钩子；不能失去时直接返回）──────────
      if (!target || target.dead || amount <= 0) return 0;
      // ── 失去体力时：本次失去事件的点数确定 ─────────────────────────
      const before = target.hp;
      // ── 体力变化事件（失去体力内嵌）──────────────────────────────
      //   体力变化前：占位（暂无技能钩子；预留给「扣血前」类效果）
      //   体力变化时：扣体力
      target.hp -= amount;
      const lost = before - target.hp;
      //   体力变化后：音效/飘字 → 伤逝复查 → 体力变化后钩子（荀彧【抚宁】）
      // 失去体力不是伤害：音效统一走 08【体失】（sound:'self' → SOUND_FILE['self']），
      // 数值飘字照常显示，便于察觉
      this.playDamageSound('normal', amount, { sound: 'self' });
      if (SGS.log) {
        SGS.log(target.name + ' 失去 ' + amount + ' 点体力' +
          (opts.reason ? '（【' + opts.reason + '】）' : '') + '，体力 ' +
          Math.max(0, target.hp) + '/' + target.maxHp + '。', 'dmg');
      }
      if (this.ui && typeof this.ui.shakeHero === 'function') {
        this.ui.shakeHero(target, amount, 'normal');
      }
      // ★【伤逝】复查「手牌数 < X」：体力变小 → X 变大，与伤害同一时机
      await this.checkHandBelowX(target, { direct: true });
      this.ui.render(this);
      await SGS.sleep(280);
      // ★「体力值变化后」（荀彧【抚宁】）：失去体力同样算一次变化
      await this.noteHpChanged(target, -lost, 'loseHp');
      // ── 濒死结算（含阵亡 / 胜负）────────────────────────────────
      if (target.hp <= 0) await this.brink(target);
      if (target.hp <= 0 && !this.over) {
        await this.onDeath(target, opts.source || null);
        if (this.identityMode) {
          if (this.checkIdentityWin()) this.gameOver(null);
        } else if (this.teamMode) {
          // ★ 2v2：只有「一个阵营全灭」才结束对局
          if (this.wipedTeam()) this.gameOver(opts.source || null);
        } else {
          this.gameOver(opts.source || null);
        }
      }
      // ── 失去体力后：黄盖【诈降】等锁定技在濒死结算之后自动结算 ─────────
      //   本人已阵亡（濒死没救回来）/ 对局已结束不触发（与「受到伤害后」同口径）。
      if (!target.dead && !this.over &&
          target.skill && typeof target.skill.onHpLost === 'function') {
        await target.skill.onHpLost(this, target, amount,
          { reason: opts.reason || null, source: opts.source || null });
      }
      return lost;
    }

    async presentCard(card, fromPlayer, opts) {
      opts = opts || {};
      // ★ 旧局已被中止（重开 / 离开对局）：这条异步链是上一局残留的，
      //   绝不能再往界面里放牌。典型症状：【晏如】停在弃牌面板上点「重开」，
      //   旧流程 resolve(null) 后继续飞牌，新局一开局先播上一局的弃牌动画。
      if (this.aborted) return;
      // ★ 若这张实体牌此刻装备在身上（技能把装备区的「牌」当素材使用/打出），
      //   飞牌起点自动改成对应装备槽，而不是错误地从手牌区出发。
      //   只在调用方没有显式指定 from 时补，过河拆桥 / 替换旧装备等不受影响。
      const zoneEntry = (fromPlayer && SGS.Zones && SGS.Zones.find)
        ? SGS.Zones.find(fromPlayer, card.id) : null;
      if (!opts.from && zoneEntry && zoneEntry.zone === 'equip') {
        opts = Object.assign({}, opts, {
          from: 'equip', slot: zoneEntry.zoneKey
        });
      }
      // ★ 全场公开的【获得牌】：装备区 / 判定区的牌本来就是明牌，谁都看得见，
      //   被牵走时飞牌一律正面 —— 藏成牌背反而是错的。
      //   唯一的来源是区域层的 faceUp（手牌 false、装备区/判定区 true）；
      //   调用方显式给了 public 就尊重调用方（五谷丰登亮出的牌走这条）。
      //   ★ 只对「进手牌」的飞牌生效：过河拆桥这类是【弃置】（dest 默认
      //     showcase，进弃牌堆），没有获得者，压根不是获得牌，不该带 public。
      const toHandFx = opts.dest === 'hand' || opts.dest === 'ai-hero';
      if (toHandFx && opts.public === undefined && zoneEntry && zoneEntry.faceUp) {
        opts = Object.assign({}, opts, { public: true });
      }
      if (this.ui && typeof this.ui.flyCard === 'function') {
        await this.ui.flyCard(card, fromPlayer, opts);
        return;
      }
      // 无 DOM 动画的界面：直接完成落地效果
      if (opts.onArrive) opts.onArrive();
      else if ((opts.dest || 'showcase') === 'showcase' &&
               this.ui && typeof this.ui.showTableCard === 'function') {
        this.ui.showTableCard(card, opts.asName, opts.note);
      }
    }

    /**
     * ★ 统一「实体牌离场」：把一张「牌」从原区域取走并进入弃牌堆。
     *
     * 技能描述里写「牌」= 手牌区 + 装备区四槽（不含判定区），
     * 【龙魂】/【渐营】/【火计】/【看破】等转化技可以把已装上的装备牌
     * 当素材使用或打出。Player.removeCard() 已能同时从两个区域取走，
     * 这里再统一：
     *   · 进弃牌堆（不管来源是手牌还是装备区）
     *   · 若来自装备区 → 结算「失去装备区里的牌」（【白银狮子】回血等）
     *   · 返回 SGS.Zones 条目（zone / zoneKey），供飞牌起点定位
     * 所有转化路径与普通出牌都改走这里，避免各处重复 removeCard + discard
     * 而漏掉装备区的「失去」结算。
     */
    async discardConsumed(player, card, opts) {
      if (!player || !card) return null;
      // ★ 旧局已中止：不再改牌堆 / 不再弹「手牌数变为 1」的询问（重开后残留流程）
      if (this.aborted) return null;
      const entry = (SGS.Zones && SGS.Zones.findConversionCard)
        ? SGS.Zones.findConversionCard(player, card.id) : null;
      if (!entry) return null;
      const removed = player.removeCard(card.id);
      const zone = player.lastRemovedZone ? player.lastRemovedZone() : null;
      if (player.clearRemovedZone) player.clearRemovedZone();
      const real = removed || card;
      this.deck.discard(real);
      if (zone && zone.zone === 'equip' &&
          typeof this.onEquipmentLost === 'function') {
        await this.onEquipmentLost(player, real);
      }
      // ★【法箓】这类「因**弃置**进弃牌堆」的锁定技：只认调用方显式声明的
      //   弃置（使用 / 打出 / 转化素材不传 discard，不算弃置）。
      if (opts && opts.discard) await this.noteDiscards(player, [real]);
      // ★ 牌离手 → 手牌数可能变为 1：【和衷】的询问属于「插入结算」，
      //   当前效果必须停在这里等它问完并结算完。用强制闸门（waitHandBelowXSettled）：
      //   队列此刻正在跑（和衷的面板已弹出）也照等，别的角色不能先操作。
      await this.waitHandBelowXSettled();
      return entry;
    }

    /**
     * ★【烈誓】（荀采）「废除判定区」：
     *   · 判定区已有的牌**直接置入弃牌堆**（不是弃置，不触发【法箓】类）；
     *   · 之后该角色**整局**不能再成为延时锦囊牌的目标
     *     （Game.listTargets 从候选池源头排除，UI 面板也就点不到）。
     */
    async banDelayedZone(player) {
      if (!player || player.dead) return false;
      if (player.delayedBanned) return false;
      const cards = (player.delayed || []).slice();
      player.delayed = [];
      cards.forEach((c) => this.deck.discard(c));
      player.delayedBanned = true;
      if (SGS.log) {
        SGS.log(player.name + ' 废除判定区' +
          (cards.length
            ? '，' + cards.map((c) => '【' + c.name + '】').join('') + '置入弃牌堆'
            : '') + '（本局不能再成为延时锦囊牌的目标）。', 'sys');
      }
      if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
      return true;
    }

    /**
     * ★「这些牌因弃置进了弃牌堆」的统一收口（张琪瑛【法箓】）。
     *   弃牌阶段 / 过河拆桥 / 寒冰剑 / 麒麟弓 / 贯石斧 这些「直接 deck.discard」
     *   的路径由调用方显式调用；走 discardConsumed 的弃置传 { discard: true }。
     */
    async noteDiscards(player, cards) {
      const list = (cards || []).filter(Boolean);
      if (!list.length || !player || player.dead || this.aborted) return;
      if (typeof player.hook === 'function') {
        await player.hook('onCardsDiscarded', this, list);
      }
    }

    /**
     * ★ 一次性亮出 / 打出多张牌：玩家自己弃多张时所有飞牌同时起飞、
     *   同时落地，展示区也一次性让位，不再一张张串行蹦出来。
     * 无批量动画能力（假界面 / AI / 单张）自动退化成逐张 presentCard，
     * 规则结算与展示区标签条数完全不变。
     */
    async presentCards(cards, fromPlayer, opts) {
      cards = (cards || []).filter(Boolean);
      if (!cards.length) return;
      // ★ 旧局已中止：批量飞牌同样不再落到新界面上（与 presentCard 同口径）
      if (this.aborted) return;
      // ★ 来源可能混合：手牌 + 装备区（【三陈】这类「弃置三张牌」）。批量
      //   飞牌只支持同一来源，于是逐张走 presentCard —— 它会给装备区的牌
      //   自动补 from:'equip' + slot，从对应装备槽起飞而不是手牌区。
      const mixed = cards.some((c) => {
        if (!fromPlayer || !SGS.Zones || typeof SGS.Zones.find !== 'function') return false;
        const ze = SGS.Zones.find(fromPlayer, c.id);
        return !!(ze && ze.zone === 'equip');
      });
      if (!mixed && this.ui && typeof this.ui.flyCards === 'function') {
        await this.ui.flyCards(cards, fromPlayer, opts || {});
        return;
      }
      // ★ 混合来源（手牌 + 装备区，如【三陈】）或没有 flyCards：逐张 presentCard，
      //   但**并行**发起（与弃牌阶段一样一次性弃完，不再一张张串行）；
      //   多张进展示区时带错位参数 → 与 flyCards 退化路径同款「部分重叠」。
      opts = opts || {};
      const dest = opts.dest || 'showcase';
      const n = cards.length;
      const stagger = dest === 'showcase' && n > 1 && !opts.onArrive;
      await Promise.all(cards.map((c, i) => {
        const o = stagger
          ? Object.assign({}, opts, {
            stackCount: n, stackIndex: i,
            delay: (opts.delay || 0) + i * 110
          })
          : opts;
        return this.presentCard(c, fromPlayer, o);
      }));
    }

    /**
     * ★ 一次性把「若干张手牌」交给另一名角色（背面朝上、多张部分重叠的模板，
     *   与曹冲【称象】收牌同一套观感）：
     *   · 所有牌**同时起飞、同时落地**，每张只露 1/3、后一张盖住前一张 2/3；
     *   · 正反面由 ui.flyCard 统一判：提供者 / 获得者本机真人才看正面，
     *     其余人（含单机里的 AI 对阵 AI）只看牌背；
     *   · 落地时逐张「离开提供者手牌 → 进入获得者手牌」，全部落地后统一重绘一次
     *     （opts.deferRender 由调用方自己收尾，如【缔盟】两个方向同时飞）。
     *   · 获得者是本机真人时改走 ui.flipInsertIntoHand 一次性插入手牌
     *     （旧牌 FLIP 让位 + 多张错峰飞入最终格子），比逐张更稳。
     * 无动画能力（假界面 / 无 flyCard）时同步完成落地，规则不受影响。
     */
    async presentHandBatch(from, to, cards, opts) {
      opts = opts || {};
      const list = (cards || []).filter(Boolean);
      if (!list.length || this.aborted) return;
      const move = () => {
        list.forEach((c) => {
          if (from && typeof from.removeCard === 'function') from.removeCard(c.id);
          if (to && Array.isArray(to.hand) && to.hand.indexOf(c) < 0) to.hand.push(c);
        });
      };
      const render = () => {
        if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
      };
      // ① 本机真人接收：一次「插入手牌」动画
      if (to && to.isHuman && this.ui &&
          typeof this.ui.flipInsertIntoHand === 'function' &&
          typeof document !== 'undefined' && document.querySelectorAll) {
        // 起飞点尽量取「提供者」的角色框，看上去才是从他那里递过来的
        let sourceRect = opts.sourceRect;
        if (!sourceRect && from && typeof this.ui.heroEl === 'function') {
          try {
            const el = this.ui.heroEl(from);
            const r = el && typeof el.getBoundingClientRect === 'function'
              ? el.getBoundingClientRect() : null;
            if (r && r.width) {
              sourceRect = { left: r.left, top: r.top, width: r.width, height: r.height };
            }
          } catch (e) { /* 无 DOM 忽略 */ }
        }
        const ok = await this.ui.flipInsertIntoHand(list, to, this, {
          commit: move,
          sourceRect: sourceRect
        });
        if (ok) { if (!opts.deferRender) render(); return; }
        move();
        if (!opts.deferRender) render();
        return;
      }
      // ② 其他角色：背面朝上、多张部分重叠，同时起飞同时落地
      const n = list.length;
      await Promise.all(list.map((card, i) => this.presentCard(card, from, {
        dest: 'ai-hero',
        toPlayer: to,
        faceDown: true,
        stackIndex: i,
        stackCount: n,
        delay: opts.delay || 0,
        onArrive: () => {
          if (from && typeof from.removeCard === 'function') from.removeCard(card.id);
          if (to && Array.isArray(to.hand) && to.hand.indexOf(card) < 0) to.hand.push(card);
        }
      })));
      if (!opts.deferRender) render();
    }

    /**
     * ★【伤逝】「手牌离手」复查的排队入口。
     *
     * 为什么不能在这里直接摸牌（曾经的做法，也是「立刻执行」特例的残留）：
     *   removeCard() 几乎总发生在别的流程中间 —— 出牌打出一张、翦灭弃色、
     *   过河拆桥拆牌…… 如果在同一同步栈里立刻 drawCards()，摸牌动画就会
     *   插进对方那套动画里；更要紧的是调用方在 removeCard 之后往往还有一次
     *   ui.render()，那次重绘会把「正在飞入手牌」的真牌节点重建成可见节点，
     *   于是飞牌期间落点位置就冒出一张真牌 —— 表现就是「伤逝的飞牌和普通
     *   角色不一样，落点位置还会渲染」。
     *   改成登记 + 微任务结算：等这一轮同步工作（含调用方随后的 render）
     *   全部走完，再按普通 drawCards 摸牌，动画与正常摸牌完全一致。
     *
     * 同一角色在一轮里可能被多次 removeCard，排队时去重，只在 flush 时
     * 复查一次（hook 内部仍会再判一次「手牌数 < X」，不会多摸）。
     */
    queueHandBelowX(player) {
      if (!player) return;
      const q = this._handBelowXPending || (this._handBelowXPending = []);
      if (q.indexOf(player) < 0) q.push(player);
      if (this._handBelowXFlush) return;
      this._handBelowXFlush = Promise.resolve()
        .then(() => this.flushHandBelowX())
        .catch((e) => {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[game] 伤逝复查失败', e); } catch (e2) {}
          }
        })
        .then(() => {
          this._handBelowXFlush = null;
          // ★ 收尾竞态兜底：flush 判空返回 与 清空标志 之间若又有人入队，
          //   这里补排一次（queue 内部去重，hook 还会再判条件，不会多摸）。
          const rest = this._handBelowXPending;
          if (rest && rest.length) this.queueHandBelowX(rest[0]);
        });
    }

    /** 依次结算排队中的「手牌数 < X」复查 */
    async flushHandBelowX() {
      // ★ 标记「正在队列内部结算」：钩子（【和衷】展示摸牌、【伤逝】摸牌）
      //   里会再次触发摸牌 / 弃牌，那些入口会调 settleHandBelowX() ——
      //   必须让它立刻返回，否则队列会等自己，永远解不开。
      this._handBelowXBusy = true;
      try {
        for (;;) {
          const q = this._handBelowXPending;
          if (!q || !q.length) return;
          const p = q.shift();
          // deferred：手牌离手后的延后复查。濒死自救期间（hp<=0）不在这里
          // 弹「是否发动」，否则会和自救面板抢同一个 pending。
          await this.checkHandBelowX(p, { deferred: true });
          // ★ 同一条队列里还有「手牌数变为 1」（【和衷】）：每个角色只查一次，
          //   查完从名单里摘掉（下次再降到 1 才会重新入队）。
          const one = this._handOnePending;
          const i = one ? one.indexOf(p) : -1;
          if (i >= 0) {
            one.splice(i, 1);
            await this.checkHandOne(p);
          }
        }
      } finally {
        this._handBelowXBusy = false;
      }
    }

    /**
     * ★【和衷】登记：手牌恰好剩一张时延后复查（与【伤逝】同一队列）。
     * 两个入口都会调它：Player.removeCard（降到 1）与 Game.noteHandGained（涨到 1）。
     */
    queueHandOne(player) {
      if (!player) return;
      const list = this._handOnePending || (this._handOnePending = []);
      if (list.indexOf(player) < 0) list.push(player);
      this.queueHandBelowX(player);
    }

    /**
     * ★ 手牌**增加**后的复查（【和衷】的「0 → 1 也算变为 1」）。
     * 摸牌（drawCards）与各种「获得牌」（顺手牵羊 / 五谷丰登 / 借刀杀人的武器）
     * 都会让手牌数变化；只要变化后**恰好是 1 张**，与「离手到 1 张」同样触发。
     * 只登记、不在这里结算 —— 复用【伤逝】那条延后队列，避免摸牌动画插进
     * 调用方还没走完的流程里。
     */
    noteHandGained(player) {
      if (!player || player.dead || this.over) return;
      if ((player.hand || []).length !== 1) return;
      this.queueHandOne(player);
    }

    /** ★【和衷】统一检查入口：手牌数恰好为 1 时询问是否发动（角色自己记账） */
    async checkHandOne(player) {
      if (!player || player.dead || this.over) return;
      if ((player.hand || []).length !== 1) return;
      const hook = player.skill && player.skill.onHandOne;
      if (typeof hook !== 'function') return;
      await hook(player, this);
    }

    /** 等排队中的复查全部结算完（收尾 / 自测用） */
    handBelowXSettled() {
      return this._handBelowXFlush || Promise.resolve();
    }

    /**
     * ★【和衷】的「插入结算」闸门：把当前这条效果**暂停**在这里，等
     * 「手牌数变为 1」的询问与结算（展示 + 摸牌 + 多结算记账）全部做完，
     * 再继续往下跑。
     *
     * 为什么必须这样：延后队列是异步的（牌离手的同一个同步栈里不能弹面板），
     * 如果调用方不等它，效果会继续跑完、甚至整个回合都结束了，而和衷的
     * 面板还挂着 —— 玩家拖到自己回合才点「发动」，就变成「在自己回合发动
     * 和衷」（回合开始的限次已经重置），明显不是该技能的结算方式。
     *
     * 调用点（都要 await）：
     *   · Game.discardConsumed —— 任何「牌离手」（出牌 / 打出 / 弃置 / 转化）
     *   · Game.drawCards —— 摸牌让手牌「涨到 1」（与 noteHandGained 对应）
     *   · Tricks.use —— 多结算前 + 一整张锦囊结算完之后（拆顺 / 五谷 / 借刀）
     *   · Game.runTurn —— 每个阶段结束、回合推进之前
     *   · 斗地主【飞扬】—— 弃掉两张牌之后
     * ★ 队列自己正在跑（_handBelowXBusy）时直接返回：钩子里再摸牌 / 弃牌
     *   不能等自己，否则死锁。
     */
    async settleHandBelowX() {
      if (this._handBelowXBusy) return;
      if (typeof this.handBelowXPending !== 'function' ||
          !this.handBelowXPending()) return;
      await this.handBelowXSettled();
    }

    /**
     * ★【和衷】全局闸门：「手牌数变为 1」的延后队列（伤逝复查 → 和衷询问 /
     *   展示 / 摸牌 / 记账）**全部**结算完才返回 —— 与 settleHandBelowX()
     *   不同，队列此刻正在跑（典型：和衷的面板正等着费祎选「大于 / 小于」）
     *   也照等，绝不放行。
     *
     * 为什么需要：费祎触发【和衷】的那一刻可能发生在任何「牌离手 / 涨到 1 张」
     * 的流程中间（杀 → 闪、万箭 / 决斗响应、雌雄双股剑弃牌、涯角拆牌、装备
     * 离手、给牌 / 被拿牌…）。延后队列是微任务，外层流程不会自动停下；
     * 只要「别的角色要行动 / 要被询问 / 要推进结算」的入口先调这里，和衷
     * 结算期间其他角色就一律等候，直到和衷结算结束。
     * 调用点：askOptional / askChoice / askRespond / askWuXie / askWuXieOnce /
     *   selectTarget / selectTargets / pickDisposables / askBrinkRescue /
     *   askOthersForTao / damage / healPlayer，以及各「手牌变 1 却没走
     *   discardConsumed / drawCards」的收尾（装备 / 给牌 / 雌雄 / 涯角…）。
     * ★ 和衷 / 伤逝自己在队列内部弹出的询问带 opts.handBelowX = true 直通，
     *   否则会等自己而死锁；drawCards 里的 settleHandBelowX() 保持原样
     *   （_handBelowXBusy 时直接返回）以免和衷摸牌时自锁。
     */
    async waitHandBelowXSettled() {
      for (let i = 0; i < 4; i++) {
        const cur = this._handBelowXFlush;
        if (!cur) return;
        try { await cur; } catch (e) { /* 队列自身已有 catch，这里兜底 */ }
      }
    }

    /** 是否有排队中的「手牌数 < X」复查（可能正在弹【伤逝】询问） */
    handBelowXPending() {
      return !!(this._handBelowXFlush ||
        (this._handBelowXPending && this._handBelowXPending.length));
    }

    /**
     * ★【伤逝】统一检查入口：X = 已损失体力值（最高 = 体力上限），手牌数
     * 小于 X 后摸至 X 张。
     * 触发条件只看「手牌数 < X」，与是否失去体力无关；调用方有三处：
     *   · queueHandBelowX —— 任何手牌离手（Player.removeCard 统一收口，延后结算）
     *   · Game.damage / 矢北直接失血 —— X 因体力流失而变大（当场 await，
     *     摸到的【桃】要赶在濒死结算之前到手）
     *   · 体力降到 0 / 负数时同样复查（X 取到上限），在进入濒死之前补牌
     * 摸牌走常规 drawCards（含飞牌动画）；调用前已判条件，不会重复摸。
     */
    async checkHandBelowX(player, opts) {
      // ★ 只排除「已经阵亡结算完」的角色，不能用 isDead()（它等价于 hp<=0）：
      //   体力刚被打到 0 时正处于「濒死之前」的窗口，【伤逝】必须在这里
      //   触发（X 取到体力上限），摸到的【桃】才能用于自救。真正阵亡后
      //   onDeath 会打上 player.dead 标记，那时不再补牌。
      if (!player || player.dead) return;
      const hook = player.skill && player.skill.onHandBelowX;
      if (typeof hook !== 'function') return;
      // opts.deferred —— 由 queueHandBelowX 的延后 flush 传入：那一段可能
      // 正好落在濒死自救循环里，技能询问要避开（详见角色钩子里的判定）。
      await hook(player, this, opts || {});
    }

    /**
     * 摸牌并播放动画。
     *
     *  · 玩家自己摸牌：ui.flipInsertIntoHand() 先把牌插进手牌 —— 旧牌 FLIP
     *    平滑让位到新位置，新牌【正面朝上】从展示区飞进自己最终的格子。
     *    动画内部已完成 push + render（返回 handled=true），这里不重复入队。
     *  · AI 摸牌：手牌不可见，沿用「背面朝上叠放飞向 AI 角色框」，落地后入队。
     *  · 无 DOM 动画能力（自测假界面）：直接落地，规则结算完全不受影响。
     * 摸牌阶段（2 张）/ 无中生有（2 张）/ 重铸 / 雌雄双股剑等都走这里。
     */
    async drawCards(p, n) {
      // ★ 旧局已中止：残留的摸牌链不再抽牌堆、不再播摸牌动画（重开后会串到新局）
      if (this.aborted) return [];
      const cards = this.deck.draw(n);
      if (!cards.length) return cards;
      let handled = false;
      if (this.ui && typeof this.ui.animateDraw === 'function') {
        // ★ 玩家自己摸牌的「插入手牌」动画内部已完成 push + render，
        //   返回 true 时这里不再重复入队；AI 摸牌 / 假界面返回 falsy → 直接落地。
        handled = await this.ui.animateDraw(cards, p, this);
      }
      if (!handled) {
        cards.forEach((c) => p.hand.push(c));
        this.ui.render(this);
      }
      // ★【和衷】的「0 → 1」也算法：摸牌让手牌数**变成** 1 时同样触发
      //   （与「用牌 / 弃牌降到 1」共用同一条延后队列）。
      this.noteHandGained(p);
      // ★ 涨到 1 张 → 和衷的询问是插入结算：等它问完、结算完再往下摸 / 用牌。
      await this.settleHandBelowX();
      return cards;
    }

    /**
     * ★ 一次性把已确定的牌收入手牌（【奸雄】/【蹈节】从弃牌堆 / 处理区取回多张）：
     *   与摸牌共用同一套「一次性动画」—— 真人走 flipInsertIntoHand（多张一起插入、
     *   逐张错峰飞入），AI 走 animateDrawToAI（牌背叠放一起飞向角色框）；
     *   无动画能力的界面（自测假界面）直接入队。
     *   调用方负责先把这些牌从原区域（弃牌堆 / 处理区）移除并打防重标记。
     */
    async gainCardsToHand(p, cards) {
      if (this.aborted) return [];
      cards = (cards || []).filter((c, i, arr) => c && !c.virtual &&
        arr.findIndex((x) => x && String(x.id) === String(c.id)) === i);
      if (!cards.length) return [];
      let handled = false;
      if (this.ui && typeof this.ui.animateDraw === 'function') {
        try {
          // 真人：内部已 push + render 返回 true；AI：播完动画返回 false → 下面入队
          handled = await this.ui.animateDraw(cards, p, this);
        } catch (e) { handled = false; }
      }
      if (!handled) {
        if (!Array.isArray(p.hand)) p.hand = [];
        cards.forEach((c) => {
          if (!p.hand.some((h) => h && String(h.id) === String(c.id))) p.hand.push(c);
        });
        if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
      }
      // ★ 手牌「涨到 1 张」（0 → 1 也算变为 1）：先结算和衷再返回
      await this.waitHandBelowXSettled();
      return cards;
    }

    /**
     * ★ 记录「出牌阶段使用了一张牌」。所有使用入口（杀 / 桃 / 酒 / 装备 /
     *   锦囊 / 技能转化）最终都回调这里，因此渐营的「与上一张同花色或点数」
     *   与藏拙的「本回合是否用过锦囊」都只有一处判定。
     *
     *   opts.suit    当作牌的花色（【渐营】视为上一张牌的花色）
     *   opts.asType  当作的牌型（【火计】红色牌当【火攻】、【渐营】当基本牌）
     *
     * 只在「自己的出牌阶段」生效：响应、打出、弃置、濒死使用都不计入。
     * 回调角色 skill.onPlayCard(game, player, current, previous)；
     * 【渐营】在其中判断同花色/点数并摸牌（默认自动，顶栏可改为询问）。
     */
    async noteUsedCard(p, card, opts) {
      if (!p || !card) return;
      opts = opts || {};
      const suit = opts.suit || card.suit || '';
      const rank = card.rank || '';
      const asType = opts.asType || card.type;
      if (this.phase !== 'play' || this.actor !== p) return;
      if (!Array.isArray(p.playLog)) p.playLog = [];
      const previous = p.playLog.length ? p.playLog[p.playLog.length - 1] : null;
      const current = { card: card, suit: suit, rank: rank, asType: asType };
      p.playLog.push(current);
      // ★【克己】（吕蒙）：本回合出牌阶段**使用**过【杀】→ 不能再跳过弃牌阶段
      //   （「打出」由 askRespond 记；这里只限自己的出牌阶段，与 playLog 同口径）。
      if (SGS.Cards.isSha(asType)) p.kejiShaUsed = true;
      // 【藏拙】：锦囊牌（含延时锦囊）使用后，本回合锦囊牌不再免计手牌上限
      if (SGS.Cards.isTrick(asType)) p.trickUsedThisTurn = true;
      const hook = p.skill && p.skill.onPlayCard;
      if (typeof hook === 'function') await hook(this, p, current, previous);
    }

    /** ★【火计】改写的火攻规则已移到 tricks.resolveHuogong()，
     *   旧的「观看牌堆顶 / 控顶排序 / 代替弃置」设计取消，两个钩子一并移除。
     */

    /**
     * ★「使用 / 打出一张牌**结算之前**」的唯一通知点。
     *   与 settleUsedCard（结算完毕后）相对：牌已经离手（进弃牌堆 / 判定区 /
     *   装备区），但效果还没开始结算。各使用 / 响应入口在效果开始前调用：
     *     · Game.useSha / useTao / useJiu / useEquip / useConvertedBasic
     *     · Game.brink / askOthersForTao / usePairConversion / pairBrink
     *     · Tricks.use（锦囊）、无懈可击（作为一次独立的「使用锦囊」）
     *     · 响应杀使用的【闪】（how:'use'）、借刀杀人视为使用的【杀】
     *     · 响应南蛮 / 万箭 / 决斗打出的牌（how:'play'，供需要区分
     *       「使用」与「打出」的技能自行过滤）
     *   info 字段与 settleUsedCard 一致，供【荀攸·百出 / 蹈节】等使用。
     */
    async beforeUseCardSettle(player, card, opts) {
      if (!player || !card || this.aborted || this.over) return;
      if (typeof player.hook !== 'function') return;
      opts = opts || {};
      const cardList = (Array.isArray(opts.cards) && opts.cards.length)
        ? opts.cards.filter(Boolean) : [card];
      const info = {
        suit: opts.suit || card.suit || '',
        asType: opts.asType || card.type || '',
        targets: (opts.targets || []).filter(Boolean),
        // ★ 这张牌指定的「牌目标」：只有【闪】（目标 = 即将抵消的【杀】）与
        //   【无懈可击】（目标 = 即将抵消的锦囊牌 / 上一张无懈可击）会带；
        //   其余牌为 null。这时 targets 传空（没有任何角色是它的目标）。
        targetCard: opts.targetCard || null,
        cards: cardList,
        skillName: opts.skillName || null,
        how: opts.how || 'use'
      };
      try {
        await player.hook('onUseCardBeforeSettle', this, card, info);
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          try { console.warn('[before-use] 结算前钩子异常', e); } catch (e2) { /* 忽略 */ }
        }
      }
    }

    /**
     * ★「使用一张牌**完整结算完毕**后」的唯一通知点。
     *   与 noteUsedCard 的分工：noteUsedCard 在**使用那一刻**记账
     *   （渐营 / 藏拙 / 克己的出牌记录），这里在**效果走完之后**触发
     *   「使用后」类技能（【点盏】/【蹈节】）。
     *
     *   各使用入口负责在结算末尾调用：
     *     · Game.useSha / useTao / useJiu / useEquip
     *     · Tricks.use（延时锦囊 = 置入判定区即算使用完毕）
     *     · 无懈可击（作为一次独立的「使用锦囊」）
     *
     *   info.targets：「此牌的目标角色」。装备牌 / 桃 / 酒的目标是使用者
     *   自己（【点盏】据此决定「唯一目标」）；【闪】的目标是即将抵消的
     *   【杀】、【无懈可击】的目标是即将抵消的锦囊牌（/ 上一张无懈可击）——
     *   目标是一张「牌」而不是角色：targets 传空数组，被指向的那张牌另放
     *   info.targetCard（用户口径 2026-12-28；【闪】以前错传了 [闪使用者]）。
     * @param {object} player 使用者
     * @param {object} card   实体牌（结算用真牌）
     * @param {object} opts   { suit, asType, targets, targetCard, cards, skillName }
     */
    /**
     * ★「成为一张牌的唯一目标时，可以取消之」（鬼金羊【谜夜】）的统一询问入口：
     *   targets 恰好 1 个角色 → 调该目标的 cancelSoleTarget 钩子，返回 true = 取消。
     *   调用方负责「牌仍算使用过」的收尾（照常 noteUsedCard / settleUsedCard），
     *   并跳过这张牌的全部效果；多目标（targets.length !== 1）不询问。
     * @param {object} user    使用者
     * @param {Array}  targets 这张牌指定的角色目标
     * @param {object} card    实体牌（用于日志 / 展示）
     * @param {object} info    { asType, cardName, mode, suit, ... }
     * @returns {Promise<boolean>} true = 被取消
     */
    async tryCancelSoleTarget(user, targets, card, info) {
      if (!user || !card || this.aborted || this.over) return false;
      if (!Array.isArray(targets)) return false;
      const list = targets.filter(Boolean);
      if (list.length !== 1) return false;
      const target = list[0];
      if (!target || target.dead) return false;
      if (typeof target.hook !== 'function') return false;
      const payload = Object.assign({
        asType: card.type || '',
        cardName: card.name || '',
        targets: list.slice()
      }, info || {});
      if (typeof SGS.Cards.nameOf === 'function' && payload.asType) {
        const nm = SGS.Cards.nameOf(payload.asType);
        if (nm && !payload.cardName) payload.cardName = nm;
      }
      try {
        const result = await target.hook('cancelSoleTarget', this, user, card, payload);
        if (result) return true;
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          try { console.warn('[cancelSoleTarget] 技能异常', e); } catch (e2) { /* 忽略 */ }
        }
      }
      return false;
    }

    async settleUsedCard(player, card, opts) {
      if (!player || !card || this.aborted || this.over) return;
      if (typeof player.hook !== 'function') return;
      opts = opts || {};
      // ★ opts.cards：这张牌对应的全部实体牌（多牌转化 / 奇策「所有手牌」时为多张）；
      //   opts.skillName：技能转化时记下技能名（【百出】等推断用）。
      const cardList = (Array.isArray(opts.cards) && opts.cards.length)
        ? opts.cards.filter(Boolean) : [card];
      const info = {
        suit: opts.suit || card.suit || '',
        asType: opts.asType || card.type || '',
        targets: (opts.targets || []).filter(Boolean),
        // ★ 牌目标（见 beforeUseCardSettle）：【闪】= 即将抵消的【杀】；
        //   【无懈可击】= 即将抵消的锦囊牌（无懈打无懈 = 上一张无懈可击）；
        //   其余牌 null。targets 为空数组 = 这张牌没有指定任何角色为目标。
        targetCard: opts.targetCard || null,
        cards: cardList,
        skillName: opts.skillName || null
      };
      try {
        await player.hook('onUseCardSettled', this, card, info);
      } catch (e) {
        // 技能异常绝不影响牌的正常结算（与其它「使用后」钩子同口径）
        if (typeof console !== 'undefined' && console.warn) {
          try { console.warn('[used] 使用后钩子异常', e); } catch (e2) { /* 忽略 */ }
        }
      }

      // ★「本回合某个牌名的牌被使用了多少次」+ 向**全场**广播「有牌使用后」
      //   （荀彧【定安】：「一个牌名的牌每回合第二次被使用后」）——
      //   与 onUseCardSettled 的分工：那个只发给使用者自己，这个发给所有存活角色，
      //   并且带上本回合该牌名的累计次数（count）与牌名（name）。
      //   ★ 只统计「使用」：settleUsedCard 的调用方全部是使用链路，
      //     打出（响应南蛮 / 决斗的杀、闪）走 noteCardPlayed，不会进来。
      //   ★ 同名口径（2026-12-29）：杀 / 火杀 / 雷杀算同名牌 —— 统一走
      //     SGS.Cards.sameNameOf（【杀】家族归并为「杀」，其余按当作的牌名）。
      const nameKey = (SGS.Cards && typeof SGS.Cards.sameNameOf === 'function')
        ? (SGS.Cards.sameNameOf(card, info.asType || null) || '')
        : ((SGS.Cards && typeof SGS.Cards.nameOf === 'function')
          ? (SGS.Cards.nameOf(info.asType || card.type || '') || '')
          : (card.name || ''));
      let usedCount = 0;
      if (nameKey) {
        if (!this.turnNameUse) this.turnNameUse = Object.create(null);
        usedCount = (this.turnNameUse[nameKey] || 0) + 1;
        this.turnNameUse[nameKey] = usedCount;
      }
      // ★ 同一时机多名角色（荀彧【定安】等）：从当前回合角色起逆时针依次结算
      for (const q of this.sameTimingOrder()) {
        if (!q || q.dead || typeof q.hook !== 'function') continue;
        try {
          await q.hook('onAnyUseCardSettled', this, player, card, {
            suit: info.suit, asType: info.asType, targets: info.targets,
            targetCard: info.targetCard,
            cards: info.cards, skillName: info.skillName,
            name: nameKey, count: usedCount
          });
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[used] 全场使用后钩子异常', e); } catch (e2) { /* 忽略 */ }
          }
        }
      }
    }

    /**
     * ★ 回合外「使用或打出一张手牌」的统一通知点（【涯角】）。
     * 与 noteUsedCard 的分工：
     *   · noteUsedCard 只在「自己的出牌阶段」记 playLog（渐营 / 藏拙）；
     *   · 这里专门处理**回合外**的使用 / 打出（响应【闪】/【杀】、
     *     【无懈可击】、濒死自救、借刀杀人被迫出杀…），此时 actor 不是自己。
     * 调用时机：牌已经离手并进弃牌堆之后，因此「弃置攻击范围内包含你的
     * 角色区域里的一张牌」不会误把刚打出的那张牌当成合法素材。
     * 只在手牌里打出的牌才触发（技能描述写的是「手牌」）；装备区的牌
     * 经技能转化使用时不走这里 —— 目前赵云的四条转化都只涉及基本牌。
     * @param {object} player 使用者
     * @param {object} card   实际打出的实体牌
     * @param {string} how    'use' = 使用，'play' = 打出
     */
    async noteCardPlayed(player, card, how, asType) {
      if (!player || !card || !this.players) return;
      // 回合内不触发：涯角 / 主公技摸牌都要求「其回合外」
      if (this.actor === player) return;
      if (player.dead || this.over) return;
      // 只认手牌：装备区 / 判定区的牌离场不算「使用或打出手牌」
      if (SGS.Zones && typeof SGS.Zones.find === 'function') {
        const entry = SGS.Zones.find(player, card.id);
        // 已经离手（正常情况）→ 无从判断来源，按调用方语义信任；
        // 仍在装备区 / 判定区 → 不是手牌，直接跳过。
        if (entry && entry.zone !== 'hand') return;
      }
      const how2 = how || 'use';
      // ★ 实际使用的牌型（转化牌如龙胆【闪】当【杀】打出 → asType='sha'）；
      //   不传时按牌面 card.type。
      const effType = asType || card.type || '';
      // ① 角色自己的「回合外使用/打出手牌后」（【涯角】）
      const hook = player.skill && player.skill.onCardPlayedOutOfTurn;
      if (typeof hook === 'function' && !player._yajiaoBusy) {
        // 防重入：涯角自己不会再「使用或打出」牌，但给出牌 / 弃牌的过程
        // 可能触发别的结算，这里仍加一道闸，保证一次出牌只结算一次涯角。
        player._yajiaoBusy = true;
        try {
          await hook(this, player, card, how2);
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[yajiao] 回合外出牌钩子异常', e); } catch (e2) { /* 忽略 */ }
          }
        } finally {
          player._yajiaoBusy = false;
        }
      }
      // ② 其他角色的「主公技：同势力角色回合外使用/打出/替主公使用打出
      //    【杀】/【闪】→ 其可令主公摸一张牌」（【激将】/【护驾】）。
      //    逐个通知其他存活角色，由各自主人技钩子判断势力 / 每回合限一次。
      // ★ 同一时机多名角色（曹操【护驾】/ 刘备【激将】等）：从当前回合角色起逆时针
      for (const q of this.sameTimingOrder()) {
        if (!q || q === player || q.dead) continue;
        if (!q.skill || typeof q.hook !== 'function') continue;
        if (typeof q.skill.onOtherPlayedOutOfTurn !== 'function') continue;
        if (q._lordPlayBusy || player.dead || this.over) continue;
        q._lordPlayBusy = true;
        try {
          await q.hook('onOtherPlayedOutOfTurn', this, player, card, how2, effType);
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[lord] 回合外同势力出牌钩子异常', e); } catch (e2) { /* 忽略 */ }
          }
        } finally {
          q._lordPlayBusy = false;
        }
      }
    }

    /**
     * 开局发牌。
     * 开局发生在选将界面背后、且构造函数不能 await，因此这里直接发牌、不播动画；
     * 之后所有「摸牌」（摸牌阶段 / 无中生有）一律走 drawCards() 的动画流程。
     * ★ 2v2：四号位起手 5 张（其余 4 张），用来弥补它是「最后行动」的劣势。
     */
    dealStartHands() {
      // ★【魔吕布·夺炁】：「炁」只在有魔吕布的对局中存在 —— 未上场魔吕布时
      //   起手牌不打 qi 标记，手牌区也就不会出现「炁」角标。
      const hasMolvbu = this.players.some((p) =>
        p && p.char && (p.char.id === 'molvbu' || p.char.id === 'moLvbu'));
      this.players.forEach((p) => {
        const n = (this.mode === '2v2' && p.seat === 4) ? 5 : 4;
        const cards = p.draw(this.deck, n);
        // ★【魔吕布·夺炁】：「所有角色的初始手牌称为『炁』」——起手牌打上
        //   归属座位（card.qi = 座位号）。之后这些牌被使用 / 弃置 / 顺走 /
        //   洗回牌堆都仍是「炁」；被破军移出游戏时不在任何区域里，无法获得。
        if (hasMolvbu) {
          (cards || []).forEach((c) => { if (c) c.qi = p.seat; });
        }
        if (SGS.log) SGS.log(p.name + ' 获得 ' + n + ' 张起手牌。', 'sys');
      });
    }

    /** 对局总循环：直到分出胜负 */
    async run() {
      const h = this.human;
      const a = this.aiPlayer;
      // ★ 技能语音可能是多段（Xxx0 / Xxx1 …）：开局先把本局参战角色探一遍，
      //   这样第一次发动就能随机挑。探测在后台跑，失败 / 缺文件都静默。
      if (SGS.Audio && typeof SGS.Audio.prewarm === 'function') {
        try { SGS.Audio.prewarm(this.players); } catch (e) { /* 音频不可用不影响开局 */ }
      }
      if (SGS.log) {
        // ★ 座次随机后必须让玩家看清谁是一号位、为什么是对手先动。
        //   ★ 一律只写角色名：联机两端看到的是同一份记录，任何「你 / 对方 /
        //     AI」都会在另一半屏幕上变成错的（客机看到的「你」其实是主机）。
        if (this.mode && this.players.length) {
          const seats = this.players.map((p) =>
            SGS.seatLabel(p.seat) + '号位 ' + p.name +
            (this.identityMode && p.isLord ? '（主公）' : '')).join('，');
          SGS.log('本局座次：' + seats + '；' + this.actor.name + ' 先手。', 'turn');
        }
        SGS.log(
          this.teamMode
            ? '对局开始：' + this.players.map((p) =>
                '【' + p.name + '·' + p.skill.name + '】').join(
                this.identityMode ? ' / ' : ' VS ')
            : '对局开始：【' + h.name + '·' + h.skill.name + '】 VS 【' +
                a.name + '·' + a.skill.name + '】',
          'turn'
        );
        if (this.identityMode) {
          const conf = SGS.Junzheng ? SGS.Junzheng.COUNTS[this.players.length] : null;
          const desc = conf
            ? (conf.lord + ' 主公 · ' + conf.loyal + ' 忠臣 · ' +
               conf.rebel + ' 反贼 · ' + conf.renegade + ' 内奸')
            : (this.players.length + ' 人身份局');
          SGS.log('军争规则（' + desc + '）：主公体力上限 +1、初始体力 +1，仅主公身份可用主公技；' +
            '主公与所有反贼、内奸均阵亡则主忠胜；主公阵亡则反贼胜（仅剩内奸时内奸胜）；' +
            '内奸存活至最后即胜。击杀反贼者摸三张牌；主公击杀忠臣须弃置全部手牌与装备区牌。', 'sys');
        } else if (this.ddzMode) {
          const lord = this.landlord;
          SGS.log('斗地主规则：' + (lord ? lord.name : '地主') + ' 为地主（一号位，' +
            '体力上限 +1、初始体力 +1，拥有【飞扬】【跋扈】）；其余两名角色为农民（互相可见手牌，' +
            '享有【共苦】）。地主或两名农民全部阵亡即告负。', 'sys');
        } else if (this.mode === '2v2') {
          SGS.log('2v2 规则：一四号位同阵营、二三号位同阵营；一方两人全部阵亡即告负。' +
            '一号位首回合少摸一张，四号位起手五张，队友阵亡时同阵营另一人摸一张。', 'sys');
        }
        SGS.log('规则：每回合摸 2 张，杀限 1 次（咆哮除外），酒限 1 次，手牌上限 = 当前体力。', 'sys');
        SGS.log('锦囊：无中生有 / 过河拆桥 / 顺手牵羊 / 万箭齐发 / 南蛮入侵 / 桃园结义 / 决斗 / 火攻 / 借刀杀人 / 五谷丰登 / 铁索连环。', 'sys');
        SGS.log('延时锦囊：乐不思蜀（非红桃跳过出牌）/ 兵粮寸断（非梅花跳过摸牌）/ 闪电（黑桃2~9造成3点雷电伤害）。', 'sys');
        SGS.log('【无懈可击】可在锦囊生效前抵消其对一名角色的效果，也可抵消另一张【无懈可击】。', 'sys');
        SGS.log('装备：连弩 / 六种坐骑 / 仁王盾 / 藤甲 / 白银狮子 / 八卦阵 / 朱雀羽扇 / 青釭剑 / 丈八蛇矛 / 寒冰剑。', 'sys');
        SGS.log('新武器：青釭剑无视防具；丈八蛇矛点武器栏选两张手牌当杀；寒冰剑防止伤害改弃目标两张牌。', 'sys');
        SGS.log('属性杀：火杀（火焰伤害）/ 雷杀（雷电伤害）；【藤甲】怕火、挡普通杀与万箭齐发 / 南蛮入侵。', 'sys');
        SGS.log('新装备：【白银狮子】大伤害减至 1、失去后回 1 血；【八卦阵】判定红色当【闪】；【朱雀羽扇】普通杀改火杀。', 'sys');
        SGS.log('新锦囊：【五谷丰登】亮牌后依次选走；【铁索连环】横置 / 重置并在属性伤害时传导（角色框中间的锁链表示连环状态）。', 'sys');
      }
      // ★ 开局询问类技能（戏志才【先辅】：选一名其他角色获得标记）：
      //   建局构造函数只登记，这里 UI 已绑定、可以 await 玩家选择。
      for (const p of this.players) {
        if (!p || p.dead || typeof p.hook !== 'function') continue;
        try { await p.hook('onGameStartAsk', this); } catch (e) { /* 忽略 */ }
      }

      // ★ 一号位首个回合开始前的一次性时机（【魔吕布·夺炁】的额外出牌阶段）：
      //   在主循环开始前逐个探一遍（角色自己决定是否执行额外回合）。
      if (!this.over && !this.aborted) {
        for (const p of this.sameTimingOrder()) {
          if (this.over || this.aborted) break;
          if (!p || p.dead || !p.skill ||
              typeof p.skill.onBeforeFirstTurn !== 'function') continue;
          try { await p.hook('onBeforeFirstTurn', this); } catch (e) { /* 忽略 */ }
        }
      }

      this.ui.render(this);
      while (!this.over) {
        await this.runTurn();
      }
    }

    /**
     * ★【魔吕布·夺炁】：一手动执行的「额外出牌阶段」——独立回合，但只有出牌阶段。
     *   · 与 runTurn 开头同样的回合初始化（resetTurn / resetTurnScoped /
     *     turnDamageCount 等），因此「每回合首次」类效果把它当作一个完整的新回合；
     *   · 不执行准备 / 判定 / 摸牌 / 弃牌 / 结束阶段，也不推进座次：执行完把
     *     current 还原（回到调用前），主循环照常从一号位的正常第一回合开始；
     *   · opts.noDelayed：期间禁止使用延时锦囊（game.forbidDelayedTrick，由
     *     Tricks.canUse 拦截，含转化当延时锦囊）；
     *   · extraPlayTurnFlag=true：期间造成的伤害不计入「狂魔」的本轮伤害记录
     *     （开局前独立回合，不计入第 1 轮）。
     *   · 回合收尾只做通用清理（onTurnEnded / 归还移出牌 / 清展示区），不走结束阶段。
     */
    async extraPlayTurn(p, opts) {
      opts = opts || {};
      if (!p || p.dead || this.over || this.aborted) return;
      const idx = this.players.indexOf(p);
      if (idx < 0) return;
      const prevCurrent = this.current;
      const prevExtraFlag = this.extraPlayTurnFlag;
      const prevForbid = this.forbidDelayedTrick;
      // 回合开始初始化（同 runTurn 开头）
      this.current = idx;
      p.resetTurn();
      this.turnDiscardSuits = new Set();
      this.resetTurnGlobals();
      this.players.forEach((q) => {
        q.turnDamageCount = 0;
        q.shibeiHealed = false;
        if (typeof q.resetTurnScoped === 'function') q.resetTurnScoped();
      });
      this.extraPlayTurnFlag = true;
      this.forbidDelayedTrick = !!opts.noDelayed;
      if (SGS.log) SGS.log('── ' + p.name + ' 的额外出牌阶段 ──', 'turn');
      // ★ 额外阶段计入「回合内实际依次出现、进行的阶段」：这个额外出牌阶段
      //   就是该回合的第 1 个阶段（也是唯一阶段，没有后续阶段），同样交给
      //   replacePhaseKey 询问（index = 0 = 之前已进行 0 个阶段）；原阶段已是
      //   出牌阶段，【贵相】不会改动它。
      let extraKey = 'play';
      if (typeof p.hook === 'function') {
        try {
          const r = await p.hook('replacePhaseKey', this, 'play', 0);
          if (r) extraKey = r;
        } catch (e) { extraKey = 'play'; }
      }
      this.turnPhaseSlot = -1;
      this.turnPhaseOrdinal = 0;
      this.phase = extraKey;
      if (this.ui && typeof this.ui.setPhase === 'function') this.ui.setPhase(extraKey);
      if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
      try {
        await this.runPhase(extraKey, p);
        if (!this.over && !this.aborted && typeof this.waitHandBelowXSettled === 'function') {
          await this.waitHandBelowXSettled();
        }
      } finally {
        // 回合结束清理（无结束阶段 / 弃牌阶段）：直到回合结束的效果 / 移出牌 / 展示区
        if (!this.over && !this.aborted) {
          for (const q of this.sameTimingOrder()) {
            if (!q || q.dead || typeof q.hook !== 'function') continue;
            try { await q.hook('onTurnEnded', this); } catch (e) { /* 忽略 */ }
          }
          try { await this.returnRemovedCards(); } catch (e) { /* 忽略 */ }
          if (this.ui && typeof this.ui.clearTableCard === 'function') {
            this.ui.clearTableCard();
          }
        }
        this.extraPlayTurnFlag = prevExtraFlag;
        this.forbidDelayedTrick = prevForbid;
        this.current = prevCurrent;
        this.phase = null;
        this.turnPhaseSlot = -1;
        this.turnPhaseOrdinal = 0;
        if (this.ui && typeof this.ui.setPhase === 'function') this.ui.setPhase(null);
        if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
      }
    }

    /** 单个回合：依次执行六个阶段 */
    /**
     * ★ 回合级全局记账复位（runTurn 与 extraPlayTurn 的回合初始化里各调一次）：
     *   · turnNameUse     本回合每种牌名被使用了几次（荀彧【定安】）；
     *   · turnBrink       本回合是否有角色进入过濒死状态（【定安】附加条件）；
     *   · turnDamagedSeats 本回合受到过伤害的角色座位（【抚宁】的比较基准）。
     * 三者都是「本回合」口径，且不只统计行动方，所以放在 Game 上而不是玩家身上。
     */
    resetTurnGlobals() {
      this.turnNameUse = Object.create(null);
      this.turnBrink = false;
      this.turnDamagedSeats = new Set();
    }

    async runTurn() {
      if (this.aborted) return;         // 旧局已中止：不再推进任何阶段
      const p = this.actor;
      // ★ 阵亡角色不再行动：直接轮到下一名存活角色（2v2 里队友继续打，死者观战）。
      if (!p || p.dead) { await this.advanceTurn(); return; }
      p.resetTurn();
      // ★【博图】（吕蒙）：本回合「置入弃牌堆的牌」的花色统计，每回合重新开始
      //   （含额外回合 —— 额外回合是一个新回合，统计同样从空开始）。
      this.turnDiscardSuits = new Set();
      this.resetTurnGlobals();
      // ★【矢北】「每回合第一次回血，此后每次失去体力」：每个回合开始时，
      //   所有角色的受伤计数都清零（不只行动方），对手回合里挨打也要计数。
      // ★同理【和衷】的「每回合各限一次」也不限在自己回合：手牌在别人的
      //   回合里变为 1 同样能发动，所以两个方向的机会也要对所有人每回合清零。
      this.players.forEach((q) => {
        q.turnDamageCount = 0;
        q.shibeiHealed = false;
        if (typeof q.resetTurnScoped === 'function') q.resetTurnScoped();
      });
      if (SGS.log) SGS.log('── 第 ' + this.round + ' 轮 · ' + p.name + ' 的回合 ──', 'turn');

      // ★ 翻面（背面朝上）：回合开始的瞬间先翻回正面，然后直接跳过整个回合
      //   —— 准备、判定、摸牌、出牌、弃牌、结束一个阶段都不进入。
      if (p.flipped) {
        p.flipped = false;
        if (SGS.log) {
          SGS.log(p.name + ' 的武将牌背面朝上：先翻回正面，然后跳过本回合。', 'sys');
        }
        this.ui.render(this);
        await SGS.sleep(760);
        await this.advanceTurn();
        return;
      }

      // ★「回合开始时」钩子（【吴苋·穆荫】）：翻面跳过回合不触发；
      //   在六个阶段遍历之前执行，故第 1 阶段即使被【贵相】改为出牌阶段也不影响。
      if (p && !p.dead && typeof p.hook === 'function') {
        await p.hook('onTurnStart', this);
      }

      // ★ 回合内「实际依次出现、进行的阶段」计数（【贵相】的「第 X 个阶段」）：
      //   被跳过的阶段不计入、额外阶段计入。标准六阶段里会被整段跳过的是
      //   兵粮寸断（skipDraw 跳摸牌）/ 乐不思蜀（skipPlay 跳出牌）：跳过的
      //   阶段既不占序号、也不交给 replacePhaseKey 替换（标记在执行该阶段时
      //   消费并记日志）；替换后命中跳过标记的（乐不思蜀吃掉被改成出牌阶段的
      //   阶段）同样不计序。
      let actualPhase = 0;   // 本回合已实际进行的阶段数
      for (let phaseIdx = 0; phaseIdx < SGS.PHASES.length; phaseIdx++) {
        const ph = SGS.PHASES[phaseIdx];
        const preSkip = (ph.key === 'draw' && p.skipDraw) ||
          (ph.key === 'play' && p.skipPlay);
        // ★ 阶段替换扩展点（【吴苋·贵相】实时按当前手牌上限判断）：
        //   参数 index = 本阶段之前「实际进行」的阶段数（0 基），即本阶段
        //   实际序号 = index + 1；返回 'play' 则本阶段直接执行出牌阶段，
        //   原阶段完全不进入。被跳过的阶段不参与替换。
        let phaseKey = ph.key;
        if (!preSkip && p && typeof p.hook === 'function') {
          try {
            const r = await p.hook('replacePhaseKey', this, ph.key, actualPhase);
            if (r) phaseKey = r;
          } catch (e) { phaseKey = ph.key; }
        }
        const willSkip = preSkip || (phaseKey === 'draw' && p.skipDraw) ||
          (phaseKey === 'play' && p.skipPlay);
        this.turnPhaseSlot = phaseIdx;
        this.turnPhaseOrdinal = actualPhase;
        this.phase = phaseKey;
        this.ui.setPhase(phaseKey);
        this.ui.render(this);
        await this.runPhase(phaseKey, p);
        if (!willSkip) actualPhase++;
        // ★【和衷】插入结算：阶段结束后先把「手牌数变为 1」的询问 / 结算
        //   跑完，才进入下一阶段（或推进到下一个回合）—— 否则和衷面板会
        //   悬到玩家自己的回合才被点，等于在自己回合发动。
        await this.waitHandBelowXSettled();
        if (this.over) return;          // 有人在阶段中阵亡，立即结束
        // ★ 2v2：行动方在本回合内阵亡（闪电 / 决斗反伤等），
        //   后续阶段不再执行 —— 死人不能继续摸牌出牌。
        if (p.dead) {
          if (SGS.log) SGS.log(p.name + ' 已阵亡，本回合剩余阶段跳过。', 'sys');
          break;
        }
        await SGS.sleep(280);
      }
      this.turnPhaseSlot = -1;
      this.turnPhaseOrdinal = 0;

      // ★「直到回合结束」的效果在这里解除（张华【穿屋】失掉的技能）；
      //   所有角色都收，因为伤害可能发生在任何人的回合里。
      // ★ 同一时机多名角色（张华【穿屋】等）：从当前回合角色起逆时针依次结算
      for (const q of this.sameTimingOrder()) {
        if (q && !q.dead && typeof q.hook === 'function') q.hook('onTurnEnded', this);
      }

      // ★「移出游戏直到回合结束」（【破军】）：回合结束归还原角色 / 阵亡则弃置
      await this.returnRemovedCards();

      // ★ 角色回合真正结束：此时才清空展示区。这样弃牌阶段亮出的牌、
      //   替换弃置 / 被拆弃置的牌都能一直看到本角色回合结束。
      if (SGS.log) SGS.log(p.name + ' 回合结束，展示区清空。');
      if (this.ui && typeof this.ui.clearTableCard === 'function') this.ui.clearTableCard();

      // ★【博图】（吕蒙）：回合结束后，若本回合置入弃牌堆的牌包含四种花色，
      //   可以执行一个额外回合。★ 不推进座次：主循环会再跑一次 runTurn，
      //   行动者仍是自己（同一轮内，round 不变）。
      if (!this.over && !p.dead && !this.aborted) {
        let extra = false;
        try { extra = !!(await p.hook('botuExtraTurn', this)); } catch (e) { extra = false; }
        if (extra) return;
      }

      await this.advanceTurn();
    }

    /**
     * ★「移出游戏直到回合结束」的牌归还（徐盛【破军】）：
     *   · 原角色仍存活 → 重新获得这些牌（进入其手牌）；
     *   · 原角色已阵亡 → 这些牌置入弃牌堆。
     * 由 runTurn 在回合结束阶段之后调用一次。
     * 破军牌扣置在原主（目标）角色框上（徽标「破军x」/ 点击查看），
     * 归还动画从原主自己的角色框起飞（UI.returnExiledCards）。
     */
    async returnRemovedCards() {
      const list = this._removedCards || [];
      if (!list.length) return;
      this._removedCards = [];
      const groups = [];
      const dead = [];
      for (const rec of list) {
        if (!rec || !rec.card) continue;
        const owner = rec.owner;
        if (owner && !owner.dead) {
          const holder = rec.holder || null;
          let g = groups.find((x) => x.owner === owner && x.holder === holder);
          if (!g) {
            g = { owner, holder, cards: [] };
            groups.push(g);
          }
          if (g.cards.indexOf(rec.card) < 0) g.cards.push(rec.card);
        } else {
          dead.push(rec);
        }
      }
      // ★ 过渡动画：从**原主（目标）自己的角色框**（破军牌背面扣置处）归还
      //   （本地真人走与摸牌相同的插入手牌动画；AI / 远端角色走牌背叠放
      //   飞回其角色框 / 手牌）。
      for (const g of groups) {
        const cards = g.cards;
        let handled = false;
        if (cards.length && this.ui &&
            typeof this.ui.returnExiledCards === 'function') {
          try {
            handled = await this.ui.returnExiledCards(cards, g.owner, g.holder, this);
          } catch (e) { handled = false; }
        }
        if (!handled) {
          if (!Array.isArray(g.owner.hand)) g.owner.hand = [];
          cards.forEach((card) => {
            if (g.owner.hand.indexOf(card) < 0) g.owner.hand.push(card);
          });
          if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
        }
        if (typeof this.noteHandGained === 'function') this.noteHandGained(g.owner);
        if (SGS.log) {
          cards.forEach((card) => {
            SGS.log('回合结束，' + g.owner.name + ' 重新获得被移出游戏的【' +
              card.name + '】。', 'sys');
          });
        }
      }
      for (const rec of dead) {
        const card = rec.card;
        if (this.deck && typeof this.deck.discard === 'function') {
          this.deck.discard(card);
          if (SGS.log) {
            SGS.log('回合结束，被移出游戏的【' + card.name +
              '】因原角色已阵亡置入弃牌堆。', 'sys');
          }
        }
      }
      if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
      if (typeof SGS.sleep === 'function') await SGS.sleep(160);
    }

    /** 回合切换：按座次交给下一名角色；回到一号位即进入下一轮。 */
    async advanceTurn() {
      // 1v1 下等价于原来的 1-current，写成取模是为了将来多人局也成立。
      // ★ 阵亡角色不再拥有回合：一直前进到下一名存活角色为止；
      //   整圈都死光时（理论只在结算收尾瞬间出现）退回原下标，交给 over 收场。
      const n = this.players.length;
      let guard = 0;
      do {
        this.current = (this.current + 1) % n;
        if (this.current === 0) {
          // ★【每轮结束时】（进入新一轮之前）：先通知所有存活角色
          //   （【魔吕布·狂魔】：入魔后若本轮未造成过伤害，失去 1 点体力）。
          if (!this.over && !this.aborted) {
            // ★ 同一时机多名角色（魔吕布【狂魔】等）：从当前回合角色起逆时针
            for (const q of this.sameTimingOrder()) {
              if (!q || q.dead || !q.skill ||
                  typeof q.skill.onRoundEnd !== 'function') continue;
              try { await q.hook('onRoundEnd', this); } catch (e) { /* 忽略 */ }
              if (this.over || this.aborted) return;
            }
          }
          this.round++;
          // ★「本轮」状态复位（【锦织】的发动次数、狂魔本轮造成伤害）：进入新一轮时对全体清零
          this.players.forEach((q) => {
            if (q && typeof q.resetRound === 'function') q.resetRound();
          });
          // ★ 本轮临时技能（【百出】获得的【奇策】）随 resetRound 失效：刷新技能按钮
          if (this.ui && typeof this.ui.refreshActions === 'function') {
            this.ui.refreshActions();
          }
        }
      } while (this.players[this.current] && this.players[this.current].dead &&
               ++guard < n);
      this.ui.render(this);
      return SGS.sleep(400);
    }

    /** 阶段分发 */
    async runPhase(key, p) {
      switch (key) {
        case 'prepare': return this.phasePrepare(p);
        case 'judge':   return this.phaseJudge(p);
        case 'draw':    return this.phaseDraw(p);
        case 'play':    return this.phasePlay(p);
        case 'discard': return this.phaseDiscard(p);
        case 'end':     return this.phaseEnd(p);
      }
    }

    // ① 准备阶段
    async phasePrepare(p) {
      // ★ 杀 / 酒次数与「出牌阶段限一次」的技能记账不在准备阶段清：
      //   杀 / 酒等出牌阶段限次 → 出牌阶段开始时（phasePlay 开头
      //   resetPlayScoped）；每回合限次 / 每回合效果 → 回合开始时
      //   （runTurn 开头 resetTurn，早于准备阶段）。
      if (SGS.log) SGS.log(p.name + '【准备阶段】开始。');
      this.ui.render(this);
      // ★ 角色「准备阶段」钩子（觉醒技等）：与 onDamaged 同款——直接以
      //   (game, player) 调用角色自己的 skill 实现；没实现的角色完全无感。
      const hook = p.skill && p.skill.onPrepare;
      if (typeof hook === 'function') await hook(this, p);
      // ★ 模式技能（斗地主【跋扈】）的准备阶段效果：独立入口，参数顺序
      //   与 Player.hook() 一致（player 在前），不与角色钩子抢同一个槽。
      const modeHook = (typeof SGS.modeSkillHook === 'function')
        ? SGS.modeSkillHook(p, 'onPrepare') : null;
      if (typeof modeHook === 'function') await modeHook(p, this);
    }

    /**
     * ② 判定阶段：逐张结算角色判定区里的延时锦囊牌。
     * 判定牌本身（从牌堆顶亮出的那张）由 SGS.Judge.run() 统一进弃牌堆；
     * 这里只负责把判定区的延时锦囊取下，并按判定结果执行效果 / 传给下家。
     */
    async phaseJudge(p) {
      // ★ 斗地主【飞扬】：时机是「判定阶段开始时」，必须抢在延时锦囊结算
      //   之前 —— 发动后判定区被清空，下面的 pending 自然为空、整段跳过。
      if (typeof p.hook === 'function') await p.hook('onJudgeStart', this);
      if (this.over) return;
      // ★ 后置先判：后放进判定区的延时锦囊排在前头（LIFO）
      const pending = (p.delayed || []).slice().reverse();
      if (!pending.length) {
        if (SGS.log) SGS.log(p.name + '【判定阶段】判定区无牌，跳过。');
        return;
      }
      for (const card of pending) {
        if (this.over) return;
        const idx = (p.delayed || []).indexOf(card);
        if (idx < 0) continue;        // 可能已被过河拆桥 / 顺手牵羊取走

        // ★【无懈可击】：延时锦囊在「亮出判定牌之前」询问，按逆时针一圈
        //   ★ 先把这张延时锦囊亮进展示区：无懈询问期间牌面上会写「即将生效 /
        //     即将失效」，定案后写 ✓生效 / ✗失效 —— 原来的判定区图标是静态的，
        //     玩家看不出这张牌到底有没有被无懈掉。
        await this.presentCard(card, p, {
          from: 'hero', dest: 'showcase', note: '判定阶段',
          // ★ 转化牌（【国色】♦ 当【乐不思蜀】）：展示区按「当作的牌」标注
          asName: card.asType ? SGS.Cards.effName(card) : null
        });
        const wxCtx = this.createWuXieCtx(card, card.delayedSource || p);
        wxCtx.showCardId = card.id;
        // ★ 延时锦囊的牌面状态分两步定案：
        //   · 被无懈 → 无懈链问完就写 ✗失效（askWuXie 的单体口径）；
        //   · 没被无懈 → 先撤掉「即将生效」提示，具体生效与否等**判定牌
        //     结算完**再写（判定结果成功 = 生效，失败 = 失效）。
        wxCtx.judgeLater = true;
        const wuxied = await this.askWuXie(wxCtx, p, card.delayedSource || p);

        p.delayed.splice(idx, 1);
        this.ui.render(this);
        if (wuxied) {
          if (SGS.Cards.effType(card) === 'shandian') {
            // ★【闪电】被无懈：不进弃牌堆，和「没劈中」一样传给下一个
            //   判定区没有闪电的存活角色。
            if (SGS.log) SGS.log('【闪电】被【无懈可击】抵消，不进行判断。', 'trick');
            await this.passLightning(p, card, '被【无懈可击】抵消');
          } else {
            this.deck.discard(card);
            if (SGS.log) SGS.log('【' + SGS.Cards.effName(card) +
              '】被【无懈可击】抵消，不进行判断。', 'trick');
          }
          continue;
        }

        if (SGS.Cards.effType(card) === 'lebusishu') {
          const jr = await SGS.Judge.run(this, p, {
            reason: '乐不思蜀',
            isEffective: (c) => c.suit !== '\u2665'   // 非红桃 → 跳过出牌
          });
          // ★ 没被无懈的延时锦囊：具体生效与否在判定牌结算完才写
          //   （判定结果成功 = ✓生效，失败 = ✗失效）。
          if (this.ui && typeof this.ui.markTrickStatus === 'function' && jr) {
            this.ui.markTrickStatus(card.id, jr.effective ? 'ok' : 'fail');
          }
          if (jr && jr.effective) {
            p.skipPlay = true;
            if (SGS.log) SGS.log(p.name + ' 受【乐不思蜀】影响，将跳过出牌阶段。', 'warn');
          }
        } else if (SGS.Cards.effType(card) === 'bingliangcunduan') {
          const jr = await SGS.Judge.run(this, p, {
            reason: '兵粮寸断',
            isEffective: (c) => c.suit !== '\u2663'   // 非梅花 → 跳过摸牌
          });
          if (this.ui && typeof this.ui.markTrickStatus === 'function' && jr) {
            this.ui.markTrickStatus(card.id, jr.effective ? 'ok' : 'fail');
          }
          if (jr && jr.effective) {
            p.skipDraw = true;
            if (SGS.log) SGS.log(p.name + ' 受【兵粮寸断】影响，将跳过摸牌阶段。', 'warn');
          }
        } else if (SGS.Cards.effType(card) === 'shandian') {
          const jr = await SGS.Judge.run(this, p, {
            reason: '闪电',
            // 黑桃 2~9：牌堆构造的 rank 是字符串，兼容数字形式的测试牌
            isEffective: (c) => c.suit === '\u2660' && /^[2-9]$/.test(String(c.rank || ''))
          });
          if (!jr) {
            // 牌堆与弃牌堆都空、无法判定时，延时锦囊留在判定区下回合再判
            SGS.Zones.addDelayed(p, card);
            continue;
          }
          if (jr.effective) {
            // ★【闪电】为无来源伤害：不把置入者 / 当前角色当作伤害来源
            if (SGS.log) SGS.log(p.name + ' 被【闪电】劈中，受到 3 点雷电伤害。', 'thunder');
            // ★ 判定命中（♠2~9）→ 锦囊牌面写「生效」
            if (this.ui && typeof this.ui.markTrickStatus === 'function') {
              this.ui.markTrickStatus(card.id, 'ok');
            }
            // ★【闪电】固定走 09 号作用音效（优先于普通雷电属性规则）
            await this.damage(p, null, 3, 'thunder', { sound: 'shandian', card });
          } else {
            if (this.ui && typeof this.ui.markTrickStatus === 'function') {
              this.ui.markTrickStatus(card.id, 'fail');
            }
            await this.passLightning(p, card, '未命中');
          }
        } else {
          // 未知延时锦囊：不吞牌，直接进弃牌堆，避免卡在判定区
          this.deck.discard(card);
        }
        // ★ 转化牌（【国色】♦ 当【乐不思蜀】）判定完就恢复原牌：
        //   之后进弃牌堆 / 被拿走的都是那张过河拆桥，不带「当作」标记。
        if (SGS.Cards && typeof SGS.Cards.clearConversion === 'function') {
          SGS.Cards.clearConversion(card);
        }
        this.ui.render(this);
      }
    }

    /** 按 players 数组（逆时针座次）找 from 之后下一名存活角色 */
    nextAlive(from) {
      const n = this.players.length;
      if (n < 2) return null;
      const i = this.players.indexOf(from);
      if (i < 0) return null;
      for (let k = 1; k <= n; k++) {
        const p = this.players[(i + k) % n];
        if (p && p !== from && !p.isDead()) return p;
      }
      return null;
    }

    /**
     * 【闪电】传递：从当前角色起按逆时针找下一个「存活、判定区未废除、
     * 且判定区没有闪电」的角色。
     * 下一家已有闪电 **或 判定区已废除**（【烈誓】）则跳过、继续往后找；
     * 找不到则进弃牌堆。
     */
    nextLightningTarget(from) {
      const n = this.players.length;
      const i = this.players.indexOf(from);
      if (n < 2 || i < 0) return null;
      for (let k = 1; k < n; k++) {
        const p = this.players[(i + k) % n];
        if (!p || p === from || p.isDead()) continue;
        // ★ 判定区已废除（【烈誓】）：不能成为延时锦囊牌的目标，闪电也不能
        //   传到这里 —— 直接跳到下下家（用户口径）。
        if (p.delayedBanned) continue;
        if ((p.delayed || []).some((c) => c.type === 'shandian')) continue;
        return p;
      }
      return null;
    }

    /** 【闪电】未命中 / 被无懈后统一的传递结算 */
    async passLightning(from, card, reasonText) {
      const next = this.nextLightningTarget(from);
      if (next) {
        if (!card.delayedSource) card.delayedSource = from;
        SGS.Zones.addDelayed(next, card);
        if (SGS.log) {
          SGS.log('【闪电】' + (reasonText || '未命中') +
            '，跳过已有【闪电】或判定区已废除的角色后，置入 ' +
            next.name + ' 的判定区。', 'warn');
        }
      } else {
        this.deck.discard(card);
        if (SGS.log) {
          SGS.log('【闪电】' + (reasonText || '未命中') +
            '，没有可传递的下家，牌进入弃牌堆。', 'warn');
        }
      }
      this.ui.render(this);
    }

    // ③ 摸牌阶段：摸 2 张（玩家正面插入手牌区 + 旧牌让位；AI 背面飞向角色框）
    async phaseDraw(p) {
      if (p.skipDraw) {
        p.skipDraw = false;
        if (SGS.log) SGS.log(p.name + '【摸牌阶段】被【兵粮寸断】跳过，不摸牌。', 'warn');
        return [];
      }
      // ★ 2v2：一号位的首个回合少摸一张（先手补偿）。
      //   只判「本轮 = 第 1 轮且座位 1」，之后的回合恢复正常的 2 张。
      //   斗地主没有这条补偿（地主靠【跋扈】额外摸牌拉开差距）。
      const firstSeatShort = this.mode === '2v2' && p.seat === 1 && this.round === 1;
      const baseNeed = firstSeatShort ? 1 : 2;
      // ★【好施】（鲁肃）：「摸牌阶段，你可以多摸两张牌」。
      //   角色钩子返回**本阶段实际要摸的张数**（Game 直接调 skill.onDrawPhase，
      //   与 onPrepare 同一口径：参数 (game, player, ...)）。
      let need = baseNeed;
      const hookDraw = p.skill && p.skill.onDrawPhase;
      if (typeof hookDraw === 'function') {
        const n = await hookDraw(this, p, baseNeed);
        if (typeof n === 'number' && n >= 0) need = n;
      }
      const cards = await this.drawCards(p, need);
      // ★【好施】后段：摸完牌后若手牌 > 5 → 交出一半（同样 Game 直接调）
      const hookDrawn = p.skill && p.skill.onDrawPhaseEnd;
      if (typeof hookDrawn === 'function' && !this.aborted) {
        await hookDrawn(this, p, cards);
      }
      if (SGS.log) {
        SGS.log(p.name + '【摸牌阶段】摸了 ' + cards.length + ' 张牌' +
          (firstSeatShort ? '（一号位首回合少摸一张）' : '') + '。');
      }
      this.ui.render(this);
      return cards;
    }

    // ④ 出牌阶段：玩家手动 / AI 自动
    /**
     * ★「出牌阶段结束时」的收尾统一入口（任何出口都走这里）：
     *   包一层 try/finally，主动结束 / 阵亡 / 托管 / 乐不思蜀跳过 都会经过
     *   finishPlayPhase。角色技能在自己的 onPlayPhaseEnd 里做阶段末结算
     *   （当前只有鲁肃【缔盟】的「弃置 X 张牌」）。
     */
    async phasePlay(p) {
      try {
        return await this.phasePlayInner(p);
      } finally {
        await this.finishPlayPhase(p);
      }
    }

    async finishPlayPhase(p) {
      if (!p) return;
      if (!this.aborted && !this.over && !p.dead) {
        const hook = p.skill && p.skill.onPlayPhaseEnd;
        if (typeof hook === 'function') {
          try {
            await hook(this, p);
          } catch (e) {
            /* 技能异常不影响回合推进 */
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[onPlayPhaseEnd]', e);
            }
          }
        }
      }
      if (this.aborted || this.over) return;
      // ★「其他角色的出牌阶段结束时」（张松【献图】结算）：即使 p 在本阶段内
      //   阵亡（对局未结束）也照常通知其他角色，让【献图】按本阶段实际造成
      //   的伤害结算；阶段被【乐不思蜀】跳过时其他角色没收到开始通知，
      //   【献图】没有待结算记录 → 这里是无操作。
      const list = (this.players || []).slice();
      for (const q of list) {
        if (this.aborted || this.over) break;
        if (!q || q === p || q.dead) continue;
        if (!(q.skill && typeof q.skill.onOtherPlayPhaseEnd === 'function')) continue;
        if (typeof q.hook !== 'function') continue;
        try {
          await q.hook('onOtherPlayPhaseEnd', this, p);
        } catch (e) {
          /* 技能异常不影响回合推进 */
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[onOtherPlayPhaseEnd]', e);
          }
        }
      }
    }

    /**
     * ★「其他角色的出牌阶段开始时」（张松【献图】）广播：
     *   在 actor 自己的 onPlayPhaseStart 之后调用（此时 actor 的
     *   playPhaseDamageDealt 已清零、出牌阶段尚未开始任何操作）。
     */
    async notifyOtherPlayPhaseStart(actor) {
      if (!actor || this.aborted || this.over) return;
      let list = null;
      if (typeof this.sameTimingOrder === 'function') list = this.sameTimingOrder();
      if (!Array.isArray(list) || !list.length) list = (this.players || []).slice();
      for (const q of list) {
        if (this.aborted || this.over) break;
        if (!q || q === actor || q.dead) continue;
        if (!(q.skill && typeof q.skill.onOtherPlayPhaseStart === 'function')) continue;
        if (typeof q.hook !== 'function') continue;
        try {
          await q.hook('onOtherPlayPhaseStart', this, actor);
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[onOtherPlayPhaseStart]', e);
          }
        }
      }
    }

    async phasePlayInner(p) {
      if (p.skipPlay) {
        p.skipPlay = false;
        if (SGS.log) SGS.log(p.name + '【出牌阶段】被【乐不思蜀】跳过。', 'warn');
        return;
      }
      // ★ 出牌阶段限次统一在**出牌阶段开始时**重置：杀 / 酒次数 +
      //   各角色「出牌阶段限一次」的技能记账（离间 / 结姻 / 苦肉 /
      //   翦灭 / 渐营 / 晏如）；角色专属的（剑合 / 三陈）由
      //   skill.onPlayPhaseStart 钩子自己清。
      if (typeof p.resetPlayScoped === 'function') p.resetPlayScoped();
      // ★【献图】（张松）：「其于此阶段造成的伤害」记账（Game.damage 累加）
      p.playPhaseDamageDealt = 0;
      const hookPlayStart = p.skill && p.skill.onPlayPhaseStart;
      if (typeof hookPlayStart === 'function') await hookPlayStart(this, p);
      // ★「其他角色的出牌阶段开始时」（张松【献图】）：在其他角色自己的
      //   onPlayPhaseStart 之后、出牌阶段正式操作之前逐个询问 / 结算
      await this.notifyOtherPlayPhaseStart(p);
      if (SGS.log) SGS.log(p.name + '【出牌阶段】开始。');

      if (SGS.isDecider(p)) {
        // 玩家可反复出牌，直到主动结束出牌
        for (;;) {
          // ★ AI 托管：每轮决策前复查开关。勾上托管的那一刻，UI 会把正在
          //   等待的出牌操作 resolve 成 {type:'auto'}，这里立刻交给 AI 接管，
          //   不必等玩家先点一下「结束出牌」。
          if (SGS.Options && SGS.Options.autoTakeover &&
              p.isHuman && !p.isRemote) {
            if (SGS.log) SGS.log(p.name + '【AI 托管】由 AI 接管本回合出牌。', 'sys');
            await this.ai.playPhase(p);
            if (SGS.log) SGS.log(p.name + '【出牌阶段】结束。');
            return;
          }
          const act = await this.ui.waitPlay(p, this);
          if (act.type === 'auto') {          // 托管信号（见上）
            await this.ai.playPhase(p);
            if (SGS.log) SGS.log(p.name + '【出牌阶段】结束。');
            return;
          }
          if (act.type === 'end') {
            if (SGS.log) SGS.log(p.name + '【出牌阶段】结束。');
            return;
          }
          const ok = await this.applyPlay(p, act);
          if (this.over) return;
          // ★ 出牌途中阵亡（决斗反伤 / 火攻等）：立刻结束出牌阶段，
          //   绝不能让死人的界面继续等待下一次操作。
          if (p.dead) {
            if (SGS.log) SGS.log(p.name + ' 已阵亡，出牌阶段结束。', 'sys');
            return;
          }
          if (!ok) continue; // 使用不合法，继续等待下一次操作
          this.ui.render(this);
        }
      } else {
        // 托管中的本地真人也走这里（isDecider 已返回 false）：写一条说明，
        // 免得玩家以为「AI 托管」没生效、或者以为自己的操作被吞了。
        if (SGS.Options && SGS.Options.autoTakeover &&
            p.isHuman && !p.isRemote && SGS.log) {
          SGS.log(p.name + '【AI 托管】由 AI 接管本回合出牌。', 'sys');
        }
        await this.ai.playPhase(p);
        if (SGS.log) SGS.log(p.name + '【出牌阶段】结束。');
      }
    }

    /**
     * 处理玩家的一次出牌操作。
     * act = { type:'use', card, viaSkill?, conversion?, scene? }
     *   或 { type:'use', zhangba:true, cards:[两张手牌] }（丈八蛇矛主动转化）
     *
     * 「可以」类技能的转化牌必须带 viaSkill:true（只能由技能按钮产生），
     * 否则一律拒绝 —— 这样技能是玩家主动选择发动，而不是悄悄自动生效。
     * @returns {boolean} 是否成功使用（false 表示无效操作，需继续等待）
     */
    /**
     * 出牌阶段使用牌的统一入口。
     * ★ 牌语音一律在「确认合法、结算开始前」播：放到结算之后会被目标选择、
     *   锦囊响应链拖到几秒后，听感完全不对。重铸不视为使用；桃 / 装备牌
     *   没有素材，Audio 层自动静默。【杀】类统一由 useSha() 在目标确定后播
     *   （覆盖青龙偃月刀追加杀 / 丈八蛇矛 / 方天画戟），渐营 conv.to='basic'
     *   由 useConvertedBasic() 按选中的基本牌补播，Audio 层按 card.id 去重。
     */
    async applyPlay(p, act) {
      if (!act) return false;
      // ① 丈八蛇矛：两张手牌当【杀】使用（由装备区武器栏点击触发，
      //    不是技能按钮，因此单独走一条分支，不要求 act.card）
      if (act.zhangba) return await this.useZhangbaSha(p, act.cards);
      // ★ 只带了一张牌（【龙魂】选了 1 张）也归一化成单张转化，走原路径
      if (!act.card && Array.isArray(act.cards) && act.cards.length === 1) {
        act = Object.assign({}, act, { card: act.cards[0] });
      }
      // ★ 两张同花色转化（【龙魂】）：与单张一样必须先点技能按钮
      if (act.viaSkill && Array.isArray(act.cards) && act.cards.length > 1) {
        return await this.usePairConversion(p, act);
      }
      // ★ 一次性主动技（【涅槃】）：右下技能按钮回传 {type:'skillAction', name, scene}
      if (act.type === 'skillAction') {
        return await this.useSkillAction(p, act.name, act.scene || 'play');
      }
      if (!act.card) return false;
      const card = act.card;
      // ★「牌」= 手牌 + 装备区（不含判定区）：转化技能的素材可以来自装备栏。
      //   普通出牌仍由后面的牌面分支自然限制，这里只放宽素材来源校验。
      const inZones = (SGS.Zones && SGS.Zones.findConversionCard)
        ? SGS.Zones.findConversionCard(p, card.id) : null;
      if (!inZones) return false;

      // ★【铁索连环】重铸：弃置此牌摸一张，不进入锦囊使用流程。
      //   【连环】允许把 ♣ 牌当【铁索连环】重铸，走与转化使用同一套校验。
      if (act.type === 'reforge') {
        if (act.viaSkill) {
          const cv = act.conversion;
          if (!cv || cv.to !== 'tiesuolianhuan' || !cv.reforge ||
              (cv.scenes || ['play']).indexOf(act.scene || 'play') < 0 ||
              !SGS.Cards.matchesFrom(card, cv.from) ||
              !p.canUseAsType(card, cv.to)) {
            if (SGS.log) SGS.log('这张牌不能重铸。', 'warn');
            return false;
          }
        } else if (card.type !== 'tiesuolianhuan') {
          if (SGS.log) SGS.log('这张牌不能重铸。', 'warn');
          return false;
        }
        return await this.reforge(p, card, {
          // ★【连环】：♣ 牌当铁索连环重铸也要有触发记录 / 技能语音
          skillName: act.viaSkill
            ? ((act.conversion && act.conversion.skill) || '连环') : null
        });
      }

      // ① 通过技能按钮发动的转化牌
      //    ★【龙魂】把转化从「闪→杀」扩展成按花色的多方向：
      //      ♥→桃、♦→火【杀】、♣→闪、♠→无懈可击。这里只处理出牌阶段
      //      能主动「使用」的两类（桃 / 杀）；闪与无懈在响应链里结算。
      //      from 可以是牌型（龙胆）也可以是花色，统一走 Cards.matchesFrom()，
      //      to 的合法性由 Player.canUseAsType() 复核角色钩子。
      if (act.viaSkill) {
        const conv = act.conversion;
        if (!conv || (conv.scenes || ['play']).indexOf(act.scene || 'play') < 0 ||
            !SGS.Cards.matchesFrom(card, conv.from) ||
            !p.canUseAsType(card, conv.to)) {
          if (SGS.log) SGS.log('这次技能转化不合法。', 'warn');
          return false;
        }
        if (conv.to === 'tao') {
          if (p.hp >= p.maxHp) {
            if (SGS.log) SGS.log('体力已满，不能使用【桃】。', 'warn');
            return false;
          }
          await this.useTao(p, card, { asName: '桃', skillName: SGS.skillNameFor(p, 'play') });
          return true;
        }
        if (conv.to === 'sha') {
          if (!p.canPlaySha()) {
            if (SGS.log) SGS.log('本回合【杀】的使用次数已用完。', 'warn');
            return false;
          }
          // conv.asType（【龙魂】♦→'huosha'）让 useSha 带上火焰伤害属性
          // ★【罡拳】装备牌当火【杀】：adjacentOnly 限定相邻角色目标
          return await this.useSha(p, card, true, null, {
            convertTo: conv.asType || null,
            skillName: SGS.skillNameFor(p, 'play'),
            adjacentOnly: !!conv.adjacentOnly
          });
        }
        // ★【龙胆】桃 → 酒（「使用」而非「打出」）：与真【酒】完全同一套结算，
        //   出牌阶段每回合仍限一次；飞牌 / 离手 / 进弃牌堆都用这张实体牌。
        if (conv.to === 'jiu') {
          if (p.jiuUsed) {
            if (SGS.log) SGS.log('本回合已经使用过【酒】了。', 'warn');
            return false;
          }
          this.playCardVoice(p, card, 'jiu');
          await this.useJiu(p, card, {
            asName: '酒', skillName: SGS.skillNameFor(p, 'play')
          });
          return true;
        }
        // ★【渐营】：出牌阶段限一次，将一张牌当「任意一张基本牌」使用。
        //   先让玩家从六种基本牌里选一种，再统一走 useConvertedBasic()。
        if (conv.to === 'basic') {
          if (p.jianyingUsed) {
            if (SGS.log) SGS.log('【渐营】本出牌阶段已经发动过了。', 'warn');
            return false;
          }
          // ★ 六选一按「此刻是否真的可用」置灰：满血桃 / 已用酒 / 杀次数用完
          //   或无合法目标，都不该再让玩家点进去才被规则层拒绝。
          const shaUsable = p.canPlaySha() &&
            this.listTargets(p, { type: 'sha' }, 'sha').length > 0;
          const choice = await this.askChoice(p, {
            desc: '【渐营】：将这张牌当哪一张基本牌使用？',
            cancelLabel: '取消',
            choices: SGS.Cards.BASIC_TYPES.map((t) => ({
              label: '当【' + SGS.Cards.nameOf(t) + '】使用', value: t,
              cardType: t,
              // ★【闪】不能在出牌阶段「使用」（只能在需要打出时响应），
              //   置灰而不是藏起来，让玩家看得出它不属于「使用」。
              disabled: t === 'shan' ? true
                : t === 'tao' ? p.hp >= p.maxHp
                  : t === 'jiu' ? p.jiuUsed
                    : SGS.Cards.isSha(t) ? !shaUsable : false
            }))
          });
          if (!choice) return false;
          return await this.useConvertedBasic(p, card, choice);
        }
        // ★【火计】：将一张红色手牌当【火攻】使用（锦囊层结算）。
        //   构造一张「当作牌」只用于目标 / 合法性判定；飞牌、离手、进弃牌堆
        //   都用原来的实体牌，避免弃牌堆里混进假牌。
        if (conv.to === 'huogong' || SGS.Cards.isTrick(conv.to)) {
          const asCard = Object.assign({}, card, {
            type: conv.to, name: SGS.Cards.nameOf(conv.to),
            // 标记「当作牌」：selectTargets 不再重复写【连环】的额外目标日志
            viaSkill: true
          });
          // ★ 牌语音改由 Tricks.use() 在「目标选定之后」统一播，
          //   取消目标选择时不再白播（无中生有等无需手动选目标的牌时序不变）。
          return await SGS.Tricks.use(this, p, asCard, {
            realCard: card, asName: SGS.Cards.nameOf(conv.to),
            asType: conv.to,
            // ★ 铁索连环固定取转化项自己的技能名，避免获得【火计】后
            //   buttonName('play') 变成火计，把 ♣ 转化误记成发动火计
            skillName: conv.to === 'tiesuolianhuan'
              ? (conv.skill || '连环') : SGS.skillNameFor(p, 'play'),
            // ★ 需要选目标的转化技（【破竹】）：技能大字 / 语音交给
            //   Tricks.use 在目标选定之后播 —— 选素材、点技能按钮时不响，
            //   取消选目标也不会白播。没标 announceAfterTarget 的技能
            //   （火计 / 看破 / 连环 / 渐营）各有自己的播报点，不重复。
            announceSkill: conv.announceAfterTarget
              ? (conv.skill || SGS.skillNameFor(p, 'play')) : null
          });
        }
        if (SGS.log) SGS.log('这张牌不能在此阶段发动该转化。', 'warn');
        return false;
      }

      // ★【无懈可击】是响应专用锦囊：没有正在结算、可被抵消的目标锦囊牌
      //   时不能主动使用。UI 已把【使用】按钮置灰；这里做规则层复核，
      //   避免绕过界面时先播了牌语音才被 Tricks.canUse 拒绝。
      //   注意必须放在 viaSkill 之后 ——【渐营】可以把这张牌当基本牌使用。
      if (SGS.Cards.defs[card.type] && SGS.Cards.defs[card.type].responseOnly) {
        if (SGS.log) {
          SGS.log('【' + card.name + '】只能在目标锦囊牌生效前作为响应打出，' +
            '当前没有可抵消的目标锦囊牌，不能主动使用。', 'warn');
        }
        return false;
      }

      // ② 普通出牌只认牌面：杀 / 桃 可直接打出
      if (card.type === 'tao') {
        if (p.hp >= p.maxHp) {
          if (SGS.log) SGS.log('体力已满，不能使用【桃】。', 'warn');
          return false;
        }
        this.playCardVoice(p, card, 'tao');
        await this.useTao(p, card);
        return true;
      }

      // 【杀】家族：普通杀 / 火杀 / 雷杀，共用出杀次数与选目标流程
      if (SGS.Cards.isSha(card.type)) {
        if (!p.canPlaySha()) {
          if (SGS.log) SGS.log('本回合【杀】的使用次数已用完。', 'warn');
          return false;
        }
        return await this.useSha(p, card, false);
      }

      if (card.type === 'jiu') {
        if (p.jiuUsed) {
          if (SGS.log) SGS.log('本回合已经使用过【酒】了。', 'warn');
          return false;
        }
        this.playCardVoice(p, card, 'jiu');
        return await this.useJiu(p, card);
      }

      // ③ 装备牌：不弹目标选择，飞到对应装备槽，装上后效果立即生效
      if (SGS.Cards.isEquip(card.type)) {
        this.playCardVoice(p, card, card.type);
        return await this.useEquip(p, card);
      }

      // ④ 锦囊牌：按牌面直接使用，无需技能按钮，效果结算交给 tricks.js
      //    （合法性校验含「其他有牌角色」与「距离为 1」判定；
      //     牌语音由 Tricks.use() 在目标确定后统一播）
      if (SGS.Cards.isTrick(card.type)) {
        return await SGS.Tricks.use(this, p, card);
      }

      // ⑤ 可经技能转化的牌：提醒玩家去点技能按钮（龙胆当杀 / 龙魂按花色当桃）
      const asShaConvert = p.canUseAsType(card, 'sha');
      if (asShaConvert || p.canUseAsType(card, 'tao')) {
        if (SGS.log) {
          SGS.log('【' + card.name + '】需发动【' + SGS.skillNameFor(p, 'play') + '】才能当【' +
            (asShaConvert ? '杀' : '桃') + '】使用，请先点击技能按钮。', 'warn');
        }
        return false;
      }

      if (SGS.log) SGS.log('这张牌在当前阶段无法使用。', 'warn');
      return false;
    }

    /**
     * ★【渐营】出牌阶段限一次：把一张牌当「任意一张基本牌」使用。
     *   六种基本牌：杀 / 闪 / 桃 / 酒 / 火杀 / 雷杀。
     *   规则要点：
     *     · 转化后的牌**点数与原牌一致**（直接沿用 card.rank）。
     *     · 若本阶段「使用的上一张牌」有花色，则此牌花色视为与该牌相同
     *       （影响仁王盾的颜色判定与下一次渐营的同花色比较）。
     *     · 实体牌仍是原来那张：飞牌 / 离手 / 进弃牌堆都用 realCard，
     *       只在规则判定层用「当作牌」，弃牌堆不会被改写成别的基本牌。
     * @returns {Promise<boolean>} 是否成功使用
     */
    async useConvertedBasic(p, card, type, ctx) {
      ctx = ctx || {};
      if (!card || !(SGS.Zones && SGS.Zones.findConversionCard
        ? SGS.Zones.findConversionCard(p, card.id)
        : p.hand.some((c) => c.id === card.id))) return false;
      if (SGS.Cards.BASIC_TYPES.indexOf(type) < 0) return false;
      // ★【闪】不是出牌阶段能「使用」的基本牌（只能被要求「打出」时响应）：
      //   渐营只提供「使用」，所以这里直接拒绝，不消耗「限一次」。
      if (type === 'shan') {
        if (SGS.log) SGS.log('【闪】只能在需要打出时使用，不能主动使用。', 'warn');
        return false;
      }
      if (p.jianyingUsed) {
        if (SGS.log) SGS.log('【渐营】本出牌阶段已经发动过了。', 'warn');
        return false;
      }
      const prev = (p.playLog || []).slice(-1)[0] || null;
      const suit = (prev && prev.suit) ? prev.suit : (card.suit || '');
      const color = (suit === '\u2665' || suit === '\u2666') ? 'red'
        : (suit === '\u2660' || suit === '\u2663') ? 'black'
          : (card.color || null);
      const asCard = Object.assign({}, card, {
        type: type, name: SGS.Cards.nameOf(type),
        suit: suit, color: color,
        damageType: SGS.Cards.damageTypeOf({ type: type })
      });
      const common = { realCard: card, asType: type, suit: suit, skillName: '渐营' };

      // 先做与目标牌型相关的合法性检查（不通过则不消耗「限一次」）
      // ★ 青龙偃月刀追加杀是技能额外提供的一张【杀】，不占常规出杀次数，
      //   所以 ctx.noShaCount 时跳过「次数已用完」的拦截（渐营条件仍需满足）。
      if (SGS.Cards.isSha(type) && !ctx.noShaCount && !p.canPlaySha()) {
        if (SGS.log) SGS.log('本回合【杀】的使用次数已用完。', 'warn');
        return false;
      }
      // ★ 与【渐营】选项置灰同口径：没有合法目标也拒绝转化（青龙追加杀
      //   已有 chosenTarget，不受影响）。
      if (SGS.Cards.isSha(type) && !ctx.chosenTarget &&
          this.listTargets(p, asCard || card, 'sha').length === 0) {
        if (SGS.log) SGS.log('当前没有【杀】的合法目标，不能这样转化。', 'warn');
        return false;
      }
      if (type === 'tao' && p.hp >= p.maxHp) {
        if (SGS.log) SGS.log('体力已满，不能使用【桃】。', 'warn');
        return false;
      }
      if (type === 'jiu' && p.jiuUsed) {
        if (SGS.log) SGS.log('本回合已经使用过【酒】了。', 'warn');
        return false;
      }
      p.jianyingUsed = true;
      // ★ 渐营按「选中的基本牌」播牌语音（酒 / 火杀 / 闪…），
      //   包装层传的是 'basic' 查不到素材，由这里补，不会重复。
      this.playCardVoice(p, card, type);
      if (SGS.log) {
        SGS.log(p.name + ' 发动【渐营】，将【' + card.name + '】当【' +
          SGS.Cards.nameOf(type) + '】使用' +
          (prev && prev.suit ? '（花色视为 ' + suit + '）' : '') + '。', 'sys');
      }

      if (SGS.Cards.isSha(type)) {
        return await this.useSha(p, asCard, false, ctx.chosenTarget || null,
          Object.assign({}, common, ctx.shaOpts || {}));
      }
      if (type === 'tao') {
        await this.useTao(p, asCard, Object.assign({}, common, { asName: '桃' }));
        return true;
      }
      if (type === 'jiu') {
        await this.useJiu(p, asCard, common);
        return true;
      }
      // 出牌阶段「当【闪】使用」没有实际效果：亮出并弃置即可（仍算使用过牌）
      await this.presentCard(card, p, { dest: 'showcase', asName: '闪' });
      await this.discardConsumed(p, card);
      await this.noteUsedCard(p, card, common);
      await this.beforeUseCardSettle(p, card, {
        suit: common.suit, asType: 'shan', targets: [], skillName: '渐营'
      });
      if (SGS.log) SGS.log(p.name + ' 当【闪】使用（出牌阶段无额外效果）。', 'sys');
      // ★「使用后」：视为使用【闪】也已结算完毕。★【闪】的目标是即将抵消
      //   的【杀】（一张牌），不是使用者自己 —— 这里出牌阶段没有【杀】可抵消，
      //   所以没有目标角色，targets 传空（与 useSha 里响应【杀】的【闪】同口径）。
      await this.settleUsedCard(p, card, {
        suit: common.suit, asType: 'shan', targets: []
      });
      this.ui.render(this);
      return true;
    }

    /**
     * 使用【酒】（出牌阶段）：本回合下一张【杀】伤害 +1，每回合限一次。
     * 濒死时的【酒】自救走 brink()，不受这里的次数限制、也不置伤害加成。
     */
    async useJiu(p, card, opts) {
      opts = opts || {};
      const real = opts.realCard || card;
      // ★ opts.virtual：技能凭空「视为使用」的【酒】（【锦织】）—— 没有实体牌，
      //   不能进展示区 / 弃牌堆，也不写使用记录。
      if (!opts.virtual) {
        await this.noteUsedCard(p, real, { suit: opts.suit, asType: opts.asType || 'jiu' });
        await this.presentCard(real, p, { dest: 'showcase', asName: opts.asName || null });
        await this.discardConsumed(p, real);
        await this.beforeUseCardSettle(p, real, {
          suit: opts.suit, asType: opts.asType || 'jiu', targets: [p],
          skillName: opts.skillName || null
        });
      }
      if (!opts.virtual && typeof this.tryCancelSoleTarget === 'function') {
        const cancelled = await this.tryCancelSoleTarget(p, [p], real, {
          asType: opts.asType || 'jiu', cardName: real.name || '酒', mode: 'self', suit: opts.suit
        });
        if (cancelled) {
          // 仍算使用过【酒】：占本回合次数，但不获得伤害加成
          p.jiuUsed = true;
          if (typeof this.waitHandBelowXSettled === 'function') await this.waitHandBelowXSettled();
          this.ui.render(this);
          await SGS.sleep(120);
          await this.settleUsedCard(p, real, {
            suit: opts.suit, asType: opts.asType || 'jiu', targets: [p]
          });
          return true;
        }
      }
      p.jiuUsed = true;
      p.jiuBuff = true;
      if (SGS.log) {
        // ★【龙胆】把【桃】当【酒】使用：日志要写出技能名（日志兜底会据此
        //   播技能大字 / 语音），否则会被当成普通的「使用【酒】」。
        SGS.log(opts.skillName
          ? p.name + ' 发动【' + opts.skillName + '】，将【' + real.name +
            '】当【酒】使用，本回合下一张【杀】伤害 +1。'
          : p.name + ' 使用【酒】，本回合下一张【杀】伤害 +1。', 'sys');
      }
      this.ui.render(this);
      await SGS.sleep(220);
      // ★「使用后」：酒结算完毕（伤害 +1 已经挂上），不是虚拟酒才通知
      if (!opts.virtual) {
        await this.settleUsedCard(p, real, {
          suit: opts.suit, asType: opts.asType || 'jiu', targets: [p]
        });
      }
      return true;
    }

    /**
     * ★【铁索连环】重铸：出牌阶段弃置此牌并摸一张牌。
     * 明确「不视为使用」：不进 Tricks.use()、不改任何使用计数；
     * 弃牌照常走 presentCard 动画，展示区标「重铸」。
     * opts.skillName（【连环】♣ 转化重铸）= 写发动记录，UI 据此播语音。
     */
    async reforge(p, card, opts) {
      opts = opts || {};
      if (opts.skillName && SGS.log) {
        SGS.log(p.name + ' 发动【' + opts.skillName + '】，将【' +
          card.name + '】当【铁索连环】重铸。', 'sys');
      }
      await this.presentCard(card, p, { dest: 'showcase', note: '重铸' });
      // ★ 重铸是**独立操作**：这张牌只是「置入弃牌堆」，不是「弃置」——
      //   不传 discard，所以【法箓】这类「因弃置进弃牌堆」的锁定技不触发。
      await this.discardConsumed(p, card);
      if (SGS.log) {
        SGS.log(p.name + ' 重铸【铁索连环】：置入弃牌堆后摸一张牌（不视为使用）。', 'sys');
      }
      this.ui.render(this);
      const got = await this.drawCards(p, 1);
      if (SGS.log) SGS.log(p.name + ' 重铸摸了 ' + got.length + ' 张牌。', 'sys');
      this.ui.render(this);
      return true;
    }

    /**
     * ★ 一次性主动技（【涅槃】等）的统一入口。
     * 规则层只认角色文件在 skill.actions 里声明的名字与场景；
     * 「每局一次」的状态记在 player.usedSkillActions，不随回合重置。
     */
    async useSkillAction(player, name, scene) {
      // ★ 第 4 个参数把 game 交给 usable()：有的技能的可发动性要看场上局势
      //   （【剑合】需要「还没被指定过的目标」、【离间】需要两名男性角色）。
      if (!SGS.canUseSkillAction(player, name, scene, this)) return false;
      const action = SGS.findSkillAction(player, name, scene, this);
      if (!action) return false;
      if (action.once !== false) {
        if (!player.usedSkillActions) player.usedSkillActions = {};
        player.usedSkillActions[name] = true;
      }
      // 和日志兜底同一入口，skillFX 自带短时去重，不会播两遍。
      // ★ action.announce === false：由 action.run() 自己在「选完目标」等
      //   更合适的时机播一次（【翦灭】要求语音在选完目标后只响一次，
      //   点按钮就播会导致取消选目标也响、并与 run() 内的播放重复）。
      if (action.announce !== false) this.announceSkill(player, name);
      const ok = await action.run(this, player, scene || 'play');
      this.ui.render(this);
      // 一次性 / 限次技能用掉后立刻刷新右下按钮，不等下一次 waitPlay
      if (this.ui && typeof this.ui.refreshActions === 'function') {
        this.ui.refreshActions();
      }
      return ok !== false;
    }

    /**
     * ★ 弃置一个角色「区域里的所有牌」：手牌区 + 装备区四槽 + 判定区。
     * 飞牌逐张走 presentCard（自动识别装备槽起点），离场统一走 Zones.take
     * 并进弃牌堆；装备失去照常结算【白银狮子】回血。
     * @returns {Array} 被弃置的 SGS.Zones 条目
     */
    async discardAllZoneCards(player, opts) {
      if (!player) return [];
      opts = opts || {};
      const entries = (SGS.Zones && typeof SGS.Zones.list === 'function')
        ? SGS.Zones.list(player) : [];
      if (!entries.length) return [];
      for (const e of entries) {
        await this.presentCard(e.card, player, {
          dest: 'showcase', note: opts.note || '弃置'
        });
      }
      for (const e of entries) {
        const removed = (SGS.Zones && typeof SGS.Zones.take === 'function')
          ? SGS.Zones.take(player, e.id) : null;
        // Zones.take() 返回的是区域条目 {card, zone...}，弃牌堆要收真牌
        const card = removed && removed.card ? removed.card : removed;
        if (!card) continue;
        if (this.deck && typeof this.deck.discard === 'function') {
          this.deck.discard(card);
        }
        if (e.zone === 'equip' && typeof this.onEquipmentLost === 'function') {
          await this.onEquipmentLost(player, card);
        }
      }
      await this.waitHandBelowXSettled();   // ★ 被清空到 1 张触发【和衷】：先结算完
      this.ui.render(this);
      return entries;
    }

    /**
     * 装备一张牌：从手牌区（自己）/ 角色框（AI）平滑飞到对应装备槽，
     * 落地后才离手、装上并渲染装备区 UI；同槽旧装备被替换后飞入展示区、
     * 再进入弃牌堆。装备牌本身不进弃牌堆（它在装备区里），也不需要选目标。
     * 所有效果都是锁定技，装上即由 equipment.js 的查询函数持续生效。
     */
    async useEquip(p, card) {
      const slot = SGS.Equipment.slotOf(card);
      if (!slot) return false;
      await this.noteUsedCard(p, card);
      const spec = SGS.Cards.equipOf(card.type) || {};
      const old = (p.equips && p.equips[slot]) || null;

      // ★【谜夜】（鬼金羊）：自己对自己使用的装备牌也是「唯一目标是鬼金羊」。
      //   取消 = 不进装备槽、不替换旧装备；牌照常展示并进弃牌堆（仍算使用过）。
      if (typeof this.tryCancelSoleTarget === 'function') {
        const cancelled = await this.tryCancelSoleTarget(p, [p], card, {
          asType: card.type, cardName: card.name || spec.name || '装备牌', mode: 'self'
        });
        if (cancelled) {
          await this.presentCard(card, p, { dest: 'showcase' });
          await this.discardConsumed(p, card);
          await this.beforeUseCardSettle(p, card, {
            asType: card.type, targets: [p]
          });
          await this.waitHandBelowXSettled();
          this.ui.render(this);
          await SGS.sleep(120);
          await this.settleUsedCard(p, card, {
            asType: card.type, targets: [p]
          });
          return true;
        }
      }

      let equipSfxPlayed = false;
      const playEquipSfx = () => {
        if (equipSfxPlayed) return;
        equipSfxPlayed = true;
        try {
          if (SGS.Audio && typeof SGS.Audio.playEquip === 'function') SGS.Audio.playEquip();
        } catch (e) { /* 音频失败不影响结算 */ }
      };
      await this.presentCard(card, p, {
        dest: 'equip', slot: slot, toPlayer: p,
        onArrive: () => {
          p.removeCard(card.id);
          p.equip(card);                       // mount 会替换同槽旧牌
          // ★「使用装备牌将其置入装备区」的作用音效，落地瞬间播
          playEquipSfx();
          this.ui.render(this);                // 落地瞬间装备区出现独立 UI
        }
      });
      // 假界面 / 没有 onArrive 回调的 presentCard：只要牌确实已落到装备区，补播一次
      if (p.equips && p.equips[slot] === card) playEquipSfx();
      // ★ 装备牌离手（手牌数可能变为 1）：先把【和衷】结算完再继续
      await this.waitHandBelowXSettled();
      // ★「使用结算前」：装备已落到装备区，旧装备替换 / 失去结算之前
      await this.beforeUseCardSettle(p, card, {
        asType: card.type, targets: [p]
      });

      // ★ 被替换下来的旧装备：从原装备槽飞入中央展示区，再进弃牌堆。
      //   与【过河拆桥】/【寒冰剑】弃置牌保持一致的公开方式，
      //   展示区里的牌保留到本角色回合结束由 runTurn 统一清空。
      if (old) {
        await this.presentCard(old, p, {
          from: 'equip', slot: slot, dest: 'showcase', note: '替换弃置'
        });
        this.deck.discard(old);
      }

      if (SGS.log) {
        SGS.log(
          p.name + ' 装备【' + card.name + '】' +
          (spec.note ? '（' + spec.note + '）' : '') + '。' +
          (old ? '替换下的【' + old.name + '】进入弃牌堆。' : ''),
          'equip'
        );
      }
      this.ui.render(this);
      await SGS.sleep(220);

      // ★ 失去装备的触发：「替换」也算失去。若被换下的是【白银狮子】，
      //   拥有者回复 1 点体力。其它失去路径（过河拆桥 / 顺手牵羊）在
      //   tricks.js 里同样调用本方法，保证所有入口一致。
      if (old) await this.onEquipmentLost(p, old);
      // ★「使用后」：装备已经落到装备区、旧装备已经替换完毕。
      //   ★ 目标 = 使用者自己（装备牌不指定其他角色）；这张牌此刻已离开
      //     手牌区，【点盏】重铸手牌时不会再把它重铸掉。
      await this.settleUsedCard(p, card, {
        asType: card.type, targets: [p]
      });
      return true;
    }

    /**
     * 角色失去装备区里的一张牌后的触发效果（统一的唯一入口）。
     * 目前只有【白银狮子】：回复 spec.loseHeal 点体力（满血时不溢出）。
     * 「失去」包括：被同槽新装备替换、被【过河拆桥】弃置、被【顺手牵羊】
     * 牵走，以及将来任何卸下装备的路径 —— 调用方负责在移除后通知这里。
     * @returns {Promise<boolean>} 是否实际回复了体力
     */
    async onEquipmentLost(player, card) {
      // ★【枭姬】等「失去装备区里的一张牌后」技能：与白银狮子共用这一入口，
      //   所以「被拆 / 被牵 / 被弃 / 被替换」四条路径都会触发，无需各处埋点。
      if (player && typeof player.hook === 'function') {
        try {
          await player.hook('onEquipLost', this, card);
        } catch (e) {
          // 技能异常绝不影响装备 / 伤害结算
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[equip] 失去装备钩子异常', e); } catch (e2) { /* 忽略 */ }
          }
        }
      }
      const heal = (SGS.Equipment && card) ? SGS.Equipment.loseHealOf(card) : 0;
      if (!heal) return false;
      if (player.hp >= player.maxHp) {
        if (SGS.log) {
          SGS.log(player.name + ' 失去【' + card.name + '】，但体力已满，无需回复。', 'sys');
        }
        return false;
      }
      await this.healPlayer(player, heal);
      if (SGS.log) {
        SGS.log(player.name + ' 失去装备区里的【' + card.name + '】，回复 ' +
          heal + ' 点体力，至 ' + player.hp + '/' + player.maxHp + '。', 'heal');
      }
      this.ui.render(this);
      await SGS.sleep(260);
      return true;
    }

    /**
     * 使用【桃】：飞入展示区，回复 1 点体力。
     * opts.asName 给转化牌打「当作【桃】」标签；opts.skillName 写发动技能的日志。
     * 旧调用（AI 吃桃 / 桃园结义）不传 opts，行为完全不变。
     */
    async useTao(p, card, opts) {
      opts = opts || {};
      const real = opts.realCard || card;
      // ★ opts.virtual：【锦织】这类凭空「视为使用」的【桃】—— 没有实体牌，
      //   不飞牌、不进弃牌堆、不写使用记录，只回体力。
      if (!opts.virtual) {
        await this.noteUsedCard(p, real, { suit: opts.suit, asType: opts.asType || 'tao' });
        await this.presentCard(real, p, {
          dest: 'showcase', asName: opts.asName || null
        });
        await this.discardConsumed(p, real);
        await this.beforeUseCardSettle(p, real, {
          suit: opts.suit, asType: opts.asType || 'tao', targets: [p],
          skillName: opts.skillName || null
        });
      }
      if (!opts.virtual && typeof this.tryCancelSoleTarget === 'function') {
        // ★【谜夜】（鬼金羊）：自己对自己使用的【桃】也是「唯一目标是鬼金羊」。
        //   取消 = 不回体力；牌照常展示并进弃牌堆（仍算使用过）。
        const cancelled = await this.tryCancelSoleTarget(p, [p], real, {
          asType: opts.asType || 'tao', cardName: card.name || '桃', mode: 'self', suit: opts.suit
        });
        if (cancelled) {
          if (typeof this.waitHandBelowXSettled === 'function') await this.waitHandBelowXSettled();
          this.ui.render(this);
          await SGS.sleep(120);
          await this.settleUsedCard(p, real, {
            suit: opts.suit, asType: opts.asType || 'tao', targets: [p]
          });
          return;
        }
      }
      await this.healPlayer(p, 1);
      if (SGS.log) {
        const head = opts.skillName
          ? p.name + ' 发动【' + opts.skillName + '】，将【' + card.name + '】当【桃】使用'
          : p.name + ' 使用【桃】';
        SGS.log(head + '，体力恢复至 ' + p.hp + '/' + p.maxHp + '。', 'heal');
      }
      this.ui.render(this);
      await SGS.sleep(220);
      // ★「使用后」：桃结算完毕（体力已经回复；目标是自己）
      if (!opts.virtual) {
        await this.settleUsedCard(p, real, {
          suit: opts.suit, asType: opts.asType || 'tao', targets: [p]
        });
      }
    }

    /**
     * 【丈八蛇矛】主动转化：把两张手牌当一张普通【杀】**使用**。
     * 触发条件在 ui.js：点玩家装备区「武器」栏里的丈八蛇矛 → 选两张手牌
     * → 确认，act = { type:'use', zhangba:true, cards:[c1,c2] }。
     *
     * 两张牌都从手牌区飞入展示区并进弃牌堆，然后构造一张「当作牌」交给
     * useSha(..., { consumed:true, equipConvert:true }) 走完整的选目标 /
     * 黄线 / 闪 / 伤害流程。
     *
     * ★ 颜色按素材（SGS.Cards.zhangbaShaColor）：两红→红色、两黑→黑色、
     *   一红一黑→无色；永远无点数花色、伤害属性固定 normal（不带火 / 雷）。
     *   因此两黑的黑杀会被【仁王盾】挡下，素材是【火杀】也不会变火焰伤害。
     *   equipConvert 标记同时阻止【朱雀羽扇】把这次杀改成火杀。
     * @returns {Promise<boolean>} 是否成功使用
     */
    async useZhangbaSha(p, cards) {
      if (!SGS.Equipment || !SGS.Equipment.hasZhangba(p)) {
        if (SGS.log) SGS.log('没有装备【丈八蛇矛】，无法发动转化。', 'warn');
        return false;
      }
      if (!Array.isArray(cards) || cards.length !== 2 ||
          cards[0].id === cards[1].id ||
          !cards.every((c) => p.hand.find((x) => x.id === c.id))) {
        if (SGS.log) SGS.log('【丈八蛇矛】需要选择两张不同的手牌。', 'warn');
        return false;
      }
      if (!p.canPlaySha()) {
        if (SGS.log) SGS.log('本回合【杀】的使用次数已用完。', 'warn');
        return false;
      }
      if (!this.listTargets(p, { type: 'sha' }, 'sha').length) {
        if (SGS.log) SGS.log('当前没有【杀】的合法目标。', 'warn');
        return false;
      }

      // ★ 两张实体牌一次性飞入展示区（此时仍在手牌 DOM 里，起点最准）
      await this.presentCards(cards, p, { asName: '杀' });
      // ★ 丈八蛇矛明确写「两张手牌」：逐张走统一离场入口，牌只可能来自手牌
      await this.discardConsumed(p, cards[0]);
      await this.discardConsumed(p, cards[1]);
      this.ui.render(this);

      const colorName = SGS.Cards.zhangbaShaColorName(cards);
      const asSha = {
        id: SGS.uid('zhangba'), type: 'sha', name: '杀', category: 'basic',
        damageType: 'normal', color: SGS.Cards.zhangbaShaColor(cards),
        rank: '', suit: '',
        image: null, equip: null, zhangba: true
      };
      if (SGS.log) {
        SGS.log('【丈八蛇矛】两张手牌转化为' + colorName +
          '普通【杀】（无点数花色，不带火 / 雷属性伤害）。', 'sys');
      }
      return await this.useSha(p, asSha, true, null,
        { consumed: true, equipConvert: true, sourceCards: cards.slice() });
    }

    /**
     * ★★ 两张同花色转化（【神赵云·龙魂】「至多两张花色相同的牌」）。
     *   act = { cards:[c1,c2], conversion, scene }（由 ui.confirmSkill 回传）
     * 规则：
     *   · 两张必须同花色、都能按 conv 转化，素材可以是手牌或装备区；
     *   · 两张红色（♥♥ / ♦♦）→ 这张牌的**回复值 / 伤害值 +1**；
     *   · 两张黑色（♣♣ / ♠♠）→ **弃置当前回合角色一张牌**。
     *
     * 两张牌一次性飞入展示区并进弃牌堆（装备区的牌照常结算「失去装备」），
     * 之后按 conv.to 走既有结算：
     *   tao → 回复 1(+1) 点；sha → 构造「当作牌」交给 useSha()，
     *   convertTo='huosha' 走火焰伤害、damageBonus 走 +1。
     *
     * opts：
     *   chosenTarget  已选好的目标（青龙偃月刀追加杀）
     *   noShaCount    追加杀不占本回合出杀次数
     * @returns {Promise<boolean>} 是否成功使用
     */
    async usePairConversion(p, act, opts) {
      opts = opts || {};
      const cards = (act && act.cards) || [];
      const conv = act && act.conversion;
      const scene = (act && act.scene) || 'play';
      if (!p || !conv || cards.length !== 2 || cards[0].id === cards[1].id ||
          (conv.maxCards || 1) < 2 ||
          (conv.scenes || ['play']).indexOf(scene) < 0) {
        return false;
      }
      // 使用前的合法性：不通过就一张牌都不消耗
      if (conv.to === 'tao' && scene !== 'brink' && p.hp >= p.maxHp) {
        if (SGS.log) SGS.log('体力已满，不能使用【桃】。', 'warn');
        return false;
      }
      if (conv.to === 'sha' && !opts.noShaCount && !p.canPlaySha()) {
        if (SGS.log) SGS.log('本回合【杀】的使用次数已用完。', 'warn');
        return false;
      }
      const pair = await this.takePairCards(p, cards, conv, scene);
      if (!pair) return false;

      if (conv.to === 'tao') {
        await this.noteUsedCard(p, pair.real[0], { asType: 'tao' });
        await this.beforeUseCardSettle(p, pair.real[0], {
          suit: pair.suit, asType: 'tao', targets: [p],
          cards: pair.real.slice(), skillName: pair.skillName || null
        });
        await this.healPlayer(p, 1 + (pair.red ? 1 : 0));
        if (SGS.log) {
          SGS.log(p.name + ' 回复至 ' + p.hp + '/' + p.maxHp + '。', 'heal');
        }
        this.ui.render(this);
        await SGS.sleep(220);
        // ★「使用后」：两张同花色牌当【桃】的结算已经完成
        await this.settleUsedCard(p, pair.real[0], {
          suit: pair.suit, asType: 'tao', targets: [p]
        });
        return true;
      }

      if (conv.to === 'sha') {
        // 「当作牌」只用于选目标 / 防具判定；颜色按素材（两红 / 两黑）
        const asSha = {
          id: SGS.uid('longhun'), type: 'sha', name: '杀', category: 'basic',
          damageType: 'normal', color: pair.red ? 'red' : 'black',
          suit: pair.suit, rank: '', image: null, equip: null
        };
        return await this.useSha(p, asSha, true, opts.chosenTarget || null, {
          consumed: true,
          convertTo: conv.asType || null,
          damageBonus: pair.red ? 1 : 0,
          noShaCount: !!opts.noShaCount,
          skillName: pair.skillName,
          sourceCards: pair.real.slice()
        });
      }

      if (SGS.log) SGS.log('这张牌不能在此阶段发动该转化。', 'warn');
      return false;
    }

    /**
     * ★ 校验 + 消耗「两张同花色转化」的素材（【龙魂】使用 / 打出共用）。
     *   校验：两张都还在原区域（手牌或装备区）、同花色、都符合 conv 的
     *   转化方向（角色钩子 canUseAsType 复核）；任一项不通过 → 返回 null，
     *   且**一张牌都不消耗**。
     *   通过后：两张一起飞入展示区 → 逐张离手进弃牌堆 → 两张黑色时立刻
     *   弃置当前回合角色一张牌。
     * @param {object} conv  转化项（scenes / from / to / asType / maxCards）
     * @param {string} scene 'play' / 'respond' / 'brink' / 'wuxie'
     * @returns {Promise<?{real:Array, suit:string, red:boolean,
     *                     asName:string, asType:string, skillName:string}>}
     */
    async takePairCards(player, cards, conv, scene) {
      if (!player || !conv || !Array.isArray(cards) || cards.length !== 2 ||
          cards[0].id === cards[1].id || (conv.maxCards || 1) < 2 ||
          (conv.scenes || ['play']).indexOf(scene) < 0) return null;
      const entries = cards.map((c) => this.conversionCardEntry(player, c.id));
      if (entries.some((e) => !e)) return null;
      const real = entries.map((e) => e.card);
      const suit = real[0].suit;
      if (!real.every((c) => c.suit === suit) ||
          !real.every((c) => SGS.Cards.matchesFrom(c, conv.from)) ||
          !real.every((c) => typeof player.canUseAsType !== 'function' ||
            player.canUseAsType(c, conv.to))) return null;

      const asType = conv.asType || conv.to;
      const asName = SGS.Cards.nameOf(asType);
      const red = !!(SGS.Judge && SGS.Judge.isRed && SGS.Judge.isRed(real[0]));
      const skillName = conv.skill || SGS.skillNameFor(player, scene) || '技能';

      await this.presentCards(real, player, { dest: 'showcase', asName: asName });
      for (const c of real) await this.discardConsumed(player, c);
      this.ui.render(this);
      if (SGS.log) {
        SGS.log(player.name + ' 发动【' + skillName + '】，将两张' +
          (red ? '红' : '黑') + '色牌当【' + asName + '】' +
          (scene === 'play' ? '使用' : '打出') +
          (red ? '（此牌回复值 / 伤害值 +1）' : '（弃置当前回合角色一张牌）') + '。', 'sys');
      }
      // ★ 两张黑色：立刻弃置当前回合角色一张牌（在后续伤害 / 回复结算之前）
      if (!red) await this.pairBlackDiscard(player);
      return {
        real: real, suit: suit, red: red,
        asName: asName, asType: asType, skillName: skillName
      };
    }

    /**
     * ★ 两张同花色「打出」（【龙魂】响应【杀】/【万箭齐发】/【南蛮入侵】）：
     *   消耗两张素材后返回一个**虚拟响应**（不带实体牌），下游不会重复弃牌。
     *   两张黑牌时，takePairCards 已经结算「弃置当前回合角色一张牌」。
     * @param {string} [need] 本次索要的牌型；不符直接拒绝
     */
    async pairRespond(player, pick, need) {
      const conv = pick && pick.conversion;
      if (!conv || (need && conv.to !== need)) return null;
      const pair = await this.takePairCards(player, pick.cards, conv, 'respond');
      if (!pair) {
        if (SGS.log) {
          SGS.log('【' + (conv.skill || '技能') +
            '】需要两张花色相同、且都能转化的牌。', 'warn');
        }
        return null;
      }
      this.playCardVoice(player, pair.real[0], pair.asType);
      return {
        card: null, viaSkill: true, virtual: true,
        sourceName: pair.skillName,
        virtualText: '发动【' + pair.skillName + '】将两张' +
          (pair.red ? '红' : '黑') + '色牌当【' + pair.asName + '】打出'
      };
    }

    /**
     * ★ 濒死自救：两张同花色当【桃】（【龙魂】♥♥）—— 回复 1(+1) 点。
     *   takePairCards 里已经把两张牌离手 / 弃置并结算了黑牌效果。
     * @returns {Promise<boolean>} 是否成功发动
     */
    async pairBrink(target, used) {
      const conv = used && used.conversion;
      const pair = await this.takePairCards(target, used && used.cards, conv, 'brink');
      if (!pair) return false;
      await this.beforeUseCardSettle(target, pair.real[0], {
        suit: pair.suit, asType: 'tao', targets: [target],
        cards: pair.real.slice(), skillName: pair.skillName || null
      });
      await this.healPlayer(target, 1 + (pair.red ? 1 : 0));
      if (SGS.log) {
        SGS.log(target.name + ' 回复至 ' + Math.max(0, target.hp) + '/' +
          target.maxHp + '。', 'heal');
      }
      this.ui.render(this);
      await SGS.sleep(220);
      // ★「使用后」：两张同花色当【桃】自救同样结算完毕
      await this.settleUsedCard(target, pair.real[0], {
        suit: pair.suit, asType: 'tao', targets: [target]
      });
      return true;
    }

    /**
     * 【龙魂】两张黑色牌的追加效果：弃置**当前回合角色**一张牌。
     * 由龙魂持有者选择（AI 走 pickDisposables 的自动决策）；
     * 当前回合角色可能就是他自己。判定区的牌不算「一张牌」。
     */
    async pairBlackDiscard(user) {
      const actor = this.actor || user;
      if (!actor || actor.dead) return 0;
      const pool = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
        ? SGS.Zones.disposable(actor) : [];
      if (!pool.length) {
        if (SGS.log) SGS.log('【龙魂】：' + actor.name + ' 没有可弃置的牌。', 'sys');
        return 0;
      }
      const entries = await this.pickDisposables(user, actor, 1, {
        name: '龙魂', type: 'longhun',
        hint: '【龙魂】：请弃置当前回合角色 ' + actor.name + ' 的一张牌' +
          '（手牌 / 装备区）。'
      });
      const entry = entries && entries[0];
      if (!entry) return 0;
      await this.presentCard(entry.card, actor, {
        from: 'hero', dest: 'showcase', note: '龙魂弃置'
      });
      this.deck.discard(entry.card);
      if (SGS.log) {
        SGS.log(user.name + '【龙魂】弃置了 ' + actor.name + ' 的【' +
          (entry.zone === 'equip' && SGS.Zones.zoneText
            ? SGS.Zones.zoneText(entry) + '·' : '') + entry.card.name + '】。', 'sys');
      }
      this.ui.render(this);
      await SGS.sleep(200);
      if (entry.zone === 'equip' && typeof this.onEquipmentLost === 'function') {
        await this.onEquipmentLost(actor, entry.card);
      }
      return 1;
    }

    /**
     * 【丈八蛇矛】把两张手牌当【杀】**打出**（响应南蛮入侵 / 决斗）。
     * 两张牌移手并弃置、飞入展示区，返回一个虚拟响应，下游不会重复弃牌。
     * 颜色与「使用」同规则（两红 / 两黑 / 一红一黑），响应打出的杀不带
     * 火 / 雷属性；虚拟响应不携带实体牌，颜色只体现在日志文案里。
     */
    async zhangbaRespond(player, cards) {
      if (!SGS.Equipment || !SGS.Equipment.hasZhangba(player) ||
          !Array.isArray(cards) || cards.length !== 2 ||
          cards[0].id === cards[1].id ||
          !cards.every((c) => player.hand.find((x) => x.id === c.id))) {
        if (SGS.log) SGS.log('【丈八蛇矛】响应需要两张不同的手牌。', 'warn');
        return null;
      }
      // ★ 两张手牌当【杀】打出：虚拟响应没有单张实体牌，这里补一张杀音
      this.playCardVoice(player, cards[0], 'sha');
      await this.presentCards(cards, player, { dest: 'showcase', asName: '杀' });
      await this.discardConsumed(player, cards[0]);
      await this.discardConsumed(player, cards[1]);
      const colorName = SGS.Cards.zhangbaShaColorName(cards);
      if (SGS.log) {
        SGS.log(player.name + ' 发动【丈八蛇矛】，将两张手牌当' +
          colorName + '普通【杀】打出。', 'sha');
      }
      this.ui.render(this);
      return {
        card: null, viaSkill: true, virtual: true,
        sourceName: '丈八蛇矛',
        virtualText: '发动【丈八蛇矛】将两张手牌当' + colorName + '普通【杀】打出'
      };
    }

    /**
     * 【寒冰剑】：一次选出 n 张牌（不含判定区），按点击顺序依次弃置。
     * 展示区每张都标「寒冰剑弃置」；弃掉装备区的牌同样触发失去装备效果。
     * n 由调用方按「有几张就必须弃几张（最多 2）」算好。
     */
    async hanbingDiscard(user, target, n) {
      const entries = await this.pickDisposables(user, target, n);
      let done = 0;
      for (const entry of entries) {
        if (!entry || entry.zone === 'delayed') continue;
        await this.presentCard(entry.card, target, {
          from: 'hero', dest: 'showcase', note: '寒冰剑弃置'
        });
        this.deck.discard(entry.card);
        await this.noteDiscards(target, [entry.card]);
        done++;
        if (SGS.log) {
          SGS.log(user.name + ' 弃置了 ' + target.name + ' 的【' +
            SGS.Zones.zoneText(entry) + '·' + entry.card.name + '】（第 ' +
            done + '/' + n + ' 张）。', 'sys');
        }
        this.ui.render(this);
        await SGS.sleep(220);
        // ★ 弃掉装备区的牌也算「失去装备」：白银狮子回血
        if (entry.zone === 'equip') await this.onEquipmentLost(target, entry.card);
      }
      return done;
    }

    /**
     * ★【麒麟弓】：杀造成伤害时弃掉目标装备区里的一张坐骑牌。
     * 只有一匹马就直接弃，两匹（+1 马与 -1 马同时装备）才弹面板让玩家点选；
     * 弃牌飞入展示区标「麒麟弓弃置」，并统一走 onEquipmentLost()。
     */
    async qilinDiscard(user, target) {
      const horses = SGS.Zones.disposable(target).filter((e) =>
        e.zone === 'equip' && (e.zoneKey === 'horsePlus' || e.zoneKey === 'horseMinus'));
      if (!horses.length) return 0;
      const entries = await this.pickDisposables(user, target, 1, {
        name: '麒麟弓', type: 'qilin', horseOnly: true,
        hint: '【麒麟弓】：请选择要弃置的一张坐骑牌。'
      });
      const entry = entries[0];
      if (!entry) return 0;
      await this.presentCard(entry.card, target, {
        from: 'equip', slot: entry.zoneKey, dest: 'showcase', note: '麒麟弓弃置'
      });
      this.deck.discard(entry.card);
      await this.noteDiscards(target, [entry.card]);
      if (SGS.log) {
        SGS.log(user.name + ' 发动【麒麟弓】，弃置了 ' + target.name +
          ' 的【' + entry.card.name + '】。', 'sys');
      }
      this.ui.render(this);
      await SGS.sleep(220);
      if (this.onEquipmentLost) await this.onEquipmentLost(target, entry.card);
      return 1;
    }

    /** ★【古锭刀】锁定技：目标没有手牌时，这次【杀】伤害 +1 */
    shaDamageAmount(attacker, target, dmg) {
      let out = dmg;
      if (SGS.Equipment && SGS.Equipment.hasGudingdao(attacker) &&
          (!target.hand || !target.hand.length)) {
        if (SGS.log) {
          SGS.log(attacker.name + ' 发动【古锭刀】，因 ' + target.name +
            ' 没有手牌，此【杀】伤害 +1。', 'sha');
        }
        out += 1;
      }
      // ★【咆哮】：本回合每被【闪】抵消一次，下一次【杀】造成伤害时 +1
      //   （可叠加、无上限）。与【古锭刀】同一时点结算，两者可以叠加。
      //   由角色文件的 consumeShaDamageBonus 钩子返回追加点数并就地消耗，
      //   张飞以外的角色缺省返回 0，行为完全不变。
      if (attacker && typeof attacker.hook === 'function') {
        const extra = attacker.hook('consumeShaDamageBonus', this, target) || 0;
        if (extra > 0) {
          out += extra;
          if (SGS.log) {
            SGS.log(attacker.name + '【咆哮】：本回合被【闪】抵消 ' + extra +
              ' 次，此【杀】伤害 +' + extra + '。', 'sha');
          }
          if (typeof this.announceSkill === 'function') {
            this.announceSkill(attacker,
              (attacker.skill && attacker.skill.name) || '咆哮');
          }
        }
      }
      return out;
    }

    /**
     * ★【寒冰剑】AI 预览：这一次【杀】若不发动寒冰剑、照常造成伤害，会掉
     * 几点体力。**只读**（不消耗咆哮层数 / 玉清标记 / 狂魔首伤次数，也不
     * 触发任何询问、不写日志），照 Game.damage 的伤害事件流程算：
     *   基础（含【酒】/【无双】/【龙魂】等已算进 amount 的部分）
     *   ① 造成伤害时（来源侧）：【古锭刀】目标无手牌 +1 → 角色侧只读预览
     *      hook('previewDamageBonus')（咆哮 / 真仪·玉清 / 破军 / 狂魔：
     *      来源侧 role='source'、受击侧 role='target'）
     *   ② 受到伤害时（受击侧）：【藤甲】火焰 +1（被青釭剑无视防具时不加）
     *   ③ 【白银狮子】封顶（大于 1 点的伤害减至 1 点）。
     * 用来回答「弃两张牌换掉这次伤害值不值」：预览 ≥ 2 时 AI 不发动
     * 【寒冰剑】（见 AI.askOptional 的 context==='hanbing'）。
     * 与 Game.damage 的差异：damage() 里的 hook 可能带副作用（扣标记 /
     * 记「本回合首次」），所以预览只调只读的 previewDamageBonus。
     */
    async shaDamagePreview(source, target, amount, dmgType, opts) {
      opts = opts || {};
      const base = Math.max(0, Number(amount) || 0);
      if (!source || !target) return base;
      // 【绝情】：这次伤害视为失去体力 → 没有任何加伤层，也不吃白银狮子
      let asLoss = false;
      try {
        asLoss = !!(typeof source.hook === 'function' &&
          source.hook('damageAsLoss', target, base, dmgType, opts));
      } catch (e) { asLoss = false; }
      if (asLoss) return base;
      let before = base;
      // ── ① 造成伤害时（来源侧）─────────────────────────────────
      // 【古锭刀】（锁定技）：目标没有手牌，这次【杀】伤害 +1
      if (opts.sha && SGS.Equipment && typeof SGS.Equipment.hasGudingdao === 'function' &&
          SGS.Equipment.hasGudingdao(source) &&
          (!target.hand || !target.hand.length)) before += 1;
      // 角色侧只读预览：来源侧（咆哮层数 / 玉清标记 / 破军条件）+ 受击侧（狂魔）
      const peek = async (who, other, role) => {
        if (!who || typeof who.hook !== 'function') return 0;
        try {
          return Math.max(0, Number(await who.hook('previewDamageBonus',
            this, other, dmgType, opts, role)) || 0);
        } catch (e) { return 0; }
      };
      before += await peek(source, target, 'source');
      if (target !== source) before += await peek(target, source, 'target');
      // ── ② 受到伤害时（受击侧）─────────────────────────────────
      // 【藤甲】：火焰伤害 +1
      if (!opts.armorNegated && dmgType === 'fire' && SGS.Equipment &&
          typeof SGS.Equipment.fireDamageBonus === 'function') {
        before += Math.max(0, Number(SGS.Equipment.fireDamageBonus(target)) || 0);
      }
      // ── ③ 【白银狮子】封顶 ─────────────────────────────────────
      const cap = (opts.armorNegated || !SGS.Equipment ||
          typeof SGS.Equipment.damageCap !== 'function')
        ? Infinity : SGS.Equipment.damageCap(target);
      return before > cap ? cap : before;
    }

    /**
     * ★【雌雄双股剑】：杀指定异性目标后，由目标二选一 ——
     *   ① 弃置一张手牌（飞入展示区标「雌雄双股剑弃置」）；
     *   ② 令使用者摸一张牌（走 drawCards 摸牌动画）。
     * 玩家侧选项走 ui.waitChoice，弃牌走 ui.waitPick（默认手牌选取动画）。
     */
    async cixiongEffect(user, target) {
      // ★ 目标手里没有牌时，「弃置一张手牌」这一项必须直接置灰：
      //   点进去只会打开一个无牌可选、也没有取消入口的选牌界面 ——
      //   玩家选不了、退不出，整局卡死。（用户实测到的 bug）
      const hasHand = !!(target && target.hand && target.hand.length);
      const choice = await this.askChoice(target, {
        name: '雌雄双股剑',
        desc: '【雌雄双股剑】：请选择一项',
        choices: [
          { label: '弃置一张手牌', value: 'discard', disabled: !hasHand },
          { label: '令 ' + user.name + ' 摸一张牌', value: 'draw' }
        ],
        context: 'cixiong'
      });
      if (choice !== 'discard' && choice !== 'draw') {
        this.ui.render(this);
        return;
      }
      if (choice === 'discard' && hasHand) {
        let id = null;
        if (SGS.isDecider(target) && this.ui && typeof this.ui.waitPick === 'function') {
          id = await this.ui.waitPick(target, this, {
            need: 1, confirmLabel: '弃置',
            hint: '【雌雄双股剑】：点选一张手牌弃置。'
          });
        }
        const card = (id && target.hand.find((c) => c.id === id)) || target.hand[0] || null;
        if (card) {
          target.removeCard(card.id);
          await this.presentCard(card, target, { dest: 'showcase', note: '雌雄双股剑弃置' });
          await this.waitHandBelowXSettled();   // ★ 弃到 1 张触发【和衷】：先结算完再继续
          this.deck.discard(card);
          if (SGS.log) {
            SGS.log(target.name + ' 选择弃置一张手牌【' + card.name + '】（【雌雄双股剑】）。', 'sys');
          }
          this.ui.render(this);
          return;
        }
        // 走到这里说明「选了弃牌、其实一张牌都没有」（界面没拦住的老客户端 /
        // AI 决策与当前手牌不一致）→ 按规则退化成另一项，绝不留死局。
      }
      const got = await this.drawCards(user, 1);
      if (SGS.log) {
        SGS.log(user.name + ' 因【雌雄双股剑】摸了 ' + got.length + ' 张牌。', 'sys');
      }
      this.ui.render(this);
    }

    /**
     * 从目标「手牌 + 装备区」里一次选 n 张要弃置的牌（不含判定区）。
     * ★ 面板只弹一次，玩家点选顺序即弃牌顺序；AI / 无界面假 UI 返回的
     *   单张 id 或数组都兼容，不足的张数由随机兜底。
     */
    async pickDisposables(user, target, n, opts) {
      opts = opts || {};
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      const name = opts.name || '寒冰剑';
      let ids = null;
      const useHandPick = !!opts.useHandPick && SGS.isDecider(target) &&
        this.ui && typeof this.ui.waitPick === 'function';
      // ★ AI 自定义选牌钩子（opts.pickEntry(target) → entry）：
      //   供【筹策】黑色分支用「判定区优先 / 价值最低」等专属口径，
      //   在通用 UI 自动路径之前生效；钩子选不出有效牌时回退原路径。
      if (opts.pickEntry && !SGS.isDecider(user)) {
        try {
          const entry = opts.pickEntry(target);
          const valid = entry && entry.id &&
            SGS.Zones.list(target).some((e) => e.id === entry.id);
          if (valid) {
            const taken = SGS.Zones.take(target, entry.id);
            if (taken) return [taken];
          }
        } catch (e) { /* 钩子异常 → 回退默认路径 */ }
      }
      if (this.ui && typeof this.ui.waitTrickCard === 'function' && !useHandPick) {
        ids = await this.ui.waitTrickCard(this, user, target,
          { name: name, type: opts.type || 'hanbing' },
          {
            // ★ includeDelayed：技能写明「区域里的一张牌」时，判定区的牌也能选
            //   （【利驭】）；寒冰剑 / 麒麟弓这类不含判定区的保持原样。
            excludeDelayed: !opts.includeDelayed, need: n,
            horseOnly: !!opts.horseOnly,
            hint: opts.hint || ('【' + name + '】请一次点选 ' + n +
              (opts.includeDelayed ? ' 张牌（手牌 / 装备 / 判定区）' : ' 张手牌或装备牌') +
              '（点击顺序 = 弃牌顺序）。')
          });
      } else if (useHandPick) {
        ids = await this.ui.waitPick(target, this, {
          need: n,
          allowEquip: true,
          confirmLabel: opts.confirmLabel || '确认弃置',
          cancelLabel: opts.cancelLabel || '不发动',
          hint: opts.hint || ('【' + name + '】从手牌区点牌，也可点左侧装备区选装备，选满 ' +
            n + ' 张后确认。')
        });
      }
      if (!Array.isArray(ids)) ids = ids ? [ids] : [];
      // ★ 候选池必须先按规则收窄（【麒麟弓】只要坐骑），不能相信 UI / AI
      //   返回的 id：返回了手牌等非坐骑牌时直接忽略，绝不能误弃。
      const poolOf = () => {
        let pool = opts.includeDelayed
          ? SGS.Zones.list(target) : SGS.Zones.disposable(target);
        // ★ 拆 / 顺 / 利驭的 AI 口径：队友只拿判定区（帮他解控），敌人只拿
        //   手牌 / 装备区（不替他拆判定区的负面牌）。真人照样三个区域都能选。
        if (opts.steal && !SGS.isDecider(user) &&
            SGS.Zones && typeof SGS.Zones.stealPool === 'function') {
          // ★ 军争：AI 按自己对目标阵营的推断（不透视暗置身份）
          const ally = SGS.aiAlly ? SGS.aiAlly(this, user, target)
            : !!(this.teamMode && typeof this.isTeammate === 'function' &&
              this.isTeammate(user, target));
          // ★ AI 走 ai.stealPool：队友判定区的【闪电】按局势评估要不要拆
          pool = (this.ai && typeof this.ai.stealPool === 'function')
            ? this.ai.stealPool(this, user, target)
            : SGS.Zones.stealPool(target, ally);
        }
        if (opts.horseOnly) {
          pool = pool.filter((e) => e.zone === 'equip' &&
            (e.zoneKey === 'horsePlus' || e.zoneKey === 'horseMinus'));
        }
        // ★【利驭】：吕布有队友时优先拿非装备牌 —— 拿装备会换来「被拿牌的一方
        //   指定吕布那边的人挨【决斗】」。与 ui.trickZoneFilter 共用同一口径。
        if (opts.type === 'liyu' && !SGS.isDecider(user) && this.ai &&
            typeof this.ai.liyuPreferPool === 'function') {
          pool = this.ai.liyuPreferPool(this, user, pool);
        }
        return pool;
      };
      const entries = [];
      for (const id of ids) {
        if (entries.length >= n) break;
        if (entries.some((e) => e.id === id)) continue;
        if (!poolOf().some((e) => e.id === id)) continue;
        const taken = SGS.Zones.take(target, id);
        if (taken) entries.push(taken);
      }
      while (entries.length < n) {
        const pool = poolOf();
        if (!pool.length) break;
        const taken = SGS.Zones.take(target, pool[Math.floor(Math.random() * pool.length)].id);
        if (!taken) break;
        entries.push(taken);
      }
      // ★ 从别人手里拿走牌可能让他的手牌数变为 1（【和衷】）：先结算完再返回
      await this.waitHandBelowXSettled();
      return entries;
    }

    /**
     * ★「获得某角色区域里的一张牌」（【反馈】等技能共用）。
     * 选牌面板由 pickDisposables 弹出（手牌 / 装备区；includeDelayed 时才含
     * 判定区），选中的牌飞向获得者手牌区并加入 hand；装备区的牌照常结算
     * 「失去装备」。
     * @returns {Promise<?object>} 被获得的 SGS.Zones 条目（取消时为 null）
     */
    /**
     * ★【弼昏】把「被取消的这张牌」交给唯一目标（进目标手牌）。
     *   与 gainCardFrom 的区别：牌不是从目标区域里挑，而是**使用者刚打出的
     *   那张**（此刻还在手上 / 装备区），直接飞给目标；装备区素材同样结算
     *   「失去装备」（【枭姬】/【白银狮子】）。
     */
    async giveUsedCardTo(from, card, target) {
      if (!from || !card || !target) return;
      const entry = (SGS.Zones && typeof SGS.Zones.find === 'function')
        ? SGS.Zones.find(from, card.id) : null;
      await this.presentCard(card, from, {
        from: 'hero',
        dest: target.isHuman ? 'hand' : 'ai-hero',
        toPlayer: target,
        // 目标自己获得 → 自己看正面；其他角色按「获得手牌」默认牌背
        faceDown: !target.isHuman,
        onArrive: () => {
          from.removeCard(card.id);
          if (entry && entry.zone === 'equip' && SGS.Equipment) {
            SGS.Equipment.unmount(from, card.id);
          }
          target.hand.push(card);
          this.ui.render(this);
        }
      });
      if (entry && entry.zone === 'equip' && typeof this.onEquipmentLost === 'function') {
        await this.onEquipmentLost(from, card);
      }
      if (SGS.log) {
        SGS.log(from.name + ' 发动【弼昏】：手牌数（' + (from.hand || []).length +
          '）超过手牌上限，取消【' + card.name + '】，此牌交给 ' + target.name + '。', 'sys');
      }
      if (typeof this.noteHandGained === 'function') this.noteHandGained(target);
      // ★ 交出方手牌离手 / 获得方手牌涨到 1：先把【和衷】结算完再返回
      await this.waitHandBelowXSettled();
      this.ui.render(this);
    }

    async gainCardFrom(user, target, opts) {
      opts = opts || {};
      if (!user || !target) return null;
      const pool = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
        ? SGS.Zones.disposable(target) : [];
      if (!pool.length) {
        if (SGS.log) SGS.log(target.name + ' 没有可获得的牌。', 'warn');
        return null;
      }
      const entries = await this.pickDisposables(user, target, 1, {
        name: opts.name || '获得牌', type: opts.type || 'gain',
        includeDelayed: !!opts.includeDelayed,
        // ★ 透传 AI 选牌钩子（鬼金羊【影渡】：敌人拿最值钱的明面装备 / 断其最后手牌，
        //   队友拿代价最小的一张）；缺省 = 旧行为，不影响其它调用方
        pickEntry: opts.pickEntry,
        hint: opts.hint || ('【' + (opts.name || '获得牌') + '】：请选择要获得的 ' +
          target.name + ' 的一张牌。')
      });
      const entry = entries && entries[0];
      if (!entry) return null;
      await this.presentCard(entry.card, target, {
        from: 'hero',
        dest: user.isHuman ? 'hand' : 'ai-hero',
        toPlayer: user,
        faceDown: user.isHuman ? false : !entry.faceUp,
        onArrive: () => {
          user.hand.push(entry.card);
          this.ui.render(this);
        }
      });
      if (SGS.log) {
        SGS.log(user.name + ' 获得 ' + target.name + ' 的【' +
          SGS.Zones.zoneText(entry) + '·' + entry.card.name + '】，加入手牌。', 'sys');
      }
      if (entry.zone === 'equip' && typeof this.onEquipmentLost === 'function') {
        await this.onEquipmentLost(target, entry.card);
      }
      this.ui.render(this);
      return entry;
    }

    /**
     * ★ 把 from 的一张装备牌**置入** target 的装备区（【结姻】）。
     * 素材来源有两处：
     *   · from 手里的装备牌（牌不在 target 手里，所以飞牌起点是 from）；
     *   · ★ from **自己装备区里**的装备牌 —— 置入目标装备区即「失去装备」，
     *     落地后照常走 onEquipmentLost()（【枭姬】摸两张 / 【白银狮子】回血）。
     * 与 useEquip() 的区别：牌不在 target 手里，落地后才从 from 原区域移除、
     * 装到 target 的槽位。同槽旧装备照常飞入展示区 → 弃牌堆，并结算「失去装备」。
     */
    async giveEquipTo(from, target, card) {
      if (!from || !target || !card || !SGS.Equipment) return false;
      const slot = SGS.Equipment.slotOf(card);
      if (!slot) return false;
      // 先判断来源区域（移除之后 Zones 就查不到了）
      const srcEntry = (SGS.Zones && typeof SGS.Zones.find === 'function')
        ? SGS.Zones.find(from, card.id) : null;
      if (!srcEntry) return false;                 // 牌不在自己区域里 → 非法
      const fromEquip = srcEntry.zone === 'equip';
      const old = (target.equips && target.equips[slot]) || null;
      await this.presentCard(card, from, {
        dest: 'equip', slot: slot, toPlayer: target,
        onArrive: () => {
          from.removeCard(card.id);
          target.equip(card);
          this.ui.render(this);
        }
      });
      // 假界面 / 无 onArrive 回调时兜底：牌还在原区域就补一次
      const stillThere = (from.hand || []).some((c) => c.id === card.id) ||
        (SGS.Equipment.allCards(from) || []).some((c) => c.id === card.id);
      if (stillThere) {
        from.removeCard(card.id);
        target.equip(card);
      }
      // ★ 装备离手让手牌数变为 1 时先结算【和衷】
      await this.waitHandBelowXSettled();
      if (old && old.id !== card.id) {
        await this.presentCard(old, target, {
          from: 'equip', slot: slot, dest: 'showcase', note: '替换弃置'
        });
        this.deck.discard(old);
      }
      if (SGS.log) {
        SGS.log(from.name + ' 将' + (fromEquip ? '装备区里的' : '手牌中的') +
          '【' + card.name + '】置入 ' + target.name + ' 的装备区' +
          (old ? '，替换下的【' + old.name + '】进入弃牌堆' : '') + '。',
          'equip');
      }
      this.ui.render(this);
      await SGS.sleep(200);
      if (old && old.id !== card.id) await this.onEquipmentLost(target, old);
      // ★ 素材来自自己装备区 = 自己失去装备区里的一张牌（【枭姬】/【白银狮子】）
      if (fromEquip && typeof this.onEquipmentLost === 'function') {
        await this.onEquipmentLost(from, card);
      }
      return true;
    }

    /**
     * ★ 找一条「把这张牌当【杀】使用/打出」的明确转化规则。
     *   只认 conversions 里 to==='sha' 的条目（龙魂 ♦→火杀、龙胆 闪→杀），
     *   刻意不认渐营那种 to==='basic' 的「六选一」，因为它需要另一套选牌 UI，
     *   且与青龙追加杀界面右下技能按钮的过滤口径（conversionsFor respond/sha）
     *   完全一致，不会出现「规则说能用但界面没按钮」或反之。
     *   返回的 conv.asType（如 'huosha'）交给 useSha 决定伤害属性。
     */
    shaConversionFor(player, card) {
      const sk = player && player.skill;
      if (!sk || !sk.conversions || !card) return null;
      return sk.conversions.find((c) =>
        c.to === 'sha' &&
        // ★ adjacentOnly（【罡拳】火杀）固定以相邻角色为目标，不能作为
        //   青龙偃月刀「对相同目标再使用一张【杀】」的追加杀。
        !c.adjacentOnly &&
        (c.scenes || ['play']).some((sc) => sc === 'play' || sc === 'respond') &&
        SGS.Cards.matchesFrom(card, c.from) &&
        typeof player.canUseAsType === 'function' &&
        player.canUseAsType(card, 'sha')) || null;
    }

    /**
     * ★ 找一条「把这张牌当任意基本牌」的渐营类转化规则。
     *   渐营 from='any'，所以手里任何一张牌都能当素材；必须同时满足
     *   「出牌阶段」「本阶段限一次还没用过」。青龙偃月刀的发动时机在
     *   出牌阶段，满足渐营「出牌阶段限一次」的条件，故也纳入候选。
     */
    basicConversionFor(player, card) {
      const sk = player && player.skill;
      if (!sk || !sk.conversions || !card || player.jianyingUsed) return null;
      return sk.conversions.find((c) =>
        c.to === 'basic' &&
        (c.scenes || ['play']).indexOf('play') >= 0 &&
        SGS.Cards.matchesFrom(card, c.from) &&
        typeof player.canUseAsType === 'function' &&
        player.canUseAsType(card, 'basic')) || null;
    }

    /**
     * ★【青龙偃月刀】：这次【杀】被【闪】抵消后，询问是否继续对同一目标
     *   使用一张【杀】。玩家从手牌区点选（天然能当【杀】的牌直接可选），
     *   AI 自动选一张。追加的杀由技能额外提供，不占本回合常规出杀次数。
     *   每追一杀都会消耗一张手牌，所以不存在无限循环。
     *
     * ★ 支持技能转化的【杀】：神赵云【龙魂】♦ 当火【杀】、赵云【龙胆】
     *   【闪】当【杀】等。旧版 candidates 只认 canUseAsSha()，手里只剩 ♦ 时
     *   连「发动青龙偃月刀」的询问都不弹，选牌界面又是 noSkillPlaceholder，
     *   右下完全没有【龙魂】按钮 —— 这正是玩家反馈的 bug。
     *   现在选牌界面带 skillNeed='sha' 的技能按钮，点进去走统一的
     *   openSkill → confirmSkill，回传 conversion；useSha 按 conv.asType
     *   结算火焰伤害，牌语音也跟着播【火杀】。
     */
    async qinglongFollow(attacker, target, displayName, friendly) {
      if (this.over || !SGS.Equipment || !SGS.Equipment.hasQinglong(attacker)) return false;
      // 目标可能已死 / 距离变化，仍需按与正常出杀一致的规则校验
      if (!this.listTargets(attacker, { type: 'sha' }, 'sha').includes(target)) return false;
      // ★「牌」= 手牌 + 装备区：渐营 / 龙魂这类写「牌」的转化，
      //   素材可以只剩装备区一张，也要能进入青龙追加杀的询问。
      const pool = this.conversionCardPool(attacker);
      const candidates = pool.filter((c) =>
        attacker.canUseAsSha(c) ||
        !!this.shaConversionFor(attacker, c) ||
        !!this.basicConversionFor(attacker, c));
      if (!candidates.length) return false;

      const yes = await this.askOptional(attacker, {
        name: '青龙偃月刀',
        desc: '【青龙偃月刀】：这张【' + displayName +
          '】被【闪】抵消，是否继续使用一张【杀】攻击 ' + target.name + '？',
        yes: '发动【青龙偃月刀】', no: '不发动',
        context: 'qinglong', target: target, friendly: !!friendly
      });
      if (!yes || this.over) return false;

      let follow = candidates[0];
      let conv = this.shaConversionFor(attacker, follow) ||
        this.basicConversionFor(attacker, follow);
      if (SGS.isDecider(attacker) && this.ui && typeof this.ui.waitPick === 'function') {
        const canConvert = pool.some(
          (c) => !attacker.canUseAsSha(c) &&
            (!!this.shaConversionFor(attacker, c) ||
             !!this.basicConversionFor(attacker, c)));
        // ★ 右下会把该角色的全部技能都列出来；这里点出此刻真正能发动的几个
        const activeNames = [];
        const add = (n) => { if (n && activeNames.indexOf(n) < 0) activeNames.push(n); };
        pool.forEach((c) => {
          const cv = this.shaConversionFor(attacker, c) ||
            this.basicConversionFor(attacker, c);
          if (cv && !attacker.canUseAsSha(c)) add(cv.skill || SGS.skillNameFor(attacker, 'play'));
        });
        const hint = '【青龙偃月刀】：请从手牌区点选一张【杀】继续使用' +
          (canConvert && activeNames.length
            ? '，或点右下【' + activeNames.join('】【') + '】用其他牌当【杀】' : '') + '。';
        const pick = await this.ui.waitPick(attacker, this, {
          need: 1,
          // 普通选牌仍只放行「天然可用」的牌；转化牌必须点技能按钮才能选，
          // 与其它场景「主动技必须点按钮」的口径一致。
          filter: (c) => attacker.canUseAsSha(c),
          confirmLabel: '使用【杀】', cancelLabel: '不继续使用',
          hint: hint,
          rejectHint: '这张牌不能当【杀】使用；若要用技能转化，请点右下技能按钮。',
          // ★ 右下技能栏列出全部技能：play 场景（青龙时机在出牌阶段）
          //   + need ['sha','basic'] 放行龙魂 / 龙胆 / 渐营，其余灰色占位。
          //   noShaCount：追加杀不占常规出杀次数，渐营按钮不被次数误置灰。
          skillNeed: ['sha', 'basic'], skillScene: 'play',
          skillNoShaCount: true
        });
        if (!pick) return false;
        // ★ 两张同花色（【龙魂】♦♦）：追加的这张杀照样吃到「伤害 +1」
        if (typeof pick === 'object' && Array.isArray(pick.cards) &&
            pick.cards.length > 1) {
          return await this.usePairConversion(attacker,
            { cards: pick.cards, conversion: pick.conversion, scene: 'play' },
            { chosenTarget: target, noShaCount: true });
        }
        if (typeof pick === 'object' && pick.card) {
          // 技能按钮路径：confirmSkill 回传 {card, viaSkill, conversion, scene}
          // ★ 按 conversion.to 复核：渐营 to='basic' 用 canUseAsType(c,'basic')，
          //   龙魂 / 龙胆 to='sha' 用 canUseAsType(c,'sha')。
          const c = pick.card, cv = pick.conversion;
          const entry = this.conversionCardEntry(attacker, c.id);
          if (!cv || !SGS.Cards.matchesFrom(c, cv.from) ||
              !entry || !attacker.canUseAsType(c, cv.to)) return false;
          follow = entry.card || c;
          conv = cv;
        } else {
          // 普通选牌路径：回传牌 id（字符串），保持旧调用契约
          follow = attacker.hand.find((x) => x.id === pick && attacker.canUseAsSha(x));
          if (!follow) return false;
          conv = this.shaConversionFor(attacker, follow);
        }
      }
      if (SGS.log) {
        SGS.log(attacker.name + ' 发动【青龙偃月刀】，对 ' + target.name +
          ' 继续使用一张【' + follow.name + '】。', 'sha');
      }
      // ★【渐营】：出牌阶段限一次把一张牌当任意基本牌使用。青龙偃月刀
      //   要求「继续使用一张【杀】」，所以六选一只列三种杀（杀 / 火杀 /
      //   雷杀）；选完后完整走渐营：限一次、花色视为上一张牌的花色、
      //   触发渐营摸牌判定、实体牌进弃牌堆，再对同一目标追加这张杀。
      if (conv && conv.to === 'basic') {
        const shaTypes = SGS.Cards.BASIC_TYPES.filter((t) => SGS.Cards.isSha(t));
        const choice = await this.askChoice(attacker, {
          desc: '【青龙偃月刀】需要继续使用一张【杀】；【渐营】把这张牌当哪张基本牌使用？',
          cancelLabel: '取消',
          choices: shaTypes.map((t) => ({
            label: '当【' + SGS.Cards.nameOf(t) + '】使用', value: t
          }))
        });
        if (!choice || shaTypes.indexOf(choice) < 0) return false;
        return await this.useConvertedBasic(attacker, follow, choice, {
          chosenTarget: target, noShaCount: true,
          shaOpts: { noShaCount: true, friendly: !!friendly }
        });
      }
      // ★ conv.asType：龙魂 ♦→'huosha'，让追加的杀带火焰伤害、破藤甲。
      //   龙胆没有 asType → null，按普通【杀】结算，行为不变。
      const convertTo = conv ? (conv.asType || null) : null;
      return await this.useSha(attacker, follow, !SGS.Cards.isSha(follow.type), target,
        { noShaCount: true, convertTo: convertTo, friendly: !!friendly });
    }

    /**
     * 使用【杀】家族（普通杀 / 火杀 / 雷杀，或龙胆 / 丈八蛇矛转化出的杀）：
     * 先选目标 → 黄线动画 → 目标需打出【闪】。
     * 目标由 selectTarget 显式选择（1v1 也要点）；取消时返回 false、牌不消耗。
     * 伤害属性由 SGS.Cards.damageTypeOf(card) 决定，交给 damage() 结算。
     *
     * opts：
     *   consumed      true = 实体牌已由调用方处理（丈八蛇矛的两张手牌），
     *                 不再 here 飞牌 / 移手 / 弃置
     *   equipConvert  true = 丈八蛇矛转化，日志写「将两张手牌当【杀】」
     *
     * ★【青釭剑】：armorNegated 贯穿整次杀结算 —— 防具挡杀判定、
     *   八卦阵判定闪、藤甲火焰加伤、白银狮子减伤全部跳过。
     * @returns {Promise<boolean>} 是否成功使用
     */
    async useSha(attacker, card, viaSkill, chosenTarget, opts) {
      if (this.aborted) return false;   // 旧局已中止：这张杀不再结算
      opts = opts || {};
      // AI 由 ai.js 直接调用、未传标记时，按牌面推断它是在发动转化技能。
      // 火杀 / 雷杀本来就是杀，不算「转化」。
      if (viaSkill === undefined) viaSkill = !SGS.Cards.isSha(card.type);
      const converted = viaSkill && !SGS.Cards.isSha(card.type);
      const equipConvert = !!opts.equipConvert;
      // ★【龙魂】♦ 当火【杀】：转化后真正当作的牌型。只影响伤害属性 /
      //   显示名 / 防具判定，牌堆里仍然是原来那张 ♦ 牌（removeCard + discard
      //   都吃原 card），不会把弃牌堆里的【闪】悄悄改写成【火杀】。
      const convertTo = opts.convertTo || null;
      const convertedName = convertTo ? SGS.Cards.nameOf(convertTo) : '杀';
      const armorNegated = SGS.Equipment ? SGS.Equipment.ignoresArmor(attacker) : false;
      // ★【借刀杀人】被迫对**队友**出杀（AI 优化）：friendly 贯穿整次杀结算 ——
      //   跳过会伤到 / 干扰队友的可选效果（破军 / 青龙偃月刀 / 贯石斧 / 麒麟弓 /
      //   雌雄双股剑 / 朱雀羽扇 / 寒冰剑 / 玉清增伤…）。真人侧仍照常自己选。
      const friendly = !!opts.friendly;
      // ★【魔吕布·罡拳】：装备当火【杀】时以「相邻角色」为目标
      //   （存活角色左右邻座，不看坐骑 / 武器攻击范围；相邻的两名角色
      //   全部成为这张【杀】的目标，不再二选一）。
      const adjacentOnly = !!opts.adjacentOnly;

      // ★ 龙胆把【闪】当【杀】时，目标规则必须按【杀】算：
      //   物理牌面是【闪】(self)，若不指定 asType，listTargets 会把使用者自己
      //   当成唯一「合法目标」，导致对手卡不高亮、点击后提示「不是闪的合法目标」。
      //   构造一张只用于展示 / 选目标的「当作牌」，牌堆状态仍用原 card 结算。
      const asCard = converted
        ? Object.assign({}, card, {
          type: convertTo || 'sha', name: convertedName
        })
        : card;
      const targets = adjacentOnly
        ? (typeof SGS.adjacentPlayers === 'function'
            ? SGS.adjacentPlayers(this, attacker) : [])
          .filter((t) => t && !t.dead &&
            !(typeof t.hook === 'function' &&
              t.hook('cannotBeTarget', this, attacker, asCard, 'sha')))
        : this.listTargets(attacker, card, 'sha');
      // ★【方天画戟】：这张【杀】是手中最后一张牌时，可额外选至多两个目标。
      //   后续目标在牌飞入展示区后依次复用同一次杀结算，不再弃牌、不再计次数。
      //   （【罡拳】限定相邻目标，不触发方天多目标。）
      const fangtianReady = !adjacentOnly && !opts.consumed && !opts.noShaCount &&
        SGS.Equipment && SGS.Equipment.hasFangtian(attacker) &&
        attacker.hand.length === 1 && attacker.hand[0].id === card.id &&
        targets.length > 1;
      let extraTargets = [];
      let target;
      // ★【罡拳】相邻角色全部成为目标（自动指定，不再弹二选一）：
      //   普通使用 → 相邻的两名存活角色都是目标（只有一名时就是该名）；
      //   借刀 / 追加结算等外部指定目标（opts.consumed + chosenTarget）→
      //   只结算指定的那名角色，不额外牵连另一侧相邻角色。
      if (adjacentOnly && chosenTarget && targets.indexOf(chosenTarget) < 0) {
        if (SGS.log) SGS.log('【罡拳】：只能指定相邻角色为目标。', 'warn');
        return false;
      }
      if (adjacentOnly) {
        if (chosenTarget && opts.consumed) {
          target = chosenTarget;
        } else {
          target = targets[0] || null;
          extraTargets = targets.slice(1);
        }
      } else if (!chosenTarget && fangtianReady) {
        let picks = null;
        if (SGS.isDecider(attacker)) {
          if (this.ui && typeof this.ui.waitChainTargets === 'function') {
            picks = await this.ui.waitChainTargets(attacker, asCard, targets, this, 1, 3,
              '【方天画戟】这是你最后一张手牌，此【杀】可指定 1~3 名目标。点选后按【确认】。');
          }
        } else {
          // ★【方天画戟】只是「能多打两个」，绝不能因为能多选就把队友连进去。
          //   主目标仍按正常逻辑挑（2v2 里只会挑敌人），额外目标也只补敌人。
          const main = await this.selectTarget(attacker, asCard, targets);
          if (!main) return false;
          const pool = targets.filter((p) => p !== main &&
            (this.bihunAiRestrict(attacker)
              ? this.bihunNonFoe(attacker, p)
              : !(this.teamMode && ((this.ai && typeof this.ai.isEnemy === 'function')
              ? !this.ai.isEnemy(attacker, p) : this.isTeammate(attacker, p)))));
          picks = [main].concat(pool.slice(0, 2));   // AI 尽量连上所有敌人
        }
        if (!picks || !picks.length) return false;
        target = picks[0];
        extraTargets = picks.slice(1);
      } else {
        target = chosenTarget || await this.selectTarget(attacker, asCard, targets);
        if (!target) return false; // 玩家取消选择目标，回到出牌阶段
      }
      if (!target) return false; // 没有合法目标（如相邻角色全部不可选）
      // ★【罡拳】限定相邻目标：借刀等外部指定的目标也必须仍是相邻角色
      if (adjacentOnly && targets.indexOf(target) < 0) {
        if (SGS.log) SGS.log('【罡拳】：只能指定相邻角色为目标。', 'warn');
        return false;
      }
      // 相邻多目标：从使用者向每个目标各拉一条黄线（跳出 selectTarget 的自动指定）
      if (adjacentOnly && !opts.consumed) {
        const all = [target].concat(extraTargets || []);
        if (this.ui && typeof this.ui.showTargetLines === 'function') {
          this.ui.showTargetLines(attacker, all);
        } else if (this.ui && typeof this.ui.showTargetLine === 'function') {
          all.forEach((t) => { if (t && t !== attacker) this.ui.showTargetLine(attacker, t); });
        }
        await SGS.sleep(attacker && attacker.isHuman ? 300 : 100);
      }

      // 先让牌从来源平滑飞入展示区（此时它仍在手牌 DOM 里，起点最准）
      // ★ opts.realCard：渐营等「当作牌」只用于规则判定，飞牌 / 离手 /
      //   进弃牌堆都用原来的实体牌，弃牌堆不会被改写成别的基本牌。
      const real = opts.realCard || card;
      // ★ 这张【杀】对应的全部实体牌（伤害来源牌）：丈八蛇矛 / 龙魂是两张，
      //   普通杀 / 渐营是一张，锦织的虚拟牌是零张。由 damage 传给【奸雄】。
      const sourceCards = Array.isArray(opts.sourceCards)
        ? opts.sourceCards.filter((c) => c && !c.virtual)
        : ((real && !real.virtual) ? [real] : []);
      // ★ opts.supplier（【激将】主公技）：这张【杀】的实体牌来自**另一名
      //   角色**的响应（如蜀势力角色替刘备打出【杀】）。规则上视为由
      //   attacker（主公）使用，但飞牌 / 离手 / 弃置必须作用在实体牌持有者身上。
      const supplier = opts.supplier || null;
      const cardOwner = supplier || attacker;
      // ★【弼昏】（张华，锁定技）：手牌数 > 手牌上限时，使用牌指定其他角色
      //   为目标会被**取消** —— 只有一个目标时这张牌交给该目标；
      //   多个目标（方天画戟）则整张牌取消、置入弃牌堆。
      //   方天画戟的追加结算（opts.consumed）不重复触发。（借来的牌不走）
      if (!opts.consumed && !supplier) {
        const only = [target].concat(extraTargets || [])
          .filter((t) => t && t !== attacker);
        if (only.length >= 1 && typeof attacker.hook === 'function' &&
            attacker.hook('interceptUse', this, card, only)) {
          if (only.length === 1) {
            await this.giveUsedCardTo(attacker, real, only[0]);
          } else {
            await this.discardConsumed(attacker, real);
            if (SGS.log) {
              SGS.log(attacker.name + ' 的【' + real.name +
                '】被【弼昏】取消，置入弃牌堆。', 'sys');
            }
          }
          return true;      // 这张牌已被取消，操作本身处理完毕
        }
      }
      if (!opts.consumed) {
        // ★ 军争行为线索：对哪些角色出了【杀】（AI 据此推断隐藏身份；
        //   借刀杀人的强制出杀 / 方天追加结算均为 consumed，不重复记）
        [target].concat(extraTargets || []).forEach((tt) => {
          if (tt && tt !== attacker) this.noteIdentityTell(attacker, tt, 'attack', 1);
        });
        await this.presentCard(real, cardOwner, {
          asName: converted ? convertedName : null,
          // 借来的牌从持有者（响应者）处起飞：人类从手牌区、AI 从角色框
          from: supplier ? (cardOwner.isHuman ? undefined : 'hero') : undefined
        });
        await this.discardConsumed(cardOwner, real);
      }
      // ★ 方天画戟的额外目标会复用本次杀（consumed/noShaCount），
      //   不能再写一次出牌记录，否则【渐营】会误判成「又用了一张牌」。
      if (!opts.consumed) {
        await this.noteUsedCard(attacker, real, {
          suit: opts.suit,
          asType: opts.asType || (SGS.Cards.isSha(card.type) ? card.type : 'sha'),
          // ★【点盏】（荀采）：需要知道「此牌唯一目标」
          targets: target ? [target] : []
        });
        // ★「使用结算前」：牌已离手、尚未进入防具 / 询问【闪】 / 伤害结算
        await this.beforeUseCardSettle(attacker, real, {
          suit: opts.suit,
          asType: opts.asType || (SGS.Cards.isSha(card.type) ? card.type : 'sha'),
          targets: [target].concat(extraTargets || []),
          cards: sourceCards.length ? sourceCards.slice() : [real],
          skillName: opts.skillName || null
        });
        // ★【咆哮】是纯 shaLimit 钩子、没有「发动【X】」日志，日志兜底识别不到。
        //   张飞每次使用【杀】都算发动这个锁定技，这里显式播一次技能大字。
        //   只认「角色技能」提供的无限杀（hook('shaLimit', 1) === Infinity），
        //   【诸葛连弩】是装备层、不进 hook，不会被误播；方天额外目标已由
        //   !opts.consumed 排除。技能横幅自带 700ms 去重，AI 连出杀不会刷屏。
        if (attacker.skill && attacker.skill.name && attacker.hook &&
            attacker.hook('shaLimit', 1) === Infinity) {
          this.announceSkill(attacker, attacker.skill.name);
        }
        // ★【涯角】：回合外使用【杀】（借刀杀人等）同样触发；
        //   借刀那条路径的杀由 tricks.js 先消耗再以 consumed:true 进来，
        //   会在那边单独通知，这里不会被重复调用。
        if (supplier) {
          // 响应者「替你使用【杀】」：通知其回合外出杀（涯角 / 主公技摸牌）
          await this.noteCardPlayed(supplier, real, 'use',
            SGS.Cards.isSha(card.type) ? card.type : 'sha');
        } else {
          await this.noteCardPlayed(attacker, real, 'use');
        }
      }
      if (!opts.noShaCount) attacker.shaUsed++;

      // ★【雌雄双股剑】：指定异性角色为目标后，目标在「弃一张手牌 / 令你摸一张」间选择
      if (SGS.Equipment && SGS.Equipment.hasCixiong(attacker) &&
          target.gender && attacker.gender && target.gender !== attacker.gender) {
        const yes = await this.askOptional(attacker, {
          name: '雌雄双股剑',
          desc: '【雌雄双股剑】：是否令 ' + target.name + ' 选择弃置一张手牌，或令你摸一张牌？',
          yes: '发动【雌雄双股剑】', no: '不发动',
          context: 'cixiong', target: target, friendly: friendly
        });
        if (yes) await this.cixiongEffect(attacker, target);
      }

      // ★【酒】加成：只作用于「本回合下一张【杀】」，不论命中与否都立即消耗。
      //   濒死用酒自救不经过这里，因此不会被误当作伤害加成。
      // ★ opts.damageBonus：【龙魂】两张红色牌转化出的【杀】伤害 +1（一次性，
      //   与【酒】可叠加）。
      const jiuBonus = attacker.jiuBuff ? 1 : 0;
      const dmg = 1 + jiuBonus + (opts.damageBonus || 0);
      attacker.jiuBuff = false;
      const baseType = convertTo
        ? SGS.Cards.damageTypeOf({ type: convertTo })
        : SGS.Cards.damageTypeOf(card);
      let dmgType = baseType;
      let displayName = convertTo ? convertedName : card.name;

      // ★【朱雀羽扇】：使用普通【杀】时可改为火【杀】（「可以」类，先询问）。
      //   只改伤害属性与显示名，牌本身仍是原来那张普通杀；转化后【藤甲】
      //   不再把它当「普通【杀】」挡下，火焰伤害还会触发藤甲 +1。
      if (!converted && !equipConvert && card.type === 'sha' &&
          SGS.Equipment && SGS.Equipment.weaponFlag(attacker, 'zhuque')) {
        const yes = await this.askOptional(attacker, {
          name: '朱雀羽扇',
          desc: '【朱雀羽扇】：是否将这张普通【杀】改为火【杀】？',
          yes: '改为火【杀】', no: '保持普通【杀】',
          context: 'zhuque', friendly: friendly
        });
        if (yes) {
          dmgType = 'fire';
          displayName = '火杀';
          if (SGS.log) {
            SGS.log(attacker.name + ' 发动【朱雀羽扇】，将普通【杀】改为火【杀】。', 'sha');
          }
        }
      }
      const dmgName = dmgType === 'fire' ? '火焰' : dmgType === 'thunder' ? '雷电' : '普通';
      // 防具判定要用「转化后」的属性（朱雀羽扇改火杀、【龙魂】♦ 当火杀后
      // 藤甲都挡不住）。★ 比较基准必须是**原牌**的属性，不能是上面已被
      // convertTo 改写过的 baseType，否则 ♦ 当火杀会被误当成普通杀挡下。
      const nativeType = SGS.Cards.damageTypeOf(card);
      const effCard = dmgType !== nativeType
        ? Object.assign({}, card, { damageType: dmgType }) : card;

      // ★ 使用【杀】的牌语音：目标已经确定（取消选目标不会走到这里）。
      //   converted（龙胆把【闪】当杀）按「当作的牌」播【杀】；
      //   龙魂 ♦ 当火杀按 convertTo 播【火杀】；丈八 equipConvert 也在这里播。
      //   方天画戟的额外目标复用同一次杀（consumed:true）不重复播。
      if (!opts.consumed || opts.equipConvert) {
        this.playCardVoice(attacker, card,
          converted ? (convertTo || 'sha') : (card.type || 'sha'));
      }
      const actionText = supplier
        ? attacker.name + ' 发动【' + (opts.skillName || '激将') + '】，' +
          supplier.name + ' 打出一张【' + (converted ? convertedName : card.name) +
          '】，视为由 ' + attacker.name + ' 对 ' + target.name + ' 使用【' +
          displayName + '】'
        : equipConvert
        ? attacker.name + ' 发动【丈八蛇矛】，将两张手牌当【杀】对 ' + target.name + ' 使用'
        : converted
          ? attacker.name + ' 发动【' + (opts.skillName || SGS.skillNameFor(attacker, 'play')) +
            '】，将【' + card.name + '】当【' + convertedName + '】对 ' + target.name + ' 使用'
          : attacker.name + ' 对 ' + target.name + ' 使用【' + displayName + '】';
      const bonusText = [
        jiuBonus ? '【酒】效果，伤害 +1' : '',
        (opts.damageBonus || 0)
          ? '【' + (opts.skillName || SGS.skillNameFor(attacker, 'play') || '技能') +
            '】伤害 +' + opts.damageBonus
          : ''
      ].filter(Boolean).join('，');
      if (SGS.log) SGS.log(actionText + (bonusText ? '（' + bonusText + '）' : '') +
        (dmgType === 'normal' ? '' : '（' + dmgName + '伤害）') +
        (armorNegated ? '（【青釭剑】无视防具）' : '') + '。', 'sha');
      this.ui.render(this);
      await SGS.sleep(240);

      // ★【流离】（大乔）：成为【杀】的目标时，可弃置一张牌，把这张【杀】
      //   **转移给另一个目标**（不是「转移伤害」）—— 转移之后新目标照常
      //   进入防具判定 / 询问【闪】，只不过原本的「目标不能闪」（如【诈降】
      //   的红杀，noDodge 按**使用者**判定）依旧对它生效。
      //   时机 = 目标已确定、牌已离手，但还没进入防具判定 / 询问【闪】之前。
      //   转移可以连锁（新目标也有【流离】），最多 3 次防死循环。
      if (!opts.noLiuli && target && typeof target.hook === 'function') {
        let liuliGuard = 0;
        while (liuliGuard++ < 3 && target && !target.dead && !this.over) {
          const moved = await target.hook('liuliRedirect', this, attacker, card,
            displayName);
          if (!moved || moved === target) break;
          target = moved;
          this.ui.render(this);
          await SGS.sleep(220);
        }
      }

      // ★【谜夜】（鬼金羊）：当你成为一张牌的唯一目标时，可以取消之。
      //   时机 = 最终目标确定（含【流离】转移之后）、成为目标后钩子与防具 /
      //   询问【闪】之前；多目标（方天画戟等）不算唯一目标，不询问。
      //   被取消的【杀】仍算使用过：牌已弃、次数已计，末尾照常 settleUsedCard。
      if (target && !target.dead && typeof this.tryCancelSoleTarget === 'function') {
        const totalTargets = opts.totalTargets || (1 + (extraTargets || []).length);
        if (totalTargets === 1) {
          const cancelled = await this.tryCancelSoleTarget(attacker, [target], real, {
            asType: opts.asType || (SGS.Cards.isSha(card.type) ? card.type : 'sha'),
            cardName: displayName, mode: 'other', suit: opts.suit
          });
          if (cancelled) {
            if (this.ui && typeof this.ui.render === 'function') this.ui.render(this);
            await SGS.sleep(120);
            if (!opts.consumed) {
              await this.settleUsedCard(attacker, real, {
                suit: opts.suit,
                asType: opts.asType || (SGS.Cards.isSha(card.type) ? card.type : 'sha'),
                targets: [target]
              });
            }
            return true;
          }
        }
      }

      // ★「成为【杀】的目标后」：目标侧技能（鲁肃【好施】后段）。
      //   时机 = 目标已最终确定（含【流离】转移之后）、防具判定 / 询问【闪】之前；
      //   流离走了就不再是目标，自然不触发。方天画戟的额外目标在各自的
      //   useSha 递归里同样会走到这里。
      if (target && !target.dead && typeof target.hook === 'function') {
        try {
          await target.hook('onBecomeTarget', this, attacker, card, {
            asType: 'sha', cardName: displayName, mode: 'other'
          });
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[onBecomeTarget] 技能异常', e); } catch (e2) { /* 忽略 */ }
          }
        }
        if (this.aborted || this.over) return false;
      }

      // ★【杀】指定目标后（【徐盛·破军】）：目标已确定（含【流离】转移后的
      //   最终目标）、尚未进入防具判定 / 询问【闪】之前。每个目标各触发一次
      //   （方天画戟的额外目标在各自的 useSha 递归里同样会走到这里）。
      if (target && !target.dead && attacker && typeof attacker.hook === 'function') {
        try {
          await attacker.hook('onShaTargeted', this, target, card, {
            displayName: displayName, effCard: effCard,
            sourceCards: sourceCards.slice(), consumed: !!opts.consumed,
            friendly: friendly       // ★ 借刀杀队友：破军等可选效果自动跳过
          });
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[shaTargeted] 技能异常', e); } catch (e2) { /* 忽略 */ }
          }
        }
        if (this.aborted || this.over) return false;
      }

      // ★ 防具锁定技：【仁王盾】挡黑色【杀】；【藤甲】挡「普通【杀】」
      //   （伤害属性 normal，火杀 / 雷杀是属性杀、挡不住）。连【闪】都不用问。
      //   【青釭剑】装备者指定目标后，这个判定整段跳过。
      const armor = (!armorNegated && SGS.Equipment)
        ? SGS.Equipment.blockingArmor(target, effCard) : null;
      if (armor) {
        if (SGS.log) {
          SGS.log('【' + armor.name + '】使 ' + target.name +
            ' 不受这张【' + displayName + '】影响，此【杀】无效。', 'shan');
        }
        this.ui.render(this);
        await SGS.sleep(260);
        // ★「使用后」：这张【杀】完整结算完毕（被防具挡下同样算使用过）
        if (!opts.consumed) {
          await this.settleUsedCard(attacker, real, {
            suit: opts.suit,
            asType: opts.asType || (SGS.Cards.isSha(card.type) ? card.type : 'sha'),
            targets: [target]
          });
        }
        return true;
      }

      // ★【诈降】：红色【杀】「不能被【闪】响应」—— 直接跳过询问【闪】，
      //   连【八卦阵】这类虚拟【闪】也不问；防具挡杀（仁王盾 / 藤甲）仍在
      //   上面照常结算，不受影响。
      const noDodge = !!(attacker.hook &&
        attacker.hook('shaNoDodge', this, target, effCard));
      // ★【无双】：目标需要连续打出 N 张【闪】才算抵消（缺省 1 张）。
      //   逐张询问、逐张结算（每张都独立触发【八卦阵】/【涯角】/牌语音），
      //   中途任一张打不出 → 这张【杀】命中。
      const needShan = noDodge ? 0 : Math.max(1,
        (attacker && typeof attacker.hook === 'function'
          ? attacker.hook('shaShanCount', this, target, effCard) : 1) || 1);
      const shanResponses = [];
      for (let i = 0; i < needShan; i++) {
        const r = await this.askShan(target,
          converted ? convertedName : displayName,
          // ★ 本次伤害点数一并传下去：AI 的「留 ♥ 当桃」判断要知道这一下
          //   是 1 点还是 2 点（2 点直接进濒死两次，不能硬吃）。
          //   ★ 无双（要 2 张【闪】）还有「一张闪都没出 → 伤害 +1」的条款，
          //     这里标出来：这种杀即使基础伤害是 1，硬吃也可能变 2 点。
          { armorNegated, dmg: dmg, wushuang: needShan > 1 });
        // ★ 询问期间被重开：这张杀不再往下结算（日志 / 命中判定全部收手）
        if (this.aborted) return false;
        if (!r) break;
        const shan = r.card;
        // ★ 八卦阵 / 丈八蛇矛判定成功是「虚拟响应」：没有实体牌，不移除手牌、
        //   不弃置，判定牌本身已在 Judge.run() 里进弃牌堆。
        if (!r.virtual && shan) {
          await this.presentCard(shan, target, { asName: r.viaSkill ? '闪' : null });
          await this.discardConsumed(target, shan);
          // ★「使用结算前」：用【闪】抵消【杀】属于「使用【闪】」（不是打出），
          //   回合外同样触发百出等「使用牌」技能。
          //   ★ 目标问题（用户口径 2026-12-28）：【闪】的目标是**即将抵消的
          //   那张【杀】**（一张牌），不是使用者自己 → targets 传空数组，
          //   被抵消的【杀】（real）放进 targetCard。这样【定安】的「非目标
          //   角色」不会把用闪的人排除掉（【点盏】同样不会把用闪的人横置）。
          await this.beforeUseCardSettle(target, shan, {
            suit: shan.suit, asType: 'shan', targets: [], targetCard: real,
            how: 'use'
          });
          // ★【涯角】：回合外使用【闪】也要触发（这张闪已经离手进弃牌堆）
          await this.noteCardPlayed(target, shan, 'play');
        }
        const shanText = r.virtual
          ? (r.virtualText || ('发动【' + (r.sourceName || '技能') + '】视为打出【闪】'))
          : r.viaSkill
            ? '发动【' + SGS.skillNameFor(target, 'respond') + '】将【' + shan.name + '】当【闪】使用'
            : '使用【闪】';
        if (SGS.log) {
          SGS.log(target.name + ' ' + shanText +
            (needShan > 1
              ? '（第 ' + (i + 1) + '/' + needShan + ' 张）' +
                (i + 1 < needShan
                  ? '，还需再使用 ' + (needShan - i - 1) + ' 张【闪】。'
                  : '，抵消了这次【' + displayName + '】。')
              : '，抵消了这次【' + displayName + '】。'), 'shan');
        }
        this.ui.render(this);
        await SGS.sleep(240);
        // ★「使用 / 打出【闪】时」通知（【张角·雷击】）：实体闪 / 虚拟闪
        //   （八卦阵、龙魂…）都算；每打出一张闪各通知一次（【无双】多张分别触发）。
        if (!this.over && target && !target.dead &&
            typeof target.hook === 'function') {
          try {
            await target.hook('onUseOrPlayCard', this, r.card || null,
              { how: 'play', asType: 'shan' });
          } catch (e) { /* 技能异常不影响杀结算 */ }
        }
        if (this.over) return false;
        if (this.aborted) return false;
        // ★「使用后」：用【闪】抵消【杀】属于「使用【闪】」，完整结算后同样
        //   通知（百出 / 蹈节等「使用牌后」技能）；八卦阵等虚拟响应无实体牌。
        //   ★ 目标是那张【杀】（targetCard），没有目标角色 → targets 传空。
        if (!r.virtual && shan) {
          await this.settleUsedCard(target, shan, {
            suit: shan.suit, asType: 'shan', targets: [], targetCard: real
          });
        }
        shanResponses.push(r);
      }
      const res = shanResponses.length
        ? shanResponses[shanResponses.length - 1] : null;
      // 只有「打够了张数」才算被抵消；只出得起一张的【无双】照样命中。
      const dodged = needShan > 0 && shanResponses.length >= needShan;
      // ★【无双】追加条款：「每回合限一次，若其未使用或打出【杀】或【闪】，
      //   此【杀】对其造成的伤害 +1」。目标一张【闪】都没打出过才成立；
      //   加成只在**真的即将造成伤害**时向角色技能索取（被【闪】抵消 /
      //   被【寒冰剑】防止伤害时不会白白消耗掉本回合的那一次）。
      const wushuangBonus = () => {
        if (shanResponses.length || !attacker ||
            typeof attacker.hook !== 'function') return 0;
        return attacker.hook('extraDamageOncePerTurn', this, target, 'sha') || 0;
      };
      // ★ 是否真的造成了伤害（寒冰剑防止 / 被闪抵消都不算），供【利驭】判定
      let dealt = false;
      if (dodged) {
        // ★【咆哮】：「被【闪】抵消后」先累计 +1，再让【青龙偃月刀】追加的那张
        //   【杀】（本回合「下一次使用的杀」）立刻吃到这层加成。
        //   【青龙偃月刀】与【贯石斧】同为武器、互斥，因此「装备着贯石斧」时
        //   一定是「杀仍可能造成伤害」的分支 —— 那时要等 revived 判定后再算，
        //   避免「贯石斧救回来仍算被抵消」这种错判。
        const hasGuanshi = !!(SGS.Equipment && SGS.Equipment.hasGuanshi(attacker));
        if (!hasGuanshi && attacker && typeof attacker.hook === 'function') {
          await attacker.hook('onShaDodged', this, target, res);
        }

        // ★【青龙偃月刀】：询问是否继续用一张【杀】（玩家从手牌区选牌）。
        //   追加的杀不占常规出杀次数，会正常再次索要【闪】并结算伤害。
        await this.qinglongFollow(attacker, target, displayName, friendly);

        // ★【贯石斧】：杀被【闪】抵消后，可弃置两张牌（手牌 / 装备区），
        //   使这次杀仍然造成伤害。弃牌逐张飞入展示区标「贯石斧弃置」。
        let revived = false;
        if (hasGuanshi && SGS.Zones.disposable(attacker).length >= 2) {
          const yes = await this.askOptional(attacker, {
            name: '贯石斧',
            desc: '【贯石斧】：是否弃置两张牌，使这张【' + displayName + '】仍然造成伤害？',
            yes: '发动【贯石斧】', no: '不发动',
            context: 'guanshi', target: target, friendly: friendly
          });
          if (yes) {
            const entries = await this.pickDisposables(attacker, attacker, 2, {
              name: '贯石斧', type: 'guanshi', useHandPick: true,
              confirmLabel: '弃置（2）', cancelLabel: '不发动',
              hint: '【贯石斧】：从手牌区选牌，也可点左侧装备区选装备，选满两张后点【弃置（2）】。'
            });
            if (entries.length >= 2) {
              for (const e of entries) {
                await this.presentCard(e.card, attacker, {
                  from: e.zone === 'equip' ? 'equip' : undefined,
                  slot: e.zoneKey, dest: 'showcase', note: '贯石斧弃置'
                });
                this.deck.discard(e.card);
                await this.noteDiscards(attacker, [e.card]);
                if (e.zone === 'equip' && this.onEquipmentLost) {
                  await this.onEquipmentLost(attacker, e.card);
                }
              }
              revived = true;
              if (SGS.log) {
                SGS.log(attacker.name + ' 发动【贯石斧】，弃置两张牌，' +
                  '这次【' + displayName + '】仍然造成伤害。', 'sha');
              }
              this.ui.render(this);
              await SGS.sleep(220);
            }
          }
        }
        if (revived) {
          await this.damage(target, attacker, dmg + wushuangBonus(),
            dmgType, { armorNegated, sha: true, friendly: friendly,
              card: sourceCards[0] || null, cards: sourceCards.slice() });
          dealt = true;
        } else if (hasGuanshi && attacker && typeof attacker.hook === 'function') {
          // ★【咆哮】：「被其他角色使用【闪】抵消后」累计 +1。
          //   走到这里说明贯石斧没发动 / 牌不够，这次杀确实被抵消了。
          //   没装贯石斧的情形已在上面（青龙之前）累计过，不会重复。
          await attacker.hook('onShaDodged', this, target, res);
        }
      } else {
        // ★【诈降】的红杀根本不允许响应：此时写「没有打出【闪】」会让人
        //   误以为目标是有闪没出，改为说明无法响应。
        // ★【无双】只打出一张【闪】就再也拿不出来：写清「不够张数」。
        if (SGS.log) {
          const shortOf = needShan > 1 && shanResponses.length > 0;
          SGS.log(target.name + (noDodge
            ? ' 无法使用【闪】响应这张【' + displayName + '】。'
            : shortOf
              ? ' 只打出 ' + shanResponses.length + '/' + needShan +
                ' 张【闪】，不足以抵消这次【' + displayName + '】。'
              : ' 没有打出【闪】。'), noDodge ? 'sha' : 'warn');
        }

        // ★【寒冰剑】：这次杀将要造成伤害时，若目标「有牌」（手牌 + 装备区，
        //   **不含判定区**），可防止此伤害，改为依次弃置其两张牌（只有一张
        //   就弃一张）。有两张及以上必须弃满两张。
        let prevented = false;
        if (SGS.Equipment && SGS.Equipment.hasHanbing(attacker) &&
            SGS.Zones.hasDisposable(target)) {
          const avail = SGS.Zones.disposable(target).length;
          const n = Math.min(2, avail);
          // ★ 这次【杀】若不发动寒冰剑、照常命中会掉几点（只读预览，含
          //   酒 / 无双 / 藤甲 / 古锭刀 / 咆哮 / 玉清 / 破军 / 狂魔，白银狮子封顶）。
          //   ≥2 点伤害时 AI 不用「弃两张牌」换掉它（用户口径 2026-12-28）。
          const rawDmg = dmg + wushuangBonus();
          const previewDmg = (typeof this.shaDamagePreview === 'function')
            ? await this.shaDamagePreview(attacker, target, rawDmg, dmgType,
              { armorNegated: armorNegated, sha: true, friendly: friendly })
            : rawDmg;
          const yes = await this.askOptional(attacker, {
            name: '寒冰剑',
            desc: '【寒冰剑】：是否防止此伤害，改为依次弃置 ' + target.name +
              ' 的 ' + n + ' 张牌（不含判定区）？',
            yes: '发动【寒冰剑】', no: '不发动',
            // ★ 把这次的**实际预计伤害**一起交给决策层：只要这次杀能打出
            //   1 点以上（≥2 点）伤害，AI 就不会用「弃两张牌」换掉伤害
            //   （见 AI.askOptional）。dmg 以前只算了 酒 / 无双，漏了
            //   藤甲 / 古锭刀 / 咆哮 / 玉清 / 破军 / 狂魔。
            context: 'hanbing', target: target, dmg: previewDmg,
            jiu: !!jiuBonus, friendly: friendly
          });
          if (yes) {
            prevented = true;
            if (SGS.log) {
              SGS.log(attacker.name + ' 发动【寒冰剑】，防止了对 ' + target.name +
                ' 的伤害，改为弃置其 ' + n + ' 张牌。', 'sys');
            }
            await this.hanbingDiscard(attacker, target, n);
          }
        }
        if (!prevented) {
          // ★【麒麟弓】：杀将要造成伤害时，可弃置目标装备区里的一张坐骑牌
          if (SGS.Equipment && SGS.Equipment.hasQilin(attacker) &&
              SGS.Equipment.horsesOf(target).length) {
            const yes = await this.askOptional(attacker, {
              name: '麒麟弓',
              desc: '【麒麟弓】：是否弃置 ' + target.name + ' 装备区里的一张坐骑牌？',
              yes: '发动【麒麟弓】', no: '不发动',
              context: 'qilin', target: target, friendly: friendly
            });
            if (yes) await this.qilinDiscard(attacker, target);
          }
          await this.damage(target, attacker, dmg + wushuangBonus(),
            dmgType, { armorNegated, sha: true, friendly: friendly,
              card: sourceCards[0] || null, cards: sourceCards.slice() });
          dealt = true;
        }
      }

      // ★【利驭】：使用【杀】对一名其他角色**造成伤害后**（寒冰剑防止、
      //   被【闪】完全抵消都不算），由使用者角色技能接管后续（获得其区域
      //   一张牌等）。目标已阵亡时跳过 —— 阵亡结算已经清空其区域。
      if (dealt && !this.over && target && !target.dead &&
          attacker && typeof attacker.hook === 'function') {
        await attacker.hook('onShaHit', this, target,
          { dmg: dmg, dmgType: dmgType, card: real });
      }

      // ★【方天画戟】/【罡拳】相邻多目标：同一张【杀】对其余目标依次结算
      //   （牌已弃、次数已计）。转化属性 / 相邻限制 / 技能名与 friendly 一并传递，
      //   否则【罡拳】的其余目标会丢掉火焰伤害与转化展示名。
      for (const extra of extraTargets) {
        if (this.over) break;
        await this.useSha(attacker, card, viaSkill, extra,
          { consumed: true, noShaCount: true,
            convertTo: convertTo || undefined, skillName: opts.skillName,
            adjacentOnly: adjacentOnly, friendly: friendly,
            // ★【谜夜】：额外目标也知道这张【杀】一共有几个目标（多目标不触发）
            totalTargets: opts.totalTargets || (1 + extraTargets.length) });
      }

      // ★「使用后」：这张【杀】**完整结算完毕**（含所有目标 / 追加结算）。
      //   方天画戟的追加目标（consumed:true）只是同一张牌的分支，不重复通知；
      //   targets 传全部目标，【点盏】据此判断「唯一目标」。
      if (!opts.consumed) {
        await this.settleUsedCard(attacker, real, {
          suit: opts.suit,
          asType: opts.asType || (SGS.Cards.isSha(card.type) ? card.type : 'sha'),
          targets: [target].concat(extraTargets)
        });
      }

      // 展示区保留到回合结束，由 runTurn 统一清空
      this.ui.render(this);
      return true;
    }

    /**
     * 向被杀方索要【闪】（保持旧接口，内部走通用 askRespond）。
     * reason 可传实际牌名（【火杀】/【雷杀】），让响应提示更准确；
     * 龙胆转化出的杀仍显示「杀」，避免把牌面【闪】写进提示。
     */
    async askShan(target, reason, opts) {
      return this.askRespond(target, 'shan', reason || '杀', opts);
    }

    /**
     * 通用响应：向某角色索要一张 need 类型的牌（'shan' / 'sha'）。
     * reason 是发起响应的牌名（杀 / 万箭齐发 / 南蛮入侵 / 决斗…），用于提示文案。
     * 统一返回 { card, viaSkill } 或 null：
     *   玩家侧可能是裸牌（普通响应）或对象（技能按钮转化），这里做归一化；
     *   AI 侧若用非 need 牌响应，同样视为发动了转化技能。
     * 龙胆等「可以」类技能由 ui.js 的技能按钮按 need 过滤转化方向。
     */
    /**
     * ★ 技能描述里写「牌」时的统一素材范围：手牌 + 装备区（不含判定区）。
     *   之前 brink / 无懈 / 青龙追加杀等分支仍按 hand.some 判断，导致
     *   「手牌用完了但装备区还有一张 ♥ 牌可当【桃】」时提前判死 / 拒绝转化。
     *   这里集中收口，所有转化校验都走同一处，避免再漏。
     */
    conversionCardPool(player) {
      if (!player) return [];
      if (SGS.Zones && typeof SGS.Zones.conversionCards === 'function') {
        return SGS.Zones.conversionCards(player).map((e) => e.card);
      }
      return (player.hand || []).slice();
    }

    /** 按 id 找一张「牌」（手牌 / 装备区），返回 SGS.Zones 条目 */
    conversionCardEntry(player, id) {
      if (!player) return null;
      if (SGS.Zones && typeof SGS.Zones.findConversionCard === 'function') {
        return SGS.Zones.findConversionCard(player, id);
      }
      const c = (player.hand || []).find((x) => String(x.id) === String(id));
      return c ? { id: c.id, card: c, zone: 'hand', zoneKey: 'hand' } : null;
    }

    /**
     * ──【无懈可击】响应链 ──────────────────────────────────
     * 一次锦囊结算共用一个 ctx：negated 记录被抵消的「目标效果」，
     * optOut 记录选择「本轮不使用无懈可击」的玩家（整张牌结算期间都不再问）。
     */
    createWuXieCtx(card, user, targetCount) {
      const type = card && SGS.Cards.effType(card);
      const delayed = !!(SGS.Cards && SGS.Cards.isDelayed &&
        SGS.Cards.isDelayed(type));
      // ★「逐目标结算」的群体锦囊：第一轮**不跳过使用者本人**。
      //   这类牌对「每一个目标」都是一次独立的无懈结算，使用者完全可以
      //   无懈这张牌【对其他目标】的效果（A 用桃园结义，仍可无懈 B 的回血）。
      //   只有「非延时、单体普通锦囊」才在第一轮跳过使用者，避免自己
      //   无懈自己刚使用的锦囊。延时锦囊（判定阶段）保持原有行为。
      //   万箭 / 南蛮 / 桃园 / 五谷是逐目标询问无懈。
      //   ★ 铁索连环按用户口径归到单体侧：只要是自己使用的，第一轮就不
      //     询问自己（和过河拆桥 / 借刀杀人一样）；其他角色仍照常询问，
      //     别人打出无懈后自己仍可反无懈。
      const perTargetTrick = type === 'wanjian' || type === 'nanman' ||
        type === 'taoyuan' || type === 'wugufengdeng';
      const selfAskAllowed = delayed || perTargetTrick;
      // ★ 五谷丰登 / 桃园结义：这两张牌对【当前结算目标】是纯收益
      //   （选牌 / 回血），受益者没理由主动无懈自己，所以第一轮询问圈里
      //   跳过【当前目标本人】；但整条链照常跑，其他所有角色（含使用者）
      //   仍可无懈该目标的效果 —— 这正是「对方开五谷、对方先选牌时也要
      //   问我是否无懈」的关键，旧版把整条链直接跳过，顺序就反了。
      //   别人打出无懈后，目标本人仍可参与反无懈（只在第一轮跳过）。
      //   ★ 南蛮 / 万箭对目标有害，不跳过目标自己：别人开的 AOE 结算到
      //     我头上时我也要被问；自己开的 AOE 本来结算不到我，其余每个
      //     目标结算时都照常问我。
      const skipBeneficiary = !delayed &&
        (type === 'wugufengdeng' || type === 'taoyuan');
      return {
        card: card, user: user,
        // 目标数 >= 2 的锦囊才会多次询问，才提供「本轮不使用」快捷按钮。
        multiTarget: (targetCount || 0) >= 2,
        selfAskAllowed: selfAskAllowed,
        skipBeneficiary: skipBeneficiary,
        negated: new Set(), optOut: new Set()
      };
    }

    /** 这个目标身上的效果是否已被无懈可击抵消 */
    isEffectNegated(ctx, target) {
      return !!(ctx && target && ctx.negated.has(target));
    }

    /** 从 startPlayer 起按 players 数组（逆时针座次）列出所有存活角色 */
    wuXieOrder(startPlayer) {
      const n = this.players.length;
      const i = this.players.indexOf(startPlayer);
      if (i < 0) return this.players.slice();
      return this.players.slice(i, n).concat(this.players.slice(0, i));
    }

    /**
     * 询问一圈是否有人对「当前这张牌」使用无懈可击。
     * 返回第一个使用的人；若有人选择「本轮不使用」，本张牌结算期间跳过他。
     */
    async askWuXieRound(ctx, startPlayer, target, againstPlayer, meta) {
      meta = meta || {};
      for (const p of this.wuXieOrder(startPlayer || ctx.user)) {
        if (this.over) return null;
        if (!p || p.isDead() || ctx.optOut.has(p)) continue;
        // ★ 第一张无懈：使用者本人默认不再被问「是否无懈自己使用的普通锦囊」
        //   （万箭齐发 / 南蛮入侵 / 延时锦囊例外，依旧询问）。
        //   ★ 顶栏「不自无懈」勾选可关掉这条：
        //     p.skipSelfWuXie === false → 自己使用的普通锦囊同样问自己一次。
        //   只在第一轮跳过；B 打出无懈后 A 仍可反无懈（见需求 2）。
        if (meta.skipUser && p === ctx.user && p.skipSelfWuXie !== false) continue;
        // ★ 五谷 / 桃园：第一轮跳过「当前结算目标本人」（对自己有利，
        //   不会主动无懈自己的收益）；整条链不跳过，其他角色照常可无懈。
        //   别人打出无懈后目标本人仍能反无懈（skipBeneficiary 只在第一轮）。
        if (meta.skipBeneficiary && p === target) continue;
        // ★ 无懈打无懈：刚打出上一张【无懈可击】的人本轮不再被问，
        //   否则会出现「自己抵消自己刚打出的无懈」。
        if (meta.lastWuXie && p === meta.lastWuXie) continue;
        // ★【龙魂】♠ 当【无懈可击】：手里没有真无懈但有可转化的 ♠ 牌时，
        //   同样要进入询问（玩家点技能按钮 / AI 自动选转化牌）。
        // ★「牌」= 手牌 + 装备区：装备区里的 ♠ / 黑牌也可经【龙魂】/
        //   【看破】当【无懈可击】，不能因为手里没有牌就整轮跳过。
        const pool = this.conversionCardPool(p);
        if (!pool.some((c) =>
          c.type === 'wuxiekeji' ||
          (typeof p.canUseAsType === 'function' && p.canUseAsType(c, 'wuxiekeji')))) continue;
        const used = await this.askWuXieOnce(ctx, p, target, againstPlayer, meta);
        if (used) return used;
      }
      return null;
    }

    /** 询问单个角色；玩家走 ui.waitWuXie，AI 走 ai.askWuXie */
    async askWuXieOnce(ctx, player, target, againstPlayer, meta) {
      meta = meta || {};
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      const opts = {
        card: ctx.card, target: target, source: againstPlayer,
        // ★ 牌名兜底（AI 判断有害 / 有益用）：转化锦囊的 card 可能是素材牌副本
        cardName: (ctx.card && ctx.card.name) || '',
        user: ctx.user,
        // 嵌套链提示用：上一张无懈是谁打的、当前「若不抵消」原锦囊的结局
        lastWuXie: meta.lastWuXie || null,
        negated: !!meta.negated,
        multiTarget: !!ctx.multiTarget
      };
      let choice = null;
      if (SGS.isDecider(player)) {
        if (this.ui && typeof this.ui.waitWuXie === 'function') {
          choice = await this.ui.waitWuXie(player, this, opts);
        }
      } else if (this.ai && typeof this.ai.askWuXie === 'function') {
        choice = await this.ai.askWuXie(player, opts);
      }
      if (choice === 'optOut') {
        ctx.optOut.add(player);
        if (SGS.log) SGS.log(player.name + ' 选择本轮不再使用【无懈可击】。', 'sys');
        return null;
      }
      if (!choice) return null;
      let card = null;
      let asName = null;
      let skillName = null;
      if (choice.viaSkill) {
        // 技能按钮 / AI 回传的转化对象：{ card, viaSkill:true, conversion, scene:'wuxie' }
        const conv = choice.conversion;
        // ★ 两张同花色（【龙魂】♠♠）：一次性消耗两张，返回带 cards 的响应，
        //   由 askWuXie() 跳过「再展示 / 再弃置」（素材已在 takePairCards 处理）。
        if (Array.isArray(choice.cards) && choice.cards.length > 1) {
          const pair = await this.takePairCards(player, choice.cards, conv, 'wuxie');
          if (!pair) return null;
          return {
            player: player, card: null, cards: pair.real, pair: pair,
            asName: '无懈可击', skillName: pair.skillName
          };
        }
        card = choice.card;
        if (!card || !conv ||
            (conv.scenes || []).indexOf('wuxie') < 0 ||
            !SGS.Cards.matchesFrom(card, conv.from) ||
            typeof player.canUseAsType !== 'function' ||
            !player.canUseAsType(card, 'wuxiekeji')) return null;
        asName = '无懈可击';
        // ★ 按场景取真实发动的技能名：诸葛亮是【看破】，不是主技能【火计】
        skillName = SGS.skillNameFor(player, 'wuxie') || player.skill.name;
      } else {
        // 真【无懈可击】理论上只在手牌，但仍用统一「牌」范围兜底，
        // 避免未来装备区放响应牌时被误拒。
        const rawId = (typeof choice === 'object') ? choice.id : choice;
        const entry = this.conversionCardEntry(player, rawId);
        card = entry ? entry.card : (typeof choice === 'object' ? choice : null);
        if (!card || card.type !== 'wuxiekeji') return null;
      }
      // ★ 最终复核同样按「牌」范围，转化素材可以来自装备区。
      const still = this.conversionCardEntry(player, card.id);
      if (!still) return null;
      card = still.card || card;
      return {
        player: player, card: card,
        asName: asName, skillName: skillName
      };
    }

    /**
     * 对某一目标的效果进行无懈响应，含「无懈打无懈」的嵌套链：
     * 每有人使用一张【无懈可击】，就从该使用者起重新询问一圈，
     * 够不成新一轮则结束；无懈总数为奇数时该目标效果被抵消。
     */
    async askWuXie(ctx, target, startPlayer) {
      if (this.aborted) return false;   // 旧局已中止：不再询问无懈
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      if (!ctx || !target || ctx.negated.has(target)) return true;
      let negated = false;
      let start = startPlayer || ctx.user;
      let lastWuXie = null;   // 上一张【无懈可击】的使用者（null = 第一轮）
      let lastWuXieCard = null;   // 上一张【无懈可击】的牌（无懈打无懈时 = 本次的牌目标）
      let guard = 0;
      // ★ 这张牌的牌面状态由 ctx.state 统一记录（同一张牌的多个无懈上下文
      //   —— 逐目标结算的群体锦囊、【和衷】的第二轮 —— 共用一份）。
      //   value = null（还没定案）| 'ok' | 'fail'。
      const st = ctx.state;
      while (guard++ < 40 && !this.over) {
        // ★ 展示区那张「原锦囊牌」的当前状态：还没人无懈 = 即将生效（绿），
        //   已经有一张无懈压着 = 即将失效（红）。每问一圈都刷新一次，
        //   反无懈 / 再反无懈时牌面上的提示会跟着翻转。
        //   ★ 已经定案（st.value）就不再写 pending —— 群体锦囊逐个目标问无懈
        //   时，第一个目标落地后牌面已经写「生效」，后面目标的无懈链
        //   不能把它打回「即将生效」。
        if (this.ui && typeof this.ui.markTrickStatus === 'function' &&
            !(st && st.value)) {
          this.ui.markTrickStatus(ctx.showCardId,
            negated ? 'pending-fail' : 'pending-ok');
        }
        const meta = {
          // 只对「第一张无懈」跳过使用者本人；B 用无懈后 A 仍可被问反无懈。
          skipUser: lastWuXie === null && !ctx.selfAskAllowed,
          // ★ 五谷 / 桃园：只在第一轮跳过「当前结算目标本人」，整条链照跑。
          //   对方开五谷、对方先选牌时，我仍会被问是否无懈他；轮到我选牌时
          //   我不被问（对自己有利）。别人无懈我的收益后，我仍可反无懈。
          skipBeneficiary: lastWuXie === null && !!ctx.skipBeneficiary,
          lastWuXie: lastWuXie,
          // 本轮若无人再出无懈，最初锦囊的最终状态（生效 / 失效）
          negated: negated
        };
        const used = await this.askWuXieRound(ctx, start, target, start, meta);
        if (!used) break;
        // ★ 目标问题（用户口径 2026-12-28）：【无懈可击】的目标是**即将抵消
        //   的那张锦囊牌**（无懈打无懈时 = 上一张【无懈可击】这张牌），不是
        //   无懈的使用者自己 → 没有目标角色（targets 传空），牌目标放
        //   targetCard。这样【定安】的「非目标角色」不会把无懈的使用者排除。
        const wxTargetCard = lastWuXie ? lastWuXieCard : ctx.card;
        // ★ 使用（或转化使用）【无懈可击】的牌语音。与角色技能语音是两条
        //   独立链路：看破/龙魂播技能音，这里播牌音，不是重复触发。
        this.playCardVoice(used.player, (used.cards && used.cards[0]) || used.card,
          'wuxiekeji');
        if (used.cards && used.cards.length > 1) {
          // ★ 两张同花色（【龙魂】♠♠）：素材已在 takePairCards 里一并
          //   飞入展示区 / 离手 / 弃置，这里不能再 present + discard 一遍。
          //   文案（含技能名）统一由下面的 head 输出。
          this.ui.render(this);
        } else {
          // ★ 展示区小字：转化出的【无懈可击】只留一个「当作【无懈可击】」，
          //   真牌仍标「无懈可击」；不再同时叠两个 .as-label 造成重叠。
          await this.presentCard(used.card, used.player, {
            dest: 'showcase',
            note: used.asName ? null : '无懈可击',
            asName: used.asName || null
          });
          await this.discardConsumed(used.player, used.card);
          // ★【涯角】：回合外使用【无懈可击】（真牌或转化）也要触发。
          //   无懈链是「使用」而不是「打出」。
          await this.noteCardPlayed(used.player, used.card, 'use');
        }
        // ★【渐营】/【藏拙】：无懈也是「使用一张牌」。
        //   只有「自己的出牌阶段」才计入（noteUsedCard 会挡掉回合外 /
        //   别人的回合）—— 取消「不自无懈」后无懈自己的锦囊就是这种情况。
        //   转化无懈按**素材牌**的花色记账；【龙魂】两张同花色取第一张。
        {
          const usedCard = used.card || (used.cards && used.cards[0]) || null;
          if (usedCard) {
            await this.noteUsedCard(used.player, usedCard, {
              suit: usedCard.suit || '',
              asType: 'wuxiekeji'
            });
            // ★「使用结算前」：无懈可击抵消 / 反抵消生效之前
            const wxCards = (Array.isArray(used.cards) && used.cards.length)
              ? used.cards.slice() : [usedCard];
            await this.beforeUseCardSettle(used.player, usedCard, {
              suit: usedCard.suit || '', asType: 'wuxiekeji', targets: [],
              targetCard: wxTargetCard,
              cards: wxCards, skillName: used.skillName || null
            });
            // ★「使用后」：无懈可击本身是一次独立的「使用锦囊牌」——
            //   被它抵消 / 反抵消的结果已经确定，结算完成。目标是一张
            //   「牌」而不是角色，targets 传空（【点盏】只重铸同花色手牌）；
            //   被抵消的那张牌放 targetCard（无懈打无懈 = 上一张无懈可击）。
            await this.settleUsedCard(used.player, usedCard, {
              suit: usedCard.suit || '', asType: 'wuxiekeji', targets: [],
              targetCard: wxTargetCard
            });
          }
        }
        // ★ 记下这张【无懈可击】的牌：下一张若是无懈打无懈，它的牌目标就是这张
        lastWuXieCard = used.card || (used.cards && used.cards[0]) || null;
        negated = !negated;
        start = used.player;   // 无懈打无懈：从刚使用无懈的人起重新问一圈
        lastWuXie = used.player;
        if (SGS.log) {
          const srcName = (used.cards && used.cards.length > 1)
            ? '两张' + (used.cards[0] && used.cards[0].suit || '') + '牌'
            : '【' + (used.card && used.card.name) + '】';
          const head = used.skillName
            ? used.player.name + ' 发动【' + used.skillName + '】，将' +
              srcName + '当【无懈可击】使用'
            : used.player.name + ' 使用【无懈可击】';
          SGS.log(head +
            (negated ? '，抵消了对 ' + target.name + ' 的效果' : '，抵消了上一张【无懈可击】') +
            '。', 'trick');
        }
        this.ui.render(this);
        await SGS.sleep(260);
        // ★【看破】：诸葛亮的【无懈可击】不可被响应 —— 直接结束
        //   「无懈打无懈」链（只影响无懈，不是全场禁响应）。
        const unrespondable = used.player && used.player.skill &&
          ((typeof used.player.hook === 'function' && used.player.hook('wuXieUnrespondable')) ||
           used.player.skill.wuXieUnrespondable === true);
        if (unrespondable) {
          // ★ 技能名按场景取（诸葛亮 wuxie →【看破】）。
          //   转化无懈时上面那条日志已写「发动【看破】」，日志兜底已经播过
          //   大字 + 语音，这里绝不再播一次，否则同一技能会出两条音频；
          //   用【真·无懈可击】时没有这类日志，仍需显式播一次。
          const wuxieSkill = SGS.skillNameFor(used.player, 'wuxie') || '看破';
          if (!used.skillName) this.announceSkill(used.player, wuxieSkill);
          if (SGS.log) SGS.log('【' + wuxieSkill + '】使这张【无懈可击】不可再被响应。', 'sys');
          break;
        }
      }
      if (guard >= 40 && SGS.log) {
        SGS.log('【无懈可击】响应次数已达上限，结束响应链。', 'warn');
      }
      // ★ 无懈链问完**立即定案**（不再等锦囊结算完才显示）：
      //   · 这一圈没被抵消 → 这张牌确定生效，马上写 ✓生效；
      //   · 单体锦囊被抵消 → 马上写 ✗失效；
      //   · 群体锦囊某个目标被抵消 → 整张牌「整体生效与否」还没定，
      //     先撤掉提示，等下一个没被抵消的目标（都抵消则等调用方写失效）。
      //   ★ 只在状态**变化**时写，否则每个目标都要重播一次大字动画。
      if (this.ui && typeof this.ui.markTrickStatus === 'function') {
        const cur = (st && st.value) || null;
        if (!negated) {
          // ★ 延时锦囊（ctx.judgeLater）：没被无懈 ≠ 生效 —— 具体生效与否
          //   等判定牌结算完由 phaseJudge 写；这里只撤掉「即将生效」提示。
          if (ctx.judgeLater) {
            if (cur) this.ui.markTrickStatus(ctx.showCardId, null);
            if (st) st.value = null;
          } else if (cur !== 'ok') {
            this.ui.markTrickStatus(ctx.showCardId, 'ok');
            if (st) st.value = 'ok';
          }
        } else if (!ctx.multiTarget) {
          // 单体：「问完」就等于有结论；已经生效过（【和衷】第二轮才被抵消）
          // 就保持「生效」，不把牌面打回失效。
          if (cur !== 'ok') {
            if (cur !== 'fail') this.ui.markTrickStatus(ctx.showCardId, 'fail');
            if (st) st.value = 'fail';
          }
        } else if (cur !== 'ok') {
          // 群体：只是这一个目标被抵消，整张牌还没定 → 撤掉 pending 提示
          this.ui.markTrickStatus(ctx.showCardId, null);
        }
      }
      if (negated) ctx.negated.add(target);
      return negated;
    }

    /**
     * 「可以」类装备技能的统一询问入口。
     * 玩家侧 → ui.waitOptional()（操作区两个按钮）；AI 侧 → ai.askOptional()。
     * 无界面的自测假 UI 默认「不发动」，保证既有确定性用例不受影响。
     * @returns {Promise<boolean>} 是否发动
     */
    async askOptional(player, opts) {
      opts = opts || {};
      // ★ 旧局已中止：残留流程不许再弹「是否发动」面板盖到新局上（重开场景）
      if (this.aborted) return false;
      if (!opts.handBelowX) await this.waitHandBelowXSettled();
      if (SGS.isDecider(player)) {
        if (this.ui && typeof this.ui.waitOptional === 'function') {
          return !!(await this.ui.waitOptional(player, this, opts));
        }
        return false;
      }
      if (this.ai && typeof this.ai.askOptional === 'function') {
        return !!(await this.ai.askOptional(player, opts));
      }
      return true;
    }

    /**
     * 通用二选一询问：玩家走 ui.waitChoice（操作区按钮），AI 走 ai.askChoice。
     * 无界面兜底取第一项。返回所选选项的 value。
     */
    async askChoice(player, opts) {
      opts = opts || {};
      if (!opts.handBelowX) await this.waitHandBelowXSettled();
      if (SGS.isDecider(player)) {
        if (this.ui && typeof this.ui.waitChoice === 'function') {
          return await this.ui.waitChoice(player, this, opts);
        }
      } else if (this.ai && typeof this.ai.askChoice === 'function') {
        return await this.ai.askChoice(player, opts);
      }
      // 无界面兜底也只看可用项（【渐营】置灰的技能不该被自动选中）
      const usable = (opts.choices || []).filter((c) => !c.disabled);
      return (usable[0] && usable[0].value) || null;
    }

    /**
     * 响应【闪】/【杀】：内部完成后按「打出的牌」播牌语音。
     * 虚拟响应（八卦阵判定、丈八蛇矛两张牌当杀）没有单张实体牌，跳过；
     * 丈八由 zhangbaRespond() 自己补一张【杀】。
     */
    async askRespond(target, need, reason, opts) {
      // ★ 旧局已中止（重开 / 退出）：立刻返回「没有响应」。
      //   决斗 / 万箭齐发 / 南蛮入侵 / 借刀 这些循环都靠这一句收尾 ——
      //   否则重开后旧局仍在替两边 AI 反复出【杀】，日志与语音一起漏到新局。
      if (this.aborted) return null;
      // ★【和衷】结算期间其他角色不能响应：先等和衷结算完再索要【闪】/【杀】
      //   （typeof 兜底：有些专项自测把本方法 call 到没有原型的普通对象上）
      if (typeof this.waitHandBelowXSettled === 'function') await this.waitHandBelowXSettled();
      // ★ 有些专项自测会把本方法单独 call 到普通对象上（没有原型链），
      //   所以内部实现与播报都显式走 SGS.Game.prototype，保证这类用法照常工作。
      const res = await SGS.Game.prototype._askRespondInner.call(
        this, target, need, reason, opts);
      if (res && !res.virtual && res.card) {
        const asType = res.conversion
          ? (res.conversion.asType || res.conversion.to)
          : (res.viaSkill ? (need || 'shan')
             : (res.card.type || need || 'shan'));
        // ★【克己】（吕蒙）：本回合出牌阶段**打出**过【杀】（南蛮 / 决斗 / 借刀）→
        //   本回合不能跳过弃牌阶段。
        if (this.phase === 'play' && this.actor === target &&
            SGS.Cards.isSha(asType)) {
          target.kejiShaUsed = true;
        }
        SGS.Game.prototype.playCardVoice.call(this, target, res.card, asType);
      }
      return res;
    }

    async _askRespondInner(target, need, reason, opts) {
      if (this.aborted) return null;
      need = need || 'shan';
      opts = opts || {};
      const armorNegated = !!opts.armorNegated;   // 【青釭剑】

      // ★【八卦阵】：需要【闪】时可以先判定（「可以」类，先询问）。
      //   判定红色 → 视为打出一张【闪】，返回一个不带实体牌的「虚拟响应」，
      //   下游不会去移除手牌 / 弃牌；判定黑色 → 标记失效后继续正常选【闪】
      //   （与原版一致：判定不中仍可以自己出闪）。
      //   判定流程（亮出 → 改判 → 生效/失效动画 → 弃置）全在 judge.js。
      //   ★【青釭剑】无视防具 → 这次杀里八卦阵也不能发动。
      if (need === 'shan' && !armorNegated &&
          SGS.Equipment && SGS.Equipment.armorFlag(target, 'bagua')) {
        // ★【八阵】发动点：诸葛亮装备区没有防具、需要用【闪】、且使用
        //   虚拟【八卦阵】进行判定时。armorCard() 的 virtual 标记正好区分
        //   「八阵虚拟防具」与「真装备的八卦阵」：
        //     · 装了任意真防具 → 八阵不生效（有 bagua 标记时也是真八卦阵）
        //     · 【青釭剑】armorNegated → 整个分支不进入，八阵同样不发动
        //   判定红 / 黑都算「使用八卦阵」，所以只要选了发动就播一次。
        const ac = SGS.Equipment.armorCard
          ? SGS.Equipment.armorCard(target) : null;
        const isBaZhen = !!(ac && ac.virtual);
        const yes = await this.askOptional(target, {
          name: '八卦阵',
          desc: '【八卦阵】：是否进行一次判定？结果为红色则视为你打出了一张【闪】。',
          yes: '发动【八卦阵】', no: '不发动',
          context: 'bagua'
        });
        if (yes && SGS.Judge) {
          if (isBaZhen) {
            // 显式播【八阵】大字 + 语音（ui.log 的日志兜底在假界面下可能不生效）。
            // 下面相关日志刻意不写「发动【八阵】」，避免日志兜底再播一次横幅。
            this.announceSkill(target, '八阵');
            if (SGS.log) {
              SGS.log(target.name + '【八阵】视为装备【八卦阵】，进行一次判定。', 'shan');
            }
          }
          const jr = await SGS.Judge.run(this, target, {
            reason: '八卦阵',
            isEffective: (c) => SGS.Judge.isRed(c)
          });
          if (jr && jr.effective) {
            if (isBaZhen) {
              if (SGS.log) {
                SGS.log(target.name + '【八阵】判定为红色，视为打出一张【闪】。', 'shan');
              }
            } else if (SGS.log) {
              SGS.log(target.name + ' 发动【八卦阵】判定为红色，视为打出一张【闪】。', 'shan');
            }
            return {
              card: null, viaSkill: true, virtual: true,
              sourceName: isBaZhen ? '八阵' : '八卦阵', judge: jr,
              virtualText: isBaZhen
                ? '【八阵】判定为红色，视为打出【闪】'
                : '发动【八卦阵】判定为红色，视为打出【闪】'
            };
          }
        }
      }

      // ★【锦织】（潘淑）：需要使用或打出基本牌时，弃 X 张同色牌（X = 本轮
      //   发动次数）→ 摸一张 → 视为使用 / 打出此基本牌。
      //   虚拟响应（card 为 null），与【八卦阵】同一形状：下游不会弃牌 / 移手。
      if ((need === 'shan' || need === 'sha') && target &&
          typeof target.hook === 'function') {
        const virt = await target.hook('jinzhiRespond', this, need,
          reason || '', opts);
        if (virt) return virt;
        // ★主公技【激将】/【护驾】：主公需要【杀】/【闪】时，可令其他同势力
        //   角色替其使用 / 打出（视为由主公使用或打出）。仅主公身份可用，
        //   技能自己负责询问、消耗响应角色的牌并返回虚拟响应；null = 继续原流程。
        const lordVirt = await target.hook('lordAssistRespond', this, need,
          reason || '', opts);
        if (lordVirt) return lordVirt;
      }

      if (SGS.isDecider(target)) {
        const res = await this.ui.waitRespond(target, this, {
          need: need, reason: reason || '杀', armorNegated: armorNegated
        });
        if (!res) return null;
        // ★【丈八蛇矛】响应需要【杀】的牌（南蛮入侵 / 决斗）：
        //   玩家点武器栏选了两张手牌 → 在这里移手 / 弃置并返回虚拟响应。
        if (res.zhangba && need === 'sha') {
          return await this.zhangbaRespond(target, res.cards);
        }
        // ★ 两张同花色（【龙魂】）：素材已在 takePairCards 里飞牌 / 离手 /
        //   弃置，这里只返回虚拟响应，下游不会再弃一次牌。
        if (Array.isArray(res.cards) && res.cards.length > 1) {
          return await this.pairRespond(target, res, need);
        }
        return res.card
          ? {
            card: res.card, viaSkill: !!res.viaSkill,
            conversion: res.conversion || null
          }
          : { card: res, viaSkill: false };
      }
      // ★ opts 一并交给 AI：决斗会传 { duelWith }（队友互相决斗时让血少的一方赢）
      const answer = await this.ai.respondNeed(target, need, opts);
      await SGS.sleep(260); // 给 AI 一点「思考」节奏
      // ★ AI 侧也可以用【丈八蛇矛】把两张手牌当【杀】打出
      if (answer && answer.zhangba && need === 'sha') {
        return await this.zhangbaRespond(target, answer.cards);
      }
      // ★ 用 matchesRespond 判定：火杀 / 雷杀直接响应 need='sha' 不是技能转化，
      //   否则会被误写成「发动【咆哮】将【火杀】当【杀】打出」。
      if (!answer) return null;
      const direct = SGS.Cards.matchesRespond(answer, need);
      // ★ 转化响应（龙魂 ♦→火杀 / ♣→闪、龙胆、罡拳 装备→火杀…）：补回对应的
      //   conversion，供调用方（借刀杀人的火杀属性 / 相邻限制等）识别。
      let conv = null;
      if (!direct && target && target.skill &&
          Array.isArray(target.skill.conversions)) {
        conv = target.skill.conversions.find((c) =>
          c && c.to === need &&
          (c.scenes || ['play']).indexOf('respond') >= 0 &&
          SGS.Cards.matchesFrom(answer, c.from) &&
          (typeof target.canUseAsType !== 'function' ||
            target.canUseAsType(answer, c.to))) || null;
      }
      return { card: answer, viaSkill: !direct, conversion: conv };
    }

    /**
     * 扣体力并播放受击动画（角色框抖动 + 红闪），然后处理濒死 / 阵亡。
     * @param {number} amount 伤害点数（【酒】加成的【杀】为 2）
     * @param {object} source 伤害来源，阵亡时作为胜者
     * @param {string} dmgType 'normal' | 'fire' | 'thunder'（缺省普通，旧调用不变）
     *
     * ★【藤甲】：受到火焰伤害时该伤害 +1。加伤统一放在这里，因此将来
     *   任何火焰伤害来源（火杀 / 火攻等）都会自动带上，不需要各处重复判断。
     * ★【白银狮子】：最终伤害大于 1 点时减至 1 点。放在加伤之后结算，
     *   因此「酒杀 / 火杀打藤甲」这类大伤害也会被正确压到 1 点。
     * ★ opts.armorNegated（【青釭剑】）：这次伤害无视目标防具，
     *   藤甲火焰加伤与白银狮子减伤都不生效。
     * ★【铁索连环】：属性伤害（火 / 雷）落在连环状态角色身上时，会依次
     *   传导给其他连环角色（同来源、同程度、同属性），并重置所有受伤害者；
     *   opts.noChain = 传导出来的伤害不再二次传导，opts.chainFixed = 传导伤害
     *   （点数沿用上游已结算值；古锭刀 / 玉清这类「造成伤害时」加伤不再重复，
     *   但**受击者自己的【藤甲】**仍对传导来的火焰伤害 +1 —— 每次传导是一个
     *   新的受伤害事件，由该目标自己的防具修正）。opts.sha = 这是【杀】的伤害，
     *   才参与「造成伤害时」【古锭刀】加伤（绝情转体力流失时不参与）。
     */
    async damage(target, source, amount, dmgType, opts) {
      // ★ 旧局已中止：绝不再扣血 / 写日志 / 播受击音效。
      //   残留的决斗 / AOE 循环即使多跑一轮，也只会是「什么都不做」。
      if (this.aborted) return;
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      amount = amount || 1;
      dmgType = dmgType || 'normal';
      opts = opts || {};
      const armorNegated = !!opts.armorNegated;
      // ── 造成伤害前（张春华【绝情】damageAsLoss）：来源可把「即将造成的伤害」
      //    改为失去体力 —— 不吃藤甲 / 白银狮子，不触发「造成伤害时 / 受到伤害时 /
      //    造成伤害后 / 受到伤害后」，也不做属性伤害的连环传导；体力变化事件、
      //    伤害音效 / 受击特效、濒死 / 阵亡结算照常，收尾走「失去体力后」
      //    （黄盖【诈降】onHpLost，见 ⑤）。──────────────────────────────────
      const asLoss = !!(source && typeof source.hook === 'function' &&
        source.hook('damageAsLoss', target, amount, dmgType, opts));
      // ★「造成伤害的牌」= 实体牌列表（可 0 / 1 / 多张）：
      //   · 丈八蛇矛两张手牌当杀 → 两张都在列表里（【奸雄】全拿）；
      //   · 龙魂两张同花色当杀 → 两张都算；
      //   · 锦织 / 仁德等虚拟牌没有实体牌 → 空列表（一张都不拿）；
      //   · 铁索连环传导的是**初始伤害牌**（如火杀 / 火攻 / 闪电），不是
      //     铁索连环自己 —— 传导调用方把同一份 dmgCards 透传下去。
      const dmgCards = (Array.isArray(opts.cards)
        ? opts.cards
        : (opts.card ? [opts.card] : []))
        .filter((c) => c && !c.virtual)
        .filter((c, i, arr) => arr.findIndex((x) => String(x.id) === String(c.id)) === i);
      // ═══════════════════════════════════════════════════════════════
      // ★ 伤害事件流程（2026-12-29 用户口径，顺序不可调换）：
      //   造成伤害前（张春华【绝情】→ 改为失去体力，走「失去体力」流程）
      //   → ① 造成伤害时（来源侧：古锭刀、真仪·玉清、破军、狂魔…）
      //   → ② 受到伤害时（受击侧：藤甲、白银狮子…）
      //   → ③ 体力变化事件（体力变化前 → 体力变化时：扣体力 →
      //        体力变化后：伤逝复查、荀彧【抚宁】onHpChanged）
      //   → ④ 濒死结算（含阵亡 / 胜负判定）
      //   → ⑤ 造成伤害后（来源侧：张华【穿屋】onDamageDealt）
      //   → ⑥ 受到伤害后（受伤者：称象、奸雄…；其他角色：潘淑【威仪】、
      //        戏志才【先辅】…—— 同一时机多名角色按 Game.sameTimingOrder()
      //        从当前回合角色起逆时针依次结算）
      //   绝情（asLoss）没有 ①②⑤⑥：造成伤害前 → ③ 体力变化事件 →
      //   ④ 濒死结算 → 失去体力后（黄盖【诈降】onHpLost）。
      // ═══════════════════════════════════════════════════════════════

      // ── ① 造成伤害时：来源侧加伤 ─────────────────────────────────
      // ★【古锭刀】：锁定技，【杀】「造成伤害时」目标无手牌则伤害 +1。
      //   绝情把整次伤害改为失去体力，不存在「造成伤害」这个时点，因此吃不到；
      //   所以必须放在 asLoss 判定之后（和藤甲加伤同一层），不能在 useSha 里预处理。
      //   shaDamageAmount(..., 0) 的返回值即加成点数（0 或 1），日志也在这里写。
      const gudingBonus = (!asLoss && opts.sha && !opts.chainFixed && source &&
        typeof this.shaDamageAmount === 'function')
        ? this.shaDamageAmount(source, target, 0) : 0;
      // ★【真仪·玉清】（张琪瑛）：来源「造成伤害时」可以令此伤害 +1。
      //   绝情（改成失去体力）/ 传导伤害（点数已固定）都不吃；
      //   加成在【白银狮子】封顶之前叠加（先加伤、再压到 1 点）。
      const ampBonus = (!asLoss && !opts.chainFixed && source &&
        typeof source.hook === 'function')
        ? Math.max(0, Number(await source.hook('damageAmp', this, target, dmgType, opts)) || 0)
        : 0;
      // ★【徐盛·破军】：「你使用的【杀】对手牌区与装备区内牌数皆小于等于你的
      //   角色造成的伤害+1」。初始杀伤害与铁索传导伤害都带 opts.sha（传导时
      //   来源仍是原杀使用者），逐个目标按各自当前手牌 / 装备数独立判定；
      //   不受 chainFixed 限制（传导是新的受伤害事件）。
      const pojunBonus = (!asLoss && source && opts.sha &&
        typeof source.hook === 'function')
        ? Math.max(0, Number(source.hook('shaDamageAmp', this, target, opts)) || 0)
        : 0;
      // ★「彼此首次伤害 +1」（【魔吕布·狂魔】）：对来源与目标双方都询问
      //   hook('damagePairAmp', game, other, dmgType, opts, role)；
      //   狂魔通常是其中一方（魔吕布），由他按自己是来源 / 受击者分别记
      //   「本回合首次」；铁索传导同样生效（不受 chainFixed 限制）。
      let pairAmp = 0;
      if (!asLoss && source && target) {
        try {
          if (typeof source.hook === 'function') {
            pairAmp += Math.max(0, Number(await source.hook('damagePairAmp',
              this, target, dmgType, opts, 'source')) || 0);
          }
          if (target !== source && typeof target.hook === 'function') {
            pairAmp += Math.max(0, Number(await target.hook('damagePairAmp',
              this, source, dmgType, opts, 'target')) || 0);
          }
        } catch (e) { /* 技能异常不影响伤害结算 */ }
      }

      // ── ② 受到伤害时：受击侧加伤 / 减伤 ─────────────────────────
      // ★ 传导伤害「同程度」：伤害点数沿用上游已算好的值（total），
      //   但**受击者自己的【藤甲】**照常对该次火焰伤害 +1（传导目标穿藤甲
      //   也要加成；上游目标的藤甲加伤已经包含在传入的 amount 里）。
      const fireBonus = (!asLoss && !armorNegated &&
        dmgType === 'fire' && SGS.Equipment)
        ? SGS.Equipment.fireDamageBonus(target) : 0;
      // 汇总：先加伤（造成伤害时 + 受到伤害时），再由【白银狮子】封顶
      const before = amount + gudingBonus + ampBonus + pojunBonus + pairAmp + fireBonus;
      const cap = (asLoss || armorNegated || !SGS.Equipment)
        ? Infinity : SGS.Equipment.damageCap(target);
      const total = before > cap ? cap : before;
      const capped = before > cap;
      // ★【献图】（张松）：记录「当前出牌阶段角色」本阶段造成的伤害合计
      //   （阶段结束时与交给其的牌数比较）。绝情只是失去体力不算造成伤害；
      //   护甲抵扣不影响伤害点数；铁索传导的每一段都计入同一来源的合计。
      if (!asLoss && total > 0 && source &&
          this.phase === 'play' && this.actor === source) {
        source.playPhaseDamageDealt = (source.playPhaseDamageDealt || 0) + total;
      }
      // ── ③ 体力变化事件（伤害事件内嵌；流程：体力变化前 → 体力变化时 → 体力变化后）
      //   体力变化前：占位（暂无技能钩子；预留给「扣血前」类效果）
      //   体力变化时：★ 护甲（2026-12-30 新机制）—— 有护甲的角色因「受到伤害」
      //     而体力变化时，改为扣减等量的护甲值（不打断伤害结算流程，只影响
      //     这一段体力变化事件）；护甲不够的部分才扣体力。
      //     绝情（asLoss 失去体力）不是受到伤害，不走护甲。
      //     护甲全部挡下（hpLoss = 0）时体力没有变化 → 不触发伤逝复查 /
      //     体力变化后（抚宁），也不进入濒死；伤害流程其余阶段照常。
      // ─────────────────────────────────────────────────────────────
      const armorCap = (typeof SGS.ARMOR_MAX === 'number') ? SGS.ARMOR_MAX : 5;
      const armorBefore = Math.max(0, Math.min(armorCap, target.armor || 0));
      let armorAbsorb = 0;
      let hpLoss = total;
      if (!asLoss && armorBefore > 0 && total > 0) {
        armorAbsorb = Math.min(armorBefore, total);
        target.armor = armorBefore - armorAbsorb;
        hpLoss = total - armorAbsorb;
      }
      if (hpLoss > 0) target.hp -= hpLoss;
      // ★ 本回合「受到过伤害的角色」记账（荀彧【抚宁】的数量比较基准）：
      //   按座位去重，绝情（asLoss = 失去体力）不算受到伤害；阵亡者也算过。
      if (!asLoss) {
        if (!this.turnDamagedSeats) this.turnDamagedSeats = new Set();
        this.turnDamagedSeats.add(target.seat);
      }
      // ★ 作用音效：按最终实际点数（已含藤甲加伤 / 白银狮子减伤）与来源选文件。
      //   与受击抖动动画同帧开始，不参与规则结算。
      //   ★ 失去体力统一走 08【体失】：绝情（asLoss）整次伤害视为失去体力；
      //     另外 source === target 且未显式指定来源时（预留：角色技能对自己
      //     造成伤害）同样走 08。
      const soundOpts = asLoss
        ? Object.assign({}, opts, { sound: 'self' })
        : ((opts.sound || source !== target)
          ? opts : Object.assign({}, opts, { sound: 'self' }));
      this.playDamageSound(dmgType, total, soundOpts);
      if (SGS.log) {
        const dmgName = dmgType === 'fire' ? '火焰' : dmgType === 'thunder' ? '雷电' : '';
        let txt = asLoss
          ? target.name + ' 失去 ' + total + ' 点体力（【绝情】：伤害视为失去体力）'
          : target.name + ' 受到 ' + total + ' 点' + dmgName + '伤害';
        if (fireBonus) txt += '（【藤甲】火焰伤害 +1）';
        if (ampBonus) txt += '（技能加伤 +' + ampBonus + '）';
        if (pojunBonus) txt += '（【破军】伤害 +1）';
        if (pairAmp) txt += '（【狂魔】伤害 +1）';
        if (capped) txt += '（【白银狮子】将 ' + before + ' 点伤害减至 ' + total + ' 点）';
        if (armorAbsorb > 0) {
          txt += '（护甲抵消 ' + armorAbsorb + ' 点，护甲剩余 ' + target.armor + '）';
        }
        SGS.log(txt + '，体力 ' + Math.max(0, target.hp) + '/' + target.maxHp +
          ((target.armor || 0) > 0 ? '，护甲 ' + target.armor : '') + '。', 'dmg');
      }
      // ★ 受击动画：角色框抖动（.hit 类）+ 伤害数值飘字 + 属性特效。
      //   传的是【最终实际点数】total（已含藤甲加伤 / 白银狮子减伤），
      //   与受击音效同源；旧版只传 target 的假界面仍照常工作。
      if (this.ui && typeof this.ui.shakeHero === 'function') {
        this.ui.shakeHero(target, total, dmgType);
      }
      // ★【伤逝】复查「手牌数 < X」：扣血当刻 X 变大，可能让手牌数跌破 X。
      //   ★ 这是「进入濒死之前」的最后窗口：即使体力已经被打到 0 / 负数，
      //     也在这里（direct，非 deferred）询问 / 摸牌，问完再往下走 brink()。
      //     所以 1 血 2 牌受 1 点伤害 → 先摸到 3 张，再进入濒死自救。
      //   ★ 护甲挡下全部伤害（hpLoss === 0）时体力没变，X 也没变 → 不复查。
      if (hpLoss > 0) await this.checkHandBelowX(target, { direct: true });

      // 体力变化后（音效/飘字/伤逝复查 → 荀彧【抚宁】）：
      // ★ 紧接在体力值变化之后、**濒死结算之前**（2026-12-29 口径）：
      //   即使这一下把人打到 0 点，也先给【抚宁】一次机会 —— 交给同色牌
      //   回复的 1 点体力可能直接把自己拉回 1 点、免于进入濒死。
      //   · 绝情（失去体力）体力同样变化了，照常通知；
      //   · 护甲挡下全部伤害（hpLoss === 0）体力没变，不通知；
      //   · 已阵亡 / 对局已结束由 noteHpChanged 内部跳过。
      if (hpLoss > 0) await this.noteHpChanged(target, -hpLoss, 'damage');

      this.ui.render(this);
      await SGS.sleep(320);

      // ── ④ 濒死结算（含阵亡 / 胜负判定）─────────────────────────
      if (target.hp <= 0) await this.brink(target);
      if (target.hp <= 0 && !this.over) {
        await this.onDeath(target, source || null);
        if (this.identityMode) {
          // ★ 军争：任一身份阵营达成胜利条件即结束对局
          if (this.checkIdentityWin()) this.gameOver(null);
        } else if (this.teamMode) {
          // ★ 2v2：只有「一个阵营全灭」才结束对局，个别角色阵亡继续打
          if (this.wipedTeam()) this.gameOver(source);
        } else {
          this.gameOver(source);
        }
      }

      // ── ⑤ 造成伤害后（张华【穿屋】）／ 绝情：失去体力后（黄盖【诈降】）──
      // ★ 造成伤害后在「受到伤害后」之前（2026-12-29 伤害事件流程口径）：
      //   · 绝情把伤害改成失去体力 → 不存在「造成伤害」这个时点，走「失去体力」
      //     流程的收尾：**失去体力后**（onHpLost）在濒死结算之后触发 ——
      //     仅本人未阵亡、对局未结束时（与「受到伤害后」阵亡不触发同口径）；
      //   · 对局已结束 / 来源已阵亡也不触发；
      //   · 自己打自己（source === target）同样算「造成伤害」。
      if (asLoss) {
        if (!target.dead && !this.over &&
            target.skill && typeof target.skill.onHpLost === 'function') {
          await target.skill.onHpLost(this, target, total,
            { reason: '绝情', source: source });
        }
      } else if (!this.over && source && !source.dead &&
          typeof source.hook === 'function') {
        await source.hook('onDamageDealt', this, target, total,
          { source: source, dmgType: dmgType, opts: opts });
      }

      // ── ⑥ 受到伤害后（称象 / 奸雄 / 潘淑【威仪】/ 戏志才【先辅】…）──
      // ★ 时机：濒死 / 阵亡结算之后 —— 被这一下打进濒死要先求桃，救回来了
      //   才轮到触发；救不回来（阵亡）则受伤者本人的 onDamaged 不触发。
      // ★ 同一时机多名角色的技能一起触发 → 从当前回合角色起逆时针依次结算
      //   （Game.sameTimingOrder()）：轮到受伤者本人时调 onDamaged，轮到其他
      //   存活角色时调 onOtherDamaged 广播。
      //   · turnDamageCount 仍是「本回合第几次受到伤害」，与是否救回无关；
      //   · 绝情把伤害改成失去体力，不算「受到伤害」，谁都不触发；
      //   · 对局已结束（2v2 阵营全灭）也不再触发；
      //   · 受伤者即使因此阵亡，其他角色的 onOtherDamaged（先辅 / 威仪）照样
      //     通知（伤害已经发生）；
      //   · 先辅自己造成的伤害带 opts.xianfu，不再广播（防两个先辅互扣死循环）。
      if (!asLoss && !this.over) {
        for (const q of this.sameTimingOrder()) {
          if (this.over) break;
          if (!q || q.dead) continue;
          if (q === target) {
            target.turnDamageCount = (target.turnDamageCount || 0) + 1;
            const dmgHook = target.skill && target.skill.onDamaged;
            if (typeof dmgHook === 'function') {
              // ★ info.cards = 造成这次伤害的**全部实体牌**（0 / 1 / 多张）；
              //   info.card 保留第一张兼容旧钩子。虚拟牌 / 无牌伤害为空。
              await dmgHook(this, target, target.turnDamageCount,
                { amount: total, source: source, dmgType: dmgType,
                  card: dmgCards[0] || null, cards: dmgCards.slice() });
            }
            // ★「受到伤害后」可能继续**失去体力**（【矢北】第 2 次起每次失 1 点）：
            //   把它打到 0 点同样要进入濒死 / 阵亡结算 —— 旧版只在扣伤害那一处
            //   检查 hp，钩子里失血到 0 就「站着不死」了（沮授矢北的 bug）。
            if (!target.dead && target.hp <= 0 && !this.over) {
              await this.brink(target);
              if (target.hp <= 0 && !target.dead && !this.over) {
                await this.onDeath(target, source || null);
                if (this.identityMode) {
                  if (this.checkIdentityWin()) this.gameOver(null);
                } else if (this.teamMode) {
                  if (this.wipedTeam()) this.gameOver(source);
                } else {
                  this.gameOver(source);
                }
              }
            }
          } else if (!opts.xianfu && q.skill && typeof q.hook === 'function') {
            await q.hook('onOtherDamaged', this, target, total,
              { source: source, dmgType: dmgType });
          }
        }
      }

      // ★【铁索连环】属性伤害传导（2026-11 规则修正）：
      //   ① 先把这个直接命中的目标「整套」结算完（伤害 → 濒死 → 阵亡 →
      //      胜负），也就是本方法走到这里时首目标已经全部处理完毕；
      //   ② 再从**当前回合角色**开始按逆时针挨个检测全场：
      //      处于连环状态的角色依次吃同来源 / 同程度 / 同属性的传导伤害，
      //      每个人都完整结算（含濒死 / 阵亡）之后才轮到下一个人；
      //   ③ 传导伤害不再二次传导（noChain）。
      const elemental = !asLoss && (dmgType === 'fire' || dmgType === 'thunder');
      if (!(this.identityMode && this.over) && elemental &&
          target.chained && !opts.noChain && this.players) {
        target.chained = false;
        const origin = (this.actor && this.actor.dead) ? target : (this.actor || target);
        const order = this.turnOrderFrom(origin, true);
        const spread = order.filter((p) => p && p !== target && p.chained && !p.dead);
        if (spread.length && SGS.log) {
          SGS.log('【铁索连环】' + target.name + ' 的' +
            (dmgType === 'fire' ? '火焰' : '雷电') + '伤害开始传导，自 ' +
            origin.name + ' 起按逆时针依次传导给 ' +
            spread.map((p) => p.name).join('、') + '。', 'dmg');
        }
        // ★ 传导伤害的来源：发起者若已经在首目标结算中阵亡，改为无来源伤害
        const chainSource = (source && source.dead) ? null : source;
        for (const p of spread) {
          if (!p.chained || p.dead) continue;
          p.chained = false;
          if (SGS.log) {
            SGS.log('【铁索连环】传导至 ' + p.name + '，' + p.name + ' 解除连环状态。', 'dmg');
          }
          this.ui.render(this);
          await this.damage(p, chainSource, total, dmgType, {
            noChain: true, chainFixed: true,
            sha: !!opts.sha,     // 【破军】：传导自【杀】的伤害仍满足破军加伤条件
            sound: opts.sound,   // 火攻 / 闪电的固定音效随传导沿用
            // ★ 传导伤害拿的是**造成初始伤害的牌**（如火杀 / 火攻 / 闪电…），
            //   绝不是【铁索连环】本身；曹操因传导受伤时能获得那张初始牌。
            card: dmgCards[0] || null, cards: dmgCards.slice()
          });
          if (this.over) return;
        }
      }
    }

    /**
     * ★ 从某名角色开始、按逆时针（players 数组顺序）的座位序列。
     *   includeSelf=false 时从「下家」开始（万箭齐发 / 南蛮入侵等由使用者
     *   下家起的群体效果）；true 则包含本人（桃园结义 / 五谷丰登 / 铁索传导）。
     */
    turnOrderFrom(start, includeSelf) {
      const n = (this.players || []).length;
      if (!n) return [];
      let i = (start && this.players.indexOf(start) >= 0)
        ? this.players.indexOf(start) : 0;
      if (!includeSelf) i = (i + 1) % n;
      const out = [];
      for (let k = 0; k < n; k++) out.push(this.players[(i + k) % n]);
      return out;
    }

    /**
     * ★「同一时机多名角色的技能一起触发」的结算顺序（2026-12-28 口径）：
     *   从**当前回合角色**开始、按逆时针（players 数组 / 座位升序）绕一圈 ——
     *   与改判、濒死求桃、铁索传导同一条口径。
     *   · 同一角色的多个技能同时触发时按角色整体结算，由该角色自己选发动
     *     顺序（荀彧【定安】+【蹈节】、荀采【点盏】+【蹈节】、荀攸【百出】+
     *     【蹈节】走各自角色文件里的 settleUse 选择面板）。
     *   · 只负责排序（返回新数组），存活 / 阵亡 / 是否拥有某钩子的过滤由调用方
     *     按各自的钩子语义处理。
     */
    sameTimingOrder() {
      return this.turnOrderFrom(this.actor, true);
    }

    /**
     * 濒死：可连续使用手里的真【桃】/【酒】自救；技能描述写「牌」的
     * 转化（【龙魂】♥ 当【桃】）同样可用装备区素材，每张回复 1 点体力，
     * 直到体力回到 1 点以上、没有自救牌、或玩家放弃。
     * 【酒】在濒死时**次数不限**（不受出牌阶段「每回合限一次」约束），
     * 且只作回复用，不置 jiuBuff 伤害加成。
     * 伤害可能超过 1 点（酒杀），因此这里必须循环而非一次回到 1 点。
     *
     * ★【绝境】锁定技：进入濒死（本方法被调用）与脱离濒死（hp 回到 1 点
     *   以上）各摸一张牌，触发逻辑内聚在角色文件的 onBrinkState 钩子里。
     *   摸牌发生在循环之前 / 之后，摸到的【桃】【酒】或 ♥ 牌可以立刻继续
     *   用于本次自救（每轮都会重算可用牌）。
     * ★【龙魂】♥ 当【桃】：玩家点技能按钮回传的转化对象在这里归一化，
     *   与真正的【桃】一样回复 1 点体力；牌仍按原花色进弃牌堆。
     */
    /**
     * ★「其他角色进入濒死状态时」的救援钩子（【仁心】这类）。
     *   濒死结算开始时先逐个询问其他角色；有人救起（hp > 0）就立即返回。
     *   · 用 player.dead（阵亡标记）判断已死，不能用 isDead()——它等价于
     *     hp <= 0，濒死角色本身就会命中。
     *   · 每名角色每次濒死只问一次；不发动就继续问下一位。
     */
    async askBrinkRescue(target) {
      if (!target || target.hp > 0 || !this.players) return;
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      // ★ 同一时机多名角色（曹冲【仁心】等）：从当前回合角色起逆时针依次询问
      for (const p of this.sameTimingOrder()) {
        if (target.hp > 0 || this.over) return;
        if (!p || p === target || p.dead) continue;
        const hook = p.skill && p.skill.onOtherBrink;
        if (typeof hook !== 'function') continue;
        try {
          await hook(this, p, target);
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            try { console.warn('[brink] 濒死救援钩子异常', e); } catch (e2) { /* 忽略 */ }
          }
        }
      }
    }

    async brink(target) {
      if (SGS.log) SGS.log(target.name + ' 濒死！', 'dmg');
      // ★ 本回合「有角色进入过濒死」记账（荀彧【定安】：「若本回合未有角色
      //   进入过濒死状态」）。只在本回合内有意义，resetTurnGlobals 每回合清。
      this.turnBrink = true;
      // ★「进入濒死状态时」的锁定技（【还阴】：摸至四张）必须**先于**
      //   询问救援结算 —— 摸到的牌可能就是那张【桃】。
      const passive = (target.skill && typeof target.skill.onBrinkState === 'function')
        ? target.skill.onBrinkState : null;
      if (passive) await passive(this, target, 'enter');
      // ★ 再问其他角色（【仁心】等）：救起来就不必进入自救循环。
      await this.askBrinkRescue(target);

      let guard = 0;
      while (target.hp <= 0 && guard++ < 16) {
        const saves = target.hand.filter((c) => c.type === 'tao' || c.type === 'jiu');
        // ★ 没有真桃 / 酒时，若还有可当【桃】的转化牌（♥）仍要给一次
        //   自救机会。★「牌」包括手牌 + 装备区：神赵云 1 血中闪电时，
        //   手牌 ♥ 用完后装备区还有 ♥，旧版只扫 target.hand 就提前 break，
        //   直接判死；这正是本次修复的 bug。
        const conversionPool = this.conversionCardPool(target);
        const canConvert = conversionPool.some(
          (c) => c.type !== 'tao' &&
            typeof target.canUseAsType === 'function' &&
            target.canUseAsType(c, 'tao')
        );
        // ★【涅槃】：即便手里一张桃/酒都没有，只要限定技还没用过，
        //   仍要在濒死界面给一次发动机会（右下技能按钮 / AI 决策）。
        const canAct = SGS.availableSkillActions(target, 'brink').length > 0;
        if (!saves.length && !canConvert && !canAct) break;

        let used = null;
        if (SGS.isDecider(target)) {
          used = await this.ui.waitBrink(target, saves, this);
        } else {
          used = await this.ai.brink(target);
        }
        if (!used) break; // 放弃 / 脏数据
        // 一次性主动技：发动后体力通常已回到 3，循环条件自然结束。
        if (used.type === 'skillAction') {
          await this.useSkillAction(target, used.name, used.scene || 'brink');
          continue;
        }
        // ★ 两张同花色当【桃】（【龙魂】♥♥）：回复 2 点（两张红牌 +1）
        if (used.viaSkill && Array.isArray(used.cards) && used.cards.length > 1) {
          if (!await this.pairBrink(target, used)) break;
          continue;
        }

        let card = used;
        let asName = null;
        let skillName = null;
        if (used.viaSkill) {
          // 技能按钮转化：{ card, viaSkill:true, conversion, scene:'brink' }
          const conv = used.conversion;
          card = used.card;
          if (!card || !conv ||
              (conv.scenes || []).indexOf('brink') < 0 ||
              !SGS.Cards.matchesFrom(card, conv.from) ||
              !target.canUseAsType(card, 'tao') ||
              !this.conversionCardEntry(target, card.id)) break;
          asName = '桃';
          skillName = SGS.skillNameFor(target, 'brink') || target.skill.name;
        } else if (card.type !== 'tao' && card.type !== 'jiu') {
          break; // 放弃 / 脏数据
        }
        const stillThere = this.conversionCardEntry(target, card.id);
        if (!stillThere) break;
        card = stillThere.card || card;

        // 濒死使用【酒】自救播酒音；转化当【桃】统一按 tao 处理（无素材，静默）
        this.playCardVoice(target, card, asName ? 'tao' : card.type);
        await this.presentCard(card, target, { dest: 'showcase', asName: asName });
        await this.discardConsumed(target, card);
        await this.beforeUseCardSettle(target, card, {
          suit: card.suit, asType: asName ? 'tao' : card.type,
          targets: [target], skillName: skillName || null
        });
        await this.healPlayer(target, 1);
        // ★【真仪·后土】：濒死自救时「一张牌当【桃】」同样消耗标记
        if (typeof target.hook === 'function') {
          await target.hook('onRescueTao', this, target,
            { card: card, asName: asName, skillName: skillName });
        }
        // ★【涯角】：回合外濒死自救使用【桃】/【酒】也触发（先回血再亮牌，
        //   避免弹窗期间角色还停在 0 体力）
        await this.noteCardPlayed(target, card, 'use');
        if (SGS.log) {
          const head = skillName
            ? target.name + ' 发动【' + skillName + '】，将【' + card.name + '】当【桃】自救'
            : target.name + ' 使用【' + card.name + '】自救';
          SGS.log(head + '，体力恢复至 ' +
            Math.max(0, target.hp) + '/' + target.maxHp + '。', 'heal');
        }
        this.ui.render(this);
        await SGS.sleep(300);
        // ★「使用后」：濒死自救的【桃】/【酒】同样结算完毕（目标是自己）
        await this.settleUsedCard(target, card, {
          asType: asName ? 'tao' : card.type, targets: [target]
        });
      }
      // ★ 自救失败 → 向其他角色求【桃】（顺序同桃园结义：当前回合角色起
      //   逆时针）。2v2 里队友会救；1v1 只有一个对手，没有求桃的必要，
      //   因此不做弹窗打扰（原本的自救流程完全不变）。
      if (target.hp <= 0 && !this.over) await this.askOthersForTao(target);

      // 脱离濒死才摸第二张；没救回来（随后阵亡）只触发了「进入」那一次
      if (target.hp > 0 && passive) await passive(this, target, 'leave');
    }

    /**
     * ★ 濒死「可当【桃】使用」的牌：真【桃】直接算；转化的牌必须同时满足
     *   · canUseAsType(card, 'tao') 通过；
     *   · 该技能的转化项明确声明了 brink 场景（如【龙魂】♥ 当【桃】），
     *     避免把「只能在出牌阶段当桃」的技能误用到救援上。
     * @returns {null|{card, asName, skillName}}
     */
    rescueTaoOf(player, card) {
      if (!player || !card) return null;
      if (card.type === 'tao') return { card: card, asName: null, skillName: null };
      if (typeof player.canUseAsType !== 'function' ||
          !player.canUseAsType(card, 'tao')) return null;
      const convs = (player.skill && player.skill.conversions) || [];
      const conv = convs.find((c) => c && c.to === 'tao' &&
        (c.scenes || ['play']).indexOf('brink') >= 0 &&
        (!SGS.Cards.matchesFrom || SGS.Cards.matchesFrom(card, c.from)));
      if (!conv) return null;
      return {
        card: card,
        asName: '桃',
        skillName: conv.skill || (player.skill && player.skill.name) || '技能'
      };
    }

    /**
     * ★ 濒死求桃：濒死角色自救失败后，从当前回合角色起按逆时针依次询问
     *   其他角色是否对其使用【桃】；每张回复 1 点，脱离濒死即停止。
     *   · 非军争：只问同阵营角色（2v2 队友）与「愿意救」的一方 —— 敌人不会救，
     *     1v1 也没有队友，单挑流程与以前完全一致（不弹无意义的窗）。
     *   · ★ 军争：身份互相不知，不能按真实阵营提前跳过 —— 只要有【桃】/ 转化桃 /
     *     救援技能，所有人都走到询问：真人弹面板自己决定，AI 走 ai.saveBrink
     *     按公开信息 + 行为线索推断决定（并记下出桃救援的行为线索）。
     *   · 真人走 ui.waitPick（点一张【桃】→【使用桃】/【不救】），
     *     AI 走 ai.saveBrink。
     */
    async askOthersForTao(target) {
      if (!target || target.hp > 0 || this.over) return;
      if (!this.players || this.players.length <= 2) return;
      await this.waitHandBelowXSettled();   // ★ 和衷结算期间别的角色等候
      const order = this.turnOrderFrom(this.actor || target, true)
        .filter((p) => p && p !== target && !p.dead && !p.isDead());
      if (SGS.log) SGS.log('向其他角色求【桃】（自 ' +
        ((this.actor && this.actor.name) || target.name) + ' 起逆时针）。', 'sys');
      let guard = 0;
      while (target.hp <= 0 && !this.over && guard++ < 3) {
        let acted = false;
        for (const p of order) {
          if (target.hp > 0 || this.over) return;
          if (!p || p.dead || p.isDead()) continue;
          // 敌人不救；★ 军争内奸在除自己与主公外还有别人时会救主公
          // ★ 军争身份互相不知：不再按真实阵营提前跳过 —— 有桃 / 转化 / 技能
          //   的每个人都走到询问（真人弹面板自己决定，AI 走 saveBrink 按推断决定），
          //   否则「直接不问敌方」等于向双方泄露了隐藏身份。
          if (!this.identityMode && !this.willingToRescue(p, target)) continue;
          // ★ 候选 = 真【桃】+ 转化当【桃】的牌（【龙魂】♥ 当【桃】）。
          //   「转化的桃就是桃」：救援时一律按【桃】结算，回 1 点体力。
          const pool = this.conversionCardPool(p);
          const usable = pool.some((c) => !!this.rescueTaoOf(p, c));
          // ★ 技能救援（【锦织】当【桃】）：手里没有实体【桃】也能救，
          //   别因为 usable 为假就跳过这个人。
          const skillRescue = (typeof p.hook === 'function')
            ? !!(await p.hook('canRescueOthers', this, target)) : false;
          if (!usable && !skillRescue) continue;

          // ★ 技能救援优先（代价是弃同色牌 + 摸一张，不必动手里留着救命的桃）：
          //   技能自己询问 + 支付 + 给濒死者回 1 点；返回 true = 已救。
          if (skillRescue) {
            const done = await p.hook('rescueOthers', this, target);
            if (done) {
              // ★ 军争行为线索：技能救援 = 倾向同阵营
              this.noteIdentityTell(p, target, 'ally', 2);
              this.ui.render(this);
              await SGS.sleep(320);
              acted = true;
              continue;
            }
          }

          let card = null;
          if (SGS.isDecider(p) && this.ui && typeof this.ui.waitPick === 'function') {
            const picked = await this.ui.waitPick(p, this, {
              hint: '【濒死求桃】' + target.name + ' 濒死，可用【桃】或转化当【桃】的牌救他；' +
                '也可以用右下技能按钮（如【后土】『一张牌当【桃】』）发动转化。',
              confirmLabel: '使用桃', cancelLabel: '不救',
              allowEquip: true,
              filter: (c) => !!this.rescueTaoOf(p, c),
              rejectHint: '只能用【桃】（或技能转化当【桃】的牌）救援。',
              // ★ 技能按钮：与濒死自救同一块面板，点【真仪】这类
              //   「一张牌当【桃】」的转化技也能救别人（返回
              //   { card, viaSkill, conversion, scene:'brink' }）。
              skillScene: 'brink', skillNeed: 'tao'
            });
            const chosen = (picked && typeof picked === 'object')
              ? (picked.card || (picked.cards && picked.cards[0]) || null) : null;
            if (chosen) {
              card = chosen;
            } else if (picked) {
              const entry = this.conversionCardEntry(p, picked);
              card = entry ? entry.card : null;
            }
          } else if (this.ai && typeof this.ai.saveBrink === 'function') {
            card = this.ai.saveBrink(p, target);
          }
          const used = card ? this.rescueTaoOf(p, card) : null;
          if (!used) continue;

          this.playCardVoice(p, used.card, 'tao');
          await this.presentCard(used.card, p, {
            dest: 'showcase',
            asName: used.asName,
            note: used.asName ? null : '濒死求桃'
          });
          await this.discardConsumed(p, used.card);
          await this.beforeUseCardSettle(p, used.card, {
            suit: used.card.suit, asType: 'tao', targets: [target],
            skillName: used.skillName || null
          });
          await this.healPlayer(target, 1);
          // ★ 军争行为线索：出【桃】救回濒死者 = 倾向同阵营（AI 据此推断身份）
          this.noteIdentityTell(p, target, 'ally', 2);
          // ★【真仪·后土】（张琪瑛）：这样用掉的那张「牌当【桃】」消耗标记
          if (typeof p.hook === 'function') {
            await p.hook('onRescueTao', this, target, used);
          }
          // ★【涯角】：回合外对别人使用【桃】救援同样触发（牌已离手，先结算回血）
          await this.noteCardPlayed(p, used.card, 'use');
          if (SGS.log) {
            const head = used.skillName
              ? p.name + ' 发动【' + used.skillName + '】，将【' +
                used.card.name + '】当【桃】对 ' + target.name + ' 使用'
              : p.name + ' 对 ' + target.name + ' 使用【桃】';
            SGS.log(head + '，' + target.name + ' 体力恢复至 ' +
              Math.max(0, target.hp) + '/' + target.maxHp + '。', 'heal');
          }
          this.ui.render(this);
          await SGS.sleep(320);
          // ★「使用后」：对别人使用的【桃】也结算完毕（目标是濒死者）
          await this.settleUsedCard(p, used.card, {
            asType: 'tao', targets: [target]
          });
          acted = true;
        }
        if (!acted) break;
      }
      if (target.hp > 0 && SGS.log) {
        SGS.log(target.name + ' 脱离濒死状态。', 'heal');
      }
    }

    /**
     * ⑤ 弃牌阶段：手牌数超过当前体力时，弃到等于体力值。
     * ★【藏拙】：若本回合没用过锦囊牌，锦囊牌（含延时锦囊）不计入手牌上限。
     *   这里按「有效张数 = 手牌 - 免计张数」算 need。
     * ★ 弃牌阶段只发起一次弃牌（适用所有角色）：弃牌途中「手牌数小于 X 后」
     *   的补牌技能（典型是张春华【伤逝】：X = 已损失体力）会立刻把牌摸回来，
     *   若弃完再判一次 over()，就会「弃一张 → 摸回一张 → 再弃」无限循环
     *   （用户实测：1 体力 2 张牌，弃 1 张触发伤逝回到 2 张，永远弃不完）。
     *   一次弃牌必然达标：need 只按计入上限的牌计算，waitDiscard 把免计牌
     *   置灰不可选，AI 的 pickDiscards 也已按同一口径优先弃非免计牌。
     */
    async phaseDiscard(p) {
      // ★【琴音】（神周瑜）：本阶段弃置的手牌计数（阶段开始清零）
      if (p) p.discardPhaseHandCount = 0;
      // ★【克己】（吕蒙）：本回合出牌阶段未使用 / 打出过【杀】→ 可以跳过弃牌阶段。
      //   每次询问（用户口径：不自动）—— 真人弹「是否跳过」，AI 走默认同意。
      if (p && !p.dead && typeof p.hasSkill === 'function' &&
          p.hasSkill('克己') && !p.kejiShaUsed) {
        const skip = await this.askOptional(p, {
          name: '克己',
          desc: '【克己】：本回合你未使用或打出过【杀】，是否跳过弃牌阶段？',
          yes: '跳过弃牌阶段', no: '正常弃牌'
        });
        if (skip) {
          if (SGS.log) SGS.log(p.name + ' 发动【克己】，跳过弃牌阶段。', 'sys');
          this.ui.render(this);
          return;
        }
      }
      const exempt = (c) => (typeof p.hook === 'function')
        ? !!p.hook('handLimitExempt', c) : false;
      const effective = () => p.hand.filter((c) => !exempt(c)).length;
      const limit = p.handLimit;
      const over = () => Math.max(0, effective() - limit);
      // ★【藏拙】/【洛神】这类「某些牌不计入手牌上限」的锁定效果：手里确实
      //   有免计牌时播一次技能大字。技能名按角色实际拥有的技能取，
      //   不能写死藏拙 —— 甄宓【洛神】获得的牌同样免计。
      if (p.hand.some(exempt) && typeof p.hasSkill === 'function') {
        if (p.hasSkill('藏拙')) this.announceSkill(p, '藏拙');
        else if (p.hasSkill('洛神')) this.announceSkill(p, '洛神');
      }
      if (over() === 0) {
        if (SGS.log) SGS.log(p.name + '【弃牌阶段】手牌未超限，无需弃牌。');
        return;
      }
      if (SGS.log) {
        const free = p.hand.length - effective();
        SGS.log(p.name + '【弃牌阶段】需弃置 ' + over() + ' 张（手牌上限 ' +
          limit + ' 张 = 体力 ' + p.hp + ' + 技能加成 ' +
          (limit - p.hp) + (free ? '；' + free + ' 张牌不计入上限' : '') + '）。');
      }

      // ★ 只发起一次弃牌：need 在交互前定死，弃完不再复查是否仍超限。
      const need = over();
      let ids;
      if (SGS.isDecider(p) && this.ui && typeof this.ui.waitDiscard === 'function') {
        // skip：把「不计入上限」的牌（藏拙的锦囊）置灰，保证这一次选出的
        // 牌一定能让有效张数降到上限以内。
        ids = await this.ui.waitDiscard(p, need, this, { skip: exempt });
      } else {
        ids = this.ai.pickDiscards(p, need);
        await SGS.sleep(320);
      }

      // ★ 弃掉的牌一次性全部亮出：玩家侧多张飞牌同时起飞、同时落地，
      //   展示区一次性让位，落地后才统一进弃牌堆 —— 不再一张张串行蹦。
      //   AI 手牌不可见，自动退化成原来的逐张亮出；展示区标签条数不变。
      //   图片下方标「弃置」，展示区保留到本角色回合结束才清空。
      const cards = (ids || []).map((id) => p.hand.find((c) => c.id === id)).filter(Boolean);
      if (!cards.length) {
        if (SGS.log) SGS.log(p.name + '【弃牌阶段】未弃置手牌。', 'sys');
        this.ui.render(this);
        return;
      }
      await this.presentCards(cards, p, {
        dest: 'showcase', note: '弃置',
        from: p.isHuman ? undefined : 'hero'
      });
      for (const card of cards) {
        const entry = await this.discardConsumed(p, card, { discard: true });
        // ★【琴音】：只统计本阶段实际弃置的手牌
        if (entry) p.discardPhaseHandCount = (p.discardPhaseHandCount || 0) + 1;
      }
      if (SGS.log) {
        SGS.log(p.name + ' 弃置 ' + cards.length + ' 张：' +
          (cards.map((c) => c.name).join('、') || '无') + '。');
      }
      // ★ 弃牌会让手牌跌破 X，可能触发【伤逝】询问：等它结算完再结束弃牌阶段，
      //   否则回合已经往下走、询问面板还挂着，答案回来时牌局已经换了阶段。
      if (typeof this.handBelowXSettled === 'function') {
        await this.handBelowXSettled();
      }
      this.ui.render(this);
      // ★「弃牌阶段结束时」（【神周瑜·琴音】）：本阶段弃牌结算完后触发
      if (p && !p.dead && typeof p.hook === 'function') {
        await p.hook('onDiscardPhaseEnd', this, p);
      }
    }

    // ⑥ 结束阶段：酒加成只在本回合有效，过期作废；展示区留到回合真正结束再清
    async phaseEnd(p) {
      p.jiuBuff = false;
      // ★【咆哮】：「你本回合下一次使用【杀】」——回合结束就失效，不带到下个回合
      p.paoxiaoStack = 0;
      // ★【诈降】：「你本阶段」的红杀强化 / 出杀次数加成，出牌阶段结束即失效
      p.zhaXiangActive = false;
      p.zhaXiangExtraSha = 0;
      // ★ 结束阶段主动技（【闭月】：结束阶段摸一张 / 没手牌时摸两张）
      if (p && typeof p.hook === 'function' && !p.dead) {
        await p.hook('onEnd', this);
      }
      if (SGS.log) SGS.log(p.name + '【结束阶段】结束。');
    }

    /**
     * ★ 军争击杀奖惩（在阵亡者弃牌之后、胜负判定之前结算）：
     *   · 任意角色击杀反贼（含反贼之间互杀）→ 击杀者立即摸三张牌；
     *   · 主公击杀忠臣 → 主公弃置全部手牌及装备区的牌（不含判定区）。
     * 击杀者 = 造成致命伤害的来源；无来源 / 来源已阵亡 / 自伤均不触发。
     */
    async settleIdentityDeath(player, killer) {
      if (!this.identityMode || !player || !SGS.Junzheng) return;
      const validKiller = !!(killer && killer !== player && !killer.dead);
      if (!validKiller) return;
      if (player.identity === 'rebel') {
        if (SGS.log) {
          SGS.log(killer.name + ' 击杀了反贼 ' + player.name +
            '，立即摸三张牌。', 'sys');
        }
        await this.drawCards(killer, 3);
        return;
      }
      if (player.identity === 'loyal' && killer.identity === 'lord') {
        const entries = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
          ? SGS.Zones.disposable(killer) : [];
        const cards = entries.map((e) => e.card).filter(Boolean);
        if (SGS.log) {
          SGS.log(killer.name + '（主公）击杀了忠臣 ' + player.name +
            '，须弃置全部手牌及装备区的 ' + cards.length + ' 张牌。', 'sys');
        }
        if (!cards.length) return;
        if (typeof this.presentCards === 'function') {
          await this.presentCards(cards, killer, {
            dest: 'showcase', note: '误杀忠臣弃置',
            from: killer.isHuman ? undefined : 'hero'
          });
        }
        for (const card of cards) {
          if (this.over || this.aborted || killer.dead) break;
          await this.discardConsumed(killer, card, { discard: true });
        }
        this.ui.render(this);
      }
    }

    /**
     * ★ 军争胜负判定：满足任一阵营胜利条件时记下结果并返回 true。
     * 具体条件见 SGS.Junzheng.evaluateWinner（纯函数，可单测）。
     */
    checkIdentityWin() {
      if (!this.identityMode || !SGS.Junzheng) return false;
      const res = SGS.Junzheng.evaluateWinner(this.players);
      if (!res) return false;
      this.identityWinner = res;
      return true;
    }

    /**
     * 阵亡弃置：手牌 / 装备区 / 判定区的牌一次性全部进弃牌堆，
     * 展示区只给一条「XX阵亡弃置」描述，不逐张飞牌；之后才结算胜负。
     */
    async onDeath(player, killer) {
      // ★ 打上「已阵亡」标记：isDead() 只等价于 hp<=0（濒死阶段也算），
      //   但【伤逝】这类「手牌数小于 X」的复查必须区分「濒死前」与「真死」，
      //   否则阵亡弃置后还会再摸牌。
      player.dead = true;
      // ★ 阵亡语音：只在这里触发（濒死被桃/酒救回不会走到本方法）。
      //   假 UI（headless 自测）没有 playDeathVoice 时静默跳过。
      if (this.ui && typeof this.ui.playDeathVoice === 'function') {
        this.ui.playDeathVoice(player);
      }
      // ★ 军争：非主公身份在阵亡时亮出（主公身份开局即公开）
      if (this.identityMode) {
        player.identityRevealed = true;
        if (SGS.log && SGS.Junzheng) {
          SGS.log(player.name + ' 阵亡，身份亮出：' +
            SGS.Junzheng.roleName(player.identity) + '。', 'turn');
        }
      }
      const zoneEntries = SGS.Zones.list(player);
      const cards = zoneEntries.map((e) => e.card).filter(Boolean);
      // ★【行殇】：阵亡角色**手牌 + 装备区**的牌（不含判定区）记在
      //   dead.deathCards —— 阵亡弃置后由其他角色的 onOtherDeath 认领。
      player.deathCards = zoneEntries
        .filter((e) => e.zone === 'hand' || e.zone === 'equip')
        .map((e) => e.card).filter(Boolean);
      player.hand = [];
      player.delayed = [];
      if (player.equips && SGS.EQUIP_SLOTS) {
        SGS.EQUIP_SLOTS.forEach((s) => { player.equips[s.key] = null; });
      }
      cards.forEach((c) => this.deck.discard(c));
      if (this.ui && typeof this.ui.showDeathDiscard === 'function') {
        this.ui.showDeathDiscard(player, cards);
      } else if (this.ui && typeof this.ui.showTableCard === 'function' && cards.length) {
        cards.forEach((c) => this.ui.showTableCard(c, null, player.name + '阵亡弃置'));
      }
      if (SGS.log) {
        SGS.log(player.name + ' 阵亡，弃置其手牌、装备区与判定区的全部 ' +
          cards.length + ' 张牌。', 'dmg');
      }
      this.ui.render(this);
      // ★ 军争奖惩：击杀反贼摸三张牌；主公击杀忠臣弃置全部手牌与装备区牌。
      if (this.identityMode) {
        await this.settleIdentityDeath(player, killer || null);
      } else if (this.mode === '2v2') {
        const mate = this.teammatesOf(player, true)[0];
        if (mate) {
          if (SGS.log) {
            SGS.log(player.name + ' 阵亡，同阵营的 ' + mate.name + ' 摸一张牌。', 'sys');
          }
          await this.drawCards(mate, 1);
        }
      } else if (this.ddzMode && player.role === 'farmer') {
        const mate = this.teammatesOf(player, true)[0];
        if (mate && typeof mate.hook === 'function') {
          await mate.hook('onMateDeath', this, player);
        }
      }
      // ★ 阵亡通知（角色技能）：
      //   · 死者自己 hook('onSelfDeath')：清理自己挂在别人身上的标记等
      //     （【魔吕布·狂魔】）
      //   · 其他存活角色 hook('onOtherDeath', game, dead, killer)：
      //     【魔吕布·狂魔】「狂」角色死亡后重新指定、击杀者获得其所有「炁」；
      //     胜负已定（这一死直接结束对局）时不再触发重新指定。
      if (!this.over && !this.aborted) {
        const list = Array.isArray(this.players) ? this.players : [];
        if (player.skill && typeof player.skill.onSelfDeath === 'function') {
          try { await player.hook('onSelfDeath', this, killer || null); } catch (e) { /* 忽略 */ }
        }
        const willEnd = this.identityMode
          ? !!(SGS.Junzheng && typeof SGS.Junzheng.evaluateWinner === 'function' &&
              SGS.Junzheng.evaluateWinner(list.length ? list : [player]))
          : this.teamMode
            ? (typeof this.wipedTeam === 'function' && !!this.wipedTeam())
            : (list.filter((x) => x && !x.dead).length <= 1);
        if (!willEnd) {
          // ★ 同一时机多名角色（曹丕【行殇】/ 魔吕布【狂魔】等）：从当前回合角色起逆时针
          for (const q of this.sameTimingOrder()) {
            if (!q || q === player || q.dead) continue;
            if (!q.skill || typeof q.skill.onOtherDeath !== 'function') continue;
            try { await q.hook('onOtherDeath', this, player, killer || null); }
            catch (e) { /* 忽略 */ }
          }
        }
      }
      // 展示区入场动画约 350ms；播完后再等 1 秒才结算胜负
      await SGS.sleep(350);
      await SGS.sleep(1000);
    }

    /**
     * ★ 游戏内重开 / 中途退出：只中止主循环，不做任何结算。
     *   等待中的询问由 UI 侧释放（ui.restartGame 先 resolve 掉 pending），
     *   否则主循环会永远挂在那个 await 上。各阶段 / 结算函数里的
     *   `if (this.over) return` 会保证后续流程立刻退出。
     */
    abandon() {
      this.over = true;
      this.aborted = true;
      if (this._identityOverTimer) {
        clearTimeout(this._identityOverTimer);
        this._identityOverTimer = null;
      }
    }

    gameOver(winner) {
      this.over = true;
      // 无来源伤害（如【闪电】）致人死亡时，从存活角色里推胜负方
      if (!winner || (typeof winner.isDead === 'function' && winner.isDead())) {
        winner = (this.players || []).find((p) => p && !p.isDead()) || winner;
      }
      let win;
      if (this.identityMode) {
        let res = this.identityWinner;
        if (!res && SGS.Junzheng) res = SGS.Junzheng.evaluateWinner(this.players);
        this.identityWinner = res || { camp: '', label: '无人', winner: null };
        const myCamp = (SGS.Junzheng && this.human)
          ? SGS.Junzheng.campOf(this.human.identity) : '';
        win = !!(res && myCamp && res.camp === myCamp);
        if (SGS.log) {
          SGS.log('🎉 对局结束：' + (res ? res.label : '无人') + ' 阵营获胜。', 'turn');
        }
        // ★ 军争：结算界面延迟 2 秒弹出；期间亮出所有角色身份，让玩家看清全场身份。
        (this.players || []).forEach((p) => { if (p) p.identityRevealed = true; });
        try { if (this.ui && typeof this.ui.render === 'function') this.ui.render(this); }
        catch (e) { /* 渲染失败不影响结算 */ }
        const self = this;
        const delay = (SGS.Junzheng && typeof SGS.Junzheng.OVER_DELAY_MS === 'number')
          ? SGS.Junzheng.OVER_DELAY_MS : 2000;
        const show = () => {
          self._identityOverTimer = null;
          if (self.aborted) return;
          self.ui.showGameOver(win, self);
        };
        if (delay > 0 && typeof setTimeout === 'function') {
          this._identityOverTimer = setTimeout(show, delay);
        } else {
          show();
        }
        return;
      }
      if (this.teamMode) {
        // ★ 2v2：胜负看阵营 —— 自己所在阵营还有活人就算赢（此时对方已全灭）。
        const myTeam = this.human && this.human.team;
        win = !!myTeam && this.teamAlive(myTeam) && !this.teamAlive(myTeam === 'A' ? 'B' : 'A');
      } else {
        win = !!(winner && winner.isHuman);
      }
      if (SGS.log) {
        // 同样只写角色名（联机两端共用一份记录）
        const winnerText = this.ddzMode
          ? (win
              ? SGS.ddzRoleName(this.human && this.human.role)
              : SGS.ddzRoleName(this.human && this.human.role === 'landlord'
                  ? 'farmer' : 'landlord'))
          : this.teamMode
            ? (SGS.teamName(win ? this.human.team : (this.human.team === 'A' ? 'B' : 'A')))
            : ((winner && winner.name) || '无人');
        SGS.log('🎉 对局结束：' + winnerText + ' 获胜。', 'turn');
      }
      this.ui.showGameOver(win, this);
    }
  }

  SGS.Game = Game;
})(typeof window !== 'undefined' ? window : globalThis);
