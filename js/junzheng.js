/**
 * junzheng.js — 军争（身份局）模式的纯规则工具
 *
 * 本文件只放「与界面 / 引擎解耦」的部分：
 *   · 身份配置（5 人 / 8 人）
 *   · 阵营映射（主忠 / 反贼 / 内奸）
 *   · 本地单机开局的座位 / 身份分配与候选将池抽取
 *   · 胜负条件判定（任意阵营达成即结束）
 *
 * 具体结算（奖惩、亮身份、主公技等）在 game.js / ui.js；
 * 单机选将 UI 在 ui.js（waitJunzhengSetup / waitJunzhengPick）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  /** 身份中文名（角色框徽标、日志、结算用） */
  const ROLE_NAMES = {
    lord: '主公',
    loyal: '忠臣',
    rebel: '反贼',
    renegade: '内奸'
  };

  /** 军争结算展示延迟（毫秒）：对局结束后先亮出全员身份并停留，再弹结算界面 */
  const OVER_DELAY_MS = 2000;

  /** 身份单字简称（角色框身份徽标用：单字、大字号、按身份配色） */
  const ROLE_SHORT = {
    lord: '主',
    loyal: '忠',
    rebel: '反',
    renegade: '内'
  };

  /** 标准身份配置：五人局 / 八人局 */
  const COUNTS = {
    5: { lord: 1, loyal: 1, rebel: 2, renegade: 1 },
    8: { lord: 1, loyal: 2, rebel: 4, renegade: 1 }
  };

  /** 身份 → 阵营（主忠同阵营；反贼 / 内奸各自独立阵营） */
  function campOf(identity) {
    if (identity === 'lord' || identity === 'loyal') return 'lord';
    if (identity === 'rebel') return 'rebel';
    if (identity === 'renegade') return 'renegade';
    return '';
  }

  function roleName(identity) {
    return ROLE_NAMES[identity] || '';
  }

  function roleShort(identity) {
    return ROLE_SHORT[identity] || '';
  }

  /**
   * 是否「常备主公技武将」：技能描述含「主公技」或为带 pickLead 的主公领衔。
   * 当前为 刘备 / 曹操 / 孙权 / 张角 / 曹丕。
   */
  function isLordChar(char) {
    if (!char) return false;
    if (char.pickLead === true) return true;
    const sk = char.skill || {};
    const desc = String(sk.desc || (char.skills && char.skills[0] && char.skills[0].desc) || '');
    return desc.indexOf('主公技') >= 0;
  }

  /** 当前全部武将 id（按 SGS.Characters 的脚本顺序 = 全局唯一池） */
  function allCharIds() {
    return Object.keys(SGS.Characters || {}).filter((id) => {
      const c = SGS.Characters[id];
      return !!(c && (c.id || id));
    });
  }

  /** 是否幻势力角色（云外镜）：不进入 AI 的候选池（玩家自己的候选池仍可抽到） */
  function isHuanChar(id) {
    const c = SGS.Characters && SGS.Characters[id];
    return !!(c && c.faction === '幻');
  }

  /**
   * 候选将池（全局不放回）：主公 6 张（1 名常备主公技武将 + 5 名普通武将），
   * 其余座位各 4 张（2027-01-02 各身份选将池 +1：原 5 / 3）。
   * ★ 幻势力（云外镜）不进入 AI 的选将池（用户口径 2026-12-30）：
   *   humanSeats 里的座位是玩家 → 候选池从全池抽（可能抽到幻）；
   *   其余座位是 AI → 候选池从「排除幻」的池里抽。未传 humanSeats 时全按玩家算。
   */
  function dealCandidates(count, rng, humanSeats) {
    const LORD_CAND = 6;
    const OTHER_CAND = 4;
    const mayHuan = (seat) => Array.isArray(humanSeats) && humanSeats.indexOf(seat) >= 0;
    const all = shuffle(allCharIds(), rng);
    const noHuan = all.filter((id) => !isHuanChar(id));
    const used = Object.create(null);
    const candidates = {};
    for (let seat = 1; seat <= count; seat++) {
      const list = mayHuan(seat) ? all : noHuan;
      if (seat === 1) {
        const lordChars = list.filter((id) => isLordChar(SGS.Characters[id]));
        const normalChars = list.filter((id) => !isLordChar(SGS.Characters[id]));
        const lordPool = [];
        if (lordChars.length) {
          lordPool.push(lordChars[0]);
          used[lordChars[0]] = true;
        }
        // 5 名普通武将（不足时用剩余任意武将补齐）→ 主公共 6 张候选
        const fillers = normalChars.concat(lordChars.slice(1));
        for (let i = 0; i < fillers.length && lordPool.length < LORD_CAND; i++) {
          const id = fillers[i];
          if (used[id]) continue;
          used[id] = true;
          lordPool.push(id);
        }
        candidates[1] = shuffle(lordPool, rng);         // 主公 6 张候选
      } else {
        const pick = [];
        for (let i = 0; i < list.length && pick.length < OTHER_CAND; i++) {
          const id = list[i];
          if (used[id]) continue;
          used[id] = true;
          pick.push(id);
        }
        candidates[seat] = pick;
      }
    }
    return candidates;
  }

  function shuffle(list, rng) {
    if (typeof SGS.shuffleWith === 'function') return SGS.shuffleWith(list.slice(), rng);
    const arr = list.slice();
    const r = typeof rng === 'function' ? rng : Math.random;
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  /**
   * 联机军争的「均匀档位」候选将池（2027-01-02）：
   * 张数与幻势力规则与 dealCandidates 相同（主公 6 张 = 1 常备主公技 + 5 普通；其余座位各 4 张；
   * 玩家座位可抽到幻势力、AI 座位排除幻势力；全局不放回），区别只在「怎么挑」：
   *   · 每个座位挑选前，把「该座位可用且尚未被挑走」的角色按 data/character-tiers.js 的
   *     强度档位排成梯队（高 → 低），再用 CharacterTiers.dealSpread 从剩余梯队等分成 n 段
   *     各取 1 张 —— 每个座位的候选都均匀横跨 10 → 1 档（不会有人全拿强将 / 全拿弱将）；
   *   · 主公位的 1 张常备主公技武将随机取，其余 5 张同样按梯队均匀抽；
   *   · 返回前每组内部洗牌，面板展示顺序不暴露强弱。
   * 没有档位表时退回原 dealCandidates（整体洗牌切片）。
   */
  function dealCandidatesSpread(count, rng, humanSeats) {
    const T = SGS.CharacterTiers;
    if (!T || typeof T.dealSpread !== 'function' || typeof T.rankByTier !== 'function') {
      return dealCandidates(count, rng, humanSeats);
    }
    const LORD_CAND = 6;
    const OTHER_CAND = 4;
    const mayHuan = (seat) => Array.isArray(humanSeats) && humanSeats.indexOf(seat) >= 0;
    const all = allCharIds();
    const noHuan = all.filter((id) => !isHuanChar(id));
    const used = Object.create(null);
    const candidates = {};
    for (let seat = 1; seat <= count; seat++) {
      const base = mayHuan(seat) ? all : noHuan;
      const avail = base.filter((id) => !used[id]);
      if (seat === 1) {
        const lordChars = shuffle(avail.filter((id) => isLordChar(SGS.Characters[id])), rng);
        const normalChars = avail.filter((id) => !isLordChar(SGS.Characters[id]));
        const lead = lordChars.shift() || null;
        const ladder = T.rankByTier(normalChars.concat(lordChars), rng);
        const picks = T.dealSpread(ladder, [LORD_CAND - (lead ? 1 : 0)], rng)[0] || [];
        const lordPool = lead ? [lead].concat(picks) : picks;
        lordPool.forEach((id) => { used[id] = true; });
        candidates[1] = shuffle(lordPool, rng);
      } else {
        const ladder = T.rankByTier(avail, rng);
        const pick = (T.dealSpread(ladder, [OTHER_CAND], rng)[0] || []).slice();
        pick.forEach((id) => { used[id] = true; });
        candidates[seat] = pick;
      }
    }
    return candidates;
  }

  /**
   * 生成本地单机军争开局计划：
   *   · 玩家选定身份（主公 / 忠臣 / 反贼 / 内奸）；其余身份随机分给 AI；
   *   · 主公固定一号位；其余座位随机，按逆时针（座位号递增）行动；
   *   · 武将池全局不放回：主公先获 6 张候选（1 名常备主公技武将 + 5 名普通
   *     武将），其余每名角色依次获 4 张；未选中的候选弃置，不再给别人。
   * @param {object} opts { count: 5|8, playerRole: 'lord'|'loyal'|'rebel'|'renegade',
   *                        rng?: Function }
   * @returns {{count:number, humanSeat:number, roles:string[],
   *            candidates:Object<number,string[]>, lordSeat:number}}
   */
  function createPlan(opts) {
    opts = opts || {};
    const count = (Number(opts.count) === 8) ? 8 : 5;
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
    const conf = COUNTS[count];
    let playerRole = opts.playerRole;
    if (!ROLE_NAMES[playerRole] || !conf[playerRole]) {
      // 未指定 / 非法：随机一个身份（将来联机随机分配同用这一支）
      const bag = [];
      Object.keys(conf).forEach((k) => {
        for (let i = 0; i < conf[k]; i++) bag.push(k);
      });
      playerRole = shuffle(bag, rng)[0];
    }
    // 玩家座位：主公固定一号位；其他身份随机落在 2..count
    const humanSeat = playerRole === 'lord'
      ? 1 : (2 + Math.floor(rng() * (count - 1)));

    // 角色多集合：扣除玩家身份后，主公（若玩家不是主公）占用 1 号位
    const bag = [];
    Object.keys(conf).forEach((k) => {
      for (let i = 0; i < conf[k]; i++) bag.push(k);
    });
    const takeOne = (role) => {
      const i = bag.indexOf(role);
      if (i >= 0) bag.splice(i, 1);
    };
    takeOne(playerRole);
    if (playerRole !== 'lord') takeOne('lord');
    const restSeats = [];
    for (let s = 2; s <= count; s++) if (s !== humanSeat) restSeats.push(s);
    const restRoles = shuffle(bag, rng);
    const roles = new Array(count).fill(null);
    roles[humanSeat - 1] = playerRole;
    if (playerRole !== 'lord') roles[0] = 'lord';
    restSeats.forEach((seat, i) => { roles[seat - 1] = restRoles[i] || 'loyal'; });

    // 候选将池：全局不放回（玩家座位可抽到幻势力；其余 AI 座位排除幻势力）
    const candidates = dealCandidates(count, rng, [humanSeat]);
    return { count, humanSeat, roles, candidates, lordSeat: 1, playerRole };
  }

  /**
   * 联机军争牌桌开局计划：与玩家视角无关，按座位 1..count 给出身份与候选将池。
   *   · 一号位必为主公（其余身份随机）；
   *   · 候选全局不放回：主公 6 张（1 名常备主公技武将 + 5 名普通），其余座位各 4 张。
   * @returns {{count:number, roles:string[], candidates:Object<number,string[]>, lordSeat:number}}
   */
  function createTablePlan(opts) {
    opts = opts || {};
    const count = (Number(opts.count) === 8) ? 8 : 5;
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
    const conf = COUNTS[count];
    const bag = [];
    Object.keys(conf).forEach((k) => {
      for (let i = 0; i < conf[k]; i++) bag.push(k);
    });
    const roles = shuffle(bag, rng);
    // 主公必须坐一号位（先手）
    const li = roles.indexOf('lord');
    if (li > 0) {
      const t = roles[0];
      roles[0] = roles[li];
      roles[li] = t;
    }
    // 候选将池：全局不放回（主公 6 张：1 名常备主公技武将 + 5 名普通；其余座位各 4 张）
    // ★ opts.aiSeats（可选）= AI 空位对应的座位号数组：这些座位的候选池排除幻势力；
    //   未传时所有座位都按玩家算（仍可抽到幻）。
    const aiSeats = Array.isArray(opts.aiSeats) ? opts.aiSeats.map(Number) : [];
    const humanSeats = [];
    for (let s = 1; s <= count; s++) {
      if (aiSeats.indexOf(s) < 0) humanSeats.push(s);
    }
    const candidates = dealCandidatesSpread(count, rng, humanSeats);
    return { count, roles, candidates, lordSeat: 1 };
  }

  /** AI 从自己的候选里选一名（随机但可注入 rng 便于测试） */
  function aiPick(candidateIds, rng) {
    const list = (candidateIds || []).slice();
    if (!list.length) return null;
    const r = typeof rng === 'function' ? rng : Math.random;
    return list[Math.floor(r() * list.length)] || list[0];
  }

  /**
   * 胜负判定（纯函数，读 player.dead / player.identity）。
   * 返回 { camp, label, winner } 或 null（未分胜负）：
   *   · 内奸：其他所有角色阵亡（仅剩内奸一人存活）→ 内奸胜；
   *   · 主公阵亡 → 反贼胜（内奸独活的情形已在上一条吃掉）；
   *   · 所有反贼与内奸均阵亡（主公存活）→ 主公 / 忠臣阵营胜。
   * 说明：主公阵亡后若仍有反贼达成「主公阵亡」条件即反贼胜；同时也符合
   * 主公阵营「反贼与内奸均阵亡」的极端情形按「主公阵亡 → 反贼优先」处理。
   */
  function evaluateWinner(players) {
    const list = (players || []).filter(Boolean);
    const alive = list.filter((p) => !p.dead);
    const lord = list.find((p) => p.identity === 'lord') || null;
    if (!lord || lord.dead) {
      if (alive.length === 1 && alive[0].identity === 'renegade') {
        return { camp: 'renegade', label: '内奸', winner: alive[0] };
      }
      const rebels = alive.filter((p) => p.identity === 'rebel');
      return { camp: 'rebel', label: '反贼', winner: rebels[0] || null };
    }
    const anyRebel = alive.some((p) => p.identity === 'rebel');
    const anyRenegade = alive.some((p) => p.identity === 'renegade');
    if (!anyRebel && !anyRenegade) {
      return { camp: 'lord', label: '主公 / 忠臣', winner: lord };
    }
    return null;
  }

  SGS.Junzheng = {
    ROLE_NAMES,
    ROLE_SHORT,
    OVER_DELAY_MS,
    COUNTS,
    campOf,
    roleName,
    roleShort,
    isLordChar,
    createPlan,
    createTablePlan,
    dealCandidatesSpread,
    aiPick,
    evaluateWinner
  };
})(typeof window !== 'undefined' ? window : globalThis);
