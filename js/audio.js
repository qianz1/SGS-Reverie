/**
 * audio.js — 战斗界面背景音乐 + 角色技能 / 阵亡语音。
 *
 * 素材约定（文件缺失或解码失败一律静默跳过，绝不打断对局）：
 *   · BGM      assets/backgrounds/background-battle.m4a          （循环播放）
 *   · 技能语音 assets/voices/<势力大写>-<角色名拼音>_<技能拼音><编号>.webm
 *              例：SHEN-ZhaoYun_LongHun0.webm（神赵云·龙魂 第 1 段）
 *                  SHEN-ZhaoYun_LongHun1.webm（神赵云·龙魂 第 2 段）
 *              ★ 编号从 **0** 开始递增；同一角色同一技能有几段就放几个文件，
 *                发动时**随机挑一段**播（不登记、不写清单，运行时自动探测）。
 *                往目录里再加一个 `…_LongHun2.webm` 就自动多一个候选，无需改代码。
 *   · 阵亡语音 assets/voices/<势力大写>-<角色名拼音>_ZhenWang.webm
 *              例：SHEN-ZhaoYun_ZhenWang.webm（阵亡语音没有编号，一局一次）
 *   · 使用牌语音 assets/voices/cards/NN【男|女】牌名.mp3
 *              例：01【男】杀.mp3 / 09【女】无懈可击.mp3
 *              按使用者 char.gender 区分男女（female → 女，其余 → 男）。
 *              只覆盖素材清单里的 20 种牌；【桃】/ 装备牌等没有对应文件，
 *              自动静默跳过。文件名含中文与【】，浏览器会对 src 自动做
 *              percent-encode，这里保留原样便于核对。
 *   · 作用音效 assets/sounds/NN【音效】名称.mp3
 *              01/02 普杀 -1/-2、03/04 雷杀 -1/-2、05/06 火杀 -1/-2
 *              （-1 = 受到 1 点伤害，-2 = 受到 2 点及以上伤害）、
 *              07 加血（所有形式）、08 体失（失去体力）、09 闪电、10 装备。
 *              受【火攻】的伤害固定走 06；【闪电】固定走 09。
 *              伤害按「最终实际点数」判定（藤甲加伤 / 白银狮子减伤之后）。
 *              由 Game.damage() / Game.healPlayer() / Game.useEquip() 触发，
 *              与「使用牌语音」「技能语音」是三条独立链路，互不冲突。
 *
 * <势力大写>-<角色名拼音> 直接复用角色立绘文件名（core.js 的
 * SGS.characterImageFile 已统一补势力前缀），去掉扩展名即可，所以
 * 新增角色只要按老规则放立绘，语音命名自动跟着走，不需要再登记一份。
 *
 * ★ 只播【角色技能】：技能名在 SKILL_PINYIN 里才播；【朱雀羽扇】【八卦阵】
 *   【丈八蛇矛】【寒冰剑】等装备技能没有对应语音，横幅照旧、音频不播。
 *   【八阵】是例外：它是角色锁定技，但发动点不在「装上装备」，而在
 *   Game.askRespond() 里「诸葛亮装备区无防具 + 需要【闪】+ 使用虚拟
 *   八卦阵判定」的那一刻（判定红 / 黑都算使用），由 game.js 显式
 *   announceSkill(target, '八阵') 触发 → 大字 + BaZhen 语音。
 *
 * ★ 浏览器自动播放策略：BGM 只在「点选择此将」这次真实用户手势之后启动
 *   （main.js 调用 startBgm）；play() 被拒绝 / 文件 404 / 无 Audio 环境
 *   全部静默降级，规则与动画链路完全不受影响。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});

  const BGM_URL = 'assets/backgrounds/background-battle.m4a';
  const VOICE_DIR = 'assets/voices/';
  const CARD_DIR = VOICE_DIR + 'cards/';
  const SOUND_DIR = 'assets/sounds/';
  // ★ 背景音乐整体上限 = 原基准 0.34 的 60%（用户口径：改后的 100% = 原 60%）
  const BGM_VOLUME = 0.204;
  const VOICE_VOLUME = 0.9;
  const CARD_VOLUME = 0.9;
  const EFFECT_VOLUME = 0.85;
  const SKILL_DEDUPE_MS = 420;
  const CARD_DEDUPE_MS = 260;
  /** 同一技能最多探测多少段语音（防呆；正常 1~3 段） */
  const MAX_VOICE_VARIANTS = 12;
  /** 单次「这段语音在不在」的探测超时（超时 = 说不准，下次再探，不当作没有） */
  const VOICE_PROBE_MS = 2500;

  /** 作用音效文件名（用户提供，放在 assets/sounds/） */
  const SOUND_FILE = {
    'sha-1':    '01【音效】普杀-1.mp3',
    'sha-2':    '02【音效】普杀-2.mp3',
    'leisha-1': '03【音效】雷杀-1.mp3',
    'leisha-2': '04【音效】雷杀-2.mp3',
    'huosha-1': '05【音效】火杀-1.mp3',
    'huosha-2': '06【音效】火杀-2.mp3',
    'heal':     '07【音效】加血.mp3',
    'self':     '08【音效】体失.mp3',
    'shandian': '09【音效】闪电.mp3',
    'equip':    '10【音效】装备.mp3'
  };

  /**
   * 使用 / 打出牌的语音：牌型 → [素材编号, 牌名]。
   * 只登记用户提供的 20 种 mp3；【桃】、装备牌、丈八蛇矛等没有素材，
   * playCard() 查不到就静默跳过，不打断对局。
   * 转化牌按「当作的牌型」播（♦ 当火【杀】→ 02 火杀，♠ 当【无懈可击】→ 09）。
   */
  const CARD_VOICE = {
    sha:              ['01', '杀'],
    huosha:           ['02', '火杀'],
    leisha:           ['03', '雷杀'],
    shan:             ['04', '闪'],
    juedou:           ['05', '决斗'],
    jiu:              ['06', '酒'],
    huogong:          ['07', '火攻'],
    shandian:         ['08', '闪电'],
    wuxiekeji:        ['09', '无懈可击'],
    shunshou:         ['10', '顺手牵羊'],
    guohe:            ['11', '过河拆桥'],
    lebusishu:        ['12', '乐不思蜀'],
    bingliangcunduan: ['13', '兵粮寸断'],
    nanman:           ['14', '南蛮入侵'],
    wanjian:          ['15', '万箭齐发'],
    taoyuan:          ['16', '桃园结义'],
    jiedaosharen:     ['17', '借刀杀人'],
    tiesuolianhuan:   ['18', '铁索连环'],
    wuzhong:          ['19', '无中生有'],
    wugufengdeng:     ['20', '五谷丰登']
  };
  /** 中文牌名反查，兼容调用方偶尔直接传 asName（'闪' / '无懈可击'） */
  const CARD_VOICE_BY_NAME = {};
  Object.keys(CARD_VOICE).forEach((k) => {
    CARD_VOICE_BY_NAME[CARD_VOICE[k][1]] = CARD_VOICE[k];
  });

  /** 角色技能中文名 → 文件名里的拼音段。装备技能不列入（无对应语音）。 */
  const SKILL_PINYIN = {
    '咆哮': 'PaoXiao',
    '替身': 'TiShen',
    '龙胆': 'LongDan',
    '涯角': 'YaJiao',
    '无双': 'WuShuang',
    '利驭': 'LiYu',
    '离间': 'LiJian',
    '闭月': 'BiYue',
    '苦肉': 'KuRou',
    '诈降': 'ZhaXiang',
    '绝境': 'JueJing',
    '龙魂': 'LongHun',
    '渐营': 'JianYing',
    '矢北': 'ShiBei',
    '火计': 'HuoJi',
    '看破': 'KanPo',
    '八阵': 'BaZhen',
    '藏拙': 'CangZhuo',
    '连环': 'LianHuan',
    '涅槃': 'NiePan',
    '绝情': 'JueQing',
    '伤逝': 'ShangShi',
    '翦灭': 'JianMie',
    '三陈': 'SanChen',
    '昭讨': 'ZhaoTao',
    '破竹': 'PoZhu',
    '称象': 'ChengXiang',
    '仁心': 'RenXin',
    '枭姬': 'XiaoJi',
    '结姻': 'JieYin',
    '反馈': 'FanKui',
    '鬼才': 'GuiCai',
    // ★ 迟暮的丞相·诸葛亮 / 甄宓
    '观星': 'GuanXing',
    '空城': 'KongCheng',
    '倾国': 'QingGuo',
    '洛神': 'LuoShen',
    // ★ 中才之相·费祎
    '晏如': 'YanRu',
    '和衷': 'HeZhong',
    // ★ 超世之英杰·神曹操（【飞影】没有语音，不登记 → skillUrl 返回 null，不播）
    '归心': 'GuiXin',
    // ★ 禳祷西东·张琪瑛（法箓 / 真仪 / 点化 各 2 段，另有点阵亡 ZhenWang）
    '法箓': 'FaLu',
    '真仪': 'ZhenYi',
    '点化': 'DianHua',
    // ★ 负俗的夭才·戏志才（天妒 / 先辅 / 筹策 各 2 段）
    '天妒': 'TianDu',
    '先辅': 'XianFu',
    '筹策': 'ChouCe',
    // ★ 双剑化龙·张华（弼昏 / 剑合 / 穿屋 各 2 段）
    '弼昏': 'BiHun',
    '剑合': 'JianHe',
    '穿屋': 'ChuanWu',
    // ★ 矜持之花·大乔（国色 / 流离）
    '国色': 'GuoSe',
    '流离': 'LiuLi',
    // ★ 江东神女·潘淑（威仪 / 锦织）
    '威仪': 'WeiYi',
    '锦织': 'JinZhi',
    // ★ 跻路踌躇·张松（强识 / 献图）
    '强识': 'QiangShi',
    '献图': 'XianTu',
    // ★ 士别三日·吕蒙（克己 / 勤学 / 博图 / 攻心）
    '克己': 'KeJi',
    '勤学': 'QinXue',
    '博图': 'BoTu',
    '攻心': 'GongXin',
    // ★ 怀刃自誓·荀采（族）（烈誓 / 点盏 / 还阴 / 蹈节）
    '烈誓': 'LieShi',
    '点盏': 'DianZhan',
    '还阴': 'HuanYin',
    '蹈节': 'DaoJie',
    '仁德': 'RenDe',
    '激将': 'JiJiang',
    '奸雄': 'JianXiong',
    '护驾': 'HuJia',
    '制衡': 'ZhiHeng',
    '救援': 'JiuYuan',
    '雷击': 'LeiJi',
    '鬼道': 'GuiDao',
    '黄天': 'HuangTian',
    // ★ 魔仕·李儒（绝策 / 灭计 / 焚城 各 1 段起，素材后补自动生效）
    '绝策': 'JueCe',
    '灭计': 'MieJi',
    '焚城': 'FenCheng',
    // ★ 慨然入幕·荀攸（族）（百出 / 奇策；蹈节已在上方登记）
    '百出': 'BaiChu',
    '奇策': 'QiCe',
    // ★ 誓卫吴疆·徐盛（破军）
    '破军': 'PoJun',
    // ★ 赤壁的火神·神周瑜（琴音 / 业炎）
    '琴音': 'QinYin',
    '业炎': 'YeYan',
    // ★ 荡宇的捷拳·魔吕布（夺炁 / 狂魔 / 罡拳；素材后补自动生效）
    '夺炁': 'DuoQi',
    '狂魔': 'KuangMo',
    '罡拳': 'GangQuan',
    // ★ 庄姝晏晏·吴苋（族）（移荣 / 贵相 / 穆荫；素材后补自动生效）
    '移荣': 'YiRong',
    '贵相': 'GuiXiang',
    '穆荫': 'MuYin',
    // ★ 霸业的继承者·曹丕（行殇 / 放逐 / 颂威；素材后补自动生效）
    '行殇': 'XingShang',
    '放逐': 'FangZhu',
    '颂威': 'SongWei',
    // ★ 独断的外交家·鲁肃（好施 / 缔盟；素材后补自动生效）
    '好施': 'HaoShi',
    '缔盟': 'DiMeng',
    // ★ 宏汉公衡·荀彧（族）（定安 / 抚宁；蹈节已在上方登记）
    '定安': 'DingAn',
    '抚宁': 'FuNing',
    // ★ 羽生幻世·云外镜（幻）（镜转 / 相生 / 皆空 / 净空 / 浮生；素材后补自动生效）
    '镜转': 'JingZhuan',
    '相生': 'XiangSheng',
    '皆空': 'JieKong',
    '净空': 'JingKong',
    '浮生': 'FuSheng',
    // ★ 宿影暗渡·鬼金羊（幻）（影渡 / 长星 / 谜夜；素材后补自动生效）
    '影渡': 'YingDu',
    '长星': 'ChangXing',
    '谜夜': 'MiYe'
  };

  let bgm = null;
  let bgmStarted = false;
  let bgmPaused = false;
  let bgmRetryFn = null;          // 自动播放被拦时的一次性手势补播

  /**
   * ★ 战斗 BGM 的用户音量档位（0~100，**相对 BGM_VOLUME 基准**，默认 100）。
   *   顶栏滑块的语义就是它：100% = 0.204（原 0.34 的 60%），拖到 60% ≈ 0.1224。
   *   只作用于背景音乐，语音 / 牌音 / 特效各用各的常量，互不影响。
   *   纯本地表现层设置（联机两端各调各的），存 localStorage 跨局保留。
   */
  const BGM_SCALE_KEY = 'sgs_bgm_scale';
  let bgmScale = null;            // 懒读：第一次用到时再从 localStorage 取

  /** 读音量档位（0~100）；localStorage 不可用 / 值非法时回落到 100 */
  function readBgmScale() {
    if (bgmScale != null) return bgmScale;
    bgmScale = 100;
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        const raw = parseInt(localStorage.getItem(BGM_SCALE_KEY), 10);
        if (!isNaN(raw)) bgmScale = Math.max(0, Math.min(100, raw));
      }
    } catch (e) { /* 隐私模式 / file:// 受限：用默认值 */ }
    return bgmScale;
  }

  /** 当前实际音量（0~1）：基准 × 档位，夹在合法区间内 */
  function bgmVolumeNow() {
    const v = BGM_VOLUME * (readBgmScale() / 100);
    return Math.max(0, Math.min(1, v));
  }

  /**
   * 设置 BGM 音量档位（0~100，归一化后返回实际生效值）。
   * 正在播放时**立即**改 audio.volume，不用等下一局。
   */
  function setBgmScale(pct) {
    let v = Number(pct);
    if (!isFinite(v)) v = 100;
    v = Math.max(0, Math.min(100, Math.round(v)));
    bgmScale = v;
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(BGM_SCALE_KEY, String(v));
      }
    } catch (e) { /* 存不了就只在本次会话有效 */ }
    if (bgm) {
      try { bgm.volume = bgmVolumeNow(); } catch (e) { /* 只读环境 */ }
    }
    return v;
  }
  const failed = new Set();       // 探测/播放失败过的 url，不再反复请求
  const dead = new Set();         // 本局已播过阵亡语音的角色，避免重复
  /** 技能语音段数缓存：`<立绘前缀>_<技能拼音>` → { count, done } */
  const voiceSets = new Map();
  let lastSkill = null;           // { key, t } 短时去重
  let lastCard = null;            // 使用牌语音的短时去重
  const calls = { bgm: [], skill: [], death: [], card: [], effect: [] };  // 供自测核对，不影响运行

  function AudioCtor() {
    return (typeof global.Audio === 'function') ? global.Audio : null;
  }

  function markFailed(url) {
    if (url) failed.add(url);
  }

  /** 统一构造 Audio 实例：失败静默，不抛到调用方 */
  /**
   * ★ 正在播放的「一次性」音频（牌语音 / 技能语音 / 作用音效）。
   *   重开 / 离开对局时统一掐掉 —— 否则上一局决斗里那串【杀】语音
   *   会继续响在新对局里（用户实测 bug）。
   */
  const oneShots = new Set();

  function make(url, volume, loop) {
    const Ctor = AudioCtor();
    if (!Ctor || !url || failed.has(url)) return null;
    let a;
    try {
      a = new Ctor();
      a.src = url;
      a.volume = volume;
      a.loop = !!loop;
      a.preload = 'auto';
      if (typeof a.addEventListener === 'function') {
        a.addEventListener('error', () => markFailed(url));
      }
    } catch (e) {
      return null;
    }
    return a;
  }

  /** play() 可能返回 Promise 也可能不返回；被拒绝 / 抛错都静默 */
  function play(a, url) {
    if (!a || failed.has(url)) return;
    // 一次性音频登记进来，播完 / 暂停时自动移除（BGM 是 loop，不进这个集合）
    if (!a.loop) {
      oneShots.add(a);
      const off = () => { oneShots.delete(a); };
      if (typeof a.addEventListener === 'function') {
        a.addEventListener('ended', off);
        a.addEventListener('pause', off);
      }
    }
    try {
      const p = a.play();
      // 自动播放被策略拒绝 ≠ 文件损坏：只静默，不记入 failed，
      // 否则下一次用户手势就再也不会重试了。文件 404 / 解码失败由
      // Audio 的 error 事件统一记入 failed。
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {
      /* 同步抛错也静默，不打断对局 */
    }
  }

  /** 角色语音文件名前缀：立绘名去扩展名，例如 SHEN-ZhaoYun */
  function voiceBase(playerOrChar) {
    const ch = (playerOrChar && playerOrChar.char) ? playerOrChar.char : playerOrChar;
    if (!ch) return null;
    let file = null;
    try {
      if (SGS.characterImageFile) file = SGS.characterImageFile(ch);
    } catch (e) { /* 回退到势力 + id */ }
    if (file) return String(file).replace(/\.[^.]*$/, '');
    const fp = SGS.factionPinyin ? SGS.factionPinyin(ch.faction) : 'QUN';
    return fp + '-' + (ch.voiceName || ch.id || 'Unknown');
  }

  /**
   * 技能语音的「第 n 段」url。
   * ★ 编号从 0 开始：`…_LongHun0.webm`、`…_LongHun1.webm` …
   */
  function variantUrl(base, py, n) {
    return VOICE_DIR + base + '_' + py + (n || 0) + '.webm';
  }

  /**
   * 技能语音 url（**第 0 段**，即素材命名的主版本）。
   * 未知技能（装备技 / 未登记角色技）返回 null → 不播。
   * 真正播放时由 playSkill() 在 0..count-1 里随机挑一段。
   */
  function skillUrl(playerOrChar, skillName) {
    const base = voiceBase(playerOrChar);
    const py = SKILL_PINYIN[String(skillName || '').trim()];
    if (!base || !py) return null;
    return variantUrl(base, py, 0);
  }

  /**
   * 这个技能当前**已探测到**的全部语音 url（至少 1 个；未知技能 → []）。
   * 只读不探测：探测由 prewarm() / playSkill() 在后台推进。
   */
  function skillUrls(playerOrChar, skillName) {
    const base = voiceBase(playerOrChar);
    const py = SKILL_PINYIN[String(skillName || '').trim()];
    if (!base || !py) return [];
    const rec = voiceSets.get(base + '_' + py);
    const n = Math.max(1, (rec && rec.count) || 1);
    const out = [];
    for (let i = 0; i < n; i++) out.push(variantUrl(base, py, i));
    return out;
  }

  /** 角色自己的技能名清单（用于开局预热探测；只认登记过拼音的角色技） */
  function skillNamesOf(ch) {
    const sk = (ch && ch.skill) || {};
    const names = [];
    const push = (n) => {
      const t = String(n || '').trim();
      if (t && names.indexOf(t) < 0) names.push(t);
    };
    push(sk.name);
    String(sk.titles || '').split(/[·・|｜,，/]/).forEach(push);
    Object.keys(sk.fragments || {}).forEach(push);
    return names;
  }

  /**
   * 探测「这段语音文件在不在」。
   * 用 Audio 的 loadedmetadata / error 事件判断，返回三态：
   *   · true      文件在（拿到时长）；
   *   · false     确定没有（404 / 解码失败）；
   *   · 'unknown' 超时 / 环境里没有 Audio —— 说不准，下次再试（别把它当「没有」，
   *               否则一次慢请求就会让这个技能永远只剩第 0 段）。
   * 任何异常都不外抛。
   */
  function probeVoiceUrl(url) {
    const Ctor = AudioCtor();
    if (!Ctor || !url) return Promise.resolve('unknown');
    if (failed.has(url)) return Promise.resolve(false);
    return new Promise((resolve) => {
      let a = null;
      try { a = new Ctor(); } catch (e) { resolve('unknown'); return; }
      let done = false;
      let timer = null;
      const finish = (state) => {
        if (done) return;
        done = true;
        if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
        // 探测实例用完即弃（取消 src 让浏览器尽快放掉这次请求）
        try { if (a && a.removeAttribute) a.removeAttribute('src'); } catch (e) {}
        resolve(state);
      };
      if (typeof a.addEventListener === 'function') {
        a.addEventListener('loadedmetadata', () => finish(true));
        a.addEventListener('loadeddata', () => finish(true));
        a.addEventListener('canplaythrough', () => finish(true));
        a.addEventListener('error', () => finish(false));
      }
      try {
        a.preload = 'metadata';
        a.src = url;
      } catch (e) { finish(false); return; }
      if (typeof setTimeout === 'function') {
        timer = setTimeout(() => finish('unknown'), VOICE_PROBE_MS);
        // Node 自测里别让探测计时器拖住进程退出
        if (timer && typeof timer.unref === 'function') timer.unref();
      }
    });
  }

  /**
   * 拿到（必要时后台探测）某角色某技能的语音段数。
   * 顺序探测 1、2、3…，遇到第一个确定不存在的就停 —— 所以
   * **每段都是一个真实文件、且从 0 开始连续编号**时结果才正确（这正是素材规则）。
   * @returns {{count:number, done:boolean}} 同步返回当前已知状态
   */
  function ensureVoiceSet(base, py) {
    const key = base + '_' + py;
    const old = voiceSets.get(key);
    const now = Date.now();
    // 已探完 / 正在探 / 刚失败过（5 秒内）→ 直接用现值，不重复发请求
    if (old && (old.done || old.pending || (old.lastTry && now - old.lastTry < 5000))) {
      return old;
    }
    const rec = old || { count: 1, done: false };
    rec.pending = true;
    rec.lastTry = now;
    voiceSets.set(key, rec);
    Promise.resolve()
      .then(async () => {
        for (let i = 1; i < MAX_VOICE_VARIANTS; i++) {
          const r = await probeVoiceUrl(variantUrl(base, py, i));
          if (r === true) { rec.count = i + 1; continue; }
          // 说不准（超时）→ 保留现状，下次再探；确定没有 → 到此为止
          if (r !== false) { rec.done = false; rec.pending = false; return; }
          break;
        }
        rec.done = true;
        rec.pending = false;
      })
      .catch(() => { rec.done = false; rec.pending = false; });
    return rec;
  }

  /**
   * 开局预热：把本局参战角色的技能语音段数探一遍，这样第一次发动就能随机。
   * 传 Player[] 或 char[] 都行；对局外的角色（联机队友/对手）由各自前端探。
   */
  function prewarm(charList) {
    const list = Array.isArray(charList) ? charList : (charList ? [charList] : []);
    list.forEach((item) => {
      const ch = (item && item.char) ? item.char : item;
      if (!ch) return;
      const base = voiceBase(ch);
      if (!base) return;
      skillNamesOf(ch).forEach((name) => {
        const py = SKILL_PINYIN[name];
        if (py) ensureVoiceSet(base, py);
      });
    });
  }

  /** 阵亡语音 url */
  function deathUrl(playerOrChar) {
    const base = voiceBase(playerOrChar);
    if (!base) return null;
    return VOICE_DIR + base + '_ZhenWang.webm';
  }

  /** 尽早建立 BGM 实例（preload），但不播放；无 Audio 环境安全 no-op */
  function init() {
    if (bgm || failed.has(BGM_URL)) return;
    bgm = make(BGM_URL, bgmVolumeNow(), true);
  }

  /**
   * 自动播放被浏览器拦截时，挂一次性的「下一次点击补播」。
   * 联机对局是在网络同步完成后才开局的，那一刻不一定处在用户手势链路里，
   * 直接 play() 可能被策略拒绝；等玩家下一次点屏幕时再补播即可。
   */
  function armBgmRetry() {
    if (bgmRetryFn) return;
    if (typeof document === 'undefined' || !document.addEventListener) return;
    bgmRetryFn = function () {
      const fn = bgmRetryFn;
      if (fn) {
        try {
          document.removeEventListener('pointerdown', fn, true);
          document.removeEventListener('keydown', fn, true);
        } catch (e) { /* 忽略 */ }
      }
      bgmRetryFn = null;
      // 只补「本应播放、但被拦着」的情况；已暂停（结算）/ 文件坏掉都不重试
      if (bgm && bgmStarted && !bgmPaused && bgm.paused &&
          !failed.has(BGM_URL)) {
        bgmStarted = false;
        startBgm();
      }
    };
    try {
      document.addEventListener('pointerdown', bgmRetryFn, true);
      document.addEventListener('keydown', bgmRetryFn, true);
    } catch (e) { bgmRetryFn = null; }
  }

  /**
   * 启动战斗 BGM：在「真正进入战斗」时调用（本地选将后 / 联机 begin·init）。
   * 幂等；已暂停过则恢复。文件缺失 / 自动播放被拒都静默，
   * 被拒时会在玩家下一次点击时自动补播。
   */
  function startBgm() {
    // 用户手势是一次新的机会：preload 阶段若因环境（无音频设备 / 解码器
    // 未就绪）报过 error，这里清掉标记重试一次；文件真的 404 时 error
    // 会再次触发并重新记入 failed，不会反复骚扰。
    if (failed.has(BGM_URL)) {
      failed.delete(BGM_URL);
      bgmStarted = false;   // 强制这一次重新 play，不受上次幂等状态影响
    }
    init();
    if (!bgm) return;
    // 每次开局都按当前档位对齐（上一局中途调过音量也能生效）
    try { bgm.volume = bgmVolumeNow(); } catch (e) { /* 只读环境 */ }
    bgmPaused = false;
    if (bgmStarted && !bgm.paused) return;   // 已经在播，不重复 play
    bgmStarted = true;
    calls.bgm.push(BGM_URL);
    play(bgm, BGM_URL);
    armBgmRetry();
  }

  /** 结算画面出现时暂停 BGM（「再来一局」走游戏内重开，新局会重新 startBgm） */
  function pauseBgm() {
    bgmPaused = true;
    if (!bgm) return;
    try { bgm.pause(); } catch (e) { /* 静默 */ }
  }

  /**
   * ★ 彻底停掉战斗 BGM 并复位（「重开」/「再来一局」时调用）：
   *   pauseBgm 只是「暂停」，重开回到选将界面时音乐还会继续播；
   *   这里暂停 + 回到开头 + 清掉播放状态，新局 startBgm 会从头重放。
   */
  function stopBgm() {
    bgmPaused = false;
    bgmStarted = false;
    // 自动播放被拦时挂的一次性手势补播也一并取消（否则下次点击会
    // 把「已经停掉的音乐」重新拉起来）
    const fn = bgmRetryFn;
    if (fn) {
      try {
        document.removeEventListener('pointerdown', fn, true);
        document.removeEventListener('keydown', fn, true);
      } catch (e) { /* 忽略 */ }
      bgmRetryFn = null;
    }
    if (!bgm) return;
    try { bgm.pause(); } catch (e) { /* 静默 */ }
    try { bgm.currentTime = 0; } catch (e) { /* 部分环境只读 */ }
  }

  /**
   * 技能触发：与技能大字同一个入口（ui.skillFX）调用。
   * ★ 同一技能有多段语音时**随机挑一段**：
   *   · 段数由 ensureVoiceSet 在后台探测（开局 prewarm 通常会先探好）；
   *   · 已确认坏掉的段（failed）不进候选池；
   *   · 还没探完（count=1）时先播第 0 段，探测结果下次生效。
   */
  function playSkill(playerOrChar, skillName) {
    const base = voiceBase(playerOrChar);
    const py = SKILL_PINYIN[String(skillName || '').trim()];
    if (!base || !py) return;               // 装备技能 / 未登记 → 不播
    const ch = (playerOrChar && playerOrChar.char) ? playerOrChar.char : playerOrChar;
    const key = (ch && (ch.id || ch.name)) + '|' + skillName;
    const now = Date.now();
    if (lastSkill && lastSkill.key === key && now - lastSkill.t < SKILL_DEDUPE_MS) return;
    lastSkill = { key: key, t: now };

    const rec = ensureVoiceSet(base, py);
    const count = Math.max(1, (rec && rec.count) || 1);
    const pool = [];
    for (let i = 0; i < count; i++) {
      const u = variantUrl(base, py, i);
      if (!failed.has(u)) pool.push(u);
    }
    const url = pool.length
      ? pool[Math.floor(Math.random() * pool.length)]
      : variantUrl(base, py, 0);            // 全坏 → 交给 make() 静默
    calls.skill.push(url);
    play(make(url, VOICE_VOLUME, false), url);
  }

  /* ============================ 作用音效 ============================ */

  function soundUrl(key) {
    const f = SOUND_FILE[String(key || '').trim()];
    return f ? SOUND_DIR + f : null;
  }

  /**
   * 按「伤害属性 + 最终实际点数 + 来源」选作用音效文件。
   *   · opts.sound === 'shandian' → 09【闪电】（优先于雷电属性）
   *   · opts.sound === 'huogong'  → 06【火杀-2】（火攻固定走 06）
   *   · opts.sound === 'self'     → 08【体失】（失去体力统一走这里）
   *   · 其余按属性：普通 01/02、雷 03/04、火 05/06；
   *     amount >= 2 走 -2，否则走 -1。
   * @param amount 最终实际伤害点数（藤甲 / 白银狮子结算之后）
   */
  function damageSoundKey(dmgType, amount, opts) {
    opts = opts || {};
    if (opts.sound === 'shandian') return 'shandian';
    if (opts.sound === 'huogong') return 'huosha-2';
    if (opts.sound === 'self') return 'self';
    const big = (amount || 0) >= 2;
    if (dmgType === 'fire') return big ? 'huosha-2' : 'huosha-1';
    if (dmgType === 'thunder') return big ? 'leisha-2' : 'leisha-1';
    return big ? 'sha-2' : 'sha-1';
  }

  /** 播放一个作用音效；未知 key / 文件失败 / 无 Audio 环境都静默 */
  function playEffect(key) {
    const url = soundUrl(key);
    if (!url) return;
    const a = make(url, EFFECT_VOLUME, false);
    if (!a) return;
    calls.effect.push(url);
    play(a, url);
  }

  /** 受到伤害（Game.damage 调用） */
  function playDamage(dmgType, amount, opts) {
    playEffect(damageSoundKey(dmgType, amount, opts));
  }
  /** 回复体力：所有形式（桃 / 酒自救 / 桃园结义 / 白银狮子 / 矢北…） */
  function playHeal() { playEffect('heal'); }
  /** 使用装备牌将其置入装备区 */
  function playEquip() { playEffect('equip'); }
  /** 失去体力（【苦肉】【蹈节】【威仪】等所有 loseHp 路径共用 08【体失】） */
  function playSelfHurt() { playEffect('self'); }

  /**
   * 使用 / 打出牌的语音 url。
   * @param playerOrChar Player 或角色数据（读 char.gender）
   * @param type 牌型（或中文牌名，按 CARD_VOICE_BY_NAME 反查）
   */
  function cardUrl(playerOrChar, type) {
    const ch = (playerOrChar && playerOrChar.char) ? playerOrChar.char : playerOrChar;
    if (!ch) return null;
    const key = String(type || '').trim();
    const v = CARD_VOICE[key] || CARD_VOICE_BY_NAME[key];
    if (!v) return null;                    // 桃 / 装备 / 未登记牌 → 不播
    // ★ 性别区分：female → 女，其余（含 male / 未标注）→ 男。
    //   已有女性角色（张春华 / 貂蝉 / 孙尚香），按 gender 自动生效。
    const gender = ch.gender === 'female' ? '女' : '男';
    return CARD_DIR + v[0] + '【' + gender + '】' + v[1] + '.mp3';
  }

  /**
   * 角色「使用」或「打出」一张实体牌时播对应语音。
   * 与技能语音是两条独立链路：转化牌会同时有技能语音（如【看破】）和
   * 牌语音（【无懈可击】），这是设计如此，不是重复触发；同一张牌的
   * 同一条链路由 card.id + url 短时去重，避免包装层与内部各播一次。
   * 文件缺失 / 解码失败 / 无 Audio 环境一律静默。
   */
  function playCard(playerOrChar, type, card) {
    const url = cardUrl(playerOrChar, type);
    if (!url) return;
    const ch = (playerOrChar && playerOrChar.char) ? playerOrChar.char : playerOrChar;
    const key = (ch && (ch.id || ch.name)) + '|' + url + '|' +
      ((card && card.id) || '');
    const now = Date.now();
    if (lastCard && lastCard.key === key && now - lastCard.t < CARD_DEDUPE_MS) return;
    lastCard = { key: key, t: now };
    // make() 在「文件已标记失败 / 无 Audio 环境」时返回 null：
    // 这时不记入 calls.card，也不请求，避免自测把「没播」误判成「播了」。
    const a = make(url, CARD_VOLUME, false);
    if (!a) return;
    calls.card.push(url);
    play(a, url);
  }

  /** 角色阵亡：一局内同一角色只播一次 */
  function playDeath(playerOrChar) {
    const url = deathUrl(playerOrChar);
    if (!url) return;
    const ch = (playerOrChar && playerOrChar.char) ? playerOrChar.char : playerOrChar;
    const id = (ch && (ch.id || ch.name)) || '?';
    if (dead.has(id)) return;
    dead.add(id);
    calls.death.push(url);
    play(make(url, VOICE_VOLUME, false), url);
  }

  /** 仅供自测：清空内部状态，重新开始一局 */
  /** ★ 掐掉所有正在播的一次性音频（重开 / 退出对局） */
  function stopVoices() {
    oneShots.forEach((a) => {
      try { a.pause(); } catch (e) { /* 已结束 */ }
      try { a.currentTime = 0; } catch (e) { /* 只读 */ }
    });
    oneShots.clear();
    lastCard = null;
    lastSkill = null;
  }

  function reset() {
    if (bgmRetryFn && typeof document !== 'undefined' && document.removeEventListener) {
      try {
        document.removeEventListener('pointerdown', bgmRetryFn, true);
        document.removeEventListener('keydown', bgmRetryFn, true);
      } catch (e) { /* 忽略 */ }
    }
    bgmRetryFn = null;
    if (bgm) { try { bgm.pause(); } catch (e) {} }
    bgm = null;
    bgmStarted = false;
    bgmPaused = false;
    oneShots.clear();
    failed.clear();
    dead.clear();
    voiceSets.clear();
    lastSkill = null;
    lastCard = null;
    calls.bgm.length = 0;
    calls.skill.length = 0;
    calls.death.length = 0;
    calls.card.length = 0;
    calls.effect.length = 0;
  }

  SGS.Audio = {
    BGM_URL: BGM_URL,
    VOICE_DIR: VOICE_DIR,
    BGM_VOLUME: BGM_VOLUME,
    VOICE_VOLUME: VOICE_VOLUME,
    SKILL_PINYIN: SKILL_PINYIN,
    CARD_VOICE: CARD_VOICE,
    CARD_DIR: CARD_DIR,
    CARD_VOLUME: CARD_VOLUME,
    SOUND_DIR: SOUND_DIR,
    SOUND_FILE: SOUND_FILE,
    EFFECT_VOLUME: EFFECT_VOLUME,
    soundUrl: soundUrl,
    damageSoundKey: damageSoundKey,
    playEffect: playEffect,
    playDamage: playDamage,
    playHeal: playHeal,
    playEquip: playEquip,
    playSelfHurt: playSelfHurt,
    voiceBase: voiceBase,
    skillUrl: skillUrl,
    skillUrls: skillUrls,
    variantUrl: variantUrl,
    voiceKey: (playerOrChar, skillName) => {
      const base = voiceBase(playerOrChar);
      const py = SKILL_PINYIN[String(skillName || '').trim()];
      return (base && py) ? base + '_' + py : null;
    },
    prewarm: prewarm,
    MAX_VOICE_VARIANTS: MAX_VOICE_VARIANTS,
    /** 自测 / 排查用：探测某个语音文件是否存在（Promise<boolean>） */
    probeVoice: probeVoiceUrl,
    deathUrl: deathUrl,
    cardUrl: cardUrl,
    playCard: playCard,
    init: init,
    startBgm: startBgm,
    pauseBgm: pauseBgm,
    stopBgm: stopBgm,
    stopVoices: stopVoices,
    // ★ 顶栏滑块：BGM 音量档位（0~100，相对 BGM_VOLUME 基准）
    getBgmScale: readBgmScale,
    setBgmScale: setBgmScale,
    bgmVolume: bgmVolumeNow,
    playSkill: playSkill,
    playDeath: playDeath,
    reset: reset,
    // 只读内部状态（测试 / 排查用）
    state: () => ({ bgmStarted, bgmPaused, failed: Array.from(failed),
                    dead: Array.from(dead), calls }),
    /** 自测用：语音段数缓存（key = 立绘前缀_技能拼音 → { count, done }） */
    _voiceSets: voiceSets
  };
})(typeof window !== 'undefined' ? window : globalThis);
