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

    // 开局先选模式；借首次点击的用户手势尝试锁定横屏。
    // 目前开放 1v1 单挑与 2v2 组队，其余模式点击后只提示「暂未开放」。
    ui.showModeScreen(function (mode) {
      requestLandscape();
      // ★ 联机面板挂在选将层；不开启时完全是原来的本地 AI 流程。
      //   mode 决定面板里显示哪一套入口（1v1 / 2v2 分开）。
      try { if (SGS.Net && SGS.Net.attach) SGS.Net.attach(ui); } catch (e) {}
      if (SGS.Net && SGS.Net.UI && SGS.Net.UI.setMode) SGS.Net.UI.setMode(mode);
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
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
