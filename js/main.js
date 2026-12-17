/**
 * main.js
 * 启动入口：初始化界面 → 选将 → 创建对局 → 跑主循环。
 * 本作按横屏战场布局：手机竖屏时显示旋转提示，并在首次点击时尝试请求横屏。
 */
(function (global) {
  const SGS = global.SGS;

  /** 尝试锁定横屏；浏览器不支持或未获授权时静默降级为「竖屏提示」 */
  function requestLandscape() {
    try {
      const so = global.screen && global.screen.orientation;
      if (so && typeof so.lock === 'function') {
        const p = so.lock('landscape');
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) {
      // 忽略：仍由竖屏提示层引导用户旋转设备
    }
  }

  function start() {
    const ui = new SGS.UI();
    ui.init();
    // ★ 演武：选将界面右上角「自定义武将 / 身份直接开局」的入口（只绑一次）
    if (SGS.Sandbox && typeof SGS.Sandbox.attach === 'function') {
      try { SGS.Sandbox.attach(ui); } catch (e) { /* 面板未挂载不影响正常流程 */ }
    }

    // 用户明确选择竖屏查看时，关闭提示层
    const ignore = document.getElementById('btn-ignore-rotate');
    if (ignore) {
      ignore.addEventListener('click', function () {
        document.body.classList.add('allow-portrait');
      });
    }

    let jzBusy = false;

    // 开局先选模式；借首次点击的用户手势尝试锁定横屏。
    ui.showModeScreen(function (mode) {
      requestLandscape();
      // ★ 联机面板挂在选将层；不开启时完全是原来的本地 AI 流程。
      //   mode 决定面板里显示哪一套入口（1v1 / 2v2 分开）。
      try { if (SGS.Net && SGS.Net.attach) SGS.Net.attach(ui); } catch (e) {}
      if (SGS.Net && SGS.Net.UI && SGS.Net.UI.setMode) SGS.Net.UI.setMode(mode);
      // ★ 军争（单机）：走专用的人数/身份设置 + 候选选将流程（不经过通用选将）
      if (mode === 'junzheng') {
        startJunzheng();
        return;
      }
      // 选中的角色归玩家，另一个自动给 AI
      // ★ 必须把 mode 一起传给选将界面：它据此决定联机面板显示
      //   「1v1 创建/加入」还是「2v2 创建/加入」。漏传时面板会退回 1v1，
      //   2v2 玩家点了「创建 2v2 房间」实际开的是 1v1 会话。
      ui.showStartScreen(function (charId, netInfo) {
        // ★ 座次按模式分派：1v1 / 2v2 按场上人数随机分配 1..N 序号（谁是一号位谁先手）；
        //   斗地主在 Game 构造里按「谁叫地主」直接排座（地主一号位）。
        // ★ 联机：会话自己创建权威 Game（主机）或等 init（客机），
        //   本地仍走原来的构造路径。
        if (netInfo && netInfo.session) {
          // ★ 联机 BGM 不在「选将」时播：交给会话在真正进入战斗
          //   （主机 begin / 客机 onInit）时启动，房间与选将阶段保持安静。
          netInfo.session.startGame(charId);
          return;
        }
        // ★ 斗地主（单机）：先问「是否叫地主」再建局 —— 地主体力上限 +1、
        //   身份技能都在构造函数里定，问晚了就改不了。
        if (mode === 'ddz') {
          ui.waitDdzCall().then(function (call) {
            startLocal(charId, call ? 'human' : 'ai');
          }).catch(function () { startLocal(charId, 'ai'); });
          return;
        }
        startLocal(charId, null);
      }, mode);

      /** 本地建局并跑主循环（斗地主多一个 landlord 参数） */
      function startLocal(charId, landlord) {
        // ★ 战斗 BGM：这次点击是真实用户手势，允许音频自动播放；
        //   文件缺失 / 浏览器拒绝都已在 Audio 层静默处理。
        try { if (SGS.Audio && SGS.Audio.startBgm) SGS.Audio.startBgm(); }
        catch (e) { /* 音频不可用不影响开局 */ }
        const game = new SGS.Game(ui, charId, { mode: mode, landlord: landlord });
        ui.bindGame(game);
        ui.render(game);
        ui.refreshActions(); // 开局即点亮技能框与操作区占位
        game.run(); // 内部会一直循环到分出胜负
      }
    });

    /** 从候选里取对应角色对象（缺数据时过滤掉） */
    function jzCards(ids) {
      const out = [];
      (ids || []).forEach(function (id) {
        const c = SGS.Characters && SGS.Characters[id];
        if (c && out.indexOf(c) < 0) out.push(c);
      });
      return out;
    }

    /**
     * ★ 军争（单机）：人数 / 身份设置 → 军争选将（主公 5 选 1 明置，其余
     *   3 选 1 暗选，全员选毕后同时明置）→ 建局。
     */
    async function startJunzhengFlow() {
      if (!SGS.Junzheng || !SGS.Game) {
        ui.showModeToast('军争模式组件未加载');
        return;
      }
      ui._pickMode = 'junzheng';
      ui._junzhengRestart = function () { startJunzhengFlow(); };
      let setup = null;
      try { setup = await ui.waitJunzhengSetup(); } catch (e) { setup = null; }
      if (!setup) return;
      const plan = SGS.Junzheng.createPlan({
        count: setup.count,
        playerRole: setup.playerRole || setup.identity
      });
      const picks = {};
      const humanSeat = plan.humanSeat;
      const roleName = function (r) {
        const ch = SGS.Characters && SGS.Characters[r];
        return (ch && (ch.displayName || ch.name)) || r;
      };

      // ① 主公先选（5 张候选）并明置
      if (humanSeat === 1) {
        const cards = jzCards(plan.candidates[1]);
        const picked = await ui.waitJunzhengPick(cards, {
          role: 'lord',
          title: '你是主公 · 选择武将',
          sub: '主公候选 5 选 1 · 选毕即明置',
          info: '主公身份已明置；其余身份暗置，阵亡时亮出',
          kicker: '<i></i>CHARACTER SELECT &nbsp;/&nbsp; 军争 · 主公选将<i></i>'
        });
        picks[1] = picked || (cards[0] && cards[0].id);
      } else {
        const lordCards = jzCards(plan.candidates[1]);
        picks[1] = SGS.Junzheng.aiPick(lordCards.map(function (c) { return c.id; }));
      }
      // ② 其余玩家（含玩家本人）各从 3 张候选暗选
      if (humanSeat !== 1) {
        const cards = jzCards(plan.candidates[humanSeat]);
        const lordChar = SGS.Characters[picks[1]];
        const picked = await ui.waitJunzhengPick(cards, {
          role: plan.roles[humanSeat - 1],
          title: '选择你的武将',
          sub: '你的候选 3 选 1 · 全员选毕后同时明置',
          info: '主公已明置武将：' + roleName(picks[1]) +
            (lordChar ? '（' + (lordChar.faction || '群') + '）' : '') +
            '\n你的身份：' +
            (SGS.Junzheng.roleName(plan.roles[humanSeat - 1]) || '') +
            '（仅你可见）',
          kicker: '<i></i>CHARACTER SELECT &nbsp;/&nbsp; 军争 · 选将<i></i>'
        });
        picks[humanSeat] = picked || (cards[0] && cards[0].id);
      }
      // ③ 其余 AI 各自从 3 张候选里选一名（结果暗置，开局同时明置）
      for (let seat = 2; seat <= plan.count; seat++) {
        if (seat === humanSeat || picks[seat]) continue;
        picks[seat] = SGS.Junzheng.aiPick(plan.candidates[seat]);
      }

      const roster = [];
      for (let seat = 1; seat <= plan.count; seat++) {
        roster.push({
          charId: picks[seat],
          seat: seat,
          isHuman: seat === humanSeat,
          isRemote: false,
          nickname: seat === humanSeat ? '' : '电脑',
          identity: plan.roles[seat - 1]
        });
      }
      try { if (SGS.Audio && SGS.Audio.startBgm) SGS.Audio.startBgm(); }
      catch (e) { /* 音频不可用不影响开局 */ }
      const game = new SGS.Game(ui, picks[humanSeat], {
        mode: 'junzheng', roster: roster
      });
      ui.bindGame(game);
      ui.render(game);
      ui.refreshActions();
      game.run();
    }

    function startJunzheng() {
      if (jzBusy) return;
      jzBusy = true;
      Promise.resolve().then(startJunzhengFlow).catch(function (e) {
        try { console.warn('[junzheng] 开局流程异常', e); } catch (e2) {}
        ui.showModeToast('军争开局失败，请重试');
      }).then(function () { jzBusy = false; });
    }

  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
