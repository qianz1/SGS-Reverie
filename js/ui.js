/**
 * ui.js
 * 界面渲染 + 玩家交互。
 * 把「等待玩家操作」包装成 Promise，主循环因此可以写成线性的 async 流程。
 * 本文件是唯一直接操作 DOM 的地方。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const $ = (id) => document.getElementById(id);

  /** 立绘 / 素材地址是否为视频文件（mp4 / webm / ogv / mov） */
  function isVideoArt(url) {
    return /\.(mp4|webm|ogv|mov)(?:[?#].*)?$/i.test(String(url || ''));
  }

  /**
   * 角色立绘标签：图片输出 <img>，视频文件输出静音循环自动播放的 <video>。
   * 两者共用 .hero-art 类名，尺寸 / 圆角 / 覆盖与图片版式完全一致。
   */
  function heroArtTag(url, cls, extra) {
    const c = escText(cls || 'hero-art');
    const u = escText(url);
    if (isVideoArt(url)) {
      return '<video class="' + c + '" src="' + u + '" autoplay muted loop ' +
        'playsinline preload="auto"' + (extra || '') + '></video>';
    }
    return '<img class="' + c + '" src="' + u + '" alt=""' + (extra || '') + '>';
  }

  /**
   * 「可以」类主动技能：
   * 技能描述含「可以」（或显式 active:true）且声明了 conversions 时，
   * 单独给一个技能按钮；转化必须点按钮后选牌发动，不再随普通出牌自动生效。
   * 这样以后新增「可以…」技能，只要声明 conversions 就自动拥有按钮。
   */
  function activeSkill(player) {
    const s = player && player.skill;
    if (!s || s.active === false) return null;
    const byDesc = /可以/.test(s.desc || '');
    if (!s.active && !byDesc) return null;
    return (s.conversions && s.conversions.length) ? s : null;
  }

  /**
   * 当前场景下可用的转化项。
   * scene：'play' / 'respond' / 'brink' / 'wuxie'（角色 conversions 的 scenes）。
   * need：本次需要的牌型，可传单个字符串或数组；为空表示不过滤。
   *   play    传 ['sha','tao']：把手牌当杀 / 当桃主动使用（【龙魂】♥ 当桃）
   *   respond 按实际索要的牌过滤：万箭齐发要【闪】、南蛮入侵/决斗要【杀】
   *   brink   【桃】、wuxie 【无懈可击】 —— 濒死与无懈响应也走同一个技能按钮
   * ★ from 可以是牌型（龙胆 'shan'），也可以是花色（龙魂 '♥'），统一交给
   *   SGS.Cards.matchesFrom()；合法性由 Player.canUseAsType() 复核角色钩子。
   */
  function conversionsFor(player, scene, need, skillName) {
    const s = activeSkill(player);
    if (!s) return [];
    const needs = need ? (Array.isArray(need) ? need : [need]) : null;
    return s.conversions.filter((c) =>
      (c.scenes || ['play']).indexOf(scene) >= 0 &&
      (!needs || needs.indexOf(c.to) >= 0) &&
      // ★ 点右下某个技能按钮进入选牌后，只列这个技能自己的转化方向，
      //   不会把同角色其它技能的方向混进来（如青龙界面同时点亮多个技能时）。
      (!skillName || (c.skill || s.name) === skillName) &&
      // ★ 出牌阶段不能主动「使用」【闪】/【无懈可击】—— 它们是响应专用牌型。
      //   【龙胆】的「杀→闪」标了 scenes:['play','respond'] 只是为了响应复用，
      //   放开 play 的牌型过滤后必须在这里排除，否则技能按钮会多出无效方向。
      !(scene === 'play' && (c.to === 'shan' || c.to === 'wuxiekeji'))
    );
  }

  /** 这张手牌在当前场景能否经技能转化（同时复核角色的技能钩子） */
  function findConversion(player, card, scene, need, skillName) {
    if (typeof player.canUseAsType !== 'function') return null;
    return conversionsFor(player, scene, need, skillName).find(
      (c) => SGS.Cards.matchesFrom(card, c.from) &&
        player.canUseAsType(card, c.to)
    ) || null;
  }

  /**
   * 角色框里显示的名字：只写名字、不叠势力（【神】赵云 → 「赵云」）。
   * 角色数据可用 displayName 覆盖；势力由左上角势力标识表示。
   * 规则层 / 日志仍用完整的 char.name 区分同名不同势力版本。
   */
  function displayNameOf(p) {
    const ch = p && p.char ? p.char : (p || {});
    return ch.displayName || p.name || ch.name || '';
  }

  /**
   * 角色介绍（信息浮层 / 选将卡片）里的名字：「势力·名字」。
   * 神赵云 → 「神·赵云」，蜀张飞 → 「蜀·张飞」，
   * 诸葛亮 → 「蜀·诸葛亮」（角色数据用 introName 指定介绍名）。
   * 称号单独一行，不并入名字；这样同名不同势力版本一眼可分。
   */
  function introNameOf(p) {
    const ch = p && p.char ? p.char : (p || {});
    const faction = ch.faction || '群';
    return faction + '·' + (ch.introName || displayNameOf(p));
  }

  /**
   * ★ 形态名（【魔】吕布的「魔」、【族】吴苋的「族」）。
   *   形态不是名字的一部分：char.name 仍是「魔吕布」/「吴苋」（日志、联机、
   *   技能文案都用完整名），char.displayName 才是框里写的名字，
   *   char.form 只负责「写在名字前面的那一个字」。
   */
  function formOfChar(p) {
    const ch = p && p.char ? p.char : (p || {});
    return ch.form || '';
  }

  /** 角色框名字占的「字数」（形态字也算 1 字）—— 供 --name-scale 保护系数用 */
  function heroNameLenOf(p) {
    const n = String(displayNameOf(p) || '').length;
    return Math.max(1, n + (formOfChar(p) ? 1 : 0));
  }

  /**
   * 角色框名字的 HTML：形态名写在名字**前面**（竖排即名字上方），
   * 用 assets/fonts 里的汉仪魏碑（CSS 类 .hero-form → SGSHanYiWeiBei）。
   * 选将卡 / 局内角色框 / 联机等候界面三处共用，保证观感一致。
   */
  function heroNameHTMLOf(p) {
    const form = formOfChar(p);
    return (form ? '<span class="hero-form">' + escText(form) + '</span>' : '') +
      escText(displayNameOf(p));
  }

  /**
   * 技能按钮在当前场景显示的短名。多技能角色可覆盖 buttonName(scene)：
   * 【诸葛亮】出牌阶段是「火计」，无懈响应时是「看破」。
   */
  function skillButtonName(skill, scene) {
    if (!skill) return '';
    if (typeof skill.buttonName === 'function') {
      return skill.buttonName(scene) || skill.name;
    }
    return skill.name;
  }

  /**
   * 转化后的牌此刻是否真的可用。
   * 【杀】要看出杀次数，【桃】要看是否满血；其余（闪 / 无懈等）不受限。
   * 右下技能按钮、技能选牌的确认按钮、确认前的复核都读这一处，
   * 保证「按钮变灰」与「规则层拒绝」的口径完全一致。
   */
  function conversionUsable(player, conv, scene, noShaCount) {
    if (!conv || !player) return false;
    // 出牌阶段「使用」杀才计次数；响应阶段「打出」杀不受次数限制。
    // noShaCount：青龙偃月刀追加杀是技能额外提供的，不占常规次数。
    if (conv.to === 'sha' && scene === 'play' && !noShaCount &&
        !player.canPlaySha()) return false;
    // ★「满血不能使用【桃】」只限**出牌阶段给自己用**。濒死场景（brink）一律
    //   放行：自己濒死时本来就不满血；**救别人**（askOthersForTao）时自己
    //   完全可能满血 —— 旧写法把张琪瑛【后土】的按钮在求桃面板里恒置灰。
    if (conv.to === 'tao' && scene === 'play' && player.hp >= player.maxHp) return false;
    if (conv.to === 'jiu' && scene === 'play' && player.jiuUsed) return false;
    // ★【渐营】：出牌阶段限一次「当任意基本牌」，且至少要有一种基本牌此刻可用。
    //   qinglong（【青龙偃月刀】追加杀）同样发生在出牌阶段，满足渐营条件；
    //   追加的杀不占常规出杀次数，所以不必再检查 canPlaySha()。
    if (conv.to === 'basic') {
      if (noShaCount) return !player.jianyingUsed;
      return !player.jianyingUsed && (
        player.canPlaySha() || player.hp < player.maxHp || !player.jiuUsed
      );
    }
    // 【火计】红→火攻 /【看破】黑→无懈可击：合法性交给规则层 canUse 复核
    // ★【破竹】：未造成伤害的那张【出其不意】结算后，本回合此技能失效
    if (conv.to === 'chubuyi') return !player.pozhuDisabled;
    return true;
  }

  /**
   * ★ 一名角色的**全部**技能名。优先按 skill.titles「·」拆分（角色介绍里
   *   也是这个口径），单技能角色回退 skill.name。张飞 / 赵云已补 titles。
   *   返回顺序 = 角色卡上技能展示顺序，按钮位照此竖排。
   */
  function skillNamesOf(player) {
    const sk = player && player.skill;
    if (!sk) return [];
    const src = sk.titles || sk.name || '';
    const parts = String(src).split(/[\u00b7|\uff5c\s\u3001,]+/)
      .map((x) => x.trim()).filter(Boolean);
    return parts.length ? parts : (sk.name ? [String(sk.name).trim()] : []);
  }

  /**
   * ★ 这个技能此刻是否被「失去」（如【穿屋】失掉的技能直到回合结束）。
   *   角色技能对象可提供 lost(player, name)；失去的技能按钮直接隐藏，
   *   不再以灰色占位出现。
   */
  function isSkillLost(player, name) {
    const sk = player && player.skill;
    return !!(sk && typeof sk.lost === 'function' && sk.lost(player, name));
  }

  /**
   * ★ 当前是否存在「正在结算、可被【无懈可击】抵消的目标锦囊牌」。
   *   只有 waitWuXie 构造的无懈响应询问界面才有（card / source / 上一张无懈），
   *   出牌阶段 mode='play' 恒为 false —— 所以【无懈可击】在出牌阶段
   *   【使用】按钮一律置灰，与满血用桃 / 杀次数用完同口径。
   */
  function hasWuXieTarget(pd) {
    return !!(pd && pd.mode === 'wuxie' &&
      (pd.card || pd.source || pd.lastWuXie));
  }

  /** 这张牌是否是响应专用牌（目前只有【无懈可击】：cards.js 标 responseOnly） */
  function isResponseOnly(card) {
    return !!(card && SGS.Cards.defs[card.type] &&
      SGS.Cards.defs[card.type].responseOnly);
  }

  /** 某个技能在当前场景的转化方向（conversions 用 skill 字段归到技能名下） */
  function skillConversionsFor(player, scene, need, name) {
    const sk = player && player.skill;
    if (!sk) return [];
    return conversionsFor(player, scene, need)
      .filter((c) => (c.skill || sk.name) === name);
  }

  /**
   * ★ 全部技能按钮状态：每个技能都出一条，当前条件下无法发动 / 属于被动
   *   锁定技（咆哮 / 绝境 / 矢北 / 八阵 / 藏拙）的一律 enabled=false，
   *   由 pushSkillButtons 渲染成灰色占位，玩家一眼看得到「我有哪些技能」。
   *   可发动还要同时满足：有场景匹配的转化方向、conversionUsable 通过、
   *   手里 / 装备区真有能转成该方向的牌。
   */
  function skillButtonStates(player, scene, need, noShaCount, game) {
    const sk = player && player.skill;
    if (!sk) return [];
    // ★「牌」= 手牌 + 装备区（不含判定区）：装备栏里的素材也要算进来
    const pool = (SGS.Zones && SGS.Zones.conversionCards)
      ? SGS.Zones.conversionCards(player).map((e) => e.card)
      : (player.hand || []).slice();
    return skillNamesOf(player)
      .filter((name) => !isSkillLost(player, name))
      .map((name) => {
      const convs = skillConversionsFor(player, scene, need, name);
      // ★ 场景过滤后 convs 为空 = 这个技能在该场景没有可用转化（如【罡拳】
      //   火杀仅 scenes:['play']：响应借刀杀人 / 南蛮入侵 / 决斗时按钮直接置灰）。
      const canConvert = convs.some((c) =>
        conversionUsable(player, c, scene, noShaCount) &&
        pool.some((h) => SGS.Cards.matchesFrom(h, c.from) &&
          (typeof player.canUseAsType !== 'function' || player.canUseAsType(h, c.to)))
      );
      // ★ 一次性主动技（【涅槃】）：不依赖手牌素材，只要本局没用过就点亮
      // ★ game 一并下发：少数技能的可发动性依赖场上局势（【离间】需要
      //   至少两名男性角色），没有对局信息时技能自己按「可行」处理。
      const action = SGS.canUseSkillAction(player, name, scene, game);
      return { name: name, enabled: canConvert || action, action: action };
    });
  }

  /**
   * 把全部技能按钮压进操作列表：可发动的进右下技能位并可点，其余 disabled
   * 变灰。forceDisabled 用于「正在一次转化里 / 普通选牌界面」等不能中途
   * 再发动技能的场合，仍完整展示但全灰。
   */
  function pushSkillButtons(list, ui, pd, scene, need, opts) {
    opts = opts || {};
    // ★ 右下技能按钮永远属于「本机真人」玩家（2026-12-30 修 bug）：
    //   顺手牵羊 / 过河拆桥 / 反馈 等走 mode==='trick'（选目标牌区面板）时，
    //   pd.player 是**牌的使用者 / 技能发动者**（可能是 AI / 其他角色），
    //   以前直接拿 pd.player 算 skillButtonStates → 玩家右下角会变成
    //   对方角色的技能按钮。这里统一取本机真人（联机客机快照里
    //   game.human 也是自己），没有对局信息时才退回 pd.player。
    const owner = (ui.game && ui.game.human) ? ui.game.human : pd.player;
    const states = skillButtonStates(owner, scene, need, opts.noShaCount,
      pd.game);
    states.forEach((st) => {
      if (st.enabled && !opts.forceDisabled) {
        // 「可以」类主动技 → 选牌转化；一次性主动技（涅槃）→ 直接发动
        const isAction = !!(st.action &&
          SGS.findSkillAction(owner, st.name, scene));
        list.push({
          label: st.name, cls: 'skill', slot: 'skill',
          onClick: isAction
            ? () => ui.invokeSkillAction(pd, scene, st.name)
            : () => ui.openSkill(pd, scene, st.name)
        });
      } else {
        list.push({
          label: st.name, cls: 'skill skill-off', slot: 'skill',
          disabled: true
        });
      }
    });
    return states.length;
  }

  /** HTML 文本转义（选将卡片拼接用，角色数据均为内部数据，防御性处理） */
  function escText(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** 开局主界面四个模式的显示名（未开放提示用） */
  const MODE_LABELS = {
    '1v1': '1v1 单挑', '2v2': '2v2 组队',
    'ddz': '斗地主', 'junzheng': '军争'
  };

  /** 响应按钮文案：统一成「使用【X】」 */
  function respondAction(need) {
    return '使用【' + SGS.Cards.nameOf(need || 'shan') + '】';
  }

  /** 响应时的引导文案（杀 / 万箭齐发 / 南蛮入侵 / 决斗 共用） */
  function respondHint(player, need, reason, selected) {
    need = need || 'shan';
    reason = reason || '杀';
    const needName = SGS.Cards.nameOf(need);
    const act = respondAction(need);
    // ★【丈八蛇矛】：只在索要【杀】的响应里提示，且至少要有两张手牌
    const zhangba = need === 'sha' && player.hand.length >= 2 &&
      SGS.Equipment && SGS.Equipment.hasZhangba(player);
    const zb = zhangba ? '，或点左侧武器栏的【丈八蛇矛】用两张手牌当【杀】' : '';
    if (selected) return '已选【' + needName + '】，点下方操作区的【' + act + '】确认响应。';
    // need='sha' 时【火杀】【雷杀】也算可用的杀
    const has = player.hand.some((c) => SGS.Cards.matchesRespond(c, need));
    const skill = activeSkill(player);
    const canConvert = !!skill &&
      player.hand.some((c) => findConversion(player, c, 'respond', need));
    const skillName = skillButtonName(skill, 'respond');
    if (has && canConvert) {
      return '【' + reason + '】指向你！直接点选一张【' + needName + '】→ ' + act +
        '，或点【' + skillName + '】用其他牌当【' + needName + '】' + zb + '。';
    }
    if (has) {
      return '【' + reason + '】指向你！直接点选一张【' + needName + '】→ ' + act +
        '，或选择不出' + zb + '。';
    }
    if (canConvert) {
      return '【' + reason + '】指向你！没有【' + needName + '】，可点【' + skillName +
        '】用其他牌当【' + needName + '】' + zb + '。';
    }
    if (zhangba) {
      return '【' + reason + '】指向你！没有【' + needName +
        '】，可点左侧武器栏的【丈八蛇矛】用两张手牌当【杀】。';
    }
    return '【' + reason + '】指向你！没有可用的【' + needName + '】，只能承受伤害。';
  }

  /** 取某个元素最近的指定 class 祖先（图片加载事件的兜底处理用） */
  function closestByClass(el, cls) {
    return el && typeof el.closest === 'function' ? el.closest('.' + cls) : null;
  }

  /**
   * ★ waitX 方法 → 读秒播报需要的信息（与 Net.WAIT_INDEX 的「决策角色在第几个
   *   实参」保持一致）。主机替远端玩家派发询问时，只有方法名 + 实参可用，
   *   因此这张表让「本地读秒」和「远端读秒」共用同一套文案规则。
   */
  const ASK_NOTICE_CALLS = {
    waitPlay: { mode: 'play', at: 0 },
    waitRespond: {
      mode: 'respond', at: 0,
      info: (a) => ({ respondNeed: (a[2] || {}).need, respondReason: (a[2] || {}).reason })
    },
    waitBrink: { mode: 'brink', at: 0 },
    waitWuXie: { mode: 'wuxie', at: 0 },
    waitOptional: { mode: 'optional', at: 0, info: (a) => ({ optName: (a[2] || {}).name }) },
    waitChoice: { mode: 'choice', at: 0, info: (a) => ({ name: (a[2] || {}).name }) },
    waitDiscard: { mode: 'discard', at: 0 },
    waitPick: { mode: 'pick', at: 0, info: (a) => ({ name: (a[2] || {}).name }) },
    waitTarget: { mode: 'target', at: 0 },
    waitChainTargets: { mode: 'chainTargets', at: 0 },
    waitTrickCard: { mode: 'trick', at: 1 },
    waitWugu: { mode: 'wugu', at: 1 },
    waitReveal: { mode: 'reveal', at: 1, info: (a) => ({ title: (a[3] || {}).title }) },
    waitPeekHand: { mode: 'peek', at: 0 },
    // ★【观星】/【点化】：签名 (game, player, cards, opts) → 决策者是第 2 个参数。
    //   面板标题由 opts.title 决定（张琪瑛【点化】复用同一块面板）——
    //   读秒胶囊不能写死「观星」，否则客机看到的点化读秒是「观星」。
    waitGuanying: { mode: 'guanying', at: 1, info: (a) => ({ title: (a[3] || {}).title }) },
  };
  SGS.ASK_NOTICE_CALLS = ASK_NOTICE_CALLS;

  class UI {
    constructor() {
      this.game = null;
      this.pending = null; // 当前正在等待的交互
      // 图片 UI 探测结果：只有预加载成功的素材才会渲染，失败一律回退到 CSS 绘制
      // back：assets/cards/back.webp（背面朝上移动时用），失败回退 CSS 牌背
      this.art = { characters: {}, cards: {}, marks: {}, back: null };
      // ★ 手牌自动 FLIP：render() 重建 #me-hand 前后自动让旧牌平滑滑到新位置。
      //   生成令牌避免连续 render 时旧清理任务误清新动画；
      //   suppress 供 flipInsertIntoHand 使用（它自己已做让位，别叠加两次）。
      this._handFlipGen = 0;
      this._handFlipSuppress = false;
      // ★ 正在「离手飞行」的牌 id → 起飞时间戳。手牌渲染时把它们当作已经
      //   不在手里，直到权威手牌数据里真的没有它们（见 visibleHand）。
      this._departing = {};
      // ★ 正在「飞入手牌」的牌 id → 起飞时间戳（与 _departing 对称）。
      //   飞牌期间任何一次 render 重建出来的真牌节点都要保持隐藏（.fx-arriving），
      //   落地后按 id 去掉。没有这层，伤逝这类「在别人流程中间摸牌」就会在
      //   落点位置提前渲染出一张真牌（飞牌与真牌重影）。
      this._arriving = {};
      // ★ 手牌区内容切换过渡：'hand'（真手牌）/ 'choice'（手牌区选项牌）。
      //   _handReturnAnim 由 finish() 置位，表示选项结束、真手牌重新显示，
      //   下一次 render 给真手牌播入场过渡（旧选项牌用残影淡出）。
      this._handDisplayMode = null;
      this._handReturnAnim = false;
      // ★ 2v2 联机读秒：当前正在被询问（且不是回合角色）的人，用于红色描边
      this._askOwner = null;
      // ★ 即将被结算锦囊效果的角色（与询问无懈同一时机亮红框，当前回合角色除外）
      this._settleTarget = null;
      this._askTimer = null;
      // ★ 其他角色框下方的倒计时胶囊（替代「N 号位」）
      this._seatTimer = null;
      // ★ 手牌拖动排序：按下时的起始快照（pointermove / pointerup 消费）
      this._handDrag = null;
      // ★ 拖动刚结束时抑制紧随其后的一次 click（避免顺带选中牌）
      this._dragSuppressUntil = 0;
      // ★ 联机会话（Session 构造时注入）：客机把「手牌顺序」上送权威端
      this.netSession = null;
      // ★ 游戏内重开：置 true 后旧对局残留的异步流程（render / 日志 / 提示）
      //   一律丢弃，直到新一局 bindGame() 把它清掉。没有这个开关，旧局
      //   在主循环退出前最后几次渲染会把选将层下面的战场刷回旧局面。
      this._paused = false;
      // ★ 军争：玩家手动标记的身份（seat → 'lord'/'loyal'/'rebel'/'renegade'）
      //   仅在身份尚未明置时生效；角色阵亡亮出真实身份后自动以真实身份为准。
      this._jzMarks = {};
      // ★ 军争牌局记录折叠态（默认收起，只显示左上角按钮）
      this._jzLogOpen = false;
      // ★ 当前身份标记菜单针对的座位（null = 菜单未打开）
      this._jzMarkSeat = null;
      // ★ 当前挂起中的军争设置面板取消函数（演武直接开局 / 重开时收尾用）
      this._jzSetupCancel = null;
    }

    init() {
      // 注入全局日志函数，供纯逻辑层调用
      SGS.log = (msg, cls) => this.log(msg, cls);

      $('btn-restart').addEventListener('click', () => this.restartGame());
      $('btn-again').addEventListener('click', () => this.restartGame());

      // ★ 牌局记录折叠按钮（左上角）：所有模式通用（2026-12-31，原仅军争），
      //   点击展开 / 收起
      const logToggle = $('log-toggle');
      if (logToggle && typeof logToggle.addEventListener === 'function') {
        logToggle.addEventListener('click', (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          if (!this.game) return;
          this._jzLogOpen = !this._jzLogOpen;
          this.syncJzLogUI();
        });
      }
      // ★ 军争身份标记菜单：点选身份 / 清除 / 点空白关闭
      const jzMenu = $('jz-mark-menu');
      if (jzMenu && typeof jzMenu.addEventListener === 'function') {
        jzMenu.addEventListener('click', (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          const t = e && e.target && typeof e.target.closest === 'function'
            ? e.target.closest('[data-jz-mark]') : null;
          if (!t) return;
          const role = (t.dataset && t.dataset.jzMark) || '';
          this.setJzMark(this._jzMarkSeat, role);
        });
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('click', (e) => {
          if (this._jzMarkSeat == null) return;
          const menu = $('jz-mark-menu');
          if (menu && e && e.target && typeof menu.contains === 'function' &&
              menu.contains(e.target)) return;
          this.closeJzMarkMenu();
        });
      }

      // 顶栏玩家侧开关（AI 托管 / 技能自动摸牌）
      this.initOptions();

      // 玩家手牌区用事件委托，避免每次 render 重复解绑
      $('me-hand').addEventListener('click', (e) => {
        const el = e.target.closest('.card');
        if (el && el.dataset.id) this.onCardClick(el.dataset.id);
      });

      // ★ 手牌拖动排序：pointerdown 记录起点，move / up 挂在 window 上
      //   （指针可能移出手牌区甚至角色框，挂在容器上会丢事件）。
      //   只有真正拖动过才会改顺序；拖动后的那一次 click 由
      //   _dragSuppressUntil 抑制，不会顺带选中 / 打出牌。
      $('me-hand').addEventListener('pointerdown', (e) => this.onHandPointerDown(e));
      // ★ 叠放手牌悬停：把左右邻居推开让这张牌完整露出（事件委托，
      //   手牌 DOM 每次 render 都会重建，不能逐张绑定）。
      $('me-hand').addEventListener('pointerover', (e) => this.onHandHover(e));
      $('me-hand').addEventListener('pointerout', (e) => this.onHandHoverOut(e));
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('pointermove', (e) => this.onHandPointerMove(e));
        window.addEventListener('pointerup', () => this.onHandPointerUp());
        window.addEventListener('pointercancel', () => this.onHandPointerUp());
        // ★【观星】面板的拖牌：按下挂在面板（事件委托，面板内容会重绘），
        //   move / up 挂 window —— 指针拖出面板甚至拖到角色框上也还在跟手。
        window.addEventListener('pointermove', (e) => this.onGuanyingPointerMove(e));
        window.addEventListener('pointerup', () => this.onGuanyingPointerUp());
        window.addEventListener('pointercancel', () => this.onGuanyingPointerUp());
      }
      const gyPanel = $('guanying-panel');
      if (gyPanel && typeof gyPanel.addEventListener === 'function') {
        gyPanel.addEventListener('pointerdown', (e) => this.onGuanyingPointerDown(e));
      }

      // 窗口尺寸变化时重新计算手牌叠放间距（是否叠放按可用宽度自适应）
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('resize', () => {
          if (this.game) {
            const pd = this.pending;
            const cnt = (pd && pd.mode === 'choice' && pd.asCards &&
              Array.isArray(pd.optionCards))
              ? pd.optionCards.length : this.game.human.hand.length;
            this.layoutHand(cnt);
          }
          this.layoutShowcase();
        });
      }

      // ★ 2v2 的另外两个角色框（右侧 / 左侧）用 #ai-area 的结构克隆出来
      this.buildSeatFrames();

      // 目标选择：点击高亮的角色卡确定目标（多人局按 data-player 扩展）
      // ★ 角色介绍改为「长按期间弹出、松手关闭」；hover 弹出仍由 CSS 负责。
      //   click 只负责选目标，不再切换 info-open；选目标期间长按也不弹介绍。
      this.seatFrameIds().forEach((id) => {
        const el = $(id);
        if (!el || !el.addEventListener) return;
        el.addEventListener('click', () => {
          this.onHeroClick(el.dataset.player);
          // 兜底：清掉异常残留的浮层（正常路径松手时已经关掉）
          this.seatFrameIds().forEach((otherId) => {
            if (otherId === id) return;
            const other = $(otherId);
            if (other && other.classList) other.classList.remove('info-open');
          });
          if (el.classList) el.classList.remove('info-open');
        });
        this.bindHoldInfo(el, {
          group: () => this.seatFrameIds().map((x) => $(x)),
          guard: () => {
            const mode = this.pending && this.pending.mode;
            return mode === 'target' || mode === 'chainTargets';
          }
        });
      });

      // ★ 军争：点击未明置角色的身份徽标 → 弹出身份标记菜单
      this.seatFrameIds().forEach((id) => {
        const qEl = $(id.replace('-area', '-q'));
        if (!qEl || !qEl.addEventListener) return;
        const heroKey = id.replace('-area', '');
        qEl.addEventListener('click', (e) => {
          const handled = this.onJzBadgeClick(heroKey, qEl);
          if (handled && e && typeof e.stopPropagation === 'function') {
            e.stopPropagation();
          }
        });
        qEl.addEventListener('pointerdown', (e) => {
          const g = this.game;
          const p = g && g.identityMode ? this.playerByUiKey(heroKey, g) : null;
          if (p && this.isJzMarkable(p) && e &&
              typeof e.stopPropagation === 'function') {
            e.stopPropagation();
          }
        });
      });

      // ★ 队友手牌数（角色框左下角）可点：弹出只读手牌面板
      this.seatFrameIds().forEach((id) => {
        const cnt = $(id.replace('-area', '-count'));
        if (!cnt || !cnt.addEventListener) return;
        cnt.addEventListener('click', (e) => {
          // ★ 选目标期间点击手牌数仍算「点这张角色卡」：不能吞掉事件，
          //   否则队友框的选目标区域会被这块小数字挖掉一个洞。
          const mode = this.pending && this.pending.mode;
          if (mode === 'target' || mode === 'chainTargets') return;
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          this.onTeamCountClick(id.replace('-area', ''));
        });
      });
      // 面板：点遮罩 / 【关闭】收起（面板内容会重绘，用事件委托只绑一次）
      const teamPanel = $('team-hand-panel');
      if (teamPanel && teamPanel.addEventListener) {
        teamPanel.addEventListener('click', (e) => {
          const t = e.target;
          if (t === teamPanel || (t && t.id === 'team-hand-close')) {
            this.hideTeamHand();
          }
        });
      }

      // ★【破军】角色框右下角「破军x」：点击开 / 关破军牌面板（只读）
      this.seatFrameIds().forEach((id) => {
        const badge = $(id.replace('-area', '-exile'));
        if (!badge || !badge.addEventListener) return;
        badge.addEventListener('click', (e) => {
          const mode = this.pending && this.pending.mode;
          if (mode === 'target' || mode === 'chainTargets') return;
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          this.onExileBadgeClick(id.replace('-area', ''));
        });
      });
      const exilePanel = $('exile-panel');
      if (exilePanel && exilePanel.addEventListener) {
        exilePanel.addEventListener('click', (e) => {
          const t = e.target;
          if (t === exilePanel || (t && t.id === 'exile-close')) {
            this.hideExilePanel();
          }
        });
      }

      // 装备区：点玩家自己的「武器」栏发动【丈八蛇矛】主动转化
      const eqBox = $('me-equip-area');
      if (eqBox && eqBox.addEventListener) {
        eqBox.addEventListener('click', (e) => {
          const t = e.target;
          const slotEl = t && typeof t.closest === 'function'
            ? t.closest('.equip-slot') : null;
          if (slotEl && slotEl.dataset && slotEl.dataset.slot) {
            this.onEquipSlotClick(slotEl.dataset.slot);
          }
        });
      }

      // 目标牌区面板：点牌背选中 / 点确认结算
      const tp = $('target-panel');
      if (tp && tp.addEventListener) {
        tp.addEventListener('click', (e) => {
          const t = e.target;
          if (!t || typeof t.closest !== 'function') return;
          if (t.closest('#tp-confirm')) { this.confirmTrickCard(); return; }
          if (t.closest('#tp-cancel')) { this.cancelTrickCard(); return; }
          const cardEl = t.closest('.tp-card');
          if (cardEl && cardEl.dataset.id) this.onTargetCardClick(cardEl.dataset.id);
        });
      }

      // 五谷丰登选牌面板：一栏正面牌，点一下即选（无需确认）
      const wp = $('wugu-panel');
      if (wp && wp.addEventListener) {
        wp.addEventListener('click', (e) => {
          const t = e.target;
          if (!t || typeof t.closest !== 'function') return;
          const cardEl = t.closest('.wugu-card');
          if (cardEl && cardEl.dataset.id) this.onWuguCardClick(cardEl.dataset.id);
        });
      }

      // ★【称象】亮牌多选面板：点一张切换「获得 / 不获得」，确认在面板底部
      const rvp = $('reveal-panel');
      if (rvp && rvp.addEventListener) {
        rvp.addEventListener('click', (e) => {
          const t = e.target;
          if (!t || typeof t.closest !== 'function') return;
          const cardEl = t.closest('.wugu-card');
          if (cardEl && cardEl.dataset.id) this.onRevealCardClick(cardEl.dataset.id);
        });
      }

      // ★【火计·火攻】查看目标手牌面板：点一张选为要展示的牌。
      //   面板里的牌是「正面」（使用者可以看见），点选不拿走牌。
      const pp = $('huogong-peek-panel');
      if (pp && pp.addEventListener) {
        pp.addEventListener('click', (e) => {
          const t = e.target;
          if (!t || typeof t.closest !== 'function') return;
          const cardEl = t.closest('.peek-card');
          if (cardEl && cardEl.dataset.id) this.onPeekCardClick(cardEl.dataset.id);
        });
      }

      this.bindReadOnlyUI();
      this.bindArtEvents();
      this.probeArt();
      this.probeSkillFont();
      // 战斗 BGM：这里只建立实例 / preload，真正 play() 由选将后的用户手势启动
      try { if (SGS.Audio && SGS.Audio.init) SGS.Audio.init(); }
      catch (e) { /* 音频不可用不影响界面 */ }
    }

    /**
     * 角色介绍：「长按期间弹出，松手关闭」。
     * hover 的显隐仍交给 CSS；这里只管按住期间挂上的 .info-open。
     * 同一时刻同组里只有一个框保持弹出（group 回调给出同组元素）。
     */
    bindHoldInfo(el, opts) {
      if (!el || typeof el.addEventListener !== 'function') return;
      opts = opts || {};
      const HOLD_MS = 280;
      let timer = null;
      let holding = false;

      const close = (leave) => {
        holding = false;
        if (timer) { clearTimeout(timer); timer = null; }
        if (!el.classList) return;
        const wasOpen = el.classList.contains('info-open');
        el.classList.remove('info-open');
        if (wasOpen && !leave) {
          // 松手后压掉 hover，直到指针离开框为止，确保「松手即关」可见
          el.classList.add('info-hold-suppressed');
        }
        if (leave) el.classList.remove('info-hold-suppressed');
      };

      const start = (e) => {
        if (e && typeof e.button === 'number' && e.button !== 0) return;
        if (typeof opts.guard === 'function' && opts.guard()) return;
        close();  // 先收起上一次，并清掉 hover 抑制
        if (el.classList) el.classList.remove('info-hold-suppressed');
        holding = true;
        timer = setTimeout(() => {
          timer = null;
          if (!holding) return;
          if (typeof opts.group === 'function') {
            (opts.group() || []).forEach((other) => {
              if (other && other !== el && other.classList) {
                other.classList.remove('info-open');
              }
            });
          }
          if (el.classList) el.classList.add('info-open');
        }, HOLD_MS);
      };

      el.addEventListener('pointerdown', start);
      el.addEventListener('pointerup', () => close(false));
      el.addEventListener('pointercancel', () => close(false));
      el.addEventListener('pointerleave', () => close(true));
      el.addEventListener('touchend', () => close(false));
    }

    /**
     * ★ 只读 UI 的 JS 兜底：少数 WebView / 旧内核会无视 CSS 的
     *   user-select:none，这里在 document 层再拦一次。
     *
     *   · selectstart：拖过标题 / 日志 / 角色框不会拉出蓝色选区
     *   · dragstart  ：图片、卡牌不会被系统原生拖走或「另存为」
     *   · contextmenu：只在图片与背景层上拦右键菜单（避免「复制图片 /
     *     存储图像」），普通区域右键仍保留，不挡调试
     *
     *   输入控件（选将搜索框等）一律放行，保证仍可聚焦、输入、选中与粘贴。
     *   卡牌点选 / 角色框点选 / 自己用 Pointer Events 实现的拖动排序
     *   都不是这些事件，完全不受影响；无 DOM 的自测环境静默跳过。
     */
    bindReadOnlyUI() {
      if (typeof document === 'undefined' ||
          typeof document.addEventListener !== 'function') return;
      const editable = (t) => {
        if (!t || typeof t.closest !== 'function') return false;
        try { return !!t.closest('input, textarea, [contenteditable="true"]'); }
        catch (e) { return false; }
      };
      const block = (e) => {
        if (!e || editable(e.target)) return;
        if (typeof e.preventDefault === 'function') e.preventDefault();
      };
      document.addEventListener('selectstart', block);
      document.addEventListener('dragstart', block);
      document.addEventListener('contextmenu', (e) => {
        const t = e && e.target;
        if (!t || typeof t.closest !== 'function') return;
        let onArt = false;
        try {
          onArt = !!t.closest('img, .mode-bg-wrap, .start-bg-wrap, .battle-bg-wrap');
        } catch (err) { onArt = false; }
        if (onArt && typeof e.preventDefault === 'function') e.preventDefault();
      });
    }

    /**
     * ★ 技能大字字体：assets/fonts/HanYiWeiBeiJian-1.woff2。
     * 用 CSS Font Loading API 探测，只有真正加载成功才给 #app 加
     * .skill-font-ready；文件缺失 / 解码失败 / API 不可用 / 无 DOM 环境
     * 一律不加类 → .skill-banner 保持主题常规字体（CSS 字体栈也有兜底）。
     */
    probeSkillFont() {
      try {
        const fonts = (typeof document !== 'undefined') && document.fonts;
        const app = $('app');
        if (!fonts || typeof fonts.load !== 'function' || !app) return;
        const p = fonts.load('1em "SGSHanYiWeiBei"');
        if (!p || typeof p.then !== 'function') return;
        p.then((faces) => {
          if (faces && faces.length && app.classList) app.classList.add('skill-font-ready');
        }).catch(() => { /* 保持常规字体 */ });
      } catch (e) { /* 保持常规字体 */ }
    }

    /**
     * ★ 角色技能名白名单：从 SGS.Characters 动态收集（skill.name + titles
     *   按「·」拆分）。装备技能（八卦阵 / 朱雀羽扇 / 丈八蛇矛 / 寒冰剑 /
     *   贯石斧 / 青龙偃月刀…）一律不在其中，横幅与语音都不播。
     *   新增角色技能自动纳入，不需要维护装备技能黑名单。
     */
    characterSkillNames() {
      const map = {};
      const chars = (typeof SGS !== 'undefined' && SGS.Characters) || {};
      Object.keys(chars).forEach((k) => {
        const sk = chars[k] && chars[k].skill;
        if (!sk) return;
        if (sk.name) map[String(sk.name).trim()] = true;
        if (sk.titles) String(sk.titles).split(/[\u00b7|\uff5c\s\u3001,]+/)
          .forEach((n) => { const t = n.trim(); if (t) map[t] = true; });
        // ★ 局中才获得的技能（如【涅槃】三选一）同样要能播横幅 / 语音
        Object.keys(sk.fragments || {}).forEach((n) => { map[n] = true; });
      });
      return map;
    }

    /**
     * 从日志里兜底识别「某角色发动【技能】」。
     * 所有逻辑层的 SGS.log 都经 ui.log 注入，角色技能（渐营 / 矢北 / 绝境 /
     * 火计 / 龙魂 / 龙胆…）无需逐个埋点就能自动播动画。
     * 只认「玩家名 + 发动【X】」开头，warn 提示与无主语的【X】说明不会误触发；
     * ★ 装备技能日志（发动【八卦阵】等）即使匹配也直接跳过——只有角色技能播。
     */
    maybeSkillFX(msg, cls) {
      if (cls === 'warn' || !this.game) return;
      const m = String(msg).match(/^(.+?)\s*发动【([^】]+)】/);
      if (!m) return;
      const who = m[1].trim(), name = m[2].trim();
      if (!this.characterSkillNames()[name]) return;
      const players = this.game.players || [];
      // ★ 优先按日志里的**完整角色名**精确匹配（player.name = char.name，
      //   「曹操」与「神曹操」是两个不同的 name）：神曹操的 displayName 也叫
      //   「曹操」，若直接用 OR 条件 find，神曹操排在前面时会误把横幅播到
      //   神曹操框上（曹操发动【奸雄】，神曹操框也弹出「奸雄」）。
      //   精确名找不到时再退回 displayName / char 名兜底，并优先挑确实拥有
      //   这个技能的角色。
      const owns = (x) => !!(x && name && (
        typeof x.hasSkill === 'function' ? x.hasSkill(name)
          : (x.skill && (x.skill.name === name ||
            String(x.skill.titles || '').indexOf(name) >= 0))));
      let p = players.find((x) => x && x.name === who && owns(x)) ||
        players.find((x) => x && x.name === who);
      if (!p) {
        p = players.find((x) => x && owns(x) && (
          x.displayName === who ||
          (x.char && (x.char.name === who || x.char.displayName === who))
        ));
      }
      if (!p) {
        p = players.find((x) => x && (
          x.displayName === who ||
          (x.char && (x.char.name === who || x.char.displayName === who))
        ));
      }
      if (p) this.skillFX(p, name);
    }

    /** 技能发动动画入口（供日志兜底与 Game.announceSkill 共用，带短时去重） */
    skillFX(player, name) {
      if (!player || !name || typeof document === 'undefined') return;
      // ★ 双保险：显式 announceSkill 入口也只播角色技能，装备技能不播横幅 / 语音。
      if (!this.characterSkillNames()[name]) return;
      const key = (player.name || '?') + '|' + name;
      const now = Date.now();
      if (this._lastSkillFX && this._lastSkillFX.key === key &&
          now - this._lastSkillFX.t < 700) return;
      this._lastSkillFX = { key: key, t: now };
      this.showSkillBanner(player, name);
      // ★ 角色技能语音：与大字同一个入口，装备技能 / 未登记技能由 Audio 层静默跳过
      try { if (SGS.Audio && SGS.Audio.playSkill) SGS.Audio.playSkill(player, name); }
      catch (e) { /* 音频失败不影响动画 */ }
    }

    /**
     * 在角色框内平滑浮出技能名大字。重复发动时清掉旧横幅并重新播放；
     * 动画结束（或 1.7s 兜底，略长于 CSS 的 1.6s 淡出）自动移除，不残留 DOM。
     * 兜底时长必须大于动画时长，否则末段淡出还没播完就被硬移除。
     */
    showSkillBanner(player, name) {
      const key2 = (player && player.uiKey) || (player && player.isHuman ? 'me' : 'ai');
      const host = $(key2 + '-skill-banner') ||
        $(player && player.isHuman ? 'me-skill-banner' : 'ai-skill-banner');
      if (!host || typeof document === 'undefined') return;
      host.innerHTML = '';
      const b = document.createElement('div');
      b.className = 'skill-banner';
      b.textContent = String(name);
      host.appendChild(b);
      // 强制浏览器应用初始态，保证连续触发也能重新播放动画
      try { void b.offsetWidth; } catch (e) { /* 无布局环境忽略 */ }
      const kill = () => {
        try {
          if (b.parentNode && b.parentNode.removeChild) b.parentNode.removeChild(b);
        } catch (e) { /* 已移除 */ }
      };
      if (b.addEventListener) b.addEventListener('animationend', kill);
      if (SGS.sleep) SGS.sleep(1700).then(kill);
    }

    /**
     * 角色阵亡语音：由 Game.onDeath() 在真正阵亡（非濒死被救回）时调用。
     * 假 UI（headless 自测）没有这个方法，逻辑层会静默跳过。
     */
    playDeathVoice(player) {
      try { if (SGS.Audio && SGS.Audio.playDeath) SGS.Audio.playDeath(player); }
      catch (e) { /* 音频失败不影响结算 */ }
    }

    /* ---------------- 图片 UI：探测与加载失败回退 ---------------- */

    /**
     * 预探测 assets/ 下的角色 / 卡牌图片。
     * 只有 onload 成功才记入 this.art；onerror 什么都不做 → 保持 CSS 绘制。
     * 探测成功后重绘一次，让已经渲染的手牌 / 角色卡立即切换到图片 UI。
     * 无 DOM 环境（Node 自测）直接跳过，天然回退。
     */
    probeArt() {
      if (typeof Image === 'undefined') return;
      const self = this;
      const probe = (url, map, key) => {
        const img = new Image();
        img.onload = () => {
          map[key] = url;
          if (self.game) self.render(self.game);
          // 素材加载较慢、面板已弹出时，重绘一次让装备区 / 判定区立即切到原贴图
          if (self.pending && self.pending.mode === 'trick' &&
              typeof self.renderTargetPanel === 'function') {
            self.renderTargetPanel();
          }
          // ★【火计】查看目标手牌面板里的正面牌同样用原贴图，晚到时切过去
          if (self.pending && self.pending.mode === 'peek' &&
              typeof self.renderPeekPanel === 'function') {
            self.renderPeekPanel();
          }
          // ★ 选将界面的角色框用同一套立绘：素材晚到时重绘一次立即切到图片
          if (typeof self.renderCharPicker === 'function') self.renderCharPicker();
          // ★ 2v2 队伍选将面板同理：立绘晚到时重绘一次，不要停在棕色卡面
          try {
            if (SGS.Net && SGS.Net.RoomUI && SGS.Net.RoomUI._pick &&
                typeof SGS.Net.RoomUI.renderPick === 'function') {
              SGS.Net.RoomUI.renderPick();
            }
          } catch (e) { /* 未进入房间 */ }
        };
        img.onerror = () => { /* 保持 CSS 绘制，无需处理 */ };
        img.src = url;
      };
      Object.keys(SGS.Cards.defs).forEach((type) => {
        const def = SGS.Cards.defs[type];
        if (def.image) probe('assets/cards/' + def.image, this.art.cards, type);
        // 判定区图标：assets/marks/*.png，加载成功才用图片，否则回退单字标记
        if (def.mark) probe('assets/marks/' + def.mark, this.art.marks, type);
      });
      // 通用牌背：只有加载成功才记入，失败保持 CSS 绘制的牌背
      {
        const url = 'assets/cards/back.webp';
        const img = new Image();
        img.onload = () => {
          self.art.back = url;
          // 若图片加载较慢、面板已弹出，重绘一次让牌背立刻切到图片
          if (self.pending && self.pending.mode === 'trick' &&
              typeof self.renderTargetPanel === 'function') {
            self.renderTargetPanel();
          }
        };
        img.onerror = () => { self.art.back = null; };
        img.src = url;
      }
      Object.keys(SGS.Characters).forEach((id) => {
        const file = SGS.characterImageFile(SGS.Characters[id]);
        if (!file) return;
        const url = 'assets/characters/' + file;
        if (isVideoArt(file)) {
          // ★ 视频立绘（如 .mp4）：用 <video> 预加载首帧，成功才登记进 art，
          //   失败保持 CSS 卡面回退（与图片 onerror 同口径）。
          if (typeof document === 'undefined' ||
              typeof document.createElement !== 'function') return;
          const v = document.createElement('video');
          v.muted = true;
          v.loop = true;
          v.playsInline = true;
          v.preload = 'auto';
          let done = false;
          const ok = () => {
            if (done) return;
            done = true;
            self.art.characters[id] = url;
            if (self.game) self.render(self.game);
            if (typeof self.renderCharPicker === 'function') self.renderCharPicker();
            try {
              if (SGS.Net && SGS.Net.RoomUI && SGS.Net.RoomUI._pick &&
                  typeof SGS.Net.RoomUI.renderPick === 'function') {
                SGS.Net.RoomUI.renderPick();
              }
            } catch (e) { /* 未进入房间 */ }
          };
          if (typeof v.addEventListener === 'function') {
            v.addEventListener('loadeddata', ok);
            v.addEventListener('error', () => {});
          }
          v.src = url;
          return;
        }
        probe(url, this.art.characters, id);
      });
    }

    /**
     * 兜底：图片已探测成功、但插入 DOM 后仍加载失败时，移除 has-art 并隐藏 img，
     * CSS 绘制立即恢复。load / error 事件不冒泡，所以用捕获阶段监听。
     */
    bindArtEvents() {
      if (typeof document.addEventListener !== 'function') return;
      const isArt = (t) => t && t.classList && (
        t.classList.contains('card-art') ||
        t.classList.contains('hero-art') ||
        t.classList.contains('pick-art') ||
        t.classList.contains('tp-art') ||   // 目标牌区面板的牌背
        t.classList.contains('mode-bg') ||  // 开局主界面氛围底图
        t.classList.contains('start-bg') || // 选将界面氛围底图
        t.classList.contains('battle-bg')   // 战斗界面氛围底图
      );
      const holderOf = (t) => closestByClass(t, 'card') ||
                              closestByClass(t, 'hero-card') ||
                              closestByClass(t, 'avatar') ||
                              closestByClass(t, 'tp-card') ||
                              closestByClass(t, 'mode-bg-wrap') ||
                              closestByClass(t, 'start-bg-wrap') ||
                              closestByClass(t, 'battle-bg-wrap');
      document.addEventListener('load', (e) => {
        const t = e.target;
        if (!isArt(t)) return;
        const holder = holderOf(t);
        if (holder) holder.classList.add('has-art');
      }, true);
      document.addEventListener('error', (e) => {
        const t = e.target;
        if (!isArt(t)) return;
        t.style.display = 'none';
        const holder = holderOf(t);
        // 移除 has-art → CSS 牌背 / ✦ 纹章恢复（tp-emblem 一直在 DOM 里）
        if (holder) holder.classList.remove('has-art');
        // 战斗底图插入后才报错：同步撤掉 #app 的类，恢复原来的 CSS 远山 / 水纹
        if (t.classList && t.classList.contains('battle-bg')) {
          const app = $('app');
          if (app && app.classList) app.classList.remove('battle-art-on');
        }
      }, true);
    }

    bindGame(game) {
      this.game = game;
      // ★ 即将结算锦囊目标的红框：新一局开赛从空开始
      this._settleTarget = null;
      // ★ 新一局开始：解除「重开过渡期」的静默，旧局的残留流程从此被
      //   render 的 game 身份校验挡掉（见 restartGame）。
      this._paused = false;
      // ★ 军争：身份标记与牌局记录折叠状态每局复位
      this._jzMarks = {};
      this._jzLogOpen = false;   // 牌局记录折叠态：全模式默认收起
      this.closeJzMarkMenu();
      // ★【破军】关掉破军牌面板并清掉角色框上的「破军x」徽标
      this.hideExilePanel();
      this.seatFrameIds().forEach((id) => {
        const ex = $(id.replace('-area', '-exile'));
        if (!ex) return;
        ex.textContent = '';
        if (ex.classList) ex.classList.add('hidden');
      });
      this.syncJzLogUI();
      // ★ 每局回到默认值：AI 托管关闭、【伤逝/渐营/强识】自动摸牌勾选。
      //   放在 bindGame（新开一局的唯一入口）里重置，避免上一局的勾选残留。
      if (SGS.Options) {
        SGS.Options.autoTakeover = false;
        SGS.Options.skillAuto = {};
      }
      const ai = $('opt-takeover');
      if (ai) ai.checked = false;
      // ★ 「不自无懈」是顶栏上的本地偏好（默认勾选），跨局保留：
      //   新的一局把它套到自己的角色上即可（其余角色保持默认勾选）。
      const wx = $('opt-selfwx');
      if (wx && game && game.human) game.human.skipSelfWuXie = !!wx.checked;
      // ★ 「不自谜夜」同属本地偏好（默认勾选），只在有【谜夜】的角色界面显示
      const miye = $('opt-selfmiye');
      if (miye && game && game.human) game.human.skipSelfMiYe = !!miye.checked;
      this._optSig = '';
      this.syncOptions(game);
    }

    /**
     * ★ 游戏内重开（「再来一局」/ 顶栏「重开」）：**不刷新网页**。
     *   · 先进静默态（_paused）：旧局主循环退出前还可能有几次异步 render，
     *     没有这层就会把选将层下面的战场刷回旧局面；
     *   · 停读秒 / 收红框 / 释放等待中的询问（resolve(null)，调用方当作取消，
     *     随后各处 `if (game.over) return` 会立刻退出）；
     *   · 收起所有交互面板，清空展示区 / 手牌 / 日志 / 飞牌 / 结算层；
     *   · 联机：先退出当前会话（房间 / 1v1 会话），本局不再上送任何帧；
     *   · 最后回到选将界面，沿用当前模式（与原来「刷新网页」的效果等价）。
     */
    restartGame() {
      // ① 静默：旧局残留流程的 render / log / setHint 全部丢弃
      this._paused = true;
      // ①b ★ 战斗 BGM 一并停掉并复位：重开回到选将界面时不该还有战斗音乐，
      //    新局真正开局（main.js / 联机会话）会重新 startBgm 从头播放。
      try {
        if (SGS.Audio && typeof SGS.Audio.stopBgm === 'function') SGS.Audio.stopBgm();
        // ★ 正在播的一次性音频（牌语音 / 技能语音 / 作用音效）也一并掐掉：
        //   否则上一局残留的一串【杀】会继续响在新对局里。
        if (SGS.Audio && typeof SGS.Audio.stopVoices === 'function') SGS.Audio.stopVoices();
      } catch (e) { /* 音频不可用不影响重开 */ }
      // ② 读秒与红色读秒框先收（必须在 resolve 之前，避免超时回调再走一遍）
      this.clearAskTimer();
      this.clearSeatTimer();
      this._settleTarget = null;
      try { this.paintAskOwner(null); } catch (e) { /* 无角色框 */ }
      // ③ 释放等待中的询问
      const pd = this.pending;
      this.pending = null;
      if (pd && typeof pd.resolve === 'function') {
        try { pd.resolve(null); } catch (e) { /* 调用方可能已结束 */ }
      }
      // ④ 收起交互面板
      try {
        this.clearTargetPickMarks();
        this.closeTargetPanel();
        this.closePeekPanel();
        this.closeGuanyingPanel();
        this.closeRevealPanel();
        this.closeWuguPanel();
        this.closeChainHint();
      } catch (e) { /* 面板本来就没开 */ }
      // ⑤ 联机：退出会话（房间 / 单挑）；钩子一并摘掉，避免继续推快照
      const sess = this.netSession;
      this.netSession = null;
      if (sess && typeof sess.close === 'function') {
        try { sess.close(); } catch (e) { /* 已断开 */ }
      }
      this._netHost = false;
      this._netView = false;
      this._pickNetInfo = null;
      this.onRender = null;
      this.onLog = null;
      this.onAskOwner = null;
      // ⑥ 中止旧局（在选将界面点「重开」时没有 game，直接重进选将）
      const old = this.game;
      if (old && typeof old.abandon === 'function') old.abandon();
      // ⑦ 清战场
      this.clearBattlefield();
      // ⑧ 回选将：沿用当前模式与启动回调（斗地主重新问叫地主；军争重新走
      //    人数 / 身份设置与选将流程）
      const onPick = this._pickOnPick;
      const mode = this._pickMode;
      if (mode === 'junzheng' && typeof this._junzhengRestart === 'function') {
        this._junzhengRestart();
      } else if (typeof onPick === 'function') this.showStartScreen(onPick, mode);
      else this.backToModeScreen();
    }

    /**
     * 清空战场里的临时状态与 DOM（游戏内重开 / 离开对局用）。
     * 只动「与对局实例绑定」的东西：展示区、手牌、日志、操作区、面板、
     * 在途飞牌、结算层；角色框本身留着，新一局 render 会整块重画。
     */
    clearBattlefield() {
      const setHTML = (id, html) => { const el = $(id); if (el) el.innerHTML = html; };
      setHTML('table-card', '');
      setHTML('log', '');
      setHTML('me-hand', '');
      setHTML('actions', '');
      setHTML('skill-actions', '');
      setHTML('me-judge-marks', '');
      {
        const ha = $('huangtian-area'), hb = $('huangtian-btn');
        if (ha && ha.classList) ha.classList.add('hidden');
        if (hb) hb.disabled = true;
      }
      const box = $('table-card');
      if (box && box.style) box.style.setProperty('--show-overlap', '0px');
      // 手牌叠放 / 悬停 / 拖动 / 在途牌
      const hand = $('me-hand');
      if (hand && hand.classList) hand.classList.remove('stacked');
      if (hand && hand.style) hand.style.setProperty('--hand-overlap', '0px');
      this._handHoverEl = null;
      this._handDrag = null;
      this._departing = {};
      this._arriving = {};
      this._handFlipGen += 1;
      this._handDisplayMode = null;
      this._handReturnAnim = false;
      this.clearHandGhostLayer();
      // 顶栏提示 / 计数
      const hint = $('hint');
      if (hint) hint.textContent = '';
      this._hintText = '';
      const round = $('round-info');
      if (round) round.textContent = '';
      const deck = $('deck-info');
      if (deck) deck.textContent = '';
      // 在途动画（飞牌 / 技能横幅）与读秒胶囊
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        Array.prototype.forEach.call(
          document.querySelectorAll('.fly-card, .skill-banner, .hero-timer'), (el) => {
            if (!el) return;
            if (typeof el.remove === 'function') el.remove();
            else if (el.parentNode) el.parentNode.removeChild(el);
          });
      }
      // 结算层 / 联机房间 / 斗地主叫地主层 / 军争设置与选将层
      ['result-screen', 'room-screen', 'team-pick', 'ddz-call',
        'jz-setup', 'jz-pick'].forEach((id) => {
        const el = $(id);
        if (el && el.classList) el.classList.add('hidden');
      });
      {
        const appEl = $('app');
        if (appEl && appEl.classList) {
          appEl.classList.remove('seats-many', 'seats-5', 'seats-8', 'jz-mode');
        }
      }
      this._jzMarks = {};
      this._jzLogOpen = false;
      this.closeJzMarkMenu();
      this.syncJzLogUI();
      if (typeof document !== 'undefined' && document.body && document.body.classList) {
        document.body.classList.remove('room-picking');
      }
      this._optSig = '';
    }

    /* ---------------- 顶栏玩家侧开关 ---------------- */

    /**
     * 绑定顶栏两个勾选框（只绑一次，状态存 SGS.Options）。
     *  · AI 托管：默认关闭。勾选后 SGS.isDecider 对本地真人返回 false，
     *    所有决策自动走 AI；正在等待的出牌 / 弃牌操作会被立即释放。
     *  · 技能自动摸牌：默认勾选。取消后【伤逝】/【渐营】到点询问是否发动。
     */
    /**
     * ★ 决策前先把排队中的「手牌数 < X」复查（可能弹【伤逝】询问）结算完。
     * 那些复查是 removeCard 之后在微任务里跑的、与调用方并行；如果它先弹了
     * 询问面板、调用方随后又设了新的 pending，两者会互相覆盖（询问 Promise
     * 永远悬着 → 后续复查全被堵住）。所有会设置 pending 的等待入口都先
     * await 一次它，保证面板串行。waitOptional 自己不能调用（会自锁）。
     */
    settleBeforeAsk(game) {
      // 返回 null = 没有要等的复查 → 调用方保持「同步设置 pending」的原语义
      // （联机 onAsk 会在调用后立刻读 ui.pending，延迟一拍就会当成放弃）。
      if (game && typeof game.handBelowXPending === 'function' && game.handBelowXPending()) {
        try {
          const wait = Promise.resolve(game.handBelowXSettled()).then(
            () => undefined, () => undefined);
          // ★ 兜底：延后队列迟迟不结束（典型是它自己的询问面板被更晚的面板
          //   顶掉，那条 Promise 永远悬着）。宁可放弃这一次复查，也绝不能让
          //   之后所有选牌 / 弃牌 / 出牌都排在它后面 —— 「整局停在等待中」
          //   就是这么来的（斗地主【飞扬】踩过）。
          //   ★ 只在「界面上一个面板都没有」时才算卡死：有面板在等你操作说明
          //   队列是在正常等玩家回答（读秒到点会自行结算），不能抢它的面板。
          const guard = new Promise((resolve) => {
            let done = false;
            let timer = null;
            let idle = 0;
            const finish = () => {
              if (done) return;
              done = true;
              if (timer && typeof clearTimeout === 'function') {
                try { clearTimeout(timer); } catch (e) { /* 忽略 */ }
              }
              resolve();
            };
            const tick = () => {
              if (done) return;
              if (!game._handBelowXFlush) { finish(); return; }
              if (this.pending) { idle = 0; }        // 有面板：正常等待
              else idle++;
              if (idle >= 4) {                       // 连续 ~2.4s 全空 → 判卡死
                game._handBelowXFlush = null;
                if (SGS.log) SGS.log('（手牌数复查超时，已放弃本次复查）', 'warn');
                finish();
                return;
              }
              if (typeof setTimeout === 'function') timer = setTimeout(tick, 600);
              else finish();
            };
            if (typeof setTimeout === 'function') timer = setTimeout(tick, 600);
            wait.then(finish, finish);
          });
          return guard.then(() => undefined);
        } catch (e) { /* 忽略 */ }
      }
      return null;
    }

    initOptions() {
      const ai = $('opt-takeover');
      if (ai && ai.addEventListener) {
        ai.checked = !!(SGS.Options && SGS.Options.autoTakeover);
        ai.addEventListener('change', () => {
          if (SGS.Options) SGS.Options.autoTakeover = !!ai.checked;
          if (ai.checked) this.releasePendingToAI();
        });
      }
      const sk = $('opt-skill-auto');
      if (sk && sk.addEventListener) {
        sk.addEventListener('change', () => {
          // ★ 一个角色可能有多个「可以」技能（司马懿 反馈 / 鬼才）：
          //   勾选框一次同步全部，避免只放开一个、另一个仍然反复打断。
          const names = (this._autoSkillNames && this._autoSkillNames.length)
            ? this._autoSkillNames
            : (this._autoSkillName ? [this._autoSkillName] : []);
          if (!names.length || !SGS.Options) return;
          if (!SGS.Options.skillAuto) SGS.Options.skillAuto = {};
          names.forEach((n) => { SGS.Options.skillAuto[n] = !!sk.checked; });
        });
      }

      // ★ 顶栏左上角「不自无懈」：默认勾选（原行为）。取消后自己使用
      //   普通锦囊时也会被问「是否无懈自己这张牌」（本地偏好，不进联机快照）。
      const wx = $('opt-selfwx');
      if (wx && wx.addEventListener) {
        wx.addEventListener('change', () => {
          const p = this.game && this.game.human;
          if (p) p.skipSelfWuXie = !!wx.checked;
          if (SGS.log) {
            SGS.log((p ? p.name : '你') + (wx.checked
              ? ' 已勾选「不自无懈」：自己使用的普通锦囊不再询问自己。'
              : ' 已取消「不自无懈」：自己使用的普通锦囊也会询问自己。'), 'sys');
          }
        });
      }

      // ★ 顶栏左上角「不自谜夜」：鬼金羊【谜夜】专属本地偏好，默认勾选。
      //   勾选 = 不对自己使用的锦囊发动谜夜；取消勾选后自己的锦囊也会询问。
      const miye = $('opt-selfmiye');
      if (miye && miye.addEventListener) {
        miye.addEventListener('change', () => {
          const p = this.game && this.game.human;
          if (p) p.skipSelfMiYe = !!miye.checked;
          if (SGS.log) {
            SGS.log((p ? p.name : '你') + (miye.checked
              ? ' 已勾选「不自谜夜」：不对自己使用的锦囊发动谜夜。'
              : ' 已取消「不自谜夜」：自己使用的锦囊也可以发动谜夜取消。'), 'sys');
          }
        });
      }

      // ★ 顶栏「天妒自动发动 / 筹策自动发动」：只在玩家角色是戏志才时显示
      //   （syncOptions 控制显隐），默认不勾 = 每次先问「是否发动」。
      //   写进 SGS.Options.skillAuto，bindGame 每局重置回默认不勾。
      [['opt-tiandu', '天妒'], ['opt-chouce', '筹策']].forEach(([id, name]) => {
        const box = $(id);
        if (box && box.addEventListener) {
          box.addEventListener('change', () => {
            if (!SGS.Options) return;
            if (!SGS.Options.skillAuto) SGS.Options.skillAuto = {};
            SGS.Options.skillAuto[name] = !!box.checked;
            if (SGS.log) {
              SGS.log((this.game && this.game.human ? this.game.human.name : '你') +
                (box.checked
                  ? ' 已勾选「' + name + '自动发动」：达成条件时自动执行。'
                  : ' 已取消「' + name + '自动发动」：每次询问是否发动。'), 'sys');
            }
          });
        }
      });

      // ★ 背景音乐音量滑块（纯本地表现层设置，不影响对局 / 联机同步）：
      //   拖动即时生效（正在播的 BGM 立刻改 volume），并记住档位。
      //   100% = 默认基准（Audio.BGM_VOLUME），60% = 基准的六成。
      const bgmInput = $('opt-bgm-volume');
      if (bgmInput && bgmInput.addEventListener) {
        const apply = (v) => {
          const A = SGS.Audio || {};
          const pct = (typeof A.setBgmScale === 'function') ? A.setBgmScale(v) : v;
          bgmInput.value = String(pct);
          const label = $('opt-bgm-value');
          if (label) label.textContent = Math.round(pct) + '%';
          // 滑轨已填充部分（金色）—— 纯 CSS 变量，不影响取值
          if (bgmInput.style && typeof bgmInput.style.setProperty === 'function') {
            bgmInput.style.setProperty('--bgm-fill', pct + '%');
          }
        };
        const cur = (SGS.Audio && typeof SGS.Audio.getBgmScale === 'function')
          ? SGS.Audio.getBgmScale() : 100;
        apply(cur);
        bgmInput.addEventListener('input', () => apply(bgmInput.value));
        bgmInput.addEventListener('change', () => apply(bgmInput.value));
      }
    }

    /**
     * 当前真人角色所有「触发时可以自动发动」的技能名（按展示顺序）。
     * 一个角色可能有多个（司马懿 反馈 / 鬼才），顶栏勾选框一次同步全部。
     */
    autoSkillNamesOf(player) {
      const titles = String((player && player.skill && player.skill.titles) || '');
      const all = [
        // 伤逝 / 渐营 / 闭月 / 强识：到点自动摸牌，勾选语义是「自动摸牌」
        // （强识默认勾选：使用同类别牌直接摸；取消后每次询问是否摸）
        '伤逝', '渐营', '闭月', '强识',
        // 洛神：勾选语义是「自动获得牌并重复此流程」（默认勾上）
        '洛神',
        // 称象 / 涯角 / 利驭 / 反馈 / 鬼才 / 归心 / 张角雷击鬼道 / 曹丕行殇放逐：
        // 默认不勾（到点询问是否发动）
        // 鲁肃【好施】：每个摸牌阶段都问一次「要不要多摸两张」
        '称象', '涯角', '利驭', '反馈', '鬼才', '归心', '雷击', '鬼道',
        '行殇', '放逐', '好施'
      ];
      return all.filter((n) => titles.indexOf(n) >= 0);
    }

    /** 当前真人角色是否带「自动摸牌」类技能 → 返回首个技能名（无则空串） */
    autoSkillNameOf(player) {
      const names = this.autoSkillNamesOf(player);
      return names.length ? names[0] : '';
    }

    /**
     * 同步顶栏勾选框的显隐与勾选态。
     *  · 联机一律隐藏 AI 托管：主机（_netHost）、客机（_netView）都不显示。
     *    客机是「操作要上送权威端」，本地静默跳过会让主机收到 null 动作；
     *    主机则是要与客机对称，不能让本地 AI 替真人把整回合打完。
     *  · 技能勾选只在真人角色带【伤逝】/【渐营】时显示。
     * 每次 render 都会调用，用 _optSig 做无变化短路，避免频繁改 DOM。
     */
    syncOptions(game) {
      const human = game && game.human;
      const names = this.autoSkillNamesOf(human);
      const name = names.length ? names[0] : '';
      // ★ AI 托管只给单机：主机（_netHost）/ 客机（_netView）一律隐藏。
      //   联机是两台机器各操作各的角色，本地 AI 替真人打完会让对手干等。
      const netPlay = !!(this._netHost || this._netView);
      // ★ 戏志才专属开关：玩家角色是戏志才时才显示「天妒 / 筹策自动发动」
      const isXizhicai = !!(human && human.char && human.char.id === 'xizhicai');
      const humanTitles = String((human && human.skill && human.skill.titles) || '');
      const hasMiye = !!(human && ((typeof human.hasSkill === 'function' && human.hasSkill('谜夜')) ||
        humanTitles.indexOf('谜夜') >= 0));
      const sig = [netPlay, names.join('+'), isXizhicai, hasMiye,
        !!(SGS.Options && SGS.Options.autoTakeover),
        names.length ? names.every((n) => SGS.skillAutoEnabled(n)) : '',
        isXizhicai ? [SGS.skillAutoEnabled('天妒'), SGS.skillAutoEnabled('筹策')].join('+') : ''
      ].join('|');
      if (sig === this._optSig) return;
      this._optSig = sig;
      this._autoSkillName = name;
      this._autoSkillNames = names.slice();

      // ★ 戏志才专属开关的显隐与勾选态（默认不勾 = 到点询问是否发动）
      [['opt-tiandu-wrap', 'opt-tiandu', '天妒'],
       ['opt-chouce-wrap', 'opt-chouce', '筹策']].forEach(([w, b, n]) => {
        const wrap = $(w);
        const box = $(b);
        if (wrap && wrap.classList) wrap.classList.toggle('hidden', !isXizhicai);
        if (box && isXizhicai) {
          const want = SGS.skillAutoEnabled(n);
          if (box.checked !== want) box.checked = want;
        }
      });

      const takeoverWrap = $('opt-takeover-wrap');
      if (takeoverWrap && takeoverWrap.classList) {
        takeoverWrap.classList.toggle('hidden', netPlay);
      }
      // ★ 鬼金羊专属「不自谜夜」：选到带【谜夜】的角色才显示（默认勾选）
      const miyeWrap = $('opt-selfmiye-wrap');
      if (miyeWrap && miyeWrap.classList) {
        miyeWrap.classList.toggle('hidden', !hasMiye);
      }
      const miyeBox = $('opt-selfmiye');
      if (miyeBox && hasMiye && human) {
        const want = human.skipSelfMiYe !== false;
        if (miyeBox.checked !== want) miyeBox.checked = want;
      }
      const skillWrap = $('opt-skill-wrap');
      const skillLabel = $('opt-skill-label');
      const skillBox = $('opt-skill-auto');
      if (skillWrap && skillWrap.classList) {
        skillWrap.classList.toggle('hidden', !name);
      }
      if (name) {
        // 伤逝 / 渐营 / 闭月 / 洛神的效果是「自动摸牌」，其余是「到点自动发动」——
        // 标签按技能区分，玩家一眼能看出勾了会怎样。
        const isDraw = name === '伤逝' || name === '渐营' || name === '闭月' || name === '强识';
        const label = names.join(' / ');
        if (skillLabel) {
          // ★【洛神】的勾选语义只作用于「判定结果有效后是否重复」，
          //   不代表自动发动（发动与否每次都会问），所以单独给文案
          skillLabel.textContent = name === '洛神'
            ? label + '自动重复流程'
            : label + (isDraw ? '自动摸牌' : '自动发动');
        }
        if (skillWrap && skillWrap.setAttribute) {
          if (name === '洛神') {
            skillWrap.setAttribute('title',
              '勾选：判定为黑色时自动重复此流程（发动与否仍然每次询问）；' +
              '取消：每次判定后询问是否重复【' + label + '】');
          } else {
            skillWrap.setAttribute('title', '勾选：达成条件时自动' +
              (isDraw ? '摸牌' : '发动') + '；取消：询问是否发动【' + label + '】');
          }
        }
        if (skillBox) {
          // ★ 多个技能共用一格勾选框：全部开启才算「已勾」
          skillBox.checked = names.every((n) => SGS.skillAutoEnabled(n));
        }
      }
    }

    /**
     * 勾上 AI 托管时，把「正在等玩家操作」的长流程立刻交给 AI：
     *  · play    → resolve {type:'auto'}，Game.phasePlay 收到后直接 ai.playPhase
     *  · discard → 用 ai.pickDiscards 选好牌替玩家弃
     * 其余模式（响应闪 / 濒死自救 / 选择目标…）都是一次性短询问，
     * 让玩家自己点完这一次，AI 从下一个决策点接管 —— 半路强行 resolve(null)
     * 会变成「托管后白送闪避 / 见死不救」。
     */
    releasePendingToAI() {
      const pd = this.pending;
      if (!pd || typeof pd.resolve !== 'function') return false;
      let value = null;
      if (pd.mode === 'play') {
        value = { type: 'auto' };
      } else if (pd.mode === 'discard') {
        const hand = (pd.player && pd.player.hand) || [];
        const need = Math.max(1, Math.min(pd.need || 1, hand.length));
        value = (this.game && this.game.ai &&
          typeof this.game.ai.pickDiscards === 'function')
          ? this.game.ai.pickDiscards(pd.player, need) : null;
      } else {
        return false;
      }
      this.pending = null;
      try { pd.resolve(value); } catch (e) { /* 已结算 */ }
      this.refreshActions();
      if (this.game) this.render(this.game);
      return true;
    }

    /* ---------------- 开局选将 ---------------- */

    /* ---------------- 开局主界面（模式选择） ---------------- */

    /**
     * 通用氛围底图探测：只有 onload 成功才给 wrap 加 .has-art 并显示 <img>，
     * 失败 / 文件缺失 / 无 DOM 环境一律保持纯 CSS 水墨远山回退态。
     * 图片已插入后若仍触发 DOM 级 error，由 bindArtEvents() 移除 has-art。
     * ★ 背景只做氛围，所有 UI 由 DOM 绘制 → 与图片尺寸完全解耦。
     */
    probeBackground(wrapId, imgId, url, onDone) {
      const wrap = $(wrapId);
      const img = $(imgId);
      if (!wrap || !img || typeof Image === 'undefined') {
        if (onDone) onDone(false);
        return;
      }
      const probe = new Image();
      probe.onload = () => {
        img.src = url;                    // 同源缓存命中，几乎无空白闪
        if (wrap.classList) wrap.classList.add('has-art');
        if (onDone) onDone(true);
      };
      probe.onerror = () => {
        if (wrap.classList) wrap.classList.remove('has-art');
        if (onDone) onDone(false);
      };
      probe.src = url;
    }

    /**
     * ★ 主界面底图轮换：先在 background1a.webp / background1b.webp 中随机选一张
     *   展示，随后两张定时交叉淡入淡出轮换（先预加载另一张，避免切换闪烁）。
     *   两张都加载失败 → 保持纯 CSS 水墨远山回退。定时器 unref（Node 自测退出）。
     */
    startModeBgRotation() {
      const MODE_BG_ROTATE_MS = 7000;
      const MODE_BG_FADE_MS = 580;
      const wrap = $('mode-bg-wrap');
      const img = $('mode-bg');
      if (this._modeBgTimer && typeof clearTimeout === 'function') {
        clearTimeout(this._modeBgTimer);
        this._modeBgTimer = null;
      }
      if (!wrap || !img || typeof Image === 'undefined') return;
      const urls = [
        'assets/backgrounds/background1a.webp',
        'assets/backgrounds/background1b.webp'
      ];
      const first = Math.random() < 0.5 ? 0 : 1;
      const order = [urls[first], urls[1 - first]];
      const probe = (url, cb) => {
        const p = new Image();
        p.onload = () => cb(true);
        p.onerror = () => cb(false);
        p.src = url;
      };
      let cur = 0;
      let shown = false;
      const show = (idx, instant) => {
        if (instant || !shown) {
          img.src = order[idx];
          if (wrap.classList) wrap.classList.add('has-art');
          if (img.classList) img.classList.remove('bg-switching');
          shown = true;
          return;
        }
        if (img.classList) img.classList.add('bg-switching');
        const swap = () => {
          img.src = order[idx];
          if (img.classList) img.classList.remove('bg-switching');
        };
        if (typeof setTimeout === 'function') setTimeout(swap, MODE_BG_FADE_MS);
        else swap();
      };
      const scheduleTick = () => {
        if (typeof setTimeout !== 'function') return;
        this._modeBgTimer = setTimeout(() => {
          cur = 1 - cur;
          show(cur, false);
          scheduleTick();
        }, MODE_BG_ROTATE_MS);
        if (this._modeBgTimer && typeof this._modeBgTimer.unref === 'function') {
          this._modeBgTimer.unref();
        }
      };
      probe(order[0], (ok0) => {
        if (ok0) {
          show(0, true);
          probe(order[1], (ok1) => { if (ok1) scheduleTick(); });
          return;
        }
        // 随机到的第一张加载失败：尝试另一张，能显示就显示（不轮换）
        probe(order[1], (ok1) => {
          if (!ok1) return;
          cur = 1;
          show(1, true);
        });
      });
    }

    /** 三张氛围底图：主界面 1a/1b 随机+轮换 / 选将界面 2 / 战斗界面 3。
     *  战斗底图额外给 #app 打 .battle-art-on，用来隐藏原 CSS 远山 / 水纹，
     *  避免纹理叠在照片上发脏；加载失败则保持原来的纯 CSS 远景。 */
    probeStartBackground() {
      this.startModeBgRotation();
      this.probeBackground('start-bg-wrap', 'start-bg',
        'assets/backgrounds/background2.webp');
      this.probeBackground('battle-bg-wrap', 'battle-bg',
        'assets/backgrounds/background3.webp', (ok) => {
          const app = $('app');
          if (!app || !app.classList) return;
          if (ok) app.classList.add('battle-art-on');
          else app.classList.remove('battle-art-on');
        });
    }

    /** 「暂未开放」轻提示：1.9 秒后自动淡出，连点重置计时 */
    showModeToast(msg) {
      const t = $('mode-toast');
      if (!t) return;
      t.textContent = String(msg);
      if (t.classList) t.classList.add('show');
      if (typeof clearTimeout === 'function') clearTimeout(this._modeToastTimer);
      const hide = () => { if (t.classList) t.classList.remove('show'); };
      if (typeof setTimeout === 'function') {
        this._modeToastTimer = setTimeout(hide, 1900);
      } else { hide(); }
    }

    /**
     * 显示开局主界面并绑定四张卡片。
     *   · 1v1 / 2v2 / 斗地主 / 军争 → 淡出主界面，回调 onEnter(mode)
     * 无该界面（自测 / 极简 DOM）时直接放行 1v1，保证游戏仍可启动。
     */
    showModeScreen(onEnter) {
      const screen = $('mode-screen');
      if (!screen) { if (onEnter) onEnter('1v1'); return; }
      // ★ 从选将界面「返回主界面」时会再次进入本方法：回调改为存起来复用，
      //   点击监听只绑一次，避免多次往返后一按按钮开好几局。
      this._modeEnter = onEnter || this._modeEnter;
      if (this._modeBound) return;
      this._modeBound = true;
      this.probeStartBackground();
      const btns = (typeof screen.querySelectorAll === 'function')
        ? screen.querySelectorAll('.mode-item') : [];
      Array.prototype.forEach.call(btns, (btn) => {
        if (!btn || typeof btn.addEventListener !== 'function') return;
        btn.addEventListener('click', () => {
          const mode = (btn.dataset && btn.dataset.mode) || '';
          if (mode !== '1v1' && mode !== '2v2' && mode !== 'ddz' &&
              mode !== 'junzheng') {
            this.showModeToast('【' + (MODE_LABELS[mode] || '该模式') +
              '】暂未开放，敬请期待');
            return;
          }
          if (screen.classList) screen.classList.add('leaving');
          const enter = this._modeEnter;
          if (enter) enter(mode);
          const hide = () => {
            // 若期间已通过「返回主界面」回到模式选择（leaving 被清掉），不要误隐藏
            if (!screen.classList || !screen.classList.contains('leaving')) return;
            // ★ 军争走异步设置流程（waitJunzhengSetup）：若 300ms 内 #jz-setup
            //   没能打开（流程被残留状态挡住），保留模式主界面，不露出战场残影。
            if (mode === 'junzheng') {
              const jz = $('jz-setup');
              if (!jz || !jz.classList ||
                  jz.classList.contains('hidden')) {
                screen.classList.remove('leaving');
                return;
              }
            }
            screen.classList.add('hidden');
          };
          if (typeof setTimeout === 'function') setTimeout(hide, 300);
          else hide();
        });
      });
    }

    /**
     * 选将界面：横排展示【与局内完全同款】的角色框，框下方一枚选择按钮。
     *   · 角色框复用 .hero-card 一整套 DOM / CSS：立绘、势力纯文字、竖排名字、
     *     体力圆点 + x/y、角色信息浮层（技能逐条换行）。
     *   · hover 或点击角色框 → 显示 / 固定角色信息（和局内交互一致）。
     *   · 点「选择此将」按钮 → 隐藏选将层并回调 onPick(角色 id)。
     * 立绘探测结果晚到时由 probeArt() 调 renderCharPicker() 重绘一次。
     */
    /**
     * ★ 联机 1v1 选将：在选将界面显示「你的局内号位」（0 / 空 = 隐藏）。
     *   座位在会话建立时随机确定并提前告知双方，选将时即可知道先后手。
     */
    showNetSeat(seat) {
      const el = $('start-seat-info');
      if (!el) return;
      const n = Number(seat) || 0;
      if (!n) {
        if (el.classList) el.classList.add('hidden');
        el.textContent = '';
        return;
      }
      const label = (SGS.seatLabel ? SGS.seatLabel(n) : n);
      el.textContent = '联机对局 · 你的局内号位：' + label + '号位' +
        (n === 1 ? '（先手）' : (n === 2 ? '（后手）' : ''));
      if (el.classList) el.classList.remove('hidden');
    }

    showStartScreen(onPick, mode) {
      const sc = $('start-screen');
      if (sc && sc.classList) sc.classList.remove('hidden');
      // ★ 每次进入选将层先清掉上一局残留的联机座位提示（联机 1v1 由 NetUI 重新设置）
      this.showNetSeat(0);
      // ★ 模式决定联机面板显示哪一套入口（单挑 1v1 / 组队 2v2 / 斗地主 ddz），
      //   以及下方那句说明文案；三种模式的入口互不混用。
      this._pickMode = (mode === '2v2' || mode === 'ddz') ? mode : '1v1';
      if (SGS.Net && SGS.Net.UI && typeof SGS.Net.UI.setMode === 'function') {
        try { SGS.Net.UI.setMode(this._pickMode); } catch (e) { /* 面板未挂载 */ }
      }
      const subEl = (typeof document !== 'undefined' && document.querySelector)
        ? document.querySelector('.start-sub') : null;
      if (subEl) {
        subEl.textContent = this._pickMode === '2v2'
          ? '其余三名角色由 AI 或联机队友执掌 \u00A0·\u00A0 四人双阵营·协同作战'
          : this._pickMode === 'ddz'
            ? '三人快局 \u00A0·\u00A0 叫地主 / 农民联手，一方全灭即分胜负'
            : '另一位武将由 AI 或联机对手执掌 \u00A0·\u00A0 先阵亡的一方落败';
      }
      // ★ 选将顺序：先按势力（神 → 魏 → 蜀 → 吴 → 群 → 晋），
      //   同势力内保持角色登场先后（Object.keys 的原始顺序 = 脚本引入顺序）。
      //   口径与筛选栏按钮顺序同源（SGS.FACTION_ORDER），别再各写一套。
      const allChars = Object.keys(SGS.Characters)
        .map((k) => SGS.Characters[k]);
      this._pickChars = (typeof SGS.sortByFaction === 'function')
        ? SGS.sortByFaction(allChars) : allChars;
      this._pickOnPick = onPick;
      // 势力筛选 / 搜索状态：过滤只重建 #char-picker，工具栏 DOM 不动，
      // 因此输入过程中输入框不会失焦，光标与已输入内容都保留。
      this._pickFaction = '全';
      this._pickQuery = '';
      this._pickRendered = false;
      this.bindPickTools();
      this.bindPickBack();
      // 重复进入选将界面时，工具栏也同步回到「全」+ 空搜索
      const input0 = $('pick-search');
      const wrap0 = $('pick-search-wrap');
      if (input0) input0.value = '';
      if (wrap0 && wrap0.classList) wrap0.classList.remove('has-query');
      const bar0 = $('pick-factions');
      const btns0 = (bar0 && typeof bar0.querySelectorAll === 'function')
        ? bar0.querySelectorAll('.pf-btn') : [];
      Array.prototype.forEach.call(btns0, (b) => {
        if (b && b.classList) {
          b.classList.toggle('active', !!(b.dataset && b.dataset.faction === '全'));
        }
      });
      this.renderCharPicker();
    }

    /** 选将界面「返回主界面」：只隐藏选将层，不创建任何对局 */
    bindPickBack() {
      if (this._pickBackBound) return;
      const btn = $('btn-pick-back');
      if (!btn || typeof btn.addEventListener !== 'function') return;
      this._pickBackBound = true;
      btn.addEventListener('click', () => {
        // 关掉可能正在进行的联机面板 / 挑选状态，避免残留
        if (this._pickNetInfo) this._pickNetInfo = null;
        const sc = $('start-screen');
        if (sc && sc.classList) sc.classList.add('hidden');
        this.backToModeScreen();
      });
    }

    /** 回到开局主界面（模式选择），供选将界面返回按钮使用 */
    backToModeScreen() {
      const screen = $('mode-screen');
      if (!screen || !screen.classList) return;
      screen.classList.remove('hidden');
      screen.classList.remove('leaving');
      this.probeStartBackground();
    }

    /** 绑定势力按钮 / 搜索框 / 清空按钮（工具栏是静态 DOM，只绑一次） */
    bindPickTools() {
      if (this._pickToolsBound) return;
      const self = this;
      const bar = $('pick-factions');
      const input = $('pick-search');
      const clear = $('pick-search-clear');
      const wrap = $('pick-search-wrap');
      const btns = (bar && typeof bar.querySelectorAll === 'function')
        ? bar.querySelectorAll('.pf-btn') : [];

      Array.prototype.forEach.call(btns, (btn) => {
        if (!btn || typeof btn.addEventListener !== 'function') return;
        btn.addEventListener('click', () => {
          const f = (btn.dataset && btn.dataset.faction) || '全';
          self._pickFaction = f;
          Array.prototype.forEach.call(btns, (b) => {
            if (b && b.classList) b.classList.remove('active');
          });
          if (btn.classList) btn.classList.add('active');
          self.renderCharPicker();
        });
      });

      if (input && typeof input.addEventListener === 'function') {
        input.addEventListener('input', () => {
          self._pickQuery = String(input.value || '');
          if (wrap && wrap.classList) {
            if (self._pickQuery.trim()) wrap.classList.add('has-query');
            else wrap.classList.remove('has-query');
          }
          self.renderCharPicker();
        });
      }
      if (clear && typeof clear.addEventListener === 'function') {
        clear.addEventListener('click', () => {
          self._pickQuery = '';
          if (input) input.value = '';
          if (wrap && wrap.classList) wrap.classList.remove('has-query');
          self.renderCharPicker();
          if (input && typeof input.focus === 'function') input.focus();
        });
      }
      this._pickToolsBound = true;
    }

    /** 清空筛选与搜索，恢复「全」 */
    resetPickFilter() {
      this._pickFaction = '全';
      this._pickQuery = '';
      const input = $('pick-search');
      const wrap = $('pick-search-wrap');
      if (input) input.value = '';
      if (wrap && wrap.classList) wrap.classList.remove('has-query');
      const bar = $('pick-factions');
      const btns = (bar && typeof bar.querySelectorAll === 'function')
        ? bar.querySelectorAll('.pf-btn') : [];
      Array.prototype.forEach.call(btns, (b) => {
        if (!b || !b.classList) return;
        const isAll = !!(b.dataset && b.dataset.faction === '全');
        b.classList.toggle('active', isAll);
      });
      this.renderCharPicker();
    }

    /** 当前筛选条件下可见的角色 */
    filteredPickChars() {
      const faction = this._pickFaction || '全';
      const q = String(this._pickQuery || '').trim();
      // ★ 关键词匹配走 SGS.matchesCharQuery（与演武面板同一份口径）
      return (this._pickChars || []).filter((c) =>
        (faction === '全' || (c.faction || '群') === faction) &&
        SGS.matchesCharQuery(c, q));
    }

    /**
     * 角色框名字的「字数」（形态字也算 1 字），供外部（联机等候界面）算
     * --name-scale 保护系数；方法名与模块级同名函数不冲突（方法名不是绑定）。
     */
    heroNameLenOf(p) {
      return heroNameLenOf(p);
    }

    /** 角色框名字的 HTML（形态名 + 名字）：选将卡 / 局内框 / 客机等候界面共用 */
    heroNameHTMLOf(p) {
      return heroNameHTMLOf(p);
    }

    /**
     * ★ 单个「选将角色框」的 HTML：与局内 .hero-card 完全同款
     *   （立绘 / 势力纯文字 / 竖排名字 / 体力圆点 + x/y / 角色信息浮层）。
     *   单机选将与 2v2 队伍选将共用这一个生成器，保证两处外观一模一样，
     *   悬停 / 长按都能看到技能介绍。
     * @param {object} c    角色数据（characters/*.js 导出对象）
     * @param {object} opts { cls: 追加的类名 }
     */
    pickHeroHTML(c, opts) {
      opts = opts || {};
      // ★ 不再等 probeArt() 的结果：角色文件路径可以同步算出来，直接写进
      //   <img>。2v2 队伍选将是在房间点「开始游戏」后立刻弹出的，如果这时
      //   probeArt 还没跑完（或某张图探测失败后没有重试），art.characters
      //   里没有这个 id，旧逻辑就完全不插 <img>，角色框看起来就是黑的。
      //   路径写错/文件缺失时由 bindArtEvents 的 error 分支隐藏图片并撤掉
      //   has-art，自动回退到 CSS 卡面，不会比原来更差。
      let artUrl = this.art.characters[c.id] || '';
      if (!artUrl && SGS.characterImageFile) {
        const file = SGS.characterImageFile(c);
        if (file) artUrl = 'assets/characters/' + file;
      }
      const shown = displayNameOf(c);
      const len = heroNameLenOf(c);
      const faction = c.faction || '群';
      // 伪 player：按角色初始体力（沮授 2/3 显示 3 个圆点、最上面 1 个空）/ 空手牌，
      // 供 hpHTML 与 heroInfoHTML 复用局内渲染
      const pseudo = { char: c, name: c.name,
                       hp: (typeof c.hp === 'number') ? c.hp : c.maxHp,
                       maxHp: c.maxHp, armor: 0, hand: [] };
      return '<div class="hero-card pick-hero' + (artUrl ? ' has-art' : '') +
          (opts.cls ? ' ' + opts.cls : '') + '"' +
          ' data-id="' + escText(c.id) + '"' +
          ' style="--name-scale:' + (1 / len).toFixed(4) +
          ';--hp-pips:' + Math.max(1, c.maxHp || 1) + '">' +
          (artUrl ? heroArtTag(artUrl, 'hero-art') : '') +
          '<div class="hero-faction" data-faction="' + escText(faction) + '">' +
            escText(faction) + '</div>' +
          '<div class="hero-name">' + heroNameHTMLOf(c) + '</div>' +
          '<div class="hero-hp">' + this.hpHTML(pseudo) + '</div>' +
          // ★ opts.noInfo：只要卡面、不要角色介绍浮层（演武面板用 —— 那里
          //   只挑武将，不展示技能介绍，也就无需为浮层留位置）。
          (opts.noInfo ? '' :
            '<div class="hero-info">' +
              this.heroInfoHTML(pseudo, { noHand: true }) + '</div>') +
        '</div>';
    }

    /** 生成 / 重绘选将角色框（过滤、图片晚到时重入；重建 DOM 后重新绑定事件） */
    renderCharPicker() {
      if (!this._pickChars || typeof document === 'undefined') return;
      const box = $('char-picker');
      if (!box) return;
      const sc = $('start-screen');
      // 选将层已隐藏（已开局）时不重绘，避免无谓重建
      if (sc && sc.classList && sc.classList.contains('hidden') &&
          this._pickRendered) return;
      const self = this;
      const chars = this.filteredPickChars();

      // 无匹配：给一个美观的空态，并留一键恢复，不让界面变成一片空白
      if (!chars.length) {
        if (sc && sc.classList) sc.classList.add('pick-is-empty');
        const faction = this._pickFaction || '全';
        const q = String(this._pickQuery || '').trim();
        const cond = [
          faction !== '全' ? '势力「' + faction + '」' : '',
          q ? '关键词「' + q + '」' : ''
        ].filter(Boolean).join(' · ');
        box.innerHTML = '<div class="pick-empty">' +
          '<div class="pick-empty-mark">✦</div>' +
          '<div class="pick-empty-title">暂无符合条件的武将</div>' +
          '<div class="pick-empty-sub">' + escText(cond || '换个条件试试') +
            ' &nbsp;·&nbsp; 后续版本会陆续加入更多角色</div>' +
          '<button class="pick-reset" data-id="__reset__" type="button">' +
            '显示全部武将 <em>→</em></button>' +
        '</div>';
        this._pickRendered = true;
        const resets = (typeof box.querySelectorAll === 'function')
          ? box.querySelectorAll('.pick-reset') : [];
        Array.prototype.forEach.call(resets, (btn) => {
          if (btn && typeof btn.addEventListener === 'function') {
            btn.addEventListener('click', () => self.resetPickFilter());
          }
        });
        return;
      }

      if (sc && sc.classList) sc.classList.remove('pick-is-empty');
      box.innerHTML = chars.map((c) => {
        return '<div class="pick-slot" data-id="' + escText(c.id) + '">' +
          this.pickHeroHTML(c) +
          '<button class="pick-btn" data-id="' + escText(c.id) + '" type="button">' +
            '选择此将 <em>→</em></button>' +
        '</div>';
      }).join('');
      this._pickRendered = true;

      const heroes = (typeof box.querySelectorAll === 'function')
        ? box.querySelectorAll('.pick-hero') : [];
      // ★ 选将卡介绍同样改为「长按弹出、松手关闭」（hover 由 CSS 负责），
      //   不再用点击切换；点「选择此将」按钮开局的路径不受影响。
      Array.prototype.forEach.call(heroes, (hero) => {
        if (!hero || typeof hero.addEventListener !== 'function') return;
        this.bindHoldInfo(hero, { group: () => heroes });
      });
      const btns = (typeof box.querySelectorAll === 'function')
        ? box.querySelectorAll('.pick-btn') : [];
      Array.prototype.forEach.call(btns, (btn) => {
        if (!btn || typeof btn.addEventListener !== 'function') return;
        btn.addEventListener('click', (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          const sc2 = $('start-screen');
          // ★ 斗地主（单机）：叫地主面板要盖在选将界面之上、等玩家选完再收起
          //   选将层 —— 否则玩家看不到自己刚选的武将，只剩一张空的战场底图。
          const keepPick = self._pickMode === 'ddz' && !self._pickNetInfo;
          if (sc2 && sc2.classList && !keepPick) sc2.classList.add('hidden');
          // ★ 联机：把当前联机会话一起交给启动回调；本地对战时为 null
          if (self._pickOnPick) self._pickOnPick(btn.dataset.id, self._pickNetInfo || null);
        });
      });
    }

    /* ---------------- 渲染 ---------------- */

    /**
     * 主循环仍会广播阶段变化，但界面不再展示当前阶段（六阶段流程照常执行）。
     * 保留空实现，避免改动 game.js 的调用契约。
     */
    setPhase() {}

    setHint(text) {
      if (this._paused) return;      // 重开静默期：旧局提示不再覆盖新界面
      this._hintText = text || '';
      this._paintHint();
    }

    /**
     * ★ 重画顶部提示：读秒进行中时在文案后面追加一个「Ns」徽标。
     *   用 textContent + 独立 span，避免把提示文案当 HTML 解析。
     */
    _paintHint() {
      if (typeof document === 'undefined' ||
          typeof document.getElementById !== 'function') return;
      const el = document.getElementById('hint');
      if (!el) return;
      const text = this._hintText || '';
      const t = this._askTimer;
      if (!t || !t.active || typeof document.createElement !== 'function') {
        el.textContent = text;
        return;
      }
      el.textContent = text ? text + '  ' : '';
      const s = document.createElement('span');
      s.className = 'ask-timer' + (t.left <= 3 ? ' urgent' : '');
      s.textContent = t.left + 's';
      el.appendChild(s);
    }

    /* ---------------- 2v2 联机读秒 ---------------- */

    /**
     * 读秒是否生效：**组队模式 + 联机对局**。
     * 本地 2v2（三个 AI）与 1v1 都不启用，保持原来「想多久想多久」的手感；
     * 联机时双方都是真人，没有读秒会互相干等（尤其 2v2 四个人）。
     */
    askTimerOn(game) {
      const g = game || this.game;
      if (!g || !g.teamMode) return false;
      return !!(this._netHost || this._netView);
    }

    /**
     * 各类交互的秒数：
     *   · play     出牌阶段 20s（每用一张牌 / 一个技能都会重开一轮）
     *   · discard  弃牌阶段 15s（要一张张权衡留哪张，8s 太赶）
     *   · pick / trick / choice / optional
     *              技能发动过程中的选牌 / 二选一 15s
     *              （三陈弃牌、称象选牌、顺手牵羊选牌、仁心是否发动…）
     *   · 其余（响应闪杀 / 濒死求桃 / 无懈 / 选目标）保持 8s
     */
    askSecondsFor(mode) {
      if (mode === 'play') return 20;
      if (mode === 'discard' || mode === 'pick' || mode === 'trick' ||
          mode === 'choice' || mode === 'optional') return 15;
      // ★【观星】要拖牌排序，给与「选牌」同档的时间
      if (mode === 'guanying') return 15;
      return 8;
    }

    /**
     * ★ 读秒胶囊的短标签（角色框下方那块）：只写「在做什么」，不带角色名
     *   —— 挂在谁的角色框下面，谁就是本人。
     *   技能类直接写技能名（称象 / 涅槃 / 三陈…）。
     *   【无懈可击】统一写「询问无懈」：一张锦囊会依次问全场，逐个点名没意义。
     */
    askLabel(mode, player, info) {
      const it = info || {};
      switch (mode) {
        case 'play': return '出牌';
        case 'wuxie': return '询问无懈';
        case 'brink': return '询问桃';
        case 'respond': {
          const need = it.respondNeed || it.need;
          return '询问' + (need === 'sha' ? '杀'
            : need === 'shan' ? '闪' : (it.respondReason || '响应'));
        }
        case 'optional': return it.optName || '技能';
        case 'choice': return it.name || '选择';
        case 'discard': return '弃牌';
        case 'target':
        case 'chainTargets': return '选目标';
        case 'pick':
        case 'trick':
        case 'wugu': return '选牌';
        case 'peek': return '查看手牌';
        case 'reveal': return it.title || '亮牌';
        // ★ 面板标题由调用方给（观星 / 点化）：点化复用观星面板，别写死
        case 'guanying': return it.title || '观星';
        default: return '';
      }
    }

    /**
     * ★ 2v2 联机：把「现在谁在读秒、读的是什么」标到那个人身上。
     *   由主机在派发询问时调用一次（本地问、远端问都要过这里）：
     *   红色描边 + 角色框下方的倒计时胶囊，另发一条极小的座位帧给客机。
     *   客机不调用本方法 —— 它们只重放表现，不跑规则。
     *   ★ 日志不参与：牌局记录保持原样（这里不写 log）。
     */
    noticeAsk(method, args, decider) {
      if (!this.askTimerOn(this.game)) return false;
      const t = ASK_NOTICE_CALLS[method];
      if (!t) return false;
      const list = args || [];
      const player = decider || list[t.at];
      const label = this.askLabel(t.mode, player, t.info ? t.info(list) : null);
      if (!label) return false;
      this.paintAskOwner(player, true, {
        label: label, secs: this.askSecondsFor(t.mode)
      });
      return true;
    }

    /**
     * ★「正在读秒」标记：读条者**不是**当前回合角色时点红框（与绿色 .acting
     *   相对，柔和红），并在其角色框下方显示「出牌·7s」这类倒计时胶囊
     *   （顶掉原来的「N 号位」）。传 null 全部清除。
     *   onAskOwner 是联机钩子：主机把它转成一条座位帧发给所有客机。
     */
    paintAskOwner(player, force, meta) {
      const who = player || null;
      const changed = (this._askOwner || null) !== who;
      this._askOwner = who;
      this.syncAskOwnerClass();
      const m = meta || null;
      if (who && m && m.label) {
        // ★ 自己的读秒已经在引导文字后面的徽标里，角色框下方不再重复一遍
        const local = this.game && this.game.human;
        if (who !== local) this.showSeatTimer(who, m.label, m.secs);
        else this.clearSeatTimer();
      } else if (!who) {
        this.clearSeatTimer();
      }
      // force：同一名玩家连着被问两件事时，客机可能已经自己收过红框 / 胶囊，
      // 这里再发一次座位帧把它点回来（每问只发一条，不是每秒）。
      if ((changed || force) && typeof this.onAskOwner === 'function') {
        try {
          this.onAskOwner(who
            ? { seat: who.seat, label: m && m.label, secs: m && m.secs } : null);
        } catch (e) {}
      }
    }

    /**
     * ★「即将被结算锦囊效果」的角色红框（与读秒红框共用 .answering 样式）：
     *   在某名角色被结算一张锦囊牌效果时（与询问【无懈可击】同一个时机）点亮，
     *   轮到下一名目标时切换，结算完 / 中止时传 null 收起。
     *   · 与 _askOwner 各自独立：联机正在问无懈读秒时两者可以同时成立；
     *   · 当前回合角色除外（沿用其绿色 .acting 描边，见 syncAskOwnerClass）；
     *   · 是表现层方法：联机房主经 FX 广播到客机，两端同时亮同一名角色。
     */
    paintSettleTarget(player) {
      this._settleTarget = player || null;
      this.syncAskOwnerClass();
    }

    /** 把 .answering（红框）对齐到 _askOwner / _settleTarget；.acting 仍归 render 管 */
    syncAskOwnerClass() {
      if (typeof document === 'undefined' ||
          typeof document.getElementById !== 'function') return;
      const g = this.game;
      const who = this._askOwner;
      const settle = this._settleTarget;
      ((g && g.players) || []).forEach((p) => {
        const el = this.heroEl(p);
        if (el && el.classList) {
          const on = (!!who && p === who) || (!!settle && p === settle);
          el.classList.toggle('answering', on && (!g || g.actor !== p));
        }
      });
      // ★ 胶囊还在走时，保证它那格号位仍是隐藏的（角色框万一被重建也兜住）
      const st = this._seatTimer;
      if (st) {
        const h = this.heroEl(st.player);
        if (h && h.classList) h.classList.add('timing');
      }
    }

    /* ---------- 角色框下方的读秒胶囊（替代「N 号位」） ---------- */

    /** 取（必要时创建）该角色框下方的读秒元素 */
    heroTimerEl(player) {
      const hero = this.heroEl(player);
      if (!hero) return null;
      if (typeof document === 'undefined' ||
          typeof document.createElement !== 'function') return null;
      let el = (typeof hero.querySelector === 'function')
        ? hero.querySelector('.hero-timer') : null;
      if (!el) {
        el = document.createElement('div');
        el.className = 'hero-timer';
        if (typeof hero.appendChild === 'function') hero.appendChild(el);
      }
      return el;
    }

    /**
     * ★ 其他角色框下方的读秒：倒计时胶囊替换「N 号位」。
     *   秒数以本客户端的本地时钟走（与读条者同起同止，误差只在一个网络往返内）。
     */
    showSeatTimer(player, label, seconds) {
      if (!player || !label) { this.clearSeatTimer(player); return; }
      const secs = Math.max(1, Math.round(Number(seconds) || 8));
      this.clearSeatTimer();
      const hero = this.heroEl(player);
      if (hero && hero.classList) hero.classList.add('timing');
      const t = { player: player, label: String(label), left: secs, total: secs, timer: null };
      this._seatTimer = t;
      this.paintSeatTimer();
      t.timer = setInterval(() => {
        if (this._seatTimer !== t) return;
        t.left -= 1;
        if (t.left <= 0) { this.clearSeatTimer(); return; }
        this.paintSeatTimer();
      }, 1000);
    }

    paintSeatTimer() {
      const t = this._seatTimer;
      if (!t) return;
      const el = this.heroTimerEl(t.player);
      if (!el) return;
      el.textContent = t.label + '·' + t.left + 's';
      if (el.classList) el.classList.toggle('urgent', t.left <= 3);
    }

    clearSeatTimer(player) {
      const t = this._seatTimer;
      const who = player || (t && t.player) || null;
      if (t && t.timer) clearInterval(t.timer);
      if (this._seatTimer === t) this._seatTimer = null;
      if (!who) return;
      const hero = this.heroEl(who);
      if (hero && hero.classList) hero.classList.remove('timing');
      if (typeof document === 'undefined' ||
          typeof document.getElementById !== 'function') return;
      const el = (hero && typeof hero.querySelector === 'function')
        ? hero.querySelector('.hero-timer') : null;
      if (el) {
        el.textContent = '';
        if (el.classList) el.classList.remove('urgent');
      }
    }

    /**
     * ★ 让读秒状态与当前 pending 对齐，由 refreshActions() 每次进入时调用。
     *   · pending 变了 →（重）开计时；同一问内刷新按钮不会重置秒数；
     *   · pending 清空 → 停表。
     *   出牌阶段的「用牌后重置」天然成立：用一张牌 → finish → 主循环再次
     *   waitPlay 建一个新的 pending。
     */
    _syncAskTimer() {
      const pd = this.pending;
      const t = this._askTimer;
      if (!pd) { this.clearAskTimer(); return; }
      if (t && t.pending === pd) return;
      this.clearAskTimer();
      if (!this.askTimerOn(pd.game)) return;
      const secs = this.askSecondsFor(pd.mode);
      if (!secs) return;
      this.startAskTimer(pd, secs);
    }

    startAskTimer(pd, seconds) {
      const t = { pending: pd, left: seconds, total: seconds, active: true, timer: null };
      this._askTimer = t;
      this._paintHint();
      t.timer = setInterval(() => {
        if (!t.active) return;
        t.left -= 1;
        if (t.left <= 0) {
          this.clearAskTimer();
          this.onAskTimeout(pd);
          return;
        }
        this._paintHint();
      }, 1000);
    }

    clearAskTimer() {
      const t = this._askTimer;
      if (!t) return;
      this._askTimer = null;
      t.active = false;
      if (t.timer) clearInterval(t.timer);
      this._paintHint();
    }

    /**
     * ★ 弃牌超时：按 AI 的价值排序挑出要弃的牌 id（绝不返回空 —— 空数组
     *   会被规则层当成「未弃置手牌」直接跳过弃牌阶段）。
     *   联机客机的视图局是 `Object.create(Game.prototype)` 造的空壳，没有
     *   `game.ai`（以前这里恒拿不到 → 客机超时等于不弃牌）；就地补一个
     *   AI 实例即可，`pickDiscards` 只读玩家的手牌 / 装备，视图数据足够。
     */
    autoDiscardIds(game, player, need) {
      const g = game;
      const n = Math.max(1, need || 1);
      if (!g || !player || !(player.hand || []).length) return [];
      let ai = g.ai;
      if (!ai && typeof SGS.AI === 'function') {
        try { ai = new SGS.AI(g); g.ai = ai; } catch (e) { ai = null; }
      }
      let ids = [];
      try {
        ids = (ai && typeof ai.pickDiscards === 'function')
          ? (ai.pickDiscards(player, n) || []) : [];
      } catch (e) { ids = []; }
      if (!ids.length) {
        // 最后兜底：手里前 n 张（至少保证「弃了牌」而不是空过）
        ids = player.hand.slice(0, n).map((c) => c && c.id).filter((x) => x != null);
      }
      return ids;
    }

    /**
     * ★ 超时兜底：询问类「放弃」，目标类「随机选」，出牌阶段「直接结束」。
     *   全部走 finish()，因此客机（_netView）也会照常把动作上送权威端。
     */
    onAskTimeout(pd) {
      if (!pd || this.pending !== pd) return;   // 期间已被正常作答
      const g = pd.game;
      const pickOne = (arr) => (arr && arr.length)
        ? arr[Math.floor(Math.random() * arr.length)] : null;
      switch (pd.mode) {
        case 'play':
          this.finish({ type: 'end' });
          return;
        case 'target': {
          const t = pickOne(pd.targets);
          this.finish(t || null);
          return;
        }
        case 'chainTargets': {
          // ★ 超时兜底：按「当前这一步的候选」一步步随机点（借刀杀人第二人
          //   必须在第一人的【杀】范围内，不能瞎选），够 min 个就交付。
          const need = Math.max(pd.min || 1,
            Math.min(pd.max || 2, (pd.targets || []).length));
          const picks = [];
          let guard = 0;
          while (picks.length < need && guard++ < 12) {
            const pool = this.chainCandidates(Object.assign({}, pd, { picked: picks }))
              .filter((p) => picks.indexOf(p) < 0);
            if (!pool.length) break;
            picks.push(pool[Math.floor(Math.random() * pool.length)]);
          }
          this.finish(picks.length >= (pd.min || 1) ? picks : null);
          return;
        }
        case 'wugu': {
          // 五谷必须拿一张：随机挑还没被拿走的
          const s = this.wuguSession;
          const avail = s ? s.cards.filter((c) => !s.taken[String(c.id)]) : [];
          const c = pickOne(avail);
          this.finish(c ? c.id : null);
          return;
        }
        case 'peek': {
          // 火计看手牌：随机展示一张
          const c = pickOne(pd.cards);
          this.finish(c ? c.id : null);
          return;
        }
        case 'reveal':
          this.finish([]);        // 亮牌可以一张都不拿
          return;
        case 'discard': {
          // 弃牌阶段超时：按 AI 的价值排序自动弃（客机视图局同样适用）
          this.finish(this.autoDiscardIds(g, pd.player, pd.need));
          return;
        }
        case 'optional':
          this.finish(false);
          return;
        default:
          this.finish(null);
      }
    }

    hpHTML(p) {
      const hp = Math.max(0, Math.min(p.hp, p.maxHp));
      const max = Math.max(1, p.maxHp || 1);
      // ★ 体力圆点颜色按「当前体力 / 上限」比例三档：
      //     > 2/3 绿 | 1/3 < r <= 2/3 橙 | <= 1/3 红
      //   用整数乘法比较（hp*3 与 max*2 / max），避开 2/3、1/3 的浮点误差。
      const tone = (hp * 3 > max * 2) ? 'green'
        : (hp * 3 > max ? 'orange' : 'red');
      // ★ 角色框内不再显示「当前体力 / 体力上限」文字（2026-12-30）；
      //   有护甲（armor > 0，上限 SGS.ARMOR_MAX = 5）时，在体力圆点**上方**
      //   绘制一枚护甲盾牌（只画一个），内部写当前护甲值。
      const armorCap = (typeof SGS.ARMOR_MAX === 'number') ? SGS.ARMOR_MAX : 5;
      const armor = Math.max(0, Math.min(armorCap, p.armor || 0));
      let s = '';
      if (armor > 0) {
        s += '<span class="armor-badge" title="护甲 ' + armor + '/' + armorCap + '">' +
          '<span class="armor-num">' + armor + '</span></span>';
      }
      // .hero-hp 为 flex-direction:column，i=0 在最上方（护甲徽章之下）。
      // 底部 hp 个点亮 → 掉血时最上方的点先熄灭，扣除方向自上而下。
      const firstOn = p.maxHp - hp;
      for (let i = 0; i < p.maxHp; i++) {
        s += '<i class="pip ' + (i >= firstOn ? 'on ' + tone : 'off') + '"></i>';
      }
      return s;
    }

    cardHTML(c, opts) {
      opts = opts || {};
      // ★ 兜底：任何「牌背」占位对象都走 cardBackHTML()（优先 back.webp 贴图），
      //   绝不落到「按 type 找卡面贴图」的分支 —— 那样会画出一张无图、
      //   只有 CSS 底纹和「牌背」两个字的空卡。飞牌 / 展示区 / 面板共用。
      if (c && c.type === 'back') return this.cardBackHTML();
      // 只有预探测成功的图片才输出 <img>；素材缺失 / 加载错误时
      // 完全不插入图片节点，CSS 绘制的卡面（牌名、点数、花色）照常显示。
      const artUrl = this.art.cards[c.type];
      // ★ 丈八蛇矛「一红一黑」转化出的无色杀用中性色，避免被误画成黑杀；
      //   其余没有 color 字段的牌保持原来的黑色（向后兼容）。
      const colorCls = c.color === 'red' ? 'red'
        : (c.color === 'black' ? 'black' : (c.zhangba ? 'colorless' : 'black'));
      // ★ opts.badge：手牌区牌面角标（【荀攸·百出】「新组合」提示）
      const badge = opts.badge ? String(opts.badge) : '';
      const cls = [
        'card',
        colorCls,
        SGS.Cards.isTrick(c.type) ? 'trick' : '',  // 锦囊牌仅四字牌名用小字号，卡面与基本牌同色
        SGS.Cards.isEquip(c.type) ? 'equip' : '', // 装备牌同色同底，长牌名同样用小字号
        opts.selected ? 'sel' : '',
        opts.justPicked ? 'picked' : '',  // 所有选牌模式共用的「刚选中」上浮动画
        opts.opt ? 'hand-opt' : '',       // 手牌区选项牌（真手牌隐藏时的牌面选择）
        opts.enter ? 'hand-in' : '',      // 手牌区内容切换入场过渡
        opts.dim ? 'dim' : '',
        badge ? 'has-badge' : '',
        artUrl ? 'has-art' : ''
      ].filter(Boolean).join(' ');
      return (
        '<div class="' + cls + '"' + (c.id && !opts.noId ? ' data-id="' + c.id + '"' : '') +
        (badge ? ' data-badge="' + escText(badge) + '"' : '') + '>' +
        (artUrl ? '<img class="card-art" src="' + artUrl + '" alt="">' : '') +
        (opts.noCorner ? '' :
          '<span class="corner"><span>' + (c.rank || '') + '</span><span>' + (c.suit || '') + '</span></span>') +
        '<span class="cname">' + c.name + '</span>' +
        // ★ 转化牌（【国色】♦ 当【乐不思蜀】）：牌面照旧是原牌，牌面下方补一行
        //   「当【乐不思蜀】」——判定区图标、过河拆桥 / 顺手牵羊的选牌面板、
        //   角色信息浮层共用 cardHTML，一处加上到处都对。
        (c.asType
          ? '<span class="card-as">当【' +
            (c.asName || SGS.Cards.nameOf(c.asType) || '') + '】</span>'
          : '') +
        '</div>'
      );
    }

    /**
     * 背面朝上的卡牌（AI 摸牌 / AI 获得暗手牌 / 目标牌区面板的手牌格用）。
     * ★ 玩家自己摸牌与玩家顺手牵羊获得牌已改为「正面插入手牌区」，不再走这里。
     * 优先 assets/cards/back.webp；探测失败 / DOM 加载失败时回退到 CSS 绘制的牌背
     * （与「目标牌区面板」里那套金色牌背视觉一致）。
     */
    cardBackHTML() {
      const back = this.art.back;
      const cls = 'card card-back' + (back ? ' has-art' : '');
      return '<div class="' + cls + '">' +
        (back ? '<img class="card-art" src="' + back + '" alt="">' : '<span class="back-emblem">✦</span>') +
        '</div>';
    }

    /**
     * 「接在手牌区最右边那张牌右边」的落点 x（第一张新牌的 left）。
     *
     * 摸牌动画与顺手牵羊共用本方法，保证两种来源的新牌都落在同一个位置：
     * 取 #me-hand 里最后一张真实手牌的右边缘，再加一个手牌间距。
     * 动画期间新牌还没进 hand / 还没 render，所以量到的正是「旧手牌末尾」。
     * 没有手牌或无法量取时回退到手牌区居中；间距优先读 .hand 的 column-gap。
     */
    handAppendX(cardW, handRect) {
      let lastRight = null;
      const rectOf = (el) => el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect() : null;
      try {
        if (typeof document.querySelectorAll === 'function') {
          const list = document.querySelectorAll('#me-hand .card');
          if (list && list.length) {
            const r = rectOf(list[list.length - 1]);
            if (r && r.width) lastRight = r.left + r.width;
          }
        }
        // 兜底：某些环境只实现了 querySelector
        if (lastRight === null && typeof document.querySelector === 'function') {
          const one = document.querySelector('#me-hand .card:last-child') ||
                      document.querySelector('#me-hand .card');
          const r = rectOf(one);
          if (r && r.width) lastRight = r.left + r.width;
        }
      } catch (e) { /* 无 DOM 环境 → 走回退 */ }

      if (lastRight === null) {
        return handRect.left + (handRect.width - cardW) / 2;  // 暂无手牌 → 居中
      }
      let gap = 6;
      try {
        if (typeof getComputedStyle === 'function') {
          const cs = getComputedStyle($('me-hand'));
          const g = parseFloat(cs && (cs.columnGap || cs.gap));
          if (g > 0) gap = g;
        }
      } catch (e) { /* 用默认间距 */ }
      // ★ 手牌处于叠放时，新牌落点要按实际「相邻两张的左边缘间距」
      //   接在末尾，否则会飞到手牌区外再瞬间跳回。
      try {
        const handEl = $('me-hand');
        if (handEl && handEl.classList.contains('stacked') &&
            typeof document.querySelectorAll === 'function') {
          const list = document.querySelectorAll('#me-hand .card');
          if (list && list.length >= 2) {
            const prev = rectOf(list[list.length - 2]);
            const last = rectOf(list[list.length - 1]);
            if (prev && last && last.left > prev.left) return lastRight + (last.left - prev.left);
          }
        }
      } catch (e) { /* 回退到普通间距 */ }
      return lastRight + gap;
    }

    /**
     * ★ 量取「一张标准手牌的屏幕尺寸」（飞牌起点尺寸用）。
     *   优先量 #me-hand 里真实的牌；玩家此刻没有手牌（手牌区为空 / 已阵亡）
     *   时**不能**退回按 #me-hand 的高度推导 —— 空手牌容器只剩 padding，
     *   会算出 48×34 的迷你牌，表现就是 AI 弃牌 / 装装备时飞牌「莫名缩小」。
     *   改为在 #me-hand 里临时插一张隐藏探针 .card 量取 CSS 真实尺寸，
     *   与 layoutHand() 的探针同一套做法。
     * @returns {{width:number,height:number}|null}
     */
    measureHandCard() {
      const R = (el) => el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect() : null;
      let sample = null;
      try {
        if (typeof document.querySelector === 'function') {
          sample = R(document.querySelector('#me-hand .card'));
        }
      } catch (e) { sample = null; }
      if (sample && sample.width > 10) {
        return { width: sample.width, height: sample.height };
      }
      const handEl = $('me-hand');
      if (handEl && typeof document.createElement === 'function' &&
          typeof handEl.appendChild === 'function') {
        let probe = null;
        try {
          probe = document.createElement('div');
          probe.className = 'card';
          probe.style.cssText =
            'position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;flex:none;';
          handEl.appendChild(probe);
          const pr = R(probe);
          if (pr && pr.width > 10) return { width: pr.width, height: pr.height };
        } catch (e) { /* 无布局环境 / 桩 DOM：走调用方兜底 */ } finally {
          try {
            if (probe) {
              if (typeof probe.remove === 'function') probe.remove();
              else if (probe.parentNode &&
                       typeof probe.parentNode.removeChild === 'function') {
                probe.parentNode.removeChild(probe);
              }
            }
          } catch (e) { /* 忽略 */ }
        }
      }
      return null;
    }

    /**
     * ★ 手牌「按屏幕自适应」叠放：
     *   不再用「超过 8 张」这种写死阈值，而是实测手牌区可用宽度与卡牌自然
     *   宽度 —— 只要这一手牌横排放不下（总宽 > 可用宽度），就进入叠放：
     *   卡牌保持原始尺寸、用负 margin 相互遮盖，整叠始终落在手牌区内。
     *   屏幕宽 / 缩放 / 手机端放大手牌（--hand-card-scale）都会自动重算，
     *   窄屏 4 张就会叠、宽屏 12 张也可能不叠。
     */
    layoutHand(count) {
      const handEl = $('me-hand');
      if (!handEl) return;
      // 重算间距前先清掉悬停时的「推开」位移（旧位移是按旧间距算的），
      // 记下当前悬停的牌，重排完按新间距重新推开（否则要挪一下鼠标才恢复）
      const hovered = this._handHoverEl;
      this.clearHandPush();
      handEl.style.setProperty('--hand-overlap', '0px');
      const refocus = () => {
        if (hovered && hovered.isConnected) this.pushHandNeighbors(hovered);
        else this._handHoverEl = null;
      };
      if (!count || count < 2 || typeof document.createElement !== 'function') {
        // 0 / 1 张：不管屏幕多窄都不可能叠
        handEl.classList.remove('stacked');
        this.syncHandZIndex(count);
        this._handHoverEl = null;
        return;
      }

      // 用隐藏探针量取卡牌「未收缩」时的自然宽度（不受 flex 压缩影响）
      // ★ 极简 DOM 桩（部分自测）没有 getBoundingClientRect / remove：
      //   量不到宽度时按「不叠放」处理，规则与测试都不受影响。
      let cardW = 0;
      try {
        const probe = document.createElement('div');
        probe.className = 'card';
        probe.style.cssText =
          'position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;flex:none;';
        handEl.appendChild(probe);
        if (typeof probe.getBoundingClientRect === 'function') {
          cardW = probe.getBoundingClientRect().width || 0;
        }
        if (typeof probe.remove === 'function') probe.remove();
        else if (probe.parentNode && typeof probe.parentNode.removeChild === 'function') {
          probe.parentNode.removeChild(probe);
        }
      } catch (e) { cardW = 0; }
      let gap = 0;
      try {
        if (typeof getComputedStyle === 'function') {
          gap = parseFloat(getComputedStyle(handEl).columnGap) || 0;
        }
      } catch (e) { /* 无样式环境按 0 处理 */ }
      const avail = handEl.clientWidth || 0;
      if (!cardW || !avail) {
        // 量不到尺寸（无样式环境 / 尚未布局）：保持原生 flex 排布
        handEl.classList.remove('stacked');
        this.syncHandZIndex(count);
        refocus();
        return;
      }

      // ★ 是否叠放 = 「横排放不下」，而不是「张数超过某个数字」。
      //   留 1px 容差，避免浮点误差把刚好放得下的一手牌判成叠放。
      const need = count * cardW + (count - 1) * gap;
      const stacked = need > avail + 1;
      handEl.classList.toggle('stacked', stacked);
      // 层级：叠放时按 DOM 顺序递增（后一张盖住前一张），未叠放时清空内联值。
      this.syncHandZIndex(count);
      if (!stacked) {
        refocus();
        return;
      }

      const step = (avail - cardW) / (count - 1);
      const overlap = Math.min(0, Math.floor(step - cardW - gap));
      handEl.style.setProperty('--hand-overlap', overlap + 'px');
      refocus();
    }

    /**
     * ★ 手牌叠放层级：按 DOM 顺序写 inline z-index（1..n），后一张压在前一张上，
     *   与「负 margin 向左叠」的视觉方向一致。
     *   ★ 选中 / 刚选中**不再提权**（旧版 +1000 放最上层）：保持原图层，
     *   只保留 CSS 里那套「上浮 + 金框」的视觉效果 —— 否则选中的牌会盖住
     *   右边的邻居，破坏叠放的阅读顺序。悬停时靠 ui.pushHandNeighbors()
     *   把邻居推开即可完整露出。
     */
    syncHandZIndex(count) {
      const handEl = $('me-hand');
      if (!handEl) return;
      // 层级只看「此刻是否处于叠放」，与张数无关（自适应屏幕后阈值会变）
      const stacked = !!(handEl.classList && handEl.classList.contains('stacked'));
      let nodes = [];
      try {
        if (typeof document.querySelectorAll === 'function') {
          nodes = Array.prototype.slice.call(
            document.querySelectorAll('#me-hand .card'));
        }
      } catch (e) { nodes = []; }
      if (!nodes.length && handEl.children) nodes = Array.prototype.slice.call(handEl.children);
      nodes.forEach((el, i) => {
        if (!el || !el.style) return;
        el.style.zIndex = stacked ? String(i + 1) : '';
      });
    }

    /* ---------------- 叠放手牌：悬停把邻居推开 ---------------- */

    /** 当前悬停的手牌（用于 pointerout 判断要不要清掉位移） */
    hoverCardOf(e) {
      const t = e && e.target;
      return (t && typeof t.closest === 'function')
        ? t.closest('#me-hand .card') : null;
    }

    /**
     * ★ 悬停一张叠放着的手牌：把**左右两侧**的牌向外推开同样的距离，
     *   让这张牌完整露出。
     *   · 推开量 = 两张牌之间的负重叠（-overlap）—— 正好够它右边那张
     *     的左边缘退到本牌右边缘之外；
     *   · 不碰层级：本牌仍是原来的 z-index（需求：不要提到最上层）。
     *   非叠放（横排放得下，overlap ≥ 0）时什么都不做。
     */
    pushHandNeighbors(targetEl) {
      const handEl = $('me-hand');
      if (!handEl || !handEl.classList || !handEl.classList.contains('stacked')) return;
      // ★ 不可选的牌（.dim）也要推开 —— 不是自己的回合时手牌全是暗的，
      //   但玩家仍然需要看清它们（CSS 里对 .dim 只去掉高亮，不去掉位移）。
      if (!targetEl || !targetEl.classList) return;
      let nodes = [];
      try {
        nodes = Array.prototype.slice.call(
          document.querySelectorAll('#me-hand .card'));
      } catch (e) { return; }
      const idx = nodes.indexOf(targetEl);
      if (idx < 0 || nodes.length < 2) return;
      let overlap = 0;
      try {
        if (typeof getComputedStyle === 'function') {
          overlap = parseFloat(
            getComputedStyle(handEl).getPropertyValue('--hand-overlap')) || 0;
        }
      } catch (e) { overlap = 0; }
      const push = overlap < 0 ? Math.round(-overlap) : 0;
      if (!push) return;
      nodes.forEach((el, i) => {
        if (!el || !el.style || !el.style.setProperty) return;
        let dx = 0;
        if (i < idx) dx = -push;
        else if (i > idx) dx = push;
        el.style.setProperty('--push-x', dx + 'px');
      });
    }

    /** 清掉所有手牌上的「推开」位移 */
    clearHandPush() {
      let nodes = [];
      try {
        if (typeof document.querySelectorAll === 'function') {
          nodes = Array.prototype.slice.call(
            document.querySelectorAll('#me-hand .card'));
        }
      } catch (e) { return; }
      nodes.forEach((el) => {
        if (el && el.style && el.style.removeProperty) {
          el.style.removeProperty('--push-x');
        }
      });
    }

    onHandHover(e) {
      const el = this.hoverCardOf(e);
      if (!el || el === this._handHoverEl) return;
      this._handHoverEl = el;
      this.pushHandNeighbors(el);
    }

    onHandHoverOut(e) {
      const el = this.hoverCardOf(e);
      if (el !== this._handHoverEl) return;
      // 移到另一张手牌上 → 交给 pointerover 处理（不要闪一下再推开）
      const to = e && e.relatedTarget;
      const next = (to && typeof to.closest === 'function')
        ? to.closest('#me-hand .card') : null;
      if (next) return;
      this._handHoverEl = null;
      this.clearHandPush();
    }

    /* ---------------- 手牌拖动排序 ---------------- */

    /**
     * ★ 此刻能不能拖动调整手牌顺序。
     *   只有「成为需展示牌的目标」期间禁止：这时你的某张手牌正被指认 /
     *   展示（【火攻】查看手牌、【称象】亮牌多选面板），手牌顺序一变，
     *   被指认的那张就会错位，所以整段流程内锁定顺序。
     *   其余场合（自己的出牌阶段、别人回合等待中）都允许整理手牌。
     */
    handDragAllowed() {
      const pd = this.pending;
      if (!pd) return true;
      // 手牌区显示的是技能选项牌（不是真手牌）时不允许拖动排序
      if (pd.mode === 'choice' && pd.asCards) return false;
      return !(pd.mode === 'peek' || pd.mode === 'reveal');
    }

    /** pointerdown：记录起点，等 pointermove 越过阈值才真正进入拖动 */
    onHandPointerDown(e) {
      if (!e || (e.button != null && e.button !== 0)) return;
      if (!this.handDragAllowed()) return;
      const t = e.target;
      const el = (t && typeof t.closest === 'function')
        ? t.closest('#me-hand .card') : null;
      if (!el || !el.dataset || !el.dataset.id) return;
      const handEl = $('me-hand');
      if (!handEl || typeof handEl.querySelectorAll !== 'function') return;
      const nodes = Array.prototype.slice.call(handEl.querySelectorAll('.card'));
      if (nodes.length < 2) return;
      const rects = nodes.map((n) => (typeof n.getBoundingClientRect === 'function'
        ? n.getBoundingClientRect() : null));
      if (rects.some((r) => !r)) return;
      const index = nodes.indexOf(el);
      if (index < 0) return;
      this._handDrag = {
        el: el, handEl: handEl, nodes: nodes, rects: rects,
        index: index, toIndex: index, step: 0,
        startX: e.clientX, startY: e.clientY, active: false
      };
    }

    /** pointermove：横向位移超过阈值后开始拖动，实时让位 */
    onHandPointerMove(e) {
      const d = this._handDrag;
      if (!d || !e) return;
      const dx = (e.clientX || 0) - d.startX;
      const dy = (e.clientY || 0) - d.startY;
      if (!d.active) {
        // 阈值 + 方向判定：竖向 / 轻微抖动都当作点击，不抢走这次点击
        if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(dy)) return;
        d.active = true;
        if (d.el.classList) d.el.classList.add('dragging');
        if (d.el.style) d.el.style.zIndex = '1200';
        // 拖动期间不要保留悬停推开（否则指针附近的牌会跟着乱动）
        this.clearHandPush();
        this._handHoverEl = null;
        d.step = this.handDragStep(d);
      }
      if (e.cancelable && typeof e.preventDefault === 'function') e.preventDefault();
      const step = d.step || 1;
      const to = d.index + Math.round(dx / step);
      d.toIndex = Math.max(0, Math.min(d.nodes.length - 1, to));
      if (d.el.style) d.el.style.transform = 'translateX(' + dx + 'px)';
      // 让位：被跨过的牌向反方向平移一格，拖动中的牌跟着指针走
      const shift = (i) => {
        if (i === d.index) return 0;
        if (d.index < d.toIndex && i > d.index && i <= d.toIndex) return -step;
        if (d.index > d.toIndex && i >= d.toIndex && i < d.index) return step;
        return 0;
      };
      d.nodes.forEach((n, i) => {
        if (!n || !n.style || i === d.index) return;
        const s = shift(i);
        n.style.transform = s ? 'translateX(' + s + 'px)' : '';
      });
    }

    /** 相邻两张牌的左边缘间距（每次拖动一格的位移） */
    handDragStep(d) {
      if (!d || !d.rects) return 0;
      for (let i = 1; i < d.rects.length; i++) {
        const diff = d.rects[i].left - d.rects[i - 1].left;
        if (diff > 0) return diff;
      }
      return (d.rects[0].width || 60) + 6;
    }

    /** pointerup：落点提交（改 player.hand 顺序 → 重绘；联机时同步给权威端） */
    onHandPointerUp() {
      const d = this._handDrag;
      if (!d) return;
      this._handDrag = null;
      if (!d.active) return;            // 没真正拖动 → 交给 click 处理
      // 让紧随其后的一次 click 不生效：拖动排序不应该顺带选中 / 打出这张牌
      this._dragSuppressUntil = Date.now() + 350;
      if (d.el.classList) d.el.classList.remove('dragging');
      if (d.el.style) { d.el.style.transform = ''; d.el.style.zIndex = ''; }
      d.nodes.forEach((n) => {
        if (n && n !== d.el && n.style) n.style.transform = '';
      });
      if (d.toIndex === d.index) return;
      const ids = d.nodes.map((n) => (n && n.dataset ? n.dataset.id : null));
      if (ids.some((id) => !id)) return;
      const ordered = ids.slice();
      ordered.splice(d.toIndex, 0, ordered.splice(d.index, 1)[0]);
      const me = this.game && this.game.human;
      if (!me) return;
      this.reorderHand(me, ordered);
      if (this.game) this.render(this.game);
    }

    /**
     * 按 id 顺序重排某角色的手牌，并在联机客机侧把顺序上送权威端
     * （客机的手牌数组每次快照都会被重建，不上送的话下次快照就跳回原样）。
     * @returns {boolean} 顺序是否真的变了
     */
    reorderHand(player, orderedIds) {
      if (!player || !Array.isArray(orderedIds)) return false;
      const changed = (typeof SGS.reorderHandByIds === 'function')
        ? SGS.reorderHandByIds(player, orderedIds) : false;
      if (!changed) return false;
      const s = this.netSession;
      if (s && s.role === 'guest' && typeof s.send === 'function') {
        try { s.send({ t: 'handOrder', seat: s.mySeat, ids: orderedIds }); } catch (e) {}
      }
      return true;
    }

    /* ---------------- 手牌自动 FLIP（render 内置） ---------------- */

    /**
     * ★「离手」预测整理：出牌 / 弃牌 / 使用装备时，手牌区【立刻】按
     *   「这张牌已经离开」重排，让手牌合拢与飞牌同一帧开始。
     *
     * 关键点（这里踩过坑，改动前务必读完）：
     *   · 真牌必须【真的从 DOM 里摘掉】，不能只 visibility:hidden。
     *     隐藏只影响绘制、仍占布局位：量出来的「移除后」坐标其实用不上，
     *     等 FLIP 的 transform 回到 0，留下来那些牌又会被 flex 排回原位 ——
     *     表现就是「手牌先挤过去、飞牌快落地时又散开、落地再挤一次」。
     *   · 摘掉后调用 layoutHand()，让 #me-hand 真正按「少一张」布局，
     *     再用 FLIP 把留下来的牌从旧位置平滑过渡到新位置。
     *   · 摘掉的牌 id 记进 this._departing，render / syncHandDOM 会把它当作
     *     「已经不在手里」，直到权威手牌数据里真的没有它（见 visibleHand）。
     *     否则快照 / ask 触发的重绘会把这半秒内还在状态里的牌重新塞回手牌区，
     *     就是「牌已经飞走、原位又闪一下原牌」。
     *
     * @returns {boolean} true = 已从手牌区摘掉并开始合拢动画
     */
    predictHandDeparture(cardEl) {
      const handEl = $('me-hand');
      if (!handEl || !cardEl || typeof document.querySelectorAll !== 'function') return false;
      const list = () => {
        try { return Array.prototype.slice.call(
          document.querySelectorAll('#me-hand .card')); } catch (e) { return []; }
      };
      const all = list();
      if (all.indexOf(cardEl) < 0) return false;
      // ★ 悬停时的「推开」位移不用在这里清：下面 layoutHand() 会清掉它，
      //   而 before 记录的是「推开后」的位置，FLIP 正好从那个位置平滑落回来。
      const idOf = (el) => el && el.dataset && el.dataset.id != null
        ? String(el.dataset.id) : '';
      // ① FIRST：先记下留下来的每张牌当前位置（不含正在离场的那张）
      const before = {};
      all.forEach((el) => {
        if (el === cardEl) return;
        const id = idOf(el);
        const r = el && typeof el.getBoundingClientRect === 'function'
          ? el.getBoundingClientRect() : null;
        if (id && r && r.width) before[id] = { left: r.left, top: r.top };
      });
      // ② 真离手：摘节点（摘成功才登记 id）+ 重排
      if (cardEl.parentNode && cardEl.parentNode.removeChild) {
        cardEl.parentNode.removeChild(cardEl);
      } else if (typeof handEl.removeChild === 'function') {
        handEl.removeChild(cardEl);
      } else {
        return false;
      }
      const goneId = idOf(cardEl);
      if (goneId) this._departing[goneId] = Date.now();
      this.layoutHand(all.length - 1);
      // ③ LAST + INVERT：留下来的牌先拉回旧位置，下一帧过渡到新位置
      const movers = [];
      list().forEach((el) => {
        const id = idOf(el);
        const b = id && before[id];
        if (!b) return;
        const r = el && typeof el.getBoundingClientRect === 'function'
          ? el.getBoundingClientRect() : null;
        if (!r || !r.width) return;
        const dx = b.left - r.left, dy = b.top - r.top;
        if (Math.abs(dx) < .5 && Math.abs(dy) < .5) return;
        el.style.transition = 'none';
        el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
        if (el.classList) el.classList.add('flip-move');
        movers.push(el);
      });
      if (movers.length) {
        const play = () => movers.forEach((el) => {
          el.style.transition = 'transform .42s cubic-bezier(.22,.61,.36,1)';
          el.style.transform = 'translate(0,0)';
        });
        this.waitTwoFrames(play);
        this._predictMovers = (this._predictMovers || []).concat(movers);
      }
      return true;
    }

    /**
     * 手牌里「还在手上」的那些牌：把 _departing 里已经离场的牌滤掉。
     *
     * 何时清除 _departing：
     *   · 权威手牌数据已经不含这个 id → 离手完成（正常路径，下一次 render 就清）
     *   · 超过 1.6s 仍在手牌里    → 兜底（例如某次飞牌后被回滚），恢复显示
     * 这样「牌已飞走但状态还没更新」的窗口内，任何一次重绘都不会把它塞回来。
     */
    visibleHand(hand) {
      const map = this._departing || {};
      const arr = hand || [];
      const ids = {};
      arr.forEach((c) => { if (c && c.id != null) ids[String(c.id)] = true; });
      const now = Date.now();
      Object.keys(map).forEach((k) => {
        if (!ids[k]) delete map[k];
        else if (now - map[k] > 1600) delete map[k];
      });
      const keys = Object.keys(map);
      if (!keys.length) return arr;
      return arr.filter((c) => !(c && c.id != null && map[String(c.id)]));
    }

    /**
     * ★ 等两帧后再执行 fn（先让起点样式落地，再触发 transition）。
     *
     * 为什么要带定时器兜底：只等 requestAnimationFrame 时，**后台标签页 /
     * 无头浏览器 / 某些被节流的场景**里 rAF 可能长时间甚至永远不回调 ——
     * 那样 start() 不会执行：飞牌永远停在起点、真牌永远藏着，而这个 await
     * 也不会 resolve，整个摸牌流程（drawCards → 结算）就此卡死。
     * 兜底定时器保证「无论如何都会起飞」，与 rAF 谁先到就由谁触发一次。
     */
    waitTwoFrames(fn) {
      return new Promise((resolve) => {
        let done = false;
        const fire = () => {
          if (done) return;
          done = true;
          try { if (typeof fn === 'function') fn(); } finally { resolve(); }
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => requestAnimationFrame(fire));
        }
        if (typeof setTimeout === 'function') setTimeout(fire, 120);
        else if (typeof requestAnimationFrame !== 'function') fire();
      });
    }

    /**
     * ★ 把「正在飞入手牌」的牌按 id 重新打上 .fx-arriving（隐藏）。
     *
     * 为什么必须有这一层：
     *   flipInsertIntoHand 会把新牌的真节点隐藏，等克隆飞牌落地再露出。但
     *   【伤逝】这类「手牌离手后立刻补牌」的触发点在别人流程的中间（出牌 /
     *   翦灭弃牌 / 被拆），调用方随后还会再 render 一次 —— 那一次重建会把
     *   真牌节点换成新的（没有隐藏），于是飞牌期间落点位置就冒出一张真牌，
     *   而且落地清理恢复的是「旧节点」，新节点永远不恢复，重影就留在那里。
     *   改成类名 + 按 id 同步：任何一次重建都自动继承隐藏状态。
     *
     * 兜底：超过 2.2s 仍未落地（异常 / 动画被打断）就自动解除，避免真牌
     * 永久隐身 —— 宁可多一次短暂重影，也不能让玩家的牌看不见。
     */
    syncArrivingMask() {
      const map = this._arriving || {};
      const now = Date.now();
      Object.keys(map).forEach((k) => { if (now - map[k] > 2200) delete map[k]; });
      const handEl = $('me-hand');
      if (!handEl || typeof document.querySelectorAll !== 'function') return;
      let nodes = [];
      try {
        nodes = Array.prototype.slice.call(
          document.querySelectorAll('#me-hand .card'));
      } catch (e) { return; }
      nodes.forEach((el) => {
        if (!el || !el.classList) return;
        const id = el.dataset && el.dataset.id != null ? String(el.dataset.id) : '';
        if (id && map[id]) el.classList.add('fx-arriving');
        else el.classList.remove('fx-arriving');
      });
    }

    /** 手牌真正重排后清掉预测残留的 inline 样式 */
    clearPredictMovers() {
      const list = this._predictMovers || [];
      this._predictMovers = [];
      list.forEach((el) => {
        try {
          el.style.transition = '';
          el.style.transform = '';
          if (el.classList) el.classList.remove('flip-move');
        } catch (e) { /* 节点已移除 */ }
      });
    }

    /* ---------------- 手牌区内容切换过渡（真手牌 ↔ 选项牌） ---------------- */

    /** 切换前收集旧手牌 / 旧选项牌节点，做成离场残影（无 DOM 环境安全返回 null） */
    collectHandGhostCards(handEl) {
      if (!handEl || !handEl.children || typeof handEl.children.length !== 'number') {
        return null;
      }
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
        return null;
      }
      const out = [];
      try {
        Array.prototype.forEach.call(handEl.children, (node) => {
          if (!node || !node.classList || !node.classList.contains('card')) return;
          if (typeof node.cloneNode !== 'function' ||
              typeof node.getBoundingClientRect !== 'function') return;
          const r = node.getBoundingClientRect();
          if (!r || !r.width || !r.height) return;
          let clone = null;
          try { clone = node.cloneNode(true); } catch (e) { clone = null; }
          if (!clone) return;
          out.push({
            clone, rect: { left: r.left, top: r.top, width: r.width, height: r.height }
          });
        });
      } catch (e) { return null; }
      return out.length ? out : null;
    }

    /** 把旧手牌 / 旧选项牌残影放进固定层，淡出下滑后自动清理 */
    playHandGhostOut(list) {
      if (!list || !list.length || typeof document === 'undefined') return;
      const body = typeof document.body !== 'undefined' ? document.body : null;
      if (!body || typeof document.createElement !== 'function') return;
      let layer = null;
      try { layer = document.getElementById('hand-ghost-layer'); } catch (e) { layer = null; }
      if (!layer) {
        layer = document.createElement('div');
        layer.id = 'hand-ghost-layer';
        layer.className = 'hand-ghost-layer';
        if (body.appendChild) body.appendChild(layer);
      }
      const nodes = [];
      list.forEach((item) => {
        const clone = item && item.clone;
        const r = item && item.rect;
        if (!clone || !r) return;
        if (clone.classList) {
          ['hand-in', 'picked', 'sel', 'flip-move', 'dragging', 'fx-arriving']
            .forEach((c) => clone.classList.remove(c));
          clone.classList.add('hand-ghost-card');
        }
        if (clone.removeAttribute) clone.removeAttribute('data-id');
        if (clone.style) {
          clone.style.cssText =
            'position:fixed;left:' + r.left + 'px;top:' + r.top + 'px;' +
            'width:' + r.width + 'px;height:' + r.height + 'px;' +
            'min-width:0;margin:0;flex:none;pointer-events:none;';
        }
        if (layer.appendChild) layer.appendChild(clone);
        nodes.push(clone);
      });
      const cleanup = () => {
        nodes.forEach((n) => {
          try {
            if (n && n.parentNode && n.parentNode.removeChild) n.parentNode.removeChild(n);
          } catch (e) { /* 节点已移除 */ }
        });
      };
      if (typeof setTimeout === 'function') setTimeout(cleanup, 320);
      else cleanup();
    }

    /** 重开 / 清场时直接移除残影层 */
    clearHandGhostLayer() {
      if (typeof document === 'undefined' || typeof document.getElementById !== 'function') {
        return;
      }
      let layer = null;
      try { layer = document.getElementById('hand-ghost-layer'); } catch (e) { layer = null; }
      if (!layer) return;
      if (layer.parentNode && layer.parentNode.removeChild) {
        try { layer.parentNode.removeChild(layer); } catch (e) { /* 忽略 */ }
      }
    }

    /**
     * FIRST：在 #me-hand 被 innerHTML 重建之前，记录每张旧手牌的屏幕位置。
     * 按 data-id 索引，返回 null 表示无可量布局（无 DOM 环境 / 空手牌）。
     */
    captureHandRects() {
      const handEl = $('me-hand');
      if (!handEl || typeof document === 'undefined') return null;
      const map = {};
      try {
        let list = null;
        if (typeof document.querySelectorAll === 'function') {
          list = document.querySelectorAll('#me-hand .card');
        } else if (handEl.children) {
          list = Array.prototype.filter.call(handEl.children, (el) =>
            el.classList && el.classList.contains('card'));
        }
        if (!list) return null;
        Array.prototype.forEach.call(list, (el) => {
          const id = el.dataset && el.dataset.id;
          if (!id || typeof el.getBoundingClientRect !== 'function') return;
          const r = el.getBoundingClientRect();
          if (!r || !r.width) return;
          let top = r.top;
          // ★ 带 sel / picked 的牌正在上浮，getBoundingClientRect 拿到的是
          //   transform 后的坐标；若恰逢 card-pick 动画播放到中间帧，这个
          //   top 会飘，减选 / 取消时 FLIP 起点就不准，看起来像「跳一下」。
          //   这里换算成「稳定的上浮位置」= 逻辑位置 − --sel-lift：
          //     逻辑位置 = r.top − 当前 transform 的 translateY
          //   于是无论动画播到哪一帧，减选的牌都从同一个高度平滑落下。
          if (el.classList && (el.classList.contains('sel') ||
              el.classList.contains('picked')) &&
              typeof getComputedStyle === 'function') {
            try {
              const cs = getComputedStyle(el);
              const lift = parseFloat(cs.getPropertyValue('--sel-lift')) || 0;
              const parent = el.offsetParent;
              // offsetTop 是布局值，不受 transform / 动画影响；换算回视口坐标
              // 再减去稳定的上浮量，得到「牌选中时应该在的位置」。
              // 无布局环境（Node 自测桩）保持 r.top，旧行为不变。
              if (parent && typeof parent.getBoundingClientRect === 'function' &&
                  typeof el.offsetTop === 'number') {
                top = parent.getBoundingClientRect().top + el.offsetTop - lift;
              }
            } catch (e) { /* 无布局环境保持 r.top */ }
          }
          map[String(id)] = { left: r.left, top: top };
        });
      } catch (e) { return null; }
      return Object.keys(map).length ? map : null;
    }

    /**
     * LAST + INVERT + PLAY：render() 重建手牌后调用。
     * 对「仍留在手里、但位置变了」的旧牌，先用 inline transform 拉回旧位置，
     * 下一帧再过渡回 0 —— 出牌、弃牌、装备、被牵、被拆之后手牌平滑合拢，
     * 不再瞬间跳位。新出现的牌不参与（它们由各自的飞入动画负责）。
     * 纯视觉：发射后不 await，动画结束自动清理 inline 样式。
     */
    playHandFlip(before) {
      if (!before || typeof document === 'undefined' ||
          typeof document.querySelectorAll !== 'function') return;
      const gen = ++this._handFlipGen;
      const movers = [];
      try {
        const list = document.querySelectorAll('#me-hand .card');
        Array.prototype.forEach.call(list, (el) => {
          const id = el.dataset && el.dataset.id;
          const f = id && before[String(id)];
          if (!f || typeof el.getBoundingClientRect !== 'function') return;
          const r = el.getBoundingClientRect();
          if (!r || !r.width) return;
          // ★ 仍带选中态的牌不参与 FLIP：它们的 transform 由 .sel / .picked
          //   控制（静态上浮 + 刚选中动画）。多选选牌时手牌数量没变，本就
          //   不需要合拢；而 getBoundingClientRect 会把 .picked 动画/scale 的
          //   那几像素也算进去，dy 非 0 → 旧逻辑给它设 inline transform 覆盖
          //   上浮，等 cleanup 清掉 inline 又突然弹回选中位置，看起来就是
          //   「点下一张时上一张先落下、再弹起来」。这里直接跳过：
          //     · 已选中的牌（sel/picked）→ 保持静态上浮，不抖动
          //     · 本次新选中的牌（未选→已选）→ 交给 card-pick 动画
          //     · 减选的牌（已选→未选）→ 不带选中态，仍走 FLIP 平滑落下
          if (el.classList && (el.classList.contains('sel') ||
              el.classList.contains('picked'))) return;
          const dx = f.left - r.left, dy = f.top - r.top;
          if (Math.abs(dx) < .5 && Math.abs(dy) < .5) return;
          el.style.transition = 'none';
          el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
          if (el.classList) el.classList.add('flip-move');
          movers.push(el);
        });
      } catch (e) { return; }
      if (!movers.length) return;
      const play = () => {
        movers.forEach((el) => {
          el.style.transition = 'transform .42s cubic-bezier(.22,.61,.36,1)';
          el.style.transform = 'translate(0,0)';
        });
      };
      // 双帧让浏览器先应用起点样式，再触发 transition；
      // 用 waitTwoFrames（带定时器兜底）—— 只等 rAF 在后台标签页里会永久错位。
      this.waitTwoFrames(play);
      const cleanup = () => {
        if (gen !== this._handFlipGen) return;   // 已有更新的 FLIP 在跑
        movers.forEach((el) => {
          el.style.transition = '';
          el.style.transform = '';
          if (el.classList) el.classList.remove('flip-move');
        });
      };
      if (SGS && SGS.sleep) SGS.sleep(470).then(cleanup);
      else if (typeof setTimeout === 'function') setTimeout(cleanup, 470);
    }

    /**
     * 装备栏内一行装备信息：花色 + 点数 + 名称 + 说明。
     * 不用图标（按需求），纯文字；武器写攻击范围、坐骑写加减距离，防具留空。
     * mini=true 是「其他角色角色框内的缩小版」，说明用简称（攻1 / 距+1 / 距-1）。
     */
    equipInfoHTML(c, mini) {
      const corner = (c.rank || '') + (c.suit || '');
      const note = SGS.Equipment.noteOf(c, mini);
      return '<span class="eq-corner ' + (c.color === 'red' ? 'red' : 'black') + '">' + corner + '</span>' +
        '<span class="eq-name" title="' + c.name + '">' + c.name + '</span>' +
        (note ? '<span class="eq-note" title="' + note + '">' + note + '</span>' : '');
    }

    /** 渲染玩家装备区（手牌区左侧四横栏）与其他角色框内的迷你装备栏 */
    renderEquips(game) {
      const me = game.human;

      const mine = $('me-equip-area');
      if (mine) {
        // ★【丈八蛇矛】主动转化：只有「玩家本人正在出牌 / 被索要【杀】」时，
        //   武器栏才可点，加 .zhangba-ready 高亮；其余装备栏保持纯展示。
        const pd = this.pending;
        const zhangbaReady = !!pd && pd.player === me &&
          (pd.mode === 'play' || (pd.mode === 'respond' && pd.respondNeed === 'sha')) &&
          SGS.Equipment && SGS.Equipment.hasZhangba(me) &&
          me.hand.length >= 2 &&
          (pd.mode !== 'play' || me.canPlaySha());
        // ★ 贯石斧等「手牌 + 装备区」多选：装备栏也可点，已选的同样上浮高亮
        const pickEquip = !!pd && pd.mode === 'pick' && pd.player === me && pd.allowEquip;
        // ★「牌」= 手牌 + 装备区：技能选牌模式下，能参与本次转化的装备牌
        //   也高亮可点，与贯石斧的选择器一致（不含判定区）。
        const skillEquip = !!pd && pd.mode === 'skill' && pd.player === me;
        const equipSelected = pickEquip && Array.isArray(pd.equipSelected)
          ? pd.equipSelected : [];
        mine.innerHTML = SGS.EQUIP_SLOTS.map((s) => {
          const c = me.equips && me.equips[s.key];
          const inPick = pickEquip && !!c && equipSelected.indexOf(c.id) >= 0;
          const skillConv = skillEquip && c &&
            (!pd.conversion || (pd.conversion.maxCards || 1) <= 1 ||
             SGS.Cards.matchesFrom(c, pd.conversion.from))
            ? findConversion(me, c, pd.scene, pd.respondNeed, pd.skillName) : null;
          const skillPicked = !!skillEquip && !!c &&
            ((Array.isArray(pd.cards) && pd.cards.some((x) => x.id === c.id)) ||
             (!!pd.card && pd.card.id === c.id));
          const canClick = s.key === 'weapon' && zhangbaReady &&
            c && SGS.Equipment.weaponFlag(me, 'zhangba');
          return '<div class="equip-slot' + (c ? ' equipped' : '') +
            (canClick ? ' zhangba-ready' : '') +
            (skillConv ? ' skill-ready' : '') +
            ((canClick || (pickEquip && c) || skillConv) ? ' clickable' : '') +
            ((inPick || skillPicked) ? ' selected' : '') + '"' +
            ' id="me-equip-' + s.key + '" data-slot="' + s.key + '"' +
            (c ? ' data-card-id="' + c.id + '"' : '') + '>' +
            '<span class="eq-label">' + s.label + '</span>' +
            (c ? this.equipInfoHTML(c, false) : '<span class="eq-empty">' + s.empty + '</span>') +
            (canClick ? '<span class="eq-hint">点此发动</span>' : '') +
            (pickEquip && c ? '<span class="eq-hint">' +
              (inPick ? '已选' : '点此选择') + '</span>' : '') +
            (skillConv ? '<span class="eq-hint">' +
              (skillPicked ? '已选' : '点此转化') + '</span>' : '') +
            '</div>';
        }).join('');
      }

      // 其他角色：只列出已装备的槽（没装就不显示），全空时整块隐藏
      // ★ 2v2 有 3 个对手框，按 uiKey 逐个渲染
      game.players.forEach((p) => {
        if (p === me || !p.uiKey) return;
        const box = $(p.uiKey + '-equips');
        if (box) {
          const rows = SGS.EQUIP_SLOTS.filter((s) => p.equips && p.equips[s.key]);
          box.innerHTML = rows.map((s) =>
            '<div class="eq-mini-row" data-slot="' + s.key + '">' +
            this.equipInfoHTML(p.equips[s.key], true) + '</div>'
          ).join('');
          if (box.classList) box.classList.toggle('hidden', rows.length === 0);
        }
        const card = $(p.uiKey + '-area');
        if (card && card.classList) {
          card.classList.toggle('has-equips', SGS.Equipment.count(p) > 0);
        }
      });
    }

    /**
     * 判定区图标：延时锦囊牌用 assets/marks/*.png 显示，图片未探测成功时
     * 回退到单字标记（乐 / 兵 / 闪）。title 始终写完整牌名，方便辨认。
     */
    judgeMarkHTML(player) {
      // ★【烈誓】废除判定区：与乐 / 兵 / 闪电同位置显示图片图标
      //   （assets/marks/FeiChuPanDingQu.webp，用户口径；判定区里的牌此时已清空）。
      //   用与普通判定图标相同的 <img> 结构，尺寸随 .judge-mark / .judge-mark img
      //   自动与兵粮寸断等一致；文件缺失时浏览器显示碎图（不再做 CSS 回退）。
      const banned = (player && player.delayedBanned)
        ? '<span class="judge-mark" title="判定区已废除：' +
          '不能成为延时锦囊牌的目标">' +
          '<img src="assets/marks/FeiChuPanDingQu.webp" alt="判定区已废除"></span>'
        : '';
      return banned + ((player && player.delayed) || []).map((c) => {
        // ★ 转化牌（【国色】♦ 当【乐不思蜀】）：判定区图标按**当作的牌**画，
        //   title 同时写明原牌，避免玩家以为判定区里是张过河拆桥。
        const type = SGS.Cards.effType(c);
        const def = SGS.Cards.defs[type] || {};
        const name = c.asType
          ? SGS.Cards.effName(c) + '（' + (c.name || SGS.Cards.nameOf(c.type)) + ' 转化）'
          : (c.name || SGS.Cards.nameOf(type));
        const url = this.art.marks[type];
        if (url) {
          return '<span class="judge-mark" title="判定区：' + name + '">' +
            '<img src="' + url + '" alt="' + name + '"></span>';
        }
        return '<span class="judge-mark fallback" title="判定区：' + name + '">' +
          (def.markShort || name.slice(0, 1)) + '</span>';
      }).join('');
    }

    /**
     * 角色信息浮层：鼠标悬停或点击角色框时显示。
     * ★ 技能之间要换行：每个技能单独一块（技能名一行、描述一行）；
     *   单段描述里若用「｜」并列多个技能（如【神】赵云 绝境 / 龙魂），
     *   也按分隔符拆开逐块渲染，保证双技能清晰分行。
     */
    heroInfoHTML(p, opts) {
      const ch = p.char || {};
      // 选将界面还没发手牌，传 { noHand:true } 省掉「手牌 0」；局内保持原样
      const noHand = !!(opts && opts.noHand);
      const esc = (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const block = (name, desc) =>
        '<div class="hi-skill"><div class="hi-sname">' + esc(name) + '</div>' +
        '<div class="hi-sdesc">' + esc(desc) + '</div></div>';
      // ★ 局内读玩家当前技能视图：涅槃后新获得的技能立即出现在角色信息里；
      //   选将界面传的伪 player 没有 skill，仍读 char.skill（含 ☆ 备选说明）
      const currentSkill = p.skill || ch.skill;
      const list = ch.skills || (currentSkill ? [currentSkill] : []);
      const body = list.map((s) => {
        const parts = String(s.desc || '').split(/\s*[｜|]\s*/)
          .map((x) => x.trim()).filter(Boolean)
          // ★ 局内只展示已拥有的技能：选将卡保留 ☆ 备选说明
          .filter((x) => !p.skill || !/^\u2606/.test(x));
        if (parts.length > 1) {
          return parts.map((d) => {
            const m = d.match(/^(.+?)[：:]([\s\S]*)$/);
            return block(m ? m[1] : (s.name || '技能'), m ? m[2].trim() : d);
          }).join('');
        }
        return block(s.name || '技能', s.desc || '');
      }).join('');
      // ★ 模式技能（斗地主：地主 飞扬 / 跋扈，农民 共苦）：不属于武将，
      //   但玩家必须能在角色信息里看到，因此拼在武将技能之后。
      const modeViews = (typeof SGS.modeSkillViews === 'function')
        ? SGS.modeSkillViews(p) : [];
      const modeBody = modeViews.map((s) =>
        '<div class="hi-skill hi-mode"><div class="hi-sname">' + esc(s.name) +
        '<span class="hi-mode-tag">身份技</span></div>' +
        '<div class="hi-sdesc">' + esc(s.desc) + '</div></div>').join('');
      // ★ 介绍里写「神·赵云」这类带势力名的全称；称号仍是单独一行小字。
      //   ★ 族形态（荀采「颍川荀氏」）与称号同款小字，写在称号之前。
      const clan = ch.clan
        ? '<span class="hi-title hi-clan">' + esc(ch.clan) + '</span>' : '';
      return '<div class="hi-head">' + esc(introNameOf(p)) + clan +
        '<span class="hi-title">' + esc(ch.title || '') + '</span></div>' +
        '<div class="hi-meta">势力 ' + esc(ch.faction || '群') +
        ' · 体力 ' + p.hp + '/' + p.maxHp +
        (noHand ? '' : ' · 手牌 ' + (p.hand || []).length) +
        (p.role && p.role === 'landlord' ? ' · 地主' : p.role ? ' · 农民' : '') +
        (p.identity && SGS.Junzheng
          ? ' · 身份 ' + esc((() => {
              const shown = (this.game && this.game.identityMode)
                ? this.jzShownIdentity(p)
                : ((p.identity === 'lord' || p.identityRevealed ||
                    (this.game && this.game.human === p)) ? p.identity : null);
              return shown ? SGS.Junzheng.roleName(shown) : '未明';
            })())
          : '') +
        '</div>' +
        // ★ 标记（【法箓】四象）：角色框右侧只有花色字形，这里补一行
        //   「标记：♠紫微 · ♣后土 …」，悬停 / 长按角色框就能看全称。
        this.markInfoHTML(p, esc) +
        body + modeBody;
    }

    /** 角色标记的说明行（没有标记时返回空串，不占位置） */
    markInfoHTML(p, esc) {
      const marks = p && p.marks;
      const names = marks ? Object.keys(marks) : [];
      if (!names.length) return '';
      const e = esc || ((s) => String(s == null ? '' : s));
      return '<div class="hi-marks">标记：' + names.map((n) => {
        const suit = String((marks[n] && marks[n].suit) || '');
        // ★ 标记字符已是名称的一部分时不再重复（如「狂」/「辅」→「狂」「先辅」，
        //   不再显示成「狂狂」「辅先辅」）；花色 / 其它独立符号（♠紫微）照旧保留。
        const glyph = (suit && String(n).indexOf(suit) < 0) ? e(suit) : '';
        return glyph + e(n);
      }).join(' · ') + '</div>';
    }

    /**
     * 单个角色框的渲染（名字 / 体力 / 手牌数 / 势力 / 立绘 / 信息浮层）。
     * 从 render() 里抽出来，供客机差量渲染只刷新真正变化的那一侧。
     */
    /* ---------------- 2v2：四席角色框 ---------------- */

    /** 局内角色框的 DOM id（最多 8 席：me + ai + p2..p7；未使用的由 render 隐藏） */
    seatFrameIds() {
      return ['me-area', 'ai-area', 'p2-area', 'p3-area',
        'p4-area', 'p5-area', 'p6-area', 'p7-area'];
    }

    /**
     * ★ 克隆 #ai-area 的结构，补出右侧 / 左侧两个角色框。
     *   所有 id 前缀 ai- 改成 p2- / p3-，渲染路径（renderSide / 飞牌 /
     *   受击 / 技能大字 / 目标连线）就能按 uiKey 找到各自的框。
     */
    buildSeatFrames() {
      const tpl = $('ai-area');
      const app = $('app');
      if (!tpl || !app || typeof tpl.cloneNode !== 'function') return;
      ['p2', 'p3', 'p4', 'p5', 'p6', 'p7'].forEach((key) => {
        if ($(key + '-area')) return;
        const node = tpl.cloneNode(true);
        node.id = key + '-area';
        node.dataset.player = key;
        if (node.classList) {
          ['acting', 'targetable', 'target-picked', 'info-open',
           'has-art', 'has-equips', 'hit', 'side-left', 'side-right',
           // ★ 读秒胶囊是每局临时挂的，模板克隆时不要带过去
           'answering', 'timing']
            .forEach((c) => node.classList.remove(c));
        }
        if (typeof node.querySelectorAll === 'function') {
          Array.prototype.forEach.call(node.querySelectorAll('.hero-timer'),
            (el) => { if (el.parentNode) el.parentNode.removeChild(el); });
        }
        if (typeof node.querySelectorAll === 'function') {
          Array.prototype.forEach.call(node.querySelectorAll('[id]'), (el) => {
            el.id = String(el.id).replace(/^ai-/, key + '-');
          });
        }
        app.appendChild(node);
      });
      const left = $('p3-area');
      if (left && left.classList) left.classList.add('side-left');
      const right = $('p2-area');
      if (right && right.classList) right.classList.add('side-right');
    }

    /**
     * 分配给每个角色一个角色框 key：
     *   1v1 → me（右下）/ ai（正上），与原来完全一致；
     *   2v2 → me（右下）/ p2（右）/ ai（上）/ p3（左），
     *         以自己为准按号位逆时针：自己 → 右手边 → 正上方 → 左手边。
     */
    assignUiKeys(game) {
      const list = (game && game.players) || [];
      list.forEach((p) => { p.uiKey = null; p._jzOffset = null; });
      if (!game || !game.human) return;
      game.human.uiKey = 'me';
      if (list.length <= 2) {
        if (game.aiPlayer) game.aiPlayer.uiKey = 'ai';
        return;
      }
      const n = list.length;
      const h = Math.max(0, list.indexOf(game.human));
      // ★ 三人局（斗地主）：自己 → 右手边（p2）→ 正上方（ai）。
      //   旧写法按四人固定填 p2 / ai / p3，第三个人会绕回自己身上（uiKey 被
      //   自己占两次），表现为「有一个角色框永远空着、所有人都飞向同一处」。
      if (n === 3) {
        list[(h + 1) % n].uiKey = 'p2';
        list[(h + 2) % n].uiKey = 'ai';
        return;
      }
      if (n <= 4) {
        list[(h + 1) % n].uiKey = 'p2';
        list[(h + 2) % n].uiKey = 'ai';
        list[(h + 3) % n].uiKey = 'p3';
        return;
      }
      // ★ 军争 5 / 8 人：自己（me）+ 其余按「自己 → 右手边 → 逆时针绕桌」
      //   分配 p2 / ai / p3 / p4..p7，并记下相对偏移（供 CSS 槽位定位）。
      const keys = ['p2', 'ai', 'p3', 'p4', 'p5', 'p6', 'p7'];
      for (let k = 1; k < n; k++) {
        const who = list[(h + k) % n];
        if (!who) continue;
        who.uiKey = keys[k - 1] || ('p' + (k + 3));
        who._jzOffset = k;
      }
    }

    /** 该角色对应的角色框元素（无框时返回 null） */
    heroEl(player) {
      if (!player) return null;
      // ★ 兜底：uiKey 还没分配（旧调用 / 快照路径遗漏）时先补一次，
      //   否则调用方会静默回退到 #ai-area —— 表现为「所有人都飞向最上方」。
      if (!player.uiKey && this.game && this.game.players &&
          this.game.players.indexOf(player) >= 0) {
        try { this.assignUiKeys(this.game); } catch (e) { /* 忽略 */ }
      }
      if (player.uiKey) return $(player.uiKey + '-area');
      // 最后兜底：本地真人一定在右下，其余角色在没有 key 时不要抢用 #ai-area
      return player.isHuman ? $('me-area') : null;
    }

    /**
     * ★ 某角色某个装备槽对应的 DOM（装备飞牌起点 / 落点 / 淡入用）：
     *   · 本地真人 → 左侧装备区的 `#me-equip-<slot>`（找不到退回整个装备区）
     *   · 其他角色 → **该角色自己的**角色框内迷你装备行
     *     `#<uiKey>-equips .eq-mini-row[data-slot="<slot>"]`。
     *   ★ 不能写死 `#ai-equips`：军争 5 / 8 人与 2v2 的每个对手各有自己的
     *     uiKey（p2 / ai / p3…）；写死会导致非「ai」座位的装备牌（如麒麟弓
     *     弃置八人局某名对手的坐骑）从别人的装备槽起飞，或找不到槽位退回框心。
     */
    equipSlotEl(player, slot) {
      if (!player) return null;
      if (player.isHuman) {
        return $('me-equip-' + (slot || 'weapon')) || $('me-equip-area') || null;
      }
      if (typeof document === 'undefined' ||
          typeof document.querySelector !== 'function') return null;
      const hero = this.heroEl(player);
      const prefix = player.uiKey ||
        (hero && hero.id ? String(hero.id).replace(/-area$/, '') : '');
      if (!prefix) return null;
      try {
        return document.querySelector(
          '#' + prefix + '-equips .eq-mini-row[data-slot="' + (slot || 'weapon') + '"]');
      } catch (e) { return null; }
    }

    /** data-player 值 → 角色对象（点击角色框选目标用） */
    playerByUiKey(key, game) {
      const g = game || this.game || (this.pending && this.pending.game);
      if (!g || !g.players) return null;
      if (key === 'me') return g.human;
      const hit = g.players.find((p) => p && p.uiKey === key);
      if (hit) return hit;
      if (key === 'ai') return g.aiPlayer || null;
      return null;
    }

    /* ---------------- 2v2：查看队友手牌 ---------------- */

    /** 这个角色框的手牌数是否可点（同阵营队友、且还活着） */
    canPeekTeamHand(p) {
      const g = this.game;
      if (!g || !g.teamMode || g.identityMode || !g.human || !p) return false;
      if (g.over) return false;                       // 对局结束后不再提供查看
      if (p === g.human) return false;
      if (p.dead || p.isDead()) return false;
      return !!(g.isTeammate && g.isTeammate(g.human, p));
    }

    /** 点击队友手牌数：开 / 关队友手牌面板 */
    onTeamCountClick(key) {
      const g = this.game || (this.pending && this.pending.game);
      if (!g) return;
      const p = this.playerByUiKey(key, g);
      if (!this.canPeekTeamHand(p)) return;
      if (this._teamHandOpen === p) { this.hideTeamHand(); return; }
      this._teamHandOpen = p;
      this.renderTeamHandPanel();
    }

    hideTeamHand() {
      this._teamHandOpen = null;
      this._teamHandSig = null;
      const panel = $('team-hand-panel');
      if (panel) {
        panel.innerHTML = '';
        if (panel.classList) panel.classList.add('hidden');
        this.overlayLowerPanel(panel);
      }
    }

    /** 重绘队友手牌面板（手牌变化时由 render 调用） */
    renderTeamHandPanel() {
      const panel = $('team-hand-panel');
      if (!panel) return;
      const p = this._teamHandOpen;
      if (!p || !this.canPeekTeamHand(p)) {
        if (p) this.hideTeamHand();
        return;
      }
      const cards = (p.hand || []).filter(Boolean);
      // 手牌没变就不重绘（render 会被动画高频调用，避免面板闪烁）
      const sig = cards.map((c) => String(c.id)).join(',');
      if (this._teamHandSig === sig && this._teamHandOpen === p &&
          panel.classList && !panel.classList.contains('hidden')) return;
      this._teamHandSig = sig;
      const rows = cards.map((c) =>
        '<div class="peek-card">' + this.cardHTML(c) + '</div>').join('');
      panel.innerHTML =
        '<div class="peek-title">' + escText(p.name) + ' 的手牌（' +
          cards.length + ' 张）</div>' +
        '<div class="peek-sub">同阵营队友手牌互相可见 · 点击空白处或【关闭】收起</div>' +
        (rows
          ? '<div class="peek-cards">' + rows + '</div>'
          : '<div class="peek-empty">队友当前没有手牌</div>') +
        '<div class="peek-actions">' +
          '<button class="btn tiny" id="team-hand-close" type="button">关闭</button>' +
        '</div>';
      if (panel.classList) {
        const wasHidden = panel.classList.contains('hidden');
        panel.classList.remove('hidden');
        if (wasHidden) this.overlayRaisePanel(panel);
      }
    }

    /* ---------------- 【破军】：扣置在目标角色框上的破军牌 ---------------- */

    /** 该角色当前被移出游戏（破军）的牌（数据源：game._removedCards） */
    exileCardsOf(p) {
      const g = this.game || (this.pending && this.pending.game);
      if (!g || !p || !Array.isArray(g._removedCards)) return [];
      return g._removedCards.filter((r) => r && r.card && r.owner === p);
    }

    /** 点击角色框右下角「破军x」：开 / 关破军牌面板 */
    onExileBadgeClick(key) {
      const g = this.game || (this.pending && this.pending.game);
      if (!g) return;
      const p = this.playerByUiKey(key, g);
      if (!p) return;
      const recs = this.exileCardsOf(p);
      if (!recs.length) return;
      if (this._exileOpen === p) { this.hideExilePanel(); return; }
      this._exileOpen = p;
      this.renderExilePanel();
    }

    hideExilePanel() {
      this._exileOpen = null;
      this._exileSig = null;
      const panel = $('exile-panel');
      if (panel) {
        panel.innerHTML = '';
        if (panel.classList) panel.classList.add('hidden');
        this.overlayLowerPanel(panel);
      }
    }

    /**
     * 重绘破军牌面板（类似 2v2 查看队友手牌面板）。
     * ★ 牌面可见性与规则一致：只有牌的原主（目标本人）能看到正面；
     *   其他角色看到背面朝上的一摞牌（联机快照已按视角把非原主裁成牌背，
     *   这里再兜一层，主机单机 / 联机两端口径一致）。
     */
    renderExilePanel() {
      const panel = $('exile-panel');
      if (!panel) return;
      const p = this._exileOpen;
      const g = this.game || (this.pending && this.pending.game);
      const recs = p ? this.exileCardsOf(p) : [];
      if (!p || !recs.length) {
        if (p) this.hideExilePanel();
        return;
      }
      const isOwnerViewer = !!(g && g.human && g.human === p);
      const sig = recs.map((r) => String(r.card && r.card.id) + ':' +
        String(r.zone || '')).join(',') + '|' + (isOwnerViewer ? '1' : '0');
      if (this._exileSig === sig && this._exileOpen === p &&
          panel.classList && !panel.classList.contains('hidden')) return;
      this._exileSig = sig;
      const rows = recs.map((r) => {
        const card = r.card || {};
        const hidden = !isOwnerViewer &&
          !(card.type === 'back' || card.category === 'hidden');
        return '<div class="peek-card">' +
          (hidden ? this.cardBackHTML() : this.cardHTML(card)) + '</div>';
      }).join('');
      panel.innerHTML =
        '<div class="peek-title">' + escText(p.name) + ' 的破军牌（' +
          recs.length + ' 张）</div>' +
        '<div class="peek-sub">' + (isOwnerViewer
          ? '移出游戏直到回合结束 · 回合结束时返还手牌'
          : '背面朝上扣置于角色框 · 仅牌的原主人可查看牌面') + '</div>' +
        '<div class="peek-cards">' + rows + '</div>' +
        '<div class="peek-actions">' +
          '<button class="btn tiny" id="exile-close" type="button">关闭</button>' +
        '</div>';
      if (panel.classList) {
        const wasHidden = panel.classList.contains('hidden');
        panel.classList.remove('hidden');
        if (wasHidden) this.overlayRaisePanel(panel);
      }
    }

    renderSide(p, prefix) {
      if (!p || !p.char) return;      // 自测假界面偶尔有空洞角色，跳过
      const faction = p.char.faction || '群';
      const shownName = displayNameOf(p);
      const nameEl = $(prefix + '-name');
      if (nameEl) {
        // ★ 形态名（【魔】/【族】）写在名字前面，用字体文件的字体显示；
        //   内容变了才重写 innerHTML，避免每帧重建节点。
        const sig = formOfChar(p) + '|' + shownName;
        if (nameEl._sgsNameSig !== sig) {
          nameEl._sgsNameSig = sig;
          nameEl.innerHTML = heroNameHTMLOf(p);
        }
      }
      const hpEl = $(prefix + '-hp');
      if (hpEl) hpEl.innerHTML = this.hpHTML(p);        // 体力点竖排（自上而下扣除）
      // 对手：角色卡左下角只写手牌张数数字；玩家：底部手牌区显示文字
      const cnt = $(prefix + '-count');
      const countText = prefix === 'me'
        ? '手牌 ' + p.hand.length + ' 张'
        : String(p.hand.length);
      if (cnt && cnt.textContent !== countText) cnt.textContent = countText;
      // ★ 队友的手牌数可点开「查看手牌」
      if (cnt && cnt.classList) {
        cnt.classList.toggle('clickable', this.canPeekTeamHand(p));
        if (cnt.title !== undefined) {
          cnt.title = this.canPeekTeamHand(p) ? '点击查看队友手牌' : '';
        }
      }
      // ★【破军】移出游戏的牌背面扣置在目标角色框上 → 右下角「破军x」
      const exEl = $(prefix + '-exile');
      if (exEl) {
        const gEx = this.game || (this.pending && this.pending.game);
        const exCount = (gEx && Array.isArray(gEx._removedCards))
          ? gEx._removedCards.filter((r) => r && r.card && r.owner === p).length
          : 0;
        const exLabel = '破军' + exCount;
        if (exEl.textContent !== exLabel) exEl.textContent = exLabel;
        if (exEl.classList) exEl.classList.toggle('hidden', exCount <= 0);
        if (exEl.title !== undefined) {
          exEl.title = exCount > 0 ? '点击查看破军牌' : '';
        }
      }
      const f = $(prefix + '-faction');
      if (f) { f.textContent = faction; f.dataset.faction = faction; }

      // ★ 身份字：主 / 友（绿）、敌（红）；斗地主改写成「地主 / 农民」。
      //   1v1 不启用组队身份，保持原来的「主 / 敌」样式（不加颜色类）。
      const g = this.game;
      const teamMode = !!(g && g.teamMode);
      const qEl = $(prefix + '-q');
      if (qEl) {
        let label;
        let mine;
        let hidden = false;
        let jzRole = '';
        if (g && g.identityMode && SGS.Junzheng) {
          // ★ 军争：主公身份公开；其余身份阵亡时亮出；自己知道自己的身份；
          //   未明置的身份可由玩家手动标记（标记以真实身份为准，阵亡后失效）。
          //   徽标与 1v1 同款单字圆形，按身份配色：主红 / 忠黄 / 反绿 / 内蓝。
          const shownRole = this.jzShownIdentity(p);
          const known = !!shownRole;
          jzRole = known ? shownRole : '';
          label = known ? SGS.Junzheng.roleShort(shownRole) : '？';
          hidden = !known;
          const myCamp = SGS.Junzheng.campOf(g.human && g.human.identity);
          const pCamp = SGS.Junzheng.campOf(shownRole);
          mine = known && !!pCamp && pCamp === myCamp;
        } else if (g && g.ddzMode) {
          label = SGS.ddzRoleName(p.role);
          mine = !!(g.human && g.human.role === p.role);
        } else {
          label = SGS.identityOf(g && g.human, p, teamMode);
          mine = label === '主' || label === '友';
        }
        if (qEl.textContent !== label) qEl.textContent = label;
        // 「地主 / 农民」是两个字，圆形徽标放不下 → 换成胶囊样式
        if (qEl.classList) qEl.classList.toggle('wide', label.length > 1);
        if (qEl.classList) {
          ['q-self', 'q-ally', 'q-enemy', 'q-hidden',
            'q-role-lord', 'q-role-loyal', 'q-role-rebel', 'q-role-renegade']
            .forEach((c) => qEl.classList.remove(c));
          if (hidden) {
            qEl.classList.add('q-hidden');
          } else if (jzRole) {
            qEl.classList.add('q-role-' + jzRole);
          } else if (teamMode) {
            qEl.classList.add(mine
              ? (p === (g && g.human) ? 'q-self' : 'q-ally') : 'q-enemy');
          }
          if (qEl.classList.toggle) qEl.classList.toggle('q-markable', this.isJzMarkable(p));
        }
        if (qEl.title !== undefined) {
          qEl.title = this.isJzMarkable(p) ? '点击标记该角色的身份' : '';
        }
      }
      // ★ 昵称：显示在角色框内部上方（势力与身份之间）；没有昵称时留空隐藏
      const nickEl = $(prefix + '-nick');
      if (nickEl) {
        const nick = p.nickname || '';
        if (nickEl.textContent !== nick) nickEl.textContent = nick;
      }

      // ★ 阵亡：角色框整体灰掉（去色 + 降低不透明度），并打上「阵亡」标记，
      //   与存活角色一眼可分。用 player.dead（真阵亡）而不是 isDead()
      //   （那等价于 hp <= 0，濒死途中也会命中）。
      const cardEl = $(prefix + '-area');
      if (cardEl && cardEl.classList) {
        cardEl.classList.toggle('dead', !!p.dead && !p.isHuman);
        cardEl.classList.toggle('dead-self', !!p.dead && !!p.isHuman);
      }

      // 角色图片：探测成功才设置 src 并启用 has-art；失败保持 CSS 绘制。
      // 只在 src 变化时重设，避免每次 render 都重新加载 / 闪烁。
      const hero = $(prefix + '-area');
      let artEl = $(prefix + '-art');
      if (!hero || !artEl) return;
      const artUrl = (this.art.characters[p.char.id]) || '';
      // ★ 名字竖排在左侧、紧接势力图标下方，字号固定与势力一致。
      //   只把名字字数（换算成 1/字数 保护系数）与体力圆点数交给 CSS。
      if (hero.style && typeof hero.style.setProperty === 'function') {
        const len = heroNameLenOf(p);
        hero.style.setProperty('--name-scale', (1 / len).toFixed(4));
        hero.style.setProperty('--hp-pips', String(Math.max(1, p.maxHp || 1)));
      }
      // ★ 立绘支持图片（<img>）与视频（<video>，mp4/webm…）：按当前素材类型
      //   就地替换标签（保留 id / class / 在角色框里的位置），CSS 版式不变。
      const wantVideo = isVideoArt(artUrl);
      const curTag = String(artEl.tagName || '').toLowerCase();
      if ((wantVideo && curTag !== 'video') || (!wantVideo && curTag === 'video')) {
        if (typeof document !== 'undefined' &&
            typeof document.createElement === 'function' && artEl.parentNode) {
          const next = document.createElement(wantVideo ? 'video' : 'img');
          next.id = artEl.id || (prefix + '-art');
          next.className = artEl.className || 'hero-art';
          if (wantVideo) {
            next.muted = true;
            next.loop = true;
            next.playsInline = true;
            next.autoplay = true;
            next.setAttribute('muted', '');
            next.setAttribute('loop', '');
            next.setAttribute('playsinline', '');
            next.setAttribute('autoplay', '');
          } else {
            next.setAttribute('alt', '');
          }
          artEl.parentNode.replaceChild(next, artEl);
          artEl = next;
        }
      }
      if (artEl.dataset.art !== artUrl) {
        artEl.dataset.art = artUrl;
        artEl.style.display = '';
        hero.classList.remove('has-art');
        if (artUrl) {
          artEl.src = artUrl;
          if (isVideoArt(artUrl) && typeof artEl.play === 'function') {
            try {
              const pr = artEl.play();
              if (pr && typeof pr.catch === 'function') pr.catch(() => {});
            } catch (e) { /* 自动播放受限时忽略 */ }
          }
        }
      }
      if (artUrl) hero.classList.add('has-art');
      else hero.classList.remove('has-art');
      // ★ 角色信息浮层内容随体力 / 手牌实时刷新；显隐由 CSS hover + 点击 class 控制
      const info = $(prefix + '-info');
      if (info) info.innerHTML = this.heroInfoHTML(p);

      // ★ 角色标记（【法箓】四象）：贴在角色框右侧内沿的竖排玉牌
      this.renderMarks(p, hero);
    }
    /**
     * ★ 角色标记条（张琪瑛【法箓】：紫微 / 后土 / 玉清 / 勾陈）。
     *   数据口径由角色文件维护：`player.marks = { 名称: { suit, tone, desc } }`，
     *   拿到 / 弃掉标记后自己调 ui.render(game) 即可，这里只负责画。
     *   版式：角色框右侧内沿竖排小玉牌（左列是竖排名字，两边对称），
     *   牌面只写花色字形，名称与效果放在 title 里，鼠标悬停即见 ——
     *   四个标记最多 4 枚，绝不挤占体力点 / 手牌数 / 装备栏的位置。
     */
    renderMarks(p, hero) {
      if (!hero || typeof document === 'undefined' || !hero.querySelector) return;
      const marks = (p && p.marks) || null;
      const names = marks ? Object.keys(marks) : [];
      const sig = names.map((n) => n + ':' + ((marks[n] && marks[n].suit) || '')).join('|');
      let box = hero.querySelector('.hero-marks');
      if (!names.length) {
        if (box && box.parentNode) box.parentNode.removeChild(box);
        if (hero.dataset) hero.dataset.marksSig = '';
        return;
      }
      if (!box) {
        box = document.createElement('div');
        box.className = 'hero-marks';
        hero.appendChild(box);
      }
      // 只在「标记集合真的变了」时重建，避免每次 render 都重排 DOM
      if (hero.dataset && hero.dataset.marksSig === sig) return;
      if (hero.dataset) hero.dataset.marksSig = sig;
      box.innerHTML = names.map((n) => {
        const m = marks[n] || {};
        return '<span class="hm-token" data-tone="' + escText(m.tone || '') + '"' +
          ' title="' + escText(m.prefix || '法箓') + '·' + escText(n) + '（' + escText(m.suit || '') + '）' +
          (m.desc ? '：' + escText(m.desc) : '') + '">' +
          '<i class="hm-suit">' + escText(m.suit || '') + '</i></span>';
      }).join('');
    }

    /**
     * 按 data-id 同步 #me-hand 的 DOM（视图模式 / 快照共用的 keyed diff）。
     *
     * ★ 为什么要共用：飞牌替身会把「真牌」临时 visibility:hidden，FLIP 也会
     *   给留下来的牌挂 inline transform。此时任何一次 innerHTML 重建都会让
     *   真牌重新显露 / 位移归零 —— 客机在无懈询问等 ask 重绘时看到的「小拉回」
     *   正是这么来的。这里只增删 / 重排真正变化的节点，未变化的节点身份、
     *   class 之外的内联样式一律保留。
     *
     * @returns {boolean} 是否发生了增删 / 重排（只有 class 变化返回 false）
     */
    syncHandDOM(hand, optsFor) {
      const handEl = $('me-hand');
      if (!handEl || typeof document === 'undefined' ||
          typeof document.querySelectorAll !== 'function') return false;
      let kids = [];
      try {
        kids = Array.prototype.slice.call(document.querySelectorAll('#me-hand .card'));
      } catch (e) { return false; }
      // ★ 正在飞出手牌区的那几张按「已离手」处理：否则快照重绘会把状态里
      //   还没删掉的牌重新塞回手牌区，牌已飞走、原位又闪一下原牌。
      const viewHand = this.visibleHand(hand);
      const wanted = viewHand.map((c) => ({ card: c, id: String(c.id) }));
      const kidIds = kids.map((k) => k && k.dataset && k.dataset.id != null
        ? String(k.dataset.id) : '');
      const same = wanted.length === kids.length &&
        wanted.every((w, i) => w.id === kidIds[i]);
      const applyClass = (node, c) => {
        if (!node || !node.classList || !optsFor) return;
        const html = this.cardHTML(c, optsFor(c));
        const m = /^<div class="([^"]*)"/.exec(html);
        if (m && node.className !== m[1]) node.className = m[1];
        // ★ 角标（如【百出】新组合）可能随组合记录变化，同步 data-badge
        const bm = /data-badge="([^"]*)"/.exec(html);
        if (node.setAttribute) {
          if (bm) node.setAttribute('data-badge', bm[1]);
          else node.removeAttribute('data-badge');
        }
      };
      if (same) {
        kids.forEach((k, i) => applyClass(k, wanted[i].card));
        return false;
      }
      const byId = {};
      kids.forEach((k) => {
        const id = k && k.dataset && k.dataset.id;
        if (id != null) byId[String(id)] = k;
      });
      const ids = wanted.map((w) => w.id);
      kids.forEach((k) => {
        const id = k && k.dataset && String(k.dataset.id);
        if (ids.indexOf(id) < 0 && handEl.removeChild) handEl.removeChild(k);
      });
      let ref = null;
      for (let i = wanted.length - 1; i >= 0; i--) {
        const w = wanted[i];
        let node = byId[w.id];
        if (!node) {
          const holder = document.createElement('div');
          holder.innerHTML = this.cardHTML(w.card, optsFor ? optsFor(w.card) : null);
          node = holder.firstElementChild ||
            (holder.children && holder.children[0]) || holder.firstChild;
          if (!node) continue;
        }
        applyClass(node, w.card);
        if (typeof handEl.insertBefore === 'function') handEl.insertBefore(node, ref || null);
        else handEl.appendChild(node);
        ref = node;
      }
      return true;
    }

    /**
     * ★ 客机专用：按「牌 id」做差量渲染。
     *
     * 主机快照每次都包含全部角色 / 手牌数据，但两次快照之间真正变化的往往
     * 只有一两张牌。原先客机 onSnap 直接走 render()，会整块重建 #me-hand 的
     * innerHTML —— 未变化的牌也换了 DOM 身份，CSS 过渡被掐断、图片重复解码，
     * 正在飞的牌也更容易和重建后的手牌打架。
     *
     * 这里只更新真正变了的区域；手牌按 data-id 复用旧节点，只增删 / 移动
     * 有变化的那些，未变化的节点连 class 与内联样式都原样保留（选牌高亮、
     * 刚选中动画因此不会被快照冲掉）。pending 驱动的按钮 / 目标高亮由 ask
     * 路径的完整 render() 负责，本方法不碰。
     */
    renderPatch(game, prev, snap) {
      if (!game || !snap || !game.human || !game.aiPlayer) return;
      // ★ uiKey 是「角色 → 角色框」的唯一钥匙，只在 render() 里分配。
      //   1v1 客机走的是本方法的「≤2 人」分支、从不进 render()，于是客机
      //   视图里 uiKey 全是 undefined → heroEl() 返回 null → 所有飞牌落点
      //   都回退到写死的 #ai-area（屏幕最上方那张框）。
      //   这里先补一次分配，保证任何渲染路径都有可用的角色框。
      this.assignUiKeys(game);
      // ★ 4 人局（2v2）：这里的「增量」只写了 me / ai 两张卡，
      //   直接走完整 render 更可靠；render 本身在 _netView 下对手牌仍是
      //   keyed diff，不会打断飞牌 / FLIP。
      if ((game.players || []).length > 2) { this.render(game); return; }
      const $ = (id) => (typeof document !== 'undefined' && document.getElementById)
        ? document.getElementById(id) : null;
      const setText = (id, v) => {
        const e = $(id); if (e && e.textContent !== v) e.textContent = v;
      };
      const setHTML = (id, v) => {
        const e = $(id); if (e && e.innerHTML !== v) e.innerHTML = v;
      };
      const sig = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };
      // 只比较会影响画面的字段，避免 char 对象里的方法 / 引用造成假变化。
      const dSig = (d) => !d ? '' : sig({
        name: d.name, hp: d.hp, maxHp: d.maxHp, armor: d.armor || 0, chained: d.chained,
        flipped: d.flipped,
        handCount: d.handCount, handIds: d.handIds,
        hand: (d.hand || []).map((c) => c.id),
        delayed: (d.delayed || []).map((c) => c.id),
        exileCount: d.exileCount || 0,
        equips: d.equips
      });
      const cur = {};
      (snap.players || []).forEach((d) => { cur[d.seat] = d; });
      const old = {};
      ((prev && prev.players) || []).forEach((d) => { old[d.seat] = d; });
      const me = game.human, ai = game.aiPlayer;
      this.syncHuangtianUI(game);
      const meChanged = !prev || dSig(old[me.seat]) !== dSig(cur[me.seat]);
      const aiChanged = !prev || dSig(old[ai.seat]) !== dSig(cur[ai.seat]);

      setText('round-info', '第 ' + game.round + ' 轮 · ' +
        (game.actor.isHuman ? '你的回合'
          : (game.vsAI === false ? '对手回合' : 'AI 回合')));
      setText('deck-info', '牌堆 ' + game.deck.remaining + ' 张 / 弃牌 ' +
        (game.deck.discardPile ? game.deck.discardPile.length : 0) + ' 张');
      setText('ai-seat', game.players.length > 1 ? SGS.seatLabel(ai.seat || 2) : '');
      setText('me-seat', game.players.length > 1 ? SGS.seatLabel(me.seat || 1) : '');

      if (meChanged) this.renderSide(me, 'me');
      if (aiChanged) this.renderSide(ai, 'ai');
      if (this._exileOpen) this.renderExilePanel();
      // 翻面遮罩随增量渲染同步（回合跳过时只走 renderPatch 的路径）
      if (meChanged) {
        const mf = $('me-flip');
        if (mf && mf.classList) mf.classList.toggle('hidden', !me.flipped);
      }
      if (aiChanged) {
        const af = $('ai-flip');
        if (af && af.classList) af.classList.toggle('hidden', !ai.flipped);
      }
      if (meChanged || aiChanged) this.renderEquips(game);
      if (meChanged) setHTML('me-judge-marks', this.judgeMarkHTML(me));
      if (aiChanged) setHTML('ai-judge', this.judgeMarkHTML(ai));

      const aiArea = $('ai-area'), meArea = $('me-area');
      if (aiArea && aiArea.classList) aiArea.classList.toggle('acting', game.actor === ai);
      if (meArea && meArea.classList) meArea.classList.toggle('acting', game.actor === me);

      // ★ 手牌 keyed diff：与 render() 的视图模式共用同一套同步逻辑。
      //   选项牌模式（choice + asCards）下手牌区是技能选项，不被快照覆盖。
      if (this.pending && this.pending.mode === 'choice' && this.pending.asCards) return;
      if (!$('me-hand') || typeof document.querySelectorAll !== 'function') return;
      const before = this._handFlipSuppress ? null : this.captureHandRects();
      const changed = this.syncHandDOM(me.hand, null);
      this.clearPredictMovers();
      if (!changed) return;
      this.syncArrivingMask();
      this.layoutHand(this.visibleHand(me.hand).length);
      if (before) this.playHandFlip(before);
    }

    render(game) {
      if (!game) return;
      // ★ 游戏内重开：静默期与「非当前对局」的渲染一律丢弃 ——
      //   旧局主循环退出前的最后几次异步 render 否则会把新界面刷回旧局面。
      if (this._paused) return;
      if (this.game && game !== this.game) return;
      // ★ 联机钩子：主机每次状态渲染都推一次按座位裁剪的权威快照。
      //   客机不设置此钩子，避免「收快照 → render → 再发快照」的循环。
      if (this.onRender) { try { this.onRender(game); } catch (e) {} }
      const me = game.human;
      const ai = game.aiPlayer;
      const pd = this.pending;

      // ★ 回合归属：2v2 要写清是谁的回合；自己阵亡后改为「观战中」。
      const actor = game.actor || {};
      let turnText;
      if (me && me.dead) {
        turnText = '观战中 · ' + (actor.name || '') + ' 的回合';
      } else if (actor.isHuman) {
        turnText = '你的回合';
      } else if (game.players && game.players.length > 2) {
        turnText = (actor.name || '对手') + ' 的回合';
      } else {
        turnText = game.vsAI === false ? '对手回合' : 'AI 回合';
      }
      $('round-info').textContent = '第 ' + game.round + ' 轮 · ' + turnText;
      $('deck-info').textContent = '牌堆 ' + game.deck.remaining + ' 张 / 弃牌 ' +
        (game.deck.discardPile ? game.deck.discardPile.length : 0) + ' 张';

      // ★ 角色框：key 由「相对自己的号位」决定（1v1 两席 / 2v2 四席 /
      //   军争 5 人五席 / 8 人八席）；未使用的克隆框一律隐藏，不占位。
      this.assignUiKeys(game);
      const usedKeys = {};
      game.players.forEach((p) => { if (p && p.uiKey) usedKeys[p.uiKey] = true; });
      const appEl = $('app');
      if (appEl && appEl.classList) {
        appEl.classList.toggle('seats-many', game.players.length >= 5);
        appEl.classList.toggle('seats-5', game.players.length === 5);
        appEl.classList.toggle('seats-8', game.players.length === 8);
        // ★ 军争：牌局记录折叠成左上角按钮（点击展开）
        appEl.classList.toggle('jz-mode', !!game.identityMode);
        // ★ 牌局记录折叠式 UI（2026-12-31）：全模式通用（1v1 / 2v2 / 斗地主 / 军争 / 演武）
        appEl.classList.add('log-fold');
      }
      this.syncJzLogUI();
      ['ai', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].forEach((key) => {
        const el = $(key + '-area');
        if (!el || !el.classList) return;
        el.classList.toggle('hidden', !usedKeys[key]);
        for (let i = 1; i <= 7; i++) el.classList.remove('jz-slot-' + i);
        el.classList.remove('side-left', 'side-right');
        if (!usedKeys[key]) return;
        if (game.identityMode) {
          const p = game.players.find((x) => x && x.uiKey === key);
          if (p && p._jzOffset) el.classList.add('jz-slot-' + p._jzOffset);
        } else if (key === 'p2') {
          el.classList.add('side-right');
        } else if (key === 'p3') {
          el.classList.add('side-left');
        }
      });
      game.players.forEach((p) => this.renderSide(p, p.uiKey || 'ai'));
      this.renderEquips(game);   // 玩家四栏装备区 + 其他角色框内迷你装备栏

      // 判定区图标：玩家在底部手牌区左上方的独立区域，其他角色在角色框下边框
      const meJudge = $('me-judge-marks');
      if (meJudge) meJudge.innerHTML = this.judgeMarkHTML(me);
      game.players.forEach((p) => {
        if (p === me || !p.uiKey) return;
        const box = $(p.uiKey + '-judge');
        if (box) box.innerHTML = this.judgeMarkHTML(p);
      });

      // 行动顺序序号：一号位先手，其余按逆时针（players 数组顺序）。
      // ★ 1v1 座次随机后也显示，否则玩家看不出为什么这局是对手先动；
      //   对手序号落在角色框外下方，自己的序号落在框内下方。
      //   用数组下标兜底，将来往 players 里插入其他玩家时序号仍自动成立。
      const seatOf = (p) => p.seat || (game.players.indexOf(p) + 1);
      const showSeats = game.players.length > 1;
      game.players.forEach((p) => {
        if (!p.uiKey) return;
        const el = $(p.uiKey + '-seat');
        if (el) el.textContent = showSeats ? SGS.seatLabel(seatOf(p)) : '';
      });

      // 目标选择：只有合法目标角色卡会高亮可点。
      // ★ 多人点选（铁索连环 / 借刀杀人 / 离间）：高亮当前这一步的候选；
      //   借刀选定第一人后立刻改为高亮其【杀】的合法目标（含使用者自己）。
      let targetable = [];
      if (pd && pd.mode === 'target') {
        targetable = pd.targets || [];
      } else if (pd && pd.mode === 'chainTargets') {
        targetable = this.chainCandidates(pd);
      }
      game.players.forEach((p) => {
        const el = this.heroEl(p);
        if (el && el.classList) el.classList.toggle('targetable', targetable.indexOf(p) >= 0);
      });
      // ★ 需要多选目标的牌（借刀杀人 / 铁索连环 / 方天画戟…）：已选中的
      //   角色框改为「静态高亮 + 点击序号」，不再跟着合法目标的金色脉冲
      //   一起跳动，和还没选的目标一眼可分。序号即点击顺序（借刀两次
      //   点击、铁索 / 方天的目标顺序都以此为准）。
      this.markPickedTargets(pd, game.players);
      // ★ 目标选择期间角色介绍一律不弹（连 hover 也由 CSS 压住），
      //   并清掉上一步点击残留的 info-open，避免浮层盖住目标高亮。
      const selecting = !!pd && (pd.mode === 'target' ||
        pd.mode === 'chainTargets');
      const app = $('app');
      if (app && app.classList) app.classList.toggle('selecting-target', selecting);
      if (selecting) {
        game.players.forEach((p) => {
          const el = this.heroEl(p);
          if (el && el.classList) el.classList.remove('info-open');
        });
      }

      // ★ 铁索连环：连环状态（横置）在角色框正中间画一条横向锁链
      // ★ 翻面：武将牌背面朝上时，在立绘之上叠一层半透明牌背（back.webp）
      game.players.forEach((p) => {
        if (!p.uiKey) return;
        const chain = $(p.uiKey + '-chain');
        if (chain && chain.classList) chain.classList.toggle('hidden', !p.chained);
        const flip = $(p.uiKey + '-flip');
        if (flip && flip.classList) flip.classList.toggle('hidden', !p.flipped);
      });

      // 玩家手牌：出牌 / 技能选牌 / 响应选闪 / 弃牌共用同一套高亮与刚选中动画。
      // justPicked 只标记本次新选中的那张，避免每次重绘时已选卡牌一起重播动画。
      // ★ choice + asCards：选项以卡牌形式显示在手牌区，真手牌暂时隐藏。
      const choiceCardsMode = !!(pd && pd.mode === 'choice' &&
        pd.asCards && Array.isArray(pd.optionCards));
      // ★ 手牌区内容切换过渡：真手牌 ↔ 选项牌时，旧内容残影淡出、新内容错峰入场。
      const prevHandMode = this._handDisplayMode || 'hand';
      const nextHandMode = choiceCardsMode ? 'choice' : 'hand';
      const enteringChoice = choiceCardsMode && pd && !pd._handShown;
      const returningHand = !choiceCardsMode &&
        (this._handReturnAnim || prevHandMode === 'choice');
      const handSwapAnim = enteringChoice || returningHand;
      const nonHandMode = !!pd &&
        (pd.mode === 'target' ||
         pd.mode === 'trick' || pd.mode === 'optional' ||
         pd.mode === 'wugu' || pd.mode === 'peek' || pd.mode === 'reveal' ||
         pd.mode === 'chainTargets' ||
         pd.mode === 'choice' || pd.mode === 'wuxie');
      let selected = [];
      if (choiceCardsMode) {
        selected = pd.selected ? [pd.selected] : [];
      } else if (pd && !nonHandMode) {
        if (Array.isArray(pd.selected)) {
          selected = pd.selected;
        } else if (pd.mode === 'skill' && pd.card) {
          selected = [pd.card.id];
        } else if (pd.selected) {
          selected = [pd.selected];
        }
      }
      // ★「刚选中」只标记本次 render 相对上一次**新增**的那张牌：
      //   加选 [A]→[A,B] 时是 B；减选 [A,B]→[A]、整批取消、或非点击原因
      //   的重绘（立绘晚到 / 状态刷新）都没有新增 → justPicked = null。
      //   旧写法取 selected 末位，减选后末位回退到 A，会让仍选中的 A 重播
      //   card-pick 上浮动画，看起来就是「取消选牌时上一张牌上下跳动」。
      const prevSel = (pd && Array.isArray(pd._renderSelected))
        ? pd._renderSelected : [];
      const justPicked = selected.filter((id) => prevSel.indexOf(id) < 0)[0] || null;
      if (pd) pd._renderSelected = selected.slice();
      // 只有「正在等待玩家本人操作」时手牌才可点；
      // 技能选牌 / 响应选牌模式下，不能用于本次操作的牌一并置灰，形成引导。
      // respondNeed 决定响应要【闪】还是【杀】，技能模式同理按 need 过滤。
      const baseDim = !pd || pd.player !== me || nonHandMode;
      const skillMode = !!pd && pd.mode === 'skill';
      const respondMode = !!pd && pd.mode === 'respond';
      const pickMode = !!pd && pd.mode === 'pick';
      const brinkMode = !!pd && pd.mode === 'brink';
      const discardMode = !!pd && pd.mode === 'discard';
      const respondNeed = (pd && pd.respondNeed) || 'shan';
      // ★ 自动 FLIP：重建前记录旧手牌位置，重建后让留下来的牌平滑合拢。
      //   flipInsertIntoHand 会临时置 suppress（它自己已做让位，避免叠加）。
      const handFlipBefore = this._handFlipSuppress ? null : this.captureHandRects();
      // ★ 角色技能可给手牌牌面加提示角标（【荀攸·百出】：新组合）
      // ★【魔吕布·夺炁】初始手牌「炁」：所有角色的初始手牌都有归属标记
      //   `card.qi`，与「新组合」同款手牌牌面角标（只显示在自己的手牌区）。
      const handBadgeOf = (c) => {
        const sk = me && me.skill;
        let skillBadge = null;
        if (sk && typeof sk.handBadge === 'function') {
          try { skillBadge = sk.handBadge(me, c) || null; } catch (e) { skillBadge = null; }
        }
        const qi = !!(c && c.qi != null);
        if (qi && skillBadge) return skillBadge + '·炁';
        if (qi) return '炁';
        return skillBadge;
      };
      const handOpts = (c) => {
        if (choiceCardsMode) {
          const idx = pd.optionCards.findIndex((x) => x.id === c.id);
          const ch = idx >= 0 ? pd.choices[idx] : null;
          return {
            selected: selected.indexOf(c.id) >= 0,
            justPicked: c.id === justPicked,
            dim: !ch || !!ch.disabled,
            noCorner: true,
            opt: true,
            enter: enteringChoice
          };
        }
        return {
          selected: selected.indexOf(c.id) >= 0,
          justPicked: c.id === justPicked,
          badge: handBadgeOf(c),
          enter: returningHand,
          dim: baseDim ||
            (skillMode && !this.skillCardUsable(pd, c)) ||
            (respondMode && !SGS.Cards.matchesRespond(c, respondNeed)) ||
            // ★ 第 2 参传 pd：支持「按已选内容动态收紧候选」的选牌
            //   （【剑合】先选一张 → 只高亮其同名牌 / 装备牌）。
            (pickMode && pd.pickFilter && !pd.pickFilter(c, pd)) ||
            (brinkMode && !(pd.saves || []).some((s) => s.id === c.id)) ||
            // ★ 弃牌阶段：不计入上限的牌（藏拙的锦囊）置灰，弃它不会减少有效张数
            (discardMode && typeof pd.skip === 'function' && pd.skip(c))
        };
      };
      // ★ 客机视图模式：ask 触发的 render() 也走 keyed diff，绝不重建手牌 DOM。
      //   否则无懈询问到来时，正在飞的真牌会「重新冒出来」，表现为小拉回。
      // ★ 正在飞出手牌区的那几张（_departing）不算在手牌里：手牌区按「少一张」
      //   布局，飞牌动画期间不会被快照 / ask 重绘拉回来。
      const viewHand = choiceCardsMode ? pd.optionCards : this.visibleHand(me.hand);
      if (!choiceCardsMode && !handSwapAnim && this._netView &&
          typeof this.syncHandDOM === 'function' &&
          typeof document.querySelectorAll === 'function') {
        if (this.syncHandDOM(me.hand, handOpts)) {
          this.syncArrivingMask();
          this.layoutHand(viewHand.length);
          if (handFlipBefore) this.playHandFlip(handFlipBefore);
        }
      } else {
        // ★ 切换前先把旧手牌 / 旧选项牌克隆成残影，离场过渡结束后移除
        const ghostCards = handSwapAnim
          ? this.collectHandGhostCards($('me-hand')) : null;
        const handEl = $('me-hand');
        if (handEl) {
          handEl.innerHTML = viewHand.map((c) => this.cardHTML(c, handOpts(c))).join('');
        }
        this.syncArrivingMask();
        this.layoutHand(viewHand.length);
        if (handFlipBefore) this.playHandFlip(handFlipBefore);
        if (ghostCards) this.playHandGhostOut(ghostCards);
      }
      if (pd && choiceCardsMode) pd._handShown = true;
      if (returningHand) this._handReturnAnim = false;
      this._handDisplayMode = nextHandMode;
      this.clearPredictMovers();

      // 当前行动方描边
      game.players.forEach((p) => {
        const el = this.heroEl(p);
        if (el && el.classList) el.classList.toggle('acting', game.actor === p);
      });
      // ★ 读秒红框：render 会重刷 .acting，这里把 .answering 一并刷回去
      this.syncAskOwnerClass();
      // ★ 队友手牌面板：开着的时候跟着手牌变化刷新（手牌没变就不重绘 DOM）
      if (this._teamHandOpen) this.renderTeamHandPanel();
      // ★【破军】破军牌面板：开着的时候跟着移除 / 归还刷新
      if (this._exileOpen) this.renderExilePanel();

      // 顶栏开关显隐（角色确定 / 联机视角变化后才会真正改 DOM）
      this.syncOptions(game);
      // ★ 五谷丰登面板的层级仲裁：本机正在处理别的交互时先收起面板，
      //   否则它（z-index 16）会盖住目标牌区面板（z-index 15），全部点不动。
      this.syncWuguLayer();
      // ★ 黄天按钮（手牌区右上方）：其他群势力角色 + 张角为主公时显示
      this.syncHuangtianUI(game);
    }

    /* ---------------- 中央展示区（最多 5 张，死亡弃置不受上限） ---------------- */

    /** 展示区里仍在队列中的卡片（排除正在向左滑出的那张） */
    showcaseItems() {
      const box = $('table-card');
      if (!box || !box.children) return [];
      return Array.prototype.slice.call(box.children).filter((el) =>
        el.classList && el.classList.contains('show-item') &&
        !el.classList.contains('leaving')
      );
    }

    /**
     * 把一段卡面 HTML 放进展示区：从左到右排列，常规上限 5 张。
     * 超过上限时最左边那张向左滑出消失（阵亡弃置条目豁免），
     * 其余牌用 FLIP 平滑左移，新牌从右侧淡入并落在最右边。
     * 若总宽超出展示区，自动按可用宽度计算负边距堆叠，不裁切卡牌。
     * 回合结束时由 clearTableCard 清空。
     *
     * 普通出牌、判定牌亮出、改判牌亮出都走这里，保证队列与溢出动画完全一致。
     * opts.judge=true 给条目加 .judge-item（供 markJudgeResult 找到最后一张），
     * opts.label 在牌下方加一行小标签（如「判定牌」/「改判牌」）。
     * @returns {object|null} 新建的 show-item 节点
     */
    enqueueShowcase(inner, opts) {
      opts = opts || {};
      const box = $('table-card');
      if (!box) return null;
      const items = this.showcaseItems();
      const before = items.map((el) => ({
        el,
        left: typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect().left : 0
      }));

      // ★ 阵亡弃置条目完全不占 5 张上限：它进来时不挤掉任何牌，
      //   后续常规牌仍按「常规牌满 5 张」淘汰最早的常规牌。
      const normalItems = items.filter((el) =>
        !(el.classList && el.classList.contains('death-item')));
      if (!opts.death && normalItems.length >= this.SHOWCASE_LIMIT) {
        const oldest = normalItems[0];
        const bi = before.findIndex((rec) => rec.el === oldest);
        if (bi >= 0) before.splice(bi, 1);
        oldest.classList.add('leaving', 'slide-out');
        if (typeof oldest.getBoundingClientRect === 'function') {
          const r = oldest.getBoundingClientRect();
          oldest.style.position = 'fixed';
          oldest.style.left = r.left + 'px';
          oldest.style.top = r.top + 'px';
          oldest.style.width = r.width + 'px';
          oldest.style.margin = '0';
        }
        SGS.sleep(360).then(() => {
          if (oldest.parentNode && oldest.parentNode.removeChild) {
            oldest.parentNode.removeChild(oldest);
          }
          this.layoutShowcase();
        });
      }

      const item = document.createElement('div');
      item.className = 'show-item enter' + (opts.judge ? ' judge-item' : '') +
        (opts.death ? ' death-item' : '');
      item.innerHTML = inner +
        (opts.label ? '<div class="judge-label">' + opts.label + '</div>' : '');
      box.appendChild(item);

      // 先按新条目重新排布（必要时叠放），再用 FLIP 把旧牌「拉回」原位过渡
      this.layoutShowcase();

      // FLIP：先把旧牌反向位移到「看起来还在原位」，再过渡回 0 → 平滑左移
      if (typeof requestAnimationFrame === 'function') {
        before.forEach((rec) => {
          if (typeof rec.el.getBoundingClientRect !== 'function') return;
          const now = rec.el.getBoundingClientRect().left;
          const dx = rec.left - now;
          if (Math.abs(dx) > 0.5) {
            rec.el.style.transition = 'none';
            rec.el.style.transform = 'translateX(' + dx + 'px)';
          }
        });
        requestAnimationFrame(() => {
          before.forEach((rec) => {
            rec.el.style.transition = 'transform .35s ease';
            rec.el.style.transform = '';
          });
          item.classList.remove('enter');
        });
      } else {
        item.classList.remove('enter');
      }
      return item;
    }

    /**
     * 展示区超宽时自动堆叠：卡牌保持原尺寸，用负 margin 相互遮盖，
     * 保证 5 张（或更多阵亡弃置条目）始终落在展示区内。
     */
    layoutShowcase() {
      const box = $('table-card');
      if (!box || !box.style) return;
      box.style.setProperty('--show-overlap', '0px');
      const items = this.showcaseItems();
      if (items.length < 2) return;
      let total = 0;
      items.forEach((el) => {
        const w = typeof el.getBoundingClientRect === 'function'
          ? el.getBoundingClientRect().width : 0;
        total += w;
      });
      let gap = 0;
      try {
        if (typeof getComputedStyle === 'function') {
          gap = parseFloat(getComputedStyle(box).columnGap) || 0;
        }
      } catch (e) { /* 无样式环境按 0 处理 */ }
      total += gap * (items.length - 1);
      const avail = box.clientWidth ||
        (typeof box.getBoundingClientRect === 'function'
          ? box.getBoundingClientRect().width : 0);
      if (!avail || total <= avail) return;
      const overlap = Math.ceil((total - avail) / (items.length - 1));
      box.style.setProperty('--show-overlap', '-' + overlap + 'px');
    }

    /**
     * 普通出牌 / 响应牌进展示区。
     * asName 画『当作【X】』（技能转化牌），note 画同一位置的自定义说明，
     * 例如被替换下的旧装备『替换弃置』、过河拆桥弃掉的牌『过河拆桥弃置』。
     */
    showTableCard(card, asName, note, opts) {
      return this.enqueueShowcase(
        this.cardHTML(card) +
        (asName ? '<div class="as-label">当作【' + asName + '】</div>' : '') +
        (note ? '<div class="as-label">' + note + '</div>' : ''),
        opts || {}
      );
    }

    /**
     * 阵亡弃置：手牌 / 装备 / 判定区的牌一次性放进展示区（不逐张飞牌），
     * 每张牌下方用与「过河拆桥弃置」相同的 .as-label 位置标「XX阵亡弃置」。
     * 这些条目带 .death-item，不占用常规 5 张上限。
     */
    showDeathDiscard(player, cards) {
      const name = player && player.name ? player.name : '角色';
      (cards || []).forEach((card) => {
        this.enqueueShowcase(
          this.cardHTML(card) +
          '<div class="as-label">' + name + '阵亡弃置</div>',
          { death: true }
        );
      });
    }

    /**
     * 判定牌亮出：与普通牌共用展示区队列，额外打上 .judge-item 与
     * 「判定结果 / 改判牌」标签，方便后面在同一张牌上画生效 / 失效标记。
     */
    showJudgeCard(card, label) {
      return this.enqueueShowcase(this.cardHTML(card), {
        judge: true, label: label || '判定结果'
      });
    }

    /**
     * 判定结果标记：给展示区**最后一张**判定牌加 class，由 CSS 画
     * 绿色对号 + 「生效」或红色叉号 + 「失效」（改判过则标在改判后的那张牌上，
     * 它就是最后一张）。
     * ★ 这里的「生效 / 失效」= **这个技能 / 锦囊有没有命中**
     *   （乐不思蜀判出红桃 → 画「失效」，因为没跳过出牌）。
     */
    markJudgeResult(effective) {
      const box = $('table-card');
      if (!box) return;
      const items = this.showcaseItems().filter(
        (el) => el.classList && el.classList.contains('judge-item')
      );
      const last = items[items.length - 1];
      if (!last) return;
      last.classList.remove('judge-ok', 'judge-fail');
      // 强制重排，连续两次判定时动画能重新播放
      if (typeof last.offsetWidth === 'number') void last.offsetWidth;
      last.classList.add(effective ? 'judge-ok' : 'judge-fail');
    }

    /**
     * ★ 展示区里一张牌（原锦囊牌 / 判定结果）的「生效 / 失效」：
     *   · 'pending-ok'  → 牌面上写大字「✓即将生效」（正在询问【无懈可击】）
     *   · 'pending-fail'→ 牌面上写大字「✗即将失效」（已经有人打出无懈，链还在问）
     *   · 'ok' / 'fail' → 定案的 ✓生效 / ✗失效（与判定结果同一套动画）
     *   · null          → 清掉标记
     *   全程都在牌面上用同一套大字，没有额外的小提示牌。
     * @param {string} cardId 展示区里那张牌的 id（必须给，否则不动）
     * @param {string|null} state
     */
    markTrickStatus(cardId, state) {
      const box = $('table-card');
      if (!box) return;
      // ★ 必须显式给 id：拿「最后一张非判定牌」兜底会误伤无懈卡 / 别的锦囊。
      if (cardId == null) return;
      const items = this.showcaseItems().filter((el) => {
        const c = (typeof el.querySelector === 'function')
          ? el.querySelector('.card') : null;
        return !!(c && c.dataset && String(c.dataset.id) === String(cardId));
      });
      if (!items.length) return;
      const item = items[items.length - 1];
      if (!item || !item.classList) return;
      // 先清掉这一张上的旧状态（大字标记 / 呼吸态都清）
      item.classList.remove('judge-ok', 'judge-fail', 'trick-pending');
      if (!state) return;
      // 强制重排，连续两次状态切换（即将生效 → 即将失效）时动画能重新播放
      if (typeof item.offsetWidth === 'number') void item.offsetWidth;
      if (state === 'ok' || state === 'fail') {
        item.classList.add(state === 'ok' ? 'judge-ok' : 'judge-fail');
        return;
      }
      // 无懈链还在问：同一套大字，只是文案换成「即将生效 / 即将失效」
      item.classList.add('trick-pending', state === 'pending-ok' ? 'judge-ok' : 'judge-fail');
    }

    /** 清空展示区（Game.runTurn 在角色回合结束时调用） */
    clearTableCard() {
      const box = $('table-card');
      if (!box) return;
      box.innerHTML = '';
      box.style.setProperty('--show-overlap', '0px');
    }

    /**
     * ★ 一次性把多张牌放进展示区队列（批量弃牌用）。
     *   · 先按顺序全部 enqueue，再统一清掉连续入队产生的临时 FLIP 位移，
     *     量出每张牌【最终那一格】的矩形，保证所有飞牌落点精确、互不漂移
     *   · 真 show-item 先隐藏，由各自的飞牌代替；落地由 flyCard 统一恢复
     *   · 只做一次 layoutShowcase()，展示区旧牌整体让位一次，不再一张张挤
     * @returns {Array<{card, item, rect}>|null} 无展示区时返回 null
     */
    showTableCardsBatch(cards, opts) {
      opts = opts || {};
      const box = $('table-card');
      if (!box || !cards || !cards.length) return null;
      const R = (el) => el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect() : null;
      const items = cards.map((c) => {
        const it = this.showTableCard(c, opts.asName, opts.note, opts.showOpts || {});
        if (it && it.classList) it.classList.remove('enter');  // 去掉入场位移
        return it;
      });
      if (items.some((it) => !it)) return null;
      // 连续 enqueue 会给先加入的 item 临时反向位移，量取前统一归零
      items.forEach((it) => {
        if (!it.style) return;
        it.style.transform = '';
        it.style.transition = '';
      });
      this.layoutShowcase();
      return cards.map((c, i) => {
        const it = items[i];
        const inner = typeof it.querySelector === 'function'
          ? it.querySelector('.card') : null;
        const r = R(inner) || R(it);
        if (it.style) it.style.visibility = 'hidden';
        return {
          card: c, item: it,
          rect: (r && r.width)
            ? { left: r.left, top: r.top, width: r.width, height: r.height } : null
        };
      });
    }

    /**
     * ★ 玩家一次性弃 / 打出多张牌：所有飞牌【同时起飞、同时落地】，
     *   展示区也一次性让位，不再一张张串行蹦出来（弃 3 张原本要 3×520ms）。
     * 只有「玩家本人 + 多张 + 纯手牌出展示区」才走批量；AI / 单张 /
     * 被拆被牵等强制来源自动退化成原来的逐张 flyCard，行为完全不变。
     * 无 DOM 动画能力时同样逐张落地，自测与假界面不受影响。
     */
    flyCards(cards, fromPlayer, opts) {
      opts = opts || {};
      cards = (cards || []).filter(Boolean);
      if (!cards.length) return Promise.resolve();
      if (this.staleFx(fromPlayer)) return Promise.resolve();
      const app = $('app');
      // ★ opts.batch：客机重放主机「玩家批量弃牌」时用。客机视角下那位玩家
      //   落在 aiPlayer（isHuman=false），单靠 isHuman 判定会退化成逐张飞、
      //   全部落到展示区中央叠在一起；显式标记后走与主机完全相同的
      //   showTableCardsBatch → 每张各有最终格、同时起飞、同时落地。
      const canBatch = app && $('table-card') && cards.length > 1 &&
        !opts.onArrive && !opts.from && !opts.faceDown &&
        (opts.dest || 'showcase') === 'showcase' &&
        this.game &&
        (opts.batch || (fromPlayer && fromPlayer.isHuman)) &&
        typeof app.appendChild === 'function' &&
        typeof document.createElement === 'function';
      if (!canBatch) {
        // ★ 其他角色弃牌（from:'hero'）/ 混合来源 / 单张：逐张飞但**同时**发起。
        //   多张落向展示区时带错位参数 → 与摸牌动画同款「部分重叠」（每张露出
        //   1/3、后一张盖住前一张 2/3），不再全部叠在展示区正中央。
        const n = cards.length;
        const stagger = (opts.dest || 'showcase') === 'showcase' &&
          n > 1 && !opts.onArrive;
        return Promise.all(cards.map((c, i) => {
          const o = stagger
            ? Object.assign({}, opts, {
              stackCount: n, stackIndex: i,
              delay: (opts.delay || 0) + i * 110
            })
            : opts;
          return this.flyCard(c, fromPlayer, o);
        })).then(() => undefined);
      }
      const batch = this.showTableCardsBatch(cards, opts);
      if (!batch || batch.some((b) => !b.item || !b.rect)) {
        // 已经入队但量不到落点：恢复显示，退回逐张（不重复入队）
        if (batch) batch.forEach((b) => {
          if (b.item && b.item.style) b.item.style.visibility = '';
        });
        return Promise.all(cards.map((c) => this.flyCard(c, fromPlayer, opts)))
          .then(() => undefined);
      }
      return Promise.all(cards.map((c, i) =>
        this.flyCard(c, fromPlayer, Object.assign({}, opts, {
          committedItem: batch[i].item,
          targetRect: batch[i].rect
        }))
      )).then(() => undefined);
    }

    /**
     * 卡牌平滑移动：从来源（手牌区 / 角色框）飞到展示区，或飞到手牌末尾。
     * 用一张 .fly-card 克隆卡做位移动画；到达后：
     *   dest==='showcase' → 玩家自己出牌时，真牌在【起飞前】就已放入展示区
     *      （展示区旧牌 FLIP 让位与飞牌同时进行），飞牌精确落到它最终那一格
     *      并在飞行中缩到展示区尺寸；被拆 / 替换旧装备等仍走落地入队
     *   dest==='hand'     → opts.onArrive（把牌收进手牌并重绘，走插入手牌动画）
     *   dest==='equip'    → opts.onArrive（装上装备并重绘装备区，落地溶接淡入）
     * ★ 手牌区里所有「留下来的牌」由 render() 内置 FLIP 平滑合拢，
     *   出牌 / 弃牌 / 装备之后不再瞬间跳位；被飞出的那张真 DOM 起飞时隐藏。
     * dest==='hand' 的落点与摸牌动画共用 handAppendX()，接在现有手牌最右边。
     * dest==='equip' 与 faceDown 一样统一用真实卡牌尺寸，避免 AI 从角色框
     * 出发时画出一张「框那么大的牌」。
     * 动画返回 Promise，供主循环 await，因此后续结算一定发生在落地之后。
     */
    /**
     * ★ 这条动画是不是「上一局残留」的？
     *   · 重开静默期（`_paused`）：旧局已 abandon、新局还没 bindGame，
     *     此时 DOM 已经清空，任何残留飞牌都不该再往界面里放；
     *   · 发起方不属于当前对局：新局已经开始，旧链才走到这里。
     * 命中就整条动画丢掉（连 onArrive / 展示区都不碰）。
     * 典型症状：手牌奇数点【晏如】，在弃牌面板上点「重开」→ 下一局开局
     * 先播上一局的弃牌动画。
     */
    staleFx(fromPlayer) {
      if (this._paused) return true;
      if (fromPlayer && this.game && Array.isArray(this.game.players) &&
          this.game.players.indexOf(fromPlayer) < 0) return true;
      return false;
    }

    flyCard(card, fromPlayer, opts) {
      opts = opts || {};
      if (this.staleFx(fromPlayer)) return Promise.resolve();
      const dest = opts.dest || 'showcase';
      const app = $('app');
      // ★ 玩家自己出牌进展示区时，会在飞牌起飞前先把真牌放进队列
      //   （让展示区旧牌 FLIP 让位与飞牌同时进行、落点精确对齐）。
      //   这里记下那个 show-item，arrive 就不再重复入队。
      //   opts.committedItem / opts.targetRect 由 flyCards() 批量模式预先算好，
      //   多张牌一次性入队、一次性起飞时不再各自 commit，避免重复与落点漂移。
      let showcaseCommitted = opts.committedItem || null;
      const arrive = () => {
        if (opts.onArrive) opts.onArrive();
        else if (dest === 'showcase' && !showcaseCommitted) {
          this.showTableCard(card, opts.asName, opts.note);
        }
      };
      const canAnimate = app && typeof app.appendChild === 'function' &&
        typeof app.getBoundingClientRect === 'function' &&
        typeof document.createElement === 'function';
      if (!canAnimate) { arrive(); return Promise.resolve(); }

      const R = (el) => el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect() : null;
      // ★ 2v2 有四个角色框：按角色自己的 uiKey 取框（1v1 仍是 me / ai）
      const hero = R(this.heroEl(fromPlayer)) ||
        R($(fromPlayer && fromPlayer.isHuman ? 'me-area' : 'ai-area')) || R(app);

      // 来源：自己用/打出的牌从手牌区（优先精确那张）出发；其他角色从角色框出发。
      // opts.from==='hero' 用于被拆 / 被牵的牌，强制从目标角色框出发；
      // opts.from==='equip' 用于被同槽替换下来的旧装备，从对应装备槽出发。
      let src = hero;
      let handCardEl = null;   // 玩家手牌里被飞出的那张真 DOM（起飞时隐藏）
      const fromHand = !opts.from && fromPlayer && fromPlayer.isHuman;
      // ★ from:'table' = 从中央展示区/牌堆起飞（联机客机重放摸牌动画用）。
      //   不这么指定时，fromPlayer.isHuman 会从手牌区起飞、对手会从角色框起飞，
      //   与 dest='hand'/'ai-hero' 落点重叠 → 飞牌几乎原地不动，看起来没动画。
      if (opts.from === 'table') {
        src = R($('table-card')) || R(app);
      } else if (opts.from === 'equip') {
        const slot = opts.slot || 'weapon';
        // ★ 按 fromPlayer 自己的 uiKey 找装备槽（军争 8 人里不能写死 #ai-equips）
        src = R(this.equipSlotEl(fromPlayer, slot)) || hero;
      } else if (fromHand) {
        let handCard = null;
        try {
          if (typeof document.querySelector === 'function') {
            handCard = document.querySelector('#me-hand .card[data-id="' + card.id + '"]');
          }
        } catch (e) { handCard = null; }
        const r = R(handCard);
        if (r && r.width) {
          src = r;
          // 起飞后这张真牌会被摘掉（predictHandDeparture），避免与克隆飞牌重影
          handCardEl = handCard;
        } else {
          src = R($('me-hand')) || hero;
        }
      }
      if (!src || !src.width) { arrive(); return Promise.resolve(); }

      // 'hand' = 玩家手牌区最右；'ai-hero' = AI 偷牌时飞向 AI 角色框
      // （AI 手牌没有独立区域，用角色框代表其手牌）；
      // 'equip' = 装备牌飞向对应装备槽；其余一律飞向展示区中央。
      const destEl = dest === 'hand' ? ($('me-hand') || $('me-area'))
        : dest === 'ai-hero' ? (this.heroEl(opts.toPlayer) || $('ai-area'))
        : dest === 'equip' ? ($('me-equip-area') || $('table-card'))
        : $('table-card');
      const dRect = R(destEl) || R(app);
      let w = src.width, h = src.height;
      // ★ 背面朝上的牌（暗手牌被牵）、装备牌，以及一切从角色框 / 装备槽出发的牌
      //   （被拆 / 被牵 / 被替换，含装备区 / 判定区的明牌），直接用角色框尺寸会画出
      //   一张「框那么大的牌」。这里改成真实卡牌尺寸，并把起点收拢到角色框
      //   中央：与摸牌动画尺寸一致，落点也能精确对接装备槽 / 手牌最右边。
      if (opts.faceDown || opts.from === 'hero' || opts.from === 'equip' ||
          opts.from === 'table' || dest === 'equip' ||
          dest === 'hand' || dest === 'ai-hero') {
        // ★ 用 measureHandCard()：玩家没手牌时也能量到真实手牌尺寸（插探针），
        //   不再按空的 #me-hand 高度算出 48×34 的小牌。
        const sample = (typeof this.measureHandCard === 'function')
          ? this.measureHandCard() : null;
        if (sample && sample.width > 10) { w = sample.width; h = sample.height; }
        else {
          const handR = R($('me-hand')) || dRect;
          // 兜底：空 #me-hand 高度会塌成 padding，改看父级 .hand-area（高度固定）
          const areaEl = $('me-hand');
          const areaR = R(areaEl && areaEl.parentNode) || null;
          const refH = Math.max(handR ? handR.height : 0,
            areaR ? areaR.height * 0.8 : 0);
          h = Math.max(48, Math.min(refH > 0 ? refH : 110, 110));
          w = h * 5 / 7;
        }
        src = {
          left: src.left + (src.width - w) / 2,
          top: src.top + (src.height - h) / 2,
          width: w, height: h
        };
      }

      // ★ 客机视图里的「进入手牌」：状态已由权威快照同步，onArrive 被剥掉，
      //   但仍要和主机一样走「插入手牌」动画 —— 真牌先隐藏、从牌堆飞进自己
      //   最终那一格，手牌整理与飞牌同帧完成，不会先出牌再瞬间跳位。
      if (this._netView && dest === 'hand' && this.game &&
          typeof this.flipInsertIntoHand === 'function' &&
          typeof opts.onArrive !== 'function' &&
          typeof document.querySelectorAll === 'function') {
        return this.flipInsertIntoHand([card], this.game.human, this.game, {
          sourceRect: { left: src.left, top: src.top, width: src.width, height: src.height },
          // ★ 连摸多张时把逐张错峰一起带进去，观感与主机 animateDraw 一致
          delay: opts.delay || 0,
          viewOnly: true
        });
      }

      // ★ 玩家获得牌（顺手牵羊 / 借刀杀人等）：与「玩家自己摸牌」共用同一套
      //   「插入手牌」动画 —— 旧牌 FLIP 平滑让位，新牌【正面朝上】飞进自己
      //   最终的格子，不再背面朝上、也不再落地瞬间跳位。
      //   opts.onArrive 作为 commit 在动画开场执行（牌此刻入队，真 DOM 先隐藏）。
      //   AI 获得牌（dest==='ai-hero'）仍走下面的背面飞牌，手牌保持不可见。
      if (dest === 'hand' && this.game &&
          typeof this.flipInsertIntoHand === 'function' &&
          typeof opts.onArrive === 'function' &&
          typeof document.querySelectorAll === 'function') {
        return this.flipInsertIntoHand([card], this.game.human, this.game, {
          sourceRect: { left: src.left, top: src.top, width: src.width, height: src.height },
          commit: opts.onArrive
        }).then((handled) => { if (!handled) opts.onArrive(); });
      }

      /**
       * ★ 玩家自己从手牌打出 → 展示区：起飞前先把真牌放进展示区队列。
       *   · 展示区旧牌的 FLIP 左移 / 最左滑出与飞牌同时进行，不再「落地才挤」
       *   · 量到新建 show-item 里那张牌的最终矩形作为飞牌终点，
       *     飞牌在飞行中同步缩到展示区的尺寸（--show-card-scale：桌面 0.72 /
       *     手机 1.08，2026-12-30 随展示区 ×1.2 同步放大）→ 落地零跳位
       *   · 真 show-item 先用 visibility 隐藏，飞牌代替它；落地恢复
       * 仅限「无 onArrive、无强制来源」的纯出牌；被拆 / 被牵 / 替换旧装备 /
       * 判定亮牌等仍走原来的落地入队路径，不受影响。
       */
      let targetRect = opts.targetRect || null;
      const purePlayToShowcase = dest === 'showcase' && !opts.onArrive && !opts.from &&
        !opts.committedItem && !opts.targetRect &&
        fromPlayer && fromPlayer.isHuman && this.game &&
        typeof document.createElement === 'function';
      if (purePlayToShowcase) {
        try {
          showcaseCommitted = this.showTableCard(card, opts.asName, opts.note);
          if (showcaseCommitted) {
            // 去掉 .enter 再量：否则 translateY(8px) 的入场偏移会带进落点
            if (showcaseCommitted.classList) showcaseCommitted.classList.remove('enter');
            const innerCard = typeof showcaseCommitted.querySelector === 'function'
              ? showcaseCommitted.querySelector('.card') : null;
            const tr = R(innerCard) || R(showcaseCommitted);
            if (tr && tr.width) {
              targetRect = { left: tr.left, top: tr.top, width: tr.width, height: tr.height };
              showcaseCommitted.style.visibility = 'hidden';
            } else {
              showcaseCommitted = null;   // 量不到就退回旧路径
            }
          }
        } catch (e) { showcaseCommitted = null; targetRect = null; }
      }

      // ★ 多张同批飞行（联机摸牌重放）的错位参数：与 animateDrawToAI 一致，
      //   每张只露出 1/3、后一张盖住前一张 2/3，不再几张完全重叠。
      const stackCount = Math.max(1, opts.stackCount || 1);
      const stackIndex = Math.min(stackCount - 1,
        Math.max(0, opts.stackIndex == null ? 0 : opts.stackIndex));
      const stackStep = w / 3;
      let toLeft, toTop;
      if (dest === 'hand') {
        // 兼容兜底：无 game / 无 onArrive 时仍按旧落点飞（正面）
        const handR = R($('me-hand')) || dRect;
        toLeft = this.handAppendX(w, handR) - (stackCount - 1 - stackIndex) * stackStep;
        toTop = handR.top + (handR.height - h) / 2;
      } else if (dest === 'ai-hero') {
        // AI 偷牌：没有独立手牌区，飞向 AI 角色框右端代表其手牌
        toLeft = dRect.left + dRect.width - w -
          (stackCount - 1 - stackIndex) * stackStep;
        toTop = dRect.top + (dRect.height - h) / 2;
      } else if (dest === 'equip') {
        // ★ 装备牌：玩家飞到左侧装备区里对应的那一栏；其他角色飞到其
        //   角色框下半部分（迷你装备栏所在区域）。落地后由 onArrive 装状态、
        //   render() 把独立的装备 UI 画出来。
        const tp = opts.toPlayer;
        if (tp && tp.isHuman) {
          const r = R($('me-equip-' + (opts.slot || 'weapon'))) || R($('me-equip-area')) || dRect;
          toLeft = r.left + (r.width - w) / 2;
          toTop = r.top + (r.height - h) / 2;
        } else {
          const r = R(this.heroEl(tp)) || R($('ai-area')) || dRect;
          toLeft = r.left + r.width * 0.62 - w / 2;
          toTop = r.top + r.height * 0.72 - h / 2;
        }
      } else {
        // ★ 多张飞向展示区（其他人弃牌 / 混合来源批量弃置）：与摸牌动画同款
        //   部分重叠 —— 每张错开 1/3 卡宽、后一张盖住前一张 2/3，整体以展示区
        //   中央为轴居中排开；单张时 fanShift = 0，仍是正中央。
        const fanShift = stackCount > 1
          ? (stackIndex - (stackCount - 1) / 2) * stackStep : 0;
        toLeft = dRect.left + dRect.width / 2 - w / 2 + fanShift;
        toTop = dRect.top + dRect.height / 2 - h / 2;
      }

      const fly = document.createElement('div');
      fly.className = 'fly-card' + (targetRect ? ' to-showcase' : '');
      if (opts.stackIndex != null) fly.style.zIndex = String(21 + stackIndex);
      fly.style.left = src.left + 'px';
      fly.style.top = src.top + 'px';
      fly.style.width = w + 'px';
      fly.style.height = h + 'px';
      // ★★ 正反面的绝对判据（本地屏幕同样适用）：只有【牌的提供者】与
      //   【获得者】能看到正面，其余任何人（含单机里的 AI 对阵 AI）只看牌背。
      //   · 提供者 = 参数 fromPlayer；获得者 = opts.toPlayer，缺省按落点还原
      //     （'hand' = 本地玩家收下，'ai-hero' = 别人收下）。
      //   · 两个座位/角色都拿不到时（无 game 的自测假界面）退回 opts.faceDown。
      //   这样一来：AI 牵走你的暗手牌 → 你是提供者，看到正面；
      //   AI 牵走别人的牌 → 你两者都不是，只看到牌背。
      const faceDown = (() => {
        if (dest !== 'hand' && dest !== 'ai-hero') return !!opts.faceDown;
        // ★ 例外：全场公开的牌（五谷亮出的牌 / 装备区·判定区明牌）→ 人人看正面
        if (opts.public) return false;
        const me = this.game && this.game.human;
        if (!me) return !!opts.faceDown && dest !== 'hand';
        let recv = opts.toPlayer || null;
        if (!recv && dest === 'hand') recv = me;
        if (!recv && dest === 'ai-hero' && this.game.players) {
          // 兼容旧调用（没给 toPlayer）：1v1 里「不是我就是对手」
          recv = this.game.players.filter((p) => p && p !== me)[0] || null;
        }
        const isProvider = !!fromPlayer && fromPlayer === me;
        const isReceiver = !!recv && recv === me;
        return !(isProvider || isReceiver);
      })();
      fly.innerHTML = faceDown ? this.cardBackHTML() : this.cardHTML(card);
      app.appendChild(fly);
      // ★ 飞牌就是这张手牌的「替身」。三种处理，按顺序判定：
      //   ① opts.keepInHand（【火攻】亮牌这类「展示但不离手」）→ 只隐藏，
      //      落地恢复，牌一直在手里；
      //   ② 正常出牌 / 用装备 / 弃牌 → predictHandDeparture()：把真牌从 DOM
      //      摘掉并按「少一张」重排，留下来的牌 FLIP 合拢。摘掉 id 之后会被
      //      render / syncHandDOM 当作「已离手」，所以不会闪回原位；
      //   ③ 摘不掉（无布局环境）→ 退化为隐藏，落地再恢复。
      //   批量弃牌时只有第一张做离手预测，其余牌沿用已经开始的合拢，避免重复位移。
      let hiddenFallback = false;
      if (handCardEl) {
        let detached = false;
        if (!opts.keepInHand && dest !== 'hand' &&
            typeof this.predictHandDeparture === 'function') {
          try { detached = !!this.predictHandDeparture(handCardEl); }
          catch (e) { detached = false; }
        }
        if (!detached && handCardEl.style) {
          handCardEl.style.visibility = 'hidden';
          hiddenFallback = true;
        }
      }

      const start = () => {
        // inline longhand 覆盖 .moving 简写里的 transition-delay:0
        if (opts.delay) fly.style.transitionDelay = opts.delay + 'ms';
        fly.classList.add('moving');
        if (targetRect) {
          fly.style.left = targetRect.left + 'px';
          fly.style.top = targetRect.top + 'px';
          fly.style.width = targetRect.width + 'px';
          fly.style.height = targetRect.height + 'px';
        } else {
          fly.style.left = toLeft + 'px';
          fly.style.top = toTop + 'px';
        }
      };
      // 双帧让浏览器先应用起点样式，再触发 transition
      // （waitTwoFrames 带定时器兜底：rAF 被节流时动画也不会卡在起点）
      this.waitTwoFrames(start);

      // 装备落地前 180ms 让飞牌开始淡出，与装备栏淡入形成「溶接」
      if (dest === 'equip' && typeof SGS.sleep === 'function') {
        SGS.sleep(340).then(() => {
          try { fly.classList.add('landing'); } catch (e) { /* 忽略 */ }
        });
      }

      return new Promise((resolve) => {
        setTimeout(() => {
          arrive();

          // ★ 原牌只在「摘不掉节点」的兜底分支里才需要恢复可见。
          //   正常路径已经把手牌里那张真节点摘掉了（predictHandDeparture），
          //   这里再去改 visibility 没有意义，反而会在客机上演成
          //   「飞牌落地 → 原位闪一下原牌 → 下一秒快照才把它删掉」。
          //   兜底分支也延后一轮 macrotask：那时调用方的 removeCard + render
          //   已经跑完，相同的 data-id 节点被复用 / 移除，恢复才不会露馅。
          if (hiddenFallback && handCardEl && handCardEl.style) {
            const node = handCardEl;
            setTimeout(() => {
              try { node.style.visibility = ''; } catch (e) { /* 节点已移除 */ }
            }, 0);
          }

          // ① 展示区真牌恢复可见（飞牌从头到尾就是它的替身，位置尺寸一致）
          if (showcaseCommitted) {
            try {
              showcaseCommitted.style.visibility = '';
              if (showcaseCommitted.classList) showcaseCommitted.classList.remove('enter');
            } catch (e) { /* 回合结束已清空展示区，忽略 */ }
          }

          // ② 装备落地：onArrive 已经 render / renderEquips 重建了装备栏，
          //    给新槽加一次淡入，避免「飞牌消失 → 文字硬蹦出来」。
          if (dest === 'equip' && opts.slot) {
            try {
              const tp = opts.toPlayer;
              let slotEl = (tp && tp.isHuman)
                ? $('me-equip-' + opts.slot)
                : this.equipSlotEl(tp, opts.slot);
              if (slotEl && slotEl.classList) {
                slotEl.classList.remove('just-mounted');
                void slotEl.offsetWidth;   // 强制重排，连续装同一槽也能重播
                slotEl.classList.add('just-mounted');
                const node = slotEl;
                SGS.sleep(360).then(() => {
                  try { node.classList.remove('just-mounted'); } catch (e) { /* 已重绘 */ }
                });
              }
            } catch (e) { /* 无 DOM 环境忽略 */ }
          }

          try {
            if (fly.parentNode && fly.parentNode.removeChild) fly.parentNode.removeChild(fly);
            else app.removeChild(fly);
          } catch (e) { /* 已移除，忽略 */ }
          resolve();
        }, 520 + (opts.delay || 0)); // 略长于 .45s 过渡；错峰延迟也要算进去
      });
    }

    /**
     * ★「插入手牌」通用动画（玩家自己摸牌 / 顺手牵羊获得牌共用）。
     *
     * 与旧版「一摞背面牌飞进来、落地才展开」不同，这里是真正把牌插进手牌区：
     *   ① FIRST  记下现有手牌每张的屏幕矩形（按 data-id 索引）
     *   ② commit 把新牌加进 player.hand（顺手牵羊由调用方提供，含区域移除）
     *   ③ render + layoutHand → 手牌重排，旧牌到达「该移动到的位置」
     *   ④ FLIP   旧牌先 translate 回旧位置，下一帧过渡回 0 → 平滑让位
     *   ⑤ 新牌真 DOM 先隐藏，用【正面】.fly-card 从 sourceRect 飞到它最终的格子
     *   ⑥ 落地   移除飞牌、显示真牌、清掉 FLIP 内联样式
     * 玩家自己获得牌一律「正面朝上」（不再用牌背）；AI 手牌不可见，不走本方法。
     * 真 DOM 在动画期间只是 visibility:hidden，落地即恢复，不影响点选。
     *
     * @returns {Promise<boolean>} true = 已完成 commit + 动画（调用方别再 push）
     */
    async flipInsertIntoHand(cards, player, game, opts) {
      opts = opts || {};
      const app = $('app');
      const handEl = $('me-hand');
      const canAnimate = app && handEl && game &&
        typeof app.appendChild === 'function' &&
        typeof app.getBoundingClientRect === 'function' &&
        typeof document.createElement === 'function' &&
        typeof document.querySelectorAll === 'function' &&
        typeof this.render === 'function';
      if (!canAnimate || !cards || !cards.length) return false;

      const R = (el) => el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect() : null;
      const list = () => {
        try {
          return Array.prototype.slice.call(
            document.querySelectorAll('#me-hand .card'));
        } catch (e) { return []; }
      };

      // ① FIRST：旧手牌位置
      const firstRects = {};
      list().forEach((el) => {
        const id = el.dataset && el.dataset.id;
        const r = R(el);
        if (id && r && r.width) {
          firstRects[id] = { left: r.left, top: r.top };
        }
      });

      // ② 新牌入场 + 重排（render 末尾已经调过 layoutHand）
      // ★ viewOnly：客机视图由权威快照驱动，状态已经同步好，绝不能在这里
      //   再次 push / render 改视图；只借用本方法的「隐藏真牌 + 从牌堆飞入
      //   最终格子」动画，于是手牌整理与飞牌在同一帧内完成。
      if (!opts.viewOnly) {
        if (typeof opts.commit === 'function') opts.commit();
        else cards.forEach((c) => player.hand.push(c));
      }
      // ★ 本方法下面自己做旧牌 FLIP 让位（还要配合隐藏新牌），
      //   临时抑制 render() 的自动 FLIP，避免同一批 DOM 被 invert 两次。
      if (!opts.viewOnly) {
        this._handFlipSuppress = true;
        try { this.render(game); } finally { this._handFlipSuppress = false; }
      }
      this.layoutHand(this.visibleHand(player.hand).length);

      const newIds = cards.map((c) => String(c.id));
      let after = list();
      const newEls = {};
      after.forEach((el) => {
        const id = el.dataset && el.dataset.id;
        if (id && newIds.indexOf(String(id)) >= 0) newEls[String(id)] = el;
      });
      // ★ viewOnly 的关键兜底：主机给远端摸牌时是【落地之后】才把牌入队，
      //   所以客机收到 fx 时快照里还没有这几张牌，手牌区自然也没有它们的
      //   真 DOM。没有节点就飞不了 —— 这正是「客机得牌飞牌消失」的根因。
      //   这里临时插一张同款预测节点当作替身，动画结束后留在原地等快照
      //   覆盖（syncHandDOM 按 data-id 会复用它），视觉上与主机完全一致。
      if (opts.viewOnly) {
        const missing = cards.filter((c) => !newEls[String(c.id)]);
        if (missing.length) {
          missing.forEach((c) => {
            const holder = document.createElement('div');
            holder.innerHTML = this.cardHTML(c);
            const node = holder.firstElementChild ||
              (holder.children && holder.children[0]) || holder.firstChild;
            if (!node) return;
            // ★ 绝对不要写 node.dataset = node.dataset || {}：
            //   dataset 只有 getter，而 class 方法体是严格模式，
            //   这一句会抛 TypeError，让整个 async 方法静默 reject ——
            //   表现就是「客机得牌完全没有飞牌动画」，且控制台只有一条
            //   没人 catch 的 Promise 拒绝。
            if (node.dataset) node.dataset.predict = '1';
            handEl.appendChild(node);
            newEls[String(c.id)] = node;
          });
          after = list();
          this.layoutHand(this.visibleHand(player.hand).length + missing.length);
        }
      }

      // ③ 起点：展示区中央（摸牌）或目标角色框（顺手牵羊）
      const sr = opts.sourceRect || R($('table-card')) || R(app);

      // ④ FLIP invert：旧牌平滑让位
      const movers = [];
      after.forEach((el) => {
        const id = el.dataset && el.dataset.id;
        const f = id && firstRects[id];
        if (!f || newIds.indexOf(String(id)) >= 0) return;   // 新牌不参与让位
        // ★ 正在飞行中的牌不要参与让位：
        //   它是上一次 flyCard / flipInsertIntoHand 刚插进来、还没落地的牌，
        //   此刻完全看不见，做过渡纯属浪费；更糟的是它会带上本轮 invert 的
        //   transform，导致「上一次飞牌起飞那一帧量到的落点 = 过渡中的旧坐标」，
        //   落地后再弹回真实格子（连摸两张时第一张会向左跳 ~70px）。
        //   判据用 _arriving 登记表（权威）而不是内联 visibility —— 飞行中的
        //   隐藏靠 .fx-arriving 类，内联样式可能被某次重绘清掉。
        const aid = id != null ? String(id) : '';
        if ((el.style && el.style.visibility === 'hidden') ||
            (aid && this._arriving && this._arriving[aid])) return;
        const r = R(el);
        if (!r || !r.width) return;
        const dx = f.left - r.left, dy = f.top - r.top;
        if (Math.abs(dx) < .5 && Math.abs(dy) < .5) return;
        el.style.transition = 'none';
        el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
        el.classList.add('flip-move');
        movers.push(el);
      });

      // ⑤ 新牌：正面克隆飞入自己的最终格子（逐张错开起飞）
      // ★ 量不到真牌矩形时（手牌区刚被清空 / 节点还没布局）按「接在末尾」
      //   估算落点，绝不 return —— 那会变成「客机得牌一张飞牌都没有」。
      const handRect = R(handEl) || { left: 0, top: 0, width: 0, height: 0 };
      const sample = (typeof this.measureHandCard === 'function')
        ? this.measureHandCard() : null;
      const fallbackW = (sample && sample.width) || (sr && sr.width) || 60;
      const fallbackH = (sample && sample.height) || (sr && sr.height) || 84;
      const flies = [];
      cards.forEach((c, i) => {
        const el = newEls[String(c.id)];
        const r = el ? R(el) : null;
        const target = (r && r.width && r.height)
          ? { left: r.left, top: r.top, width: r.width, height: r.height }
          : {
              left: this.handAppendX(fallbackW, handRect),
              top: handRect.top + (handRect.height - fallbackH) / 2,
              width: fallbackW, height: fallbackH
            };
        // ★ 登记为「正在飞入」并打上 .fx-arriving：飞牌期间任何一次重绘
        //   重建出来的节点都会继承隐藏状态（见 syncArrivingMask），
        //   不会在落点位置提前冒出一张真牌。
        this._arriving[String(c.id)] = Date.now();
        if (el && el.classList) el.classList.add('fx-arriving');
        else if (el && el.style) el.style.visibility = 'hidden';
        const fly = document.createElement('div');
        fly.className = 'fly-card drawing';
        fly.style.left = (sr.left + sr.width / 2 - target.width / 2) + 'px';
        fly.style.top = (sr.top + sr.height / 2 - target.height / 2) + 'px';
        fly.style.width = target.width + 'px';
        fly.style.height = target.height + 'px';
        fly.style.zIndex = String(21 + i);
        fly.innerHTML = this.cardHTML(c);      // ★ 正面朝上，不再用牌背
        app.appendChild(fly);
        flies.push({ fly, el, left: target.left, top: target.top,
          delay: (opts.delay || 0) + i * 110 });
      });

      // ⑥ 双 rAF：先让 invert / 起点样式落地，再一起播放
      const start = () => {
        movers.forEach((el) => {
          el.style.transition = 'transform .42s cubic-bezier(.22,.61,.36,1)';
          el.style.transform = 'translate(0,0)';
        });
        flies.forEach((rec) => {
          // ★ 终点（位置与尺寸）在真正起飞这一帧再量一次：客机连摸多张时，
          //   每张牌是一次独立的飞牌调用，后一张入队会让手牌整体重排
          //   （牌宽 / 格子都会变），用调用时量到的旧坐标就会「几张牌叠在
          //   一起再各自弹开」。这里以起飞瞬间的真实格子为准，尺寸变化交给
          //   .fly-card.moving 的 width / height 过渡平滑吃掉。
          if (rec.el && typeof rec.el.getBoundingClientRect === 'function') {
            const nr = rec.el.getBoundingClientRect();
            if (nr && nr.width) {
              rec.left = nr.left; rec.top = nr.top;
              if (nr.height) {
                rec.fly.style.width = nr.width + 'px';
                rec.fly.style.height = nr.height + 'px';
              }
            }
          }
          rec.fly.style.transitionDelay = rec.delay + 'ms';
          rec.fly.classList.add('moving');
          rec.fly.style.left = rec.left + 'px';
          rec.fly.style.top = rec.top + 'px';
        });
      };
      await this.waitTwoFrames(start);

      await SGS.sleep((opts.delay || 0) + (cards.length - 1) * 110 + 520);

      // ⑦ 落地清理：真牌恢复、飞牌移除、FLIP 内联样式清空
      // ★ 恢复必须按 id 覆盖到「当前」节点：飞牌期间若发生过一次 render，
      //   节点已经被换掉了，恢复旧节点等于没恢复（重影就永远留在那里）。
      cards.forEach((c) => { delete this._arriving[String(c.id)]; });
      flies.forEach(({ fly }) => {
        try {
          if (fly.parentNode && fly.parentNode.removeChild) fly.parentNode.removeChild(fly);
          else app.removeChild(fly);
        } catch (e) { /* 已移除 */ }
      });
      this.syncArrivingMask();
      movers.forEach((el) => {
        el.style.transition = '';
        el.style.transform = '';
        el.classList.remove('flip-move');
      });
      return true;
    }

    /**
     * ★【破军】移出游戏过渡动画：牌从目标自己的手牌 / 装备区飞向**目标自己的
     *   角色框**（目标本人视角即右下角角色框），一路缩小并淡出「被收走」。
     *   · 目标本人视角（fromPlayer.isHuman）：正面朝上（自己的牌）；
     *   · 其他角色视角（含联机里非目标座位）：落点仍是目标角色框（类似使用
     *     装备的动画），但一律背面朝上，不展示被移出的牌面；
     *   · holder（徐盛）仅用于回合结束归还的起点，不再决定落点 / 脉冲框；
     *   · opts.entries 与 cards 一一对应（{ zone, zoneKey, faceUp, faceDown }）；
     *   · 无 DOM 动画能力（自测假界面）时直接 resolve。
     * 调用时机：已从原区域取走（状态已移除）但尚未 render，仍能按 id 找到
     *   目标手牌 / 装备槽的旧 DOM 作为起点；找不到则退回目标角色框中央。
     */
    exileCards(cards, fromPlayer, holder, opts) {
      opts = opts || {};
      const list = (cards || []).filter(Boolean);
      const app = $('app');
      const canAnimate = app && typeof app.appendChild === 'function' &&
        typeof app.getBoundingClientRect === 'function' &&
        typeof document.createElement === 'function';
      if (!canAnimate || !list.length) return Promise.resolve();
      if (this.staleFx(fromPlayer) || (holder && this.staleFx(holder))) {
        return Promise.resolve();
      }
      const R = (el) => el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect() : null;
      const sample = (typeof this.measureHandCard === 'function')
        ? this.measureHandCard() : null;
      const w = (sample && sample.width > 10) ? sample.width : 60;
      const h = (sample && sample.height > 10) ? sample.height : 84;
      const entries = Array.isArray(opts.entries) ? opts.entries : [];
      // ★ 目标视角 = 目标本人（本地真人）；只有本人能看到牌面
      const faceVisible = !!(fromPlayer && fromPlayer.isHuman);
      // ★ 落点：目标自己的角色框（不是获得者徐盛的角色框）
      const destEl = this.heroEl(fromPlayer) ||
        $(fromPlayer && fromPlayer.isHuman ? 'me-area' : 'ai-area') || app;
      const dst = R(destEl) || R(app);
      const n = list.length;
      const dstW = Math.max(18, Math.round(w * 0.32));
      const dstH = Math.max(24, Math.round(h * 0.32));
      const baseLeft = dst.left + dst.width / 2 - dstW / 2;
      const baseTop = dst.top + dst.height / 2 - dstH / 2;
      const flies = [];
      list.forEach((card, i) => {
        const entry = entries[i] || {};
        let raw = null;
        let hideSource = null;
        if (fromPlayer && fromPlayer.isHuman) {
          if (entry.zone === 'equip' && entry.zoneKey) {
            raw = R($('me-equip-' + entry.zoneKey)) || R($('me-equip-area'));
          } else if (entry.zone !== 'equip') {
            let elc = null;
            try {
              if (typeof document.querySelector === 'function') {
                elc = document.querySelector('#me-hand .card[data-id="' + card.id + '"]');
              }
            } catch (e) { elc = null; }
            if (elc && elc.style) hideSource = elc;
            raw = R(elc) || R($('me-hand'));
          }
        } else if (entry.zone === 'equip' && entry.zoneKey) {
          // ★ 目标自己的装备槽（军争 8 人按 uiKey 定位，不能写死 #ai-equips）
          raw = R(this.equipSlotEl(fromPlayer, entry.zoneKey));
        }
        let src;
        if (raw && raw.width) {
          src = { left: raw.left + raw.width / 2 - w / 2,
            top: raw.top + raw.height / 2 - h / 2 };
        } else {
          const hr = R(this.heroEl(fromPlayer)) ||
            $(fromPlayer && fromPlayer.isHuman ? 'me-area' : 'ai-area') || app;
          const rr = R(hr) || R(app);
          src = { left: rr.left + rr.width / 2 - w / 2,
            top: rr.top + rr.height / 2 - h / 2 };
        }
        if (hideSource) {
          try { hideSource.style.visibility = 'hidden'; } catch (e) { /* 忽略 */ }
        }
        const backCard = !card || card.type === 'back' || card.category === 'hidden';
        // ★ 目标本人看正面；其他角色视角一律背面朝上（手牌、装备区牌都不例外）
        const useBack = !faceVisible || backCard;
        const fly = document.createElement('div');
        fly.className = 'fly-card exiling';
        fly.style.left = src.left + 'px';
        fly.style.top = src.top + 'px';
        fly.style.width = w + 'px';
        fly.style.height = h + 'px';
        fly.style.zIndex = String(30 + i);
        fly.innerHTML = useBack ? this.cardBackHTML() : this.cardHTML(card);
        app.appendChild(fly);
        const fan = (i - (n - 1) / 2) * Math.max(6, w * 0.16);
        flies.push({
          fly,
          left: baseLeft + fan,
          top: baseTop + (i % 2 ? 2 : 0),
          w: dstW, h: dstH, delay: i * 70
        });
      });
      if (destEl && destEl.classList) destEl.classList.add('exile-hit');
      const start = () => {
        flies.forEach((rec) => {
          if (rec.delay) rec.fly.style.transitionDelay = rec.delay + 'ms';
          rec.fly.classList.add('moving', 'vanish');
          rec.fly.style.left = rec.left + 'px';
          rec.fly.style.top = rec.top + 'px';
          rec.fly.style.width = rec.w + 'px';
          rec.fly.style.height = rec.h + 'px';
        });
      };
      if (typeof this.waitTwoFrames === 'function') this.waitTwoFrames(start);
      else start();
      const total = 640 + (n - 1) * 70;
      return new Promise((resolve) => {
        setTimeout(() => {
          flies.forEach(({ fly }) => {
            try {
              if (fly.parentNode && fly.parentNode.removeChild) fly.parentNode.removeChild(fly);
              else app.removeChild(fly);
            } catch (e) { /* 已移除 */ }
          });
          if (destEl && destEl.classList) {
            try { destEl.classList.remove('exile-hit'); } catch (e) { /* 忽略 */ }
          }
          resolve();
        }, total);
      });
    }

    /**
     * ★【破军】回合结束归还动画：从**原主（目标）自己的角色框**出发回到其手牌
     *   （破军牌一直背面朝上扣置在原主角色框上，归还从这里起飞）：
     *   · 原主是本地真人 → flipInsertIntoHand（与摸牌同款插入手牌动画，
     *     旧牌 FLIP 让位），调用方无需再 push（返回 true）；
     *   · 原主是 AI / 远端 → 牌背叠放飞回其手牌 / 角色框，返回 false 由调用方
     *     在动画结束后入队 + render；
     *   · 客机视图（_netView）只播插入动画，由权威快照同步手牌。
     */
    returnExiledCards(cards, owner, holder, game, opts) {
      opts = opts || {};
      const list = (cards || []).filter(Boolean);
      const app = $('app');
      const canAnimate = app && typeof app.appendChild === 'function' &&
        typeof app.getBoundingClientRect === 'function' &&
        typeof document.createElement === 'function';
      if (!canAnimate || !list.length) return Promise.resolve(false);
      if (this.staleFx(owner) || (holder && this.staleFx(holder))) {
        return Promise.resolve(false);
      }
      game = game || this.game;
      const R = (el) => el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect() : null;
      // ★ 起飞点 = 原主（目标）的角色框（破军牌扣置在那里），不是徐盛的角色框
      const sourceEl = this.heroEl(owner) ||
        $(owner && owner.isHuman ? 'me-area' : 'ai-area') || app;
      const src = R(sourceEl) || R(app);
      const sr = { left: src.left, top: src.top, width: src.width, height: src.height };

      if (owner && owner.isHuman && game &&
          typeof this.flipInsertIntoHand === 'function' &&
          typeof document.querySelectorAll === 'function') {
        if (this._netView) {
          return this.flipInsertIntoHand(list, owner, game, {
            sourceRect: sr, viewOnly: true
          }).then(() => false);
        }
        const commit = () => {
          if (!Array.isArray(owner.hand)) owner.hand = [];
          list.forEach((c) => {
            if (!owner.hand.some((h) => h && String(h.id) === String(c.id))) {
              owner.hand.push(c);
            }
          });
        };
        return this.flipInsertIntoHand(list, owner, game, {
          sourceRect: sr, commit
        }).then((handled) => !!handled);
      }

      // 原主不是本地真人：从原主角色框（扣置处）飞入其手牌 / 角色框（牌背叠放）
      const sample = (typeof this.measureHandCard === 'function')
        ? this.measureHandCard() : null;
      const w = (sample && sample.width > 10) ? sample.width : 60;
      const h = (sample && sample.height > 10) ? sample.height : 84;
      const destEl = this.heroEl(owner) ||
        $(owner && owner.isHuman ? 'me-area' : 'ai-area') || app;
      const dst = R(destEl) || R(app);
      const n = list.length;
      const step = w / 3;
      const startLeft = src.left + src.width / 2 - w / 2;
      const startTop = src.top + src.height / 2 - h / 2;
      const baseLeft = dst.left + dst.width - w - (n - 1) * step;
      const top = dst.top + (dst.height - h) / 2;
      const flies = list.map((card, i) => {
        const fly = document.createElement('div');
        fly.className = 'fly-card returning';
        fly.style.left = startLeft + 'px';
        fly.style.top = startTop + 'px';
        fly.style.width = w + 'px';
        fly.style.height = h + 'px';
        fly.style.zIndex = String(21 + i);
        fly.innerHTML = this.cardBackHTML();
        app.appendChild(fly);
        return { fly, left: baseLeft + i * step, top, delay: i * 90 };
      });
      const start = () => {
        flies.forEach((rec) => {
          rec.fly.style.transitionDelay = rec.delay + 'ms';
          rec.fly.classList.add('moving');
          rec.fly.style.left = rec.left + 'px';
          rec.fly.style.top = rec.top + 'px';
        });
      };
      if (typeof this.waitTwoFrames === 'function') this.waitTwoFrames(start);
      else start();
      return new Promise((resolve) => {
        setTimeout(() => {
          flies.forEach(({ fly }) => {
            try {
              if (fly.parentNode && fly.parentNode.removeChild) fly.parentNode.removeChild(fly);
              else app.removeChild(fly);
            } catch (e) { /* 已移除 */ }
          });
          resolve(false);
        }, 560 + (n - 1) * 90);
      });
    }

    /**
     * 摸牌动画入口（Game.drawCards 调用，签名不变）。
     *  · 玩家自己摸牌 → flipInsertIntoHand：旧牌让位 + 新牌【正面】插入手牌区，
     *    内部已完成 push + render，返回 true 让 drawCards 不再重复入队。
     *  · AI 摸牌 → 手牌不可见，沿用「背面朝上飞向 AI 角色框」的旧动画，
     *    返回 false，牌仍由 drawCards 在 await 之后入队。
     *  · 无 DOM 动画能力（自测假界面）→ 返回 false，直接落地。
     *
     * @returns {Promise<boolean>} 是否已在内部完成入队
     */
    animateDraw(cards, player, game) {
      // ★ 跨局保险：旧局的摸牌链（重开后残留）不许往新界面上动画
      if (this._paused || (game && this.game && game !== this.game)) {
        return Promise.resolve(false);
      }
      const app = $('app');
      const canAnimate = app && typeof app.appendChild === 'function' &&
        typeof app.getBoundingClientRect === 'function' &&
        typeof document.createElement === 'function';
      if (!canAnimate || !cards || !cards.length) return Promise.resolve(false);
      if (player && player.isHuman && game &&
          typeof this.flipInsertIntoHand === 'function') {
        const R = (el) => el && typeof el.getBoundingClientRect === 'function'
          ? el.getBoundingClientRect() : null;
        return this.flipInsertIntoHand(cards, player, game, {
          sourceRect: R($('table-card')) || R(app),
          commit: () => cards.forEach((c) => player.hand.push(c))
        });
      }
      return this.animateDrawToAI(cards, player, game).then(() => false);
    }

    /**
     * AI 摸牌：牌从展示区「背面朝上」叠放飞向 AI 角色框右端（代表不可见手牌）。
     * 一次多张时落点依次递进 1/3 卡宽（后一张盖住前一张 2/3），
     * transition-delay 逐张错开起飞。牌由 Game.drawCards 在本方法返回后入队。
     */
    animateDrawToAI(cards, player, game) {
      const app = $('app');
      const canAnimate = app && typeof app.appendChild === 'function' &&
        typeof app.getBoundingClientRect === 'function' &&
        typeof document.createElement === 'function';
      if (!canAnimate || !cards || !cards.length) return Promise.resolve();

      const R = (el) => el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect() : null;
      const src = R($('table-card')) || R(app);           // 起点：展示区中央
      const destEl = player && player.isHuman
        ? ($('me-hand') || $('me-area'))
        : (this.heroEl(player) || $('ai-area'));           // AI 用角色框代表手牌
      const dest = R(destEl) || R(app);
      if (!src || !src.width || !dest || !dest.width) return Promise.resolve();

      // 卡牌尺寸：优先量取手牌区里真实的卡（空手牌时插探针），否则按 7:5 从目标区高度推导
      let w, h;
      const sample = (player && player.isHuman &&
        typeof this.measureHandCard === 'function') ? this.measureHandCard() : null;
      if (sample && sample.width > 10) {
        w = sample.width; h = sample.height;
      } else {
        h = Math.max(48, Math.min(dest.height * 0.8, 110));
        w = h * 5 / 7;
      }

      const n = cards.length;
      const step = w / 3;                                   // 露出 1/3 → 盖住 2/3
      // ★ 落点：玩家摸牌接在「手牌区最右边那张牌的右边」（与顺手牵羊同一位置）；
      //   AI 没有独立手牌区，仍以其角色框右端代表手牌末尾。
      const baseLeft = player && player.isHuman
        ? this.handAppendX(w, dest)
        : dest.left + dest.width - w - (n - 1) * step;
      const top = dest.top + (dest.height - h) / 2;
      const startLeft = src.left + src.width / 2 - w / 2;
      const startTop = src.top + src.height / 2 - h / 2;
      const back = this.cardBackHTML();                     // 全部背面朝上

      const flies = cards.map((c, i) => {
        const fly = document.createElement('div');
        fly.className = 'fly-card drawing';
        fly.style.left = startLeft + 'px';
        fly.style.top = startTop + 'px';
        fly.style.width = w + 'px';
        fly.style.height = h + 'px';
        fly.style.zIndex = String(21 + i);                  // 后一张盖住前一张
        fly.innerHTML = back;
        app.appendChild(fly);
        return { fly, left: baseLeft + i * step, top: top, delay: i * 110 };
      });

      const start = () => {
        flies.forEach((rec) => {
          // inline longhand 覆盖 .moving 简写里的 transition-delay:0
          rec.fly.style.transitionDelay = rec.delay + 'ms';
          rec.fly.classList.add('moving');
          rec.fly.style.left = rec.left + 'px';
          rec.fly.style.top = rec.top + 'px';
        });
      };
      // 同上：带兜底的双帧，避免 rAF 停摆时飞牌卡在起点
      this.waitTwoFrames(start);

      // 最后一张的延迟 + .45s 过渡 + 余量
      return SGS.sleep((n - 1) * 110 + 520).then(() => {
        flies.forEach(({ fly }) => {
          try {
            if (fly.parentNode && fly.parentNode.removeChild) fly.parentNode.removeChild(fly);
            else app.removeChild(fly);
          } catch (e) { /* 已移除，忽略 */ }
        });
      });
    }

    /* ---------------- 日志 ---------------- */

    log(msg, cls) {
      if (this._paused) return;      // 重开静默期：旧局日志不再写入新记录
      // ★ 技能发动动画：从「XX 发动【技能】」日志里兜底识别，统一播横幅
      try { this.maybeSkillFX(msg, cls); } catch (e) { /* 动画不影响日志 */ }
      const line = document.createElement('div');
      line.className = 'line ' + (cls || '');
      line.textContent = msg;
      const box = $('log');
      box.appendChild(line);
      while (box.children.length > 200) box.removeChild(box.firstChild);
      box.scrollTop = box.scrollHeight;
      // ★ 联机钩子：把牌局记录同步给客机（客机自己不设此钩子）
      if (this.onLog) { try { this.onLog(msg, cls); } catch (e) {} }
    }

    /* ---------------- 操作按钮 ---------------- */

    /**
     * list: [{ label, cls, disabled, onClick, slot }]
     * slot === 'skill' 的按钮进入右下技能按钮位（裸按钮），其余进入操作区（手牌上方、提示下方）。
     * ★ 技能位没有按钮时，补该角色「全部技能」的灰色占位（skillNamesOf 口径），
     *   而不是只补一个场景短名 —— 摸牌 / 出牌飞牌 / 结算动画期间 pending 为 null，
     *   refreshActions() 会走这里，之前只显示「火计」一个按钮就是这么来的。
     *   opts.noSkillPlaceholder 为 true 时留空（调用方已用 pushSkillButtons
     *   显式给出全部按钮，不需要再补一遍）。
     */
    setActions(list, opts) {
      opts = opts || {};
      const box = $('actions');
      const skillBox = $('skill-actions');
      box.innerHTML = '';
      skillBox.innerHTML = '';
      (list || []).forEach((item) => {
        const b = document.createElement('button');
        b.className = 'btn ' + (item.cls || '');
        b.textContent = item.label;
        b.disabled = !!item.disabled;
        if (item.onClick) b.addEventListener('click', item.onClick);
        (item.slot === 'skill' ? skillBox : box).appendChild(b);
      });
      // ★ 技能按钮尺寸与数量无关：全部继承 .btn 默认样式，多个技能只是
      //   在角色框左侧那一列依次竖排，不再按数量切换收紧样式。

      if (!opts.noSkillPlaceholder && skillBox.children.length === 0 && this.game && this.game.human) {
        // ★ 动画 / 等待 / 开局：pending 为 null 时也要列出该角色的全部技能，
        //   全部 disabled + skill-off 灰色占位，与操作界面同一套显示口径。
        skillNamesOf(this.game.human)
          .filter((name) => !isSkillLost(this.game.human, name))
          .forEach((name) => {
          const b = document.createElement('button');
          b.className = 'btn skill skill-off';
          b.textContent = name;
          b.disabled = true;
          skillBox.appendChild(b);
        });
      }
    }

    /**
     * ★ 主公技【黄天】按钮（#huangtian-area / #huangtian-btn）：
     *   仅当真人角色是**其他群势力角色**且场上有存活的主公张角时显示；
     *   可点击要同时满足：当前正停在出牌阶段（pending.mode==='play'）、
     *   本阶段尚未发动过、且手里有【闪】或♠手牌。
     *   按钮位置固定在玩家手牌区右上方，与判定区标记同一行（见 css）。
     */
    syncHuangtianUI(game) {
      if (typeof document === 'undefined' || !document.getElementById) return;
      const area = $('huangtian-area'), btn = $('huangtian-btn');
      if (!area || !btn) return;
      if (!btn._huangtianBound && btn.addEventListener) {
        btn._huangtianBound = true;
        btn.addEventListener('click', () => {
          const pd = this.pending;
          if (!pd || pd.mode !== 'play') return;
          this.invokeSkillAction(pd, 'play', '黄天');
        });
      }
      const g = game || this.game;
      const me = g && g.human;
      let show = false, enabled = false;
      if (g && me && !me.dead && me.char &&
          me.char.faction === '群' && me.char.id !== 'zhangjiao') {
        const lord = (g.players || []).find((p) => p && !p.isDead() &&
          p.char && p.char.id === 'zhangjiao' && SGS.isLord(p));
        if (lord) {
          show = true;
          const pd = this.pending;
          enabled = !!(pd && pd.mode === 'play' && pd.player === me &&
            typeof SGS.canUseSkillAction === 'function' &&
            SGS.canUseSkillAction(me, '黄天', 'play', g));
        }
      }
      if (area.classList) area.classList.toggle('hidden', !show);
      btn.disabled = !enabled;
    }

    /** 根据 pending 状态刷新按钮区 */
    refreshActions() {
      if (this._paused) return;      // 重开静默期：旧局的按钮刷新不生效
      // ★ 读秒与 pending 对齐：所有 waitXxx 建完 pending 都会走到这里，
      //   因此不需要在每个等待方法里各写一遍 startTimer。
      this._syncAskTimer();
      this.syncHuangtianUI();
      const pd = this.pending;
      if (!pd) {
        // ★ 动画期间（摸牌 / 出牌飞牌 / 展示区让位）pending 已清空：
        //   操作区显示「等待中…」，右下技能栏仍由 setActions 列出全部技能灰占位，
        //   不会再退回成「只有一个技能」的旧占位。
        this.setActions([{ label: '等待中…', disabled: true }]);
        return;
      }

      if (pd.mode === 'play') {
        const card = pd.player.hand.find((c) => c.id === pd.selected);
        // 普通出牌只认牌面：杀 / 桃 / 酒 / 锦囊 / 装备可直接用；闪必须走技能按钮转化。
        // 锦囊的目标与距离合法性由 game.js → tricks.js 在点击「使用」后校验。
        // ★【使用】按钮在点击之前就判断可用性，不再「点了才回退」：
        //   杀次数用完 / 本回合已用酒 / 体力已满时用桃，按钮直接变灰。
        //   全部实时读角色钩子与状态，装备变化或回血后会自动恢复。
        // ★【杀】没有合法目标（距离不够 / 只剩自己）时也置灰：点进去只会
        //   打开一个没有可点目标的选目标界面，白让玩家再点一次取消。
        const shaTargetOk = card && SGS.Cards.isSha(card.type) && pd.game &&
          typeof pd.game.listTargets === 'function'
          ? pd.game.listTargets(pd.player, { type: 'sha' }, 'sha').length > 0
          : true;
        const shaOk = card && SGS.Cards.isSha(card.type)
          ? (pd.player.canPlaySha() && shaTargetOk) : true;
        const jiuOk = card && card.type === 'jiu' ? !pd.player.jiuUsed : true;
        const taoOk = card && card.type === 'tao'
          ? pd.player.hp < pd.player.maxHp : true;
        // ★【无懈可击】是响应专用锦囊：只有存在正在结算、可被抵消的
        //   目标锦囊牌时才能打出。出牌阶段没有目标锦囊牌 → 【使用】按钮
        //   直接灰掉，不再「点了才回退」。技能按钮（如【渐营】把这张牌
        //   当基本牌）由 pushSkillButtons 独立判断，不受这里影响。
        const wuxieOk = isResponseOnly(card) ? hasWuXieTarget(pd) : true;
        // ★ 锦囊：当前没有合法目标（顺手牵羊距离不够 / 对手无牌可拆 /
        //   借刀杀人场上没有武器…）时同样直接置灰。判据就是规则层的
        //   Tricks.canUse（纯函数），保证「按钮能不能点」与「点了会不会被拒」
        //   用的是同一套条件。
        const trickOk = !(card && SGS.Cards.isTrick(card.type)) ? true
          : (pd.game && SGS.Tricks && typeof SGS.Tricks.canUse === 'function'
            ? !!SGS.Tricks.canUse(pd.game, pd.player, card).ok : true);
        // ★【闪电】同一角色判定区只能有一张：已有闪电时【使用】按钮直接置灰，
        //   不再等点了以后由 rules 层拒绝（规则层仍保留复核）。
        const shandianDup = !!(card && card.type === 'shandian' &&
          ((pd.player && pd.player.delayed) || []).some((d) => d && d.type === 'shandian'));
        const basicUsable = !!card && shaOk && jiuOk && taoOk && wuxieOk &&
          trickOk && !shandianDup && (
          SGS.Cards.isSha(card.type) || card.type === 'tao' || card.type === 'jiu' ||
          SGS.Cards.isTrick(card.type) || SGS.Cards.isEquip(card.type)
        );
        const list = [
          {
            label: card ? '使用【' + card.name + '】' : '使用选中牌',
            cls: 'primary',
            disabled: !basicUsable,
            onClick: () => this.finish({ type: 'use', card: card })
          }
        ];
        // ★【铁索连环】重铸：弃置此牌并摸一张牌，不算使用它
        if (card && card.type === 'tiesuolianhuan') {
          list.push({
            label: '重铸【铁索连环】',
            onClick: () => this.finish({ type: 'reforge', card: card })
          });
        } else if (card && pd.player) {
          // ★【连环】：♣ 牌可直接当【铁索连环】重铸（装备区素材另走技能按钮）
          const cv = ((pd.player.skill && pd.player.skill.conversions) || []).find((c) =>
            c.reforge && c.to === 'tiesuolianhuan' &&
            (c.scenes || ['play']).indexOf('play') >= 0 &&
            SGS.Cards.matchesFrom(card, c.from) &&
            typeof pd.player.canUseAsType === 'function' &&
            pd.player.canUseAsType(card, c.to)
          );
          if (cv) {
            list.push({
              label: '重铸【铁索连环】',
              onClick: () => this.finish({
                type: 'reforge', card: card, viaSkill: true,
                conversion: cv, scene: 'play'
              })
            });
          }
        }
        // ★ 全部技能按钮：可发动的可点，被动 / 条件不满足的灰色占位
        pushSkillButtons(list, this, pd, 'play', null);
        list.push({ label: '结束出牌', onClick: () => this.finish({ type: 'end' }) });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'respond') {
        // ★ 不再先弹「是否使用闪」：一进入就直接可选手牌，点【使用【X】】确认。
        //   need 由发起方决定：杀/万箭齐发要【闪】，南蛮入侵/决斗要【杀】。
        const need = pd.respondNeed || 'shan';
        const needName = SGS.Cards.nameOf(need);
        const list = [
          {
            label: respondAction(need),
            cls: 'primary',
            disabled: !pd.selected,
            onClick: () => this.confirmRespond()
          }
        ];
        pushSkillButtons(list, this, pd, 'respond', need);
        list.push({ label: '不出【' + needName + '】', onClick: () => this.finish(null) });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'target') {
        // ★ 选目标期间技能不能中途发动，但全部技能按钮仍完整展示（灰色占位）
        //   ★ noCancel：强制选择（如【狂魔】「狂」角色死亡后必须重新指定）不显示取消
        const list = [];
        if (!pd.noCancel) {
          list.push({ label: pd.cancelLabel ||
            '取消选择目标', onClick: () => this.finish(null) });
        }
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'trick') {
        // ★ 提示只保留目标牌区面板里那一条（#tp-hint）：面板自己会用
        //   pd.customHint 覆盖默认文案，操作区不再重复放一条灰色说明按钮。
        //   确认按钮仍在面板内部。
        const list = [];
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'wugu') {
        // 五谷丰登：选牌面板里点一下即取，操作区只放提示
        const list = [{ label: '【五谷丰登】请在上方点选一张牌', disabled: true }];
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'peek') {
        // ★【火计·火攻】：查看目标手牌，选一张展示；确认按钮与【使用牌】
        //   同处操作区（手牌上方），右下仍完整列出全部技能（此刻全为灰色占位）。
        const list = [
          {
            label: pd.selected ? '展示所选牌' : '请点选一张牌展示',
            cls: 'primary', disabled: !pd.selected,
            onClick: () => this.confirmPeek()
          },
          { label: '取消', onClick: () => this.finish(null) }
        ];
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'chainTargets') {
        // 铁索连环：目标可逐个点选，选够 1 名后即可确认
        const n = (pd.picked || []).length;
        const list = [
          {
            label: '确认（' + n + '/' +
              ((pd.min || 1) === (pd.max || 2) ? pd.max : (pd.min + '~' + pd.max)) + '）',
            cls: 'primary',
            disabled: n < (pd.min || 1),
            onClick: () => this.confirmChainTargets()
          }
        ];
        if (!pd.noCancel) list.push({ label: '取消', onClick: () => this.finish(null) });
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'wuxie') {
        // ★ 无懈可击：目标数 >=2 的锦囊才提供第三个「本轮不使用」按钮，
        //   避免单体锦囊多一个毫无用处的选项。
        // ★ 手里连一张真【无懈可击】都没有时，这个按钮也直接灰掉
        //   （点进去只会打开一个空选牌界面）；技能转化按钮由
        //   pushSkillButtons 独立判断，【龙魂】♠ /【看破】黑牌仍可点。
        const hasRealWuXie = (pd.player.hand || [])
          .some((c) => c.type === 'wuxiekeji');
        const actions = [{
          label: '使用【无懈可击】', cls: 'primary',
          disabled: !hasRealWuXie,
          onClick: () => this.pickWuXieCard()
        }, { label: '不使用', onClick: () => this.finish(null) }];
        if (pd.allowOptOut) {
          actions.push({ label: '本轮不使用无懈可击', onClick: () => this.finish('optOut') });
        }
        // ★【龙魂】♠ /【看破】黑牌当【无懈可击】：与「使用【无懈可击】」
        //   并列；其余技能（火计 / 八阵…）在此场景一律灰色占位。
        pushSkillButtons(actions, this, pd, 'wuxie', 'wuxiekeji');
        this.setActions(actions, { noSkillPlaceholder: true });

      } else if (pd.mode === 'choice') {
        // ★ 二选一（如【雌雄双股剑】由目标选「弃手牌 / 令对方摸牌」）
        //   按钮一次性构造，避免多次 setActions 相互清空。
        //   ★ cancelLabel（如【烈誓】的首个选择）：多一个「取消」，
        //     选中它 = 放弃这次技能（尚未结算任何一项）。
        // ★ asCards：选项显示在手牌区（牌面），操作区只保留「确认当前
        //   选中牌」与「取消」（非锁定技如渐营 / 锦织要能取消）。
        const list = [];
        if (pd.asCards) {
          const idx = (pd.optionCards || []).findIndex((c) => c.id === pd.selected);
          const sel = idx >= 0 ? pd.choices[idx] : null;
          list.push({
            label: sel ? sel.label : '请在手牌区选择一张牌',
            cls: 'primary',
            disabled: !sel || !!sel.disabled,
            onClick: () => { if (sel && !sel.disabled) this.finish(sel.value); }
          });
          if (pd.cancelLabel) {
            list.push({ label: pd.cancelLabel, onClick: () => this.finish(null) });
          }
        } else {
          (pd.choices || []).forEach((c, i) => {
            list.push({
              label: c.label,
              cls: i === 0 ? 'primary' : '',
              // ★【渐营】六选一：当前条件下不可转化的选项直接置灰
              disabled: !!c.disabled,
              onClick: () => this.finish(c.value)
            });
          });
          if (pd.cancelLabel) {
            list.push({ label: pd.cancelLabel, onClick: () => this.finish(null) });
          }
        }
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'optional') {
        // 「可以」类装备技能：询问是否发动，两个按钮都在操作区（手牌上方）。
        // 右下仍完整列出全部技能，但此刻不能中途发动，统一灰色占位。
        const list = [
          {
            label: pd.yes || ('发动【' + pd.optName + '】'),
            cls: 'primary',
            onClick: () => this.finish(true)
          },
          { label: pd.no || '不发动', onClick: () => this.finish(false) }
        ];
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'zhangba') {
        // 【丈八蛇矛】：确认按钮与正常使用牌同处操作区（手牌上方）。
        // 出牌阶段当【杀】使用要看次数；响应阶段只是「打出」杀，不受限。
        const zbShaOk = pd.zhangbaScene === 'play' ? pd.player.canPlaySha() : true;
        const list = [
          {
            label: '丈八蛇矛',
            cls: 'primary',
            disabled: pd.selected.length !== 2 || !zbShaOk,
            onClick: () => this.confirmZhangba()
          },
          { label: '取消', onClick: () => this.cancelZhangba() }
        ];
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'skill') {
        const conv = pd.conversion;
        const picked = Array.isArray(pd.cards) ? pd.cards.length
          : (pd.card ? 1 : 0);
        // ★ 转化的【杀】同样受出杀次数限制、【桃】满血不可用：
        //   与出牌阶段【使用】按钮共用同一套判断，避免「点进去确认时才被拒」。
        //   响应 / 无懈场景打出的【杀】不算「使用」，不受次数限制。
        const usable = picked > 0 &&
          conversionUsable(pd.player, conv, pd.scene, !!pd.noShaCount);
        // 确认发动与「使用【杀】」同处操作区（手牌上方）；右下仍完整展示
        // 全部技能，但这次转化进行中不能中途改发动，统一灰色占位。
        // ★ 两张同花色转化时按钮标出张数，避免「选了 2 张却没确认感」。
        const list = [
          {
            label: (pd.skillName || skillButtonName(pd.skill, pd.scene)) +
              (picked > 1 ? '（' + picked + '张）' : ''),
            cls: 'primary',
            disabled: !usable,
            onClick: () => this.confirmSkill()
          }
        ];
        // ★【连环】♣ 牌（含装备区的牌）当【铁索连环】重铸
        if (usable && conv && conv.reforge && conv.to === 'tiesuolianhuan' && pd.card) {
          list.push({
            label: '重铸【铁索连环】',
            onClick: () => this.finish({
              type: 'reforge', card: pd.card, viaSkill: true,
              conversion: conv, scene: pd.scene
            })
          });
        }
        list.push({ label: '取消', onClick: () => this.cancelSkill() });
        pushSkillButtons(list, this, pd, pd.scene, pd.respondNeed,
          { forceDisabled: true, noShaCount: !!pd.noShaCount });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'discard') {
        const list = [
          {
            label: '确认弃牌（' + pd.selected.length + '/' + pd.need + '）',
            cls: 'primary',
            disabled: pd.selected.length !== pd.need,
            onClick: () => this.finish(pd.selected.slice())
          }
        ];
        pushSkillButtons(list, this, pd, 'play', null, { forceDisabled: true });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'pick') {
        // ★ 手牌区默认选牌：确认 / 取消按钮与出牌、弃牌同在手牌上方操作区。
        //   allowEquip 时装备区点击也算入总数；结算顺序 = 手牌点击顺序 → 装备点击顺序。
        const equipIds = pd.allowEquip && Array.isArray(pd.equipSelected)
          ? pd.equipSelected.slice() : [];
        const count = pd.selected.length + equipIds.length;
        const minPick = pd.minPick || pd.need;
        const maxPick = pd.maxPick || pd.need;
        // ★ 变长选牌（minPick < maxPick）：显示「已选 n（至少 m 张）」，
        //   选到 m 张即可确认，最多 maxPick 张。
        const countText = minPick !== maxPick
          ? '（已选 ' + count + '，至少 ' + minPick + ' 张）'
          : (pd.need > 1 ? '（' + count + '/' + pd.need + '）' : '');
        const list = [{
          label: (pd.confirmLabel || '确认') + countText,
          cls: 'primary',
          disabled: count < minPick || count > maxPick,
          onClick: () => {
            const ids = pd.selected.slice().concat(equipIds);
            this.finish(maxPick === 1 ? (ids[0] || null) : ids);
          }
        }];
        if (pd.cancelLabel) {
          list.push({ label: pd.cancelLabel, onClick: () => this.finish(null) });
        } else {
          // ★ 防死局兜底：候选牌凑不满 need 时（手牌为空 / 全被 filter 排除），
          //   【确认】永远点不亮，再没有取消就彻底卡住（雌雄双股剑无手牌
          //   就是这个症状）。这里自动补一个「取消」，各调用方都按 null 处理。
          const eqCards = (pd.allowEquip && pd.player && pd.player.equips)
            ? Object.keys(pd.player.equips)
              .map((k) => pd.player.equips[k]).filter(Boolean)
            : [];
          const okCard = (c) => !!c && (!pd.pickFilter || pd.pickFilter(c, pd));
          const okCount = (pd.player.hand || []).filter(okCard).length +
            eqCards.filter(okCard).length;
          if (okCount < (pd.minPick || pd.need)) {
            list.push({ label: '取消', onClick: () => this.finish(null) });
          }
        }
        // ★ 全部技能按钮：青龙偃月刀追加杀界面按 qinglong 场景判断
        //   （龙魂 ♦→火杀、龙胆 闪→杀、渐营 当基本牌…可点，其余灰色占位）；
        //   其它普通选牌界面（火攻 / 贯石斧等）不能中途发动技能，全部灰色占位。
        //   始终 noSkillPlaceholder，避免额外补一个同名禁用占位。
        pushSkillButtons(list, this, pd,
          pd.skillScene || 'play', pd.skillNeed || null,
          { forceDisabled: !pd.skillNeed, noShaCount: !!pd.skillNoShaCount });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'brink') {
        // ★ 濒死时不再自动替玩家挑第一张：手里有多张【桃】/【酒】时，
        //   由玩家在手牌区点选具体哪一张，再点【使用】确认自救。
        //   酒在这里不受「每回合限一次」约束（由 game.brink 循环处理）。
        const saves = pd.saves || (pd.tao ? [pd.tao] : []);
        const chosen = saves.find((c) => c.id === pd.selected) || null;
        const list = [{
          label: chosen ? '使用【' + chosen.name + '】自救' : '使用选中的【桃】/【酒】自救',
          cls: 'primary',
          disabled: !chosen,
          onClick: () => { if (chosen) this.finish(chosen); }
        }];
        // ★【龙魂】♥ 当【桃】：濒死时同样必须点技能按钮发动，
        //   不混进普通【桃】/【酒】的选牌里；其余技能灰色占位。
        pushSkillButtons(list, this, pd, 'brink', 'tao');
        list.push({ label: '放弃', onClick: () => this.finish(null) });
        this.setActions(list, { noSkillPlaceholder: true });

      } else if (pd.mode === 'reveal') {
        // 亮牌多选（【称象】）：面板底部有【获得 / 不获得】，但操作区也保留
        // 同一组按钮 —— 面板可能被联机 fx / 快照收起，只靠面板会让这一问
        // 永远答不了（客机卡死）。两个入口走同一个 finish()。
        const sel = pd.selected || [];
        const chosen = (pd.cards || []).filter((c) => sel.indexOf(c.id) >= 0);
        const over = this.sumPoints(chosen) > pd.limit;
        this.setActions([
          {
            label: '获得' + (sel.length ? '（' + sel.length + ' 张）' : ''),
            cls: 'primary',
            disabled: over,
            onClick: () => this.finish(sel.slice())
          },
          { label: '不获得', onClick: () => this.finish([]) }
        ], { noSkillPlaceholder: true });
      }
    }

    /* ---------------- 「可以」类主动技能按钮 ---------------- */

    /**
     * ★ 一次性主动技按钮（当前只有【涅槃】）：不进入选牌转化流程，
     * 直接把 {type:'skillAction'} 回传给 Game（出牌阶段 / 濒死都走同一个
     * 入口）。规则层会复核场景与「每局一次」，重复点击不会再生效。
     */
    invokeSkillAction(pd, scene, name) {
      if (!pd || !pd.player) return;
      // ★ 第 4 参把 game 交给 usable()：技能按钮的可发动性要看场况
      //   （【剑合】需要「还有没被指定过的目标」等）。漏传就是
      //   「按钮明明亮着、点下去却说此刻无法发动」。
      if (!SGS.canUseSkillAction(pd.player, name, scene, this.game)) {
        // ★ 兜底：面板渲染与点击之间状态变了（联机客机看到的是主机快照，
        //   极端点下去时主机那边已经用掉）—— 不要静默吞掉，写一行提示，
        //   免得玩家以为「点了没反应 = 卡住了」。
        if (SGS.log) SGS.log('【' + name + '】此刻无法发动。', 'warn');
        return;
      }
      this.finish({ type: 'skillAction', name: name, scene: scene });
    }

    /** ① 点技能按钮：进入「选牌 → 转化」流程。skillName 是点的那一个技能 */
    openSkill(pd, scene, skillName) {
      const skill = activeSkill(pd.player);
      if (!skill) return;
      pd.skillName = skillName || skillButtonName(skill, scene);
      pd.prevMode = pd.mode;
      pd.prevSelected = pd.selected;
      pd.scene = scene;
      // ★ 出牌阶段不按牌型过滤，列出该角色全部主动转化方向
      //   （龙魂 杀/桃、火计 火攻、渐营 任意基本牌…）；响应按本次索要的牌过滤；
      //   濒死固定要【桃】，无懈响应固定要【无懈可击】。
      // ★ play 场景保留外部已设的 respondNeed（青龙追加杀是 ['sha','basic']），
      //   普通出牌阶段没有这个字段，仍为 null（列出全部主动转化方向）。
      pd.respondNeed = scene === 'play' ? (pd.respondNeed || null)
        : scene === 'brink' ? 'tao'
        : scene === 'wuxie' ? 'wuxiekeji'
        : (pd.respondNeed || 'shan');
      pd.noShaCount = !!pd.skillNoShaCount;
      pd.skill = skill;
      pd.mode = 'skill';
      pd.selected = null;
      pd.card = null;
      pd.cards = [];
      pd.conversion = null;

      // 可转化的牌在技能选牌模式下会高亮、其余置灰；引导里列出全部方向，
      // 【龙魂】这类按花色多方向转化的技能也能一眼看懂该选哪张牌。
      const dirs = conversionsFor(pd.player, scene, pd.respondNeed, pd.skillName);
      const dirText = dirs
        .map((c) => c.label || ('当【' + SGS.Cards.nameOf(c.to) + '】'))
        .join(' / ');
      const btnName = pd.skillName || skillButtonName(skill, scene);
      // ★ 素材范围必须与技能实际可选的区域一致（用户要求「牌」与「手牌」分清）：
      //   全部方向都标了 handOnly（如【破竹】）→ 只说「一张手牌」；
      //   其余技能描述写「一张牌」→ 手牌 + 装备区都能选，明确写出来。
      const handOnly = dirs.length > 0 && dirs.every((c) => c.handOnly);
      // ★ 至多两张同花色（【龙魂】）：文案写「同花色的 1~2 张牌」
      const multi = dirs.some((c) => (c.maxCards || 1) > 1);
      const srcText = handOnly
        ? (multi ? '至多两张同花色的手牌' : '一张手牌')
        : (multi ? '至多两张同花色的牌（手牌或装备区）' : '一张牌（手牌或装备区）');
      this.setHint('点选' + srcText + '发动「' + btnName + '」' +
        (dirText ? '（' + dirText + '）' : '') +
        '，再点下方操作区的「' + btnName + '」确认。');
      this.refreshActions();
      this.render(pd.game);
    }

    /**
     * ★ 技能选牌模式下点一张牌（手牌 / 装备区共用同一套规则）。
     *   · 缺省 maxCards=1：老行为 —— 点一张选中，再点同一张取消。
     *   · maxCards>1（【龙魂】「至多两张花色相同」）：
     *       点已选的牌 → 取消它；
     *       还没选 → 选中这张；
     *       花色不同 → 整批换成这张重新开始；
     *       已满额 → 拒绝（由调用方提示）。
     * @returns {'ok'|'full'}
     */
    skillPickCard(pd, card, conv) {
      const max = (conv && conv.maxCards) || 1;
      if (max <= 1) {
        const same = !!(pd.card && pd.card.id === card.id);
        pd.card = same ? null : card;
        pd.conversion = same ? null : conv;
        pd.cards = pd.card ? [pd.card] : [];
        pd.selected = pd.card ? card.id : null;
        return 'ok';
      }
      const arr = Array.isArray(pd.cards) ? pd.cards.slice() : [];
      const i = arr.findIndex((c) => c.id === card.id);
      if (i >= 0) {
        arr.splice(i, 1);
      } else if (!arr.length) {
        arr.push(card);
      } else if (pd.conversion &&
                 !SGS.Cards.matchesFrom(card, pd.conversion.from)) {
        // 花色不同：直接换成这一张（比报错更顺手，等于重新开始选）
        arr.length = 0;
        arr.push(card);
      } else if (arr.length >= max) {
        return 'full';
      } else {
        arr.push(card);
      }
      pd.cards = arr;
      pd.card = arr[0] || null;
      pd.conversion = arr.length ? (conv || pd.conversion) : null;
      pd.selected = arr.map((c) => c.id);
      return 'ok';
    }

    /** 技能选牌模式下的引导文案（含「还可以再选一张」的提示） */
    skillPickHint(pd, btnName) {
      // ★ 技能名一律以「当前点开的那一个」为准：杜预的【破竹】是【昭讨】
      //   觉醒后获得的派生技，角色的 sk.name 仍是「三陈」，用
      //   skillNameFor 会把引导词写成「点选牌发动【三陈】」。
      const name = btnName ||
        pd.skillName ||
        (pd.conversion && pd.conversion.skill) ||
        SGS.skillNameFor(pd.player, pd.scene) ||
        (pd.skill && pd.skill.name) || '';
      const cards = Array.isArray(pd.cards) ? pd.cards : [];
      const max = (pd.conversion && pd.conversion.maxCards) || 1;
      if (!cards.length) {
        return '点选牌发动【' + name + '】，再点下方操作区的【' + name + '】确认。';
      }
      const suitName = { '\u2665': '♥', '\u2666': '♦',
        '\u2663': '♣', '\u2660': '♠' }[cards[0].suit] || '';
      if (max > 1 && cards.length < max) {
        return '已选 ' + cards.length + ' 张（' + suitName +
          '），可再点一张同花色的牌，或点【' + name + '】确认发动。';
      }
      return '已选 ' + cards.length + ' 张，点下方操作区的【' + name + '】确认发动。';
    }

    /** 技能选牌模式下这张牌此刻能否点（多选时只放行同花色 / 已选的牌） */
    skillCardUsable(pd, card) {
      const conv = findConversion(pd.player, card, pd.scene, pd.respondNeed, pd.skillName);
      if (!conv) return false;
      const chosen = pd.conversion;
      const cards = Array.isArray(pd.cards) ? pd.cards : [];
      if (chosen && (chosen.maxCards || 1) > 1 && cards.length) {
        if (cards.length >= chosen.maxCards &&
            !cards.some((c) => c.id === card.id)) return false;
        return SGS.Cards.matchesFrom(card, chosen.from);
      }
      return true;
    }

    /** ③ 确认发动：按场景回传给主循环 */
    confirmSkill() {
      const pd = this.pending;
      if (!pd || !pd.conversion || !(pd.card || (pd.cards && pd.cards.length))) return;
      // ★ 与按钮置灰同一套口径再复核一次（出杀次数 / 满血桃）
      if (!conversionUsable(pd.player, pd.conversion, pd.scene, !!pd.noShaCount)) {
        this.log('这张牌当前不能发动该转化。', 'warn');
        this.refreshActions();
        return;
      }
      const cards = Array.isArray(pd.cards) ? pd.cards.slice() : [];
      // ★ 两张同花色（【龙魂】）：牌面全部带回去，由 Game.usePairConversion
      //   统一离手 / 结算；单张仍走老的 { card } 约定，其余场景零影响。
      const payload = cards.length > 1
        ? {
          cards: cards, viaSkill: true,
          conversion: pd.conversion, scene: pd.scene
        }
        : {
          card: pd.card || cards[0], viaSkill: true,
          conversion: pd.conversion, scene: pd.scene
        };
      this.finish(pd.scene === 'play' ? Object.assign({ type: 'use' }, payload) : payload);
    }

    /** 取消：回到进入技能按钮之前的交互状态 */
    cancelSkill() {
      const pd = this.pending;
      if (!pd) return;
      pd.mode = pd.prevMode;
      pd.selected = pd.prevSelected;
      pd.conversion = null;
      pd.card = null;
      pd.cards = [];
      let hint;
      if (pd.mode === 'respond') {
        hint = respondHint(pd.player, pd.respondNeed, pd.respondReason, pd.selected);
      } else if (pd.mode === 'brink') {
        hint = '你已濒死！点选真【桃】/【酒】，或点技能按钮用手牌/装备区的「牌」转化当【桃】。';
      } else if (pd.mode === 'wuxie') {
        // 取消技能选牌后恢复外层那条明确的无懈链提示，不退回笼统文案
        hint = pd.hintText ||
          '【无懈可击】：使用【无懈可击】，或点技能按钮用其他牌当【无懈可击】。';
      } else if (pd.mode === 'pick' && pd.hintText) {
        // ★ 从【青龙偃月刀】选牌界面点技能再取消：回到那条追加杀引导，
        //   不要错误地显示「出牌阶段」或「响应」文案。
        hint = pd.hintText;
      } else {
        hint = '出牌阶段：点选手牌 → 【使用】；或点【结束出牌】。';
      }
      this.setHint(hint);
      this.refreshActions();
      this.render(pd.game);
    }

    /* ---------------- 【丈八蛇矛】主动转化（点装备区武器栏触发） ---------------- */

    /**
     * 装备栏点击分发：
     *   · 技能选牌模式 → 把该槽的装备牌选作「牌」转化素材（见下方分支）
     *   · 多选模式（贯石斧等）→ 参与手牌 + 装备区混合选取
     *   · 装着【丈八蛇矛】且出牌 / 被索要【杀】→ 进入两张手牌的转化流程
     */
    onEquipSlotClick(slotKey) {
      const pd = this.pending;
      if (!pd || !pd.game) return;

      // ★「牌」= 手牌 + 装备区：技能选牌模式下点装备栏，把已装上的牌
      //   选为转化素材（【龙魂】/【渐营】/【火计】/【看破】等）。
      //   与点手牌完全一致：再点一次取消，确认按钮在操作区（提示下方）。
      if (pd.mode === 'skill' && pd.player === pd.game.human) {
        const card = pd.player.equips && pd.player.equips[slotKey];
        if (!card) return;
        const conv = findConversion(pd.player, card, pd.scene, pd.respondNeed, pd.skillName);
        if (!conv) {
          this.log('这张装备牌不能用于当前转化。', 'warn');
          return;
        }
        if (this.skillPickCard(pd, card, conv) === 'full') {
          this.log('最多只能选 ' + conv.maxCards + ' 张同花色的牌。', 'warn');
          return;
        }
        pd.justPicked = card.id;
        this.setHint(this.skillPickHint(pd));
        this.refreshActions();
        this.render(pd.game);
        return;
      }

      // ★ 贯石斧：手牌 + 装备区多选时，装备栏直接参与选取
      if (pd.mode === 'pick' && pd.allowEquip && pd.player === pd.game.human) {
        const card = pd.player.equips && pd.player.equips[slotKey];
        if (!card) return;
        // ★ 通用选牌过滤器对装备栏同样生效（如【锦织】本次弃牌须同色）
        if (pd.pickFilter && !pd.pickFilter(card, pd)) {
          this.log(pd.rejectHint || '这张牌不能用于当前选择。', 'warn');
          return;
        }
        const arr = Array.isArray(pd.equipSelected) ? pd.equipSelected : [];
        const i = arr.indexOf(card.id);
        const total = pd.selected.length + arr.length;
        const maxPick = pd.maxPick || pd.need;
        if (i >= 0) arr.splice(i, 1);
        else if (total < maxPick) {
          arr.push(card.id);
          if (maxPick === 1) pd.selected = [];
        } else { this.log('最多只能选 ' + maxPick + ' 张。', 'warn'); return; }
        pd.equipSelected = arr;
        pd.justPicked = card.id;
        this.refreshActions();
        this.render(pd.game);
        return;
      }

      if (slotKey !== 'weapon') return;
      const me = pd.player;
      if (!me || !SGS.Equipment || !SGS.Equipment.hasZhangba(me)) return;
      if (!(pd.mode === 'play' ||
            (pd.mode === 'respond' && pd.respondNeed === 'sha'))) return;
      if (me.hand.length < 2) {
        this.log('【丈八蛇矛】需要至少两张手牌。', 'warn');
        return;
      }
      if (pd.mode === 'play' && !me.canPlaySha()) {
        this.log('本回合【杀】的使用次数已用完。', 'warn');
        return;
      }
      this.openZhangba(pd, pd.mode === 'play' ? 'play' : 'respond');
    }

    /** 进入「选两张手牌当【杀】」模式，沿用统一 sel / picked 上浮动画 */
    openZhangba(pd, scene) {
      pd.prevMode = pd.mode;
      pd.prevSelected = pd.selected;
      pd.zhangbaScene = scene;
      pd.mode = 'zhangba';
      pd.selected = [];
      pd.justPicked = null;
      this.setHint('【丈八蛇矛】：点选两张手牌当【杀】' +
        (scene === 'play' ? '使用' : '打出') +
        '，再点下方操作区的【丈八蛇矛】确认。');
      this.refreshActions();
      this.render(pd.game);
    }

    /** 确认发动：出牌阶段回传 {type:'use', zhangba:true, cards}，响应阶段回传响应对象 */
    confirmZhangba() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'zhangba' || pd.selected.length !== 2) return;
      const cards = pd.selected
        .map((id) => pd.player.hand.find((c) => c.id === id))
        .filter(Boolean);
      if (cards.length !== 2) return;
      this.finish(pd.zhangbaScene === 'play'
        ? { type: 'use', zhangba: true, cards: cards }
        : { zhangba: true, cards: cards, viaSkill: true, scene: 'respond' });
    }

    /** 取消：回到进入前的 play / respond 状态 */
    cancelZhangba() {
      const pd = this.pending;
      if (!pd) return;
      pd.mode = pd.prevMode;
      pd.selected = pd.prevSelected || null;
      pd.justPicked = null;
      this.setHint(pd.mode === 'respond'
        ? respondHint(pd.player, pd.respondNeed, pd.respondReason, pd.selected)
        : '出牌阶段：点选手牌 → 【使用】；或点【结束出牌】。');
      this.refreshActions();
      this.render(pd.game);
    }

    /* ---------------- 手牌点击分发 ---------------- */

    onCardClick(id) {
      // ★ 刚拖动排序完：这一次 click 只是 pointerup 的尾巴，不能当成选牌
      if (this._dragSuppressUntil && Date.now() < this._dragSuppressUntil) return;
      const pd = this.pending;
      // ★ 选项以卡牌形式显示在手牌区（百出 / 奇策 / 渐营 / 锦织）：
      //   点选项牌 = 选中 / 取消选中，操作区确认按钮执行。
      if (pd && pd.mode === 'choice' && pd.asCards) {
        const idx = (pd.optionCards || []).findIndex((c) => c.id === id);
        if (idx < 0) return;
        const ch = pd.choices[idx];
        if (!ch) return;
        if (ch.disabled) {
          this.log(pd.rejectHint || '这一项当前无法选择。', 'warn');
          return;
        }
        pd.selected = (pd.selected === id) ? null : id;
        const nm = (pd.optionCards[idx] && pd.optionCards[idx].name) || ch.label || '';
        this.setHint(pd.selected
          ? '已选中【' + nm + '】，点下方操作区确认。'
          : (pd.desc || '请在手牌区选择一张牌，再点下方操作区确认。'));
        this.render(pd.game);
        this.refreshActions();
        return;
      }
      // 目标选择 / 目标牌区选牌时，玩家自己的手牌不参与交互
      if (!pd || pd.mode === 'target' ||
          pd.mode === 'trick' || pd.mode === 'wugu' || pd.mode === 'peek' ||
          pd.mode === 'chainTargets' || pd.mode === 'choice' ||
          pd.mode === 'guanying') return;
      const card = pd.player.hand.find((c) => c.id === id);
      if (!card) return;

      if (pd.mode === 'play') {
        pd.selected = pd.selected === id ? null : id;
        const skill = activeSkill(pd.player);
        if (card.type === 'shan') {
          // ★ 技能名取「这张牌真正能走的转化」对应的技能（杜预 → 破竹，不是三陈）
          const conv = findConversion(pd.player, card, 'play');
          this.setHint(skill
            ? '【闪】不能在出牌阶段直接使用；可点右下的【' +
              ((conv && conv.skill) || SGS.skillNameFor(pd.player, 'play') ||
                skill.name) + '】按技能规则转化。'
            : '【闪】只能在响应【杀】等需要【闪】的牌时打出。');
        } else if (card.type === 'tao') {
          this.setHint(pd.player.hp >= pd.player.maxHp
            ? '体力已满，不能使用【桃】，【使用】按钮已置灰。'
            : '【桃】：回复 1 点体力，点【使用】发动。');
        } else if (card.type === 'jiu') {
          this.setHint(pd.player.jiuUsed
            ? '本回合已经用过【酒】，不能再使用。'
            : '【酒】：本回合下一张【杀】伤害 +1，每回合限一次；濒死时可用它自救（次数不限）。');
        } else if (SGS.Cards.isSha(card.type)) {
          this.setHint(card.type === 'sha'
            ? (pd.player.canPlaySha()
                ? '【杀】：点【使用】后点击目标角色；本回合默认限用 1 次。'
                : '本回合【杀】的使用次数已用完，【使用】按钮已置灰。')
            : '【' + card.name + '】：' + SGS.Cards.defs[card.type].desc +
              ' 点【使用】后点击目标角色，同样消耗本回合出杀次数。');
        } else if (isResponseOnly(card)) {
          this.setHint('【无懈可击】只能在目标锦囊牌生效前作为响应打出；' +
            '当前没有可抵消的目标锦囊牌，【使用】按钮已置灰。' +
            '等有无懈询问时再使用，或点技能按钮把它当别的牌转化。');
        } else if (card.type === 'shandian' &&
                   (pd.player.delayed || []).some((d) => d && d.type === 'shandian')) {
          this.setHint('【闪电】：你的判定区已有一张【闪电】，不能再次使用，【使用】按钮已置灰。');
        } else if (SGS.Cards.isTrick(card.type)) {
          this.setHint('【' + card.name + '】：' + SGS.Cards.defs[card.type].desc + ' 点【使用】发动。');
        } else if (SGS.Cards.isEquip(card.type)) {
          const slot = SGS.Equipment.slotOf(card);
          const label = (SGS.EQUIP_SLOTS.find((s) => s.key === slot) || {}).label || '装备区';
          const old = pd.player.equips && pd.player.equips[slot];
          this.setHint('【' + card.name + '】：' + SGS.Cards.defs[card.type].desc +
            ' 点【使用】装到左侧【' + label + '】栏' +
            (old ? '（替换【' + old.name + '】）' : '') + '。');
        } else {
          this.setHint('出牌阶段：点选手牌 → 【使用】；或点【结束出牌】。');
        }
        this.render(pd.game);
        this.refreshActions();

      } else if (pd.mode === 'skill') {
        // ② 选牌：只有符合当前场景转化方向（按 need）、且角色钩子允许的牌才能选中
        const conv = findConversion(pd.player, card, pd.scene, pd.respondNeed, pd.skillName);
        if (!conv) {
          this.log('这张牌不能用于【' +
            (pd.skillName || SGS.skillNameFor(pd.player, pd.scene) ||
              pd.skill.name) + '】在当前场景的转化。', 'warn');
          return;
        }
        // ★ 至多两张同花色（【龙魂】）：多选由 skillPickCard 统一处理
        if (this.skillPickCard(pd, card, conv) === 'full') {
          this.log('最多只能选 ' + conv.maxCards + ' 张同花色的牌。', 'warn');
          return;
        }
        this.setHint(this.skillPickHint(pd));
        this.render(pd.game);
        this.refreshActions();

      } else if (pd.mode === 'respond') {
        // ★ 被【杀】/【万箭齐发】指定后直接进入选牌：点一张 need 牌只选中
        //   （统一上浮动画），再点【使用【X】】确认。用别的牌当 need 牌
        //   仍必须走右下技能按钮（龙胆按 need 自动挑转化方向）。
        const need = pd.respondNeed || 'shan';
        const needName = SGS.Cards.nameOf(need);
        if (!SGS.Cards.matchesRespond(card, need)) {
          const skill = activeSkill(pd.player);
          this.log(skill
            ? '普通响应只能打出真正的【' + needName + '】；用其他牌当【' + needName +
              '】请点右下的【' +
              (pd.skillName || SGS.skillNameFor(pd.player, 'respond') ||
                skill.name) + '】。'
            : '普通响应只能打出真正的【' + needName + '】。', 'warn');
          return;
        }
        pd.selected = pd.selected === id ? null : id;
        this.setHint(respondHint(pd.player, need, pd.respondReason, pd.selected));
        this.render(pd.game);
        this.refreshActions();

      } else if (pd.mode === 'zhangba') {
        // ★ 与弃牌一致的统一选牌交互：点新牌加选（最多 2 张）、点已选牌减选，
        //   选满后不自动换选，只提示上限。sel / picked 动画与其它选牌完全相同。
        const i = pd.selected.indexOf(id);
        if (i >= 0) {
          pd.selected.splice(i, 1);
        } else if (pd.selected.length < 2) {
          pd.selected.push(id);
        } else {
          this.log('最多只能选 2 张手牌。', 'warn');
        }
        this.render(pd.game);
        this.refreshActions();

      } else if (pd.mode === 'discard') {
        // ★【藏拙】等「不计入手牌上限」的牌：弃它不会减少有效张数，
        //   点了一次也白弃 → 直接拦下（与上面的置灰口径一致）。
        if (typeof pd.skip === 'function' && pd.skip(card)) {
          this.log('【' + card.name + '】不计入手牌上限，无需弃置。', 'warn');
          return;
        }
        const i = pd.selected.indexOf(id);
        if (i >= 0) {
          // 再点已选中的牌 → 取消选择（减选）
          pd.selected.splice(i, 1);
        } else if (pd.selected.length < pd.need) {
          pd.selected.push(id);
        } else {
          // 已选满：不自动换选，提示上限。要换牌需先点已选中的牌取消。
          this.log('最多只能选 ' + pd.need + ' 张。', 'warn');
        }
        this.render(pd.game);
        this.refreshActions();

      } else if (pd.mode === 'brink') {
        // ★ 濒死选牌：只能点【桃】/【酒】，与出牌 / 响应 / 弃牌共用
        //   sel + picked 上浮动画；点已选牌取消，确认按钮在操作区（提示下方）。
        const saves = pd.saves || [];
        if (!saves.some((c) => c.id === id)) {
          this.log('濒死时只能使用【桃】或【酒】自救。', 'warn');
          return;
        }
        pd.selected = pd.selected === id ? null : id;
        const chosen = saves.find((c) => c.id === pd.selected);
        this.setHint(chosen
          ? '已选【' + chosen.name + '】，点下方操作区的【使用】确认自救。'
          : '你已濒死！点选真【桃】/【酒】，或点技能按钮用手牌/装备区的「牌」转化当【桃】。');
        this.render(pd.game);
        this.refreshActions();

      } else if (pd.mode === 'pick') {
        // ★ 通用「从自己手牌区点一张」：与出牌 / 弃牌共用同一套 sel / picked
        //   上浮动画。火攻展示手牌、弃同花色牌都走这里，不再弹目标牌区面板。
        if (pd.pickFilter && !pd.pickFilter(card, pd)) {
          this.log(pd.rejectHint || '这张牌不能用于当前选择。', 'warn');
          return;
        }
        const equipCount = pd.allowEquip && Array.isArray(pd.equipSelected)
          ? pd.equipSelected.length : 0;
        const maxPick = pd.maxPick || pd.need;
        const i = pd.selected.indexOf(id);
        if (i >= 0) {
          pd.selected.splice(i, 1);
        } else if (maxPick === 1) {
          pd.selected = [id];   // 单选：点另一张直接换选
          if (pd.allowEquip) pd.equipSelected = [];
        } else if (pd.selected.length + equipCount < maxPick) {
          pd.selected.push(id);
        } else {
          this.log('最多只能选 ' + maxPick + ' 张。', 'warn');
        }
        // ★ 动态提示（【剑合】：先选一张 → 「已选【X】，继续点同名牌 / 装备牌」）
        //   hintFn 的返回值同时写回 hintText，否则 render 会用旧文案盖回来。
        if (typeof pd.hintFn === 'function') {
          pd.hintText = pd.hintFn(pd);
          this.setHint(pd.hintText);
        }
        this.render(pd.game);
        this.refreshActions();
      }
    }

    /**
     * ★ 多目标选择（借刀杀人的两次点选 / 铁索连环 / 方天画戟）：
     *   已在 pd.picked 里的角色框打 .target-picked + 序号，未选的不打。
     *   视觉由 CSS 负责：静态常亮高亮，覆盖 .targetable 的 target-pulse
     *   脉冲动画；借刀选完第一人后合法目标会切换，第一人即使不再
     *   targetable 也仍保留这个静态标记。
     *   每次 render 都整体重算，因此减选 / 取消会即时清掉。
     */
    markPickedTargets(pd, players) {
      const picked = (pd && pd.mode === 'chainTargets' &&
        Array.isArray(pd.picked)) ? pd.picked : [];
      (players || []).forEach((p) => {
        const el = this.heroEl(p);
        if (!el) return;
        const i = picked.indexOf(p);
        if (el.classList) {
          el.classList.toggle('target-picked', i >= 0);
          el.classList.remove('chain-picked');   // 兼容旧类名
        }
        if (el.dataset) {
          if (i >= 0) el.dataset.targetOrder = String(i + 1);
          else delete el.dataset.targetOrder;
        }
        // dataset 与 attribute 在部分极简 DOM 环境不互通，双向兜底
        if (el.setAttribute) {
          if (i >= 0) el.setAttribute('data-target-order', String(i + 1));
          else if (el.removeAttribute) el.removeAttribute('data-target-order');
        }
      });
    }

    /** 清掉全部目标选择标记（finish / 取消 / 假界面重绘都走这里） */
    clearTargetPickMarks() {
      this.seatFrameIds().forEach((id) => {
        const el = $(id);
        if (!el) return;
        if (el.classList) {
          // 逐个移除，不依赖 DOMTokenList 的多参数支持（自测假 DOM 也安全）
          ['targetable', 'target-picked', 'chain-picked']
            .forEach((c) => el.classList.remove(c));
        }
        if (el.dataset) delete el.dataset.targetOrder;
        if (el.removeAttribute) el.removeAttribute('data-target-order');
      });
    }

    /**
     * ★ 作废当前等待（不 resolve、不产生玩家操作）：
     *   联机里主机已经放弃这一问（超时 / 重传耗尽）时由客机调用，
     *   把界面恢复到「没有询问」的状态，好让后面排队的 ask 继续。
     *   与 finish() 的区别：finish 是玩家作答，本方法只是把界面收掉。
     */
    cancelPending() {
      const pd = this.pending;
      if (!pd) return false;
      this.pending = null;
      // ★ 读秒红框跟着这一问一起收掉（主机放弃 / 重传耗尽时不能留个亮着的红框）
      if (this._askOwner && pd.player && this._askOwner === pd.player) {
        this.paintAskOwner(null);
      }
      this.setHint('');
      if (typeof this.clearTargetPickMarks === 'function') this.clearTargetPickMarks();
      if (pd.mode === 'trick') this.closeTargetPanel();
      if (pd.mode === 'peek') this.closePeekPanel();
      if (pd.mode === 'reveal') {
        if (this.publicReveal) this.renderRevealView();
        else this.closeRevealPanel();
      }
      if (pd.mode === 'wugu') this.closeWuguPanel();
      if (pd.mode === 'chainTargets') this.closeChainHint();
      this.refreshActions();
      if (this.game) { try { this.render(this.game); } catch (e) { /* 忽略 */ } }
      return true;
    }

    /** 结束当前等待并 resolve */
    finish(value) {
      const pd = this.pending;
      if (!pd) return;
      this.pending = null;
      // ★ 读秒红框：这一问已经作答 / 超时，收掉（只清自己标的那个人）
      if (this._askOwner && pd.player && this._askOwner === pd.player) {
        this.paintAskOwner(null);
      }
      this.setHint('');
      // 清理目标选择高亮 / 已选标记 / 目标牌区面板，避免状态残留
      this.clearTargetPickMarks();
      if (pd.mode === 'trick') this.closeTargetPanel();
      if (pd.mode === 'peek') this.closePeekPanel();
      if (pd.mode === 'guanying') this.closeGuanyingPanel();
      // ★ 亮牌：如果还有公共亮牌面板，就切回只读版继续展示（让所有人看清
      //   获得了哪几张），由技能自己稍后 closeRevealPanel；否则直接收起。
      if (pd.mode === 'reveal') {
        if (this.publicReveal) this.renderRevealView();
        else this.closeRevealPanel();
      }
      // ★ 五谷丰登面板从亮牌起一直保留到全部分配结束，不在单次选牌后关闭
      if (pd.mode === 'chainTargets') this.closeChainHint();
      // ★ 这一问答完了：如果五谷面板是被它挡下去的，这时该重新亮出来
      this.syncWuguLayer();
      // ★ 手牌区选项牌（choice + asCards）答完后立即恢复真手牌显示
      if (pd.mode === 'choice' && pd.asCards && pd.game) {
        this._handReturnAnim = true;
        try { this.render(pd.game); } catch (e) { /* 忽略渲染异常 */ }
      }
      this.refreshActions(); // 无 pending 时显示「等待中…」
      pd.resolve(value);
    }

    /* ---------------- 目标选择 / 黄色直线动画 ---------------- */

    /** 点击角色卡确定目标；只有合法目标会被接受 */
    onHeroClick(key) {
      const pd = this.pending;
      if (!pd || (pd.mode !== 'target' && pd.mode !== 'chainTargets')) return;
      const g = pd.game;
      // data-player → 角色：按 uiKey 反查（1v1 的 me / ai，2v2 再加 p2 / p3）
      const p = this.playerByUiKey(key, g);
      if (!p) return;

      // ★ 铁索连环 / 借刀杀人 / 离间：一次点 1~N 名角色，点击顺序即目标顺序；
      //   可再点已选者取消。借刀杀人的候选会随第一人变化（见 chainCandidates）。
      if (pd.mode === 'chainTargets') {
        if (this.chainCandidates(pd).indexOf(p) < 0) return;
        const picked = Array.isArray(pd.picked) ? pd.picked : [];
        const i = picked.indexOf(p);
        if (i >= 0) picked.splice(i, 1);
        else if (picked.length < (pd.max || 2)) picked.push(p);
        else { this.log('【' + pd.card.name + '】最多只能指定 ' + pd.max + ' 名角色。', 'warn'); return; }
        pd.picked = picked;
        this.render(g);
        this.refreshActions();
        this.setHint('【' + pd.card.name + '】已选 ' + picked.length + ' 名（' + picked.map((x) => x.name).join('、') +
          '），点操作区【确认】或继续点其他角色（最多 ' + pd.max + ' 名）。');
        return;
      }

      if (!p || (pd.targets || []).indexOf(p) < 0) {
        this.log('这不是【' + pd.card.name + '】的合法目标。', 'warn');
        return;
      }
      this.finish(p);
    }

    /** 响应：确认打出选中那张 need 牌（一进入响应即可直接选牌） */
    confirmRespond() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'respond' || !pd.selected) return;
      const card = pd.player.hand.find((c) => c.id === pd.selected);
      if (!card || !SGS.Cards.matchesRespond(card, pd.respondNeed || 'shan')) return;
      this.finish({ card: card, viaSkill: false });
    }

    /**
     * 目标连线：从选择方角色卡中心向目标方画一条黄色发光直线。
     * CSS 动画 1.5 秒：先自选择方生长到目标方，再自选择方开始渐消失。
     * 动画不阻塞结算，因此可与【顺手牵羊 / 过河拆桥】面板叠加显示。
     * ★ opts.lane：平行轨道偏移（像素）。1v1 借刀杀人会出现
     *   「我→对手」与「对手→我」两条线，几何完全重叠会看成只有一条；
     *   第二条线给 lane:1（沿垂线平移）后两条都能看清。
     */
    showTargetLine(fromPlayer, toPlayer, opts) {
      const app = $('app');
      if (!app || typeof document.createElement !== 'function') return false;
      const fromEl = this.heroEl(fromPlayer) || $(fromPlayer.isHuman ? 'me-area' : 'ai-area');
      const toEl = this.heroEl(toPlayer) || $(toPlayer.isHuman ? 'me-area' : 'ai-area');
      if (!fromEl || !toEl || !fromEl.getBoundingClientRect || !toEl.getBoundingClientRect) {
        return false; // 无布局环境（Node 自测）安全跳过
      }
      const a = fromEl.getBoundingClientRect();
      const b = toEl.getBoundingClientRect();
      let x1 = a.left + a.width / 2, y1 = a.top + a.height / 2;
      let x2 = b.left + b.width / 2, y2 = b.top + b.height / 2;
      const dx = x2 - x1, dy = y2 - y1;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (!len) return false;
      const lane = (opts && opts.lane) || 0;
      if (lane) {
        // 沿连线法线方向平移，保持两条黄线平行且方向仍然清晰
        const ox = (-dy / len) * lane * 16;
        const oy = (dx / len) * lane * 16;
        x1 += ox; y1 += oy; x2 += ox; y2 += oy;
      }

      const line = document.createElement('div');
      line.className = 'target-line';
      line.style.left = x1 + 'px';
      line.style.top = y1 + 'px';
      line.style.width = len + 'px';
      line.style.transform = 'rotate(' + (Math.atan2(dy, dx) * 180 / Math.PI) + 'deg)';
      app.appendChild(line);
      SGS.sleep(1500).then(() => {
        try {
          if (line.parentNode && line.parentNode.removeChild) line.parentNode.removeChild(line);
          else app.removeChild(line);
        } catch (e) { /* 元素已被移除，忽略 */ }
      });
      return true;
    }

    /**
     * ★ 一对多黄线：群体锦囊（万箭齐发 / 南蛮入侵 / 桃园结义）从使用者
     * 向每一名其他目标各画一条黄线。1v1 只有一条；多人局会同时散开成扇形。
     * 逐条复用 showTargetLine，因此自测假界面也能按次数统计。
     */
    showTargetLines(fromPlayer, targets) {
      (targets || []).forEach((t) => {
        if (t && t !== fromPlayer) this.showTargetLine(fromPlayer, t);
      });
    }

    /**
     * ★ 受击数值飘字 + 属性特效。
     *
     * 在受击角色框的 .hit-fx-host 里插入一组独立 .hit-fx（不复用技能大字
     * 宿主，避免两个动画互相清空）：
     *   · 普通伤害：只有 -N 飘字
     *   · 雷电伤害：飘字 + 蓝紫闪光 + 三道 SVG 电弧（闪烁抖动）
     *   · 火焰伤害：飘字 + 橙红闪光 + 六股错峰升腾的火苗
     * 整组动画结束自动移除；最多同时保留 4 组，连击时清掉最旧的。
     * 全部 pointer-events:none，不挡点角色框选目标。
     *
     * @param amount   最终实际伤害点数（Game.damage 已算好藤甲/白银狮子）
     * @param dmgType  'normal' | 'fire' | 'thunder'
     */
    showHitFX(player, amount, dmgType) {
      if (!player || typeof document === 'undefined') return false;
      const n = Number(amount);
      if (!(n > 0) || typeof document.createElement !== 'function') return false;
      const isMe = !!player.isHuman;
      const key = (player && player.uiKey) || (isMe ? 'me' : 'ai');
      const host = $(key + '-hit-fx') || $(key + '-area');
      if (!host || typeof host.appendChild !== 'function') return false;

      const kind = dmgType === 'thunder' ? 'fx-thunder'
        : (dmgType === 'fire' ? 'fx-fire' : 'fx-normal');
      const wrap = document.createElement('div');
      wrap.className = 'hit-fx ' + kind;
      wrap.setAttribute && wrap.setAttribute('data-dmg', String(n));

      let html = '<div class="dmg-float">-' + n + '</div>';
      if (kind === 'fx-thunder') {
        html += '<div class="fx-flash"></div>' +
          '<svg class="fx-arcs" viewBox="0 0 100 140" preserveAspectRatio="none" aria-hidden="true">' +
          '<path class="fx-arc" d="M58 -5 L40 42 L60 50 L32 92 L54 100 L42 145"></path>' +
          '<path class="fx-arc a2" d="M20 2 L34 36 L18 46 L38 88 L22 100 L34 138"></path>' +
          '<path class="fx-arc a3" d="M84 6 L68 40 L86 50 L64 92 L82 104 L70 140"></path>' +
          '</svg>';
      } else if (kind === 'fx-fire') {
        html += '<div class="fx-flash"></div><div class="fx-flames">' +
          '<i class="fx-flame"></i>'.repeat(6) + '</div>';
      }
      wrap.innerHTML = html;

      // 连击时限制堆叠数量
      try {
        while (host.children && host.children.length > 3 && host.removeChild) {
          host.removeChild(host.children[0]);
        }
      } catch (e) { /* 极简 DOM 忽略 */ }
      host.appendChild(wrap);

      // 最长动画 1.15s，兜底 1.7s（与技能横幅同款，略长于淡出）
      const kill = () => {
        try {
          if (wrap.parentNode && wrap.parentNode.removeChild) {
            wrap.parentNode.removeChild(wrap);
          }
        } catch (e) { /* 已移除 */ }
      };
      if (wrap.addEventListener) wrap.addEventListener('animationend', kill);
      if (SGS.sleep) {
        try { SGS.sleep(1700).then(kill); } catch (e) { /* 无计时环境 */ }
      }
      return true;
    }

    /**
     * ★ 回复体力特效：与受击（火焰 / 雷电）同款表现层结构，在角色框的
     *   .hit-fx-host 里插入一组 .hit-fx.fx-heal：
     *   · 绿色 / 金色整框闪光（heal-flash）
     *   · 复苏光环自中心扩散（heal-ring）
     *   · 多颗错峰上升的光点（heal-particles）
     *   · +N 数值飘字（heal-float）
     * 整组动画结束后自动移除，最多同时保留 4 组；pointer-events:none 不挡操作。
     * @param {object} player 回复体力的角色
     * @param {number} amount 实际回复点数
     */
    showHealFX(player, amount) {
      if (!player || typeof document === 'undefined') return false;
      const n = Number(amount);
      if (!(n > 0) || typeof document.createElement !== 'function') return false;
      const isMe = !!player.isHuman;
      const key = (player && player.uiKey) || (isMe ? 'me' : 'ai');
      const host = $(key + '-hit-fx') || $(key + '-area');
      if (!host || typeof host.appendChild !== 'function') return false;

      const wrap = document.createElement('div');
      wrap.className = 'hit-fx fx-heal';
      wrap.setAttribute && wrap.setAttribute('data-heal', String(n));
      wrap.innerHTML =
        '<div class="heal-float">+' + n + '</div>' +
        '<div class="fx-flash"></div>' +
        '<div class="heal-ring"></div>' +
        '<div class="heal-particles">' +
          '<i class="heal-particle"></i>'.repeat(8) +
        '</div>';

      try {
        while (host.children && host.children.length > 3 && host.removeChild) {
          host.removeChild(host.children[0]);
        }
      } catch (e) { /* 极简 DOM 忽略 */ }
      host.appendChild(wrap);

      const kill = () => {
        try {
          if (wrap.parentNode && wrap.parentNode.removeChild) {
            wrap.parentNode.removeChild(wrap);
          }
        } catch (e) { /* 已移除 */ }
      };
      if (wrap.addEventListener) wrap.addEventListener('animationend', kill);
      if (SGS.sleep) {
        try { SGS.sleep(1700).then(kill); } catch (e) { /* 无计时环境 */ }
      }
      return true;
    }

    /**
     * ★ 受击动画：给角色框加 .hit 类，CSS 做一次左右抖动 + 红闪；
     * 动画结束后移除类名，保证连续受击时能重播（先 remove 再强制重排）。
     * 传入 amount / dmgType 时，同时叠加伤害数值飘字与属性特效
     * （Game.damage 会传最终实际点数；旧调用只传 player，行为完全不变）。
     */
    shakeHero(player, amount, dmgType) {
      if (amount != null && typeof this.showHitFX === 'function') {
        this.showHitFX(player, amount, dmgType);
      }
      const el = this.heroEl(player) ||
        $(player && player.isHuman ? 'me-area' : 'ai-area');
      if (!el || !el.classList) return false;
      el.classList.remove('hit');
      // 读一次布局属性强制浏览器应用「无 hit」状态，再重新加上以重播动画
      try { void (el.offsetWidth || el.getBoundingClientRect); } catch (e) { /* 无布局环境 */ }
      el.classList.add('hit');
      SGS.sleep(480).then(() => { el.classList.remove('hit'); });
      return true;
    }

    /* ---------------- 目标牌区面板（顺手牵羊 / 过河拆桥） ---------------- */

    /**
     * 目标牌区面板里的一张「明牌」（装备区 / 判定区）。
     * ★ 直接使用与展示区相同的原卡牌贴图：cardHTML() 会按 CARD_DEFS[].image
     *   渲染 assets/cards/*.webp（探测失败 / DOM error 自动回退 CSS 卡面），
     *   贴图本身带有名称与描述，所以这里只额外补花色 + 点数角标即可。
     * ★ 判定区：贴图逆时针旋转 90° 横置；花色点数单独叠在
     *   **右上角**、保持水平可读，不跟着卡面躺倒（内部原角标隐藏）。
     * 仅用于顺手牵羊 / 过河拆桥的面板，主战斗界面的装备栏不受影响。
     */
    tpFaceUpHTML(entry, rotated, opts) {
      const c = entry.card;
      // opts.noId：只读展示（寒冰剑的判定区）时连内部 .card 也不带 data-id
      const card = this.cardHTML(c, opts);
      if (!rotated) return card;
      // 旋转由 CSS 直接加在内部 .card 上（相对 .tp-card 绝对定位）；
      // .tp-corner 是 .tp-card 的直接子元素，不跟着旋转。
      return card +
        '<span class="tp-corner">' + (c.rank || '') + (c.suit || '') + '</span>';
    }

    /**
     * ★ 目标牌区选牌面板是否属于「发动者本人」的界面：
     *   只有发动者（本机决策者）需要看到手牌牌背 / 装备 / 判定区选牌面板；
     *   AI 或别的角色发动【过河拆桥】/【顺手牵羊】/【反馈】等操作时，
     *   本机不显示该面板（后台自动选牌结算，也不向旁观者泄露目标牌况）。
     */
    trickPanelForActor(pd) {
      if (!pd || pd.mode !== 'trick') return false;
      if (pd.showPanel !== undefined) return !!pd.showPanel;
      const user = pd.player;
      if (!user) return false;
      return typeof SGS.isDecider === 'function'
        ? !!SGS.isDecider(user) : !!user.isHuman;
    }

    /**
     * 渲染面板：标题 + 手牌牌背 + 装备区明牌 + 判定区明牌。
     * 「有牌」按任意区域算（zones.js）：手牌是暗信息 → 牌背；装备区与
     * 判定区的牌所有角色都能看到 → 直接用原卡牌贴图（不用牌背）。
     * 三个区域的牌都是**可选中**的，共用 sel / picked 上浮动画。
     * ★ 仅发动者显示；其他角色操作时面板保持隐藏。
     */
    renderTargetPanel() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'trick') return;
      if (!this.trickPanelForActor(pd)) {
        this.closeTargetPanel();
        return;
      }
      const panel = $('target-panel');
      // ★ 手牌牌背引用 assets/cards/back.webp；探测成功才插 <img> 并加 has-art，
      //   失败（含 DOM 级 error）移除 has-art，CSS 金色牌背 + ✦ 纹章立即恢复。
      const backUrl = this.art.back;
      let all = pd.handOnly
        ? SGS.Zones.list(pd.target).filter((e) => e.zone === 'hand')
        : SGS.Zones.list(pd.target);
      if (pd.onlySuit) all = all.filter((e) => e.card.suit === pd.onlySuit);
      // ★【麒麟弓】：面板只留装备区里的坐骑牌（+1 马 / -1 马）
      if (pd.horseOnly) {
        all = all.filter((e) => e.zone === 'equip' &&
          (e.zoneKey === 'horsePlus' || e.zoneKey === 'horseMinus'));
      }
      // ★ 寒冰剑一次选多张：判定区的牌不可选，但仍显示出来（只读）。
      //   过河拆桥 / 顺手牵羊则三个区域都能选。
      const excludeDelayed = !!pd.excludeDelayed;
      const selectedIds = Array.isArray(pd.selected)
        ? pd.selected : (pd.selected ? [pd.selected] : []);
      const selCls = (id) =>
        (selectedIds.indexOf(id) >= 0 ? ' sel' : '') +
        (pd.justPicked === id ? ' picked' : '');

      // ① 手牌区：暗牌，只显示牌背；没有手牌就整行不显示
      const handCards = all.filter((e) => e.zone === 'hand');
      const handRow = handCards.length
        ? '<div class="tp-row">' +
            '<div class="tp-label">手牌</div>' +
            '<div class="tp-cards">' + handCards.map((e) =>
              '<div class="tp-card' + selCls(e.id) + (backUrl ? ' has-art' : '') +
              '" data-id="' + e.id + '" title="手牌（暗）">' +
              (backUrl ? '<img class="tp-art" src="' + backUrl + '" alt="">' : '') +
              '<span class="tp-emblem">✦</span></div>'
            ).join('') + '</div></div>'
        : '';

      // ② 明牌小卡：装备区 / 判定区所有角色可见，直接用原卡牌贴图 + 花色点数。
      //   与桃园结义一样只铺实际存在的牌，不预留任何空槽位。
      const faceUp = (e, rotated) =>
        '<div class="tp-card face-up ' + (rotated ? 'delayed ' : '') +
        (e.card.color === 'red' ? 'red' : 'black') +
        selCls(e.id) + '" data-id="' + e.id + '" title="' + e.label + '">' +
        this.tpFaceUpHTML(e, rotated) +
        '</div>';
      const delayedFaceUp = (entry) => excludeDelayed
        ? '<div class="tp-card face-up delayed no-pick ' +
          (entry.card.color === 'red' ? 'red' : 'black') + '" title="判定区（不可弃）">' +
          this.tpFaceUpHTML(entry, true, { noId: true }) + '</div>'
        : faceUp(entry, true);

      let equipRow = '', delayedRow = '';
      if (!pd.handOnly) {
        const equips = all.filter((e) => e.zone === 'equip');
        const delayed = all.filter((e) => e.zone === 'delayed');
        if (equips.length) {
          equipRow = '<div class="tp-row">' +
            '<div class="tp-label">装备牌</div>' +
            '<div class="tp-slots">' + equips.map((e) => faceUp(e, false)).join('') +
            '</div></div>';
        }
        if (delayed.length) {
          delayedRow = '<div class="tp-row">' +
            '<div class="tp-label">判定区</div>' +
            '<div class="tp-slots">' + delayed.map(delayedFaceUp).join('') +
            '</div></div>';
        }
      }
      const anyCard = handCards.length || equipRow || delayedRow;

      const cnt = selectedIds.length;
      const defaultHint = pd.atMost
        ? (cnt
          ? '已选择 ' + cnt + '/' + pd.need + ' 张，可继续点选（至多 ' + pd.need + ' 张）。'
          : '请点选至多 ' + pd.need + ' 张牌（手牌暗选、装备明牌，可不选），再点【确认】。')
        : pd.multi
        ? (cnt
          ? '已按点击顺序选 ' + cnt + '/' + pd.need + ' 张，可继续点选。'
          : '请依次点选 ' + pd.need + ' 张牌（点击顺序 = 弃牌顺序），再点【确认】。')
        : (pd.selected
          ? '已选择一张牌，点【确认】结算。'
          : (excludeDelayed
            ? '请点选目标的手牌或装备牌（判定区不可弃），再点【确认】。'
            : '请点选目标任意区域的一张牌，再点【确认】。'));
      const enough = pd.atMost ? (cnt <= pd.need)
        : (pd.multi ? cnt >= pd.need : !!pd.selected);

      panel.innerHTML =
        '<div class="tp-title">' + pd.trickCard.name + '<span class="tp-arrow">▼</span></div>' +
        (anyCard ? handRow + equipRow + delayedRow
          : '<div class="tp-none">（目标没有任何牌）</div>') +
        '<div class="tp-foot">' +
          '<span id="tp-hint">' + (pd.auto
            ? '对方正在选择…'
            : ((pd.customHint && !cnt) ? pd.customHint : defaultHint)) +
          '</span>' +
          (pd.allowCancel && !pd.auto
            ? '<button id="tp-cancel" class="btn">' +
              escText(pd.cancelLabel || '不弃置') + '</button>' : '') +
          '<button id="tp-confirm" class="btn primary"' +
            (enough && !pd.auto ? '' : ' disabled') + '>确认</button>' +
        '</div>';
      if (panel.classList) {
        const wasHidden = panel.classList.contains('hidden');
        panel.classList.remove('hidden');
        if (wasHidden) this.overlayRaisePanel(panel);
      }
    }

    /** 点任意区域的一张牌：只选中（与其它选牌共用上浮动画），确认后才结算 */
    onTargetCardClick(id) {
      const pd = this.pending;
      if (!pd || pd.mode !== 'trick' || pd.auto) return;
      const entry = SGS.Zones.find(pd.target, id);
      if (!entry) return;
      // ★ 寒冰剑：判定区的牌不能被弃置
      if (pd.excludeDelayed && entry.zone === 'delayed') {
        this.log('判定区的牌不能被弃置。', 'warn');
        return;
      }
      // ★ 火攻：只能弃置与展示牌花色相同的手牌
      if (pd.onlySuit && (entry.zone !== 'hand' || entry.card.suit !== pd.onlySuit)) {
        this.log('只能弃置与火攻展示牌花色相同的手牌。', 'warn');
        return;
      }
      // ★【麒麟弓】：只能弃置目标装备区的坐骑牌
      if (pd.horseOnly && !(entry.zone === 'equip' &&
          (entry.zoneKey === 'horsePlus' || entry.zoneKey === 'horseMinus'))) {
        this.log('【麒麟弓】只能弃置坐骑牌。', 'warn');
        return;
      }
      if (pd.multi) {
        // ★ 寒冰剑一次选多张：数组顺序 = 点击顺序 = 弃牌顺序
        const arr = Array.isArray(pd.selected) ? pd.selected : [];
        const i = arr.indexOf(id);
        if (i >= 0) arr.splice(i, 1);
        else if (arr.length < pd.need) arr.push(id);
        else {
          this.log('最多只能选 ' + pd.need + ' 张。', 'warn');
          return;
        }
        pd.selected = arr;
      } else {
        pd.selected = pd.selected === id ? null : id;
      }
      pd.justPicked = id;
      this.renderTargetPanel();
    }

    /** 确认选牌 → 关闭面板并回传牌 id（多选时回传按点击顺序排列的数组） */
    confirmTrickCard() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'trick') return;
      if (pd.atMost) {
        const arr = Array.isArray(pd.selected) ? pd.selected : [];
        if (arr.length > pd.need) return;
        this.closeTargetPanel();
        this.finish(arr.slice());
        return;
      }
      if (!pd.selected) return;
      if (pd.multi) {
        if (!Array.isArray(pd.selected) || pd.selected.length < pd.need) return;
      }
      this.closeTargetPanel();
      this.finish(Array.isArray(pd.selected) ? pd.selected.slice() : pd.selected);
    }

    /** 放弃本次选牌（火攻弃牌等可选步骤） */
    cancelTrickCard() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'trick' || pd.auto) return;
      this.closeTargetPanel();
      this.finish(null);
    }

    closeTargetPanel() {
      const panel = $('target-panel');
      if (!panel) return;
      panel.innerHTML = '';
      if (panel.classList) panel.classList.add('hidden');
      this.overlayLowerPanel(panel);
    }

    /* ---------------- 交互 Promise（出牌 / 响应 / 弃牌 / 濒死 / 目标 / 目标牌区 / 可选技能） ---------------- */

    /**
     * 出牌阶段：
     *   {type:'use', card}                                  普通使用（牌面为杀 / 桃）
     *   {type:'use', card, viaSkill:true, conversion, scene:'play'}  技能按钮发动的转化
     *   {type:'end'}                                       结束出牌
     */
    waitPlay(player, game) {
      // ★ AI 托管：直接回 auto 信号，由 Game.phasePlay 交给 AI 处理。
      //   正常流程在 isDecider 处就分流了，这里只兜底「切换开关时已经不是
      //   玩家回合决策点」的情况（例如渲染后立刻被重新调用）。
      //   客机（_netView）不适用：它的动作要上送权威端，不能本地静默跳过。
      if (!this._netView && !this._netHost &&
          SGS.Options && SGS.Options.autoTakeover &&
          player && player.isHuman && !player.isRemote) {
        return Promise.resolve({ type: 'auto' });
      }
      const wait = this.settleBeforeAsk(game);
      return wait ? wait.then(() => this._waitPlay(player, game))
        : this._waitPlay(player, game);
    }
    _waitPlay(player, game) {
      return new Promise((resolve) => {
        this.pending = { mode: 'play', player, game, resolve, selected: null };
        const zb = (SGS.Equipment && SGS.Equipment.hasZhangba(player) &&
                    player.hand.length >= 2 && player.canPlaySha())
          ? '；点左侧武器栏的【丈八蛇矛】可用两张手牌当【杀】' : '';
        this.setHint('出牌阶段：点选手牌 → 【使用】；「可以」类技能请点技能按钮发动' +
          zb + '；或结束出牌。');
        this.refreshActions();
        this.render(game);
      });
    }

    /**
     * 通用响应：不再询问「是否使用」，直接进入选牌状态。
     * opts.need   = 'shan'（杀 / 万箭齐发）| 'sha'（南蛮入侵 / 决斗）
     * opts.reason = 发起响应的牌名，仅用于引导文案。
     * 点一张 need 牌只选中（统一上浮动画），再点【使用【X】】确认；
     * 也可直接点技能按钮走龙胆转化，或点【不出【X】】。
     * 返回 null，或
     *   {card, viaSkill:false}          确认打出真正的 need 牌
     *   {card, viaSkill:true, conversion, scene:'respond'}  技能按钮转化的 need 牌
     */
    waitRespond(player, game, opts) {
      const wait = this.settleBeforeAsk(game);
      return wait ? wait.then(() => this._waitRespond(player, game, opts)) : this._waitRespond(player, game, opts);
    }
    _waitRespond(player, game, opts) {
      opts = opts || {};
      const need = opts.need || 'shan';
      const reason = opts.reason || '杀';
      return new Promise((resolve) => {
        this.pending = {
          mode: 'respond', player, game, resolve, selected: null,
          respondNeed: need, respondReason: reason
        };
        this.setHint(respondHint(player, need, reason, null));
        this.refreshActions();
        this.render(game);
      });
    }

    /** 弃牌阶段：返回要弃置的牌 id 数组 */
    /**
     * 弃牌阶段的选牌界面。
     * opts.skip 谓词：返回 true 的牌「不计入手牌上限」（【藏拙】的锦囊牌），
     *   既不参与计数也不可点 —— 弃它不会减少有效张数，点了也白弃。
     *   置灰 + 点击拦截两处都要做，保证这一次弃牌一定能把有效张数降到上限。
     */
    waitDiscard(player, need, game, opts) {
      const wait = this.settleBeforeAsk(game);
      return wait ? wait.then(() => this._waitDiscard(player, need, game, opts)) : this._waitDiscard(player, need, game, opts);
    }
    _waitDiscard(player, need, game, opts) {
      opts = opts || {};
      const skip = typeof opts.skip === 'function' ? opts.skip : null;
      const pool = (player && player.hand)
        ? player.hand.filter((c) => !(skip && skip(c))) : [];
      // ★ 防御：可选牌为空时不该再等玩家点牌（确认按钮永远点不亮 → 死局）。
      if (!pool.length) return Promise.resolve([]);
      const n = Math.max(1, Math.min(need || 1, pool.length));
      return new Promise((resolve) => {
        this.pending = {
          mode: 'discard', player, game, resolve, selected: [], need: n, skip
        };
        this.setHint('弃牌阶段：请点选 ' + n + ' 张手牌弃置，然后确认。');
        this.refreshActions();
        this.render(game);
      });
    }

    /**
     * ★ 通用「从自己手牌区点牌」：不弹目标牌区面板，直接用默认手牌选取动画。
     * 火攻的目标展示牌与使用者的同花色弃牌都走这里。
     * opts.filter     只让符合条件的牌可点（不符的置灰）
     * opts.need       要选几张（默认 1；>1 时回传按点击顺序排列的数组）
     * opts.confirmLabel / cancelLabel  操作区按钮文案（cancelLabel 为空则不显示）
     * opts.hint       顶部引导文案；opts.rejectHint 点了不可选的牌时的提示
     * opts.skillNeed / opts.skillScene  ★ 可选：在右下技能位显示转化按钮。
     *   只有传了 need 的选牌界面才有（当前仅【青龙偃月刀】追加杀用）；
     *   点进去走与其它响应一致的 openSkill / confirmSkill，回传的是
     *   {card, viaSkill, conversion, scene} 对象而不是牌 id，由调用方识别。
     *   pick 模式默认 pickFilter 仍只放行「天然可用」的牌，转化牌必须点
     *   技能按钮才能选 —— 与其它场景「主动技必须点按钮」的口径一致。
     */
    waitPick(player, game, opts) {
      const wait = this.settleBeforeAsk(game);
      return wait ? wait.then(() => this._waitPick(player, game, opts)) : this._waitPick(player, game, opts);
    }
    _waitPick(player, game, opts) {
      opts = opts || {};
      const need = opts.need || 1;
      // ★ 变长选牌（【晏如】「弃置至少半数手牌」）：minPick ~ maxPick 之间
      //   都算选够，确认按钮一按就结算；缺省仍是「恰好 need 张」。
      const minPick = Math.max(1, Math.min(opts.minPick || need, 99));
      const maxPick = Math.max(minPick, opts.maxPick || need);
      return new Promise((resolve) => {
        this.pending = {
          mode: 'pick', player, game, resolve,
          need, minPick, maxPick,
          selected: [], pickFilter: opts.filter || null,
          allowEquip: !!opts.allowEquip,
          equipSelected: [],
          confirmLabel: opts.confirmLabel || '确认',
          cancelLabel: opts.cancelLabel || null,
          rejectHint: opts.rejectHint || null,
          card: opts.card || null,
          // ★ 追加杀的技能转化：openSkill 需要这两个字段来过滤转化方向
          skillNeed: opts.skillNeed || null,
          skillScene: opts.skillScene || 'respond',
          skillNoShaCount: !!opts.skillNoShaCount,
          respondNeed: opts.skillNeed || null,
          hintText: opts.hint || null
        };
        this.setHint(opts.hint || ('请点选' + (opts.allowEquip
          ? '手牌或装备牌' : '手牌') + '，再点操作区的【' +
          (opts.confirmLabel || '确认') + '】。'));
        this.refreshActions();
        this.render(game);
      });
    }

    /**
     * 濒死：saves 是手里所有可用的真【桃】/【酒】；技能描述写「牌」的
     * 转化（如【龙魂】♥ 当【桃】）由右下技能按钮独立进入，素材可以是
     * 手牌或装备区。返回其中一张（game.brink 会循环调用直到体力回到
     * 1 点以上），或 null 放弃。【酒】在此处次数不限。
     */
    waitBrink(player, saves, game) {
      const wait = this.settleBeforeAsk(game);
      return wait ? wait.then(() => this._waitBrink(player, saves, game)) : this._waitBrink(player, saves, game);
    }
    _waitBrink(player, saves, game) {
      const list = Array.isArray(saves) ? saves : (saves ? [saves] : []);
      return new Promise((resolve) => {
        // ★ selected 记录玩家点选的那一张【桃】/【酒】；确认前不自动使用。
        this.pending = { mode: 'brink', player, game, resolve, saves: list, selected: null };
        this.setHint('你已濒死！可点选手牌里的【桃】/【酒】；' +
          '也可点右下技能按钮，用手牌或装备区的「牌」转化当【桃】' +
          '（每张回复 1 点体力），再点下方操作区确认，或放弃。');
        this.refreshActions();
        this.render(game);
      });
    }

    /**
     * 选择目标角色：返回被点选的 player，或 null（取消，牌不消耗）
     * opts.hint 可覆盖默认引导文案（【涯角】把牌交给谁这类「非出牌」的选择）；
     * opts.cancelLabel 可改取消按钮文案（同样取消 = 放弃这次选择）。
     */
    waitTarget(user, card, targets, game, opts) {
      opts = opts || {};
      return new Promise((resolve) => {
        this.pending = {
          mode: 'target', player: user, card, targets, game, resolve,
          cancelLabel: opts.cancelLabel || null,
          // ★ noCancel：强制选择（如【狂魔】重新指定「狂」角色），隐藏取消按钮
          noCancel: !!opts.noCancel
        };
        this.setHint(opts.hint || ('【' + card.name +
          '】请选择目标：点击高亮的角色卡（1v1 也需选择），或取消。'));
        this.refreshActions();
        this.render(game);
      });
    }

    /**
     * ★ 插入结算的浮层 UI 层级（2026-12-29 用户口径）：
     *   「后打开的浮层面板必须压在原先结算中的面板上层」。
     *   场景：五谷丰登面板（#wugu-panel，z-index 16）还亮着时，插入结算的
     *   【称象】亮牌面板（#reveal-panel，同样 .wugu-panel → z 16，且 DOM 在
     *   五谷面板**前面**）被五谷面板整个盖住 —— 看不见也点不了。
     *   规则：浮层面板「由隐藏变可见」时调 overlayRaisePanel(el)：以它自己的
     *   CSS 基准层级和当前**所有可见**浮层的最大层级取大者 +1；基准 < 19 的
     *   （目标牌区 15 / 五谷·亮牌·观手牌 16）封顶 18 —— 操作区（#actions，
     *   z-index 19）必须始终压在它们上面，确认 / 取消 / 无懈按钮才点得到；
     *   基准 ≥ 19 的（观星 20 / 队友手牌 22 / 破军 23）按需继续叠加。
     *   面板关闭时 overlayLowerPanel(el) 清掉内联层级，回到 CSS 基准。
     */
    /** 浮层面板 id 清单（层叠仲裁用：全部是绝对定位、可互相叠住的「大面板」） */
    overlayPanelIds() {
      return ['target-panel', 'wugu-panel', 'reveal-panel',
        'huogong-peek-panel', 'guanying-panel', 'team-hand-panel', 'exile-panel'];
    }

    /** 除 el 之外是否还有别的浮层面板正显示（非 hidden） */
    overlayOthersVisible(el) {
      const ids = this.overlayPanelIds();
      for (const id of ids) {
        const p = $(id);
        if (!p || p === el) continue;
        if (p.classList && p.classList.contains('hidden')) continue;
        return true;
      }
      return false;
    }

    overlayRaisePanel(el) {
      if (!el || !el.style || typeof el.style !== 'object') return;
      const ids = this.overlayPanelIds();
      const readZ = (node) => {
        let z = parseInt(node.style && node.style.zIndex, 10) || 0;
        if (!z && typeof window !== 'undefined' &&
            typeof window.getComputedStyle === 'function') {
          try { z = parseInt(window.getComputedStyle(node).zIndex, 10) || 0; } catch (e) { z = 0; }
        }
        return z;
      };
      // 自己的 CSS 基准层级只记一次（不能把上一次写的内联层级当成基准）
      if (el._overlayBaseZ == null) el._overlayBaseZ = readZ(el);
      const base = el._overlayBaseZ || 0;
      let max = base;
      for (const id of ids) {
        const p = $(id);
        if (!p || p === el) continue;
        if (p.classList && p.classList.contains('hidden')) continue;
        const z = readZ(p);
        if (z > max) max = z;
      }
      let z = max + 1;
      if (base < 19 && z > 18) z = 18;    // 不越过操作区（z 19）
      el.style.zIndex = String(z);
    }

    /** 浮层面板收起时清掉插入结算加的层级，回到 CSS 基准 */
    overlayLowerPanel(el) {
      if (el && el.style && typeof el.style === 'object') el.style.zIndex = '';
    }

    /**
     * ★ 五谷丰登：一次亮出所有牌并打开面板，全程不关闭、每人依次选牌。
     * 被拿走的牌仍留在面板里，标注「已被 XX 拿走」且不可再选。
     */
    openWugu(game, cards) {
      this.wuguSession = {
        game: game, cards: (cards || []).slice(), taken: {}, turn: null
      };
      this.renderWuguPanel();
    }

    /**
     * ★ 五谷丰登面板的「层级仲裁」。
     *
     * 五谷结算期间面板（z-index 16）一直亮着，但结算中还会插入别的交互：
     * 典型的例子是【龙魂】两张黑桃当【无懈可击】→ 追加「弃置当前回合角色
     * 一张牌」，走的是目标牌区面板（z-index 15）。两个面板位置几乎重合，
     * 五谷面板压在上面后：牌区面板点不到、五谷面板本身又是 .waiting
     * 不可点 —— 哪里都点不动的「卡死」观感。
     *
     * 规则：本机只要有**别的** pending（选牌 / 目标牌区 / 亮牌 / 选项…），
     * 就把五谷面板收起（session 保留，数据不丢）；轮到自己选五谷牌
     * （mode==='wugu'）或没有 pending 时再亮出来。
     * ★【无懈可击】例外：面板保持可见（压暗 + 提示），因为无懈按钮在
     *   操作区，位置在面板下边缘之外，两层可以共存。
     */
    syncWuguLayer() {
      if (!this.wuguSession) return;
      const panel = $('wugu-panel');
      if (!panel || !panel.classList) return;
      const pd = this.pending;
      const keep = !pd || pd.mode === 'wugu' || pd.mode === 'wuxie';
      const wasHidden = panel.classList.contains('hidden');
      panel.classList.toggle('hidden', !keep);
      // ★ 由隐藏变可见：本机没有别的浮层 → 按当前最大层级 +1 抬高；
      //   还有别的浮层（例如插入结算的亮牌 / 选牌面板还没收）→ 回到 CSS 基准，
      //   老老实实待在内层下面（五谷是外层结算，不能反过来盖住插进来的 UI）。
      if (wasHidden && keep) {
        if (this.overlayOthersVisible(panel)) this.overlayLowerPanel(panel);
        else this.overlayRaisePanel(panel);
      }
    }

    /**
     * ★ 五谷丰登：把「轮到 xx 选牌」写进面板内下方状态条。
     *   由规则层在【每个目标的无懈可击询问之前】调用一次并只重绘面板，
     *   不重建 session、不碰 pending、不改全局 #hint（那条会被面板挡住）。
     *   因此无懈询问弹出时，玩家仍能看清当前正在结算的是谁的目标。
     *   假界面没有这个方法时，规则层用 typeof 保护，静默降级。
     */
    setWuguTurn(name, index, total) {
      const s = this.wuguSession;
      if (!s) return;
      s.turn = { name: name || '', index: index || 0, total: total || 0 };
      this.renderWuguPanel();
    }

    /**
     * 轮到某人选牌：只更新当前选择者与提示，面板本身不重建。
     * 返回被点牌的 id（兼容性保留 cards/index/total 入参）。
     */
    waitWugu(game, player, card, cards, index, total) {
      if (!this.wuguSession || !this.wuguSession.cards.length) {
        this.openWugu(game, cards || []);
      }
      return new Promise((resolve) => {
        this.pending = {
          mode: 'wugu', player, card, game, resolve,
          index: index || 1, total: total || 1
        };
        this.setHint('【五谷丰登】轮到 ' + player.name + ' 从亮出的牌中点选一张获得。');
        this.refreshActions();
        this.render(game);
        this.renderWuguPanel();
      });
    }

    /** 五谷丰登面板：标题 + 当前选择者 + 一栏正面牌 + 底部「轮到 xx 选牌」状态条 */
    renderWuguPanel() {
      const s = this.wuguSession;
      if (!s) return;
      const pd = this.pending && this.pending.mode === 'wugu' ? this.pending : null;
      const panel = $('wugu-panel');
      if (!panel) return;
      const sub = pd
        ? '轮到 ' + pd.player.name + ' 选择（第 ' + pd.index + '/' + pd.total +
          ' 位）· 点击一张牌直接获得'
        : '五谷丰登 · 亮出的牌';
      // ★ 面板会先于「轮到谁选牌」亮出（无懈询问阶段就要让全场看到牌）。
      //   此时本机可能正在回答【无懈可击】，牌还不能点：用 .waiting 明确
      //   压暗牌面并拦住点击，避免「点了没反应 = 无法选牌」的错觉。
      const waiting = !pd;
      if (panel.classList) panel.classList.toggle('waiting', waiting);
      // ★ 底部状态条：规则层在每次无懈询问之前 setWuguTurn，所以这里
      //   始终显示「当前正在结算的目标」，全局 #hint 被面板挡住也不影响。
      const turn = s.turn
        ? '<div class="wugu-turn" data-turn="' + escText(s.turn.name) + '">' +
            '<span class="wugu-turn-dot"></span>' +
            '轮到 <b>' + escText(s.turn.name) + '</b> 选牌' +
            (s.turn.total > 1
              ? '<span class="wugu-turn-idx">第 ' + s.turn.index + '/' +
                s.turn.total + ' 位</span>' : '') +
          '</div>'
        : '';
      panel.innerHTML =
        '<div class="wugu-title">五谷丰登</div>' +
        '<div class="wugu-sub">' + sub + '</div>' +
        '<div class="wugu-cards">' +
          s.cards.map((c) => {
            const owner = s.taken[c.id];
            return '<div class="wugu-card' + (owner ? ' taken' : '') + '"' +
              (owner ? '' : ' data-id="' + c.id + '"') + '>' +
              this.cardHTML(c) +
              (owner ? '<div class="wugu-taken">已被' + owner + '拿走</div>' : '') +
              '</div>';
          }).join('') +
        '</div>' +
        (waiting
          ? '<div class="wugu-wait">' +
              (this.pending && this.pending.mode === 'wuxie'
                ? '请先在下方处理【无懈可击】询问，再点牌选取'
                : (s.turn
                  ? '轮到 ' + escText(s.turn.name) + ' 选牌，暂不能点'
                  : '等待轮到本机选牌…')) +
            '</div>'
          : '') +
        turn;
      // ★ 是否真正显示交给 syncWuguLayer 统一判断（别的交互面板优先）
      this.syncWuguLayer();
    }

    /** 点五谷丰登面板里的牌：已拿走的牌不可再选 */
    onWuguCardClick(id) {
      const pd = this.pending;
      // ★ 面板可能先于「轮到我选牌」亮出（先问无懈）：这时点牌不是选牌，
      //   必须给出明确提示，不能静默 return —— 否则玩家会一直点牌，
      //   主机一直等无懈答复，观感就是「无法选牌 / 全员卡死」。
      if (pd && pd.mode === 'wuxie') {
        this.log('五谷丰登的牌暂时不能选：请先在下方处理【无懈可击】询问。', 'warn');
        this.setHint('请先处理【无懈可击】询问：使用 / 不使用 / 本轮不使用。');
        return;
      }
      if (!pd || pd.mode !== 'wugu') {
        this.log('现在还不能选五谷丰登的牌，请等待轮到你。', 'warn');
        return;
      }
      const s = this.wuguSession;
      if (!s || !s.cards.some((c) => c.id === id)) return;
      if (s.taken[id]) {
        this.log('这张牌已被 ' + s.taken[id] + ' 拿走，请选其他牌。', 'warn');
        return;
      }
      this.finish(id);
    }

    /** 某张牌被某人拿走：只打标记并重绘，不移除卡片 */
    markWuguTaken(id, name) {
      const s = this.wuguSession;
      if (!s || !id) return;
      s.taken[id] = name || '他人';
      this.renderWuguPanel();
    }

    closeWuguPanel() {
      this.wuguSession = null;
      const panel = $('wugu-panel');
      if (!panel) return;
      panel.innerHTML = '';
      if (panel.classList) panel.classList.add('hidden');
      this.overlayLowerPanel(panel);
    }

    /* ---------------- 【观星】牌堆顶 / 牌堆底 排序面板 ---------------- */

    /**
     * ★【观星】：观看牌堆顶 N 张，按顺序分到「牌堆顶 / 牌堆底」两排。
     *   版式与【顺手牵羊 / 过河拆桥】的目标牌区面板一致：左侧竖排金字标签
     *   写「牌堆顶 / 牌堆底」，右侧横排卡牌。
     *   交互：拖动卡牌在两排之间移动、同排内改顺序；直接点一张牌则换到另一排末尾
     *   （触屏 / 拖拽不便时的等价操作）。拖动中的浮层由 .gy-ghost 绘制。
     * 返回 `{ top: [id…], bottom: [id…] }`（只回传 id：联机客机解不出牌堆里的牌）。
     */
    waitGuanying(game, player, cards, opts) {
      opts = opts || {};
      const list = (cards || []).slice();
      return new Promise((resolve) => {
        this.pending = {
          mode: 'guanying', player, game, resolve,
          orig: list.slice(),
          top: list.slice(),
          bottom: [],
          onTop: false,
          // ★ 面板标题 / 引导文案可由调用方覆盖（张琪瑛【点化】复用本面板）
          title: opts.title || '观星',
          tip: opts.tip || '观看牌堆顶 ' + list.length + ' 张'
        };
        this.setHint(opts.hint || '【观星】：请调整牌序，排好后点【确认】。');
        this.refreshActions();
        this.render(game);
        this.renderGuanyingPanel();
      });
    }

    /** 观星面板：两排牌（左侧竖排标签）+「恢复原顺序 / 确认」 */
    renderGuanyingPanel() {
      const pd = this.pending && this.pending.mode === 'guanying' ? this.pending : null;
      const panel = $('guanying-panel');
      if (!panel) return;
      if (!pd) return this.closeGuanyingPanel();
      const row = (zone, label, list) =>
        '<div class="gy-row" data-zone="' + zone + '">' +
          '<div class="tp-label">' + label + '</div>' +
          '<div class="gy-cards" data-zone="' + zone + '">' +
            (list.length
              ? list.map((c) => '<div class="gy-card" data-id="' + c.id + '">' +
                  this.cardHTML(c) + '</div>').join('')
              : '<div class="gy-empty">（空）</div>') +
          '</div>' +
        '</div>';
      panel.innerHTML =
        '<div class="tp-title">' + escText(pd.title || '观星') + '</div>' +
        row('top', '牌堆顶', pd.top) +
        row('bottom', '牌堆底', pd.bottom) +
        '<div class="tp-foot gy-foot">' +
          '<span class="gy-tip">' + escText(pd.tip || '拖动卡牌调整顺序') + '</span>' +
          '<button class="btn" data-act="reset" type="button">恢复原顺序</button>' +
          '<button class="btn primary" data-act="ok" type="button">确认</button>' +
        '</div>';
      if (panel.classList) {
        const wasHidden = panel.classList.contains('hidden');
        panel.classList.remove('hidden');
        if (wasHidden) this.overlayRaisePanel(panel);
      }
      const acts = (typeof panel.querySelectorAll === 'function')
        ? panel.querySelectorAll('.gy-foot .btn') : [];
      Array.prototype.forEach.call(acts, (btn) => {
        if (!btn || typeof btn.addEventListener !== 'function') return;
        btn.addEventListener('click', () => {
          const act = btn.dataset ? btn.dataset.act : '';
          if (act === 'reset') {
            pd.top = pd.orig.slice();
            pd.bottom = [];
            this.renderGuanyingPanel();
            return;
          }
          this.finish({
            top: pd.top.map((c) => c.id),
            bottom: pd.bottom.map((c) => c.id)
          });
        });
      });
    }

    closeGuanyingPanel() {
      const panel = $('guanying-panel');
      this._gyDrag = null;
      this._gyDrop = null;
      if (!panel) return;
      panel.innerHTML = '';
      if (panel.classList) panel.classList.add('hidden');
      this.overlayLowerPanel(panel);
    }

    /**
     * ★ 判定结果被改写（【真仪·紫微】只改结果、不换牌）时，在展示区那张
     *   判定牌上挂一个「结果 ♠5」角标；传 null 清掉所有角标（后来有人
     *   换牌 / 下一轮判定时用）。
     */
    markJudgeOverride(result) {
      const box = $('table-card');
      if (!box) return;
      const items = this.showcaseItems().filter(
        (el) => el.classList && el.classList.contains('judge-item')
      );
      items.forEach((el) => {
        el.classList.remove('judge-overridden');
        const old = (typeof el.querySelector === 'function')
          ? el.querySelector('.judge-override') : null;
        if (old && old.parentNode) old.parentNode.removeChild(old);
      });
      if (!result) return;
      const last = items[items.length - 1];
      if (!last || typeof document === 'undefined') return;
      last.classList.add('judge-overridden');
      const badge = document.createElement('div');
      badge.className = 'judge-override' + (result.color === 'red' ? ' red' : '');
      badge.textContent = '结果 ' + (result.suit || '') + (result.rank || '');
      last.appendChild(badge);
    }

    /**
     * ★ 把一张牌移动到指定排的指定位置（观星拖动 / 点击共用）。
     * @param {object} pd   观星的 pending
     * @param {string} id   牌 id
     * @param {string} zone 'top' | 'bottom'
     * @param {number} [index] 目标下标（口径：**把这张牌取出来之后**的插入位置，
     *                  与 guanyingDropAt 一致；不传 = 排到末尾）
     * @returns {boolean} 是否真的移动了
     */
    guanyingMove(pd, id, zone, index) {
      if (!pd || (zone !== 'top' && zone !== 'bottom')) return false;
      const from = pd.top.some((c) => String(c.id) === String(id)) ? 'top'
        : (pd.bottom.some((c) => String(c.id) === String(id)) ? 'bottom' : null);
      if (!from) return false;
      // 同排内点一下（没给下标）= 位置不变，不做无意义的移动
      if (from === zone && (index == null || index < 0)) return false;
      const src = from === 'top' ? pd.top : pd.bottom;
      const dst = zone === 'top' ? pd.top : pd.bottom;
      const i = src.findIndex((c) => String(c.id) === String(id));
      const card = src.splice(i, 1)[0];
      // ★ index 已经是「取出后」的下标，不再需要「同排前移减一」的修正 ——
      //   旧代码那一步正是「前面的牌拖不到本排最后一位」的根因（会落在倒数第二）。
      const at = (index == null) ? dst.length : Math.max(0, Math.min(index, dst.length));
      dst.splice(at, 0, card);
      return true;
    }

    /**
     * 指针落在哪一排的哪个位置（用于拖动时的插入点 / 高亮）。
     * ★ 插入下标按「**去掉正在拖的这张**」之后的排列计算：某张牌中线右侧
     *   就是它前面的空位；一直拖到这一排最后一张牌的右半边 / 队列之外，
     *   index = 张数 = 排到末尾。这样「第一张直接拖到本排最后」也能一次到位。
     */
    guanyingDropAt(x, y, dragId) {
      const panel = $('guanying-panel');
      if (!panel || typeof panel.querySelectorAll !== 'function') return null;
      const rows = panel.querySelectorAll('.gy-cards');
      let best = null;
      Array.prototype.forEach.call(rows, (row) => {
        if (!row || typeof row.getBoundingClientRect !== 'function') return;
        const r = row.getBoundingClientRect();
        const inside = y >= r.top && y <= r.bottom;
        const dist = inside ? 0 : Math.min(Math.abs(y - r.top), Math.abs(y - r.bottom));
        const kids = Array.prototype.slice.call(row.querySelectorAll('.gy-card'))
          .filter((k) => !(dragId != null && k.dataset &&
            String(k.dataset.id) === String(dragId)));
        let index = kids.length;
        for (let i = 0; i < kids.length; i++) {
          const kr = kids[i].getBoundingClientRect();
          if (x < kr.left + kr.width / 2) { index = i; break; }
        }
        if (!best || dist < best.dist) {
          best = { zone: row.dataset.zone, index: index, dist: dist };
        }
      });
      return best;
    }

    /** 观星面板上的按下：记录起点（真正的拖动阈值在 move 里判断） */
    onGuanyingPointerDown(e) {
      const pd = this.pending;
      if (!pd || pd.mode !== 'guanying') return;
      const el = (e && e.target && typeof e.target.closest === 'function')
        ? e.target.closest('.gy-card') : null;
      if (!el || !el.dataset || !el.dataset.id) return;
      let rect = null;
      try { rect = el.getBoundingClientRect(); } catch (err) { rect = null; }
      this._gyDrag = {
        id: el.dataset.id, el: el, rect: rect,
        startX: e.clientX || 0, startY: e.clientY || 0,
        x: e.clientX || 0, y: e.clientY || 0,
        moved: false, ghost: null, target: null
      };
      if (typeof e.preventDefault === 'function') e.preventDefault();
    }

    onGuanyingPointerMove(e) {
      const d = this._gyDrag;
      if (!d) return;
      d.x = e.clientX || 0;
      d.y = e.clientY || 0;
      if (!d.moved && Math.abs(d.x - d.startX) + Math.abs(d.y - d.startY) < 6) return;
      if (!d.moved) {
        d.moved = true;
        if (d.el && d.el.classList) d.el.classList.add('dragging');
        this.makeGuanyingGhost(d);
      }
      if (d.ghost && d.ghost.style) {
        d.ghost.style.left = d.x + 'px';
        d.ghost.style.top = d.y + 'px';
      }
      d.target = this.guanyingDropAt(d.x, d.y, d.id);
      this.markGuanyingDrop(d.target);
    }

    onGuanyingPointerUp() {
      const d = this._gyDrag;
      this._gyDrag = null;
      if (!d) return;
      if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
      if (d.el && d.el.classList) d.el.classList.remove('dragging');
      this.markGuanyingDrop(null);
      const pd = this.pending;
      if (!pd || pd.mode !== 'guanying') return;
      if (!d.moved) {
        // 点击（没拖动）：直接换到另一排末尾，触屏也能用
        const fromTop = pd.top.some((c) => String(c.id) === String(d.id));
        if (this.guanyingMove(pd, d.id, fromTop ? 'bottom' : 'top', null)) {
          this.renderGuanyingPanel();
        }
        return;
      }
      const t = d.target || this.guanyingDropAt(d.x, d.y, d.id);
      if (!t) return;
      if (this.guanyingMove(pd, d.id, t.zone, t.index)) this.renderGuanyingPanel();
    }

    /** 拖动中的跟随浮层（克隆卡面，固定定位在指针上） */
    makeGuanyingGhost(d) {
      if (typeof document === 'undefined' || !document.createElement ||
          !document.body || !d.el || !d.rect) return;
      const g = document.createElement('div');
      g.className = 'gy-ghost';
      g.innerHTML = d.el.innerHTML;
      if (g.style) {
        g.style.width = d.rect.width + 'px';
        g.style.height = d.rect.height + 'px';
        g.style.left = d.x + 'px';
        g.style.top = d.y + 'px';
      }
      document.body.appendChild(g);
      d.ghost = g;
    }

    /** 高亮当前拖到的落点排 */
    markGuanyingDrop(target) {
      const panel = $('guanying-panel');
      if (!panel || typeof panel.querySelectorAll !== 'function') return;
      const rows = panel.querySelectorAll('.gy-cards');
      Array.prototype.forEach.call(rows, (row) => {
        if (!row || !row.classList) return;
        row.classList.toggle('drop', !!(target && target.zone === row.dataset.zone));
      });
    }

    /* ---------------- 亮牌多选面板（【称象】） ---------------- */

    /** 一组牌的点数和（A=1、J/Q/K = 11/12/13） */
    sumPoints(cards) {
      return (cards || []).reduce((s, c) =>
        s + (SGS.Cards.pointOf ? SGS.Cards.pointOf(c) : 0), 0);
    }

    /**
     * ★ 亮牌多选：亮出牌堆顶 N 张，点选其中任意张（点数和不超过 limit）。
     *   与【五谷丰登】不同：不分轮次、一次选完、可以一张都不选（【不获得】）。
     * @returns {Promise<string[]>} 选中的牌 id（不获得 → []）
     */
    waitReveal(game, player, cards, opts) {
      opts = opts || {};
      const limit = opts.limit == null ? 13 : opts.limit;
      return new Promise((resolve) => {
        this.pending = {
          mode: 'reveal', player, game, resolve,
          cards: (cards || []).slice(),
          selected: [],
          limit: limit,
          title: opts.title || '亮牌',
          note: opts.note || '',
          confirmLabel: opts.confirmLabel || '获得'
        };
        this.setHint('【' + (opts.title || '亮牌') + '】点选要获得的牌' +
          '（点数和不超过 ' + limit + '），再点面板下方的【' +
          (opts.confirmLabel || '获得') + '】；也可以选择不获得。');
        this.refreshActions();
        this.render(game);
        this.renderRevealPanel();
      });
    }

    /** 点亮牌面板里的牌：切换「获得 / 不获得」 */
    onRevealCardClick(id) {
      const pd = this.pending;
      if (!pd || pd.mode !== 'reveal') return;
      if (!pd.cards.some((c) => String(c.id) === String(id))) return;
      const i = pd.selected.indexOf(id);
      if (i >= 0) pd.selected.splice(i, 1);
      else pd.selected.push(id);
      pd.selected = pd.selected.slice();
      this.renderRevealPanel();
    }

    renderRevealPanel() {
      const pd = this.pending && this.pending.mode === 'reveal' ? this.pending : null;
      const panel = $('reveal-panel');
      if (!panel) return;
      if (!pd) return this.renderRevealView();     // 没有决策中的亮牌 → 画只读版
      const sel = pd.selected || [];
      const chosen = pd.cards.filter((c) => sel.indexOf(c.id) >= 0);
      const sum = this.sumPoints(chosen);
      const over = sum > pd.limit;
      panel.innerHTML =
        '<div class="wugu-title">' + escText(pd.title) + '</div>' +
        '<div class="wugu-sub">' + (pd.note ? escText(pd.note) + ' · ' : '') +
          '点选要获得的牌（点数和不超过 ' + pd.limit + '）</div>' +
        '<div class="wugu-cards">' +
          pd.cards.map((c) => {
            const on = sel.indexOf(c.id) >= 0;
            return '<div class="wugu-card' + (on ? ' picked' : '') + '"' +
              ' data-id="' + c.id + '">' + this.cardHTML(c) +
              (on ? '<div class="peek-badge">获得</div>' : '') + '</div>';
          }).join('') +
        '</div>' +
        '<div class="wugu-sum' + (over ? ' over' : '') + '">已选 ' + chosen.length +
          ' 张 · 点数和 ' + sum + ' / ' + pd.limit +
          (over ? '（超出上限）' : '') + '</div>' +
        '<div class="wugu-actions">' +
          '<button class="btn primary" id="reveal-confirm"' +
            (over ? ' disabled' : '') + '>' + escText(pd.confirmLabel) + '</button>' +
          '<button class="btn" id="reveal-cancel">不获得</button>' +
        '</div>';
      if (panel.classList) {
        const wasHidden = panel.classList.contains('hidden');
        panel.classList.remove('hidden');
        // ★ 亮牌面板由隐藏变可见 → 压到当前可见浮层（如五谷丰登面板）上层
        if (wasHidden) this.overlayRaisePanel(panel);
      }
      const ok = $('reveal-confirm'), no = $('reveal-cancel');
      if (ok && ok.addEventListener) {
        ok.addEventListener('click', () => {
          if (this.sumPoints(pd.cards.filter(
            (c) => pd.selected.indexOf(c.id) >= 0)) > pd.limit) return;
          this.finish(pd.selected.slice());
        });
      }
      if (no && no.addEventListener) {
        no.addEventListener('click', () => this.finish([]));
      }
    }

    closeRevealPanel() {
      this.publicReveal = null;
      const panel = $('reveal-panel');
      if (!panel) return;
      // ★ 本机正在交互选牌（【称象】的 waitReveal 还没答完）时，绝不能把
      //   交互面板关掉 —— 联机时主机的 closeRevealPanel 会作为 fx 广播过来，
      //   一旦落在「客机还在选」的窗口里，客机就再也点不到【获得】，
      //   这一问没答案 → 之后所有 ask 排队 → 全员卡死。
      //   交互面板的关闭由 finish() 自己负责。
      if (this.pending && this.pending.mode === 'reveal') return;
      panel.innerHTML = '';
      if (panel.classList) panel.classList.add('hidden');
      this.overlayLowerPanel(panel);
    }

    /**
     * ★ 公共亮牌（只读）：【称象】这类「亮出牌堆顶的牌」的技能，效果本身就是
     *   把牌摊给所有人看，因此除决策者以外的人也要显示这块面板。
     *
     *   与 waitReveal 的区别：
     *     · 不写 this.pending、不阻塞任何流程（纯展示）；
     *     · 决策者的交互面板优先级更高（renderRevealPanel 先画 pending）；
     *     · 选完用 markRevealTaken() 在被拿走的牌上打「获得」标记，
     *       closeRevealPanel() 收尾。
     *   联机时通过 FX_METHODS 广播，主客机两端看到同一批亮牌。
     */
    showRevealPublic(game, player, cards, opts) {
      opts = opts || {};
      this.publicReveal = {
        game: game || null,
        player: player || null,
        cards: (cards || []).slice(),
        taken: [],
        title: opts.title || '亮牌',
        note: opts.note || ''
      };
      this.renderRevealPanel();
    }

    /** 公共亮牌：标出被获得者拿走的牌（只读面板上的「获得」角标） */
    markRevealTaken(ids) {
      const pv = this.publicReveal;
      if (!pv) return;                       // 决策者那条路已经关掉面板 → 无需重画
      pv.taken = (ids || []).map(String);
      this.renderRevealPanel();
    }

    /** 只读亮牌面板（无按钮、不可点选） */
    renderRevealView() {
      const panel = $('reveal-panel');
      if (!panel) return;
      const pv = this.publicReveal;
      if (!pv) {
        panel.innerHTML = '';
        if (panel.classList) panel.classList.add('hidden');
        this.overlayLowerPanel(panel);
        return;
      }
      const taken = (pv.taken || []).map(String);
      const who = pv.player && pv.player.name ? pv.player.name + ' ' : '';
      panel.innerHTML =
        '<div class="wugu-title">' + escText(pv.title) + '</div>' +
        '<div class="wugu-sub">' + escText(who) +
          (pv.note ? escText(pv.note) : '亮出的牌') + '</div>' +
        '<div class="wugu-cards">' +
          pv.cards.map((c) => {
            const on = taken.indexOf(String(c.id)) >= 0;
            return '<div class="wugu-card' + (on ? ' picked' : '') + '" data-id="' +
              c.id + '">' + this.cardHTML(c) +
              (on ? '<div class="peek-badge">获得</div>' : '') + '</div>';
          }).join('') +
        '</div>';
      if (panel.classList) {
        const wasHidden = panel.classList.contains('hidden');
        panel.classList.remove('hidden');
        if (wasHidden) this.overlayRaisePanel(panel);
      }
    }

    /* ---------------- 【火计·火攻】查看目标手牌面板 ---------------- */

    /**
     * ★【诸葛亮·火计】改写的【火攻】：使用者查看目标的手牌，自己挑一张
     *   展示。面板里的牌是【正面】（使用者可以看见，不用牌背），点选只是
     *   「看 + 指定展示」，不会把牌拿走；确认后返回被选中的牌 id。
     * AI 不弹面板，由 tricks.resolveHuogong() 自动挑一张能造成伤害的。
     * 旧的「观看牌堆顶 / 控顶排序 / 代替弃置」设计已整体取消。
     */
    waitPeekHand(user, game, opts) {
      opts = opts || {};
      return new Promise((resolve) => {
        this.pending = {
          mode: 'peek', player: user, game, resolve,
          target: opts.target || null,
          cards: (opts.cards || []).slice(),
          selected: null, justPicked: null,
          confirmLabel: opts.confirmLabel || '展示',
          // ★ 面板标题 / 副标题可定制（【攻心】与【火攻】共用这套观手牌面板）
          title: opts.title || null,
          sub: opts.sub || null,
          card: opts.card || null
        };
        this.setHint(opts.hint || '查看对方手牌，点选一张展示，再点【展示】。');
        this.refreshActions();
        this.render(game);
        this.renderPeekPanel();
      });
    }

    renderPeekPanel() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'peek') return;
      const panel = $('huogong-peek-panel');
      if (!panel) return;
      const who = (pd.target && pd.target.name) || '目标';
      // ★ 标题 / 副标题：调用方没给就退回【火攻】原文案
      const title = pd.title || ('火计 · 查看 ' + who + ' 的手牌');
      const sub = pd.sub || ('点选一张让 ' + who + ' 展示，' +
        '再弃置一张与其颜色相同的手牌以造成伤害。');
      const rows = pd.cards.map((c) =>
        '<div class="peek-card' +
        (pd.selected === c.id ? ' sel' : '') +
        (pd.justPicked === c.id ? ' picked' : '') +
        '" data-id="' + c.id + '">' +
        this.cardHTML(c) +
        (pd.selected === c.id ? '<div class="peek-badge">展示这张</div>' : '') +
        '</div>').join('');
      panel.innerHTML =
        '<div class="peek-title">' + escText(title) + '</div>' +
        '<div class="peek-sub">' + escText(sub) + '</div>' +
        '<div class="peek-cards">' + rows + '</div>';
      if (panel.classList) {
        const wasHidden = panel.classList.contains('hidden');
        panel.classList.remove('hidden');
        if (wasHidden) this.overlayRaisePanel(panel);
      }
    }

    onPeekCardClick(id) {
      const pd = this.pending;
      if (!pd || pd.mode !== 'peek') return;
      if (!pd.cards.some((c) => c.id === id)) return;
      pd.selected = pd.selected === id ? null : id;
      pd.justPicked = pd.selected;
      this.refreshActions();
      this.renderPeekPanel();
    }

    confirmPeek() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'peek' || !pd.selected) return;
      this.finish(pd.selected);
    }

    closePeekPanel() {
      const panel = $('huogong-peek-panel');
      if (!panel) return;
      panel.innerHTML = '';
      if (panel.classList) panel.classList.add('hidden');
      this.overlayLowerPanel(panel);
    }

    /**
     * ★ 铁索连环目标选择：一次点 1~2 名角色（可含自己），点击顺序即目标顺序，
     *   再点已选者可取消；点操作区【确认】结束后返回 player 数组。
     */
    /**
     * ★ 多人点选（mode='chainTargets'）当前这一步可以点哪些角色。
     *   铁索连环直接用 pd.targets；带 pickSpec 的技能按自己的规则收窄：
     *   · borrow（借刀杀人）：选完第一人后，候选换成其【杀】的攻击范围
     *     （含使用者自己），与旧版「先点借刀目标、再点【杀】目标」完全一致；
     *   · male（离间）：候选恒为男性角色，靠点选切换保证两人不同。
     * 写成「纯函数 + 可序列化的 pickSpec」，联机时 pickSpec 能原样传给客机，
     * 不必把函数塞进 ask 帧。
     */
    chainCandidates(pd) {
      if (!pd) return [];
      const picked = Array.isArray(pd.picked) ? pd.picked : [];
      const spec = pd.pickSpec || null;
      const g = pd.game;
      if (spec && spec.kind === 'borrow' && picked.length && g &&
          typeof g.listTargets === 'function') {
        return g.listTargets(picked[0], { type: 'sha' }, 'sha');
      }
      if (spec && spec.kind === 'male') {
        return (pd.targets || []).filter((p) => p && p.gender === 'male');
      }
      return pd.targets || [];
    }

    waitChainTargets(user, card, targets, game, min, max, hint, opts) {
      opts = opts || {};
      min = min || 1;
      max = max || 2;
      return new Promise((resolve) => {
        this.pending = {
          mode: 'chainTargets', player: user, card, targets, game, resolve,
          min: min, max: max, picked: [],
          // ★ noCancel：强制选择（如【狂魔】「狂」角色死亡后必须重新指定），不显示取消按钮
          noCancel: !!(opts && opts.noCancel),
          // ★ pickSpec：可序列化的「候选怎么算」描述（联机也能传过去）。
          //   { kind: 'borrow' } → 选完第一人后，候选换成其【杀】的攻击范围；
          //   { kind: 'male' }   → 候选恒为男性角色（离间）。
          pickSpec: opts.pickSpec || null
        };
        this.setHint(hint || ('【' + card.name + '】请点击 ' + min + '~' + max +
          ' 名角色（可以点你自己的角色框），再点【确认】。'));
        this.refreshActions();
        this.render(game);
      });
    }

    /** 铁索连环：确认当前点选的目标 */
    confirmChainTargets() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'chainTargets') return;
      if (!pd.picked || pd.picked.length < (pd.min || 1)) return;
      const picked = pd.picked.slice();
      this.finish(picked);
    }

    closeChainHint() {
      // 与 finish 共用一套清理：脉冲高亮、已选静态高亮、序号一并清掉
      this.clearTargetPickMarks();
    }

    /**
     * ★ 通用二选一（如【雌雄双股剑】让目标选「弃一张手牌 / 令对方摸一张牌」）。
     * opts.choices = [{label, value}]，返回被点选项的 value。
     */
    waitChoice(player, game, opts) {
      // ★ opts.noSettle = 面板由「手牌数延后队列」内部弹出（【和衷】方向二选一，
      //   与【伤逝】的 waitOptional 同理）：此时 handBelowXPending() 必为 true、
      //   且正在结算的就是本面板自己 —— 走 settleBeforeAsk 会 await 等自己，
      //   死锁 2.4s 后被兜底判「卡死」清队列标志，面板延迟弹出还会被外层
      //   等待入口覆盖（一闪即逝）。
      const wait = (opts && opts.noSettle)
        ? null : this.settleBeforeAsk(game);
      return wait ? wait.then(() => this._waitChoice(player, game, opts)) : this._waitChoice(player, game, opts);
    }
    _waitChoice(player, game, opts) {
      opts = opts || {};
      const choices = (opts.choices || []).slice();
      const asCards = !!opts.asCards;
      // ★ opts.asCards：把选项显示在手牌区的牌（不显示花色和点数，真手牌
      //   先隐藏），像手牌一样点选后确认 —— 百出记录 / 奇策 / 渐营 / 锦织。
      const optionCards = asCards ? choices.map((c, i) => {
        const type = c.cardType || c.value;
        return {
          id: 'opt-' + i,
          type: type,
          name: SGS.Cards.nameOf(type) || String(c.label || type),
          suit: '', rank: '', color: 'black',
          category: SGS.Cards.categoryOf(type)
        };
      }) : null;
      return new Promise((resolve) => {
        this.pending = {
          mode: 'choice', player, game, resolve, choices,
          name: opts.name || '', desc: opts.desc || '',
          // ★ opts.cancelLabel：给「发动前的一次选择」留一个取消入口
          //   （如【烈誓】点了技能按钮、还没结算任何一项时退出）。
          cancelLabel: opts.cancelLabel || null,
          asCards: asCards,
          optionCards: optionCards,
          selected: null,
          rejectHint: opts.rejectHint || null
        };
        this.setHint(opts.desc || (asCards
          ? '请在手牌区选择一张牌，再点下方操作区确认。'
          : '请选择一项。'));
        this.refreshActions();
        this.render(game);
      });
    }

    /**
     * ★ 军争：该角色当前对外显示的身份。
     *   主公 / 已亮身份 / 自己 / 已阵亡 → 真实身份；
     *   否则若被玩家手动标记 → 返回标记身份；都没有 → null（显示「？」）。
     */
    jzShownIdentity(p) {
      const g = this.game;
      if (!p || !g || !g.identityMode || !SGS.Junzheng) return null;
      if (p.identity === 'lord' || p.identityRevealed || p === g.human || p.dead) {
        return p.identity || null;
      }
      const mark = (this._jzMarks && p.seat != null) ? this._jzMarks[p.seat] : null;
      return (mark && SGS.Junzheng.ROLE_NAMES[mark]) ? mark : null;
    }

    /** ★ 军争：该角色的身份徽标是否可由玩家点击标记 */
    isJzMarkable(p) {
      const g = this.game;
      return !!(g && g.identityMode && p && p !== g.human && !p.dead &&
        p.identity !== 'lord' && !p.identityRevealed);
    }

    /** ★ 军争：点击身份徽标 → 打开标记菜单（目标选择期间不拦截） */
    onJzBadgeClick(key, anchorEl) {
      const g = this.game;
      if (!g || !g.identityMode) return false;
      const pd = this.pending;
      if (pd && (pd.mode === 'target' || pd.mode === 'chainTargets')) return false;
      const p = this.playerByUiKey(key, g);
      if (!this.isJzMarkable(p)) return false;
      this.openJzMarkMenu(p, anchorEl);
      return true;
    }

    /** ★ 军争：打开 / 关闭身份标记菜单 */
    openJzMarkMenu(p, anchorEl) {
      if (!p || typeof document === 'undefined') return;
      const menu = $('jz-mark-menu');
      if (!menu) return;
      const J = SGS.Junzheng;
      if (!J) return;
      const cur = (this._jzMarks && p.seat != null) ? this._jzMarks[p.seat] : null;
      // 主公只有一个且本就公开，不需要标记 → 菜单只列忠 / 反 / 内
      const roles = ['loyal', 'rebel', 'renegade'];
      menu.innerHTML =
        '<div class="jz-mark-menu-title">标记 ' +
          escText(p.displayName || p.name || '') + ' 的身份</div>' +
        roles.map((r) => '<button type="button" data-jz-mark="' + r + '"' +
          (cur === r ? ' class="active"' : '') + '>' +
          escText(J.roleName(r)) + '</button>').join('') +
        (cur ? '<button type="button" class="jz-mark-clear" data-jz-mark="">清除标记</button>' : '');
      this._jzMarkSeat = p.seat;
      if (menu.classList) menu.classList.remove('hidden');
      try {
        const rect = anchorEl && typeof anchorEl.getBoundingClientRect === 'function'
          ? anchorEl.getBoundingClientRect() : null;
        const mw = 118;
        const mh = cur ? 204 : 176;
        const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
        const vh = (typeof window !== 'undefined' && window.innerHeight) || 720;
        let left = rect ? rect.left - mw + rect.width : 16;
        let top = rect ? rect.top + rect.height + 4 : 44;
        left = Math.max(8, Math.min(left, vw - mw - 8));
        top = Math.max(8, Math.min(top, vh - mh - 8));
        if (menu.style) {
          if (typeof menu.style.setProperty === 'function') {
            menu.style.setProperty('left', left + 'px');
            menu.style.setProperty('top', top + 'px');
          } else {
            menu.style.left = left + 'px';
            menu.style.top = top + 'px';
          }
        }
      } catch (e) { /* 无布局环境忽略 */ }
    }

    /** ★ 军争：写入 / 清除某座位的身份标记（role 为空 = 清除）并重绘 */
    setJzMark(seat, role) {
      if (seat == null) return;
      if (!this._jzMarks) this._jzMarks = {};
      if (role && SGS.Junzheng && SGS.Junzheng.ROLE_NAMES[role]) {
        this._jzMarks[seat] = role;
      } else {
        delete this._jzMarks[seat];
      }
      this.closeJzMarkMenu();
      if (this.game && typeof this.render === 'function') this.render(this.game);
    }

    closeJzMarkMenu() {
      this._jzMarkSeat = null;
      const menu = $('jz-mark-menu');
      if (menu && menu.classList) menu.classList.add('hidden');
      if (menu && typeof document !== 'undefined' && document) menu.innerHTML = '';
    }

    /** ★ 牌局记录折叠式：同步左上角折叠按钮 / 展开状态（全模式通用，2026-12-31） */
    syncJzLogUI() {
      const box = $('log-box');
      const btn = $('log-toggle');
      const open = !!(this._jzLogOpen && this.game);
      if (box && box.classList) box.classList.toggle('expanded', open);
      if (btn) {
        if (typeof btn.setAttribute === 'function') {
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
        if (btn.title !== undefined) {
          btn.title = open ? '点击收起牌局记录' : '点击展开牌局记录';
        }
      }
    }

    /**
     * ★ 取消等待中的军争开局设置（例如从设置页直接进入「演武」开局）：
     *   让 `waitJunzhengSetup()` 的 Promise 以 null 收尾，主流程随之退出并
     *   释放 `jzBusy`，避免之后「重开 → 返回主界面 → 军争」被误判为仍在
     *   流程中而无响应、露出底层战场残影。
     */
    cancelJunzhengSetup() {
      const c = this._jzSetupCancel;
      this._jzSetupCancel = null;
      if (typeof c === 'function') {
        try { c(); } catch (e) { /* 已收尾 */ }
      }
    }

    /**
     * ★ 军争（单机）开局设置：选择人数（5 / 8）与自己的身份，返回
     *   { count, identity, playerRole }。无界面（极简 DOM / 自测）直接回默认。
     */
    waitJunzhengSetup() {
      // ★ 同一时刻只保留一个等待中的设置面板：若上一次还悬着（重开 / 演武
      //   绕过），先把它以 null 收尾，避免旧流程永远挂着、jzBusy 卡死。
      if (typeof this._jzSetupCancel === 'function') {
        const prev = this._jzSetupCancel;
        this._jzSetupCancel = null;
        try { prev(); } catch (e) { /* 忽略 */ }
      }
      return new Promise((resolve) => {
        const box = $('jz-setup');
        if (!box || !box.classList) {
          resolve({ count: 5, identity: 'lord', playerRole: 'lord' });
          return;
        }
        try {
          this.probeBackground('jz-setup-bg-wrap', 'jz-setup-bg',
            'assets/backgrounds/background3.webp');
        } catch (e) { /* 背景探测失败不影响设置 */ }
        const state = { count: 5, identity: 'lord' };
        const countBtns = (typeof box.querySelectorAll === 'function')
          ? box.querySelectorAll('.jz-opt-count') : [];
        const roleBtns = (typeof box.querySelectorAll === 'function')
          ? box.querySelectorAll('.jz-opt-role') : [];
        const noteEl = $('jz-setup-note');
        const roleDesc = {
          lord: '主公：体力上限 +1、初始体力 +1，主公技生效；从 6 张候选武将中择一并明置',
          loyal: '忠臣：与主公同阵营；主公阵亡即告失败',
          rebel: '反贼：主公阵亡即获胜',
          renegade: '内奸：存活至其他所有角色阵亡即获胜'
        };
        const paint = () => {
          Array.prototype.forEach.call(countBtns, (b) => {
            const v = Number(b.dataset && b.dataset.count) || 5;
            if (b.classList) b.classList.toggle('active', v === state.count);
          });
          Array.prototype.forEach.call(roleBtns, (b) => {
            const v = (b.dataset && b.dataset.role) || '';
            if (b.classList) b.classList.toggle('active', v === state.identity);
          });
          if (noteEl && SGS.Junzheng) {
            const conf = SGS.Junzheng.COUNTS[state.count];
            const cfg = conf
              ? '配置：1 主公 · ' + conf.loyal + ' 忠臣 · ' + conf.rebel +
                ' 反贼 · ' + conf.renegade + ' 内奸\n'
              : '';
            noteEl.textContent = cfg + (roleDesc[state.identity] || '');
          }
        };
        Array.prototype.forEach.call(countBtns, (b) => {
          b.onclick = () => {
            state.count = (Number(b.dataset && b.dataset.count) === 8) ? 8 : 5;
            paint();
          };
        });
        Array.prototype.forEach.call(roleBtns, (b) => {
          b.onclick = () => {
            const v = b.dataset && b.dataset.role;
            if (v && SGS.Junzheng && SGS.Junzheng.ROLE_NAMES[v]) {
              state.identity = v;
              paint();
            }
          };
        });
        const startBtn = $('jz-setup-start');
        const backBtn = $('btn-jz-back');
        const net = SGS.Net && SGS.Net.UI;
        // ★ 联机军争：与其他模式共用同一条折叠式联机面板（#net-bar，含中继服务器栏）。
        //   切到 junzheng 模式后 net-bar 被挪进 #jz-net-mount，由 NetUI 负责全部接线。
        let settled = false;
        const cancel = () => { closeSetup(null); };
        const closeSetup = (val) => {
          if (settled) return;
          settled = true;
          if (this._jzSetupCancel === cancel) this._jzSetupCancel = null;
          if (backBtn) backBtn.onclick = null;
          if (startBtn) startBtn.onclick = null;
          if (net) net.onJzRoomStart = null;
          box.classList.add('hidden');
          resolve(val);
        };
        this._jzSetupCancel = cancel;
        if (startBtn) {
          startBtn.onclick = () => closeSetup({
            count: state.count,
            identity: state.identity,
            playerRole: state.identity
          });
        }
        // 左上角「返回主界面」：关闭设置层并回到模式选择，不创建对局
        if (backBtn) {
          backBtn.onclick = () => {
            closeSetup(null);
            this.backToModeScreen();
          };
        }
        if (net) {
          if (typeof net.setMode === 'function') {
            try { net.setMode('junzheng'); } catch (e) { /* 面板未挂载 */ }
          }
          // 联机军争创建 / 加入成功后（NetUI.openRoom）结束设置流程，避免再开单机局
          net.onJzRoomStart = () => closeSetup(null);
        }
        paint();
        box.classList.remove('hidden');
      });
    }

    /**
     * ★ 军争（单机）选将：从候选（主公 6 张 / 其余 4 张）里选一名，
     *   返回角色 id。opts：{ title, sub, info, role, seat, kicker }
     *   opts.seat 有值时第一行提示「你的局内号位：X号位」（与联机军争选将同款）。
     *   无界面时直接返回第一张候选。
     */
    waitJunzhengPick(cards, opts) {
      opts = opts || {};
      return new Promise((resolve) => {
        const list = (cards || []).filter(Boolean);
        if (!list.length) { resolve(null); return; }
        const box = $('jz-pick');
        if (!box || !box.classList || typeof document === 'undefined') {
          resolve(list[0].id);
          return;
        }
        try {
          this.probeBackground('jz-pick-bg-wrap', 'jz-pick-bg',
            'assets/backgrounds/background3.webp');
        } catch (e) { /* 背景探测失败不影响选将 */ }
        const kicker = $('jz-pick-kicker');
        if (kicker && opts.kicker) kicker.innerHTML = opts.kicker;
        const titleEl = $('jz-pick-title');
        if (titleEl) titleEl.textContent = opts.title || '选择你的武将';
        const subEl = $('jz-pick-sub');
        if (subEl) subEl.textContent = opts.sub || '从候选武将中选择一名';
        const infoEl = $('jz-pick-info');
        if (infoEl) {
          // ★ 座位号提示（与联机军争选将 renderJzPick 同款）：第一行局内号位，
          //   之后接身份信息；两项都没有时隐藏整行。
          const seatNo = opts.seat != null
            ? (SGS.seatLabel ? SGS.seatLabel(Number(opts.seat)) : opts.seat) : '';
          const infoLines = [];
          if (seatNo) infoLines.push('你的局内号位：' + seatNo + '号位');
          if (opts.info) infoLines.push(opts.info);
          const infoText = infoLines.join('\n');
          infoEl.textContent = infoText;
          if (infoEl.classList) infoEl.classList.toggle('hidden', !infoText);
        }
        // ★ 主公已明置武将：在提示下方用同款角色框展示（单机选将）
        const lordBox = $('jz-lord-pick');
        const lordCard = $('jz-lord-pick-card');
        const lordChar = opts.lordCharId
          ? ((SGS.Characters || {})[opts.lordCharId] || null) : null;
        if (lordBox) {
          if (lordChar) {
            if (lordCard) {
              let hero = '';
              try { hero = this.pickHeroHTML(lordChar) || ''; } catch (e) { hero = ''; }
              lordCard.innerHTML = hero;
            }
            if (lordBox.classList) lordBox.classList.remove('hidden');
          } else {
            if (lordCard) lordCard.innerHTML = '';
            if (lordBox.classList) lordBox.classList.add('hidden');
          }
        }
        const boxCards = $('jz-pick-cards');
        if (!boxCards) { resolve(list[0].id); return; }
        boxCards.innerHTML = list.map((c) =>
          '<div class="pick-slot jz-pick-slot" data-id="' + escText(c.id) + '">' +
            this.pickHeroHTML(c) +
            '<button class="pick-btn jz-pick-btn" data-id="' + escText(c.id) +
              '" type="button">选择此将 <em>→</em></button>' +
          '</div>').join('');
        const heroes = (typeof boxCards.querySelectorAll === 'function')
          ? boxCards.querySelectorAll('.pick-hero') : [];
        Array.prototype.forEach.call(heroes, (hero) => {
          if (hero && typeof hero.addEventListener === 'function') {
            this.bindHoldInfo(hero, { group: () => heroes });
          }
        });
        const finish = (id) => {
          const btns = (typeof boxCards.querySelectorAll === 'function')
            ? boxCards.querySelectorAll('button') : [];
          Array.prototype.forEach.call(btns, (b) => { b.disabled = true; });
          box.classList.add('hidden');
          resolve(id);
        };
        const btns = (typeof boxCards.querySelectorAll === 'function')
          ? boxCards.querySelectorAll('.jz-pick-btn') : [];
        Array.prototype.forEach.call(btns, (btn) => {
          btn.addEventListener('click', (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            const id = btn.dataset && btn.dataset.id;
            const c = list.find((x) => String(x.id) === String(id));
            if (c) finish(c.id);
          });
        });
        box.classList.remove('hidden');
      });
    }

    /**
     * ★ 斗地主（单机）：选完武将后询问「是否叫地主」。
     *   叫了 → 玩家当地主（一号位，体力上限 +1、初始体力 +1，获得【飞扬】【跋扈】）；
     *   不叫 → 随机一名 AI 当地主，玩家随机落在 2 / 3 号位当农民。
     *   必须**在建局之前**问完：地主体力上限 / 身份技能都在构造函数里定。
     * @returns {Promise<boolean>} 是否叫地主
     */
    waitDdzCall() {
      return new Promise((resolve) => {
        const box = $('ddz-call');
        if (!box || !box.classList) { resolve(true); return; }
        const yes = $('dc-yes');
        const no = $('dc-no');
        const done = (v) => {
          box.classList.add('hidden');
          // 叫地主面板收起后，选将层才真正退出（面板是盖在选将层之上的）
          const sc = $('start-screen');
          if (sc && sc.classList) sc.classList.add('hidden');
          if (yes) yes.onclick = null;
          if (no) no.onclick = null;
          resolve(!!v);
        };
        if (yes) yes.onclick = () => done(true);
        if (no) no.onclick = () => done(false);
        box.classList.remove('hidden');
      });
    }

    /**
     * 目标牌区选牌：弹出「顺手牵羊 / 过河拆桥 / 寒冰剑」面板。
     * （★【火攻】不再用此面板，改为 waitPick 走手牌区默认选牌动画。）
     * 默认可来自手牌区 / 装备区 / 判定区任意区域（zones.js）。
     * opts.excludeDelayed（寒冰剑）= true 时判定区只展示、不可选。
     * opts.need > 1（寒冰剑）= 一次点选多张，按点击顺序返回 id 数组；
     * opts.allowCancel = 给「不弃置」按钮。
     * opts.hint 可覆盖面板内引导文案。返回单张 id 或 id 数组。
     * 使用者是 AI 时面板同样展示，稍作停顿后自动选牌并确认。
     */
    waitTrickCard(game, user, target, trickCard, opts) {
      opts = opts || {};
      const excludeDelayed = !!opts.excludeDelayed;
      // ★ atMost：可选 0 ~ need 张（【破军】「至多 X 张」），确认时允许少选 / 不选
      const atMost = !!opts.atMost;
      const need = Math.max(1, opts.need || 1);
      const multi = need > 1 || atMost;
      // ★ 防御：目标区域里根本没有可选牌时不再等玩家点牌 —— 面板里一个
      //   可点的格子都没有，确认按钮也永远点不亮，玩家只能卡在「等待中」。
      //   典型场景：【和衷】多结算时第二次【过河拆桥】/【顺手牵羊】，
      //   第一轮已经把目标唯一的牌拆走 / 牵走，第二轮无牌可选。
      const zoneList = (SGS.Zones && typeof SGS.Zones.list === 'function')
        ? SGS.Zones.list(target) : [];
      let pool = opts.handOnly
        ? zoneList.filter((e) => e.zone === 'hand') : zoneList;
      if (excludeDelayed) pool = pool.filter((e) => e.zone !== 'delayed');
      if (opts.onlySuit) pool = pool.filter((e) => e.card && e.card.suit === opts.onlySuit);
      if (opts.horseOnly) {
        pool = pool.filter((e) => e.zone === 'equip' &&
          (e.zoneKey === 'horsePlus' || e.zoneKey === 'horseMinus'));
      }
      if (!pool.length) return Promise.resolve(multi ? [] : null);
      // ★ 只有发动者本人（决策者）才显示选牌界面；AI / 其他角色操作时不显示
      const showPanel = (typeof SGS.isDecider === 'function')
        ? !!SGS.isDecider(user) : !!(user && user.isHuman);
      return new Promise((resolve) => {
        this.pending = {
          mode: 'trick', player: user, target, trickCard, game, resolve,
          showPanel: showPanel,
          selected: multi ? [] : null, justPicked: null,
          auto: !SGS.isDecider(user),
          excludeDelayed: excludeDelayed, need: need, multi: multi,
          atMost: atMost,
          cancelLabel: opts.cancelLabel || null,
          handOnly: !!opts.handOnly, onlySuit: opts.onlySuit || null,
          horseOnly: !!opts.horseOnly,
          // ★【和衷】多结算的第二轮：允许 AI / 自动演示退一步拿判定区的牌
          allowDelayed: !!opts.allowDelayed,
          allowCancel: !!opts.allowCancel,
          customHint: opts.hint || null
        };
        // ★ 非发动者（如 AI / 其他角色发动）不再一律提示「对方正在使用…」：
        //   只有目标正好是本机玩家自己时才提示，目标为其他人时保持静默。
        //   本机玩家 = isHuman 且非远端（联机客机自己的角色 isRemote=false）。
        const targetIsLocalPlayer = !!(target && target.isHuman && !target.isRemote);
        this.setHint(SGS.isDecider(user)
          ? (opts.hint || ('【' + trickCard.name + '】：在上方目标牌区（手牌 / 装备 / 判定区）选一张牌。'))
          : (targetIsLocalPlayer
            ? '对方正在使用【' + trickCard.name + '】…'
            : ''));
        this.refreshActions();
        this.render(game);
        if (showPanel) this.renderTargetPanel();
        else this.closeTargetPanel();

        if (!SGS.isDecider(user)) {
          SGS.sleep(650).then(() => {
            const cur = this.pending;
            if (!cur || cur.mode !== 'trick' || !cur.auto) return;
            let all = cur.handOnly
              ? SGS.Zones.list(cur.target).filter((e) => e.zone === 'hand')
              : (excludeDelayed ? SGS.Zones.disposable(cur.target) : SGS.Zones.list(cur.target));
            if (cur.onlySuit) all = all.filter((e) => e.card.suit === cur.onlySuit);
            // ★【麒麟弓】：AI / 自动演示时也只能从装备区坐骑里挑，不能拿手牌凑数
            if (cur.horseOnly) {
              all = all.filter((e) => e.zone === 'equip' &&
                (e.zoneKey === 'horsePlus' || e.zoneKey === 'horseMinus'));
            }
            // ★【顺手牵羊】/【过河拆桥】按「对谁用」收窄素材：
            //   队友只拆判定区，敌人只拿手牌 / 装备区（AI 优化，真人不受限）
            //   ★ 多结算的第二轮（cur.allowDelayed）：收窄后一张都不剩时，
            //   退一步只拿判定区的牌 —— 这一次结算已经没法退回了，
            //   与其空过，不如把目标判定区的牌拆掉 / 牵走。
            all = this.trickZoneFilter(all, cur.player, cur.target,
              cur.trickCard, cur.game, { allowDelayed: cur.allowDelayed });
            // ★【顺手牵羊】+【张春华】/【沮授】：对面装备区有【诸葛连弩】就先牵它
            //   （连弩对这两个角色是质变，也顺手拆掉对手的多刀）。
            all = this.preferTrickEntries(all, user, cur.trickCard);
            if (!all.length) { this.closeTargetPanel(); this.finish(multi ? [] : null); return; }
            const pool = all.slice();
            const picks = [];
            for (let i = 0; i < cur.need && pool.length; i++) {
              picks.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
            }
            cur.selected = multi ? picks.map((e) => e.id) : picks[0].id;
            cur.justPicked = cur.selected;
            if (cur.showPanel) this.renderTargetPanel();
            SGS.sleep(280).then(() => {
              const ok = multi
                ? (Array.isArray(cur.selected) && cur.selected.length >= cur.need)
                : !!cur.selected;
              if (this.pending === cur && ok) this.confirmTrickCard();
            });
          });
        }
      });
    }

    /**
     * ★【顺手牵羊】/【过河拆桥】/【利驭】的素材范围（**AI / 自动演示**口径）：
     *   · 目标是队友 → 只拿判定区的牌（乐不思蜀 / 兵粮寸断 / 闪电），
     *     即「帮队友解控」；
     *   · 目标是敌人（含 1v1 的唯一对手）→ 只拿手牌 / 装备区，
     *     绝不替对手拆掉他自己判定区里的负面牌（那等于帮他解控）。
     * 没有符合的牌时返回**空数组**：宁可不用，也不乱拆 —— 旧实现会退回
     * 原集合，于是拆掉了队友的手牌 / 替敌人解了控。
     * 真人操作不受此限制：目标牌区面板仍然三个区域都能点。
     *
     * opts.allowDelayed（【和衷】多结算的第二轮）：收窄后为空时**只回退到
     * 判定区**（不含队友的手牌 / 装备区）—— 这张牌已经结算到第二轮，
     * 空过等于白用一张牌，拆掉目标判定区的一张更划算。
     */
    trickZoneFilter(entries, user, target, trickCard, game, opts) {
      const list = entries || [];
      const t = trickCard && trickCard.type;
      if (t !== 'shunshou' && t !== 'guohe' && t !== 'liyu') return list;
      const g = game || this.game;
      const ally = !!(g && g.teamMode && typeof g.isTeammate === 'function' &&
        g.isTeammate(user, target));
      const out = list.filter((e) => (ally ? e.zone === 'delayed' : e.zone !== 'delayed'));
      // ★ 多结算第二轮的回退：**只**放开判定区，绝不把队友手牌 / 装备搭进来
      if (!out.length && opts && opts.allowDelayed) {
        return list.filter((e) => e.zone === 'delayed');
      }
      // ★【利驭】：吕布有存活队友时优先拿非装备牌 —— 拿装备会触发「对手指定
      //   吕布那边的人挨【决斗】」（lvbu.pickDuelVictim），等于替对手打队友。
      //   与 game.pickDisposables 共用 ai.liyuPreferPool 这一份口径。
      if (t === 'liyu' && g && g.ai && typeof g.ai.liyuPreferPool === 'function') {
        return g.ai.liyuPreferPool(g, user, out);
      }
      return out;
    }

    /**
     * ★ 目标牌区选牌的偏好（AI / 自动演示用）：
     *   【顺手牵羊】+【张春华】/【沮授】：能把【诸葛连弩】牵走就先牵它
     *   （连弩对这两个角色是质变，也顺手拆掉对手的多刀）。
     *   其它情况原样返回 —— 收窄候选池，后面的随机选牌逻辑不变。
     */
    preferTrickEntries(list, user, trickCard) {
      const all = list || [];
      if (!trickCard || trickCard.type !== 'shunshou') return all;
      if (!(SGS.Equipment && SGS.Equipment.wantsCrossbow &&
            SGS.Equipment.wantsCrossbow(user))) return all;
      const cross = all.filter((e) => e.card && e.card.type === 'zhugeliannu');
      return cross.length ? cross : all;
    }

    /**
     * 「可以」类装备技能询问（【八卦阵】判定闪 /【朱雀羽扇】普通杀改火杀）。
     * 与角色技能按钮（右下）不同，这里只问「发动 / 不发动」两个按钮，
     * 放在操作区（手牌上方），避免抢占技能位。返回 boolean。
     *
     * opts：name 技能名、desc 引导文案、yes / no 可自定义按钮文案。
     * AI 侧不走这里，由 ai.askOptional() 直接决策。
     */
    waitOptional(player, game, opts) {
      opts = opts || {};
      return new Promise((resolve) => {
        this.pending = {
          mode: 'optional', player: player, game: game, resolve: resolve,
          optName: opts.name || '技能',
          yes: opts.yes || null,
          no: opts.no || null
        };
        this.setHint(opts.desc || '');
        this.refreshActions();
        this.render(game);
      });
    }

    /**
     * ★【无懈可击】响应询问：使用 / 不使用 / 本轮不使用。
     * 第三个按钮会把 optOut 传给规则层，整张锦囊（含 AOE 后续目标与
     * 无懈打无懈的嵌套链）都不再询问该玩家，省去逐个点击。
     */
    waitWuXie(player, game, opts) {
      opts = opts || {};
      const cardName = opts.card ? opts.card.name : '锦囊';
      const targetName = opts.target ? opts.target.name : '';
      const userName = opts.user ? opts.user.name : '';
      const last = opts.lastWuXie ? opts.lastWuXie.name : '';
      // 本轮若无人再出无懈，最初那张锦囊最终是生效还是失效。
      // 每张无懈翻转一次：奇数张 → 失效，偶数张（含 0 张）→ 生效。
      const finalWord = opts.negated ? '失效' : '生效';
      let hint;
      if (last) {
        // ★ 无懈打无懈：说清这张无懈是抵消「谁的无懈」，以及不抵消的后果。
        hint = '【无懈可击】：是否使用【无懈可击】抵消 ' + last +
          ' 的【无懈可击】效果？若不抵消，此时 ' +
          (userName ? userName + ' 的' : '') + '【' + cardName + '】' + finalWord + '。';
      } else {
        hint = '【无懈可击】：是否使用【无懈可击】抵消【' + cardName + '】' +
          (targetName ? '对 ' + targetName + ' ' : '') +
          '的效果？若不抵消，【' + cardName + '】将' + finalWord + '。';
      }
      return new Promise((resolve) => {
        this.pending = {
          mode: 'wuxie', player: player, game: game, resolve: resolve,
          card: opts.card || null, target: opts.target || null,
          source: opts.source || null, user: opts.user || null,
          lastWuXie: opts.lastWuXie || null,
          hintText: hint,
          allowOptOut: !!opts.multiTarget
        };
        this.setHint(hint);
        this.refreshActions();
        this.render(game);
      });
    }

    /** 从「使用【无懈可击】」按钮进入默认手牌选牌动画 */
    pickWuXieCard() {
      const pd = this.pending;
      if (!pd || pd.mode !== 'wuxie') return;
      this.waitPick(pd.player, pd.game, {
        need: 1,
        filter: (c) => c.type === 'wuxiekeji',
        confirmLabel: '无懈可击', cancelLabel: '返回',
        hint: '【无懈可击】：请从手牌区点选一张【无懈可击】。',
        rejectHint: '只有【无懈可击】能用于这次响应。'
      }).then((id) => {
        // ★ 选牌期间可能已经有新的 ask 到达并设置了新的 pending（联机重传 /
        //   下一次询问）：绝不能把旧的无懈询问对象重新顶回去，否则新询问
        //   被吞掉，主机永远等不到那一步，表现就是「全员卡死」。
        if (this.pending && this.pending !== pd) return;
        // ★ waitPick 的确认/取消已经把自己的 pending 清掉了；这里要结束的是
        //   外层无懈询问。必须先把它恢复成当前 pending，否则 finish() 会
        //   因 this.pending 为 null 直接返回，外层 Promise 永远挂起。
        if (id) {
          this.pending = pd;
          this.finish(id);
        } else {
          // 取消选牌 → 回到询问按钮，不消耗这次响应机会
          this.pending = pd;
          // ★ 恢复外层无懈链提示（waitPick 期间被「请从手牌区点选」覆盖过）
          if (pd.hintText) this.setHint(pd.hintText);
          this.refreshActions();
          this.render(pd.game);
        }
      });
    }

    /* ---------------- 结算 ---------------- */

    showGameOver(win, game) {
      // 结算画面出现后 BGM 停止（再来一局走游戏内重开，新局会重新 startBgm）
      try { if (SGS.Audio && SGS.Audio.pauseBgm) SGS.Audio.pauseBgm(); }
      catch (e) { /* 静默 */ }
      const g = game || this.game;
      // ★ 军争结算层用半透明遮罩（.jz-result），能看见战斗结束时的战场背景
      const rs = $('result-screen');
      if (rs && rs.classList && typeof rs.classList.toggle === 'function') {
        rs.classList.toggle('jz-result', !!(g && g.identityMode));
      }
      $('result-text').textContent = win ? '🎉 你赢了！' : '💀 你输了';
      if (g && g.ddzMode) {
        const role = (g.human && g.human.role === 'landlord') ? '地主' : '农民';
        $('result-sub').textContent = win
          ? '你所在的「' + role + '」一方获胜，对局结束。'
          : '你所在的「' + role + '」一方全部阵亡，再来一局吧。';
        $('result-screen').classList.remove('hidden');
        return;
      }
      if (g && g.identityMode && SGS.Junzheng) {
        const myRole = SGS.Junzheng.roleName(g.human && g.human.identity) || '未知';
        const res = g.identityWinner;
        $('result-sub').textContent = win
          ? '你的身份「' + myRole + '」所在阵营获胜' +
            (res ? '（' + res.label + '）' : '') + '，对局结束。'
          : '你的身份「' + myRole + '」所在阵营失败' +
            (res ? '（' + res.label + ' 获胜）' : '') + '，再来一局吧。';
        $('result-screen').classList.remove('hidden');
        return;
      }
      $('result-sub').textContent = win
        ? (this.vsAI === false ? '对手体力归零，对局结束。' : 'AI 体力归零，对局结束。')
        : '你的体力归零，再来一局吧。';
      $('result-screen').classList.remove('hidden');
    }
  }

  UI.prototype.SHOWCASE_LIMIT = 5;   // 常规展示上限；阵亡弃置条目豁免

  SGS.UI = UI;
})(typeof window !== 'undefined' ? window : globalThis);
