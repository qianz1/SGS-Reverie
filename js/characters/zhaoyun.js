/**
 * characters/zhaoyun.js
 * 【赵云】的角色数据 + 技能【龙胆】【涯角】实现（单角色单文件）。
 *
 * 技能钩子契约见 characters/zhangfei.js 顶部注释。
 *
 * ── 本次调整（2026-11）────────────────────────────────────────
 *   称号：虎威将军（原「少年将军」）。
 *   龙胆：一张【闪】当【杀】、【杀】当【闪】、【酒】当【桃】、【桃】当【酒】
 *        使用或打出。四条转化都走 conversions（主动技按钮），素材仍按
 *        「牌」= 手牌 + 装备区；酒 / 桃 的互转由 asType 放行，
 *        桃当【酒】在 Game.applyPlay() 里按真【酒】结算（每回合限一次）。
 *   涯角：当你于回合外使用或打出手牌时，你可以亮出牌堆顶的一张牌。
 *        · 这两张牌类别相同（基本 / 锦囊 / 装备）→ 你可以将亮出的牌交给
 *          一名角色，或置于牌堆顶；
 *        · 类别不同 → 你可以弃置「攻击范围内包含你」的角色区域里的一张牌
 *          （区域 = 手牌区 + 装备区 + 判定区），然后将亮出的牌置于牌堆顶。
 *        触发点：Game.noteCardPlayed()（回合外的使用 / 打出，牌已离手）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** —— 角色数据 —— */
  const data = {
    id: 'zhaoyun',
    name: '赵云',
    title: '虎威将军',      // ★ 称号（原「少年将军」）
    faction: '蜀',       // 角色框左上角的势力标识
    image: 'SHU-ZhaoYun.webp',   // 势力前缀 + 名字拼音；加载失败回退到 CSS 绘制
    maxHp: 4,
    avatar: '赵',
    gender: 'male'       // 【雌雄双股剑】异性判定用
  };

  /** 提示文案里用的类别名 */
  const CATEGORY_LABEL = { basic: '基本牌', trick: '锦囊牌', equip: '装备牌' };

  /**
   * ★ 角色 X 的攻击范围是否包含 target。
   * 距离为 0（自己）时恒在范围内；其余按 Game.distance + 武器攻击范围。
   */
  function inAttackRangeOf(game, who, target) {
    if (!game || !who || !target) return false;
    if (who === target) return true;
    if (typeof game.distance !== 'function') return false;
    const range = (SGS.Equipment && typeof SGS.Equipment.attackRange === 'function')
      ? SGS.Equipment.attackRange(who) : 1;
    return game.distance(who, target) <= range;
  }

  /** 把亮出的牌交给一名角色（本地真人插入手牌；其他角色飞向角色框） */
  async function giveCard(game, giver, receiver, card) {
    await game.presentCard(card, receiver, {
      from: 'table',
      dest: receiver.isHuman ? 'hand' : 'ai-hero',
      toPlayer: receiver,
      public: true,          // 这张牌本来就已经亮给全场看了
      onArrive: () => {
        if (receiver.hand.indexOf(card) < 0) receiver.hand.push(card);
        if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
      }
    });
    if (SGS.log) {
      SGS.log('【涯角】将【' + card.name + '】交给 ' + receiver.name + '。', 'sys');
    }
    // ★ 军争线索池 · 技能（正面）：涯角把牌交给目标 = 对目标有利
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(giver, receiver, 'help', 1);
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
  }

  /** 从某角色「区域里」（手牌 / 装备 / 判定）弃置一张牌 */
  async function discardZoneCard(game, user, victim) {
    const entries = (SGS.Zones && typeof SGS.Zones.list === 'function')
      ? SGS.Zones.list(victim) : [];
    if (!entries.length) return false;
    let entry = null;
    if (SGS.isDecider(user) && game.ui && typeof game.ui.waitTrickCard === 'function') {
      const id = await game.ui.waitTrickCard(game, user, victim, { name: '涯角' }, {
        hint: '【涯角】：请点选 ' + victim.name +
          ' 手牌区 / 装备区 / 判定区 的一张牌弃置，再点【确认】。'
      });
      if (id != null) entry = entries.find((e) => String(e.id) === String(id)) || null;
    }
    // AI / 无界面兜底：优先拆装备，其次判定区，最后手牌
    if (!entry) {
      entry = entries.filter((e) => e.zone === 'equip')[0] ||
        entries.filter((e) => e.zone === 'delayed')[0] ||
        entries.filter((e) => e.zone === 'hand')[0] || entries[0];
    }
    if (!entry) return false;
    const taken = (SGS.Zones && typeof SGS.Zones.take === 'function')
      ? SGS.Zones.take(victim, entry.id) : null;
    if (!taken) return false;
    const card = taken.card;
    await game.presentCard(card, victim, {
      from: entry.zone === 'equip' ? 'equip' : undefined,
      slot: entry.zoneKey,
      dest: 'showcase', note: '涯角弃置'
    });
    game.deck.discard(card);
    // ★ 弃到只剩 1 张触发【和衷】：先结算完再继续（其他角色等候）
    if (typeof game.waitHandBelowXSettled === 'function') await game.waitHandBelowXSettled();
    if (SGS.log) {
      SGS.log('【涯角】弃置了 ' + victim.name + ' 的' +
        (SGS.Zones.zoneText(entry) || '一张牌') + '【' + card.name + '】。', 'sys');
    }
    // ★ 军争线索池 · 技能：涯角弃置判定区的牌 = 替目标解控（正面 help）；
    //   弃置手牌 / 装备区 = 对目标不利（负面 hurt）
    if (typeof game.noteIdentityTell === 'function') {
      game.noteIdentityTell(user, victim,
        entry.zone === 'delayed' ? 'help' : 'hurt', 1);
    }
    if (entry.zone === 'equip' && typeof game.onEquipmentLost === 'function') {
      await game.onEquipmentLost(victim, card);
    }
    if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);
    return true;
  }

  /** AI：优先弃敌人的牌（先拆装备），没有敌人可拆就放弃 */
  function aiPickVictim(game, player, cands) {
    if (!cands || !cands.length) return null;
    // ★ 1v1 没有阵营概念：除自己以外全是敌人；2v2 只拆对面，不动队友
    const enemy = (p) => {
      if (!p || p === player) return false;
      if (game && game.ai && typeof game.ai.isEnemy === 'function') {
        return game.ai.isEnemy(player, p);
      }
      if (game && game.teamMode && typeof game.isTeammate === 'function') {
        return !game.isTeammate(player, p);
      }
      return true;
    };
    const pool = cands.filter(enemy);
    if (!pool.length) return null;
    // 装备区有牌的目标优先（拆武器 / 防具收益最高）
    return pool.find((p) => (p.equips &&
      Object.keys(p.equips).some((k) => p.equips[k]))) || pool[0];
  }

  /**
   * 涯角主结算。
   * @param {object} game
   * @param {object} player 赵云
   * @param {object} card   刚使用 / 打出的那张实体牌
   * @param {string} how    'use' | 'play'
   */
  async function yajiao(game, player, card, how) {
    if (!game || !player || player.dead || !card) return;
    if (!game.deck || typeof game.deck.draw !== 'function' ||
        typeof game.deck.putOnTop !== 'function') return;
    const decider = SGS.isDecider(player);

    // ★ 是否发动：真人默认询问（顶栏可勾「涯角自动发动」跳过这一步）。
    if (decider && !SGS.skillAutoEnabled('涯角')) {
      const yes = await game.askOptional(player, {
        name: '涯角',
        context: 'yajiao',
        desc: '【涯角】：你于回合外' + (how === 'play' ? '打出' : '使用') +
          '了【' + card.name + '】，是否亮出牌堆顶的一张牌？',
        yes: '发动【涯角】', no: '不发动'
      });
      if (!yes) {
        if (SGS.log) SGS.log(player.name + ' 放弃发动【涯角】。', 'sys');
        return;
      }
    }

    const top = game.deck.draw(1);
    const shown = top && top[0];
    if (!shown) return;

    if (typeof game.announceSkill === 'function') game.announceSkill(player, '涯角');
    if (SGS.log) {
      SGS.log(player.name + ' 发动【涯角】，亮出牌堆顶的一张牌【' + shown.name + '】。', 'sys');
    }
    // 亮出的牌摊在中央展示区（全场公开，联机两端都看正面）
    await game.presentCard(shown, player, {
      from: 'table', dest: 'showcase', note: '涯角亮出'
    });

    const sameCategory = SGS.Cards.categoryOf(shown) === SGS.Cards.categoryOf(card);
    if (SGS.log) {
      SGS.log('【涯角】两张牌类别' + (sameCategory ? '相同' : '不同') +
        '（' + (CATEGORY_LABEL[SGS.Cards.categoryOf(card)] || '—') + ' / ' +
        (CATEGORY_LABEL[SGS.Cards.categoryOf(shown)] || '—') + '）。', 'sys');
    }

    if (sameCategory) {
      // ① 类别相同：交给一名角色，或置于牌堆顶
      const choice = await game.askChoice(player, {
        name: '涯角',
        desc: '【涯角】：两张牌类别相同，你可以将亮出的【' + shown.name +
          '】交给一名角色，或置于牌堆顶。',
        choices: [
          { label: '交给一名角色', value: 'give' },
          { label: '置于牌堆顶', value: 'top' }
        ]
      });
      if (choice === 'give') {
        const targets = (game.players || []).filter((p) => p && !p.dead);
        let receiver = null;
        if (decider && game.ui && typeof game.ui.waitTarget === 'function') {
          receiver = await game.ui.waitTarget(player, shown, targets, game, {
            hint: '【涯角】：请点选获得这张【' + shown.name + '】的角色（可点自己），' +
              '或点【置于牌堆顶】。',
            cancelLabel: '置于牌堆顶'
          });
        } else {
          receiver = player;    // AI：自己收下
        }
        if (receiver) {
          await giveCard(game, player, receiver, shown);
          return;
        }
      }
      game.deck.putOnTop([shown]);
      if (SGS.log) {
        SGS.log('【涯角】将【' + shown.name + '】置于牌堆顶。', 'sys');
      }
      return;
    }

    // ② 类别不同：可弃置「攻击范围内包含你」的角色区域里的一张牌
    const cands = (game.players || []).filter((p) =>
      p && !p.dead && inAttackRangeOf(game, p, player) &&
      (SGS.Zones && typeof SGS.Zones.count === 'function' ? SGS.Zones.count(p) > 0 : true));
    if (cands.length) {
      let victim = null;
      if (decider) {
        const yes = await game.askOptional(player, {
          name: '涯角',
          context: 'yajiao',
          desc: '【涯角】：两张牌类别不同，是否弃置一名攻击范围内包含你的角色' +
            '区域里的一张牌？',
          yes: '弃置一张牌', no: '不弃置'
        });
        if (yes) {
          if (cands.length === 1) victim = cands[0];
          else if (game.ui && typeof game.ui.waitTarget === 'function') {
            victim = await game.ui.waitTarget(player, shown, cands, game, {
              hint: '【涯角】：请点选要弃置其一张牌的角色（攻击范围内包含你）。',
              cancelLabel: '不弃置'
            });
          } else {
            victim = cands[0];
          }
        }
      } else {
        victim = aiPickVictim(game, player, cands);
      }
      if (victim) await discardZoneCard(game, player, victim);
    }

    game.deck.putOnTop([shown]);
    if (SGS.log) {
      SGS.log('【涯角】将【' + shown.name + '】置于牌堆顶。', 'sys');
    }
  }

  /** —— 技能实现 —— */
  const skill = {
    name: '龙胆',
    titles: '龙胆 · 涯角',
    desc: '龙胆：你可以将一张【闪】当【杀】、【杀】当【闪】、【酒】当【桃】、' +
          '【桃】当【酒】使用或打出。｜' +
          '涯角：当你于回合外使用或打出手牌时，你可以亮出牌堆顶的一张牌。' +
          '若这两张牌的类别相同，你将亮出的牌交给一名角色或置于牌堆顶；' +
          '若类别不同，你可以弃置攻击范围内包含你的角色区域里的一张牌，' +
          '然后将亮出的牌置于牌堆顶。',

    // desc 含「可以」→ 属于需玩家主动发动的技能，ui.js 会给它单独一个技能按钮。
    // 转化不再随普通出牌自动生效，必须「点技能按钮 → 选牌 → 确认」三步完成。
    active: true,

    // 按钮点开后可选的转化方向；scenes 决定它出现在哪个交互场景：
    //   play    = 出牌阶段
    //   respond = 响应阶段（按本次需要哪种牌过滤）
    //   brink   = 濒死自救 / 救人（【酒】当【桃】）
    conversions: [
      { from: 'shan', to: 'sha',  scenes: ['play', 'respond'], skill: '龙胆',
        label: '将【闪】当【杀】使用或打出' },
      { from: 'sha',  to: 'shan', scenes: ['respond'], skill: '龙胆',
        label: '将【杀】当【闪】打出' },
      { from: 'jiu',  to: 'tao',  scenes: ['play', 'brink'], skill: '龙胆',
        label: '将【酒】当【桃】使用' },
      // ★ 桃当酒只标 play：濒死时【桃】本来就能直接用（效果同为回 1 点），
      //   若同时开放 brink 会出现「同一张牌两条转化」的多余选项，且
      //   Game.brink() 的 viaSkill 分支只认「当【桃】」，会把「当【酒】」判成脏数据。
      { from: 'tao',  to: 'jiu',  scenes: ['play'], skill: '龙胆',
        label: '将【桃】当【酒】使用' }
    ],

    // 龙胆不改变出杀次数，沿用默认上限
    shaLimit(player, defaultLimit) {
      return defaultLimit;
    },

    // 【杀】家族（含【火杀】【雷杀】）与【闪】都能当【杀】使用
    asSha(player, card) {
      return SGS.Cards.isSha(card.type) || card.type === 'shan';
    },

    // 【杀】家族（含【火杀】【雷杀】）也能当【闪】打出
    asShan(player, card) {
      return card.type === 'shan' || SGS.Cards.isSha(card.type);
    },

    /** 复核四条转化（酒↔桃 只有 asType 认，asSha / asShan 不参与） */
    asType(player, card, to) {
      if (!card) return false;
      if (to === 'tao') return card.type === 'jiu';
      if (to === 'jiu') return card.type === 'tao';
      if (to === 'sha') return card.type === 'shan' || SGS.Cards.isSha(card.type);
      if (to === 'shan') return card.type === 'shan' || SGS.Cards.isSha(card.type);
      return false;
    },

    /* ── 涯角：回合外使用 / 打出手牌 ─────────────────────── */
    async onCardPlayedOutOfTurn(game, player, card, how) {
      await yajiao(game, player, card, how);
    }
  };

  Characters.zhaoyun = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
