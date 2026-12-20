/**
 * characters/diaochan.js
 * 【群】貂蝉 —— 体力 3，性别女，称号「绝世的舞姬」，技能「离间 / 闭月」。
 *
 * 技能契约（与庞统 / 张春华 / 黄盖同款：角色文件内聚实现，主循环 / UI / AI
 * 只认统一钩子）：
 *   离间（出牌阶段限一次，主动技按钮）
 *     · actions[0]（once:false，状态记在 player.lijianUsed）
 *       弃置一张牌（手牌区 + 装备区，判定区不能弃）→ 依次选两名**不同的**
 *       男性角色 A / B → A 视为对 B 使用一张【决斗】（Tricks.use，
 *       可被【无懈可击】抵消；若其中一方是吕布，【无双】照常生效）。
 *     · 场上不足两名男性角色时按钮为灰（1v1 单挑里永远不满足）。
 *     · ★ AI 人选（`aiPair`）：两名男性敌人互殴；或「男性队友 + 仅一名男性敌人」
 *       且（队友手里有【杀】或敌方没有手牌）→ 队友视为对敌方使用【决斗】。
 *   闭月（结束阶段，可以）
 *     · onEnd()：摸一张牌；若此时没有手牌则改为摸两张。
 *       默认自动（顶栏可取消勾选改为询问），与【伤逝】/【渐营】同一套开关。
 *
 * 立绘 assets/characters/QUN-DiaoChan.webp（素材已存在）。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Characters = SGS.Characters || (SGS.Characters = {});

  /** 一张「视为使用的【决斗】」：只用于目标 / 结算，牌堆里不存在这张牌 */
  const makeDuel = () => ({
    id: SGS.uid('virtual'), type: 'juedou', name: '决斗',
    suit: '', rank: '', color: null, category: 'trick'
  });

  const aliveMales = (game) => (game.players || [])
    .filter((p) => p && !p.isDead() && p.gender === 'male');

  /**
   * 【离间】的弃牌代价：一张「牌」= 手牌 + 装备区（不含判定区）。
   * 真人走统一选牌界面（可点装备），AI 走通用弃牌价值表。
   * @returns {object|null} 选中的牌；取消 / 无牌可弃时 null
   */
  async function pickCostCard(game, player, hint) {
    const pool = (SGS.Zones && typeof SGS.Zones.disposable === 'function')
      ? SGS.Zones.disposable(player) : [];
    if (!pool.length) return null;
    let id = null;
    if (SGS.isDecider(player) && game.ui && typeof game.ui.waitPick === 'function') {
      const picked = await game.ui.waitPick(player, game, {
        need: 1,
        allowEquip: true,
        confirmLabel: '弃置',
        cancelLabel: '不发动',
        hint: hint
      });
      const ids = Array.isArray(picked) ? picked : (picked ? [picked] : []);
      id = ids.length ? ids[0] : null;
    } else {
      const ids = (game.ai && typeof game.ai.pickDiscards === 'function')
        ? game.ai.pickDiscards(player, 1) : null;
      if (Array.isArray(ids) && ids.length) id = ids[0];
      if (!id) {
        const order = ['horseMinus', 'horsePlus', 'armor', 'weapon'];
        const pick = order
          .map((k) => pool.find((e) => e.zone === 'equip' && e.zoneKey === k))
          .find(Boolean) || pool[0];
        id = pick && pick.id;
      }
    }
    if (!id) return null;
    const hit = pool.find((e) => String(e.id) === String(id));
    return hit ? hit.card : null;
  }

  /** 这名角色手里有没有能当【杀】打出的牌（【决斗】的响应素材） */
  function hasShaCard(player) {
    const hand = (player && player.hand) || [];
    return hand.some((c) => c && (
      (SGS.Cards && typeof SGS.Cards.isSha === 'function' && SGS.Cards.isSha(c.type)) ||
      (typeof player.canUseAsSha === 'function' && player.canUseAsSha(c))));
  }

  /**
   * ★ AI 的【离间】人选（`aiChoice` 与 `run()` 共用同一口径）：
   *   ① 有两名及以上男性敌人 → 敌人互殴（血多的打血最少的）；
   *   ② 只有**一名男性敌人**、且场上有**男性队友** → 若队友手里有【杀】
   *      或敌方**没有手牌** → 队友视为对敌方使用【决斗】：
   *      · 敌方没手牌 → 出不了【杀】，必吃 1 点伤害；
   *      · 队友有【杀】 → 自己那边不会先吃亏。
   *   ③ 其余情况不发动：让队友去和能出【杀】的敌人决斗，等于白弃一张牌。
   * @returns {Array|null} [发起者, 【决斗】目标]
   */
  function aiPair(game, player) {
    const males = aliveMales(game);
    if (males.length < 2) return null;
    // ★ 军争：按 AI 推断的友方（不透视暗置身份）
    const isAlly = (p) => !!(p && p !== player && typeof SGS.aiAlly === 'function' &&
      SGS.aiAlly(game, player, p));
    const foes = males.filter((p) => p !== player &&
      ((game.ai && typeof game.ai.isEnemy === 'function')
        ? game.ai.isEnemy(player, p) : !isAlly(p)));
    if (foes.length >= 2) {
      const attacker = foes.slice().sort((a, b) => (b.hp || 0) - (a.hp || 0))[0];
      const defender = foes.filter((p) => p !== attacker)
        .sort((a, b) => (a.hp || 0) - (b.hp || 0))[0];
      return (attacker && defender) ? [attacker, defender] : null;
    }
    const mate = males.find((p) => isAlly(p));
    const enemy = foes[0];
    if (!mate || !enemy) return null;
    const enemyEmpty = ((enemy.hand || []).length === 0);
    if (!enemyEmpty && !hasShaCard(mate)) return null;
    return [mate, enemy];
  }

  /** —— 角色数据 —— */
  const data = {
    id: 'diaochan',
    name: '貂蝉',
    displayName: '貂蝉',
    introName: '貂蝉',
    title: '绝世的舞姬',
    faction: '群',
    image: 'DiaoChan.webp',   // → QUN-DiaoChan.webp
    maxHp: 3,
    avatar: '貂',
    gender: 'female'
  };

  const skill = {
    name: '离间',
    titles: '离间 · 闭月',
    desc: '离间：出牌阶段限一次，你可以弃置一张牌，令一名男性角色视为对' +
          '另一名男性角色使用一张【决斗】。｜' +
          '闭月：结束阶段，你可以摸一张牌，若你没有手牌，则改为摸两张牌。',
    active: true,

    /** 【闭月】：结束阶段摸牌（没手牌时摸两张） */
    async onEnd(player, game) {
      if (!game || !player || player.dead) return;
      // 「可以」类：默认自动（顶栏「闭月自动摸牌」取消勾选后改为询问）
      if (SGS.isDecider(player) && !SGS.skillAutoEnabled('闭月')) {
        const yes = await game.askOptional(player, {
          name: '闭月',
          context: 'biyue',
          desc: '【闭月】：是否摸一张牌？（若你没有手牌，则改为摸两张）',
          yes: '发动【闭月】', no: '不发动'
        });
        if (!yes) {
          if (SGS.log) SGS.log(player.name + ' 放弃发动【闭月】。', 'sys');
          return;
        }
      }
      // ★ 张数在「摸牌前」判定：此刻手牌为空就摸两张
      const n = ((player.hand || []).length === 0) ? 2 : 1;
      if (typeof game.announceSkill === 'function') game.announceSkill(player, '闭月');
      const got = await game.drawCards(player, n);
      if (SGS.log) {
        SGS.log(player.name + '【闭月】：' + (n === 2 ? '没有手牌，摸两张牌' : '摸一张牌') +
          '（实际摸到 ' + (got ? got.length : 0) + ' 张）。', 'sys');
      }
    },

    actions: [
      {
        name: '离间',
        scenes: ['play'],
        once: false,   // 「出牌阶段限一次」，状态在 player.lijianUsed
        // 语音 / 技能大字在「两名角色都选完」之后播一次，点按钮先不播
        announce: false,
        usable(player, scene, game) {
          if (player.lijianUsed) return false;
          if (!(SGS.Zones && typeof SGS.Zones.hasDisposable === 'function' &&
                SGS.Zones.hasDisposable(player))) return false;
          // 需要两名不同的男性角色；没有对局信息时按「可行」处理
          // （run() 会再校验一次，1v1 单挑里实际凑不齐两名男性）
          if (game && game.players) return aliveMales(game).length >= 2;
          return true;
        },
        aiChoice(game, player, scene) {
          if (!game || !player ||
              !SGS.canUseSkillAction(player, '离间', scene)) return null;
          // ★ 人选口径见 aiPair()：两名敌人互殴，或「男性队友 + 唯一男性敌人」
          //   且（队友有【杀】或敌方没手牌）时让队友去打敌方。
          return aiPair(game, player) ? '离间' : null;
        },
        async run(game, player) {
          const males = aliveMales(game);
          if (males.length < 2) {
            if (SGS.log) SGS.log('场上不足两名男性角色，【离间】无法发动。', 'warn');
            return false;
          }
          const card = await pickCostCard(game, player,
            '【离间】：请点选一张牌弃置（手牌或装备牌），然后选择两名男性角色。');
          if (!card) return false;        // 取消 / 无牌：不弃牌、不消耗次数
          player.lijianUsed = true;
          if (SGS.log) {
            SGS.log(player.name + '【离间】：弃置一张牌。', 'sys');
          }
          await game.presentCard(card, player, {
            dest: 'showcase', note: '离间弃置'
          });
          await game.discardConsumed(player, card, { discard: true });
          if (game.ui && typeof game.ui.render === 'function') game.ui.render(game);

          const probe = makeDuel();
          probe.name = '离间';

          // ★ 目标选择与【铁索连环】共用同一套界面：一次点两名男性角色，
          //   点击顺序 = 决斗发起者 → 决斗目标，最后点【确认】。
          //   pickSpec='male' 让界面只高亮男性角色；点已选者可取消重选。
          let picks = null;
          if (SGS.isDecider(player) && game.ui &&
              typeof game.ui.waitChainTargets === 'function') {
            picks = await game.ui.waitChainTargets(player, probe, males, game, 2, 2,
              '【离间】：请点选两名男性角色 —— 第一个视为使用【决斗】，' +
              '第二个是【决斗】的目标，选完点【确认】。',
              { pickSpec: { kind: 'male' } });
          } else if (!SGS.isDecider(player)) {
            // AI：与 aiChoice 同一口径（见 aiPair）——敌人互殴，或队友打唯一
            // 的男性敌人（队友有【杀】或敌方无手牌时才值得）。
            picks = aiPair(game, player);
            await SGS.sleep(80);
          }
          if (!picks || picks.length < 2 || picks[0] === picks[1]) {
            if (SGS.log) SGS.log(player.name + ' 取消了【离间】的目标选择。', 'warn');
            return false;
          }
          const attacker = picks[0];
          const defender = picks[1];

          // ★【空城】等「不能成为【决斗】目标」的锁定技：选到了也不产生【决斗】。
          //   不能把不合法目标交给 Tricks.use —— 它会按「预设目标不合法」改走
          //   重新选目标，等于把这次决斗换成了另一个人。
          if (typeof defender.hook === 'function' &&
              defender.hook('cannotBeTarget', game, attacker, makeDuel(), 'juedou')) {
            if (SGS.log) {
              SGS.log(defender.name + ' 不能成为【决斗】的目标，【离间】不产生【决斗】。', 'warn');
            }
            return true;
          }

          if (typeof game.announceSkill === 'function') {
            game.announceSkill(player, '离间');
          }
          if (SGS.log) {
            // 不写「发动【离间】」：技能大字已由 announceSkill 播过
            SGS.log('【离间】：' + attacker.name + ' 视为对 ' + defender.name +
              ' 使用一张【决斗】。', 'sys');
          }
          // ★ 黄线与【借刀杀人】一致：貂蝉→发起者（默认轨道）、
          //   发起者→决斗目标（平行轨道 lane:1）
          if (typeof game.showTwoTargetLines === 'function') {
            await game.showTwoTargetLines(player, attacker, defender);
          }
          const duel = makeDuel();
          if (SGS.Tricks && typeof SGS.Tricks.use === 'function') {
            await SGS.Tricks.use(game, attacker, duel, {
              realCard: duel, chosenTargets: [defender], skillName: '离间'
            });
          }
          return true;
        }
      }
    ],

    shaLimit(player, defaultLimit) {
      return defaultLimit;
    }
  };

  Characters.diaochan = Object.assign({}, data, { skill: skill });
})(typeof window !== 'undefined' ? window : globalThis);
