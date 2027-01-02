/**
 * net/protocol.js — 联机消息协议：远程 UI 参数打包 / 回传值解包 / 权威快照
 *
 * 设计核心（这是「主机权威」能做到最小侵入的关键）：
 *
 *   1) 主机不把「规则」发给客机，只把「该远端玩家做一次决策」转发出去。
 *      转发的是 UI 方法名 + waitXXX 的原始参数，参数里的 Player / Card /
 *      Game / filter 函数统一打包成可 JSON 化的描述。客机收到后调用自己
 *      的真实 SGS.UI[method](...)，于是全部界面（选牌 / 目标 / 五谷 /
 *      火计看牌 / 无懈…）原样复用，一行界面代码都不用重写。
 *
 *   2) 客机点完确认后，把 finish() 的值回传。主机按牌 id / 座位号还原成
 *      自己内存里的**真对象**再交给规则层，所以规则层完全不知道有网络。
 *
 *   3) 隐藏信息：主机下发的快照按「客机座位」裁剪 —— 客机看得到自己的
 *      全部手牌，对手手牌只给张数；牌堆顺序、判定牌内容从不外发。
 *      这也是选「主机权威」而不是「双端重放」的主要理由。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Net = SGS.Net || (SGS.Net = {});
  const P = Net.Protocol || (Net.Protocol = {});

  P.VERSION = 1;

  function isGame(v) { return !!(v && v.players && v.deck && typeof v.runTurn === 'function'); }
  function isPlayer(v) { return !!(v && v.char && Array.isArray(v.hand) && v.equips); }
  function isCard(v) { return !!(v && v.id != null && v.type != null && !isPlayer(v)); }

  /** 列出某个座位当前「看得见」的全部牌，供 filter 函数求值与回传解包 */
  P.visibleCards = function (game, seat) {
    const map = {};
    const add = (c) => { if (c && c.id != null) map[c.id] = c; };
    (game.players || []).forEach((p) => {
      if (p.seat === seat) (p.hand || []).forEach(add);
      (p.equips ? Object.keys(p.equips) : []).forEach((k) => add(p.equips[k]));
      (p.delayed || []).forEach(add);
    });
    (game.showcase || []).forEach(add);
    if (game.ui && game.ui.wuguSession) (game.ui.wuguSession.cards || []).forEach(add);
    return map;
  };

  /** 在真实 Game 里按 id 找回同一张牌对象（规则层会做引用比较） */
  P.findCard = function (game, id) {
    if (!game || id == null) return null;
    const zones = [];
    (game.players || []).forEach((p) => {
      zones.push(p.hand || [], p.delayed || []);
      if (p.equips) Object.keys(p.equips).forEach((k) => { if (p.equips[k]) zones.push([p.equips[k]]); });
    });
    if (game.deck) {
      zones.push(game.deck.cards || [], game.deck.discardPile || []);
    }
    if (game.showcase) zones.push(game.showcase);
    if (game.ui && game.ui.wuguSession) zones.push(game.ui.wuguSession.cards || []);
    for (const z of zones) {
      for (const c of z) if (c && String(c.id) === String(id)) return c;
    }
    return null;
  };

  P.findPlayer = function (game, seat) {
    return (game.players || []).find((p) => String(p.seat) === String(seat)) || null;
  };

  /* ---------------- 主机 → 客机：ask 参数打包 ---------------- */
  /**
   * @param {Array} args waitXXX 的原始参数
   * @param {Game} game 权威 Game（用于对 filter 函数求值）
   * @param {number} viewerSeat 收信方座位
   */
  P.packArgs = function (args, game, viewerSeat) {
    const pool = P.visibleCards(game, viewerSeat);
    const ids = Object.keys(pool);
    // ★ 只用「当前递归路径」防环，不能用全局 seen 去重：
    //   ask 的第一个参数 user 往往同时出现在 targets 里（火攻 / 三陈 /
    //   铁索都可以指定自己）。用全局 seen 时第二次遇到同一个角色会写成
    //   null，客机解包后目标列表里自己变成 null → 点自己的角色框被判定为
    //   「不是合法目标」，就是「客机三陈选不了自己」的根因。
    const path = [];

    function walk(v) {
      if (v == null || typeof v === 'number' || typeof v === 'boolean' ||
          typeof v === 'string') return v;
      if (typeof v === 'function') {
        // 把「哪些牌可点」求值成 id 白名单，避免序列化函数
        const allow = [];
        ids.forEach((id) => {
          try { if (v(pool[id])) allow.push(id); } catch (e) {}
        });
        return { __t: 'fn', allow: allow };
      }
      if (path.indexOf(v) >= 0) return null;   // 真正的环形引用
      // 叶子对象（Game / 角色 / 牌）不会继续递归，不需要进出栈
      if (isGame(v)) return { __t: 'game' };
      if (isPlayer(v)) return { __t: 'p', seat: v.seat };
      if (isCard(v)) return { __t: 'c', card: plainCard(v) };
      path.push(v);
      let out;
      if (Array.isArray(v)) {
        out = v.map(walk);
      } else {
        out = {};
        Object.keys(v).forEach((k) => {
          if (k === 'resolve' || k === 'game') return;  // 不传内部字段
          out[k] = walk(v[k]);
        });
      }
      path.pop();
      return out;
    }
    return (args || []).map(walk);
  };

  /** Card 是纯数据对象，逐字段拷一份（去掉可能的循环引用） */
  function plainCard(c) {
    return {
      id: c.id, type: c.type, name: c.name, suit: c.suit, rank: c.rank,
      color: c.color, category: c.category, image: c.image || null,
      mark: c.mark || null,
      // ★ 转化牌（【国色】♦ 当【乐不思蜀】进判定区）：客机要按当作的牌显示
      //   判定区标记与「当【X】」小字，实体牌面仍是 original
      asType: c.asType || null, asName: c.asName || null,
      // ★ 初始手牌「炁」（【魔吕布·夺炁】）：归属座位号；客机手牌角标 /
      //   角色技能判断「上一张牌是否为炁」都靠它
      qi: (c.qi != null) ? c.qi : null
    };
  }
  P.plainCard = plainCard;

  /* ---------------- 客机：解包 ask 参数 ---------------- */
  P.unpackArgs = function (packed, viewGame) {
    const pool = P.visibleCards(viewGame, viewGame.viewerSeat);
    function walk(v) {
      if (!v || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map(walk);
      switch (v.__t) {
        case 'game': return viewGame;
        case 'p': return P.findPlayer(viewGame, v.seat);
        case 'c': {
          const real = pool[v.card && v.card.id];
          if (real) return real;
          // 目标手牌 / 五谷亮牌等不在自己牌池里：用数据造一个可显示对象
          const c = Object.assign({}, v.card || {});
          c.name = c.name || (SGS.Cards && SGS.Cards.nameOf ? SGS.Cards.nameOf(c.type) : c.type);
          return c;
        }
        case 'fn': {
          const allow = v.allow || [];
          return (c) => !!c && allow.indexOf(c.id) >= 0;
        }
        default: {
          const out = {};
          Object.keys(v).forEach((k) => { out[k] = walk(v[k]); });
          return out;
        }
      }
    }
    return (packed || []).map(walk);
  };

  /* ---------------- 客机 → 主机：回传值打包 / 解包 ---------------- */
  P.packAct = function (value) {
    function walk(v) {
      if (v == null || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map(walk);
      if (isPlayer(v)) return { __t: 'p', seat: v.seat };
      if (isCard(v)) return { __t: 'c', id: v.id };
      const out = {};
      Object.keys(v).forEach((k) => { out[k] = walk(v[k]); });
      return out;
    }
    return walk(value);
  };

  P.unpackAct = function (value, game) {
    function walk(v) {
      if (!v || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map(walk);
      if (v.__t === 'p') return P.findPlayer(game, v.seat);
      if (v.__t === 'c') return P.findCard(game, v.id) || v;
      const out = {};
      Object.keys(v).forEach((k) => { out[k] = walk(v[k]); });
      return out;
    }
    return walk(value);
  };

  /* ---------------- 主机 → 客机：表现层事件（飞牌 / 受击 / 面板） ---------------- */
  /**
   * ★ 为什么要单独一套 packFxArgs，而不复用 packArgs：
   *   packArgs 会把函数「求值成 id 白名单」，但表现层 opts 里的 onArrive
  *   是「把牌 push 进手牌」的闭包，一旦被遍历求值就会在主机上真的改状态。
   *   所以这里把所有函数 / DOM 节点 / 布局矩形直接丢掉，只留纯数据。
   */
  function isDomLike(v) {
    return !!(v && (v.nodeType != null || v.nodeName != null ||
      (v.classList && v.style && typeof v.appendChild === 'function')));
  }
  P.packFxArgs = function (args, game, viewerSeat) {
    function walk(v, depth) {
      if (v == null || typeof v === 'number' || typeof v === 'boolean' ||
          typeof v === 'string') return v;
      if (typeof v === 'function' || isDomLike(v)) return null;
      if (depth > 8) return null;
      if (isGame(v)) return { __t: 'game' };
      if (isPlayer(v)) return { __t: 'p', seat: v.seat };
      if (isCard(v)) return { __t: 'c', card: plainCard(v) };
      // 布局矩形（{left,top,width,height}）不该跨端
      if (v.left != null && v.top != null && v.width != null &&
          !v.id && !v.type) return null;
      if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
      const out = {};
      Object.keys(v).forEach((k) => {
        if (k === 'onArrive' || k === 'committedItem' || k === 'targetRect' ||
            k === 'resolve' || k === 'game') return;
        out[k] = walk(v[k], depth + 1);
      });
      return out;
    }
    return (args || []).map((a) => walk(a, 0));
  };

  /** 把一张实体牌换成牌背（对手摸牌 / 暗手牌被牵，绝不外泄牌面） */
  P.backCard = function (c) {
    return { id: c && c.id != null ? c.id : ('__back_' + Math.random().toString(36).slice(2, 8)),
      type: 'back', name: '牌背', suit: '', rank: '', color: 'black',
      category: 'hidden', image: null, mark: null };
  };
  P.hideCardFaces = function (arg) {
    if (Array.isArray(arg)) return arg.map((c) => P.backCard(c));
    return P.backCard(arg);
  };

  /**
   * ★★ 「谁能看到这张牌的正面」——全局唯一判据（绝对判断）。
   *
   *   规则（主公需求）：只有【牌的提供者】和【获得者】能看到正面，
   *   场上其他任何人都只能看到牌背。
   *   · 摸牌 / 判定这类「牌来自牌堆」的场合没有提供者，于是只有获得者能看。
   *   · 例外：这张牌本身就是【全场公开】的（五谷丰登亮出的牌、装备区 /
   *     判定区的明牌）→ 所有人都看正面。公开牌再藏牌背反而是错的。
   *
   *   为什么必须是座位号比对：任何「谁是 human / 谁是 aiPlayer」的判断都
   *   隐含 1 主机 1 客机，多人局里第三、第四个玩家会被错判成「对手」而
   *   白看牌面（或反过来自己被当对手，明明自己拿的牌却显示牌背）。
   *   座位号是全局唯一的，跟视角、人数、谁是房主都无关。
   *
   * @param {number|string} viewerSeat   收件人（要看牌的那位）的座位号
   * @param {number|string} providerSeat 牌的提供者座位号（来自牌堆时传 null）
   * @param {number|string} receiverSeat 牌的获得者座位号（亮牌 / 弃牌时传 null）
   * @param {boolean} publicFace         这张牌是否全场公开（默认 false）
   * @returns {boolean} 该收件人能否看到正面
   */
  P.canSeeFxFace = function (viewerSeat, providerSeat, receiverSeat, publicFace) {
    if (viewerSeat == null || viewerSeat === '') return false;
    // ★ 公开牌：人人看正面（座位号仍然必须已知，未知就按保守方向处理）
    if (publicFace) return true;
    const v = String(viewerSeat);
    const hit = (s) => s != null && s !== '' && String(s) === v;
    return hit(receiverSeat) || hit(providerSeat);
  };

  /**
   * ★ 从一次表现层调用里提炼「提供者 / 获得者」的座位号。
   *   主机广播、客机重放、测试都走这一个函数，保证两端口径完全一致。
   *
   * @param {string} name  表现层方法名（flyCard / flyCards / animateDraw / 其它）
   * @param {Array}  args  原始参数数组
   * @param {object} ctx   { localSeat, remoteSeats:[seat…] } 仅用于兼容旧调用：
   *                       没显式传 opts.toPlayer 时，按主机屏幕上的落点
   *                       'hand'(本机获得) / 'ai-hero'(远端获得) 还原获得者。
   * @returns {{providerSeat:number|null, receiverSeat:number|null, publicFace:boolean}}
   */
  P.fxFaceSeats = function (name, args, ctx) {
    ctx = ctx || {};
    const a = args || [];
    const seatOf = (p) => (p && p.seat != null) ? p.seat : null;
    const out = { providerSeat: null, receiverSeat: null, publicFace: false };
    // 摸牌：牌从牌堆来 → 没有提供者，只有获得者
    if (name === 'animateDraw') {
      out.receiverSeat = seatOf(a[1]);
      return out;
    }
    // ★【破军】移出游戏：原主是提供者（本人可看正面，其余人看牌背）
    if (name === 'exileCards') {
      out.providerSeat = seatOf(a[1]);
      return out;
    }
    // ★【破军】回合结束归还：只有获得者（原主）能看正面
    if (name === 'returnExiledCards') {
      out.receiverSeat = seatOf(a[1]);
      return out;
    }
    if (name !== 'flyCard' && name !== 'flyCards') return out;
    const opts = (a[2] && typeof a[2] === 'object' && !Array.isArray(a[2])) ? a[2] : {};
    const dest = opts.dest || 'showcase';
    // ★ 亮牌 / 弃置 / 装备 / 被拆被拆（过河拆桥）这类飞牌没有「获得者」，
    //   压根不是获得牌，不参与「提供者 / 获得者 / 公开」三态判定，
    //   正反面照旧由 opts.faceDown 决定（展示区本来就是公开亮牌）。
    if (dest !== 'hand' && dest !== 'ai-hero') return out;
    // ★ 全场公开的获得牌（五谷亮出的牌 / 装备区·判定区明牌被牵走）：
    //   人人看正面。只对「进手牌」的飞牌有意义，所以放在这道门之后。
    out.publicFace = !!opts.public;
    out.providerSeat = seatOf(a[1]);
    if (seatOf(opts.toPlayer) != null) {
      out.receiverSeat = seatOf(opts.toPlayer);
      return out;
    }
    // 兼容旧调用：调用方没给 toPlayer 时按落点还原（1v1 语境下的历史行为）
    if (dest === 'hand') out.receiverSeat = ctx.localSeat != null ? ctx.localSeat : null;
    else {
      const rs = ctx.remoteSeats || (ctx.remoteSeat != null ? [ctx.remoteSeat] : []);
      out.receiverSeat = rs.length === 1 ? rs[0] : null;
    }
    return out;
  };

  /**
   * ★ 视角翻转：主机算的 dest 是「主机屏幕上的落点」——
   *   'hand' = 主机自己收牌（客机是对手，只能看牌背飞向对手框），
   *   'ai-hero' = 远端（客机）收牌（客机屏幕上是我方手牌，应正面显示真牌面）。
   *
   * hide 由主机按「客机有没有权看这张牌」算好随帧下发：
   *   hide=true  → 牌面根本没下发（只有牌背占位），客机统一显示牌背、落点
   *                固定为对手框，绝不翻转成自己的手牌区。
   *   hide=false → 客机自己收牌 / 公开亮牌，按镜像翻转，正面朝上。
   * 两种情况都清掉 onArrive：客机状态只由权威快照决定。
   *
   * ★★ 这里曾有一个隐藏很深的烈性 bug：旧版对 args 做「全量递归」，
   *   animateDraw 的第 3 个参数是 Game（unpack 后就是 viewGame），而
   *   viewGame.ui === 真实 UI、UI.game === viewGame 构成环 —— 递归直接
   *   栈溢出，异常被 transport 的 try/catch 静默吞掉，表现就是「客机
   *   完全没有摸牌动画（自己的和对方的都没有）」，而飞牌类帧的 args[2]
   *   是普通 opts 不受影响，所以只有摸牌中招。
   *   现在只识别并翻转「opts 形状」的对象，Game / Player / 纯数据一律不深入。
   */
  P.unpackFxArgs = function (packed, viewGame, mySeat, hide) {
    const args = P.unpackArgs(packed, viewGame);
    const seen = new WeakSet();
    function isOptsLike(o) {
      return !!o && typeof o === 'object' && !Array.isArray(o) &&
        !isGame(o) && !isPlayer(o) && !isDomLike(o) &&
        ('dest' in o || 'faceDown' in o || 'onArrive' in o || 'toPlayer' in o);
    }
    function flip(v) {
      if (!v || typeof v !== 'object') return v;
      if (seen.has(v)) return v;
      seen.add(v);
      if (Array.isArray(v)) { v.forEach(flip); return v; }
      if (!isOptsLike(v)) return v;      // Game / Player / UI / 纯数据：绝不深入
      if (v.dest === 'hand' || v.dest === 'ai-hero') {
        if (hide) {
          v.dest = 'ai-hero';
          v.faceDown = true;
          v.onArrive = null;
        } else {
          v.dest = v.dest === 'hand' ? 'ai-hero' : 'hand';
          if (v.dest === 'hand') { v.faceDown = false; v.onArrive = null; }
        }
      }
      return v;
    }
    args.forEach(flip);
    return args;
  };

  /* ---------------- 主机 → 客机：按座位裁剪的权威快照 ---------------- */
  /**
   * ★ 角色自定义的「每阶段 / 每回合限一次」状态（不是 Game 统一管的那些）。
   *   客机的技能按钮能不能亮，就靠这些字段：usable() 里读 player.xxxUsed。
   *   漏同步的症状：「已经发动过一次，客机端按钮还是亮的，点下去没反应」
   *   （主机 run() 里复核发现次数已用，直接 return false，客机什么都看不到）。
   *   ★ 新增角色只要用 player.xxxUsed 控制 usable()，就必须登记在这里；
   *   makeSnapshot / applySnapshot 都走这张表，不要再各写一遍。
   */
  const TURN_STATE_FLAGS = [
    // 费祎【晏如】两个分支各限一次 +【和衷】「大于」「小于」各一次
    'yanruOddUsed', 'yanruEvenUsed',
    'hezhongHighUsed', 'hezhongLowUsed',
    // 貂蝉【离间】/ 黄盖【苦肉】/ 孙尚香【结姻】：出牌阶段限一次
    'lijianUsed', 'kurouUsed', 'jieyinUsed',
    // ★ 大乔【国色】/ 吕蒙【攻心】：出牌阶段限一次
    'guoseUsed', 'gongxinUsed',
    // ★ 孙权【制衡】：出牌阶段限一次
    'zhihengUsed',
    // ★ 刘备【激将】/ 曹操【护驾】：每回合限一次「同势力回合外杀/闪 → 令主公摸一张牌」
    'jijiangDrawUsed', 'hujiaDrawUsed',
    // ★【黄天】（张角主公技）：其他群势力角色出牌阶段限一次
    'huangtianUsed',
    // ★【灭计】（李儒）/【奇策】（荀攸）：出牌阶段限一次
    'miejiUsed', 'qiceUsed',
    // ★【缔盟】（鲁肃）：出牌阶段限一次
    'dimengUsed',
    // ★【云外镜】：镜转（出牌阶段限一次）/ 相生（每回合限一次）
    'jingzhuanUsed', 'xiangshengUsed'
  ];

  /** 打包上述状态（只发布尔，不发牌面信息） */
  function turnStateData(p) {
    const out = {};
    TURN_STATE_FLAGS.forEach((k) => { out[k] = !!(p && p[k]); });
    return out;
  }

  /** 应用回来；老版本 / 缺字段一律按「没用过」处理，与构造函数初值一致 */
  function applyTurnState(p, d) {
    const src = d || {};
    TURN_STATE_FLAGS.forEach((k) => { p[k] = !!src[k]; });
  }

  /**
   * 只发「客机应该看见的」：自己的手牌全量，对手手牌仅张数。
   * 牌堆顺序（deck.cards）、未亮出的判定牌一律不下发。
   */
  P.makeSnapshot = function (game, viewerSeat, extra) {
    const viewer = (game.players || []).find((p) =>
      String(p.seat) === String(viewerSeat));
    const players = (game.players || []).map((p) => {
      const mineJz = String(p.seat) === String(viewerSeat);
      // ★ 军争隐藏身份：只有自己 / 主公 / 已亮身份 / 已阵亡的角色对外可见真实身份，
      //   其余连同阵营一起裁剪 —— 快照绝不泄露未明置身份与阵营。
      const jzKnown = !game.identityMode || mineJz ||
        p.identity === 'lord' || p.identityRevealed || p.dead;
      return {
      seat: p.seat,
      charId: p.char && p.char.id,
      name: p.name,
      nickname: p.nickname || '',
      // ★ 2v2 阵营：客机靠它渲染「主 / 友 / 敌」身份字（不能靠 isHuman 猜）
      team: jzKnown ? (p.team || null) : null,
      // ★ 斗地主身份：'landlord' / 'farmer'，客机据此渲染「地主 / 农民」
      role: p.role || null,
      // ★ 军争身份（按视角裁剪）：identity=null + identityRevealed=false 表示未知
      identity: jzKnown ? (p.identity || null) : null,
      identityRevealed: !!p.identityRevealed,
      // ★ 性别：客机没有跑 Player 构造函数，靠这条还原【结姻】等「男性角色」
      //   判定所需的状态
      gender: p.gender || (p.char && p.char.gender) || 'male',
      hp: p.hp, maxHp: p.maxHp,
      // ★ 护甲（2026-12-30 新机制）：客机角色框要画护甲徽章 / 规则结算前显示
      armor: p.armor || 0,
      // ★ 真阵亡标记（hp<=0 只是濒死，不能用于灰化 / 跳过回合）
      dead: !!p.dead,
      chained: !!p.chained,
      flipped: !!p.flipped,   // 武将牌背面朝上（翻面）：客机角色框同样盖牌背
      // 回合内状态：客机的按钮置灰 / 技能栏要靠这些字段
      shaUsed: p.shaUsed || 0, jiuUsed: !!p.jiuUsed,
      jianyingUsed: !!p.jianyingUsed,
      jianmieUsed: !!p.jianmieUsed,
      sanchenUsed: !!p.sanchenUsed,
      sanchenNoTarget: !!p.sanchenNoTarget,
      pozhuDisabled: !!p.pozhuDisabled,
      trickUsedThisTurn: !!p.trickUsedThisTurn,
      // ★ 角色自己的「限一次」状态（晏如 / 离间 / 苦肉 / 结姻…）：客机的
      //   技能按钮亮不亮全靠它，漏了就会「用过了还亮、点了没反应」。
      turnState: turnStateData(p),
      // ★ 涅槃等局中获得的技能 / 已用掉的一次性技能：客机按钮与技能栏要同步
      skills: (p.acquiredSkills || []).slice(),
      // ★【百出】（荀攸）本轮临时获得的技能（如【奇策】）
      roundSkills: (p.roundSkills || []).slice(),
      // ★【百出】（荀攸）：整局的花色+类型组合记录 / 已记录的普通锦囊牌名
      baichuCombos: Object.assign({}, p.baichuCombos || {}),
      baichuRecords: (p.baichuRecords || []).slice(),
      // ★ 吴苋【移荣】本出牌阶段已用次数 /【移荣·穆荫】永久手牌上限修正（客机按钮与手牌上限显示）
      yirongCount: p.yirongCount || 0,
      handLimitExtra: p.handLimitExtra || 0,
      // ★ 荀采【蹈节】永久失去的锁定技 / 【烈誓】废除判定区：客机角色信息同步
      lostSkills: (p.lostSkills || []).slice(),
      delayedBanned: !!p.delayedBanned,
      // ★ 费祎【和衷】：两个方向各自的参照点数（客机技能按钮 / 文案要读）
      hezhongHighRank: p.hezhongHighRank || 0,
      hezhongLowRank: p.hezhongLowRank || 0,
      // ★ 主公身份（主公技开关）/ 刘备【仁德】本阶段状态（客机按钮置灰与目标过滤）
      isLord: !!p.isLord,
      rendeTargets: Object.assign({}, p.rendeTargets || {}),
      rendeCount: p.rendeCount || 0,
      rendeBasicUsed: !!p.rendeBasicUsed,
      // ★ 黄盖【诈降】：本阶段红杀强化（无距离 / 不可闪）+ 追加的【杀】次数。
      //   客机端 `Player.shaLimit()` 走技能钩子读这两个字段，漏同步 → 牌局
      //   记录写了「使用【杀】的次数上限 +1」，客机出杀按钮却按上限 1 灰掉。
      zhaXiangActive: !!p.zhaXiangActive,
      zhaXiangExtraSha: p.zhaXiangExtraSha || 0,
      // ★ 主公身份（主公技开关）/ 刘备【仁德】本阶段状态（客机按钮置灰与目标过滤）
      isLord: !!p.isLord,
      rendeTargets: Object.assign({}, p.rendeTargets || {}),
      rendeCount: p.rendeCount || 0,
      rendeBasicUsed: !!p.rendeBasicUsed,
      // ★ 黄盖【诈降】：本阶段红杀强化（无距离 / 不可闪）+ 追加的【杀】次数。
      //   客机端 `Player.shaLimit()` 走技能钩子读这两个字段，漏同步 → 牌局
      //   记录写了「使用【杀】的次数上限 +1」，客机出杀按钮却按上限 1 灰掉。
      // ★ 斗地主身份技能（飞扬 / 跋扈 / 共苦）：客机的角色信息浮层也要显示
      modeSkills: (p.modeSkills || []).slice(),
      usedSkillActions: Object.assign({}, p.usedSkillActions || {}),
      playLogCount: (p.playLog || []).length,
      // ★ 角色标记（【法箓】四象 / 【先辅】标记）：客机角色框右侧的玉牌靠它
      marks: Object.assign({}, p.marks || {}),
      // ★【先辅】：标记挂在哪名角色身上 + 是谁的技能目标（客机不结算，
      //   只用于显示 / 角色信息）
      xianfuSeat: (p.xianfuSeat != null) ? p.xianfuSeat : null,
      // ★【好施】（鲁肃）：受保护者的座位（客机不结算，只用于角色信息 / 标记核对）
      haoshiSeat: (p.haoshiSeat != null) ? p.haoshiSeat : null,
      // ★【魔吕布】：入魔状态 / 「狂」搭档座位 / 上一张使用的牌是否为「炁」
      //   （客机技能按钮置灰与罡拳转化判定需要）
      kuangActive: !!p.kuangActive,
      kuangSeat: (p.kuangSeat != null) ? p.kuangSeat : null,
      lastUsedWasQi: !!p.lastUsedWasQi,
      // ★【穿屋】：技能顺序 + 本回合失掉的技能（客机的剑合按钮要靠它置灰）
      zhanghua: p.zhanghuaState ? {
        order: (p.zhanghuaState.order || []).slice(),
        off: Object.assign({}, p.zhanghuaState.off || {})
      } : null,
      // ★【剑合】「每名角色限一次」的记账（按座位）
      jianheUsed: Object.assign({}, p.jianheUsed || {}),
      // ★【锦织】（潘淑）：本轮发动次数 = 下次发动要弃的牌数（客机看按钮 / 文案）
      jinzhiCount: p.jinzhiCount || 0,
      // ★【镜转】（云外镜）：已发动次数 Y（客机看按钮 / 角色信息文案）
      jingzhuanCount: p.jingzhuanCount || 0,
      // ★【相生】（云外镜）：【净空】伤害属性 'normal' | 'fire' | 'thunder'
      jingkongDmgType: p.jingkongDmgType || 'normal',
      // ★【鬼金羊】：宿影阵枚数 / 本轮已获得次数 / 长星上次发动轮数（跨轮，
      //   每两轮限一次）/ 长星已选择过的角色座位（整局不可重复选）/
      //   谜夜本轮已用（客机按钮置灰与角色信息显示）
      suyingCount: p.suyingCount || 0,
      suyingGainedRound: p.suyingGainedRound || 0,
      longxingLastRound: (p.longxingLastRound != null) ? p.longxingLastRound : null,
      longxingUsedSeats: (p.longxingUsedSeats || []).slice(),
      miyeUsed: !!p.miyeUsed,
      equips: equipData(p),
      delayed: (p.delayed || []).map(plainCard),
      handCount: (p.hand || []).length,
      // ★【破军】移出游戏的牌数（角色框右下角「破军x」徽标；公开信息）
      exileCount: (game._removedCards || []).filter((r) =>
        r && r.card && r.owner === p).length,
      // ★ 对手手牌只给「真实 id + 牌背」，牌面一律不下发。
      //   为什么仍要真 id：顺手牵羊 / 过河拆桥选的是目标牌区里的一张牌，
      //   回传的 id 必须能在权威端还原成同一张真牌；而客机拿到 id 也
      //   看不到牌面（牌背），所以不构成信息泄露。
      handIds: (p.hand || []).map((c) => c.id),
      // ★ 2v2 同阵营手牌互相可见（规则要求），其余情况只发自己的；
      //   军争身份局一律只发自己的手牌（主忠 / 同阵营也不互看）。
      hand: (mineJz ||
        (!game.identityMode && game.teamMode && viewer && p.team && p.team === viewer.team))
        ? (p.hand || []).map(plainCard) : []
      };
    });
    const wugu = game.ui && game.ui.wuguSession
      ? {
          cards: (game.ui.wuguSession.cards || []).map(plainCard),
          taken: Object.assign({}, game.ui.wuguSession.taken || {}),
          turn: game.ui.wuguSession.turn || null
        }
      : null;
    // ★【破军】移出游戏的牌（按视角裁剪）：只有原主（目标本人）拿得到真实
    //   牌面；其他座位只下发牌背占位（仍带原 id 与 ownerSeat 供徽标 / 面板计数）。
    const removed = (game._removedCards || []).map((rec) => {
      if (!rec || !rec.card) return null;
      const ownerSeat = rec.owner && rec.owner.seat != null ? rec.owner.seat : null;
      const holderSeat = rec.holder && rec.holder.seat != null ? rec.holder.seat : null;
      const mineCard = ownerSeat != null &&
        String(ownerSeat) === String(viewerSeat);
      return {
        ownerSeat: ownerSeat,
        holderSeat: holderSeat,
        zone: rec.zone || '',
        zoneKey: rec.zoneKey || '',
        card: mineCard ? plainCard(rec.card) : P.backCard(rec.card)
      };
    }).filter(Boolean);
    return {
      v: P.VERSION,
      t: 'snap',
      teamMode: !!game.teamMode,
      ddz: !!game.ddzMode,
      identityMode: !!game.identityMode,
      viewerSeat: viewerSeat,
      players: players,
      deckRemaining: game.deck ? game.deck.remaining : 0,
      discardCount: game.deck ? (game.deck.discardPile || []).length : 0,
      showcase: (game.showcase || []).map(plainCard),
      phase: game.phase, round: game.round, current: game.current,
      actorSeat: game.actor ? game.actor.seat : null,
      over: !!game.over,
      identityWinner: game.identityWinner ? {
        camp: game.identityWinner.camp || '',
        label: game.identityWinner.label || ''
      } : null,
      wugu: wugu,
      removed: removed,
      vsAI: false,
      extra: extra || null
    };
  };

  function equipData(p) {
    const out = {};
    Object.keys(p.equips || {}).forEach((k) => {
      out[k] = p.equips[k] ? plainCard(p.equips[k]) : null;
    });
    return out;
  }

  /**
   * 客机把快照应用到一个「视图 Game」上。
   * 视图对象用 Object.create(原型) 造，保留 canPlaySha() / hook() 等方法，
   * 只是不跑规则、不持有真实牌堆 —— 因此 ui.render(viewGame) 可以直接用。
   */
  P.applySnapshot = function (viewGame, snap) {
    if (!viewGame || !snap) return viewGame;
    const meSeat = snap.viewerSeat;
    const bySeat = {};
    (snap.players || []).forEach((d) => { bySeat[d.seat] = d; });

    const list = (snap.players || []).map((d) => {
      let p = (viewGame.players || []).find((x) => String(x.seat) === String(d.seat));
      if (!p) {
        p = Object.create(SGS.Player.prototype);
        p.seat = d.seat;
      }
      const ch = (SGS.Characters || {})[d.charId] || Object.keys(SGS.Characters || {})[0];
      p.char = (SGS.Characters || {})[d.charId] || null;
      if (!p.char) {
        // 极端兜底：造一个最小角色对象，保证 UI 不抛
        p.char = { id: d.charId, name: d.name || '?', faction: '群', maxHp: d.maxHp,
                   skill: {}, displayName: d.name, introName: d.name };
      }
      p.name = d.name || p.char.name;
      p.nickname = d.nickname || '';
      p.team = d.team || null;
      p.role = d.role || null;
      p.identity = d.identity || null;
      p.identityRevealed = !!d.identityRevealed;
      // ★ 视图玩家是 Object.create(Player.prototype) 造出来的，没跑构造函数，
      //   `gender` 这类「实例字段」不会被赋值 —— 而【结姻】的 usable 要判
      //   「场上有无男性角色」，缺了它就恒为 false，客机的结姻按钮全程置灰。
      //   一律按角色数据补回（与 Player 构造函数同口径）。
      p.gender = d.gender || (p.char && p.char.gender) || 'male';
      p.isHuman = String(d.seat) === String(meSeat);   // UI 用它判断「你的回合」
      p.isRemote = !p.isHuman;
      p.maxHp = d.maxHp; p.hp = d.hp;
      p.armor = d.armor || 0;    // ★ 护甲（旧快照无此字段 → 0，与构造函数初值一致）
      p.dead = !!d.dead;
      p.chained = !!d.chained;
      p.flipped = !!d.flipped;
      p.shaUsed = d.shaUsed || 0; p.jiuUsed = !!d.jiuUsed;
      p.jianyingUsed = !!d.jianyingUsed;
      p.jianmieUsed = !!d.jianmieUsed;
      p.sanchenUsed = !!d.sanchenUsed;
      p.sanchenNoTarget = !!d.sanchenNoTarget;
      p.pozhuDisabled = !!d.pozhuDisabled;
      p.trickUsedThisTurn = !!d.trickUsedThisTurn;
      // ★ 角色自己的「限一次」状态（晏如 / 离间 / 苦肉 / 结姻…）
      applyTurnState(p, d.turnState);
      // ★ 斗地主身份技能：客机角色信息 / 身份面板据此显示「身份技」
      p.modeSkills = (d.modeSkills || []).slice();
      // 重建本玩家的技能视图：char.skill 不共享，避免污染另一个座位
      p.acquiredSkills = [];
      p.roundSkills = [];
      p._skillView = null;
      p.baichuCombos = Object.assign({}, d.baichuCombos || {});
      p.baichuRecords = (d.baichuRecords || []).slice();
      p.yirongCount = d.yirongCount || 0;
      p.handLimitExtra = d.handLimitExtra || 0;
      // ★【蹈节】永久失去的锁定技 / 【烈誓】废除判定区
      p.lostSkills = (d.lostSkills || []).slice();
      p.delayedBanned = !!d.delayedBanned;
      // ★【和衷】两个方向的待生效参照点数（0 = 该方向没有待生效加成）
      p.hezhongHighRank = d.hezhongHighRank || 0;
      p.hezhongLowRank = d.hezhongLowRank || 0;
      // ★【诈降】本阶段红杀强化 / 追加出杀次数
      p.zhaXiangActive = !!d.zhaXiangActive;
      p.zhaXiangExtraSha = d.zhaXiangExtraSha || 0;
      // ★ 主公身份 / 刘备【仁德】本阶段状态
      p.isLord = !!d.isLord;
      p.rendeTargets = Object.assign({}, d.rendeTargets || {});
      p.rendeCount = d.rendeCount || 0;
      p.rendeBasicUsed = !!d.rendeBasicUsed;
      p.usedSkillActions = Object.assign({}, d.usedSkillActions || {});
      (d.skills || []).forEach((n) => {
        if (typeof p.acquireSkill === 'function') p.acquireSkill(n);
      });
      (d.roundSkills || []).forEach((n) => {
        if (typeof p.acquireRoundSkill === 'function') p.acquireRoundSkill(n);
      });
      p.marks = Object.assign({}, d.marks || {});
      p.xianfuSeat = (d.xianfuSeat != null) ? d.xianfuSeat : null;
      // ★【好施】（鲁肃）：受保护者座位
      p.haoshiSeat = (d.haoshiSeat != null) ? d.haoshiSeat : null;
      // ★【魔吕布】：客机 UI 的技能按钮状态
      p.kuangActive = !!d.kuangActive;
      p.kuangSeat = (d.kuangSeat != null) ? d.kuangSeat : null;
      p.lastUsedWasQi = !!d.lastUsedWasQi;
      p.zhanghuaState = d.zhanghua ? {
        order: (d.zhanghua.order || []).slice(),
        off: Object.assign({}, d.zhanghua.off || {})
      } : null;
      p.jianheUsed = Object.assign({}, d.jianheUsed || {});
      p.jinzhiCount = d.jinzhiCount || 0;
      p.jingzhuanCount = d.jingzhuanCount || 0;
      p.jingkongDmgType = d.jingkongDmgType || 'normal';
      p.suyingCount = d.suyingCount || 0;
      p.suyingGainedRound = d.suyingGainedRound || 0;
      p.longxingLastRound = (d.longxingLastRound != null) ? d.longxingLastRound : null;
      p.longxingUsedSeats = (d.longxingUsedSeats || []).slice();
      p.miyeUsed = !!d.miyeUsed;
      p.playLog = new Array(d.playLogCount || 0).fill(null)
        .map((_, i) => viewGame._fakePlayLog ? viewGame._fakePlayLog[i] : { card: null });
      p.equips = {};
      Object.keys(d.equips || {}).forEach((k) => { p.equips[k] = d.equips[k]; });
      p.delayed = (d.delayed || []).slice();
      p.hand = (d.hand || []).slice();
      // 对手手牌：牌背占位，但 id 是真的（供选牌回传还原，牌面仍不可见）
      const myTeam = (snap.players || []).find((x) =>
        String(x.seat) === String(meSeat));
      const teammate = !!(snap.teamMode && !snap.identityMode && myTeam && d.team &&
        d.team === myTeam.team);
      if (String(d.seat) !== String(meSeat) && !teammate) {
        const ids = d.handIds || [];
        p.hand = new Array(d.handCount || 0).fill(null)
          .map((_, i) => ({ id: ids[i] != null ? ids[i] : ('__hidden_' + d.seat + '_' + i),
                            type: 'back', name: '牌背', suit: '', rank: '',
                            color: 'black', category: 'hidden' }));
      }
      return p;
    });

    viewGame.players = list;
    // ★【破军】客机视图的移出牌（主机已按视角裁剪牌面）；角色引用映射到视图玩家
    viewGame._removedCards = (snap.removed || []).map((r) => {
      if (!r || !r.card) return null;
      const owner = list.find((x) => String(x.seat) === String(r.ownerSeat)) || null;
      const holder = list.find((x) => String(x.seat) === String(r.holderSeat)) || null;
      return {
        owner: owner, holder: holder,
        zone: r.zone || '', zoneKey: r.zoneKey || '',
        card: Object.assign({}, r.card)
      };
    }).filter(Boolean);
    viewGame.teamMode = !!snap.teamMode;
    viewGame.ddzMode = !!snap.ddz;
    viewGame.identityMode = !!snap.identityMode;
    viewGame.junzhengMode = !!snap.identityMode;
    viewGame.identityWinner = snap.identityWinner || null;
    viewGame.human = list.find((p) => String(p.seat) === String(meSeat)) || list[0];
    viewGame.aiPlayer = list.find((p) => p !== viewGame.human) || list[1] || list[0];
    viewGame.deck = viewGame.deck || {};
    viewGame.deck.remaining = snap.deckRemaining;
    viewGame.deck.discardPile = new Array(snap.discardCount || 0).fill(null);
    viewGame.deck.cards = [];
    viewGame.showcase = (snap.showcase || []).slice();
    viewGame.phase = snap.phase;
    viewGame.round = snap.round;
    viewGame.current = Math.max(0, list.findIndex((p) => String(p.seat) === String(snap.actorSeat)));
    viewGame.over = snap.over;
    viewGame.vsAI = snap.vsAI;
    viewGame.viewerSeat = meSeat;
    Object.defineProperty(viewGame, 'actor', {
      configurable: true,
      get() { return this.players[this.current] || this.players[0]; }
    });
    // 五谷面板在客机侧也要能渲染
    if (snap.wugu && viewGame.ui) {
      viewGame.ui.wuguSession = {
        cards: snap.wugu.cards.slice(),
        taken: Object.assign({}, snap.wugu.taken),
        turn: snap.wugu.turn
      };
    }
    return viewGame;
  };

  /** 造一个空视图 Game（不执行构造函数、不发牌、不跑主循环） */
  P.makeViewGame = function (ui) {
    const g = Object.create(SGS.Game.prototype);
    g.players = []; g.human = null; g.aiPlayer = null;
    g.deck = { remaining: 0, discardPile: [], cards: [] };
    g.showcase = [];
    g._removedCards = [];
    g.phase = null; g.round = 1; g.current = 0; g.over = false;
    g.ui = ui;
    g.viewerSeat = 0;
    g.vsAI = false;
    Object.defineProperty(g, 'actor', {
      configurable: true, get() { return this.players[this.current] || this.players[0]; }
    });
    return g;
  };
})(typeof window !== 'undefined' ? window : globalThis);
