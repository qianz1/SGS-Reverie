/**
 * data/xiantu-targets.js
 * 「给牌 / 献图」目标加成表 —— 攻击能力强的武将（通用表，任意 AI 可调用；
 * 当前调用方：张松 `js/characters/zhangsong.js` 的 `SGS.ZhangSongAI`
 *   · `giveScored`：交给他 1 张牌的额外价值 `perCard`（提牌序）
 *   · `xiantuCount`：决定「献不献图、摸 1 还是 2」时 `+ flat + perCard × n`
 * ）。
 *
 * ★ 覆盖范围（用户口径 2027-01-01 晚三轮）：**所有攻击能力强的武将**——
 *   第一梯队（原本）：张飞（咆哮）、黄盖（苦肉）、徐盛（破军）、吕布（无双）、魔吕布（夺炁 / 狂魔 / 罡拳）；
 *   第二轮追加：费祎（晏如 / 和衷）、族吴苋（移荣 / 贵相 / 穆荫）、云外镜（镜转 / 净空）、
 *   族荀采（烈誓 / 点盏 / 还阴 / 蹈节）、李儒（绝策 / 灭计 / 焚城）、张华（弼昏 / 剑合 / 穿屋）。
 *   共同点：能把牌直接换成伤害 / 牌差，或技能越吃手牌越猛；张松【献图】给这类人额外加收益分。
 *
 * ★ 量纲与 `data/sellblood-values.js` 同源（2027-01-02 修订，用户口径）：
 *   1 点体力 = 2.0、1 张未知牌 = 1.0、对面受 1 点伤害 = 2.0。
 *   数值是「每张牌 / 每次献图的额外加成」，只在此处维护；要加人只改 `TABLE`。
 *   （全表 = 2027-01-01 晚三轮 1.0 / 0.5 / 1.0 口径整体 ×2，相对权重不变。）
 *
 * ★ 数值标定记录：
 *   · 第一梯队 5 人（旧口径 1 张牌 = 0.3 下用确定性同种子 A/B 标定，4 套种子 × 8 模式 × 200 局）：
 *     满档 0.12~0.15 / 0.2~0.3 过激进（献图翻倍、掉血翻倍 → 总胜局 −36），压到 0.02~0.08 / 0.04~0.15
 *     后才不亏（魔吕布 0.08/0.15 最优、+11，其余持平）；现口径按 ×2 同步为 0.04~0.16 / 0.08~0.30。
 *   · 追加 6 人按同一档给（0.10/0.20 为基准，云外镜 0.16/0.30、族荀采 0.12/0.24）——新口径 1 张牌 = 1.0 下
 *     这些数只占 1 张牌价值（1.0）的 10%~16%，是「锦上添花」而不是决定项；改大前请重跑同种子 A/B。
 *
 * 表项：`TABLE[键] = { name, ids:[charId...], anySkills:[技能名...], perCard, flat, note }`
 *   · 匹配：`actor.char.id` / `actor.charId` 在 `ids` 里，或者 `actor.hasSkill(技能)` 命中 `anySkills` 任意一个；
 *   · `perCard`：每交给其 1 张牌额外 +（按交出的张数累加）；
 *   · `flat`   ：发动一次献图（无论摸 1 / 2 张）额外 +。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const CFG = {
    enabled: true   // 总开关；关掉 = 所有加成按 0 算，便于 A/B 对照
  };

  const TABLE = {
    /* —— 第一梯队：纯进攻 / 自己没摸牌技 —— */
    zhangfei: {
      name: '张飞', ids: ['zhangfei'], anySkills: ['咆哮'],
      perCard: 0.04, flat: 0.08,
      note: '咆哮：使用【杀】无次数限制 —— 手里每一张杀 / 酒都能直接变成输出，自己没有过牌技，最缺牌'
    },
    huanggai: {
      name: '黄盖', ids: ['huanggai'], anySkills: ['苦肉'],
      perCard: 0.10, flat: 0.20,
      note: '苦肉：弃 1 张牌失去 1 体力（起爆）—— 手牌越厚越能苦肉换牌 / 出杀，自己没有摸牌技'
    },
    xusheng: {
      name: '徐盛', ids: ['xusheng'], anySkills: ['破军'],
      perCard: 0.10, flat: 0.16,
      note: '破军：杀指定目标后移走其牌 / 加伤 —— 多一张杀多一段压制，自己没有过牌技'
    },
    lvbu: {
      name: '吕布', ids: ['lvbu'], anySkills: ['无双'],
      perCard: 0.12, flat: 0.24,
      note: '无双：杀需两张闪、决斗占优 —— 杀 / 决斗在手几乎必中，自己没有过牌技'
    },
    molvbu: {
      name: '魔吕布', ids: ['molvbu'], anySkills: ['罡拳'],
      perCard: 0.16, flat: 0.30,
      note: '夺炁 / 狂魔 / 罡拳：炁牌 + 杀直接转化额外回合 / 加伤，牌 = 输出，自己没有过牌技'
    },
    /* —— 第二轮追加：攻击能力强 / 手牌转伤害 —— */
    feiyi: {
      name: '费祎', ids: ['feiyi'], anySkills: ['晏如', '和衷'],
      perCard: 0.10, flat: 0.20,
      note: '晏如（摸三弃半 / 弃半摸三，各限一次）+ 和衷（手牌数相关）：过牌与出牌能力都吃手牌，牌多 = 牌差 / 输出'
    },
    'wuxian-zu': {
      name: '族吴苋', ids: ['wuxian-zu'], anySkills: ['移荣'],
      perCard: 0.10, flat: 0.20,
      note: '移荣（出牌阶段限两次，调手牌）/ 贵相（额外出牌阶段）/ 穆荫：手牌越足越能连续输出，攻击性强'
    },
    yunwaijing: {
      name: '云外镜', ids: ['yunwaijing'], anySkills: ['镜转', '净空'],
      perCard: 0.16, flat: 0.30,
      note: '镜转（摸 X 张并调体力）+ 净空（弃所有手牌造成 X−1 点伤害再摸 X 张）：手牌直接等于伤害，牌多最值'
    },
    'xuncai-zu': {
      name: '族荀采', ids: ['xuncai-zu'], anySkills: ['烈誓', '点盏'],
      perCard: 0.12, flat: 0.24,
      note: '烈誓（不限次数主动技，火伤 / 拆牌）+ 点盏 / 还阴 / 蹈节：能用牌持续换伤害，攻击性强'
    },
    liru: {
      name: '李儒', ids: ['liru'], anySkills: ['绝策', '灭计', '焚城'],
      perCard: 0.10, flat: 0.20,
      note: '绝策（结束阶段 1 点伤害）+ 灭计 + 焚城（大面积火伤）：三技能都指伤害，牌 = 输出'
    },
    zhanghua: {
      name: '张华', ids: ['zhanghua'], anySkills: ['剑合', '穿屋'],
      perCard: 0.10, flat: 0.20,
      note: '剑合（主动技换牌 / 弃牌输出）+ 穿屋（受伤摸 X 张）+ 弼昏：攻防都吃手牌，攻击性强'
    }
  };

  function hasSkill(actor, name) {
    return !!(actor && typeof actor.hasSkill === 'function' && actor.hasSkill(name));
  }

  /** actor 命中的表项（char.id / charId 优先，其次技能名），没有 → null */
  function match(actor) {
    if (!actor) return null;
    const id = actor.charId || (actor.char && actor.char.id) || '';
    const keys = Object.keys(TABLE);
    if (id) {
      for (let i = 0; i < keys.length; i++) {
        const e = TABLE[keys[i]];
        if (e.ids && e.ids.indexOf(id) >= 0) return e;
      }
    }
    for (let i = 0; i < keys.length; i++) {
      const e = TABLE[keys[i]];
      const sk = e.anySkills || [];
      for (let k = 0; k < sk.length; k++) {
        if (hasSkill(actor, sk[k])) return e;
      }
    }
    return null;
  }

  /** 交给 actor 1 张牌的额外价值（未命中 / 关闭 → 0） */
  function perCard(actor) {
    if (!CFG.enabled) return 0;
    const e = match(actor);
    return e ? (Number(e.perCard) || 0) : 0;
  }

  /** 对 actor 发动一次献图（/ 一轮给牌）的固定额外价值（未命中 / 关闭 → 0） */
  function flat(actor) {
    if (!CFG.enabled) return 0;
    const e = match(actor);
    return e ? (Number(e.flat) || 0) : 0;
  }

  /** 交给 actor n 张牌的合计额外价值 = flat + perCard × n */
  function bonus(actor, n) {
    const c = Math.max(0, Number(n) || 0);
    return flat(actor) + perCard(actor) * c;
  }

  SGS.XianTuTargets = {
    CFG: CFG,
    TABLE: TABLE,
    match: match,
    perCard: perCard,
    flat: flat,
    bonus: bonus
  };
})(typeof window !== 'undefined' ? window : globalThis);
