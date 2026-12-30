/**
 * core.js
 * 全局命名空间与通用工具。
 * 纯前端项目，不使用打包器：各文件按顺序通过 <script> 引入，
 * 统一挂载到 window.SGS 命名空间下，双击 index.html 即可运行。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  /** 异步等待，用于让阶段流转与日志有可读的节奏 */
  SGS.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Fisher-Yates 洗牌（返回新数组，不改动入参）。
   * rng 可注入：联机时由主机下发同一个随机源 / seed，保证两端算出
   * 完全一致的座次与牌序；不传时行为与原来一样用 Math.random。
   */
  SGS.shuffleWith = function (arr, rng) {
    const a = arr.slice();
    const rand = typeof rng === 'function' ? rng : Math.random;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  };

  /**
   * ★ 玩家侧可选项（顶栏勾选，仅本地对局生效，每局开始时由 UI 重置为默认）：
   *   autoTakeover —— AI 托管：勾选后自己的所有决策交给 AI 处理
   *   skillAuto    —— 技能名 → 是否「触发时自动发动」。缺省视为 true；
   *                   显式设为 false 时，到点改为询问「是否发动【X】」。
   *   放在全局而不是 Game 实例上：SGS.isDecider 是纯函数（部分专项把它
   *   单独绑到普通对象上跑，没有 Game 实例可用），必须能读到同一份开关。
   */
  SGS.Options = SGS.Options || { autoTakeover: false, skillAuto: {} };

  /**
   * ★ 默认「不自动发动」的技能名。缺省情况下 skillAutoEnabled 返回 true
   *   （与旧行为一致：伤逝 / 渐营一达成条件就自动摸牌），但【称象】这类
   *   需要玩家逐张权衡（点数和不大于 13）的技能、【涯角】这类每个回合外
   *   响应都要选「给谁 / 拆谁」的技能，默认应由玩家自己决定 ——
   *   顶栏勾选框默认不勾，到点先问「是否发动」。
   */
  SGS.SKILL_AUTO_DEFAULT_OFF = ['称象', '涯角', '利驭', '反馈', '鬼才', '归心',
    '天妒', '筹策', '雷击', '鬼道', '行殇', '放逐', '好施'];

  /** 该技能是否处于「自动发动」状态（未设置过按技能自己的默认值） */
  SGS.skillAutoEnabled = function (name) {
    const map = SGS.Options && SGS.Options.skillAuto;
    if (map && map[name] === false) return false;
    if (map && map[name] === true) return true;
    return (SGS.SKILL_AUTO_DEFAULT_OFF || []).indexOf(name) < 0;
  };

  /**
   * ★ 这个座位的决策要不要「问人」：本地真人 / 远端联机玩家都要挂起
   *   Promise 等输入，只有纯 AI 才自动决策。
   *   写成全局纯函数而不是只挂 Game.prototype：部分专项会把 Game 的方法
   *   单独绑到普通对象上跑，那里没有 Game 实例方法可用。
   *
   *   ★ AI 托管：本地真人勾选托管后视同纯 AI（isDecider = false），
   *   所有 `if (SGS.isDecider(...)) → 问人 / else → AI 决策` 的分支会
   *   自动改走 AI。远端玩家（isRemote）不受本地开关影响 —— 托管只接管
   *   自己这一台机器的操作。
   */
  SGS.isDecider = function (player) {
    if (!player) return false;
    // ★ 已阵亡的角色不再做任何决策（玩家侧转为观战）：即使后续有遗漏的
    //   询问点，也不会挂起等待一个死人。
    if (player.dead) return false;
    if (SGS.Options && SGS.Options.autoTakeover &&
        player.isHuman && !player.isRemote) return false;
    return !!(player.isHuman || player.isRemote);
  };

  /** 默认洗牌入口：保持原有签名与行为（Math.random） */
  SGS.shuffle = function (arr) {
    return SGS.shuffleWith(arr, Math.random);
  };

  /** 自增 id 生成器 */
  SGS.uid = (function () {
    let n = 0;
    return (prefix) => (prefix || 'id') + '_' + ++n;
  })();

  /**
   * 一个完整回合的六个阶段（三国杀标准回合流程）。
   * 主循环 Game.runTurn() 会严格依次遍历本数组。
   */
  SGS.PHASES = [
    { key: 'prepare', name: '准备阶段' },
    { key: 'judge',   name: '判定阶段' },
    { key: 'draw',    name: '摸牌阶段' },
    { key: 'play',    name: '出牌阶段' },
    { key: 'discard', name: '弃牌阶段' },
    { key: 'end',     name: '结束阶段' }
  ];

  /** 座位号文字（一号位 = 先手），UI 读取 player.seat 渲染 */
  SGS.SEAT_LABELS = ['一', '二', '三', '四', '五', '六', '七', '八'];
  SGS.seatLabel = function (seat) {
    return SGS.SEAT_LABELS[seat - 1] || String(seat);
  };

  /**
   * ★ 座次规则表：按「模式」分派 1..N 序号如何分配给场上角色。
   *
   * 1v1 / 2v2 都启用「随机分配」：生成 1..N 的序号洗牌后发给每个角色，
   * 再按序号升序重排 players —— players[0] 即一号位（先手），不再恒为玩家。
   *
   * 斗地主 / 军争的排序规则各不相同（地主固定一号位、身份局按主公起算等），
   * 将来各加一条 rule 即可，绝不会误用已登记模式的洗牌。
   * 未登记的 mode 一律「按给定顺序编号、不随机」，因此自测与未接入模式的
   * 入口行为完全确定，不会因随机先手而偶发失败。
   *
   * @param {Array} players 场上角色
   * @param {string} mode 模式 id
   * @param {Function} [rng] 可注入随机源（联机主机同步 seed 时用）
   * @returns {Array} 按座位号升序排列的行动顺序数组
   */
  SGS.SEAT_RULES = {
    '1v1': function (list, rng) {
      const n = list.length;
      const seats = SGS.shuffleWith(
        Array.from({ length: n }, (_, i) => i + 1), rng);
      list.forEach((p, i) => { p.seat = seats[i]; });
      return list.slice().sort((a, b) => a.seat - b.seat);
    },
    // ★ 2v2：四人局，1/4 号位同阵营、2/3 号位同阵营。
    //   座次随机发 1..4（谁先手、谁坐 4 号位多摸一张都由它决定），
    //   阵营永远跟着座位号走，所以「同一阵营」= 座位 1/4 或 2/3。
    '2v2': function (list, rng) {
      const n = list.length;
      const seats = SGS.shuffleWith(
        Array.from({ length: n }, (_, i) => i + 1), rng);
      list.forEach((p, i) => { p.seat = seats[i]; });
      return list.slice().sort((a, b) => a.seat - b.seat);
    },
    // ★ 斗地主：地主固定一号位、两名农民 2 / 3 号位。
    //   座位在构造对局时就已经排好（单机由「谁叫地主」决定，联机由房主
    //   按房间座位 / 叫地主结果下发），这里**绝不重新随机** —— 地主是谁
    //   必须两端完全一致，否则阵营与身份会错位。
    'ddz': function (list) {
      return list.slice().sort((a, b) => (Number(a.seat) || 0) - (Number(b.seat) || 0));
    },
    // ★ 军争（身份局）：主公固定一号位，其余按座位号逆时针依次行动；
    //   座位由开局计划（junzheng.js createPlan / 未来联机房主）预先排好，
    //   这里只按座位号排序，绝不重新随机。
    'junzheng': function (list) {
      return list.slice().sort((a, b) => (Number(a.seat) || 0) - (Number(b.seat) || 0));
    }
  };

  /**
   * ★ 2v2 阵营：1 / 4 号位为「甲」，2 / 3 号位为「乙」。
   *   座位号是全局唯一的，所以联机时两端算出来的阵营一定一致，
   *   不依赖「谁是房主 / 谁是玩家」这种视角信息。
   */
  SGS.teamOfSeat = function (seat) {
    return (Number(seat) === 1 || Number(seat) === 4) ? 'A' : 'B';
  };
  /** 阵营名（日志 / 结算用） */
  SGS.teamName = function (team) {
    return team === 'A' ? '一四号位阵营' : '二三号位阵营';
  };
  /**
   * ★ 身份字样：自己「主」、同阵营「友」、其它「敌」。
   *   2v2 之外（1v1 / 自测）保持原来的「主 / 敌」，不引入新字样。
   */
  SGS.identityOf = function (viewer, player, teamMode) {
    if (!player) return '';
    if (player === viewer) return '主';
    if (!teamMode || !viewer) return '敌';
    return player.team && viewer.team && player.team === viewer.team ? '友' : '敌';
  };

  SGS.assignSeats = function (players, mode, rng) {
    const list = players.slice();
    const rule = mode && SGS.SEAT_RULES[mode];
    if (typeof rule !== 'function') {
      // 未登记模式：保持原顺序，只补序号（不偷偷随机、不重排）
      list.forEach((p, i) => { if (!p.seat) p.seat = i + 1; });
      return list;
    }
    const ordered = rule(list, rng);
    ordered.forEach((p, i) => {
      p.seat = Math.max(1, Number(p.seat) || i + 1);
    });
    return ordered;
  };

  /**
   * 座位距离（三国杀标准判定）：
   * 两名角色沿座位圈顺时针 / 逆时针两条路径中，较短一侧所隔的座位数。
   * 相邻 = 1，自己与自己 = 0；n 人局中 distance = min(|i-j|, n-|i-j|)。
   *
   * 这是纯函数（只吃人数与下标），便于单测；Game.distance() 在它之上叠加
   * 坐骑 / 装备的修正（+1 马 / -1 马已接入），本函数保持纯座位距离不变。
   */
  SGS.seatDistance = function (n, i, j) {
    if (i === j || i < 0 || j < 0 || n <= 1) return 0;
    const diff = Math.abs(i - j);
    return Math.min(diff, n - diff);
  };

  /**
   * 角色图片文件名规则（素材放 assets/characters/）：
   *   <势力大写拼音>-<名字拼音>.webp
   * 例：晋·杜预 → JIN-DuYu.webp，蜀·张飞 → SHU-ZhangFei.webp。
   * 同名角色若存在不同势力版本，用不同前缀区分（如 JIN-DuYu / QUN-DuYu）。
   * 拼音逐字连写、每字首字母大写、不标声调；ü 的写法：需要写出 ü 时用 v
   * （Lv / Nv），ü 省略两点（j / q / x / y 后的 u）时用 u（故是 DuYu 不是 DuYv）。
   * 卡牌图片放 assets/cards/，按「卡牌名称拼音.webp」，不加势力前缀
   * （卡牌无势力）；另有通用牌背 assets/cards/back.webp。
   * 所有图片加载失败都会自动回退到 CSS 绘制的原界面。
   */
  SGS.FACTION_PINYIN = {
    '蜀': 'SHU', '魏': 'WEI', '吴': 'WU', '群': 'QUN', '晋': 'JIN', '神': 'SHEN',
    // ★ 新势力「幻」（云外镜）：语音 / 立绘前缀 HUAN（如 HUAN-YunWaiJing.webp）
    '幻': 'HUAN'
  };
  SGS.factionPinyin = function (faction) {
    return SGS.FACTION_PINYIN[faction] || String(faction || 'QUN').toUpperCase();
  };

  /**
   * ★ 存活角色中与 player 左右相邻的角色（【魔吕布·罡拳】「相邻角色」）。
   *   按 game.players 数组（座位升序 / 逆时针行动顺序）环形取上一位 / 下一位
   *   存活角色，不计算坐骑 / 武器攻击范围；只剩自己时返回 []，两人存活时另一人
   *   只返回一次（既是左邻也是右邻）。
   */
  SGS.adjacentPlayers = function (game, player) {
    if (!game || !player || !Array.isArray(game.players)) return [];
    const alive = game.players.filter((p) =>
      p && !p.dead && !(typeof p.isDead === 'function' && p.isDead()));
    const i = alive.indexOf(player);
    if (i < 0 || alive.length <= 1) return [];
    const out = [];
    const prev = alive[(i - 1 + alive.length) % alive.length];
    const next = alive[(i + 1) % alive.length];
    if (prev && prev !== player) out.push(prev);
    if (next && next !== player && next !== prev) out.push(next);
    return out;
  };

  /** a 与 b 是否为场上的左右相邻角色（见 SGS.adjacentPlayers） */
  SGS.isAdjacent = function (game, a, b) {
    return !!b && SGS.adjacentPlayers(game, a).indexOf(b) >= 0;
  };

  /**
   * ★ 选将界面的势力排序口径：神 → 魏 → 蜀 → 吴 → 群 → 晋。
   *   筛选栏按钮顺序（index.html 的 `.pf-btn`）与角色卡排序共用这一份，
   *   两处必须一致（test/pickorder.js 会同时校验常量、DOM 顺序与渲染结果）。
   */
  // ★ 2026-12-30：「幻」为新势力，排在最后（index.html 筛选栏 / sandbox FACTIONS 同步）
  SGS.FACTION_ORDER = ['神', '魏', '蜀', '吴', '群', '晋', '幻'];

  /**
   * ★ 是否「主公」身份（主公技的唯一开关）：军争身份局开局由
   *   Game.applyJunzhengRoles() 给主公置 true；其它模式默认 false，主公技不可用。
   */
  SGS.isLord = function (player) {
    return !!(player && player.isLord === true);
  };

  /**
   * 按势力排序角色列表：先比势力在 `FACTION_ORDER` 中的位次（未知势力排最后），
   * 同势力内：**领衔角色**（`char.pickLead === true`，如蜀·刘备 / 魏·曹操 / 吴·孙权）
   * 排在同势力最前，其余保持传入顺序 = 角色登场先后（脚本引入顺序 = 加入项目的顺序）。
   * 不改原数组，返回新数组。
   * @param {Array} list 角色数据数组（{ faction, ... }）
   */
  SGS.sortByFaction = function (list) {
    const order = SGS.FACTION_ORDER || [];
    const rank = (c) => {
      const i = order.indexOf(c && c.faction);
      return i < 0 ? order.length : i;
    };
    // ★ 同势力内「领衔」优先（主公武将排最前），其次按原下标保序
    const leadRank = (c) => (c && c.pickLead === true) ? 0 : 1;
    return (list || [])
      .map((c, i) => ({ c, i }))
      .sort((a, b) => (rank(a.c) - rank(b.c)) ||
        (leadRank(a.c) - leadRank(b.c)) || (a.i - b.i))
      .map((x) => x.c);
  };

  /**
   * ★ 角色是否命中搜索关键词 —— **选将界面与演武面板共用这一份口径**：
   *   可搜「显示名 / 完整名 / 介绍名 / 称号 / 头像字 / 势力」，
   *   以及每个技能的「技能名 / 技能称号 / 技能描述」。
   *   空关键词（或纯空白）视为全部命中。
   * @param {object} c 角色数据（characters/*.js 导出对象）
   * @param {string} query
   * @returns {boolean}
   */
  SGS.matchesCharQuery = function (c, query) {
    if (!c) return false;
    const q = String(query == null ? '' : query).trim().toLowerCase();
    if (!q) return true;
    const skills = c.skills || (c.skill ? [c.skill] : []);
    const hay = [c.displayName, c.name, c.introName, c.title, c.clan, c.form, c.avatar, c.faction]
      .concat(skills.map((sk) => (sk ? [sk.name, sk.titles, sk.desc].filter(Boolean).join(' ') : '')))
      .filter(Boolean).join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  };

  /**
   * 生成角色图片文件名。
   * data.image 可以写完整名（SHU-ZhangFei.webp），也可以只写名字拼音
   * （ZhangFei.webp）——后者会按 data.faction 自动补上势力前缀，避免新增
   * 角色时漏写。已带「全大写字母-」前缀的文件名一律原样返回，不重复补。
   */
  SGS.characterImageFile = function (char) {
    if (!char || !char.image) return null;
    const file = char.image;
    if (/^[A-Z]+-/.test(file)) return file;
    return SGS.factionPinyin(char.faction) + '-' + file;
  };

  /**
   * ★ 角色在某个场景「实际发动」的转化技能名。
   *
   * 多技能角色不能一律用 skill.name：诸葛亮的 skill.name 是【火计】，
   * 但无懈响应那张黑牌转化发动的是【看破】。写日志时若取错，日志兜底
   * 会播错技能大字与语音（火计），再叠加看破的显式埋点就成了「同时播
   * 火计 + 看破两个音频」。
   *
   * 角色可用 skill.buttonName(scene) 区分场景（'play' / 'respond' /
   * 'brink' / 'wuxie'）；未实现时回退到 skill.name。日志、技能横幅、
   * 技能语音统一取这个值，保证「日志里写谁 → 就播谁」。
   */
  SGS.skillNameFor = function (player, scene) {
    const sk = player && (player.skill ||
      (player.char && player.char.skill));
    if (!sk) return null;
    if (typeof sk.buttonName === 'function') {
      const n = sk.buttonName(scene || 'play');
      if (n) return n;
    }
    return sk.name || null;
  };

  /**
   * ★「限定技 / 一次性主动技」的统一查询入口。
   * 角色在自己的 skill.actions 里声明 {name, scenes, usable?, run(game,player,scene)}：
   * UI 用它点亮右下技能按钮，Game 用它分发行动，AI 用它决定是否发动。
   * 全部只读玩家当前 skill 视图，因此涅槃后动态获得的技能自动参与。
   */
  SGS.findSkillAction = function (player, name, scene, game) {
    const sc = scene || 'play';
    const sk = player && (player.skill || (player.char && player.char.skill));
    if (sk && name && sk.actions) {
      const own = sk.actions.find((a) => a && a.name === name &&
        (a.scenes || ['play']).indexOf(sc) >= 0);
      if (own) return own;
    }
    // ★ 客座主动技（`skill.guestActions`）：技能属于别的角色，但由当前玩家
    //   在自己的场景里发动 —— 典型是【张角·黄天】主公技：其他群势力角色
    //   于其出牌阶段交给张角一张【闪】或♠手牌。由 guestActions 的 usable
    //   判断「这名玩家此刻是否可以用它」。
    if (!name || !game || !Array.isArray(game.players)) return null;
    for (const owner of game.players) {
      if (!owner || owner === player) continue;
      const osk = (owner.char && owner.char.skill) || null;
      const list = osk && osk.guestActions;
      if (!Array.isArray(list)) continue;
      const a = list.find((x) => x && x.name === name &&
        (x.scenes || ['play']).indexOf(sc) >= 0);
      if (!a) continue;
      if (typeof a.usable !== 'function' || a.usable(player, sc, game, owner)) {
        return a;
      }
    }
    return null;
  };

  /** 这个一次性技能此刻能否发动（每局一次的状态记在 player.usedSkillActions） */
  SGS.canUseSkillAction = function (player, name, scene, game) {
    const action = SGS.findSkillAction(player, name, scene, game);
    if (!action) return false;
    // once!==false 的是限定技（每局一次）；翦灭这类「出牌阶段限一次」
    // 自己用 usable 判断本回合状态，不写进 usedSkillActions。
    if (action.once !== false &&
        player && player.usedSkillActions && player.usedSkillActions[name]) return false;
    // ★ 第 4 个参数 game 可选：个别技能的可发动性要看场上局势
    //   （【离间】至少需要两名男性角色），拿不到对局信息时技能自己容错。
    if (typeof action.usable === 'function' &&
        !action.usable(player, scene || 'play', game)) return false;
    return true;
  };

  /**
   * 当前场景所有可发动的一次性技能。
   * ★ 第 3 参 game 可选：个别技能的 usable 依赖场上局势（【剑合】要判
   *   敌方角色池），AI 侧调用时应把对局传进来；不传时技能自己容错。
   */
  SGS.availableSkillActions = function (player, scene, game) {
    const sc = scene || 'play';
    const sk = player && (player.skill || (player.char && player.char.skill));
    const out = (sk && sk.actions ? sk.actions : []).filter((a) => a &&
      SGS.canUseSkillAction(player, a.name, sc, game));
    // ★ 其他角色 skill.guestActions 里当前玩家可发动的（【黄天】）：AI 的
    //   主动技循环 / 可用性查询同样能拿到；自己的常规技能按钮不受影响。
    if (game && Array.isArray(game.players)) {
      const seen = new Set(out.map((a) => a.name));
      for (const owner of game.players) {
        if (!owner || owner === player) continue;
        const osk = (owner.char && owner.char.skill) || null;
        const list = osk && osk.guestActions;
        if (!Array.isArray(list)) continue;
        for (const a of list) {
          if (!a || seen.has(a.name)) continue;
          if ((a.scenes || ['play']).indexOf(sc) < 0) continue;
          if (SGS.canUseSkillAction(player, a.name, sc, game)) {
            out.push(a);
            seen.add(a.name);
          }
        }
      }
    }
    return out;
  };

  /** 由 ui.js 注入的日志函数，纯逻辑层可在没有 UI 的环境里安全调用 */
  SGS.log = null;

  /**
   * 由 Game 注入的「手牌离手」回调：Player.removeCard() 移走手牌后触发。
   * 【伤逝】的触发条件是「手牌数小于 X 后」，所以必须挂在这里而不是
   * 只挂失血钩子。同一时刻只有一个权威 Game，回调直接指向它的排队入口
   * （Game.queueHandBelowX —— 只登记，等当前同步流程走完再结算，避免摸牌
   * 动画插进调用方的动画里）；没有 Game（纯 Player 自测）时保持 null，安全跳过。
   */
  SGS.onHandRemoved = null;
})(typeof window !== 'undefined' ? window : globalThis);
