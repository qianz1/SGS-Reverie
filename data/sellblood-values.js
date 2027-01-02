/**
 * data/sellblood-values.js
 * 「卖血 / 受伤收益」通用打分表 —— 任意角色的 AI 都可以调用（当前调用方：
 * 魔吕布 `js/characters/lvbu-mo.js` 的 `SGS.MoLvBuAI.sellBloodGain`：
 *   · 打队友火杀时的「队友误伤代价」→ 减去本表收益（`allyHitCost`）；
 *   · 狂魔搭档评分：谁有卖血技 → 给他伤害是送牌 / 值不值得绑成「狂」（`kuangTargetScore`）；
 * 族荀彧 `js/characters/xunyu-zu.js`（定安·卖自己血 `sellOwn`，传 `noCard:true`）；
 * 张松 `js/characters/zhangsong.js`（献图掉血成本 `selfHpCost`，传 `noCard:true`）。
 *
 * ★ 口径（2027-01-01 定稿）：**表里的数一律是「被伤害的角色 t 自己受伤后能赚到多少」的量级（取绝对值、不预先带正负号）；
 *   正负由 `gain()` 末尾按敌我关系统一翻转**——
 *     · t 是 ctx.player 的敌人（`ai.isEnemy(player, t)`）→ 他赚 = 我方亏 → `gain` 返回**负数**；
 *     · t 是我方（队友 / 自己）→ 他赚 = 我方赚 → `gain` 返回**正数**。
 *   所以调用方只需看 `gain(...)`：**正 = 打这一下对我方有利，负 = 打这一下对我方不利**，
 *   不管被打的是队友还是敌人，同一套加减法即可（通用）。
 *   （注意：`归心` 是自带翻面代价的动态项，算出的「t 自己净收益」本身可能为负 = 他这么打反而亏，
 *     再经敌我翻转后符号自然正确。）
 *
 * ★ 统一量纲（2027-01-02 修订，用户口径）：
 *     **1 点体力 = `HP` = 2.0；1 张未知牌 = `CARD` = 1.0（含「己方增牌 +1.0」与「敌方减牌 +1.0」两种方向）；
 *       对面受 1 点伤害 = 2.0。**
 *     → 「**1 血换 2 张未知牌**（= 2.0）才打平，**2 张以上才赚**」；1 张 = 1.0，掉血换 1 张是亏的。
 *     `cardsGain(N) = N × CARD`（= N × 1.0）；个别技能另有「选牌 / 拿伤害牌」的小溢价（称象 +0.6、奸雄 +0.2），
 *     所以表值是：称象 2.6（2 张 2.0 + 选牌 0.6）、真仪·勾陈 3.0（3 张）、奸雄 无牌 1.0 / 有牌 2.2（2 张 2.0 + 伤害牌 0.2）、
 *     穿屋 1.0 × 攻击范围（封顶 3.0）、筹策 2.4、反馈 2.2、放逐 2.4；
 *     归心：每个敌方角色 +2.0、每个己方其他角色 −0.6、奇数次翻面 −2.0。
 *     （全表 = 2027-01-01 晚三轮 1.0 / 0.5 / 1.0 口径整体 ×2，各技能相对权重不变。）
 *
 * 表项结构（`TABLE[技能名]`）：
 *   per   : 'damage' → 每 1 点伤害各结算一次，贡献 = value × dmg
 *           'hit'    → 每次受伤事件只结算一次，贡献 = value（函数自行看 ctx.dmg）
 *   value : number（量级，取正值）或 fn(t, ctx) → number
 *           ctx = { game, ai, player, dmg, isFire, noCard }
 *             player = 正在考虑打这一刀的人（魔吕布）
 *   when  : 可选 fn(t, isFire, ctx) → 是否触发（如「真仪」要持有勾陈标记且是属性伤害）
 *   note  : 人话说明（给后续维护者看的，不参与计算）
 *
 * 改数值只需改本文件；`SGS.SellBloodValues.gain(t, dmg, isFire, ctx)` 现场读表。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  /* ── 量纲 ─────────────────────────────────────────────────── */
  const HP = 2.0;     // 1 点体力
  const CARD = 1.0;   // 1 张未知牌（己方增牌 +1.0 / 敌方减牌 +1.0）

  /**
   * 「自己拿到 N 张未知牌」的卖血收益 = N × 1.0。
   *   1 张 = 1.0（< 1 点体力 2.0 → 掉血换 1 张亏）；2 张 = 2.0（打平）；> 2 张才是纯赚。
   *   （称象 / 奸雄 的「选牌 / 拿到伤害牌」溢价在表里单独 +0.6 / +0.2。）
   */
  function cardsGain(N) {
    N = Number(N) || 0;
    if (N <= 0) return 0;
    return N * CARD;
  }

  /* ── 动态项的系数（可调） ─────────────────────────────────────
   * 归心（神曹操）：按场上「敌方角色数 / 己方角色数」算 —— 每 1 点伤害各归心一次：
   *   从每名其他角色区域随机拿 1 张（敌方 = 赚、己方 = 队内挪牌小亏），然后翻面。
   *   · 每个敌方角色（`ai.isEnemy(神曹操, p)`）：enemyGain = 2.0（己方增 1 张 1.0 + 敌方减 1 张 1.0）
   *     → 1 名敌方 = 2.0（拿 1 张抵不了体力 2.0，还翻面）；2 名敌方 = 4.0 ≥ 2.0 纯赚 ✓
   *   · 每个己方其他角色（含魔吕布）：−allyLoss = 0.6（队内挪牌，打乱手牌 / 装备 / 判定区）
   *   · 翻面：flip = 2.0（跳过下一个回合 = 1 点体力量级）；一次受伤翻 dmg 次，偶数次翻回正面 → 不亏
   */
  const CFG = {
    guixin: { enemyGain: 2.0, allyLoss: 0.6, flip: 2.0 }
  };

  function aiOf(ctx) {
    return (ctx && ctx.ai) || (ctx && ctx.game && ctx.game.ai) || null;
  }

  /** 张华当前攻击范围（与 zhanghua.js 的穿屋同口径：SGS.Equipment.attackRange，至少 1） */
  function attackRangeOf(t) {
    let r = (SGS.Equipment && typeof SGS.Equipment.attackRange === 'function')
      ? SGS.Equipment.attackRange(t) : 1;
    r = Number(r);
    return (isFinite(r) && r >= 1) ? Math.floor(r) : 1;
  }

  /** t 视角下的存活其他角色：敌方数 / 己方数（军争走 ai 的信念；无 ai 时全算敌方） */
  function sideCounts(t, ctx) {
    const game = ctx && ctx.game;
    const ai = aiOf(ctx);
    let enemies = 0, allies = 0;
    const others = ((game && game.players) || []).filter((p) => p && p !== t && !p.dead);
    others.forEach((p) => {
      if (ai && typeof ai.isEnemy === 'function' && ai.isEnemy(t, p)) { enemies++; return; }
      if (ai && typeof ai.isTeammate === 'function' && ai.isTeammate(t, p)) { allies++; return; }
      if (!ai || typeof ai.isEnemy !== 'function') { enemies++; return; }
      // 既非敌也非友（军争里 t 视为身份未定的路人）：不计
    });
    return { enemies: enemies, allies: allies };
  }

  /* 穿屋封顶：1.0 × 攻范围（攻 5 麒麟弓 → 5.0）封顶 3.0（= 3 张） */
  const CHUANWU_CAP = 3.0;

  /* ── 打分表 ─────────────────────────────────────────────────── */
  const TABLE = {
    /* —— 每 1 点伤害各结算一次 —— */
    '称象': { per: 'damage', value: 2.6,
      note: '曹冲：每 1 点伤害亮牌堆顶 4 张，拿走点数和 ≤ 13 的若干（稳定约 2 张 = 2.0，能挑牌再 +0.6）→ 2.6' },
    '筹策': { per: 'damage', value: 2.4,
      note: '戏志才：每 1 点伤害判定一次，红(½)令一人摸 1（先辅目标摸 2）/ 黑(½)弃一人区域一张（1.0 自赚 + 1.0 对面失）→ 2.4' },
    '归心': { per: 'hit', value: function (t, ctx) {
        const G = CFG.guixin;
        const dmg = Math.max(1, Math.floor((ctx && ctx.dmg) || 1));
        const c = sideCounts(t, ctx);
        const perHit = c.enemies * G.enemyGain - c.allies * G.allyLoss;
        const flip = (dmg % 2 === 1) ? -G.flip : 0;   // 翻 dmg 次：偶数次翻回正面
        return perHit * dmg + flip;
      },
      note: '神曹操：每 1 点伤害归心一次 —— 每名敌方角色拿 1 张 +2.0（己方增 1.0 + 敌方减 1.0；2 名敌方 = 4.0 纯赚）、每个己方其他角色（含魔吕布）−0.6（队内挪牌但打乱手牌/装备）、奇数次翻面 −2.0（跳过下一个回合）' },
    '反馈': { per: 'damage', value: 2.2,
      note: '司马懿：每 1 点伤害判定一次，♥ 拿一名其他角色一张牌 / 其他花色拿伤害来源一张牌（1.0 自赚 + 1.0 对面失 + 判定溢价 0.2）→ 2.2' },

    /* —— 每次受伤事件结算一次 —— */
    '穿屋': { per: 'hit', value: function (t, ctx) {
        // 本回合【穿屋】已被自己失掉 → 再受伤也不触发（穿屋自己都没了）
        if (t && t.zhanghuaState && t.zhanghuaState.off && t.zhanghuaState.off['穿屋']) return 0;
        const r = attackRangeOf(t);
        return Math.min(CHUANWU_CAP, cardsGain(r));
      },
      note: '张华：受伤后失去前 X 个技能直到回合结束、摸 X 张（X = 攻击范围 ≥1）→ 每点攻击范围 1.0（张数 × 1.0）：1 攻 1.0（1 张，亏）/ 2 攻 2.0（打平）/ 3 攻 3.0（封顶）；本回合穿屋已被失掉 → 0' },
    /* 奸雄：有牌：摸 1 张 + 获得造成伤害的牌 = 2 张 = 2.0（伤害牌本身好用 +0.2）→ 2.2；
     *   若这次伤害不是「牌」造成的（如族荀彧【定安】的技能伤害：无牌可拿）→ 只摸 1 张 = 1.0。
     *   调用方在 ctx 里传 noCard: true 即走这个口径；不传默认 2.2（魔吕布的火杀 / 决斗都有牌）。 */
    '奸雄': { per: 'hit', value: function (t, ctx) {
        return (ctx && ctx.noCard) ? CARD : 2.2;
      },
      note: '曹操：每次受伤后摸 1 张 + 获得造成伤害的牌（有牌 = 2 张 2.0 + 伤害牌 0.2 = 2.2；技能伤害无牌可拿时只摸 1 张 = 1.0，ctx.noCard）' },
    '放逐': { per: 'hit', value: 2.4,
      note: '曹丕：每次受伤后令一名其他角色翻面并摸 X 张（X = 已损体力；AI 选敌）→ 翻面控制 + 摸牌（给别人）量级 2.4' },
    '真仪': { per: 'hit', value: 3.0,
      when: function (t, isFire) { return !!(isFire && t && t.marks && t.marks['勾陈']); },
      note: '张琪瑛·勾陈：受到火 / 雷属性伤害后，随机获得三种类别的牌各一张（3 张 = 3 × 1.0）→ 3.0' }
  };

  function entryOf(name) { return TABLE[name] || null; }

  /** 一次受伤的「t 自己那一方」净收益量级（表内计算，未做敌我翻转；归心可算出负值） */
  function own(t, dmg, isFire, ctx) {
    if (!t || typeof t.hasSkill !== 'function' || !(dmg > 0)) return 0;
    const c = Object.assign({}, ctx || {}, { dmg: dmg, isFire: !!isFire });
    let total = 0;
    Object.keys(TABLE).forEach((name) => {
      const e = TABLE[name];
      if (!t.hasSkill(name)) return;
      if (typeof e.when === 'function' && !e.when(t, c.isFire, c)) return;
      let v = (typeof e.value === 'function') ? e.value(t, c) : e.value;
      v = Number(v);
      if (!isFinite(v)) return;
      total += (e.per === 'hit') ? v : v * dmg;
      return;
    });
    return total;
  }

  /**
   * t 这一次受伤的卖血收益 —— **从 ctx.player（我方）视角、已按敌我翻转**：
   *   正 = 打这一下对我方有利（t 是队友他赚 / t 是敌人他反而亏）；
   *   负 = 打这一下对我方不利（t 是敌人他赚 / t 是队友他反而亏）。
   * @param {object} t      被伤害的角色
   * @param {number} dmg    伤害点数（含狂魔/酒/藤甲加伤）
   * @param {boolean} isFire 是否属性伤害（火焰 / 雷电；只有火杀评估会传 true）
   * @param {object} ctx    { game, ai, player, dmg, isFire, noCard }（dmg / isFire 可省，已由参数带入）
   * @returns {number}
   */
  function gain(t, dmg, isFire, ctx) {
    if (!t || typeof t.hasSkill !== 'function' || !(dmg > 0)) return 0;
    const v = own(t, dmg, isFire, ctx);
    const c = ctx || {};
    const me = c.player;
    const ai = aiOf(c);
    if (me && me !== t && ai && typeof ai.isEnemy === 'function' && ai.isEnemy(me, t)) return -v;
    return v;
  }

  SGS.SellBloodValues = {
    CFG: CFG,
    HP: HP,
    CARD: CARD,
    cardsGain: cardsGain,
    TABLE: TABLE,
    skills: Object.keys(TABLE),
    entryOf: entryOf,
    own: own,
    gain: gain,
    attackRangeOf: attackRangeOf,
    sideCounts: sideCounts
  };
})(typeof window !== 'undefined' ? window : globalThis);
