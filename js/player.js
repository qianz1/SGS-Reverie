/**
 * player.js
 * 玩家 / AI 共用实体：体力、手牌、回合状态，并把技能钩子分发到角色文件。
 * 默认规则集中在这里，角色文件只覆盖自己想改的部分。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  /**
   * ★ 护甲上限（2026-12-30 新机制）：每名角色的护甲值最多 5 点。
   *   护甲：当有护甲的角色因「受到伤害」而「体力变化时」，改为扣减等量的
   *   护甲值（不打断伤害结算流程，只影响体力变化事件）；护甲不够的部分
   *   才扣体力。绝情（失去体力）不走护甲。
   */
  if (typeof SGS.ARMOR_MAX !== 'number') SGS.ARMOR_MAX = 5;

  /** 不带技能时的默认规则 */
  const DEFAULT_HOOKS = {
    shaLimit(player, defaultLimit) {
      return defaultLimit; // 每回合限 1 张杀
    },
    asSha(player, card) {
      return SGS.Cards.isSha(card.type);   // 普通杀 / 火杀 / 雷杀
    },
    asShan(player, card) {
      return card.type === 'shan';
    },
    /** 手牌上限的加成（【绝境】等锁定技覆盖；默认 0 = 上限等于当前体力） */
    handLimitBonus(player, base) {
      return base;
    },
    /** 这张手牌是否「不计入手牌上限」（【藏拙】：未用锦囊时锦囊牌不计入） */
    handLimitExempt(player, card) {
      return false;
    },
    /** 虚拟防具：装备区没有防具时视为装备的防具 spec（【八阵】→ 八卦阵） */
    virtualArmor(player) {
      return null;
    },
    /** 该角色使用的【无懈可击】是否不可被响应（【看破】） */
    wuXieUnrespondable(player) {
      return false;
    },
    /**
     * ★ 这张牌能否指定该角色为目标（【空城】：没有手牌时不能成为【杀】或
     *   【决斗】的目标）。由 Game.listTargets() 对每个候选角色询问，
     *   返回 true = 从候选池里排除该角色（被动技能，锁定技）。
     * @param {object} game
     * @param {object} user  使用这张牌的角色
     * @param {object} card  正在使用的牌（可能是虚拟牌）
     * @param {string} asType 实际当作的牌型（【杀】家族为 'sha' / 'huosha' / 'leisha'）
     */
    cannotBeTarget(player, game, user, card, asType) {
      return false;
    },
    /**
     * ★ 手牌数**归零的那一刻**（使用 / 弃置 / 被拆 / 技能弃牌…任意来源）。
     * 由 Game 在 Player.removeCard 收口回调里触发，只用于**表现层**：
     * 【空城】这类「没有手牌时生效」的锁定技在这里播技能大字 / 语音。
     * 判定本身仍走 cannotBeTarget，不受这里影响。
     * 参数顺序：经 player.hook() 分发，第一个参数恒为玩家本人。
     */
    onHandEmpty(player, game) {
      return undefined;
    },
    /** 出牌阶段每使用一张牌后触发（【渐营】：与上一张同花色/点数则直接摸牌） */
    onPlayCard(game, player, current, previous) {
      return undefined;
    },
    /**
     * ★ 开局一次性钩子（构造对局末尾同步调用，不需要 await）：
     *   给「游戏开始时获得标记」类技能（张琪瑛【法箓】）一个入口。
     */
    onGameStart(player, game) {
      return undefined;
    },
    /**
     * ★ 开局「需要询问玩家」的一次性钩子（戏志才【先辅】：选一名其他角色）。
     *   与 onGameStart 分工：onGameStart 在建局构造函数里**同步**跑（那时界面
     *   还没绑定），这个在 Game.run() 真正开局时 await 调用，可以弹面板。
     */
    async onGameStartAsk(player, game) {
      return undefined;
    },
    /**
     * ★「你的牌因弃置而置入弃牌堆后」（张琪瑛【法箓】）。
     *   只统计**弃置**：使用 / 打出的牌不算 —— 由 Game 在真正弃置的入口
     *   调用（discardConsumed 传 { discard: true }，以及拆桥 / 寒冰剑等直接
     *   进弃牌堆的地方）。
     * @param {Array} cards 这一次一起被弃置的牌
     */
    onCardsDiscarded(player, game, cards) {
      return undefined;
    },
    /**
     * ★「你造成伤害时」的追加点数（张琪瑛【真仪·玉清】）——「造成伤害时」：
     *   与【古锭刀】、破军（shaDamageAmp）、狂魔（damagePairAmp）同一时机；
     *   「受到伤害时」的【藤甲】火焰 +1 在它之后结算（2026-12-29 口径）。
     *   返回正数表示加伤。
     *   参数经 player.hook 分发：(player, game, target, dmgType, opts)。
     */
    damageAmp(player, game, target, dmgType, opts) {
      return 0;
    },
    /**
     * ★ 【杀】指定目标后（【徐盛·破军】等）：目标已确定（含大乔【流离】
     *   转移后的最终目标）、牌尚未进入闪 / 防具判定前调用。
     * 参数：(owner=self, game, target, card, opts)
     */
    async onShaTargeted(player, game, target, card, opts) {
      return undefined;
    },
    /**
     * ★ 来源用【杀】造成伤害时的额外加伤（【徐盛·破军】）：
     *   返回正整数表示这次伤害 +N（在【白银狮子】减伤之前叠加）。
     *   初始伤害与铁索传导伤害都带 opts.sha，因此传导目标也逐个判定。
     */
    shaDamageAmp(player, game, target, opts) {
      return 0;
    },
    /**
     * ★ 某角色「使用【桃】救人 / 自救」成功后（张琪瑛【真仪·后土】消耗标记）。
     * used = { card, asName, skillName }（转化当【桃】时 asName 为 '桃'）。
     */
    onRescueTao(player, game, target, used) {
      return undefined;
    },
    /**
     * ★ 自己使用的【杀】被其他角色的【闪】抵消后触发（【咆哮】累计加伤）。
     * 由 Game.useSha() 在「闪生效且这次杀没有造成伤害」之后调用。
     * 注意参数顺序：经 player.hook() 分发，第一个参数恒为玩家本人。
     */
    onShaDodged(player, game, target, res) {
      return undefined;
    },
    /**
     * ★【杀】造成伤害时追加的伤害点数（在【古锭刀】同一时点结算）。
     * 返回正数表示加伤并已被消耗；【咆哮】在这里把累计的 +1 一次性用完。
     */
    consumeShaDamageBonus(player, game, target) {
      return 0;
    },
    /**
     * ★这张【杀】需要目标打出几张【闪】才算抵消（【无双】：2 张）。
     * 由 Game.useSha() 询问，缺省 1 张；逐张询问、逐张结算。
     */
    shaShanCount(player, game, target, card) {
      return 1;
    },
    /**
     * ★与这名角色【决斗】时，对手每次需要连续打出几张【杀】（【无双】：2 张）。
     * 由 Tricks.resolveDuel() 在每一轮开始时询问「上一手出杀的一方」，
     * 缺省 1 张；只约束对手，不会让技能持有者自己多出杀。
     */
    duelRespondCount(player, game, responder) {
      return 1;
    },
    /**
     * ★「每回合限一次」的额外伤害点数（【无双】：对手这一手没打出【杀】/【闪】时 +1）。
     * 调用方已经判断过「其未使用或打出【杀】或【闪】」，角色技能只负责
     * 「每回合限一次」的记账：返回 1 = 这次吃到加成并已记在本回合名下。
     * ★ 只在真的即将造成伤害时调用 —— 被【闪】抵消、被【寒冰剑】防止伤害
     *   都不会消耗这一回合的一次。
     * @param {string} kind 'sha'（【杀】）| 'duel'（【决斗】）
     */
    extraDamageOncePerTurn(player, game, target, kind) {
      return 0;
    },
    /**
     * ★自己使用的【杀】对一名其他角色**造成了伤害**后触发（【利驭】）。
     * 被【闪】完全抵消、被【寒冰剑】防止伤害都不会触发；目标已阵亡也不触发。
     */
    onShaHit(player, game, target, info) {
      return undefined;
    },
    /**
     * ★结束阶段（【闭月】）：Game.phaseEnd() 里 await 调用，可以挂载摸牌等
     * 需要动画的流程；此时展示区尚未清空、回合尚未交给下家。
     */
    /**
     * ★「弃牌阶段结束时」（【神周瑜·琴音】）：本阶段实际弃置的手牌数
     *   记在 player.discardPhaseHandCount（Game.phaseDiscard 维护并清零）。
     *   仅在本阶段有弃牌时调用，结算完再进入结束阶段。
     */
    async onDiscardPhaseEnd(player, game) {
      return undefined;
    },
    onEnd(game, player) {
      return undefined;
    },
    /**
     * ★「回合开始时」（【吴苋·穆荫】等）：Game.runTurn 在翻面跳过判断之后、
     *   六个阶段遍历之前对当前回合角色调用（p.hook('onTurnStart', this)）。
     */
    async onTurnStart(player, game) {
      return undefined;
    },
    /**
     * ★ 阶段替换（【吴苋·贵相】）：Game.runTurn 每进入一个阶段前询问，
     *   参数为 (game, 原阶段 key, index)，index = 本阶段之前**实际进行**的
     *   阶段数（0 基；被跳过的阶段不计入、额外阶段计入，本阶段实际序号 =
     *   index + 1）。返回要执行的阶段 key（如返回 'play' 则本阶段直接执行
     *   出牌阶段；被跳过的阶段不会调用本钩子）。默认原样返回。
     */
    replacePhaseKey(player, game, key, index) {
      return key;
    },
    /**
     * ★【杀】是否无视距离限制（【诈降】：本阶段使用红色【杀】无距离限制）。
     * 由 Game.listTargets() 计算【杀】的合法距离时询问；
     * 返回 true → 这张【杀】可以指定全场任意角色。
     */
    shaIgnoreDistance(player, game, card, asType) {
      return false;
    },
    /**
     * ★ 距离修正：**其他角色计算与「你」的距离**时额外加多少（【飞影】+1）。
     * 由 Game.distance() 在坐骑（+1 马 / -1 马）之后叠加，锁定技不询问。
     * @param {object} player 技能持有者（被算距离的一方）
     * @param {object} from   发起计算的对方
     */
    distanceToMe(player, from) {
      return 0;
    },
    /**
     * ★ 距离修正：**你计算与别人的距离**时减多少（与 distanceToMe 对称，
     * 目前没有角色使用，留作「马术」这类 -1 技能的接入点）。
     * @param {object} player 技能持有者（发起计算的一方）
     * @param {object} to     被计算的目标
     */
    distanceFromMe(player, to) {
      return 0;
    },
    /**
     * ★这张【杀】是否「不能被【闪】响应」（【诈降】的红色【杀】）。
     * Game.useSha() 在询问【闪】之前先问；返回 true 直接命中，
     * 连【八卦阵】这类虚拟【闪】也不再询问。
     */
    shaNoDodge(player, game, target, card) {
      return false;
    },
    /**
     * ★ 回合外「使用或打出手牌」后触发（【涯角】）。
     * how = 'use'（使用）| 'play'（打出）；只在 game.actor !== player 时调用，
     * 且调用时这张牌已经离手、进了弃牌堆。
     */
    onCardPlayedOutOfTurn(game, player, card, how) {
      return undefined;
    },
    /**
     * 每次受到伤害后触发，count = 本回合第几次（【矢北】第一次回血、此后每次失血）。
     * ★ 时机：**濒死 / 阵亡结算之后**（被这一下打进濒死要先求桃，救回来才触发；
     *   阵亡则不触发）；在「造成伤害后」（onDamageDealt）之后，与 onOtherDamaged
     *   同属「受到伤害后」这一时机，按 Game.sameTimingOrder() 从当前回合角色起
     *   逆时针依次结算。见 Game.damage()。
     */
    onDamaged(game, player, count, info) {
      return undefined;
    },
    /** 【火攻】对目标造成伤害后触发（【火计】观看牌数递减） */
    onHuogongDamage(game, player) {
      return undefined;
    },
    /** 【铁索连环】可额外指定的目标数（【连环】+1 → 最多 3 名） */
    chainTargetBonus(player) {
      return 0;
    },
    /** 即将造成的伤害是否改为「失去体力」（【绝情】：锁定技） */
    damageAsLoss(player, target, amount, dmgType, opts) {
      return false;
    },
    /**
     * ★ 失去装备区里的一张牌后触发（【枭姬】）。与【白银狮子】回血同一入口，
     *   覆盖「被拆 / 被牵 / 被弃 / 被同槽新装备替换」全部路径。
     */
    async onEquipLost(player, game, card) {
      return undefined;
    },
    /**
     * ★ 判定牌生效前的改判（【鬼才】）。由 SGS.Judge.run() 在「亮出判定牌」
     *   之后、结算效果之前按座次逐个角色询问；返回新的判定牌（已从原区域
     *   打出）表示改判，返回 null / 同一张牌表示不干预。
     * @param {object} judged 被判定（承受判定结果）的角色
     * @param {object} ctx    { reason, judged, player, card, color }
     */
    async modifyJudge(player, game, judged, card, ctx) {
      return null;
    },
    /**
     * ★「失去体力后」（失去体力事件流程末段；【诈降】）：
     *   由 Game.loseHp / Game.damage 的绝情 asLoss 分支**直接调** skill.onHpLost，
     *   签名 (game, player, amount, info)；调用时机在体力变化事件（onHpChanged）
     *   与**濒死结算之后**，本人已阵亡 / 对局结束不触发（2026-12-29 口径）。
     *   一次失去多点只结算一次；【伤逝】改走 onHandBelowX。
     */
    onHpLost(game, player, amount, info) {
      return undefined;
    },
    /** 手牌数小于 X 后触发（【伤逝】：X = 已损失体力值，摸至 X 张） */
    onHandBelowX(player, game) {
      return undefined;
    },
    /**
     * ★ 手牌数**变为 1** 的那一刻（【和衷】）。
     * 与 onHandEmpty 同一条收口（Player.removeCard → Game 的延后队列），
     * 只是「恰好剩一张」这个时刻。参数顺序：经 player.hook() 分发，
     * 第一个参数恒为玩家本人。
     */
    onHandOne(player, game) {
      return undefined;
    },
    /**
     * ★ 这张牌「多结算几次」（【和衷】：本回合已选过的「大于 X」/「小于 Y」
     *   两个方向各能多结算一次）。
     * 由 Tricks.use() 在结算效果之前询问；返回**额外轮数**：
     *   0 = 正常 1 轮；1 = 再跑一轮；2 = 点数同时满足两条 → 再跑两轮
     *   （合计 3 次）。true / false 仍兼容为 1 / 0。
     * 记账（哪个方向已用掉）由角色自己负责。
     */
    extraTrickResolve(player, game, card) {
      return 0;
    },
    /**
     * ★「你的判定牌生效后」（【天妒】）：返回 true = 这张判定牌改由 judged
     *   获得（不再进弃牌堆）。技能自己负责把牌放进手牌（可用 presentCard）。
     * 由 Judge.run() 在「判定结果确定、展示区标记之后」「弃置之前」询问。
     * @param {object} ctx { reason, effective, color }
     */
    async onJudgeCard(player, game, card, ctx) {
      return false;
    },
    /**
     * ★「其他角色的判定牌生效后」（【颂威】）：Judge.run() 在判定牌生效后、
     *   弃置之前对其他存活角色逐个调用（与是否 keepCard 无关 —— 【洛神】
     *   这类保留判定牌的判定同样会触发）。是否限定势力 / 颜色由技能自己判。
     * @param {object} judged 进行判定的角色
     * @param {object} card   最终判定牌
     * @param {object} ctx    { reason, effective, color }
     */
    async onOtherJudgeCard(player, game, judged, card, ctx) {
      return undefined;
    },
    /**
     * ★「其他角色受到伤害后」（【先辅】【威仪】）：Game.damage() 在目标这一下
     *   「受到伤害后」的时机里（濒死 / 阵亡结算之后、造成伤害后之后），按
     *   Game.sameTimingOrder() 从当前回合角色起逆时针依次结算 —— 轮到受伤者
     *   本人调 onDamaged，轮到其他存活角色调本钩子；不会因为目标施加过【先辅】
     *   伤害而再次触发（那种伤害带 opts.xianfu，源头不再广播）。
     * @param {object} target 受伤的角色
     * @param {number} amount 本次实际伤害点数
     * @param {object} info   { source, dmgType }
     */
    async onOtherDamaged(player, game, target, amount, info) {
      return undefined;
    },
    /**
     * ★「其他角色回复体力后」（【先辅】）：回复体力事件流程末段 —— 由
     *   Game.healPlayer() 在体力变化事件（onHpChanged 抚宁）**之后**按
     *   Game.sameTimingOrder() 逐个 await，amount = 实际回复的点数；
     *   hp ≤ 0 的濒死抢救中途不通知（2026-12-29 口径）。
     */
    onOtherHealed(player, game, target, amount) {
      return undefined;
    },
    /**
     * ★「你造成伤害后」（【穿屋】）：Game.damage() 在「造成伤害后」时机调用 ——
     *   扣血 + 濒死 / 阵亡结算之后、**「受到伤害后」（onDamaged / onOtherDamaged）
     *   之前**，参数 (player, game, target, amount, info)。
     */
    async onDamageDealt(player, game, target, amount, info) {
      return undefined;
    },
    /** ★「回合结束」（【穿屋】：直到回合结束的效果在此解除），所有角色都收 */
    onTurnEnded(player, game) {
      return undefined;
    },
    /**
     * ★「一号位首个回合开始前」（【魔吕布·夺炁】：额外出牌阶段）：
     *   Game.run() 在进入主循环前对每名角色询问一次，技能可在此执行额外回合。
     */
    async onBeforeFirstTurn(player, game) {
      return undefined;
    },
    /**
     * ★「每轮结束时」（新一轮开始前）：【魔吕布·狂魔】未造成伤害失去体力。
     *   Game.advanceTurn() 在轮次推进（round++）之前对所有存活角色逐个调用。
     */
    async onRoundEnd(player, game) {
      return undefined;
    },
    /**
     * ★「其他角色阵亡后」：(player, game, dead, killer)。
     *   Game.onDeath() 在阵亡者弃牌与奖惩结算之后调用（胜负已定时不再触发）。
     */
    async onOtherDeath(player, game, dead, killer) {
      return undefined;
    },
    /** ★「自己阵亡」（清理自己留在别人身上的标记 / 状态） */
    async onSelfDeath(player, game, killer) {
      return undefined;
    },
    /**
     * ★「彼此伤害加成」（【魔吕布·狂魔】）：Game.damage() 对来源与目标都询问，
     *   role = 'source'（player 是伤害来源，other 是受击者）/
     *          'target'（player 是受击者，other 是来源）。
     *   返回正数表示该伤害 +N；不受 chainFixed 限制。
     */
    async damagePairAmp(player, game, other, dmgType, opts, role) {
      return 0;
    },
    /**
     * ★「出牌阶段开始时」（出牌阶段限一次的角色专属技能在此清记账，
     *   如【剑合】/【三陈】）：Game.phasePlay 在 resetPlayScoped 之后调用，
     *   与 onPrepare 同款，直接以 (game, player) 调用角色自己的 skill 实现。
     */
    onPlayPhaseStart(game, player) {
      return undefined;
    },
    /**
     * ★「出牌阶段**结束时**」（鲁肃【缔盟】的「弃置 X 张牌」）：
     *   Game.phasePlay 用 try/finally 包住整个出牌阶段，任何出口（主动结束 /
     *   阵亡 / 托管 / 乐不思蜀跳过）都会调到这里；与 onPrepare 同款，直接以
     *   (game, player) 调用角色自己的 skill 实现。
     */
    async onPlayPhaseEnd(game, player) {
      return undefined;
    },
    /**
     * ★「其他角色的出牌阶段**开始时**」（张松【献图】）：
     *   Game.phasePlay 在轮到自己出牌阶段开始时（先跑自己的 onPlayPhaseStart），
     *   再按顺序对其他存活角色调用本钩子；走 player.hook 形式，
     *   实现签名 (player, game, actor)，actor = 开始出牌阶段的角色。
     */
    async onOtherPlayPhaseStart(player, game, actor) {
      return undefined;
    },
    /**
     * ★「其他角色的出牌阶段**结束时**」（张松【献图】）：
     *   Game.finishPlayPhase 在该角色出牌阶段收尾时对其他存活角色逐个调用
     *   （即使 actor 本阶段阵亡、只要对局未结束也照常通知）；
     *   走 player.hook 形式，实现签名 (player, game, actor)。
     */
    async onOtherPlayPhaseEnd(player, game, actor) {
      return undefined;
    },
    /**
     * ★「摸牌阶段**摸牌之前**」（鲁肃【好施】的「多摸两张」）：
     *   Game.phaseDraw 直接以 (game, player, need) 调用；角色返回**本阶段
     *   实际要摸的张数**（返回非数字 / 负数时按原 need 处理）。
     */
    async onDrawPhase(game, player, need) {
      return need;
    },
    /**
     * ★「摸牌阶段**摸完之后**」（鲁肃【好施】的「交出一半手牌」）：
     *   Game.phaseDraw 在 drawCards 之后直接以 (game, player, cards) 调用。
     */
    async onDrawPhaseEnd(game, player, cards) {
      return undefined;
    },
    /**
     * ★「当你成为【杀】/ 普通锦囊牌的目标后」（鲁肃【好施】后段）：
     *   (player, game, user, card, { asType, cardName, mode })。
     *   调用点：Game.useSha（最终目标确定、防具判定 / 询问闪之前）与
     *   Tricks.use（牌已离手、无懈询问与效果结算之前）。
     */
    async onBecomeTarget(player, game, user, card, info) {
      return undefined;
    },
    /**
     * ★「当你成为一张牌的唯一目标时，你可以取消之」（鬼金羊【谜夜】）：
     *   (player, game, user, card, info) → 返回 true = 取消这张牌。
     *   调用点：Game.tryCancelSoleTarget()，由 Game.useSha（目标最终确定、
     *   流离之后，成为目标后钩子之前）、Tricks.use（牌离手前）与
     *   Game.useTao / useJiu / useEquip（唯一目标是自己时）调用。
     *   被取消的牌仍算「使用过」：照常走 noteUsedCard / beforeUseCardSettle /
     *   settleUsedCard，然后跳过牌的全部效果。
     */
    async cancelSoleTarget(player, game, user, card, info) {
      return false;
    },
    /**
     * ★「当你成为锦囊牌的目标时」（云外镜【浮生】）：含**普通锦囊与延时锦囊**。
     *   (player, game, user, card, { asType, cardName, mode, delayed })。
     *   与 onBecomeTarget 的区别：后者只认【杀】和普通锦囊（鲁肃【好施】），
     *   本钩子专给「锦囊牌」口径（含乐不思蜀 / 兵粮寸断 / 闪电置入判定区）。
     *   调用点：Tricks.use —— 普通锦囊与 onBecomeTarget 同一时机；
     *   延时锦囊在牌置入判定区后、闪电「使用【闪电】时」钩子之前。
     */
    async onBecomeTrickTarget(player, game, user, card, info) {
      return undefined;
    },
    /**
     * ★「当你使用牌指定其他角色为目标时」（【弼昏】）：返回 true = 取消此牌
     *   （不结算效果），牌交给**唯一目标**。调用点：Tricks.use（锦囊）与
     *   Game.useSha（【杀】），都在目标选定之后、结算之前。
     * @param {Array} targets 本次指定的其他角色（不含自己）
     */
    interceptUse(player, game, card, targets) {
      return false;
    },
    /**
     * ★「回合结束后」（【博图】）：返回 true = 立即再执行一个额外回合
     *   （不推进座次，仍在同一轮内）。调用点：Game.runTurn() 的回合收尾
     *   （onTurnEnded 与展示区清空之后、advanceTurn 之前）。
     *   ★ 次数 / 条件 / 询问全由技能自己处理。
     */
    async botuExtraTurn(player, game) {
      return false;
    },
    /**
     * ★「使用 / 打出一张牌**结算之前**」的通用通知（不限阶段，含出牌阶段 /
     *   响应 / 回合外）：(player, game, card, { suit, asType, targets, cards,
     *   skillName, how })。
     *   调用时机：牌已离手（进入弃牌堆 / 判定区 / 装备区）之后、牌的效果
     *   真正开始结算（无懈询问 / 伤害 / 摸牌 / 回复…）之前。
     *   info.how：'use'（使用，默认）/ 'play'（响应时打出；如南蛮 / 万箭 /
     *   决斗打出的牌）。当前无角色使用此钩子，保留为通用「结算前」扩展点。
     */
    async onUseCardBeforeSettle(player, game, card, info) {
      return undefined;
    },
    /**
     * ★「使用一张牌**结算完毕**后」的通用通知（**不限阶段**，含出牌阶段 /
     *   响应 / 回合外）：(player, game, card, { suit, asType, targets })。
     *   「结算完毕」= 这张牌的效果已经走完（【杀】已经过闪 / 伤害，
     *   锦囊已经过多轮结算，装备已经落到装备区 / 旧装备已替换），
     *   被【无懈可击】抵消同样算「使用过这张牌」。
     *   【点盏】（荀采）用它判「每轮首次某个花色」与「此牌唯一目标」；
     *   【蹈节】（荀采）也在这里取回锦囊 —— 两个技能同时触发时由玩家
     *   选择先后顺序（角色文件内部处理）。
     *   注意：只覆盖「使用」，打出 / 弃置 / 重铸不通知。
     */
    async onUseCardSettled(player, game, card, info) {
      return undefined;
    },
    /**
     * ★「**任何角色**使用一张牌结算完毕后」的全场广播（荀彧【定安】）：
     *   (player, game, user, card, info)，`player` = 收到通知的自己，
     *   `user` = 使用者。
     *   info 在 onUseCardSettled 的字段之外多两个：
     *     · name  —— 实际使用的**牌名**（转化牌按当作的牌名，如奇策 → 无中生有）；
     *     · count —— 本回合该牌名累计被使用的次数（含本次）。
     *   调用点：Game.settleUsedCard()，在发给使用者自己的 onUseCardSettled
     *   之后对**所有存活角色**逐个调用（使用者自己也收，但走的是另一个钩子，
     *   不会与 onUseCardSettled 重复）。
     *   ★ 只统计「使用」：打出（响应南蛮 / 决斗的【杀】、打出【闪】）不广播。
     */
    async onAnyUseCardSettled(player, game, user, card, info) {
      return undefined;
    },
    /**
     * ★「你的体力值变化后」（荀彧【抚宁】：每轮首次）：
     *   (player, game, delta, reason)，`delta` = 变化量（负 = 减少），
     *   `reason` = 'damage' | 'loseHp' | 'heal'。
     *   ★「体力变化后」＝体力变化事件的末段（体力变化前 → 体力变化时 → 体力变化后）：
     *     调用点在各自事件的「（濒死结算）」之前（2026-12-29 口径）——
     *     Game.damage 的 ③体力变化事件（扣血之后、濒死之前）、
     *     Game.loseHp / Game.healPlayer 的 体力变化事件 段。
     *   ★ 只在体力**真正变化**、本人未阵亡、且对局未结束时通知；
     *     体力**减少**即使打到 0 点也通知（可回血免于濒死）；回复体力时 hp ≤ 0
     *     （濒死抢救中途）不通知。
     */
    async onHpChanged(player, game, delta, reason) {
      return undefined;
    },
    /**
     * ★「当你使用或打出【闪】/ 使用【闪电】时」通知（【张角·雷击】）：
     *   (player, game, card, { how:'use'|'play', asType:'shan'|'shandian' })。
     *   使用/打出的【闪】由 Game.useSha / Tricks.resolveAOE 在闪结算后通知
     *   （含八卦阵等虚拟闪，每张分别触发）；【闪电】由 Tricks.use 置入
     *   判定区后通知。技能异常不影响主流程。
     */
    async onUseOrPlayCard(player, game, card, info) {
      return undefined;
    },
    /**
     * ★「当你成为【杀】的目标时」（【流离】）：返回一名**新的目标角色**
     *   表示把这张【杀】转移过去；返回 null / 自己 = 不转移。
     *   调用点：Game.useSha() 在目标确定、牌已离手之后，防具判定与询问
     *   【闪】之前（可连锁：新目标也有【流离】时会再问一轮，最多 3 次）。
     *   ★ 技能自己负责弃牌等代价。
     * @param {object} attacker 【杀】的使用者
     * @param {object} card     这张【杀】（实体牌）
     * @param {string} name     显示用的牌名（转化杀按当作的牌名）
     */
    async liuliRedirect(player, game, attacker, card, name) {
      return null;
    },
    /**
     * ★「当你需要使用或打出基本牌时」（【锦织】）：返回虚拟响应
     *   `{ card:null, viaSkill:true, virtual:true, sourceName, virtualText }`
     *   表示视为使用 / 打出这张基本牌；返回 null = 不发动（继续正常询问）。
     *   调用点：Game._askRespondInner()，need = 'shan' | 'sha'。
     *   ★ 技能自己负责弃牌代价与摸牌。
     */
    async jinzhiRespond(player, game, need, reason, opts) {
      return null;
    },
    /**
     * ★「其他角色濒死时，你能否用技能救他」（【锦织】当【桃】）：
     *   返回 true = 你在**技能层面**有救他的手段（并**不**代表一定发动）。
     *   调用点：Game.askOthersForTao() 的候选过滤 —— 没有真【桃】但有
     *   技能可用时不能跳过你。
     */
    canRescueOthers(player, game, target) {
      return false;
    },
    /**
     * ★「用技能救其他濒死角色」（【锦织】当【桃】）：技能自己负责询问
     *   是否发动、支付代价、给濒死者回血，返回 true = 已救（本次循环算作
     *   「有人行动」）。返回 false = 不发动，调用方继续走选牌面板。
     *   调用点：Game.askOthersForTao()（canRescueOthers 为真之后）。
     */
    async rescueOthers(player, game, target) {
      return false;
    },
    /**
     * ★「主公技：其他同势力角色替你使用/打出【杀】或【闪】」（【激将】/【护驾】）：
     *   返回虚拟响应（同【锦织】/【八卦阵】形状），或 null = 不发动、继续正常询问。
     *   调用点：Game._askRespondInner()（need = 'shan' | 'sha'，先问八卦阵 / 锦织）。
     *   ★ 技能自己负责：询问主公 → 依次询问其他同势力角色 → 替其消耗素材 / 弃置
     *     那张牌（下游按 virtual 不再对主公扣牌）。
     */
    async lordAssistRespond(player, game, need, reason, opts) {
      return null;
    },
    /**
     * ★「其他角色回复体力时，改为…」（【救援】孙权主公技）——回复体力事件
     *   流程的「**回复体力时**」：在 Game.healPlayer() 真正加血（体力变化时）
     *   **之前**按 Game.sameTimingOrder() 逐个询问其他角色的这个钩子（2026-12-29 口径）；
     *   返回 true = 已改为别的效果（本次原始回复取消，不再加血 / 播加血音效）。
     *   参数：(owner=self 技能拥有者, game, target=正在回复的吴势力角色, amount)
     */
    async healReplace(owner, game, target, amount) {
      return false;
    },
    /**
     * ★「其他角色在**其回合外**使用 / 打出手牌」的广播钩子（主公技摸牌触发）：
     *   某角色回合外用/打出【杀】/【闪】后，Game.noteCardPlayed() 向其他角色
     *   逐个询问本钩子。参数：(owner, game, actor=出牌者, card, how, effType)。
     *   返回 undefined；是否摸牌由技能内部处理（可询问 actor）。
     */
    async onOtherPlayedOutOfTurn(owner, game, actor, card, how, effType) {
      return undefined;
    }
  };

  /**
   * ★ 把一个派生技能合并进玩家专属的 skill 视图。
   * conversions / actions 追加，titles / desc 拼接，其余字段覆盖；
   * char.skill 本身绝不改动（同一角色可能被两个玩家同时使用）。
   */
  /**
   * ★ 取一个派生技能（fragment）的定义：
   *   先在自己角色的 skill.fragments 里找；找不到时再到全部角色的 fragments 里
   *   找同名技能 —— 云外镜【镜转】可令**任意角色**获得【浮生】，浮生的定义写在
   *   云外镜的 fragments 里，其他角色获得时靠这里跨角色取到。
   */
  function findSkillFragment(base, name) {
    if (!name) return null;
    const own = base && base.fragments && base.fragments[name];
    if (own) return own;
    const chars = (typeof SGS !== 'undefined' && SGS.Characters) || {};
    const ids = Object.keys(chars);
    for (let i = 0; i < ids.length; i++) {
      const sk = chars[ids[i]] && chars[ids[i]].skill;
      const frag = sk && sk.fragments && sk.fragments[name];
      if (frag) return frag;
    }
    return null;
  }

  function mergeSkillView(base, fragment) {
    const out = Object.assign({}, base || {});
    Object.keys(fragment || {}).forEach((key) => {
      if (key === 'name' || key === 'fragments') return;
      if (key === 'conversions' || key === 'actions') {
        out[key] = (out[key] || []).concat(fragment[key] || []);
      } else if (key === 'titles' || key === 'desc') {
        // 选将介绍里用 ☆ 标「尚未获得」；真正获得后去掉星号
        const part = String(fragment[key] || '').replace(/^\u2606/, '');
        out[key] = (out[key] ? out[key] + (key === 'titles' ? ' · ' : '｜') : '') + part;
      } else if (typeof out[key] === 'function' && typeof fragment[key] === 'function' &&
                 Object.prototype.hasOwnProperty.call(DEFAULT_HOOKS, key)) {
        // ★ 同名钩子相撞（例：鲁肃【好施】+ 获得的【浮生】都挂 onBecomeTarget /
        //   onBecomeTrickTarget 一类的全局时机）：不能直接覆盖，合成一条依次执行
        //   —— 先原技能，后获得的技能；返回值取原钩子的结果。
        const prev = out[key];
        const next = fragment[key];
        out[key] = function (...args) {
          const r1 = prev.apply(this, args);
          if (r1 && typeof r1.then === 'function') {
            return r1.then((v) => {
              const r2 = next.apply(this, args);
              if (r2 && typeof r2.then === 'function') return r2.then(() => v);
              return v;
            });
          }
          const r2 = next.apply(this, args);
          if (r2 && typeof r2.then === 'function') return r2.then(() => r1);
          return r2 !== undefined ? r2 : r1;
        };
      } else {
        out[key] = fragment[key];
      }
    });
    return out;
  }

  class Player {
    /**
     * @param {object} character 角色对象（来自 characters/*.js）
     * @param {boolean} isHuman  true = 真人玩家
     */
    constructor(character, isHuman) {
      this.char = character;
      this.isHuman = !!isHuman;
      this.name = character.name;
      // ★ 昵称：联机房间 / 局内角色框上方显示；单机与 AI 为空（不显示）
      this.nickname = '';
      this.maxHp = character.maxHp;
      // ★ 初始体力可与体力上限不同（沮授 2/3）：角色数据可用 hp 字段指定初始体力
      this.hp = (typeof character.hp === 'number')
        ? Math.max(0, Math.min(character.maxHp, character.hp))
        : character.maxHp;
      // ★ 护甲（2026-12-30 新机制）：初始 0，上限 SGS.ARMOR_MAX = 5；
      //   因「受到伤害」而「体力变化时」先扣护甲（见 Game.damage ③）
      this.armor = 0;
      this.gender = character.gender || 'male';  // 【雌雄双股剑】异性判定
      this.hand = [];
      this.handLimitExtra = 0;  // 永久手牌上限修正（【移荣】±1 /【穆荫】+1 累加）
      this.yirongCount = 0;     // 【移荣】本出牌阶段已发动次数（上限 2）
      this.shaUsed = 0;      // 本回合已使用的【杀】次数
      this.jiuUsed = false;  // 本回合是否已用【酒】（出牌阶段每回合限一次）
      this.jiuBuff = false;  // 本回合下一张【杀】伤害 +1（用酒后置位，出杀后消耗）
      // ★【咆哮】：本回合【杀】被【闪】抵消的次数 = 下一次【杀】伤害的追加点数
      //   （可叠加、无上限；命中造成伤害时一次性消耗，回合开始清零）
      this.paoxiaoStack = 0;
      // 延时锦囊造成的阶段跳过标记（只在当前回合有效，由 Game.phasePrepare 重置）
      this.skipDraw = false;
      this.skipPlay = false;
      // 装备区：四个槽各放一张装备牌（null = 空）。装备效果由 equipment.js 查询。
      this.equips = { weapon: null, armor: null, horsePlus: null, horseMinus: null };
      // 判定区：明牌数组，存放【乐不思蜀】【兵粮寸断】【闪电】等延时锦囊牌。
      // 【过河拆桥】/【顺手牵羊】的「任意区域有牌」判定与目标牌区面板也把它算进去。
      this.delayed = [];
      // 连环状态（【铁索连环】横置）：跨回合保持，只有被铁索重置或受到
      // 属性伤害传导后才会清除；角色框中间的横向锁链由 ui.render 读取它绘制。
      this.chained = false;
      // ★ 翻面状态：true = 武将牌背面朝上。轮到其回合开始的瞬间先翻回正面，
      //   然后跳过整个回合（准备 / 判定 / 摸牌 / 出牌 / 弃牌 / 结束）。
      //   角色框上由 ui.render 叠一层半透明 back.webp 表示背面。
      this.flipped = false;
      // ── 角色技能用到的「每回合 / 每阶段」状态（统一在 resetTurn 重置）──
      this.playLog = [];            // 本阶段「使用」过的牌（含花色/点数/当作牌型）
      this.trickUsedThisTurn = false; // 本回合是否使用过锦囊牌（【藏拙】）
      this.jianyingUsed = false;     // 【渐营】出牌阶段限一次转化
      this.turnDamageCount = 0;      // 【矢北】本回合受到伤害的次数（所有角色每回合重置）
      this.shibeiHealed = false;     // 【矢北】旧版状态字段，现规则不需要，保留兼容
      this.jianmieUsed = false;      // 【翦灭】出牌阶段限一次
      // ★【晏如】（费祎）：出牌阶段两个分支各限一次（奇数 / 偶数）
      this.yanruOddUsed = false;      // 奇数分支（摸三张后弃至少半数）
      this.yanruEvenUsed = false;     // 偶数分支（弃至少半数后摸三张）
      // ★【和衷】（费祎）：每回合「大于」「小于」两个方向**各限一次**，
      //   每次发动展示一张手牌 + 摸一张，并为所选方向记下「参照点数」X / Y。
      //   ★ 「每回合」指**游戏的一轮回合**（别人的回合里手牌变为 1 同样触发），
      //   所以这些字段由 Game.runTurn 在每个回合开始时对**所有角色**复位
      //   （resetTurnScoped），而不是只在费祎自己的回合开始才清。
      this.hezhongHighUsed = false;   // 本回合已选过「大于」方向
      this.hezhongLowUsed = false;    // 本回合已选过「小于」方向
      this.hezhongHighRank = 0;       // 待生效：点数 > 此值的锦囊多结算一次（0 = 无）
      this.hezhongLowRank = 0;        // 待生效：点数 < 此值的锦囊多结算一次（0 = 无）
      // ★【苦肉】/【诈降】（黄盖）：出牌阶段限一次 / 本阶段的红杀强化
      this.lijianUsed = false;       // 【离间】出牌阶段限一次
      this.jieyinUsed = false;       // 【结姻】出牌阶段限一次
      this.kurouUsed = false;        // 【苦肉】本回合是否已发动
      // ★【克己】（吕蒙）：本回合出牌阶段是否使用 / 打出过【杀】
      this.kejiShaUsed = false;
      // ★【勤学】觉醒是否已完成（整局一次）
      this.qinxueAwakened = false;
      // ★【攻心】（吕蒙☆勤学获得）：出牌阶段是否已发动
      this.gongxinUsed = false;
      // ★【博图】（吕蒙）：本轮已发动次数（每轮限 X 次，回合结束后判定）
      this.botuUsed = 0;
      // ★【国色】（大乔）：出牌阶段限一次（两个选项共用一次机会）
      this.guoseUsed = false;
      // ★【灭计】（李儒）：出牌阶段限一次
      this.miejiUsed = false;
      // ★【奇策】（荀攸）：出牌阶段限一次
      this.qiceUsed = false;
      // ★【锦织】（潘淑）：本轮发动次数 = 下次发动要弃的牌数（轮次开始清零）
      this.jinzhiCount = 0;
      this.zhaXiangActive = false;   // 【诈降】本阶段红杀强化是否生效
      this.zhaXiangExtraSha = 0;     // 【诈降】本阶段追加的【杀】次数上限
      // ★ 涅槃这类「局中获得」的技能：只改本玩家专属视图，不动 char.skill
      this.acquiredSkills = [];      // 已获得的派生技能名（联机快照也用它同步）
      // ★【百出】（荀攸）：本轮临时获得的技能（如「奇策」），进入下一轮清零
      this.roundSkills = [];
      // ★【百出】（荀攸）：整局记录的花色+类型组合 / 已记录的普通锦囊牌名
      this.baichuCombos = {};
      this.baichuRecords = [];
      this.usedSkillActions = {};    // 限定技等一次性技能：{ 技能名: true }
      // ★ 模式技能（斗地主：地主 飞扬 / 跋扈，农民 共苦）：不属于任何武将，
      //   由 Game 按身份在开局时挂上；钩子实现见 js/ddz.js。
      this.modeSkills = [];
      this.role = null;              // 'landlord' / 'farmer'（仅斗地主模式）
      // ★ 军争（身份局）：'lord' 主公 / 'loyal' 忠臣 / 'rebel' 反贼 / 'renegade' 内奸
      this.identity = null;
      // 身份是否已公开：主公始终公开；其他人阵亡时公开（自己当然知道自己的）
      this.identityRevealed = false;
      // ★ 主公身份（主公技唯一开关；军争开局给主公置 true，见 SGS.isLord）
      this.isLord = false;
      // ★【仁德】（刘备）：出牌阶段「每名角色限一次」的已给目标 + 累计给出的张数
      //   + 「给出第二张牌」的基本牌机会是否已处理；出牌阶段开始时清空
      this.rendeTargets = {};        // { seat: true }
      this.rendeCount = 0;           // 本阶段以此法给出的牌数
      this.rendeBasicUsed = false;   // 本阶段「视为使用基本牌」是否已过触发时点
      // ★【制衡】（孙权）：出牌阶段限一次
      this.zhihengUsed = false;
      // ★【黄天】（张角主公技）：其他群势力角色自己的出牌阶段限一次
      this.huangtianUsed = false;
      // ★主公技附加「令主公摸一张牌」：每回合限一次（游戏回合，所有人每回合清）
      this.jijiangDrawUsed = false;  // 刘备【激将】
      this.hujiaDrawUsed = false;    // 曹操【护驾】
      // ★「不自无懈」（顶栏左上角勾选，默认勾选）：
      //   勾选 = 自己使用普通锦囊时**不被问**「是否无懈自己这张牌」（原行为）；
      //   取消勾选 = 允许自己无懈自己的普通锦囊（如用无懈触发【涯角】等）。
      //   这是本地偏好，和顶栏「自动技能」勾选一样不进联机快照。
      this.skipSelfWuXie = true;
      // ★「不自谜夜」（顶栏左上角勾选，默认勾选；鬼金羊【谜夜】专属）：
      //   勾选 = 自己使用、以自己为唯一目标的锦囊牌不询问 / 不发动谜夜；
      //   取消勾选 = 允许谜夜取消自己的锦囊牌。本地偏好，不进联机快照。
      this.skipSelfMiYe = true;
      // ★【烈誓】（荀采）：判定区被废除（整局；不再能成为延时锦囊牌的目标）
      this.delayedBanned = false;
      // ★【蹈节】（荀采）：本局永久失去的技能名
      this.lostSkills = [];
      // ★【点盏】（荀采）：本轮各花色是否已触发过（每轮每种花色首次使用）
      this.dianzhanSuits = {};
      // ★【蹈节】（荀采）：本回合是否已触发（每回合首次非伤害锦囊）
      this.daojieUsed = false;
      // ★【魔吕布】状态：
      //   · 夺炁：每回合对每个目标首次造成伤害后获得其一张「炁」（duoqiHitSeats）
      //   · 狂魔：是否已入魔 / 「狂」搭档座位 / 本回合对彼此首次伤害标记 /
      //     本轮造成过伤害（轮末未造成则失去体力；额外回合不计入第 1 轮）
      //   · 罡拳：上一张「使用」的牌是否为初始手牌「炁」（跨回合保留）
      this.kuangActive = false;
      this.kuangSeat = null;
      this.kuangDealFirst = false;
      this.kuangTakeFirst = false;
      this.kuangRoundDealt = false;
      this.duoqiHitSeats = {};
      this.lastUsedWasQi = false;
      // ★【鲁肃】：好施 / 缔盟
      //   · haoshiSeat：好施绑定的「受保护者」座位（直到鲁肃的下回合开始）
      //   · haoshiActive：本摸牌阶段是否发动了好施（摸完牌要交一半）
      //   · dimengUsed：「出牌阶段限一次」的记账
      //   · dimengPending：{ seats:[a,b] } 待出牌阶段结束弃 X 张
      this.haoshiSeat = null;
      this.haoshiActive = false;
      this.dimengUsed = false;
      this.dimengPending = null;
      // ★【云外镜】：镜转（出牌阶段限一次 / 发动次数 Y）/ 相生（每回合限一次）
      this.jingzhuanUsed = false;
      this.jingzhuanCount = 0;     // 已发动次数 Y（皆空「视为未发动」时归零）
      this.xiangshengUsed = false;
      // ★【鬼金羊】：影渡（宿影阵枚数 / 本轮已获得次数）/ 长星（上次发动轮数，
      //   每两轮限一次；已以此法选择过的角色座位数组，整局不可重复选）/
      //   谜夜（本轮已发动）
      this.suyingCount = 0;
      this.suyingGainedRound = 0;
      this.longxingLastRound = null;
      this.longxingUsedSeats = [];
      this.miyeUsed = false;
      this._skillView = null;
    }

    /** 角色当前生效的技能集合：基础技能 + 本玩家已获得的派生技能 */
    get skill() {
      return this._skillView || (this.char && this.char.skill) || {};
    }

    /** 是否已拥有某技能（含基础技能与涅槃三选一获得的技能） */
    hasSkill(name) {
      if (!name) return false;
      // ★【蹈节】永久失去的技能：本局不再「拥有」
      if ((this.lostSkills || []).indexOf(name) >= 0) return false;
      if ((this.acquiredSkills || []).indexOf(name) >= 0) return true;
      // ★【百出】本轮临时获得的技能（如【奇策】）
      if ((this.roundSkills || []).indexOf(name) >= 0) return true;
      // ★ 模式技能（斗地主身份技）也算「拥有」
      if ((this.modeSkills || []).indexOf(name) >= 0) return true;
      const sk = this.skill;
      const names = String((sk && (sk.titles || sk.name)) || '')
        .split(/[\u00b7|\uff5c\s\u3001,]+/).map((x) => x.trim());
      return names.indexOf(name) >= 0;
    }

    /**
     * 重建本玩家专属的技能视图（char.skill 绝不改动）：
     *   base + 永久获得的 fragments（acquiredSkills）+ 本轮临时的（roundSkills）；
     *   已失去的（lostSkills）不合并。
     */
    rebuildSkillView() {
      const base = this.char && this.char.skill;
      if (!base) { this._skillView = null; return; }
      const names = [];
      (this.acquiredSkills || []).forEach((n) => {
        if (names.indexOf(n) < 0) names.push(n);
      });
      (this.roundSkills || []).forEach((n) => {
        if (names.indexOf(n) < 0) names.push(n);
      });
      const lost = this.lostSkills || [];
      let view = null;
      names.forEach((n) => {
        if (lost.indexOf(n) >= 0) return;
        const frag = findSkillFragment(base, n);
        if (!frag) return;
        view = mergeSkillView(view || base, frag);
      });
      this._skillView = view;
    }

    /**
     * 局中获得一个派生技能（涅槃三选一 / 勤学攻心等）。
     * 定义写在角色文件的 skill.fragments[name]，重复获得直接忽略。
     */
    acquireSkill(name) {
      const base = this.char && this.char.skill;
      if (!name || !base || !findSkillFragment(base, name)) return false;
      if (this.hasSkill(name)) return false;
      if (!this.acquiredSkills) this.acquiredSkills = [];
      this.acquiredSkills.push(name);
      this.rebuildSkillView();
      return true;
    }

    /**
     * ★【百出】（荀攸）：本轮获得一个派生技能（如【奇策】）。
     * 与 acquireSkill 的区别：只保留到本轮结束（Player.resetRound 清空并重建视图）。
     */
    acquireRoundSkill(name) {
      const base = this.char && this.char.skill;
      if (!name || !base || !findSkillFragment(base, name)) return false;
      if (this.hasSkill(name)) return false;
      if (!this.roundSkills) this.roundSkills = [];
      if (this.roundSkills.indexOf(name) >= 0) return false;
      this.roundSkills.push(name);
      this.rebuildSkillView();
      return true;
    }

    /**
     * 永久失去一个技能（【蹈节】：失去 1 点体力或一个锁定技）。
     * 记在 lostSkills（整局），hasSkill 立即为 false；技能自己的钩子
     * 需要自行检查 hasSkill，失去后不再触发。
     */
    loseSkill(name) {
      if (!name || !this.hasSkill(name)) return false;
      if (!Array.isArray(this.lostSkills)) this.lostSkills = [];
      this.lostSkills.push(name);
      // ★ 同步重建技能视图：失去的是派生技能（有 fragments）时按钮 / 钩子一并撤掉；
      //   基础技能（如荀采的点盏/还阴/蹈节、荀攸的百出/蹈节）由各自的
      //   hasSkill 守卫在钩子内部拦截。
      this.rebuildSkillView();
      return true;
    }

    /**
     * 调用技能钩子；角色未实现时依次回落到「模式技能」（斗地主的
     * 飞扬 / 跋扈 / 共苦）与默认规则。
     * ★ 参数顺序不变：第一个参数恒为玩家本人（DEFAULT_HOOKS 同款）。
     */
    hook(name, ...args) {
      const own = this.skill && this.skill[name];
      if (typeof own === 'function') return own(this, ...args);
      const mode = (typeof SGS.modeSkillHook === 'function')
        ? SGS.modeSkillHook(this, name) : null;
      if (typeof mode === 'function') return mode(this, ...args);
      const fn = DEFAULT_HOOKS[name];
      return fn ? fn(this, ...args) : undefined;
    }

    /**
     * 本回合【杀】的使用上限。
     * 先取角色技能（张飞【咆哮】= Infinity），再叠加装备的锁定技：
     * 【诸葛连弩】装上后同样无次数限制。
     * ★ 斗地主【跋扈】：地主再 +1（数值加成走 modeSkillNum，不与角色技能覆盖）。
     */
    shaLimit() {
      let limit = this.hook('shaLimit', 1);
      const bonus = (typeof SGS.modeSkillNum === 'function')
        ? SGS.modeSkillNum(this, 'shaBonus') : 0;
      if (bonus && limit !== Infinity) limit += bonus;
      if (SGS.Equipment && SGS.Equipment.unlimitedSha(this)) return Infinity;
      return limit;
    }

    /**
     * 装备一张牌到对应槽，返回被替换下来的旧牌（没有则 null）。
     * 只改装备区状态；移出手牌与弃置旧牌由 Game.useEquip() 负责。
     */
    equip(card) {
      return SGS.Equipment.mount(this, card);
    }

    /** 这张手牌能否当作【杀】使用 */
    canUseAsSha(card) {
      return !!this.hook('asSha', card);
    }

    /** 这张手牌能否当作【闪】打出 */
    canUseAsShan(card) {
      return !!this.hook('asShan', card);
    }

    /**
     * 技能转化的通用复核：这张手牌能否当作 to 类型的牌「使用 / 打出」。
     *  · 'sha' / 'shan' 先看原有的 asSha / asShan 钩子（龙胆等），再叠加
     *    角色文件里的 asType(player, card, to)（【龙魂】按花色转化）。
     *  · 'tao' / 'wuxiekeji' 等只认 asType。
     * ★ 只读判断，不会改写 canUseAsSha / canUseAsShan，因此普通出牌与 AI
     *   自动选牌不会把转化牌当成天然可用牌 —— 主动技仍必须点技能按钮。
     */
    canUseAsType(card, to) {
      const viaSkill = (this.skill && typeof this.skill.asType === 'function')
        ? !!this.skill.asType(this, card, to) : false;
      if (to === 'sha' || to === 'huosha') return this.canUseAsSha(card) || viaSkill;
      if (to === 'shan') return this.canUseAsShan(card) || viaSkill;
      return viaSkill;
    }

    /** 是否还能使用【杀】 */
    canPlaySha() {
      return this.shaUsed < this.shaLimit();
    }

    /** 切换连环状态（横置 ↔ 重置），返回切换后的状态 */
    toggleChain() {
      this.chained = !this.chained;
      return this.chained;
    }

    /**
     * ★ 翻面：正面 ↔ 背面。翻到背面后，轮到其回合开始的瞬间先翻回正面，
     *   然后跳过完整回合（见 Game.runTurn）。
     * @returns {boolean} 翻面后的状态（true = 背面朝上）
     */
    flip() {
      this.flipped = !this.flipped;
      return this.flipped;
    }

    /**
     * ★ 复原武将牌：武将牌翻回正面 + 解除连环状态。
     *   目前由【涅槃】使用；后续「复原武将牌」类效果统一走这里。
     * @returns {string[]} 实际做了哪些复原动作（供日志拼装）
     */
    restoreGeneral() {
      const parts = [];
      if (this.flipped) { this.flipped = false; parts.push('翻回正面'); }
      if (this.chained) { this.chained = false; parts.push('解除连环状态'); }
      return parts;
    }

    draw(deck, n) {
      const cards = deck.draw(n);
      this.hand.push(...cards);
      return cards;
    }

    /** 按 id 移出一张手牌并返回它 */
    /**
     * 取走一张「牌」：优先手牌区，找不到再到装备区四槽。
     * ★ 技能描述写「牌」时（【龙魂】/【渐营】/【火计】/【看破】…），素材
     *   可以是已经装上的装备牌；这里统一承载离场动作，调用方不必关心来源。
     *   判定区的牌不属于「牌」，不从这里取。
     *   若确实取走的是装备牌，用 lastRemovedZone() 读取来源，由 Game 结算
     *   「失去装备区里的牌」（【白银狮子】回血等）—— Player 不依赖 Game。
     */
    removeCard(cardId) {
      const i = this.hand.findIndex((c) => c.id === cardId);
      if (i >= 0) {
        this._lastRemoved = { zone: 'hand', zoneKey: 'hand' };
        const removed = this.hand.splice(i, 1)[0];
        // ★【伤逝】：触发条件是「手牌数小于 X 后」，与是否失去体力无关。
        //   任何手牌离手（使用 / 弃置 / 被拆 / 装备离手…）都可能让手牌数
        //   跌破 X，统一在这里通知所属 Game 复查。Player 不依赖 Game，
        //   通过一个由 Game 注入的轻量回调桥接（同 SGS.log 的做法）。
        if (typeof SGS.onHandRemoved === 'function') SGS.onHandRemoved(this, removed);
        return removed;
      }
      if (SGS.Equipment && typeof SGS.Equipment.unmount === 'function') {
        const c = SGS.Equipment.unmount(this, cardId);
        if (c) {
          this._lastRemoved = { zone: 'equip', zoneKey: SGS.Equipment.slotOf(c) || 'weapon' };
          return c;
        }
      }
      this._lastRemoved = null;
      return null;
    }

    /** 最近一次 removeCard 的来源（供 Game.discardConsumed 结算失去装备） */
    lastRemovedZone() { return this._lastRemoved || null; }
    clearRemovedZone() { this._lastRemoved = null; }

    findByType(type) {
      return this.hand.filter((c) => c.type === type);
    }

    /**
     * 弃牌阶段的手牌上限 = 当前体力 + 锁定技加成。
     * 【绝境】通过 handLimitBonus 钩子 +2（满血 2 体力时上限 4）；
     * 未实现该钩子的角色 base=0，行为与旧版「上限 = 体力」完全一致。
     */
    get handLimit() {
      const bonus = this.hook('handLimitBonus', 0) || 0;
      return Math.max(0, this.hp + bonus + (this.handLimitExtra || 0));
    }

    isDead() {
      return this.hp <= 0;
    }

    /**
     * ★「按**游戏回合**计」的状态复位：每个回合开始（不论是谁的回合）
     * 对场上所有角色各跑一次。
     *   · 【和衷】「每回合各限一次」不限制在自己回合 —— 别人的回合里手牌
     *     变为 1 同样可以发动，所以限次要按「一个回合」清零，而不是按
     *     「费祎自己的回合」。
     *   · 「大于」「小于」两个方向各一次 + 各自的参照点数也是「本回合下次
     *     使用」，回合结束自然失效，resetTurn 里同样走这里。
     */
    resetTurnScoped() {
      // ★【蹈节】（荀采）：「每回合首次使用非伤害锦囊」——所有人的每回合
      this.daojieUsed = false;
      this.hezhongHighUsed = false;
      this.hezhongLowUsed = false;
      this.hezhongHighRank = 0;
      this.hezhongLowRank = 0;
      // ★主公技「每回合限一次，其他同势力角色回合外杀/闪 → 令主公摸一张牌」
      this.jijiangDrawUsed = false;
      this.hujiaDrawUsed = false;
      // ★【魔吕布】：本回合「夺炁 / 狂魔首次伤害」标记（所有角色每回合清）
      this.duoqiHitSeats = {};
      this.kuangDealFirst = false;
      this.kuangTakeFirst = false;
      // ★【定安】（荀彧）：本回合已经因定安摸过牌的角色（按座位记账），
      //   「每回合每名角色限一次」→ 谁摸过谁就不再摸，但技能本身可以再触发。
      this.dinganGotSeats = {};
      // ★【相生】（云外镜）：每回合限一次
      this.xiangshengUsed = false;
    }

    /**
     * ★「每回合」状态复位 —— 时机 = **回合开始时**（runTurn 一进来就调，
     *   早于准备阶段）。存放「每回合限次 / 每回合效果」类状态：
     *   咆哮累计、渐营用牌记录、藏拙「本回合未用锦囊」、矢北受伤计数、
     *   诈降的回合强化、延时锦囊的跳过标记（乐不思蜀 / 兵粮寸断）等。
     *   「每回合各限一次」且不限自己回合的（【和衷】）走 resetTurnScoped，
     *   由 runTurn 对场上所有角色各跑一次。
     * ★ 注意：「出牌阶段限一次」的技能记账**不在这里**清 —— 那批走
     *   resetPlayScoped（出牌阶段开始时），见下。
     */
    resetTurn() {
      this.paoxiaoStack = 0;
      // ★ 角色技能的每回合状态（渐营用牌记录 / 藏拙 / 矢北）
      this.playLog = [];
      this.trickUsedThisTurn = false;
      this.turnDamageCount = 0;
      this.shibeiHealed = false;
      // ★ 延时锦囊的跳过效果只作用于本回合，回合开始时先清掉上一次的标记
      //   （乐不思蜀 / 兵粮寸断在判定阶段置位，摸牌 / 出牌阶段消费）
      this.skipDraw = false;
      this.skipPlay = false;
      // ★【诈降】的回合强化
      this.zhaXiangActive = false;
      this.zhaXiangExtraSha = 0;
      // ★【破竹】（杜预）：出其不意落空 → 本回合失效（回合开始时解除）
      this.pozhuDisabled = false;
      // ★【克己】（吕蒙）：本回合出牌阶段是否使用 / 打出过【杀】
      this.kejiShaUsed = false;
      // 【和衷】的 per-game-turn 状态统一走 resetTurnScoped（所有人每回合都清）
      if (typeof this.resetTurnScoped === 'function') this.resetTurnScoped();
    }

    /**
     * ★「出牌阶段限次」状态复位 —— 时机 = **出牌阶段开始时**
     *   （Game.phasePlay 一开始就调）。杀 / 酒的次数与「出牌阶段限一次」
     *   的技能记账都在这里清；角色专属的限次（【剑合】/【三陈】）由
     *   角色 skill.onPlayPhaseStart 钩子自己清。
     */
    resetPlayScoped() {
      this.shaUsed = 0;
      this.jiuUsed = false;
      this.jiuBuff = false;
      this.jianyingUsed = false;
      this.jianmieUsed = false;
      this.lijianUsed = false;
      this.jieyinUsed = false;
      this.kurouUsed = false;
      // ★【国色】（大乔）：出牌阶段限一次
      this.guoseUsed = false;
      // ★【灭计】（李儒）：出牌阶段限一次
      this.miejiUsed = false;
      // ★【奇策】（荀攸）：出牌阶段限一次
      this.qiceUsed = false;
      // ★【晏如】（费祎）：两个分支的限次
      this.yanruOddUsed = false;
      this.yanruEvenUsed = false;
      // ★【攻心】（吕蒙☆勤学获得）：出牌阶段限一次
      this.gongxinUsed = false;
      // ★【仁德】（刘备）：每名角色限一次（目标记账）+ 累计给出张数 + 基本牌机会
      this.rendeTargets = {};
      this.rendeCount = 0;
      this.rendeBasicUsed = false;
      // ★【制衡】（孙权）：出牌阶段限一次
      this.zhihengUsed = false;
      // ★【黄天】（张角主公技）：其他群势力角色本出牌阶段是否已交给张角牌
      this.huangtianUsed = false;
      // ★【缔盟】（鲁肃）：出牌阶段限一次 + 阶段末待弃记账
      //   （pending 正常情况下在阶段末就被清掉，这里兜底防止跨阶段残留）
      this.dimengUsed = false;
      this.dimengPending = null;
      // ★【镜转】（云外镜）：出牌阶段限一次（发动次数 Y 跨阶段累计，不在这里清）
      this.jingzhuanUsed = false;
    }

    /**
     * ★「每轮」状态复位 —— 时机 = **轮到一号位、round++ 的那一刻**。
     *   目前只有【锦织】（潘淑）的「本轮发动次数」（X = 下次要弃的牌数）。
     *   由 Game.advanceTurn() 在轮次递增后对**所有角色**各调一次。
     */
    resetRound() {
      // ★【点盏】（荀采）：每轮每种花色的「首次使用」记账
      this.dianzhanSuits = {};
      this.jinzhiCount = 0;
      // ★【博图】（吕蒙）：本轮发动次数（每轮限 X 次，X=存活角色数且至多 3）
      this.botuUsed = 0;
      // ★【百出】（荀攸）：「本轮获得【奇策】」到本轮结束即失效
      if (this.roundSkills && this.roundSkills.length) {
        this.roundSkills = [];
        this.rebuildSkillView();
      }
      // ★【狂魔】（魔吕布）：「本轮造成过伤害」按轮清零
      this.kuangRoundDealt = false;
      // ★【鬼金羊】：影渡「每轮限 X 次（X = 存活角色数）」的本轮已获得次数；
      //   【谜夜】每轮限一次（宿影阵 / 长星上次发动轮数是跨轮状态，不在这里清）
      this.suyingGainedRound = 0;
      this.miyeUsed = false;
    }
  }

  SGS.Player = Player;
  SGS.DEFAULT_HOOKS = DEFAULT_HOOKS;

  /**
   * ★ 按 id 顺序重排某角色的手牌（手牌拖动排序 / 联机顺序同步共用）。
   * 只调整「参与排序的牌」在数组中的相对位置，不直接覆盖整个 hand：
   * 这样「正在飞出手牌区」的牌（UI 的 _departing）仍留在原位置，
   * 不会被排序打乱成突然插到新位置。
   * @param {Player} player
   * @param {string[]} orderedIds 新顺序（只含手里还在的牌）
   * @returns {boolean} 顺序是否真的发生了变化
   */
  SGS.reorderHandByIds = function (player, orderedIds) {
    if (!player || !Array.isArray(player.hand) || !Array.isArray(orderedIds)) return false;
    const hand = player.hand;
    const map = {};
    hand.forEach((c) => { if (c && c.id != null) map[String(c.id)] = c; });
    const order = [];
    orderedIds.forEach((id) => {
      const key = String(id);
      if (map[key] && order.indexOf(key) < 0) order.push(key);
    });
    if (order.length < 2) return false;
    const slots = [];
    hand.forEach((c, i) => { if (c && map[String(c.id)] && order.indexOf(String(c.id)) >= 0) slots.push(i); });
    if (slots.length !== order.length) return false;
    let changed = false;
    slots.forEach((slotIndex, k) => {
      const next = map[order[k]];
      if (hand[slotIndex] !== next) { changed = true; hand[slotIndex] = next; }
    });
    return changed;
  };
})(typeof window !== 'undefined' ? window : globalThis);
