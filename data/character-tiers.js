/**
 * data/character-tiers.js
 * 武将「全模式强度」10 档表 + 联机选将的「均匀档位」发牌器（`SGS.CharacterTiers`）。
 * `index.html` 在 `data/xiantu-targets.js` 之后引入；纯数据 + 纯函数，无副作用。
 *
 * ── 数据来源（2027-01-02，初步评估）──────────────────────────────
 *   · 全角色无头 AI 模拟：41 名武将 × 11 个配置 × 200 场 = 90,200 场（seed 20270128，
 *     受测武将固定在「玩家座位」由 AI 托管 autoTakeover；有效 90,199 场，1 场
 *     潘淑·军争5主公 #170 触及 800 回合上限按超时剔除）。
 *     11 个配置：1v1 / 2v2 / 斗地主总(地农轮换) / 斗地主地主(强制) / 斗地主农民(强制) /
 *     军争5人随机 / 军争5人主公 / 军争5人忠臣 / 军争5人反贼 / 军争5人内奸 / 军争8人随机。
 *   · 综合分（composite）：取 5 个「主模式」—— 1v1、2v2、斗地主总(ddz_alt)、军争5随机、
 *     军争8随机 —— 每个模式先算 41 人的平均胜率与标准差（总体 sd），得到每名角色的
 *     z 分数，再取 5 个 z 的算术平均。只在单一模式强（如 1v1 吕布）不会一枝独秀，
 *     五个模式都稳的排前面。各主模式跨角色基线：1v1 51.7%±17.7、2v2 50.7%±11.5、
 *     斗地主总 50.7%±11.9、军争5随机 34.8%±8.0、军争8随机 47.6%±5.7。
 *   · 拆半信度：用奇数半场(i 0–99) 与偶数半场(i 100–199) 各自算综合分，
 *     Spearman ρ = 0.958 —— 整体排序稳定；但相邻名次的综合分差多数 < 0.15，
 *     与综合分抽样误差（≈0.18，200 场/配置）同量级，**档内名次与相邻档边界仅供参考**。
 *   · 分档：AI 模拟先按综合分降序等人数切 10 档（10 档最强，1 档最弱）：10 档 5 人，9–1 档各 4 人。
 *
 * ── 2027-01-02 人工修正（用户口径：很多角色 AI 表现与人类玩家体感不符）──────
 *   以 AI 模拟草案为底，按用户指定逐一改档（25 名角色），其余 16 名不变。
 *   改档后各档人数不再均等：10 档 5、9 档 2、8 档 5、7 档 7、6 档 7、5 档 9、4 档 5、
 *   3 档 1、2 档 0、1 档 0（2 / 1 档暂空，键保留）。`META.aiDraftTiers` 保留修前的 AI 草案，
 *   `META.composite` 仍是 AI 模拟综合分（只作参考，不代表现档位强弱）。
 *   调整明细（AI 草案档 → 现档）：
 *     沮授 10→8、吕布 10→7、族荀彧 9→10、魔吕布 7→10、司马懿 9→6、张飞 8→5、甄宓 7→4、
 *     张华 6→8、族荀攸 5→7、大乔 4→5、张角 4→5、神赵云 4→6、张松 2→6、族荀采 2→8、
 *     孙权 1→6、曹丕 1→5、鲁肃 1→7、观星诸葛亮 1→4、戏志才 2→7、卧龙诸葛亮 3→5、
 *     黄盖 3→6、神周瑜 2→4、曹操 6→5、张琪瑛 8→7、孙尚香 3→4
 *
 * ── 档位表（人工修正后；括号内为 AI 模拟综合分，仅供参考）─────────────
 *   10 档：鬼金羊 2.19、费祎 2.10、云外镜 1.21、族荀彧 0.96、魔吕布 0.23
 *    9 档：潘淑 1.13、徐盛 0.93
 *    8 档：沮授 1.73、张春华 0.70、族吴苋 0.48、张华 -0.13、族荀采 -0.91
 *    7 档：吕布 1.37、张琪瑛 0.49、李儒 0.18、杜预 0.08、族荀攸 -0.21、戏志才 -0.92、鲁肃 -1.35
 *    6 档：司马懿 0.78、曹冲 -0.16、吕蒙 -0.17、神赵云 -0.54、黄盖 -0.65、张松 -0.91、孙权 -1.04
 *    5 档：张飞 0.28、曹操 0.01、赵云 -0.18、庞统 -0.29、神曹操 -0.30、大乔 -0.37、张角 -0.48、
 *          卧龙诸葛亮(火计) -0.77、曹丕 -1.04
 *    4 档：甄宓 0.06、貂蝉 -0.57、孙尚香 -0.62、神周瑜 -0.88、观星诸葛亮(zhugeliang1) -1.68
 *    3 档：刘备 -0.74
 *    2 档：（空）        1 档：（空）
 *   （档内排列按 AI 综合分降序，仅便于对照；发牌时同档内随机洗牌，顺序无含义。）
 *
 * ── 对外接口（联机发牌用）────────────────────────────────────
 *   SGS.CharacterTiers.TIERS                  { 10: [id...], ..., 1: [id...] }
 *   SGS.CharacterTiers.META                   数据来源 / 口径 / 综合分快照（只读）
 *   SGS.CharacterTiers.tierOf(id)             角色档位 10..1；未登记返回 0（排最末）
 *   SGS.CharacterTiers.rankByTier(ids, rng)   按档从高到低排序（档内随机打乱），未知档排最后
 *   SGS.CharacterTiers.dealSpread(ranked, sizes, rng)
 *       从已排好的梯队里依次给多组各取 sizes[k] 张、互不重复；每组都「均匀跨档」：
 *       把当前剩余梯队等切成 n 段、每段取 1 张（段内起点随机抖动）→ 每组都横跨强 → 弱；
 *       返回的每组内部展示顺序已打乱（不暴露梯队顺序）。
 *   SGS.CharacterTiers.dealPools(ids, sizes, rng) = dealSpread(rankByTier(ids, rng), sizes, rng)
 *   没有档位表 / 传入空数组时的行为由调用方兜底（联机侧退回原来的整池洗牌切片）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const META = {
    version: '2027-01-02',
    sample: '41 角色 × 11 配置 × 200 场 = 90,200 场（有效 90,199，1 超时）',
    seed: 20270128,
    headline: ['1v1', '2v2', 'ddz_alt', 'jz5_random', 'jz8_random'],
    baseline: {
      '1v1': { mean: 0.517, sd: 0.177 },
      '2v2': { mean: 0.507, sd: 0.115 },
      'ddz_alt': { mean: 0.507, sd: 0.119 },
      'jz5_random': { mean: 0.348, sd: 0.080 },
      'jz8_random': { mean: 0.476, sd: 0.057 }
    },
    spearmanHalf: 0.958,
    composite: {
      guijinyang: 2.193, feiyi: 2.101, jushou: 1.732, lvbu: 1.368, yunwaijing: 1.206,
      panshu: 1.125, 'xunyu-zu': 0.963, xusheng: 0.930, simayi: 0.777, zhangchunhua: 0.704,
      zhangqiying: 0.490, 'wuxian-zu': 0.477, zhangfei: 0.283, molvbu: 0.234, liru: 0.183,
      duyu: 0.077, zhenfu: 0.056, caocao: 0.009, zhanghua: -0.131, caochong: -0.165,
      lvmeng: -0.166, zhaoyun: -0.175, 'xunyou-zu': -0.208, pangtong: -0.290,
      shencaocao: -0.301, daqiao: -0.366, zhangjiao: -0.477, shenzhaoyun: -0.542,
      diaochan: -0.570, sunshangxiang: -0.617, huanggai: -0.654, liubei: -0.740,
      zhugeliang: -0.771, shenzhouyu: -0.880, zhangsong: -0.907, 'xuncai-zu': -0.911,
      xizhicai: -0.923, sunquan: -1.036, caopi: -1.045, lusu: -1.353, zhugeliang1: -1.684
    },
    /** 2027-01-02 人工修正：AI 草案按用户指定改档 25 人（AI 表现与人类体感不符） */
    handAdjust: {
      date: '2027-01-02',
      by: 'user 指定（以 AI 草案为底，其余 16 人不变）',
      moved: {
        jushou: [10, 8], lvbu: [10, 7], 'xunyu-zu': [9, 10], molvbu: [7, 10],
        simayi: [9, 6], zhangfei: [8, 5], zhenfu: [7, 4], zhanghua: [6, 8],
        'xunyou-zu': [5, 7], daqiao: [4, 5], zhangjiao: [4, 5], shenzhaoyun: [4, 6],
        zhangsong: [2, 6], 'xuncai-zu': [2, 8], sunquan: [1, 6], caopi: [1, 5],
        lusu: [1, 7], zhugeliang1: [1, 4], xizhicai: [2, 7], zhugeliang: [3, 5],
        huanggai: [3, 6], shenzhouyu: [2, 4], caocao: [6, 5], zhangqiying: [8, 7],
        sunshangxiang: [3, 4]
      }
    },
    /** 人工修正前的 AI 模拟草案（等人数分档，留档备查；不代表当前档位） */
    aiDraftTiers: {
      10: ['guijinyang', 'feiyi', 'jushou', 'lvbu', 'yunwaijing'],
      9: ['panshu', 'xunyu-zu', 'xusheng', 'simayi'],
      8: ['zhangchunhua', 'zhangqiying', 'wuxian-zu', 'zhangfei'],
      7: ['molvbu', 'liru', 'duyu', 'zhenfu'],
      6: ['caocao', 'zhanghua', 'caochong', 'lvmeng'],
      5: ['zhaoyun', 'xunyou-zu', 'pangtong', 'shencaocao'],
      4: ['daqiao', 'zhangjiao', 'shenzhaoyun', 'diaochan'],
      3: ['sunshangxiang', 'huanggai', 'liubei', 'zhugeliang'],
      2: ['shenzhouyu', 'zhangsong', 'xuncai-zu', 'xizhicai'],
      1: ['sunquan', 'caopi', 'lusu', 'zhugeliang1']
    }
  };

  /** 10 档最强 → 1 档最弱（2027-01-02 人工修正后；档内按 AI 综合分降序仅便于对照，发牌时同档随机） */
  const TIERS = {
    10: ['guijinyang', 'feiyi', 'yunwaijing', 'xunyu-zu', 'molvbu'],
    9: ['panshu', 'xusheng'],
    8: ['jushou', 'zhangchunhua', 'wuxian-zu', 'zhanghua', 'xuncai-zu'],
    7: ['lvbu', 'zhangqiying', 'liru', 'duyu', 'xunyou-zu', 'xizhicai', 'lusu'],
    6: ['simayi', 'caochong', 'lvmeng', 'shenzhaoyun', 'huanggai', 'zhangsong', 'sunquan'],
    5: ['zhangfei', 'caocao', 'zhaoyun', 'pangtong', 'shencaocao', 'daqiao', 'zhangjiao', 'zhugeliang', 'caopi'],
    4: ['zhenfu', 'diaochan', 'sunshangxiang', 'shenzhouyu', 'zhugeliang1'],
    3: ['liubei'],
    2: [],
    1: []
  };

  const TIER_OF = Object.create(null);
  Object.keys(TIERS).forEach((t) => {
    TIERS[t].forEach((id) => { TIER_OF[id] = Number(t); });
  });

  function rngOf(rng) {
    return typeof rng === 'function' ? rng : Math.random;
  }

  /** 原地无关的 Fisher-Yates 洗牌（不依赖 core.js 的 shuffleWith，便于单独引用） */
  function shuffle(arr, rng) {
    const a = arr.slice();
    const r = rngOf(rng);
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function tierOf(id) {
    const t = TIER_OF[id];
    return t ? t : 0;
  }

  /**
   * 按档位从高到低排成梯队；同档内随机打乱；未登记档位的角色（0 档）排最后。
   * 返回新数组，不改入参。
   */
  function rankByTier(ids, rng) {
    const r = rngOf(rng);
    const list = Array.isArray(ids) ? ids.slice() : [];
    const buckets = new Map();
    list.forEach((id) => {
      const t = tierOf(id);
      if (!buckets.has(t)) buckets.set(t, []);
      buckets.get(t).push(id);
    });
    const order = [...buckets.keys()].sort((a, b) => b - a);
    const out = [];
    order.forEach((t) => {
      const arr = buckets.get(t);
      // 用 rng 洗牌（同档内顺序随机）
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(r() * (i + 1));
        const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
      }
      for (let i = 0; i < arr.length; i++) out.push(arr[i]);
    });
    return out;
  }

  /**
   * 均匀跨档发牌：从已排好的梯队 ranked（高 → 低）依次取 sizes[0]、sizes[1]… 张，
   * 各张互不重复。取法：把「当前剩余梯队」等分成 n 段，每段取 1 张；
   * 起点 u 在 (0,1) 内随机抖动 → 每段取到的那张落在该段内的随机位置。
   * 每组返回前会打乱展示顺序（避免从面板顺序看出强弱）。
   */
  function dealSpread(ranked, sizes, rng) {
    const r = rngOf(rng);
    let rem = Array.isArray(ranked) ? ranked.slice() : [];
    const out = [];
    (sizes || []).forEach((n) => {
      const want = Math.max(0, Math.min(Number(n) || 0, rem.length));
      if (!want) { out.push([]); return; }
      const L = rem.length;
      const u = r();
      const idx = [];
      for (let i = 0; i < want; i++) {
        let p = Math.floor((i + u) * L / want);
        if (p > L - 1) p = L - 1;
        if (idx.length && p <= idx[idx.length - 1]) p = idx[idx.length - 1] + 1;
        if (p > L - 1) p = L - 1;
        idx.push(p);
      }
      const chosen = new Set(idx);
      const picked = idx.map((p) => rem[p]);
      rem = rem.filter((_, j) => !chosen.has(j));
      out.push(shuffle(picked, r));
    });
    return out;
  }

  /** 便捷入口：给一批角色 id 和每组张数 → 均匀跨档、互不重复的多组候选 */
  function dealPools(ids, sizes, rng) {
    return dealSpread(rankByTier(ids, rng), sizes, rng);
  }

  SGS.CharacterTiers = {
    META,
    TIERS,
    tierOf,
    rankByTier,
    dealSpread,
    dealPools,
    shuffle
  };
})(typeof window !== 'undefined' ? window : globalThis);
