/**
 * characters/wuxian-zu.js
 * 【蜀·族】吴苋 —— 体力 3，女，族「陈留吴氏」，称号「庄姝晏晏」，
 * 技能「移荣 / 贵相 / 穆荫」。
 *
 * ★「（族）」是形态不是名字：角色名照常写「吴苋」；族属性写在 char.clan，
 *   立绘 assets/characters/SHU-ZU-WuXian.webp，语音前缀 SHU-ZU-WuXian。
 *
 * 技能契约（与用户逐条确认口径）：
 *
 *   移荣（出牌阶段限两次，主动技）
 *     · 「出牌阶段限两次」= **每个出牌阶段**各限两次（【贵相】改出的额外
 *       出牌阶段同样走 Game.phasePlay → onPlayPhaseStart 清 yirongCount）。
 *     · 发动条件：本出牌阶段未用满 2 次，且**当前手牌数 ≠ 当前手牌上限**
 *       （恰好相等时不能发动）。
 *     · 方向按手牌多少自动定：手牌 < 上限 → 将手牌摸至**原**手牌上限；
 *       手牌 > 上限 → 将手牌弃至**原**手牌上限（玩家自选弃哪几张手牌）。
 *     · 再独立选「手牌上限-1」或「手牌上限+1」（方向自由组合，真人面板
 *       列组合项；上限已为 0 时 -1 选项置灰，手牌上限最低为 0）。
 *     · 先摸/弃至旧上限，再令上限 ±1；上限修正**永久保留**（跨回合有效，
 *       记在 player.handLimitExtra，与穆荫的 +1 同一池子叠加）。
 *
 *   贵相（锁定技）
 *     · 你回合内第 X 个阶段改为出牌阶段（X 为**进入该阶段前那一刻**的实时
 *       手牌上限）。只影响尚未进入的后续阶段：当前已进入的阶段不重判。
 *     · X 在 1~6 内且该序号原阶段不是出牌阶段时：原阶段**完全不执行**
 *       （准备/判定/摸牌/弃牌/结束被替换则不触发其阶段钩子、不结算判定区、
 *       不摸牌、不弃牌、不结束），直接执行 Game.phasePlay（正常清出牌
 *       阶段限次、触发 onPlayPhaseStart，this.phase = 'play'）。
 *     · X < 1 或 X > 6 时不替换任何阶段（不额外追加第 7 个阶段）。
 *     · 乐 / 兵口径：判定阶段被替换 → 乐不思蜀 / 兵粮寸断不判定；兵粮寸断
 *       的 skipDraw 只作用于真正的 phaseDraw（被改成出牌阶段则照常出牌）；
 *       乐不思蜀的 skipPlay 跳过遇到的第一个出牌阶段并消耗。
 *
 *   穆荫（宗族技，独立模块 js/clanskills/muyin.js → SGS.MuYin）
 *     · 吴苋**自己回合开始时**（runTurn 翻面跳过判断之后、六个阶段之前，
 *       故即使第 1 阶段被贵相改成出牌阶段也照常触发；翻面跳过回合不触发）
 *       可发动一次。
 *     · 目标：一名**手牌上限严格小于全场存活角色最大手牌上限**的同族
 *       （char.clan 相同）存活角色，**含吴苋自己**；并列最大也算「为全场
 *       最大」不能选。没有合法目标时不询问。
 *     · 效果：目标手牌上限永久 +1（累加进 target.handLimitExtra）。
 *
 * 语音预设（assets/voices/，登记 SKILL_PINYIN 后放进文件即自动探测生效，
 * 编号从 0 连续，多段随机；当前未放素材，探测失败静默跳过）：
 *   SHU-ZU-WuXian_YiRong0.webm / _GuiXiang0.webm / _MuYin0.webm /
 *   SHU-ZU-WuXian_ZhenWang.webm
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  const log = (text, cls) => { if (SGS.log) SGS.log(text, cls || 'sys'); };

  const data = {
    id: 'wuxian-zu',
    name: '吴苋',
    displayName: '吴苋',
    title: '庄姝晏晏',
    faction: '蜀',
    clan: '陈留吴氏',
    image: 'SHU-ZU-WuXian.webp',   // 全前缀立绘（语音 voiceBase 同源 → SHU-ZU-WuXian）
    maxHp: 3,
    avatar: '苋',
    gender: 'female'
  };

  /* ── 移荣 ─────────────────────────────────────────────────── */

  function yirongUsable(player) {
    if (!player || player.dead) return false;
    if (typeof player.hasSkill === 'function' && !player.hasSkill('移荣')) return false;
    if ((player.yirongCount || 0) >= 2) return false;
    const limit = player.handLimit;
    return (player.hand || []).length !== limit;
  }

  /** AI 挑选 ±1 方向：倾向把手牌上限调到 5/6（贵相落在弃牌/结束阶段收益最高） */
  function aiPickDelta(player, limitBefore) {
    if (limitBefore <= 0) return '+1';
    return (limitBefore <= 5) ? '+1' : '-1';
  }

  async function runYirong(game, player) {
    if (!player || player.dead || game.over || !yirongUsable(player)) return false;
    const limitBefore = player.handLimit;
    const handBefore = (player.hand || []).length;
    const dir = handBefore < limitBefore ? 'draw' : 'discard';
    const verb = dir === 'draw' ? '摸' : '弃';
    const moveN = Math.abs(handBefore - limitBefore);
    const minusOk = limitBefore > 0;

    // ① 先决定 -1 / +1（真人可取消，取消不扣次数、不播语音）
    let deltaChoice = null;
    if (SGS.isDecider(player) && typeof game.askChoice === 'function') {
      deltaChoice = await game.askChoice(player, {
        name: '移荣',
        desc: '【移荣】：当前手牌 ' + handBefore + ' 张、手牌上限 ' + limitBefore +
          ' 张。将手牌' + verb + '至手牌上限（' + (dir === 'draw' ? '摸 ' : '弃 ') +
          moveN + ' 张），并令你手牌上限：',
        choices: [
          { label: verb + '至上限，手牌上限 -1', value: '-1', disabled: !minusOk },
          { label: verb + '至上限，手牌上限 +1', value: '+1' }
        ],
        cancelLabel: '不发动'
      });
      if (deltaChoice !== '-1' && deltaChoice !== '+1') return false;
    } else {
      deltaChoice = aiPickDelta(player, limitBefore);
    }

    // ② 弃至上限时先选好要弃的手牌（取消同样视为未发动）
    let discardCards = [];
    if (dir === 'discard') {
      const hand = (player.hand || []).slice();
      let ids = null;
      if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
        const res = await game.ui.waitPick(player, game, {
          need: moveN,
          minPick: moveN,
          maxPick: moveN,
          allowEquip: false,
          confirmLabel: '弃置',
          cancelLabel: '不发动',
          hint: '【移荣】：请点选 ' + moveN + ' 张手牌弃置（弃至手牌上限 ' +
            limitBefore + ' 张），再点下方操作区的【弃置】确认。'
        });
        ids = Array.isArray(res) ? res.slice() : (res ? [res] : []);
        ids = ids.filter((id) => hand.some((c) => c.id === id));
        if (ids.length < moveN) return false;   // 玩家取消：不发动
      } else {
        const raw = (game.ai && typeof game.ai.pickDiscards === 'function')
          ? game.ai.pickDiscards(player, moveN) : [];
        ids = (Array.isArray(raw) ? raw : []).filter(
          (id) => hand.some((c) => c.id === id));
        hand.forEach((c) => {
          if (ids.length < moveN && ids.indexOf(c.id) < 0) ids.push(c.id);
        });
        ids = ids.slice(0, moveN);
      }
      discardCards = ids.map((id) => hand.find((c) => c.id === id)).filter(Boolean);
      if (discardCards.length < moveN) return false;
    }

    // ③ 正式发动：计次、播报、先摸/弃至旧上限
    player.yirongCount = (player.yirongCount || 0) + 1;
    if (typeof game.announceSkill === 'function') game.announceSkill(player, '移荣');

    if (dir === 'draw') {
      if (moveN > 0) await game.drawCards(player, moveN);
      log(player.name + ' 发动【移荣】，将手牌摸至手牌上限（摸 ' + moveN + ' 张）。', 'sys');
    } else {
      if (discardCards.length && typeof game.presentCards === 'function') {
        await game.presentCards(discardCards, player, {
          dest: 'showcase', note: '移荣弃置',
          from: player.isHuman ? undefined : 'hero'
        });
      }
      for (const card of discardCards) {
        if (game.aborted || game.over) return false;
        await game.discardConsumed(player, card, { discard: true });
      }
      log(player.name + ' 发动【移荣】，将手牌弃至手牌上限（弃置 ' +
        discardCards.length + ' 张手牌）。', 'sys');
      // 弃牌可能触发【伤逝】等手牌数钩子：先等延后队列结算完再改上限收尾
      if (typeof game.handBelowXSettled === 'function') {
        await game.handBelowXSettled();
      }
    }

    // ④ 再改手牌上限 ±1（永久，最低 0 由 handLimit getter 统一钳制）
    if (!player.dead && !game.over) {
      const delta = deltaChoice === '-1' ? -1 : 1;
      player.handLimitExtra = (player.handLimitExtra || 0) + delta;
      log('【移荣】：' + player.name + ' 的手牌上限 ' + (delta > 0 ? '+1' : '-1') +
        '，当前手牌上限为 ' + player.handLimit + '。', 'sys');
      if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      if (game.ui && typeof game.ui.refreshActions === 'function') {
        game.ui.refreshActions();
      }
    }
    return true;
  }

  /* 穆荫（宗族技）：统一实现在 js/clanskills/muyin.js（SGS.MuYin） */

  const skill = {
    name: '移荣',
    titles: '移荣 · 贵相 · 穆荫',
    desc: '移荣：出牌阶段限两次，你可以将手牌摸/弃至手牌上限并令你手牌上限-1/+1。｜' +
      '贵相（锁定技）：你回合内第X个阶段改为出牌阶段（X为你的手牌上限）。｜' +
      '穆荫（宗族技）：回合开始时，你可以令一名手牌上限不为全场最大的同族角色手牌上限+1。',
    active: true,

    actions: [
      {
        name: '移荣',
        scenes: ['play'],
        once: false,            // 「出牌阶段限两次」由 player.yirongCount 管
        announce: false,        // 确认选项与弃牌后再播（取消不响）
        aiAfterCards: true,     // AI 先把能出的牌用掉，再移荣补牌/调上限
        usable(player) {
          return yirongUsable(player);
        },
        aiChoice(game, player, scene) {
          if (!game || !SGS.canUseSkillAction(player, '移荣', scene, game)) return null;
          return '移荣';
        },
        async run(game, player) {
          return await runYirong(game, player);
        }
      }
    ],

    /** 每次进入出牌阶段（含贵相改出的出牌阶段）重置为限两次 */
    onPlayPhaseStart(game, player) {
      if (player) player.yirongCount = 0;
    },

    /** 贵相（锁定技）：A 类钩子（player.hook），返回该序号实际要执行的阶段 key */
    replacePhaseKey(player, game, key, index) {
      if (!player || player.dead || !game || game.over) return key;
      if (typeof player.hasSkill === 'function' && !player.hasSkill('贵相')) return key;
      if (key === 'play') return key;           // 本来就是出牌阶段（如 X=4）
      const x = player.handLimit;              // 实时读当前手牌上限
      if (x >= 1 && x <= 6 && (index + 1) === x) {
        log(player.name + ' 发动【贵相】：第 ' + (index + 1) + ' 个阶段改为出牌阶段。', 'sys');
        if (typeof game.announceSkill === 'function') game.announceSkill(player, '贵相');
        return 'play';
      }
      return key;
    },

    /** 穆荫（宗族技）：回合开始时委托给独立宗族技模块 SGS.MuYin（clanskills/muyin.js） */
    async onTurnStart(player, game) {
      if (!SGS.MuYin || typeof SGS.MuYin.run !== 'function') return false;
      return await SGS.MuYin.run(game, player);
    }
  };

  Characters['wuxian-zu'] = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
