/**
 * net/room.js — 2v2 组队房间（四人联机）
 *
 * 拓扑（与 1v1 的 P2P 不同）：
 *   房主浏览器跑权威 SGS.Game，三台客机只渲染视图；
 *   所有帧都经 MQTT broker 的 inbox 转发（星形中继），
 *   不再为四台机器维护 3 条 WebRTC —— 弱网下更稳，代码也简单得多。
 *
 * 阶段：
 *   房间大厅  → 点「开始游戏」→ 等候界面（角色框全空）+ 队伍选将
 *   → 四人（不足用 AI 补位）选完 → 房主开局 → init / snap / ask / fx
 *
 * 选将：同一阵营共用 5 张将池且不能重复；AI 位从剩余将池里自动补。
 * 昵称 / 头像：昵称显示在房间与局内角色框上方；头像只用于房间。
 */
(function (global) {
  const SGS = global.SGS || (global.SGS = {});
  const Net = SGS.Net || (SGS.Net = {});
  const P = Net.Protocol;

  const SLOT_N = 4;                 // 2v2 四人局
  const DDZ_SLOT_N = 3;             // 斗地主三人局
  const TEAM_OF_SLOT = ['A', 'A', 'B', 'B'];      // 房间左列 / 右列
  const SEATS_OF_TEAM = { A: [1, 4], B: [2, 3] };  // 局内号位
  const POOL_SIZE = 5;
  /** 斗地主将池：农民 4 选 1，地主 6 选 1（叫地主模式：先 4 张，当上地主再 +2） */
  const DDZ_FARMER_POOL = 4;
  const DDZ_LORD_POOL = 6;

  const $ = (id) => (global.document && global.document.getElementById
    ? global.document.getElementById(id) : null);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function shuffle(arr, rng) {
    const a = arr.slice();
    const r = typeof rng === 'function' ? rng : Math.random;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function charIds() {
    return Object.keys(SGS.Characters || {}).filter((k) => SGS.Characters[k]);
  }
  /** 过滤掉幻势力（云外镜）：幻不进入 AI 的选将池，只留给玩家选 */
  function noHuanList(list) {
    const arr = Array.isArray(list) ? list : [];
    const out = arr.filter((id) => {
      const c = SGS.Characters && SGS.Characters[id];
      return !(c && c.faction === '幻');
    });
    return out.length ? out : arr;
  }
  /** AI 补位选将：从候选里挑第一个非幻势力的（只剩幻时才取幻） */
  function aiPickNoHuan(list) {
    return noHuanList(list)[0] || '';
  }
  /**
   * 均匀档位发牌（2027-01-02）：联机各玩家可选将池按武将强度档位「均匀跨档」。
   *   parts = 各组张数，例如 2v2 两队 [5, 5]、斗地主 [6, 4, 4]、叫地主 [4, 4, 4, 2]。
   *   从全部武将里按 data/character-tiers.js 的十档梯队等分取牌 → 每组都横跨强 → 弱，
   *   各组互不重复，组内顺序已打乱（看不出档位顺序）。
   *   没有档位表或张数超过武将总数时返回 null，调用方退回原来的「整池洗牌切片」。
   */
  function tierSpread(parts, rng) {
    const T = SGS.CharacterTiers;
    if (!T || typeof T.dealPools !== 'function') return null;
    const need = parts.reduce((a, b) => a + b, 0);
    const pool = charIds();
    if (need > pool.length) return null;
    return T.dealPools(pool, parts, rng);
  }

  /* ================= 昵称 / 头像（本地保存） ================= */
  const NICK_KEY = 'sgs_room_nick_v1';
  const AVATAR_KEY = 'sgs_room_avatar_v1';
  const NICK_BASE = ['子龙', '伯约', '公瑾', '仲谋', '孟德', '玄德', '翼德',
    '孔明', '奉孝', '文远', '汉升', '子敬'];

  const Store = Net.RoomStore = {
    nick() {
      try {
        const v = global.localStorage && global.localStorage.getItem(NICK_KEY);
        if (v) return v;
      } catch (e) {}
      return '';
    },
    setNick(v) {
      try { global.localStorage && global.localStorage.setItem(NICK_KEY, String(v || '')); }
      catch (e) {}
    },
    avatar() {
      try {
        return (global.localStorage && global.localStorage.getItem(AVATAR_KEY)) || '';
      } catch (e) { return ''; }
    },
    setAvatar(v) {
      try {
        global.localStorage && global.localStorage.setItem(AVATAR_KEY, String(v || ''));
      } catch (e) {}
    },
    randomNick() {
      const base = NICK_BASE[Math.floor(Math.random() * NICK_BASE.length)];
      return base + Math.floor(10 + Math.random() * 90);
    },
    /** 把本地图片压成 96×96 的 JPEG dataURL（体积小，能随 hello 一起发） */
    fileToAvatar(file) {
      return new Promise((resolve) => {
        try {
          const Reader = global.FileReader;
          const Img = global.Image;
          if (!Reader || !Img || !global.document || !global.document.createElement) {
            resolve(''); return;
          }
          const reader = new Reader();
          reader.onload = () => {
            const img = new Img();
            img.onload = () => {
              try {
                const size = 96;
                const cv = global.document.createElement('canvas');
                cv.width = size; cv.height = size;
                const ctx = cv.getContext && cv.getContext('2d');
                if (!ctx) { resolve(''); return; }
                const w = img.width || 1, h = img.height || 1;
                const d = Math.min(w, h);
                ctx.drawImage(img, (w - d) / 2, (h - d) / 2, d, d, 0, 0, size, size);
                resolve(cv.toDataURL('image/jpeg', 0.82));
              } catch (e) { resolve(''); }
            };
            img.onerror = () => resolve('');
            img.src = reader.result;
          };
          reader.onerror = () => resolve('');
          reader.readAsDataURL(file);
        } catch (e) { resolve(''); }
      });
    }
  };

  /** 默认头像：按昵称算一个稳定色相，CSS 画渐变 + 首字 */
  function avatarHTML(avatar, nick, cls) {
    const name = String(nick || '?');
    if (avatar) {
      return '<div class="room-avatar ' + (cls || '') + '">' +
        '<img class="room-avatar-img" src="' + esc(avatar) + '" alt=""></div>';
    }
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
    return '<div class="room-avatar default ' + (cls || '') + '" style="--av-h:' + h + '">' +
      '<span>' + esc(name.slice(0, 1)) + '</span></div>';
  }

  /* ================= 房间大厅 UI ================= */
  const RoomUI = Net.RoomUI = {
    handlers: {},
    pickHandlers: {},
    _bound: false,
    _state: null,
    _myPeerId: null,
    _pick: null,

    bind(handlers) { this.handlers = handlers || {}; },

    open(opts) {
      opts = opts || {};
      const screen = $('room-screen');
      if (!screen) return false;
      this.bindStatic();
      this.probeBg();
      this.kind = opts.kind === 'ddz' ? 'ddz'
        : (opts.kind === 'junzheng' ? 'junzheng' : '2v2');
      this.layout(this.kind);
      const startScreen = $('start-screen');
      if (startScreen && startScreen.classList) startScreen.classList.add('hidden');
      const jzSetup = $('jz-setup');
      if (jzSetup && jzSetup.classList) jzSetup.classList.add('hidden');
      const jzPick = $('jz-pick');
      if (jzPick && jzPick.classList) jzPick.classList.add('hidden');
      if (screen.classList) screen.classList.remove('hidden');
      this.hideAsk();
      const code = $('room-code');
      if (code) code.textContent = opts.room || '';
      const roleTag = $('room-role');
      if (roleTag) roleTag.textContent = opts.role === 'host' ? '房主' : '玩家';
      const startBtn = $('room-start');
      if (startBtn) startBtn.classList.toggle('hidden', opts.role !== 'host');
      const rand = $('room-random-team');
      if (rand) {
        rand.parentNode && rand.parentNode.classList &&
          rand.parentNode.classList.toggle('hidden',
            opts.role !== 'host' || this.kind !== '2v2');
      }
      // 身份分配模式：只有斗地主房主能选
      const assign = $('room-assign');
      if (assign && assign.classList) {
        assign.classList.toggle('hidden',
          opts.role !== 'host' || this.kind !== 'ddz');
      }
      this.setStatus(opts.role === 'host'
        ? (this.kind === 'ddz'
            ? '房间已创建，把房间码发给两位对手；不足 3 人时由 AI 补位'
            : (this.kind === 'junzheng'
                ? '房间已创建，把房间码发给好友；不足人数时由 AI 补位'
                : '房间已创建，把房间码发给队友；不足 4 人时由 AI 补位'))
        : '正在连接房主…');
      this.setProfile(opts.nick || '', opts.avatar || '');
      return true;
    },

    /** 房间版式：2v2 四人两列 / 斗地主三席 / 军争 5 或 8 席 */
    layout(kind) {
      const ddz = kind === 'ddz';
      const jz = kind === 'junzheng';
      const teams = $('room-teams');
      if (teams && teams.classList) teams.classList.toggle('hidden', ddz || jz);
      const seats = $('room-seats');
      if (seats && seats.classList) seats.classList.toggle('hidden', !ddz);
      const jzBox = $('room-jz');
      if (jzBox && jzBox.classList) jzBox.classList.toggle('hidden', !jz);
      const title = $('room-kind');
      if (title) title.textContent = ddz ? '斗地主房间' : (jz ? '军争房间' : '组队房间');
      const assign = $('room-assign');
      if (assign && assign.classList && !ddz) assign.classList.add('hidden');
    },

    /** 身份分配模式高亮（房主切换时调用；客机也会随 room 帧同步） */
    setAssignMode(mode) {
      const box = $('room-assign');
      if (!box || typeof box.querySelectorAll !== 'function') return;
      const btns = box.querySelectorAll('.ra-btn');
      Array.prototype.forEach.call(btns, (b) => {
        if (!b || !b.classList || !b.dataset) return;
        b.classList.toggle('active', b.dataset.assign === mode);
      });
      const tip = $('room-assign-tip');
      if (tip) {
        tip.textContent = mode === 'seat'
          ? '按房间座位分配：一号位当地主，另两人当农民'
          : mode === 'call'
            ? '先展示武将 → 依次叫 / 抢地主（最后回到叫地主者再抢一次）→ 地主多两张将池 → 三人选将'
            : '随机指定一名地主，其余两人为农民';
      }
    },

    /**
     * 房间背景 = 战斗界面同一张底图（background3.webp）。
     * 只在加载成功后加 .has-art 显示图片；失败 / 缺失保持纯 CSS 远景。
     */
    probeBg() {
      this.probeImage('room-bg-wrap', 'room-bg',
        'assets/backgrounds/background3.webp', '_bgDone');
    },

    /**
     * 队伍选将背景 = 战斗界面同一张底图（background3.webp）。
     * 与房间 / 战场保持同一套视觉；加载成功才显示，失败回退 CSS 远景。
     */
    probePickBg() {
      this.probeImage('team-pick-bg-wrap', 'team-pick-bg',
        'assets/backgrounds/background3.webp', '_pickBgDone');
    },

    /** 通用底图探测：成功 → wrap 加 .has-art 并显示 img；失败 → 保持 CSS 回退 */
    probeImage(wrapId, imgId, url, flag) {
      const wrap = $(wrapId), img = $(imgId);
      if (!wrap || !img || !wrap.classList) return;
      if (this[flag]) return;
      this[flag] = true;
      const ok = () => { wrap.classList.add('has-art'); };
      const bad = () => { wrap.classList.remove('has-art'); };
      if (img.complete && img.naturalWidth) { ok(); return; }
      img.onload = ok;
      img.onerror = bad;
      img.src = url;
    },

    close() {
      const screen = $('room-screen');
      if (screen && screen.classList) screen.classList.add('hidden');
    },

    bindStatic() {
      if (this._bound) return;
      this._bound = true;
      const h = () => this.handlers;
      const copy = $('room-copy');
      if (copy && copy.addEventListener) {
        copy.addEventListener('click', () => {
          const code = ($('room-code') || {}).textContent || '';
          try {
            if (global.navigator && global.navigator.clipboard) {
              global.navigator.clipboard.writeText(code);
            }
          } catch (e) {}
          this.setStatus('房间码已复制：' + code, 'ok');
        });
      }
      const leave = $('room-leave');
      if (leave && leave.addEventListener) {
        leave.addEventListener('click', () => { if (h().onLeave) h().onLeave(); });
      }
      const nick = $('room-nick');
      if (nick && nick.addEventListener) {
        nick.addEventListener('input', () => {
          const v = String(nick.value || '').slice(0, 8);
          if (h().onNick) h().onNick(v);
        });
      }
      const file = $('room-avatar-file');
      if (file && file.addEventListener) {
        file.addEventListener('change', () => {
          const f = file.files && file.files[0];
          if (!f) return;
          Store.fileToAvatar(f).then((url) => {
            if (!url) { this.setStatus('图片读取失败，换一张试试', 'err'); return; }
            Store.setAvatar(url);
            this.setProfile((($('room-nick') || {}).value) || '', url);
            if (h().onAvatar) h().onAvatar(url);
          });
        });
      }
      const rand = $('room-random-team');
      if (rand && rand.addEventListener) {
        rand.addEventListener('change', () => {
          if (h().onRandomTeams) h().onRandomTeams(!!rand.checked);
        });
      }
      const start = $('room-start');
      if (start && start.addEventListener) {
        start.addEventListener('click', () => { if (h().onStart) h().onStart(); });
      }
      // ★ 换位置：点击空位直接换过去，点击别人的位置发起「交换位置」申请。
      //   两列共用一个委托监听，重绘（innerHTML）不会丢掉绑定。
      //   斗地主的三席容器也走同一套 data-slot 逻辑。
      ['room-slots-a', 'room-slots-b', 'room-slot-lord', 'room-slots-farmers',
       'room-jz-slots']
        .forEach((id) => {
          const box = $(id);
          if (!box || !box.addEventListener) return;
          box.addEventListener('click', (e) => {
            const t = e && e.target;
            const slotEl = t && typeof t.closest === 'function' ? t.closest('.room-slot') : null;
            if (!slotEl || !slotEl.dataset) return;
            if (!slotEl.classList || !slotEl.classList.contains('can-move')) return;
            const slot = Number(slotEl.dataset.slot);
            if (isNaN(slot)) return;
            if (h().onSlotClick) h().onSlotClick(slot);
          });
        });
      // ★ 军争：房主在房间里切换五人局 / 八人局
      const jzCounts = $('room-jz-counts');
      if (jzCounts && jzCounts.addEventListener) {
        jzCounts.addEventListener('click', (e) => {
          const t = e && e.target;
          const btn = t && typeof t.closest === 'function' ? t.closest('.jz-room-count') : null;
          if (!btn || !btn.dataset || btn.disabled) return;
          const n = Number(btn.dataset.count) === 8 ? 8 : 5;
          if (h().onJzCount) h().onJzCount(n);
        });
      }
      // ★ 军争选将：点击「选择此将」按钮（事件委托，卡片每次重绘）
      const jzCards = $('jz-pick-cards');
      if (jzCards && jzCards.addEventListener) {
        jzCards.addEventListener('click', (e) => {
          const t = e && e.target;
          const btn = t && typeof t.closest === 'function' ? t.closest('.jz-pick-btn') : null;
          if (!btn || !btn.dataset || btn.disabled) return;
          if (this.pickHandlers.onPick) this.pickHandlers.onPick(btn.dataset.id);
        });
      }
      // ★ 斗地主身份分配模式（仅房主可点）
      const assign = $('room-assign');
      if (assign && assign.addEventListener) {
        assign.addEventListener('click', (e) => {
          const t = e && e.target;
          const btn = t && typeof t.closest === 'function' ? t.closest('.ra-btn') : null;
          if (!btn || !btn.dataset || btn.disabled) return;
          const mode = btn.dataset.assign;
          if (mode && h().onAssignMode) h().onAssignMode(mode);
        });
      }
      // ★ 叫地主 / 抢地主：轮到自己时点按钮
      const callYes = $('tpc-yes');
      if (callYes && callYes.addEventListener) {
        callYes.addEventListener('click', () => {
          if (h().onCallAnswer) h().onCallAnswer(true);
        });
      }
      const callNo = $('tpc-no');
      if (callNo && callNo.addEventListener) {
        callNo.addEventListener('click', () => {
          if (h().onCallAnswer) h().onCallAnswer(false);
        });
      }
      const askYes = $('room-ask-yes');
      if (askYes && askYes.addEventListener) {
        askYes.addEventListener('click', () => {
          const fn = this._askYes;
          this.hideAsk();
          if (typeof fn === 'function') fn();
        });
      }
      const askNo = $('room-ask-no');
      if (askNo && askNo.addEventListener) {
        askNo.addEventListener('click', () => {
          const fn = this._askNo;
          this.hideAsk();
          if (typeof fn === 'function') fn();
        });
      }
      // 选将面板：事件委托（卡片每次重绘）。只有框下方的「选择此将」按钮可点，
      // 已选 / 队友已选的按钮是 disabled 的。
      const cards = $('team-pick-cards');
      if (cards && cards.addEventListener) {
        cards.addEventListener('click', (e) => {
          const t = e && e.target;
          const btn = t && typeof t.closest === 'function' ? t.closest('.tp-pick') : null;
          if (!btn || !btn.dataset) return;
          if (btn.disabled) return;
          if (btn.classList && btn.classList.contains('taken')) return;
          if (this.pickHandlers.onPick) this.pickHandlers.onPick(btn.dataset.id);
        });
      }
    },

    setStatus(text, cls) {
      const el = $('room-status');
      if (!el) return;
      el.className = 'room-status' + (cls ? ' ' + cls : '');
      el.textContent = String(text || '');
    },

    setProfile(nick, avatar) {
      const inp = $('room-nick');
      if (inp && inp.value !== nick) inp.value = nick;
      const box = $('room-me-avatar');
      if (box) box.innerHTML = avatarHTML(avatar, nick, 'small');
    },

    setRandomTeams(on) {
      const el = $('room-random-team');
      if (el) el.checked = !!on;
    },

    render(state, myPeerId) {
      if (!state) return;
      this._state = state;
      this._myPeerId = myPeerId;
      const kind = state.kind === 'ddz' ? 'ddz'
        : (state.kind === 'junzheng' ? 'junzheng' : '2v2');
      this.kind = kind;
      this.layout(kind);
      const code = $('room-code');
      if (code) code.textContent = state.room || code.textContent;
      this.setRandomTeams(state.randomTeams);
      if (kind === 'junzheng') {
        const count = Number(state.count) === 8 ? 8 : 5;
        const slotsBox = $('room-jz-slots');
        if (slotsBox) {
          if (slotsBox.className !== undefined) {
            slotsBox.className = 'room-jz-slots count-' + count;
          }
          let html = '';
          for (let i = 0; i < count; i++) html += this.slotHTML(state, i);
          slotsBox.innerHTML = html;
        }
        const countBox = $('room-jz-counts');
        if (countBox && typeof countBox.querySelectorAll === 'function') {
          const mineJz = (state.slots || []).find((s) => s && s.peerId === myPeerId);
          const isHostJz = !!(mineJz && mineJz.host);
          Array.prototype.forEach.call(countBox.querySelectorAll('.jz-room-count'), (b) => {
            if (!b || !b.classList || !b.dataset) return;
            b.classList.toggle('active', Number(b.dataset.count) === count);
            b.disabled = !!state.started || !isHostJz;
          });
        }
        const jzTip = $('room-jz-tip');
        if (jzTip) {
          jzTip.textContent = '军争身份局 · ' + (count === 8 ? '八人' : '五人') +
            '配置 · 身份随机分配 · 主公 6 选 1 明置，其余 4 选 1 暗选 · 不足由 AI 补位';
        }
      } else if (kind === 'ddz') {
        const lord = $('room-slot-lord');
        const farmers = $('room-slots-farmers');
        if (lord) lord.innerHTML = this.slotHTML(state, 0);
        if (farmers) {
          farmers.innerHTML = this.slotHTML(state, 1) + this.slotHTML(state, 2);
        }
        this.setAssignMode(state.assignMode || 'random');
        const assign = $('room-assign');
        if (assign && assign.classList) {
          // 房主可点、客机只读；开局后一律锁定
          const mine = (state.slots || []).find((s) => s && s.peerId === myPeerId);
          const isHost = !!(mine && mine.host);
          assign.classList.remove('hidden');
          if (typeof assign.querySelectorAll === 'function') {
            Array.prototype.forEach.call(assign.querySelectorAll('.ra-btn'), (b) => {
              if (b) b.disabled = !!state.started || !isHost;
            });
          }
        }
      } else {
        const boxA = $('room-slots-a'), boxB = $('room-slots-b');
        if (boxA) boxA.innerHTML = this.slotHTML(state, 0) + this.slotHTML(state, 1);
        if (boxB) boxB.innerHTML = this.slotHTML(state, 2) + this.slotHTML(state, 3);
      }
      const startBtn = $('room-start');
      if (startBtn) {
        const mine = (state.slots || []).find((s) => s && s.peerId === myPeerId);
        const isHost = !!(mine && mine.host);
        startBtn.classList.toggle('hidden', !isHost);
        startBtn.disabled = !!state.started;
        startBtn.textContent = state.started ? '对局已开始' : '开始游戏';
      }
    },

    slotHTML(state, slot) {
      const s = (state.slots || [])[slot];
      const isMe = !!(s && s.peerId === this._myPeerId);
      const canMove = !state.started;
      // ★ 只有真的分配过身份才写地主 / 农民（开局前 roles 是空对象）
      const role = (state.kind === 'ddz' && state.roles) ? state.roles[slot] : null;
      const roleName = role ? (role === 'landlord' ? '地主' : '农民') : '';
      if (!s) {
        return '<div class="room-slot empty' + (canMove ? ' can-move' : '') +
            '" data-slot="' + slot + '">' +
          '<div class="room-avatar placeholder"><span>＋</span></div>' +
          '<div class="room-slot-info"><div class="room-slot-nick">空位</div>' +
          '<div class="room-slot-tag">' +
            (canMove ? '点击换到此位置' : '开始后由 AI 补位') + '</div></div></div>';
      }
      const tags = [];
      if (s.host) tags.push('房主');
      if (isMe) tags.push('你');
      if (!s.host && !isMe) tags.push('玩家');
      if (roleName) tags.push(roleName);
      // 换位置：自己的位置不可点，其余（空位 / 别人的位置）都可点
      const swap = (canMove && !isMe) ? ' can-move ask-swap' : '';
      return '<div class="room-slot' + (isMe ? ' me' : '') + (s.host ? ' host' : '') +
          swap + (roleName === '地主' ? ' lord' : '') + '" data-slot="' + slot + '">' +
        avatarHTML(s.avatar, s.nick) +
        '<div class="room-slot-info">' +
          '<div class="room-slot-nick">' + esc(s.nick || '玩家') + '</div>' +
          '<div class="room-slot-tag">' + tags.join(' · ') + '</div>' +
        '</div></div>';
    },

    /* ---------------- 换位置申请条 ---------------- */

    /** 显示「是否交换位置」确认条；onYes / onNo 由具体会话给出 */
    showAsk(text, onYes, onNo) {
      const bar = $('room-ask');
      if (!bar || !bar.classList) return;
      const t = $('room-ask-text');
      if (t) t.textContent = text || '';
      this._askYes = onYes || null;
      this._askNo = onNo || null;
      bar.classList.remove('hidden');
    },

    hideAsk() {
      const bar = $('room-ask');
      if (bar && bar.classList) bar.classList.add('hidden');
      this._askYes = null;
      this._askNo = null;
    },

    /* ---------------- 等候界面 + 队伍选将 ---------------- */

    /** 开始选将：把战斗界面清空（角色框留空），并压暗等待 */
    showPickBackdrop(ui, room, label) {
      const doc = global.document;
      if (!doc) return;
      ['start-screen', 'room-screen', 'mode-screen', 'jz-setup', 'jz-pick'].forEach((id) => {
        const e = $(id);
        if (e && e.classList) e.classList.add('hidden');
      });
      if (doc.body && doc.body.classList) doc.body.classList.add('room-picking');
      const set = (id, txt) => { const e = $(id); if (e) e.textContent = txt; };
      set('round-info', '房间 ' + (room || '') + ' · ' + (label || '正在选将'));
      set('deck-info', '牌堆 160 张');
      set('hint', '');
      ['me-hand', 'table-card', 'actions', 'skill-actions', 'me-judge-marks',
        'me-equip-area', 'log'].forEach((id) => {
        const e = $(id);
        if (e && typeof e.innerHTML === 'string') e.innerHTML = '';
      });
    },

    openPick(data, handlers) {
      this.pickHandlers = handlers || {};
      if (!this.pickHandlers.artFor) this.pickHandlers.artFor = this.handlers.artFor;
      this._pick = data;
      // ★ 可能刚从斗地主切回来：清掉三条斗地主专属 UI（玩家条 / 提示 / 叫抢按钮）
      const row = $('team-pick-players');
      if (row) {
        row.innerHTML = '';
        if (row.classList) row.classList.add('hidden');
      }
      const title = $('team-pick-title');
      if (title) title.textContent = '选择你的武将';
      const kicker = $('team-pick-kicker');
      if (kicker) kicker.innerHTML = '<i></i>CHARACTER SELECT &nbsp;/&nbsp; 队伍选将<i></i>';
      this.hideDdzCall();
      this.probePickBg();
      const panel = $('team-pick');
      if (panel && panel.classList) panel.classList.remove('hidden');
      this.renderPick(data);
    },

    /** ★ 选将界面顶部「你的局内号位」提示（2v2 / 斗地主选将共用） */
    setPickSeat(text) {
      const el = $('team-pick-seat');
      if (!el) return;
      const txt = String(text || '');
      el.textContent = txt;
      if (el.classList) el.classList.toggle('hidden', !txt);
    },

    renderPick(data) {
      data = data || this._pick;
      if (!data || !data.chars) return;
      this._pick = data;
      const box = $('team-pick-cards');
      if (!box) return;
      const picks = data.picks || {};
      const mine = picks[data.mySeat] || null;
      const takenBy = {};
      Object.keys(picks).forEach((seat) => { takenBy[picks[seat]] = seat; });
      const chars = data.chars.map((id) => (SGS.Characters || {})[id]).filter(Boolean);
      // ★ 队伍选将卡＝局内同款角色框（立绘 / 势力 / 体力量 / 技能浮层）：
      //   复用 ui.pickHeroHTML()，与单机选将完全一致；框下方是选择按钮，
      //   已选 / 队友已选的状态在卡片上方打徽标、按钮置灰并写明原因。
      const heroOf = (c) => {
        if (this.handlers.heroHTML) {
          try { return this.handlers.heroHTML(c); } catch (e) { /* 回退 */ }
        }
        return '';
      };
      box.innerHTML = chars.map((c) => {
        const taker = takenBy[c.id];
        const isMine = taker != null && String(taker) === String(data.mySeat);
        const isTaken = taker != null && !isMine;
        const cls = 'pick-slot tp-hero-slot' + (isMine ? ' mine' : '') +
          (isTaken ? ' taken' : '');
        const label = isMine ? '已选择此将'
          : isTaken ? '队友已选' : '选择此将 <em>→</em>';
        let hero = heroOf(c);
        if (!hero) {
          // 极简环境兜底（无 ui 实例）：保持可辨识的名字 + 势力
          hero = '<div class="hero-card pick-hero" data-id="' + esc(c.id) + '">' +
            '<div class="hero-faction" data-faction="' + esc(c.faction || '群') + '">' +
              esc(c.faction || '群') + '</div>' +
            '<div class="hero-name">' + esc(c.displayName || c.name || c.id) + '</div>' +
            '</div>';
        }
        return '<div class="' + cls + '" data-id="' + esc(c.id) + '">' +
          '<div class="tp-hero-wrap">' + hero +
            (isMine ? '<div class="tp-badge">你已选</div>' : '') +
            (isTaken ? '<div class="tp-badge">队友已选</div>' : '') +
          '</div>' +
          '<button class="pick-btn tp-pick" data-id="' + esc(c.id) + '" type="button"' +
            ((isMine || isTaken) ? ' disabled' : '') + '>' + label + '</button>' +
        '</div>';
      }).join('');
      // ★ 2v2：选将界面顶部显示「你 + 队友」的头像 / 昵称 / 已选武将，
      //   与斗地主选将那条玩家条同款（队友选了谁一眼能看到）。
      const prow = $('team-pick-players');
      if (prow) {
        const html = (data.players && data.players.length)
          ? this.teamPlayersHTML(data, { showPicked: true }) : '';
        prow.innerHTML = html;
        if (prow.classList) prow.classList.toggle('hidden', !html);
      }
      // ★ 与单机选将一致：悬停（CSS）或长按（bindHoldInfo）都能看角色介绍。
      //   卡片每次重绘都要重新绑定，事件监听不能留在旧节点上。
      try {
        const ui = this.handlers.ui;
        if (ui && typeof ui.bindHoldInfo === 'function' &&
            typeof box.querySelectorAll === 'function') {
          const heroes = box.querySelectorAll('.pick-hero');
          Array.prototype.forEach.call(heroes, (hero) => {
            if (hero && typeof hero.addEventListener === 'function' &&
                !hero.dataset.holdBound) {
              hero.dataset.holdBound = '1';
              ui.bindHoldInfo(hero, { group: () => heroes });
            }
          });
        }
      } catch (e) { /* 极简环境没有 DOM，忽略 */ }
      const picksInTeam = (data.seats || []).filter((s) => picks[s]).length;
      const sub = $('team-pick-sub');
      if (sub) {
        const short = data.chars.length < POOL_SIZE
          ? '（武将总数不足，自动缩减以保证两队不重复）' : '';
        sub.textContent = '队伍将池 ' + data.chars.length + ' 选 1 · ' +
          (data.team === 'A' ? '队伍一' : '队伍二') +
          ' · 本队已选 ' + picksInTeam + '/' + (data.seats || []).length +
          ' · 队内不可重复' + short;
      }
      if (data.mySeat != null) {
        const seatNo = SGS.seatLabel ? SGS.seatLabel(Number(data.mySeat))
          : data.mySeat;
        this.setPickSeat('你的局内号位：' + seatNo + '号位 · ' +
          (data.team === 'A' ? '队伍一' : '队伍二') +
          (Number(data.mySeat) === 1 ? '（先手）' : ''));
      } else {
        this.setPickSeat('');
      }
      const st = $('team-pick-status');
      if (st) {
        if (mine) st.textContent = '已选择 ' +
          ((SGS.Characters[mine] || {}).displayName || mine) + '，等待其他玩家…';
        else st.textContent = '点角色框下方按钮选择武将 · 悬停可看技能';
      }
    },

    closePick() {
      const panel = $('team-pick');
      if (panel && panel.classList) panel.classList.add('hidden');
      const jzPick = $('jz-pick');
      if (jzPick && jzPick.classList) jzPick.classList.add('hidden');
      if (global.document && global.document.body && global.document.body.classList) {
        global.document.body.classList.remove('room-picking');
      }
      this._pick = null;
      this._ddz = null;
      this._jz = null;
      this.hideDdzCall();
    },

    /* ---------------- 军争：联机私人候选选将面板 ---------------- */

    openJzPick(data, handlers) {
      this.pickHandlers = handlers || {};
      if (!this.pickHandlers.artFor) this.pickHandlers.artFor = this.handlers.artFor;
      this._jz = data;
      this.probeImage('jz-pick-bg-wrap', 'jz-pick-bg',
        'assets/backgrounds/background3.webp', '_jzPickBg');
      const room = $('room-screen');
      if (room && room.classList) room.classList.add('hidden');
      const setup = $('jz-setup');
      if (setup && setup.classList) setup.classList.add('hidden');
      const panel = $('jz-pick');
      if (panel && panel.classList) panel.classList.remove('hidden');
      this.renderJzPick(data);
    },

    /** 军争选将面板：私人候选（主公 5 / 其余 3），未轮到自己 / 已选则按钮置灰 */
    renderJzPick(data) {
      data = data || this._jz;
      if (!data) return;
      this._jz = data;
      const J = SGS.Junzheng || {};
      const setText = (id, txt) => { const e = $(id); if (e) e.textContent = txt; };
      const roleName = J.roleName ? J.roleName(data.role) : '';
      const isLord = data.role === 'lord';
      setText('jz-pick-title', isLord ? '你是主公 · 选择武将' : '选择你的武将');
      const kicker = $('jz-pick-kicker');
      if (kicker) {
        kicker.innerHTML = '<i></i>CHARACTER SELECT &nbsp;/&nbsp; 军争 · 联机选将<i></i>';
      }
      setText('jz-pick-sub', isLord
        ? '主公候选 6 选 1 · 选毕即明置'
        : '你的候选 4 选 1 · 全体选毕后同时明置');
      const lordChar = data.lordCharId
        ? ((SGS.Characters || {})[data.lordCharId] || null) : null;
      const info = $('jz-pick-info');
      if (info) {
        const jzSeat = data.mySeat != null
          ? ('你的局内号位：' + (SGS.seatLabel
              ? SGS.seatLabel(Number(data.mySeat)) : data.mySeat) + '号位')
          : '';
        info.textContent = (jzSeat ? jzSeat + '\n' : '') +
          '你的身份：' + roleName + '（仅你可见）' +
          (data.waitingLord ? '\n主公正在选择武将…' : '');
        if (info.classList) info.classList.remove('hidden');
      }
      // ★ 主公已选将：在提示下方用同款角色框展示主公明置的武将
      const lordBox = $('jz-lord-pick');
      const lordCard = $('jz-lord-pick-card');
      if (lordBox) {
        if (lordChar) {
          if (lordCard) {
            let hero = '';
            if (this.handlers.heroHTML) {
              try { hero = this.handlers.heroHTML(lordChar); } catch (e) { hero = ''; }
            }
            if (!hero) {
              hero = '<div class="hero-card pick-hero" data-id="' + esc(lordChar.id) + '">' +
                '<div class="hero-faction" data-faction="' + esc(lordChar.faction || '群') + '">' +
                  esc(lordChar.faction || '群') + '</div>' +
                '<div class="hero-name">' + esc(lordChar.displayName || lordChar.name || lordChar.id) + '</div>' +
                '</div>';
            }
            lordCard.innerHTML = hero;
          }
          if (lordBox.classList) lordBox.classList.remove('hidden');
        } else {
          if (lordCard) lordCard.innerHTML = '';
          if (lordBox.classList) lordBox.classList.add('hidden');
        }
      }
      const box = $('jz-pick-cards');
      if (box) {
        const chars = (data.chars || []).map((id) => (SGS.Characters || {})[id])
          .filter(Boolean);
        const disabled = !!data.locked || !!data.picked;
        const label = data.picked ? '已选择此将'
          : (data.locked ? (data.waitingLord ? '等待主公' : '等待中')
            : '选择此将 <em>→</em>');
        box.innerHTML = chars.map((c) => {
          let hero = '';
          if (this.handlers.heroHTML) {
            try { hero = this.handlers.heroHTML(c); } catch (e) { hero = ''; }
          }
          if (!hero) {
            hero = '<div class="hero-card pick-hero" data-id="' + esc(c.id) + '">' +
              '<div class="hero-faction" data-faction="' + esc(c.faction || '群') + '">' +
                esc(c.faction || '群') + '</div>' +
              '<div class="hero-name">' + esc(c.displayName || c.name || c.id) + '</div>' +
              '</div>';
          }
          return '<div class="pick-slot jz-pick-slot" data-id="' + esc(c.id) + '">' +
            hero +
            '<button class="pick-btn jz-pick-btn' + (data.picked === c.id ? ' active' : '') +
              '" data-id="' + esc(c.id) + '" type="button"' +
              (disabled ? ' disabled' : '') + '>' + label + '</button>' +
          '</div>';
        }).join('');
        try {
          const ui = this.handlers.ui;
          if (ui && typeof ui.bindHoldInfo === 'function' &&
              typeof box.querySelectorAll === 'function') {
            const heroes = box.querySelectorAll('.pick-hero');
            Array.prototype.forEach.call(heroes, (hero) => {
              if (hero && typeof hero.addEventListener === 'function' &&
                  !hero.dataset.holdBound) {
                hero.dataset.holdBound = '1';
                ui.bindHoldInfo(hero, { group: () => heroes });
              }
            });
          }
        } catch (e) { /* 极简环境 */ }
      }
      setText('jz-pick-status', data.tip || (data.picked
        ? '已选择，等待其他玩家…' : (data.locked ? '等待主公选择武将…' : '')));
    },

    /* ---------------- 斗地主：选将 + 叫地主 ---------------- */

    openDdzPick(data, handlers) {
      this.pickHandlers = handlers || {};
      if (!this.pickHandlers.artFor) this.pickHandlers.artFor = this.handlers.artFor;
      this._ddz = data;
      this.probePickBg();
      const panel = $('team-pick');
      if (panel && panel.classList) panel.classList.remove('hidden');
      this.renderDdzPick(data);
    },

    /** 三位玩家的头像 / 昵称 / 身份 / 竞价状态条 */
    /**
     * ★ 选将界面顶部的玩家条（2v2 队伍选将 / 斗地主三席共用同一套 DOM）：
     *   头像 + 昵称 + 身份字（你 / 队友）+ 可选「已选 X」。
     *   · 2v2：条目 {seat, nick, avatar, ai, picked}，用 mySeat 认「你」；
     *   · 斗地主：条目 {slot, nick, avatar, role, state}，用 mySlot 认「你」
     *     （斗地主那条另有叫抢状态字，走 ddzPlayersHTML）。
     */
    teamPlayersHTML(data, opts) {
      opts = opts || {};
      const list = (data && data.players) || [];
      if (!list.length) return '';
      return list.map((p) => {
        const mine = (p.seat != null && data.mySeat != null)
          ? String(p.seat) === String(data.mySeat)
          : (p.slot != null && p.slot === data.mySlot);
        const cls = 'tp-player' + (mine ? ' me' : '') + (p.ai ? ' done' : '');
        let tag = '';
        if (opts.showPicked && p.picked) {
          const ch = (SGS.Characters || {})[p.picked] || null;
          tag = '<span class="tp-tag">已选 ' +
            esc((ch && (ch.displayName || ch.name)) || p.picked) + '</span>';
        }
        return '<div class="' + cls + '">' +
          avatarHTML(p.avatar, p.nick, 'small') +
          '<span class="tp-nick">' + esc(p.nick || '玩家') + '</span>' +
          '<span class="tp-role">' + (mine ? '你' : '队友') + '</span>' +
          tag +
        '</div>';
      }).join('');
    },

    ddzPlayersHTML(data) {
      const call = (data && data.call) || null;
      return ((data && data.players) || []).map((p) => {
        const turn = !!(call && !call.done && call.turnSlot === p.slot);
        const cls = 'tp-player' + (p.slot === data.mySlot ? ' me' : '') +
          (turn ? ' turn' : '');
        return '<div class="' + cls + '">' +
          avatarHTML(p.avatar, p.nick, 'small') +
          '<span class="tp-nick">' + esc(p.nick) + '</span>' +
          (p.role ? '<span class="tp-role">' +
            (p.role === 'landlord' ? '地主' : '农民') + '</span>' : '') +
          (p.state ? '<span class="tp-tag">' + esc(p.state) + '</span>' : '') +
        '</div>';
      }).join('');
    },

    renderDdzPick(data) {
      data = data || this._ddz;
      if (!data) return;
      this._ddz = data;
      const title = $('team-pick-title');
      if (title) title.textContent = data.locked ? '叫地主' : '选择你的武将';
      const kicker = $('team-pick-kicker');
      if (kicker) {
        kicker.innerHTML = '<i></i>CHARACTER SELECT &nbsp;/&nbsp; ' +
          (data.locked ? '叫地主' : '斗地主选将') + '<i></i>';
      }
      const roleName = data.role === 'landlord' ? '地主'
        : (data.role ? '农民' : '待定');
      const sub = $('team-pick-sub');
      if (sub) {
        sub.textContent = '将池 ' + (data.chars || []).length + ' 选 1 · 身份：' +
          roleName + ' · 三人将池不重复';
      }
      // ★ 叫地主阶段尚未确定地主（1 号位）；地主定下后号位即随选将帧下发
      if (data.lordSlot != null && data.mySeat != null) {
        const seatNo = SGS.seatLabel ? SGS.seatLabel(Number(data.mySeat))
          : data.mySeat;
        const roleTxt = data.role === 'landlord' ? '地主'
          : (data.role === 'farmer' ? '农民' : '');
        this.setPickSeat('你的局内号位：' + seatNo + '号位' +
          (roleTxt ? '（' + roleTxt + '）' : ''));
      } else if (data.locked) {
        this.setPickSeat('你的局内号位：叫地主结束后确定');
      } else {
        this.setPickSeat('');
      }
      const row = $('team-pick-players');
      if (row) {
        row.innerHTML = this.ddzPlayersHTML(data);
        if (row.classList) row.classList.remove('hidden');
      }
      const box = $('team-pick-cards');
      if (box) {
        const picks = data.picks || {};
        const takenBy = {};
        Object.keys(picks).forEach((seat) => { takenBy[picks[seat]] = seat; });
        const chars = (data.chars || []).map((id) => (SGS.Characters || {})[id])
          .filter(Boolean);
        const heroOf = (c) => {
          if (this.handlers.heroHTML) {
            try { return this.handlers.heroHTML(c); } catch (e) { /* 回退 */ }
          }
          return '';
        };
        box.innerHTML = chars.map((c) => {
          const taker = takenBy[c.id];
          const isMine = taker != null && String(taker) === String(data.mySeat);
          const isTaken = taker != null && !isMine;
          const cls = 'pick-slot tp-hero-slot' + (isMine ? ' mine' : '') +
            (isTaken ? ' taken' : '');
          const label = data.locked ? '等待叫地主'
            : isMine ? '已选择此将'
              : isTaken ? '已被选走' : '选择此将 <em>→</em>';
          let hero = heroOf(c);
          if (!hero) {
            hero = '<div class="hero-card pick-hero" data-id="' + esc(c.id) + '">' +
              '<div class="hero-faction" data-faction="' + esc(c.faction || '群') + '">' +
                esc(c.faction || '群') + '</div>' +
              '<div class="hero-name">' + esc(c.displayName || c.name || c.id) + '</div>' +
              '</div>';
          }
          const disabled = data.locked || isMine || isTaken;
          return '<div class="' + cls + '" data-id="' + esc(c.id) + '">' +
            '<div class="tp-hero-wrap">' + hero +
              (isMine ? '<div class="tp-badge">你已选</div>' : '') +
              (isTaken ? '<div class="tp-badge">已被选走</div>' : '') +
            '</div>' +
            '<button class="pick-btn tp-pick" data-id="' + esc(c.id) + '" type="button"' +
              (disabled ? ' disabled' : '') + '>' + label + '</button>' +
          '</div>';
        }).join('');
        // 悬停 / 长按看技能：卡片每次重绘都要重新绑定
        try {
          const ui = this.handlers.ui;
          if (ui && typeof ui.bindHoldInfo === 'function' &&
              typeof box.querySelectorAll === 'function') {
            const heroes = box.querySelectorAll('.pick-hero');
            Array.prototype.forEach.call(heroes, (hero) => {
              if (hero && typeof hero.addEventListener === 'function' &&
                  !hero.dataset.holdBound) {
                hero.dataset.holdBound = '1';
                ui.bindHoldInfo(hero, { group: () => heroes });
              }
            });
          }
        } catch (e) { /* 极简环境没有 DOM */ }
      }
      this.renderDdzCall(data.call, data);
    },

    /** 叫 / 抢地主的提示语与按钮（每帧竞价都只刷这一小块） */
    renderDdzCall(call, data) {
      const d = data || this._ddz;
      if (d) d.call = call || d.call;
      const meTurn = !!(call && call.meTurn && !call.done);
      const box = $('team-pick-call');
      if (box && box.classList) box.classList.toggle('hidden', !meTurn);
      const grab = !!(call && call.kind === 'grab');
      const yes = $('tpc-yes'), no = $('tpc-no');
      if (yes) yes.textContent = grab ? '抢地主' : '叫地主';
      if (no) no.textContent = grab ? '不抢' : '不叫';
      const tipEl = $('team-pick-tip');
      if (tipEl) {
        const text = (call && call.tip) || (d && d.tip) || '';
        tipEl.textContent = text;
        if (tipEl.classList) tipEl.classList.toggle('hidden', !text);
      }
      const row = $('team-pick-players');
      if (row && d) row.innerHTML = this.ddzPlayersHTML(d);
    },

    hideDdzCall() {
      const box = $('team-pick-call');
      if (box && box.classList) box.classList.add('hidden');
      const tip = $('team-pick-tip');
      if (tip && tip.classList) tip.classList.add('hidden');
    },

    closeAll() {
      this.closePick();
      this.close();
    }
  };

  /* ================= 多远端路由（房主侧） ================= */
  const WAIT_INDEX = Net.WAIT_INDEX;
  const FX_METHODS = Net.FX_METHODS;

  class RoomRouterUI {
    constructor(localUI, remoteBySeat, broadcast) {
      this.localUI = localUI;
      this.remoteBySeat = remoteBySeat || {};
      const proto = (SGS.UI && SGS.UI.prototype) || {};
      Object.getOwnPropertyNames(proto).forEach((name) => {
        if (name === 'constructor' || WAIT_INDEX[name] != null) return;
        if (typeof proto[name] !== 'function') return;
        this[name] = function () {
          const fn = localUI[name];
          const r = typeof fn === 'function' ? fn.apply(localUI, arguments) : undefined;
          if (broadcast && FX_METHODS.indexOf(name) >= 0) {
            try { broadcast(name, Array.prototype.slice.call(arguments)); } catch (e) {}
          }
          return r;
        };
      });
      Object.keys(WAIT_INDEX).forEach((name) => {
        const idx = WAIT_INDEX[name];
        this[name] = function () {
          const decider = arguments[idx];
          const seat = decider && decider.seat;
          const ui = (decider && decider.isRemote && this.remoteBySeat[seat])
            ? this.remoteBySeat[seat] : localUI;
          const ret = ui[name].apply(ui, arguments);
          // ★ 2v2 联机读秒：房主替所有人播报「现在在问谁」
          //   （日志经 onLog 同步，红色描边走一条极小的座位帧）。
          //   放在派发之后：远端 ask 已先推快照，座位帧跟着新 current 走。
          try { localUI.noticeAsk(name, arguments, decider); } catch (e) {}
          return ret;
        };
      });
    }
    get wuguSession() { return this.localUI.wuguSession; }
    set wuguSession(v) { this.localUI.wuguSession = v; }
    get pending() { return this.localUI.pending; }
    set pending(v) { this.localUI.pending = v; }
    get game() { return this.localUI.game; }
    set game(v) { this.localUI.game = v; }
  }
  Net.RoomRouterUI = RoomRouterUI;

  /** 每台客机一个 RemoteUI；ask 帧带 to=seat，房主按座位定向发 */
  class PeerRemoteUI extends Net.RemoteUI {
    constructor(session, seat, peerId) {
      super(session);
      this.remoteSeat = seat;
      this.peerId = peerId;
    }
  }

  /* ================= 房主会话 ================= */
  class RoomHostSession {
    constructor(opts) {
      opts = opts || {};
      this.role = 'host';
      this.ui = opts.ui;
      // ★ 与 Session 基类一致：UI 侧反查当前会话（手牌排序等本地偏好的同步入口）
      if (this.ui) this.ui.netSession = this;
      this.cfg = opts.cfg || {};
      this.room = String(opts.room || '');
      this.onState = opts.onState || function () {};
      this.profile = {
        nick: opts.nick || Store.nick() || Store.randomNick(),
        avatar: opts.avatar || Store.avatar() || ''
      };
      Store.setNick(this.profile.nick);
      // ★ 房间类型：'2v2'（四人两队）/ 'ddz'（三人斗地主）/ 'junzheng'（军争 5 或 8 人）
      this.kind = opts.kind === 'ddz' ? 'ddz'
        : (opts.kind === 'junzheng' ? 'junzheng' : '2v2');
      // ★ 军争房间人数：5 / 8（房主可在房间里切换，默认 5）
      this.jzCount = Number(opts.count) === 8 ? 8 : 5;
      this.slotN = this.kind === 'ddz' ? DDZ_SLOT_N
        : (this.kind === 'junzheng' ? this.jzCount : SLOT_N);
      this.slots = new Array(this.slotN).fill(null);
      // ★ 斗地主身份分配模式：random / seat / call（房主可改，默认随机）
      this.assignMode = 'random';
      // ★ 军争联机开局计划 / 私人选将
      this.jzPlan = null;
      this.jzPicks = {};
      this.jzState = null;
      this.randomTeams = false;
      this.started = false;
      this.game = null;
      this.pools = null;
      this.picks = {};
      this.assign = null;
      // 斗地主：将池 / 身份 / 叫地主状态
      this.ddzPools = null;
      this.ddzLordSlot = null;
      this.ddzRoles = null;
      this.ddzLocked = false;
      this.ddzTip = '';
      this.call = null;
      this.callNow = null;
      this.callTimer = null;
      this.remoteBySeat = {};
      this._tx = 0;
      this._snapTimer = null;
      this._closed = false;

      this.sig = new Net.Signaling({
        brokerUrl: this.cfg.brokerUrl, appId: this.cfg.appId, room: this.room,
        // ★ 自建中继口令（frp 部署时可选）：1v1 / 2v2 用的是同一个 cfg
        username: this.cfg.username, password: this.cfg.password,
        role: 'host',
        WebSocketImpl: opts.WebSocketImpl,
        onState: (s, x) => this.onState('signal:' + s, x),
        onPresence: (m) => this.onPresence(m),
        onSignal: (t, d, f) => this.onSignal(t, d, f),
        onRelay: (f, from) => this.onRelay(f, from)
      });
      this.slots[0] = {
        slot: 0, peerId: this.sig.peerId, nick: this.profile.nick,
        avatar: this.profile.avatar, host: true
      };
      RoomUI.bind({
        ui: this.ui,
        onStart: () => this.startGame(),
        onLeave: () => this.leave(),
        onNick: (v) => this.updateProfile(v, this.profile.avatar),
        onAvatar: (v) => this.updateProfile(this.profile.nick, v),
        onRandomTeams: (v) => { this.randomTeams = !!v; this.broadcastRoom(); },
        // ★ 斗地主：身份分配模式（房主本地切换后广播）
        onAssignMode: (mode) => this.setAssignMode(mode),
        // ★ 军争：房主切换五人局 / 八人局
        onJzCount: (n) => this.setJzCount(n),
        // ★ 叫 / 抢地主：房主本地点按钮
        onCallAnswer: (yes) => {
          if (this.callNow) this.answerCall(this.callNow.slot, yes);
        },
        // ★ 换位置：从「房主当前所在位置」出发（房主自己也可能先换到空位），
        //   点空位直接换；点别人的位置 -> 向那个人发交换申请。
        onSlotClick: (slot) => this.requestMove(this.hostSlot(), slot),
        artFor: (id) => ((this.ui && this.ui.art && this.ui.art.characters) || {})[id] || '',
        heroHTML: (c) => (this.ui && typeof this.ui.pickHeroHTML === 'function')
          ? this.ui.pickHeroHTML(c) : ''
      });
    }

    /** 斗地主：切换身份分配模式（只在开局前、且只有房主能改） */
    setAssignMode(mode) {
      if (this.started || this.kind !== 'ddz') return false;
      if (['random', 'seat', 'call'].indexOf(mode) < 0) return false;
      this.assignMode = mode;
      this.broadcastRoom();
      return true;
    }

    /** ★ 军争：房主切换五人 / 八人（开局前；缩小不能挤掉已就座的真人与房主自己） */
    setJzCount(n) {
      if (this.started || this.game || this.kind !== 'junzheng') return false;
      const count = Number(n) === 8 ? 8 : 5;
      if (count === this.jzCount) return true;
      if (count < this.jzCount) {
        for (let i = count; i < this.slots.length; i++) {
          if (this.slots[i] && !this.slots[i].host) return false;
        }
      }
      const old = this.slots.slice();
      const next = new Array(count).fill(null);
      for (let i = 0; i < count && i < old.length; i++) next[i] = old[i];
      // 房主原位置超出新人数时挪到靠前的空位
      const hostInfo = old.find((x) => x && x.host);
      if (hostInfo && hostInfo.slot >= count) {
        let target = -1;
        for (let i = 0; i < count; i++) if (!next[i]) { target = i; break; }
        if (target < 0) target = 0;
        next[target] = Object.assign({}, hostInfo, { slot: target });
      }
      this.slots = next;
      this.jzCount = count;
      this.slotN = count;
      this.broadcastRoom();
      return true;
    }

    /** 房主当前所在的位置号（换位后不再是固定的 0 号位） */
    hostSlot() {
      const byPeer = (this.slots || []).findIndex(
        (s) => s && this.sig && s.peerId === this.sig.peerId);
      if (byPeer >= 0) return byPeer;
      const byFlag = (this.slots || []).findIndex((s) => s && s.host);
      return byFlag >= 0 ? byFlag : 0;
    }

    start() {
      this.sig.start();
      RoomUI.open({
        role: 'host', room: this.room, kind: this.kind,
        nick: this.profile.nick, avatar: this.profile.avatar
      });
      RoomUI.setAssignMode(this.assignMode);
      this.broadcastRoom();
      this.onState('room:open');
      return this;
    }

    roomState() {
      const roles = {};
      if (this.kind === 'ddz' && this.ddzRoles) {
        [0, 1, 2].forEach((i) => { roles[i] = this.ddzRoles[i]; });
      }
      return {
        room: this.room,
        kind: this.kind,
        count: this.kind === 'junzheng' ? this.jzCount : undefined,
        host: this.sig.peerId,
        randomTeams: !!this.randomTeams,
        assignMode: this.assignMode,
        roles: this.kind === 'ddz' ? roles : null,
        started: !!this.started,
        slots: this.slots.map((s, i) => (s ? {
          slot: i, peerId: s.peerId, nick: s.nick, avatar: s.avatar || '',
          host: !!s.host
        } : null))
      };
    }

    broadcastRoom() {
      if (this._closed) return;
      RoomUI.render(this.roomState(), this.sig.peerId);
      if (!this.started) {
        const n = this.slots.filter(Boolean).length;
        const need = this.slotN;
        const jzAdd = this.kind === 'junzheng'
          ? (this.jzCount === 8 ? '（八人局）' : '（五人局）') : '';
        RoomUI.setStatus('房间 ' + this.room + jzAdd + ' · 已加入 ' + n + '/' + need +
          (n < need ? ' · 不足 ' + need + ' 人由 AI 补位' : ''), 'ok');
      }
      const state = this.roomState();
      this.slots.forEach((s) => {
        if (s && !s.host) this.relayTo(s.peerId, { t: 'room', state: state });
      });
    }

    relayTo(peerId, frame) {
      try { this.sig.sendRelay(frame, peerId); } catch (e) {}
    }

    slotByPeer(peerId) {
      return this.slots.find((s) => s && s.peerId === peerId) || null;
    }
    /**
     * ★ 座位号 → 槽位。2v2 用 `assign.seatOfSlot`，斗地主用 `ddzSeats()`
     *   （地主 1 号位、两名农民 2 / 3 号位）。斗地主**没有 assign**，
     *   只查 assign 会让 `peerBySeat()` 永远返回 null —— init / 快照 /
     *   结算帧全都发不出去，表现就是「只有房主进了游戏」。
     */
    slotOfSeat(seat) {
      const n = Number(seat);
      if (this.kind === 'junzheng') {
        return this.jzPlan ? this.jzPlan.seatOfSlot.indexOf(n) : -1;
      }
      if (this.kind === 'ddz' && typeof this.ddzSeats === 'function') {
        return this.ddzSeats().indexOf(n);
      }
      return this.assign ? this.assign.seatOfSlot.indexOf(n) : -1;
    }
    /** 槽位 → 座位号（`slotOfSeat` 的反向；斗地主走 `ddzSeats()`） */
    seatOfSlot(slot) {
      const i = Number(slot);
      if (this.kind === 'junzheng') {
        if (!this.jzPlan) return null;
        const v = this.jzPlan.seatOfSlot[i];
        return v == null ? null : v;
      }
      if (this.kind === 'ddz' && typeof this.ddzSeats === 'function') {
        return this.ddzSeats()[i];
      }
      return this.assign ? this.assign.seatOfSlot[i] : null;
    }
    slotBySeat(seat) {
      const slot = this.slotOfSeat(seat);
      return slot >= 0 ? this.slots[slot] : null;
    }
    peerBySeat(seat) {
      const slot = this.slotOfSeat(seat);
      const s = slot >= 0 ? this.slots[slot] : null;
      return s && !s.host ? s : null;
    }

    onSignal(type, data, from) {
      if (type === 'hello') this.addGuest(from, data || {});
    }

    onPresence(m) {
      if (!m || m.type !== 'bye' || !m.peer) return;
      const slot = this.slotByPeer(m.peer);
      if (!slot) return;
      this.slots[slot.slot] = null;
      // ★ 局中掉线：把该座位交回本地 AI 接管，避免整局卡在一个等不到的动作上
      if (this.game) {
        const seat = this.seatOfSlot(slot.slot);
        const p = (this.game.players || []).find((x) => String(x.seat) === String(seat));
        if (p && p.isRemote) {
          p.isRemote = false;
          if (SGS.log) SGS.log(p.name + ' 掉线，由 AI 接管。', 'warn');
        }
      } else if (this.kind === 'junzheng' && this.jzPlan && this.occupiedJzSlot(slot.slot) === false) {
        // 军争选将阶段有人离开：未选的空位按 AI 处理，避免卡在等待
        if (!this.jzPicks[slot.slot]) {
          const role = this.jzPlan.roleOfSlot[slot.slot];
          const J = SGS.Junzheng;
          if (role === 'lord' && this.jzState === 'lord') {
            this.jzPicks[slot.slot] = J
              ? (J.aiPick(noHuanList(this.jzPlan.candidatesOfSlot[slot.slot])) || '')
              : '';
            this.afterJzLordPicked();
          } else {
            this.pushJzPools();
            this.maybeFinishJzPicks();
          }
        }
      }
      this.broadcastRoom();
      this.onState('room:leave', { peer: m.peer });
    }

    addGuest(peerId, data) {
      if (this._closed) return;
      if (this.slotByPeer(peerId)) return;
      if (this.started) {
        this.relayTo(peerId, { t: 'kick', reason: '对局已经开始' });
        return;
      }
      let slot = -1;
      // ★ 从 0 号位开始找空位：房主换到别处后，0 号位可能才是空的那个
      for (let i = 0; i < this.slotN; i++) if (!this.slots[i]) { slot = i; break; }
      if (slot < 0) { this.relayTo(peerId, { t: 'kick', reason: '房间已满' }); return; }
      this.slots[slot] = {
        slot: slot, peerId: peerId,
        nick: String(data.nick || '').slice(0, 8) || Store.randomNick(),
        avatar: data.avatar || '', host: false
      };
      this.relayTo(peerId, { t: 'welcome', slot: slot, room: this.room });
      this.broadcastRoom();
      this.onState('room:join', { slot: slot });
    }

    updateProfile(nick, avatar) {
      this.profile.nick = String(nick || '').slice(0, 8) || this.profile.nick;
      this.profile.avatar = avatar || '';
      Store.setNick(this.profile.nick);
      const slot = this.hostSlot();
      if (this.slots[slot]) {
        this.slots[slot].nick = this.profile.nick;
        this.slots[slot].avatar = this.profile.avatar;
      }
      this.broadcastRoom();
    }

    onRelay(frame, from) {
      if (!frame || !frame.t) return;
      const slot = this.slotByPeer(from);
      if (frame.t === 'profile') {
        if (!slot) return;
        slot.nick = String(frame.nick || '').slice(0, 8) || slot.nick;
        slot.avatar = frame.avatar || '';
        this.broadcastRoom();
        return;
      }
      if (frame.t === 'pick') {
        if (!slot) return;
        this.handlePick(slot.slot, frame.charId);
        return;
      }
      // ★ 斗地主：私人将池选将（三人将池互不重复，各自只看到自己的）
      if (frame.t === 'ddzpick') {
        if (!slot) return;
        this.handleDdzPick(slot.slot, frame.charId);
        return;
      }
      // ★ 斗地主：叫 / 抢地主的回答
      if (frame.t === 'ddzans') {
        if (!slot) return;
        this.answerCall(slot.slot, !!frame.yes);
        return;
      }
      // ★ 换位置：客机点空位（直接换）或点别人的位置（房主代发交换申请）
      if (frame.t === 'move') {
        if (!slot) return;
        this.requestMove(slot.slot, Number(frame.slot));
        return;
      }
      // ★ 被申请方同意 / 拒绝：房主才是唯一权威，由它真正交换两个位置。
      //   from/to 一律以房主记录的申请为准（客机回传的只是「哪一条申请」）。
      if (frame.t === 'swap-ok' || frame.t === 'swap-no') {
        const req = this._swapReq;
        if (!req) return;
        this.resolveSwap(req.from, req.to, frame.t === 'swap-ok');
        return;
      }
      // ★ 军争：私人候选选将（房主权威校验：只有主公先选，其余选毕即建局）
      if (frame.t === 'jzpick') {
        if (!slot) return;
        this.handleJzPick(slot.slot, frame.charId);
        return;
      }
      if (frame.t === 'act') {
        if (!slot) return;
        // ★ 必须按房间类型取座位：斗地主没有 assign，以前这里
        //   `!this.assign` 直接 return —— 客机的出牌 / 选牌 / 应答全部丢失。
        const seat = this.seatOfSlot(slot.slot);
        const rui = seat != null ? this.remoteBySeat[seat] : null;
        if (rui) rui.onAct(frame.id, frame.value);
        return;
      }
      // ★ 客机拖动整理了手牌顺序：房主是唯一权威，改完推一份快照回去。
      //   只是顺序偏好，不涉及牌面 / 张数，因此不需要额外校验。
      if (frame.t === 'handOrder') {
        if (!slot || !this.game) return;
        const seat = this.seatOfSlot(slot.slot);
        if (seat == null) return;
        const p = (this.game.players || []).find(
          (x) => x && String(x.seat) === String(seat));
        if (!p || typeof SGS.reorderHandByIds !== 'function') return;
        if (SGS.reorderHandByIds(p, frame.ids)) this.pushSnapshot(true);
        return;
      }
    }

    /* ---------------- 换位置（房主权威） ---------------- */

    /** 真正交换（或单向移动）两个位置；to 为空位时 from 侧留空 */
    moveTo(fromSlot, toSlot) {
      if (this.started || this.game) return false;
      fromSlot = Number(fromSlot);
      toSlot = Number(toSlot);
      if (fromSlot === toSlot) return false;
      if (fromSlot < 0 || toSlot < 0 ||
          fromSlot >= this.slotN || toSlot >= this.slotN) return false;
      const a = this.slots[fromSlot];
      const b = this.slots[toSlot];
      this.slots[toSlot] = a ? Object.assign({}, a, { slot: toSlot }) : null;
      this.slots[fromSlot] = b ? Object.assign({}, b, { slot: fromSlot }) : null;
      this._swapReq = null;
      this.broadcastRoom();
      RoomUI.hideAsk();
      return true;
    }

    /**
     * 发起换位：
     *   · 目标是空位 → 直接换过去
     *   · 目标是别人 → 向那个人发「交换位置申请」，对方同意才换
     *   · 目标是房主自己 → 房主本地弹确认条
     * ★ 无论走哪条路，都顺手给「发起人」回一条 pending 提示，
     *   否则点完「申请交换」后界面什么都不会发生，玩家会以为没点到。
     */
    requestMove(fromSlot, toSlot) {
      if (this.started || this.game) return false;
      fromSlot = Number(fromSlot);
      toSlot = Number(toSlot);
      if (isNaN(fromSlot) || isNaN(toSlot) || fromSlot === toSlot) return false;
      const me = this.slots[fromSlot];
      if (!me) return false;
      const target = this.slots[toSlot];
      if (!target) return this.moveTo(fromSlot, toSlot);
      // 同一时间只保留一条交换申请，避免两个人的申请互相覆盖
      if (this._swapReq) {
        RoomUI.setStatus('已有交换位置申请正在等待对方确认…', 'err');
        return false;
      }
      const myName = me.nick || '玩家';
      const notice = (peerId, text) => {
        if (peerId && peerId !== this.sig.peerId) {
          this.relayTo(peerId, { t: 'swap-res', pending: true, text: text });
        }
      };
      if (target.host) {
        // 房主自己是被申请方：本地确认
        RoomUI.showAsk((target.nick || '房主') + ' 想和你交换位置，同意吗？',
          () => this.moveTo(fromSlot, toSlot),
          () => {
            RoomUI.setStatus('已拒绝交换位置');
            if (me.peerId) this.relayTo(me.peerId, { t: 'swap-res', ok: false });
          });
        notice(me.peerId, '已向 ' + (target.nick || '房主') + ' 发出交换位置申请，等待对方确认…');
        return true;
      }
      this._swapReq = {
        from: fromSlot, to: toSlot, peer: target.peerId, requester: me.peerId
      };
      this.relayTo(target.peerId, {
        t: 'swap-req', from: fromSlot, to: toSlot, nick: myName
      });
      notice(me.peerId, '已向 ' + (target.nick || '队友') + ' 发出交换位置申请，等待对方确认…');
      RoomUI.setStatus('已向 ' + (target.nick || '队友') + ' 发出交换位置申请…', 'ok');
      return true;
    }

    /** 交换申请的结果（ok=true 时执行交换） */
    resolveSwap(fromSlot, targetSlot, ok) {
      if (this.started || this.game) return false;
      const req = this._swapReq;
      if (!req) return false;
      // ★ 以房主记录的申请为准（谁能申请、申请到哪个位置都由房主决定），
      //   不信任客机回传的 from/to，避免乱序帧把两个无关的人换掉。
      if (Number(fromSlot) !== req.from || Number(targetSlot) !== req.to) return false;
      const requester = this.slots[req.from];
      const target = this.slots[req.to];
      const tell = (slotInfo, text, okFlag) => {
        if (slotInfo && !slotInfo.host) {
          this.relayTo(slotInfo.peerId, { t: 'swap-res', ok: okFlag, text: text });
        }
      };
      if (!ok || !target) {
        this._swapReq = null;
        this.broadcastRoom();
        const text = (target && target.nick ? target.nick : '对方') + ' 拒绝了交换位置';
        tell(requester, text, false);
        tell(target, text, false);
        RoomUI.setStatus(text);
        return false;
      }
      const moved = this.moveTo(req.from, req.to);
      if (moved) {
        const text = '位置已交换';
        tell(requester, text, true);
        tell(target, text, true);
        RoomUI.setStatus(text, 'ok');
      }
      return moved;
    }

    /* ---------------- 开始：分队 / 座次 / 将池 ---------------- */

    startGame() {
      if (this.started) return false;
      this.started = true;
      if (this.kind === 'ddz') return this.startDdz();
      if (this.kind === 'junzheng') return this.startJunzheng();
      const teamOfSlot = this.randomTeams
        ? (() => {
            const order = shuffle([0, 1, 2, 3]);
            const t = new Array(4);
            order.forEach((s, i) => { t[s] = i < 2 ? 'A' : 'B'; });
            return t;
          })()
        : TEAM_OF_SLOT.slice();
      const seatOfSlot = new Array(4).fill(0);
      ['A', 'B'].forEach((team) => {
        const slots = [0, 1, 2, 3].filter((i) => teamOfSlot[i] === team);
        const seats = shuffle(SEATS_OF_TEAM[team]);
        slots.forEach((s, i) => { seatOfSlot[s] = seats[i]; });
      });
      this.assign = { teamOfSlot: teamOfSlot, seatOfSlot: seatOfSlot };
      // ★ 每队 5 张将池，并保证两队不出现同一名武将（场上不会有两个张飞）。
      //   武将总数不足 10 时自动缩到 floor(n/2)，
      //   宁可「4 选 1」也不重复。
      // ★ 2027-01-02：两队将池按强度档位均匀跨档发牌（data/character-tiers.js），
      //   没有档位表时退回原来的整池洗牌切片。
      const all = shuffle(charIds());
      const size = Math.max(2, Math.min(POOL_SIZE, Math.floor(all.length / 2)));
      const spread = tierSpread([size, size]);
      this.pools = spread
        ? { A: spread[0], B: spread[1] }
        : { A: all.slice(0, size), B: all.slice(size, size * 2) };
      this.picks = {};
      this.broadcastRoom();
      // 通知每台客机：你的座位 / 队伍
      this.slots.forEach((s) => {
        if (!s || s.host) return;
        const seat = seatOfSlot[s.slot];
        this.relayTo(s.peerId, {
          t: 'start', room: this.room, seat: seat,
          team: teamOfSlot[s.slot], seats: SEATS_OF_TEAM[teamOfSlot[s.slot]]
        });
      });
      this.pushPools();
      // 房主自己进选将
      RoomUI.showPickBackdrop(this.ui, this.room);
      this.openMyPick();
      this.onState('room:picking');
      return true;
    }

    /* ---------------- 斗地主：开局 / 身份 / 将池 ---------------- */

    /**
     * 斗地主开局：三种身份分配模式
     *   random —— 随机指定一名地主，直接进选将（地主 6 选 1、农民 4 选 1）
     *   seat   —— 按房间座位：第一位当地主（局内一号位）
     *   call   —— 先展示武将（不可选）→ 依次叫 / 抢地主 → 地主将池 +2 → 选将
     */
    startDdz() {
      const all = shuffle(charIds());
      if (this.assignMode === 'call') {
        // 每人先 4 张，另留 2 张给最终竞价成功的地主
        // ★ 2027-01-02：四组都按强度档位均匀跨档发牌，互不重复（无档位表时退回洗牌切片）
        const farmer = Math.min(DDZ_FARMER_POOL, Math.max(1, Math.floor(all.length / 3)));
        const extra = Math.min(DDZ_LORD_POOL - DDZ_FARMER_POOL,
          Math.max(1, all.length - farmer * 3));
        const spread = tierSpread([farmer, farmer, farmer, extra]);
        if (spread) {
          this.ddzBase = [spread[0], spread[1], spread[2]];
          this.ddzExtra = spread[3] || [];
        } else {
          this.ddzBase = [
            all.slice(0, farmer),
            all.slice(farmer, farmer * 2),
            all.slice(farmer * 2, farmer * 3)
          ];
          this.ddzExtra = all.slice(farmer * 3, farmer * 3 + extra);
        }
        this.ddzPools = this.ddzBase.map((arr) => arr.slice());
        this.ddzLordSlot = null;
        this.ddzRoles = null;
        this.ddzLocked = true;
        this.call = null;
        this.broadcastRoom();
        this.slots.forEach((s) => {
          if (!s || s.host) return;
          this.relayTo(s.peerId, {
            t: 'ddzstart', kind: 'call', players: this.ddzPlayersMeta()
          });
        });
        // 叫地主阶段也先摆出选将界面（只看不选），随后开始竞价
        RoomUI.showPickBackdrop(this.ui, this.room, '叫地主中');
        this.pushDdzPools();
        this.openMyDdzPick();
        this.onState('room:calling');
        this.startCallRound();
        return true;
      }
      const lordSlot = this.assignMode === 'seat'
        ? 0 : shuffle([0, 1, 2])[0];
      this.setupDdzPools(lordSlot);
      this.broadcastRoom();
      this.beginDdzPicking();
      return true;
    }

    /** 按地主位置切分将池：地主 6 张、两名农民各 4 张，三人互不重复 */
    setupDdzPools(lordSlot) {
      const all = shuffle(charIds());
      const total = all.length;
      const lordSize = Math.min(DDZ_LORD_POOL,
        Math.max(2, Math.floor(total * 0.42)));
      const farmerSize = Math.min(DDZ_FARMER_POOL,
        Math.max(1, Math.floor((total - lordSize) / 2)));
      const farmers = [0, 1, 2].filter((i) => i !== lordSlot);
      this.ddzPools = [];
      // ★ 2027-01-02：地主 / 两名农民的将池按强度档位均匀跨档发牌，三人互不重复；
      //   没有档位表时退回原来的整池洗牌切片。
      const spread = tierSpread([lordSize, farmerSize, farmerSize]);
      if (spread) {
        this.ddzPools[lordSlot] = spread[0];
        this.ddzPools[farmers[0]] = spread[1];
        this.ddzPools[farmers[1]] = spread[2];
      } else {
        const pool = all.slice(0, lordSize + farmerSize * 2);
        this.ddzPools[lordSlot] = pool.slice(0, lordSize);
        this.ddzPools[farmers[0]] = pool.slice(lordSize, lordSize + farmerSize);
        this.ddzPools[farmers[1]] = pool.slice(lordSize + farmerSize,
          lordSize + farmerSize * 2);
      }
      this.ddzLordSlot = lordSlot;
      this.ddzRoles = {};
      this.ddzRoles[lordSlot] = 'landlord';
      farmers.forEach((i) => { this.ddzRoles[i] = 'farmer'; });
      this.ddzLocked = false;
      this.ddzTip = '';
    }

    /** 局内座次：地主固定 1 号位，其余两人按房间位置分配 2 / 3 号位 */
    ddzSeats() {
      const seats = [0, 0, 0];
      const lord = this.ddzLordSlot == null ? 0 : this.ddzLordSlot;
      seats[lord] = 1;
      let n = 2;
      [0, 1, 2].forEach((i) => { if (i !== lord) seats[i] = n++; });
      return seats;
    }

    /** 三席的头像 / 昵称 / 身份（选将面板与叫地主面板共用） */
    ddzPlayersMeta() {
      return [0, 1, 2].map((slot) => {
        const s = this.slots[slot];
        return {
          slot: slot,
          nick: s ? s.nick : '电脑',
          avatar: s ? (s.avatar || '') : '',
          ai: !s,
          role: this.ddzRoles ? (this.ddzRoles[slot] || null) : null,
          state: (this.call && this.call.state && this.call.state[slot]) || ''
        };
      });
    }

    ddzPickFrame(slot) {
      return {
        t: 'ddzpool', kind: 'ddz',
        chars: (this.ddzPools[slot] || []).slice(),
        mySeat: this.ddzSeats()[slot],
        mySlot: slot,
        lordSlot: this.ddzLordSlot,
        role: this.ddzRoles ? this.ddzRoles[slot] : null,
        locked: !!this.ddzLocked,
        players: this.ddzPlayersMeta(),
        picks: Object.assign({}, this.picks),
        tip: this.ddzTip || '',
        call: this.callFrame(slot)
      };
    }

    beginDdzPicking() {
      this.picks = {};
      this.ddzLocked = false;
      this.ddzTip = '';
      this.broadcastRoom();
      this.slots.forEach((s) => {
        if (!s || s.host) return;
        // ★ 先发「进入选将」再发私人将池：客机要靠这一帧把房间层收起来，
        //   否则选将面板会被仍显示着的 #room-screen 盖住（看起来停在房间里）。
        //   random / seat 直接进选将，call 是竞价结束后的第二次切换。
        this.relayTo(s.peerId, { t: 'ddzstart', kind: 'pick' });
        this.relayTo(s.peerId, this.ddzPickFrame(s.slot));
      });
      RoomUI.showPickBackdrop(this.ui, this.room);
      this.openMyDdzPick();
      this.onState('room:picking');
    }

    openMyDdzPick() {
      const slot = this.hostSlot();
      const data = this.ddzPickFrame(slot);
      RoomUI.openDdzPick(data, { onPick: (id) => this.handleDdzPick(slot, id) });
    }

    refreshDdzPickUI() {
      if (this.game) return;
      const slot = this.hostSlot();
      const data = this.ddzPickFrame(slot);
      RoomUI.renderDdzPick(data);
    }

    pushDdzPools() {
      this.slots.forEach((s) => {
        if (!s || s.host) return;
        this.relayTo(s.peerId, this.ddzPickFrame(s.slot));
      });
    }

    handleDdzPick(slot, charId) {
      if (this.game || !this.ddzPools || this.ddzLocked) return false;
      const pool = this.ddzPools[slot] || [];
      if (pool.indexOf(String(charId)) < 0) return false;
      // 三人将池互不重复：别人已经选走的将不能被再选
      const used = Object.keys(this.picks).map((k) => this.picks[k]);
      if (used.indexOf(String(charId)) >= 0) return false;
      const seat = this.ddzSeats()[slot];
      this.picks[seat] = String(charId);
      this.pushDdzPools();
      this.refreshDdzPickUI();
      this.maybeFinishDdzPicks();
      return true;
    }

    maybeFinishDdzPicks() {
      if (this.game) return;
      const seats = this.ddzSeats();
      const humans = [0, 1, 2].filter((i) => this.slots[i]);
      if (!humans.every((slot) => this.picks[seats[slot]])) return;
      // AI 补位：从自己的将池里挑一张没被别人选走的
      for (let slot = 0; slot < 3; slot++) {
        if (this.slots[slot]) continue;
        const seat = seats[slot];
        const used = Object.keys(this.picks).map((k) => this.picks[k]);
        const avail = (this.ddzPools[slot] || []).filter((id) => used.indexOf(id) < 0);
        this.picks[seat] = aiPickNoHuan(avail) || aiPickNoHuan(this.ddzPools[slot]) || '';
      }
      const all = seats.every((seat) => this.picks[seat]);
      if (!all) return;
      this.beginGame();
    }

    /* ---------------- 斗地主：叫地主 / 抢地主 ---------------- */

    /**
     * 开始竞价：随机一人先叫；有人叫了之后，其余两人按房间座位顺序决定
     * 「抢 / 不抢」，**最后回到最初叫地主的人再给一次「抢」的机会** ——
     * 他若抢，最终地主就是他（标准斗地主的「反抢」）。
     */
    startCallRound() {
      const start = Math.floor(Math.random() * 3) % 3;
      this.call = {
        order: [start, (start + 1) % 3, (start + 2) % 3],
        idx: 0,
        caller: null,       // 第一个叫地主的人
        lastBidder: null,   // 最后一个叫 / 抢的人（最终地主）
        passed: {},         // 不叫 / 不抢的人（失去后续资格）
        state: {},          // 每个人在玩家条上的状态字
        turnSlot: null,
        kind: 'call',
        done: false
      };
      this.callNow = null;
      this.callStep();
    }

    callStep() {
      const st = this.call;
      if (!st) return;
      if (st.idx >= st.order.length) return this.finishCall();
      const slot = st.order[st.idx];
      // 已经「不叫」的人失去抢地主资格 → 直接跳过
      if (st.caller != null && st.passed[slot]) {
        st.idx++;
        return this.callStep();
      }
      const s = this.slots[slot];
      st.turnSlot = slot;
      st.kind = st.caller == null ? 'call' : 'grab';
      this.callNow = { slot: slot, kind: st.kind };
      this.broadcastCall();
      // AI / 空位：随机决定，稍等一下让玩家看清提示
      if (!s) {
        const yes = Math.random() < 0.5;
        this.callTimer = setTimeout(() => this.answerCall(slot, yes), 900);
      } else if (s.host) {
        // 房主自己：按钮已经在面板上，等点击（也留一个自动兜底的超时）
        this.callTimer = setTimeout(() => this.answerCall(slot, Math.random() < 0.5), 15000);
      } else {
        this.callTimer = setTimeout(() => this.answerCall(slot, Math.random() < 0.5), 20000);
      }
    }

    /** 某位玩家对「叫 / 抢」的回答（房主本地点按钮或客机 relay 回来） */
    answerCall(slot, yes) {
      const st = this.call;
      if (!st || st.done) return false;
      if (!this.callNow || this.callNow.slot !== slot) return false;
      if (this.callTimer) { clearTimeout(this.callTimer); this.callTimer = null; }
      const kind = this.callNow.kind;
      this.callNow = null;
      if (kind === 'call') {
        if (yes) {
          st.caller = slot;
          st.lastBidder = slot;
          st.state[slot] = '叫地主';
          // ★ 抢一圈之后回到最初叫地主的人，再给他一次「抢」的机会：
          //   把 caller 追加到竞价顺序末尾（只追加一次）。
          //   他若抢 → lastBidder 变成他 → 最终地主就是他。
          if (!st.reAsked) {
            st.reAsked = true;
            st.order.push(slot);
          }
        } else {
          st.passed[slot] = true;
          st.state[slot] = '不叫';
        }
      } else if (yes) {
        st.lastBidder = slot;
        st.state[slot] = '抢地主';
      } else {
        st.passed[slot] = true;
        // ★ 最初叫地主的人最后「不抢」且没人抢过 → 他依然是地主，
        //   状态字保持「叫地主」；写成「不抢」会让人误以为他不是地主。
        st.state[slot] = (slot === st.caller && st.lastBidder === slot)
          ? '叫地主' : '不抢';
      }
      st.idx++;
      this.broadcastCall();
      this.callStep();
      return true;
    }

    /** 竞价画面：房主本地重绘 + 给每台客机推一帧 */
    broadcastCall() {
      const st = this.call;
      if (!st) return;
      RoomUI.renderDdzCall(this.callFrame(this.hostSlot()));
      this.slots.forEach((s) => {
        if (!s || s.host) return;
        this.relayTo(s.peerId, {
          t: 'ddzcall', call: this.callFrame(s.slot),
          players: this.ddzPlayersMeta()
        });
      });
    }

    /**
     * 叫地主面板的数据（按收信人 slot 生成）：
     *   tip  —— 提示语（用昵称，自己显示「xxx（你）」）
     *   meTurn / kind —— 是否轮到自己、按钮文案用「叫」还是「抢」
     */
    callFrame(mySlot) {
      const st = this.call;
      const nickOf = (slot) => {
        const s = this.slots[slot];
        return s ? s.nick : '电脑';
      };
      if (!st) return null;
      const me = this.slots[mySlot];
      const myNick = me ? me.nick : '';
      const turnNick = st.turnSlot == null ? '' : nickOf(st.turnSlot);
      const callerNick = st.caller == null ? '' : nickOf(st.caller);
      const meTurn = st.turnSlot === mySlot;
      let tip;
      if (st.done) {
        tip = '地主是 ' + (this.ddzLordSlot == null ? '?' : nickOf(this.ddzLordSlot)) +
          '，请选择你的武将';
      } else if (meTurn) {
        tip = st.kind === 'call'
          ? (myNick + '（你）是否叫地主？')
          // ★ 回到最初叫地主的人「反抢」时，在昵称后标「（你）」，
          //   否则「xxx叫地主，是否抢地主？」会让人分不清是不是在问自己。
          : (callerNick + (st.turnSlot === mySlot && mySlot === st.caller ? '（你）' : '') +
             '叫地主，是否抢地主？');
      } else if (st.kind === 'call') {
        tip = turnNick + ' 正在决定是否叫地主…';
      } else {
        tip = callerNick + '叫地主，' + turnNick + ' 正在决定是否抢地主…';
      }
      return {
        done: !!st.done,
        meTurn: meTurn,
        kind: st.kind,
        nick: turnNick,
        callerNick: callerNick,
        turnSlot: st.turnSlot,
        lordSlot: this.ddzLordSlot,
        tip: tip
      };
    }

    finishCall() {
      const st = this.call;
      if (!st) return;
      const lordSlot = st.lastBidder != null ? st.lastBidder
        : Math.floor(Math.random() * 3) % 3;
      st.done = true;
      st.turnSlot = null;
      this.ddzLordSlot = lordSlot;
      this.ddzRoles = {};
      this.ddzRoles[lordSlot] = 'landlord';
      [0, 1, 2].forEach((i) => { if (i !== lordSlot) this.ddzRoles[i] = 'farmer'; });
      // 地主将池 +2（从预留的 2 张里补），三人将池仍两两不重复
      this.ddzPools[lordSlot] = (this.ddzPools[lordSlot] || [])
        .concat((this.ddzExtra || []).slice());
      this.ddzLocked = false;
      this.ddzTip = '';
      this.broadcastCall();
      this.beginDdzPicking();
    }


    /* ---------------- 军争：开局 / 私人候选 / 选将 ---------------- */

    /**
     * 军争联机开局：
     *   · 身份随机分给各座位（一号位必为主公），房间位置随机映射到座位；
     *   · 候选将池全局不放回（主公 6 选 1，其余 4 选 1）；
     *   · 主公先选并明置，其余玩家随后暗选，全员选毕（空位 AI 补选）建局。
     */
    startJunzheng() {
      if (this.game || this.jzPlan) return false;
      const J = SGS.Junzheng;
      if (!J || typeof J.createTablePlan !== 'function') return false;
      const count = this.jzCount === 8 ? 8 : 5;
      this.slotN = count;
      const nextSlots = new Array(count).fill(null);
      for (let i = 0; i < count; i++) nextSlots[i] = this.slots[i] || null;
      this.slots = nextSlots;
      // 房间位置 → 座位：随机打乱，让主公不确定落在哪个房间位置
      const baseSeats = [];
      for (let i = 1; i <= count; i++) baseSeats.push(i);
      const seatOfSlot = shuffle(baseSeats);
      // ★ 幻势力（云外镜）不进入 AI 的候选池：空位（AI）对应座位告诉军争计划，
      //   这些座位的候选池排除幻；真人座位的候选池仍可能抽到幻（用户口径 2026-12-30）。
      const aiSeats = [];
      for (let i = 0; i < count; i++) {
        if (!nextSlots[i]) aiSeats.push(seatOfSlot[i]);
      }
      const plan = J.createTablePlan({ count, rng: Math.random, aiSeats });
      const roleOfSlot = seatOfSlot.map((s) => plan.roles[s - 1] || 'rebel');
      const candidatesOfSlot = seatOfSlot.map((s) =>
        (plan.candidates[s] || []).slice());
      const lordSlot = seatOfSlot.indexOf(1);
      this.jzPlan = {
        count, seatOfSlot, roleOfSlot, candidatesOfSlot, lordSlot
      };
      this.jzPicks = {};
      this.jzState = 'lord';
      this.broadcastRoom();
      // 通知每台客机：进入军争选将（角色 / 座位仅发给本人）
      this.slots.forEach((slotInfo) => {
        if (!slotInfo || slotInfo.host) return;
        const sl = slotInfo.slot;
        this.relayTo(slotInfo.peerId, {
          t: 'jzstart', kind: 'junzheng', count,
          seat: seatOfSlot[sl], role: roleOfSlot[sl]
        });
      });
      RoomUI.showPickBackdrop(this.ui, this.room, '军争选将');
      // 主公若是空位（AI）直接替他选，进入其余人选将阶段
      if (!this.slots[lordSlot]) {
        this.jzPicks[lordSlot] = J.aiPick(candidatesOfSlot[lordSlot]) || '';
      }
      this.openMyJzPick();
      this.onState('room:picking');
      if (this.jzPicks[lordSlot]) this.afterJzLordPicked();
      else this.pushJzPools();
      return true;
    }

    /** 某位置（slot）的私人选将帧（只含自己的身份与候选，不泄露其他身份） */
    jzPoolFrame(slot) {
      const p = this.jzPlan;
      if (!p) return null;
      const i = Number(slot);
      const role = p.roleOfSlot[i] || '';
      const lordPicked = !!this.jzPicks[p.lordSlot];
      const picked = this.jzPicks[i] || '';
      const isLord = role === 'lord';
      const canPick = !picked && ((this.jzState === 'lord' && isLord) ||
        this.jzState === 'others');
      const lordCharId = lordPicked ? (this.jzPicks[p.lordSlot] || '') : '';
      let tip;
      if (picked) {
        const ch = (SGS.Characters || {})[picked];
        tip = '已选择 ' + ((ch && (ch.displayName || ch.name)) || picked) +
          '，等待其他玩家…';
      } else if (this.jzState === 'lord' && !isLord) {
        tip = '主公正在选择武将…';
      } else if (this.jzState === 'lord' && isLord) {
        tip = '你是主公 · 候选 6 选 1 · 选毕即明置';
      } else if (this.jzState === 'others') {
        tip = '你的候选 4 选 1 · 选毕后同时明置';
      } else {
        tip = '等待其他玩家…';
      }
      return {
        t: 'jzpool', kind: 'junzheng', count: p.count,
        chars: (p.candidatesOfSlot[i] || []).slice(),
        role: role,
        mySeat: p.seatOfSlot[i],
        mySlot: i,
        lordSlot: p.lordSlot,
        picked: picked,
        locked: !canPick,
        waitingLord: this.jzState === 'lord' && !isLord,
        lordCharId: lordCharId,
        tip: tip
      };
    }

    openMyJzPick() {
      if (!this.jzPlan) return;
      const slot = this.hostSlot();
      const data = this.jzPoolFrame(slot);
      RoomUI.openJzPick(data, { onPick: (id) => this.handleJzPick(slot, id) });
    }

    refreshJzPickUI() {
      if (!this.jzPlan || this.game) return;
      const slot = this.hostSlot();
      const data = this.jzPoolFrame(slot);
      RoomUI.renderJzPick(data);
    }

    pushJzPools() {
      if (!this.jzPlan) return;
      this.slots.forEach((slotInfo) => {
        if (!slotInfo || slotInfo.host) return;
        this.relayTo(slotInfo.peerId, this.jzPoolFrame(slotInfo.slot));
      });
      this.refreshJzPickUI();
    }

    /** 主公已选定（真人点击或 AI 自动）：进入其余人选将阶段 */
    afterJzLordPicked() {
      if (!this.jzPlan) return;
      this.jzState = 'others';
      this.pushJzPools();
      this.maybeFinishJzPicks();
    }

    /** 军争位置当前是否有真人在座（房主本人算在座） */
    occupiedJzSlot(slot) {
      const info = this.slots[Number(slot)];
      return !!(info && (info.host || this.slotByPeer(info.peerId)));
    }

    /** 某位置提交选将（只接受在座真人，AI 空位由房主自动补） */
    handleJzPick(slot, charId) {
      if (this.game || !this.jzPlan) return false;
      const p = this.jzPlan;
      const i = Number(slot);
      const info = this.slots[i];
      if (!info || !info.host && !this.slotByPeer(info.peerId)) return false;
      if (this.jzPicks[i]) return false;
      const role = p.roleOfSlot[i];
      if (this.jzState === 'lord') {
        if (role !== 'lord') return false;
      } else if (this.jzState === 'others') {
        if (role === 'lord') return false;
      } else {
        return false;
      }
      const id = String(charId == null ? '' : charId);
      const cands = p.candidatesOfSlot[i] || [];
      if (cands.indexOf(id) < 0) return false;
      this.jzPicks[i] = id;
      if (role === 'lord') {
        this.afterJzLordPicked();
        return true;
      }
      this.pushJzPools();
      this.maybeFinishJzPicks();
      return true;
    }

    maybeFinishJzPicks() {
      if (this.game || !this.jzPlan) return;
      const p = this.jzPlan;
      // 在座真人必须都已选
      for (let i = 0; i < p.count; i++) {
        if (this.slots[i] && !this.jzPicks[i]) return;
      }
      // 空位 AI 补选：从自己的候选里挑一张还没被其他人选走的
      for (let i = 0; i < p.count; i++) {
        if (this.slots[i] || this.jzPicks[i]) continue;
        const cands = p.candidatesOfSlot[i] || [];
        const used = Object.keys(this.jzPicks).map((k) => this.jzPicks[k]);
        const avail = cands.filter((id) => used.indexOf(id) < 0);
        this.jzPicks[i] = aiPickNoHuan(avail) || aiPickNoHuan(cands);
      }
      this.jzState = 'done';
      this.beginGameJz();
    }

    beginGameJz() {
      const p = this.jzPlan;
      if (!p) return;
      const seatOfSlot = p.seatOfSlot;
      const hostSlot = this.hostSlot();
      const roster = [];
      for (let i = 0; i < p.count; i++) {
        const s = this.slots[i];
        roster.push({
          charId: this.jzPicks[i],
          seat: seatOfSlot[i],
          isHuman: i === hostSlot,
          isRemote: !!(s && !s.host),
          nickname: s ? s.nick : '电脑',
          identity: p.roleOfSlot[i]
        });
      }
      this.launchGame(roster, 'junzheng', seatOfSlot);
    }

    seatsOfTeam(team) {
      if (!this.assign) return [];
      const out = [];
      for (let i = 0; i < 4; i++) {
        if (this.assign.teamOfSlot[i] === team) out.push(this.assign.seatOfSlot[i]);
      }
      return out;
    }

    poolFrame(team) {
      return {
        t: 'pool', team: team,
        chars: (this.pools[team] || []).slice(),
        seats: this.seatsOfTeam(team),
        picks: Object.assign({}, this.picks),
        // ★ 本队两名玩家的头像 / 昵称：客机与房主的选将界面顶部都靠它
        //   画出「你 + 队友」那一条（与斗地主选将同款 UI）。
        players: this.teamPlayersMeta(team)
      };
    }

    /**
     * ★ 2v2 选将界面顶部的玩家条数据：本队两个位置（含 AI 补位）的
     *   昵称 / 头像 / 是否电脑 / 已选武将。座位号用于让本端认出「你」。
     */
    teamPlayersMeta(team) {
      const out = [];
      if (!this.assign) return out;
      for (let slot = 0; slot < 4; slot++) {
        if (this.assign.teamOfSlot[slot] !== team) continue;
        const s = this.slots[slot];
        const seat = this.assign.seatOfSlot[slot];
        out.push({
          slot: slot,
          seat: seat,
          nick: s ? (s.nick || '玩家') : '电脑',
          avatar: s ? (s.avatar || '') : '',
          ai: !s,
          picked: this.picks[seat] || ''
        });
      }
      return out;
    }

    /** 把「本队将池 + 已选」推给每台客机（同队两台各发一份，内容相同） */
    pushPools() {
      if (!this.assign) return;
      this.slots.forEach((s) => {
        if (!s || s.host) return;
        const team = this.assign.teamOfSlot[s.slot];
        this.relayTo(s.peerId, this.poolFrame(team));
      });
    }

    openMyPick() {
      const slot = this.hostSlot();
      const team = this.assign.teamOfSlot[slot];
      const mySeat = this.assign.seatOfSlot[slot];
      const data = Object.assign(this.poolFrame(team), { mySeat: mySeat });
      RoomUI.renderPick(data);
      RoomUI.openPick(data, { onPick: (id) => this.handlePick(slot, id) });
    }

    handlePick(slot, charId) {
      if (!this.assign || !this.started || this.game) return false;
      const slotInfo = this.slots[slot];
      if (!slotInfo) return false;
      const team = this.assign.teamOfSlot[slot];
      const seat = this.assign.seatOfSlot[slot];
      const pool = this.pools[team] || [];
      if (pool.indexOf(String(charId)) < 0) return false;
      const mates = this.seatsOfTeam(team);
      if (mates.some((s) => String(s) !== String(seat) &&
          String(this.picks[s]) === String(charId))) return false;
      this.picks[seat] = String(charId);
      this.pushPools();
      this.refreshPickUI();
      // 同队另一名人类也会通过 pool 帧刷新；房主自己的面板要重绘
      this.maybeFinishPicks();
      return true;
    }

    refreshPickUI() {
      if (!this.assign || this.game) return;
      const slot = this.hostSlot();
      const team = this.assign.teamOfSlot[slot];
      const mySeat = this.assign.seatOfSlot[slot];
      const data = Object.assign(this.poolFrame(team), { mySeat: mySeat });
      RoomUI.renderPick(data);
    }

    maybeFinishPicks() {
      if (this.game) return;
      const humans = [];
      for (let i = 0; i < 4; i++) {
        if (this.slots[i]) humans.push(this.assign.seatOfSlot[i]);
      }
      if (!humans.every((seat) => this.picks[seat])) return;
      // AI 补位：从本队剩余将池里取一张
      for (let i = 0; i < 4; i++) {
        if (this.slots[i]) continue;
        const team = this.assign.teamOfSlot[i];
        const seat = this.assign.seatOfSlot[i];
        const used = Object.keys(this.picks).map((k) => this.picks[k]);
        const avail = (this.pools[team] || []).filter((id) => used.indexOf(id) < 0);
        this.picks[seat] = aiPickNoHuan(avail) || aiPickNoHuan(this.pools[team]);
      }
      if (Object.keys(this.picks).length < 4) return;
      this.beginGame();
    }

    /* ---------------- 开局 ---------------- */

    beginGame() {
      if (this.kind === 'ddz') return this.beginGameDdz();
      const seatOfSlot = this.assign.seatOfSlot;
      const hostSlot = this.hostSlot();
      const roster = [0, 1, 2, 3].map((slot) => {
        const seat = seatOfSlot[slot];
        const s = this.slots[slot];
        return {
          charId: this.picks[seat],
          seat: seat,
          isHuman: slot === hostSlot,
          isRemote: !!(s && !s.host),
          nickname: s ? s.nick : '电脑'
        };
      });
      this.launchGame(roster, '2v2', seatOfSlot);
    }

    /** 斗地主建局：地主是一号位，两名农民 2 / 3 号位 */
    beginGameDdz() {
      const seatOfSlot = this.ddzSeats();
      const hostSlot = this.hostSlot();
      const roster = [0, 1, 2].map((slot) => {
        const s = this.slots[slot];
        return {
          charId: this.picks[seatOfSlot[slot]],
          seat: seatOfSlot[slot],
          isHuman: slot === hostSlot,
          isRemote: !!(s && !s.host),
          nickname: s ? s.nick : '电脑'
        };
      });
      this.launchGame(roster, 'ddz', seatOfSlot);
    }

    /** 建局并启动主循环（2v2 / 斗地主共用） */
    launchGame(roster, mode, seatOfSlot) {
      const ui = this.ui;
      const hostSlot = this.hostSlot();
      const hostChar = (roster.find((r) => r.isHuman) || roster[0]).charId;
      this.remoteBySeat = {};
      roster.forEach((r) => {
        if (!r.isRemote) return;
        const slotIdx = seatOfSlot.indexOf(r.seat);
        const peer = this.slots[slotIdx];
        if (peer) this.remoteBySeat[r.seat] = new PeerRemoteUI(this, r.seat, peer.peerId);
      });
      const broadcast = Net.makeBroadcast(this);
      const router = new RoomRouterUI(ui, this.remoteBySeat, broadcast);
      const game = new SGS.Game(ui, hostChar, {
        mode: mode, roster: roster, uiRouter: router
      });
      this.game = game;
      this.remoteSeats = roster.filter((r) => r.isRemote).map((r) => r.seat);
      Object.keys(this.remoteBySeat).forEach((seat) => {
        this.remoteBySeat[seat].attach(this, game, Number(seat));
      });
      ui.bindGame(game);
      ui.vsAI = false;
      ui._netHost = true;
      // ★ 战斗 BGM：房间 / 选将阶段不播，真正建好对局（beginGame）才启动。
      //   自动播放被拦时由 Audio 层等下一次点击补播。
      try { if (SGS.Audio && SGS.Audio.startBgm) SGS.Audio.startBgm(); } catch (e) {}
      ui.onRender = () => this.pushSnapshot();
      ui.onLog = (m, c) => this.send({ t: 'log', m: m, c: c });
      // ★ 读秒：座位号 + 短标签 + 总秒数，客机据此点亮红框、走倒计时胶囊
      ui.onAskOwner = (info) => this.send({
        t: 'askOwner',
        seat: info ? info.seat : null,
        label: info ? info.label : '',
        secs: info ? info.secs : 0
      });
      RoomUI.closePick();
      this.sendInit();
      this.pushSnapshot(true);
      this.onState('game:start');
      const self = this;
      game.run().then(() => {
        // ★ 军争：主客机同一时刻弹结算 —— 主端结算界面延迟 2 秒，over 帧同步延后
        //   （全员亮身份的中间快照已由 gameOver 里的 render 推送）。
        if (game.identityMode) {
          const delay = (SGS.Junzheng && typeof SGS.Junzheng.OVER_DELAY_MS === 'number')
            ? SGS.Junzheng.OVER_DELAY_MS : 2000;
          if (delay > 0) {
            self._overTimer = setTimeout(() => {
              self._overTimer = null;
              if (!self._closed && self.game === game) self.sendOver();
            }, delay);
            return;
          }
        }
        self.sendOver();
      }).catch(() => {});
    }

    /**
     * 对局结束：按阵营给每台客机下发各自的胜负。
     * ★ 2v2 绝不能拿房主的阵营去反推客机 —— 队友与对手的胜负是相反的。
     *   wipedTeam() 返回「仍存活」的阵营，座位阵营与之一致才算赢。
     */
    sendOver() {
      const game = this.game;
      if (!game) return;
      if (game.identityMode && SGS.Junzheng) {
        // 先推一份终局快照（客机结算文案需要身份 / identityWinner）
        try { this.pushSnapshot(true); } catch (e) {}
        // ★ 军争：按「获胜阵营」与每个客机自己的身份所属阵营比对，各发各的胜负
        let res = game.identityWinner;
        if (!res) {
          try { res = SGS.Junzheng.evaluateWinner(game.players); } catch (e) {}
        }
        const camp = res && res.camp;
        this.recipientSeats().forEach((seat) => {
          const p = (game.players || []).find((x) => String(x.seat) === String(seat));
          const myCamp = p ? SGS.Junzheng.campOf(p.identity) : '';
          const win = !!(camp && myCamp && camp === myCamp);
          this.send({ t: 'over', to: seat, win: win });
        });
        return;
      }
      const winTeam = game.wipedTeam ? game.wipedTeam() : null;
      this.recipientSeats().forEach((seat) => {
        const p = (game.players || []).find((x) => String(x.seat) === String(seat));
        const win = !!(p && winTeam && p.team === winTeam);
        this.send({ t: 'over', to: seat, win: win });
      });
    }

    sendInit() {
      if (!this.game) return;
      this.remoteSeats.forEach((seat) => {
        this.send({
          t: 'init', to: seat, seat: seat,
          hostCharId: this.game.human && this.game.human.char.id
        });
      });
    }

    recipientSeats() {
      return (this.remoteSeats || []).slice();
    }

    /** 按 frame.to（座位）定向；没有 to 就发给所有客机 */
    send(frame) {
      if (!frame) return;
      const to = frame.to;
      if (to != null) {
        const peer = this.peerBySeat(to);
        if (peer) this.relayTo(peer.peerId, frame);
        return;
      }
      this.slots.forEach((s) => {
        if (s && !s.host) this.relayTo(s.peerId, frame);
      });
    }

    pushSnapshot(immediate) {
      if (!this.game) return;
      const emit = () => {
        this._snapTimer = null;
        this.recipientSeats().forEach((seat) => {
          this.send({ t: 'snap', tx: this._tx, to: seat,
            snap: P.makeSnapshot(this.game, seat) });
        });
      };
      if (this._snapTimer) clearTimeout(this._snapTimer);
      // 公共 broker：快照合并得粗一点，避免一次动画连发几十条
      if (immediate) emit();
      // 四台机器共用公共 broker：多客机时把渲染驱动的快照再放宽一点
      else this._snapTimer = setTimeout(emit,
        this.recipientSeats().length > 1 ? 160 : 120);
    }

    /* ---------------- 收尾 ---------------- */

    leave() {
      const wasJz = this.kind === 'junzheng';
      this.close();
      if (wasJz && this.ui && typeof this.ui.backToModeScreen === 'function') {
        this.ui.backToModeScreen();
        return;
      }
      if (global.document && global.document.getElementById) {
        const start = global.document.getElementById('start-screen');
        if (start && start.classList) start.classList.remove('hidden');
      }
    }

    close() {
      if (this._closed) return;
      // 先通知客机（房主离开后客机不会一直卡在等帧上）
      this.slots.forEach((s) => {
        if (s && !s.host) this.relayTo(s.peerId, { t: 'kick', reason: '房主已离开房间' });
      });
      this._closed = true;
      if (this._snapTimer) clearTimeout(this._snapTimer);
      if (this.callTimer) { clearTimeout(this.callTimer); this.callTimer = null; }
      if (this._overTimer) { clearTimeout(this._overTimer); this._overTimer = null; }
      try { this.sig.close(); } catch (e) {}
      if (this.ui) {
        this.ui.onRender = null;
        this.ui.onLog = null;
        this.ui.onAskOwner = null;
        this.ui._netHost = false;
        if (this.ui.netSession === this) this.ui.netSession = null;
      }
      RoomUI.closeAll();
    }
  }
  Net.RoomHostSession = RoomHostSession;

  /* ================= 客机会话 ================= */
  class RoomGuestSession extends Net.GuestSession {
    constructor(opts) {
      opts = opts || {};
      const profile = {
        nick: opts.nick || Store.nick() || Store.randomNick(),
        avatar: opts.avatar || Store.avatar() || ''
      };
      Store.setNick(profile.nick);
      super({
        ui: opts.ui, cfg: opts.cfg, room: opts.room, role: 'guest',
        helloExtra: { nick: profile.nick, avatar: profile.avatar },
        WebSocketImpl: opts.WebSocketImpl,
        onState: opts.onState
      });
      this.profile = profile;
      this._forceRelay = true;
      this._relayMode = true;          // 星形中继：游戏帧一律走 broker
      this.mySlot = null;
      this.mySeat = null;
      this.myTeam = null;
      this.remoteSeat = null;
      this._lastRoom = null;
      this.kind = opts.kind === 'ddz' ? 'ddz'
        : (opts.kind === 'junzheng' ? 'junzheng' : '2v2');
      this._ddz = null;
      this._jz = null;
      RoomUI.bind({
        ui: this.ui,
        onLeave: () => this.leave(),
        onNick: (v) => this.updateProfile(v, this.profile.avatar),
        onAvatar: (v) => this.updateProfile(this.profile.nick, v),
        // 客机：点位置只上送请求，真正的交换 / 移动由房主决定
        onSlotClick: (slot) => this.send({ t: 'move', slot: slot }),
        // 叫 / 抢地主：把选择上送房主，由房主权威结算
        onCallAnswer: (yes) => this.send({ t: 'ddzans', yes: !!yes }),
        // 客机不能改身份分配模式 / 军争人数（按钮已被房主端锁定）
        onAssignMode: () => {},
        onJzCount: () => {},
        artFor: (id) => ((this.ui && this.ui.art && this.ui.art.characters) || {})[id] || '',
        heroHTML: (c) => (this.ui && typeof this.ui.pickHeroHTML === 'function')
          ? this.ui.pickHeroHTML(c) : ''
      });
    }

    start() {
      this.sig.start();
      RoomUI.open({
        role: 'guest', room: this.room, kind: this.kind,
        nick: this.profile.nick, avatar: this.profile.avatar
      });
      this.onState('room:open');
      return this;
    }

    /** 所有上送都经 broker 发给房主（2v2 没有 PeerConnection） */
    send(frame) {
      if (!this.sig || !this.sig.hostPeerId) return;
      try { this.sig.sendRelay(frame, this.sig.hostPeerId); } catch (e) {}
    }

    /** 房间模式永远在中继上，不需要「切换」流程 */
    useRelay() { return false; }
    _resyncAfterRelay() {}
    _startHeartbeat() {}

    updateProfile(nick, avatar) {
      this.profile.nick = String(nick || '').slice(0, 8) || this.profile.nick;
      this.profile.avatar = avatar || this.profile.avatar;
      Store.setNick(this.profile.nick);
      RoomUI.setProfile(this.profile.nick, this.profile.avatar);
      if (this.sig) this.sig.helloExtra = this.profile;
      this.send({ t: 'profile', nick: this.profile.nick, avatar: this.profile.avatar });
    }

    onRoomFrame(m) {
      if (!m || !m.t) return false;
      switch (m.t) {
        case 'room':
          this._lastRoom = m.state;
          // 位置可能被房主调整过（换位置 / 有人加入离开）→ 同步自己的位置号
          if (m.state && Array.isArray(m.state.slots)) {
            const idx = m.state.slots.findIndex((s) =>
              s && s.peerId === (this.sig && this.sig.peerId));
            if (idx >= 0) this.mySlot = idx;
          }
          RoomUI.render(m.state, this.sig.peerId);
          RoomUI.setStatus(m.state && m.state.started
            ? '选将中…' : '已加入房间，等待房主开始游戏', 'ok');
          return true;
        // ★ 有人想和我换位置：弹确认条，同意后由房主真正交换
        case 'swap-req':
          RoomUI.showAsk((m.nick || '队友') + ' 想和你交换位置（' +
            (m.from != null ? '对方 ' + (Number(m.from) + 1) + '号位' : '') + '），同意吗？',
            () => this.send({ t: 'swap-ok', from: m.from }),
            () => this.send({ t: 'swap-no', from: m.from }));
          return true;
        case 'swap-res':
          // pending = 房主已收到申请、正在等对方确认（给发起人吃颗定心丸）
          if (m.pending) {
            RoomUI.setStatus(m.text || '交换位置申请已发出，等待对方确认…', 'ok');
          } else {
            RoomUI.setStatus(m.text || (m.ok ? '位置已交换' : '对方拒绝了交换位置'),
              m.ok ? 'ok' : '');
          }
          return true;
        case 'welcome':
          this.mySlot = m.slot;
          this.onState('room:joined');
          return true;
        case 'start':
          this.mySeat = m.seat;
          this.myTeam = m.team;
          this.remoteSeat = m.seat;
          RoomUI.showPickBackdrop(this.ui, this.room);
          return true;
        // ★ 军争：进入选将（角色 / 座位仅本人可见）
        case 'jzstart':
          this.kind = 'junzheng';
          if (m.seat != null) this.mySeat = m.seat;
          RoomUI.showPickBackdrop(this.ui, this.room, '军争选将');
          return true;
        // ★ 军争：自己的私人候选（身份 / 候选只发给对应座位）
        case 'jzpool': {
          this._jz = m;
          const roomEl = $('room-screen');
          if (roomEl && roomEl.classList && !roomEl.classList.contains('hidden')) {
            RoomUI.showPickBackdrop(this.ui, this.room, '军争选将');
          }
          RoomUI.openJzPick(m, {
            onPick: (id) => this.send({ t: 'jzpick', charId: id })
          });
          return true;
        }
        // ★ 斗地主：开局（身份分配 / 叫地主阶段开始）
        case 'ddzstart':
          this.kind = 'ddz';
          RoomUI.showPickBackdrop(this.ui, this.room,
            m.kind === 'call' ? '叫地主中' : '正在选将');
          return true;
        // ★ 斗地主：自己的私人将池（地主 6、农民 4；叫地主阶段先锁定不可选）
        case 'ddzpool': {
          this._ddz = m;
          // ★ 兜底：ddzstart 丢失 / 乱序时房间层会把选将面板盖住，
          //   收到将池就再确认一次「房间层已收起」。
          const roomEl = $('room-screen');
          if (roomEl && roomEl.classList && !roomEl.classList.contains('hidden')) {
            RoomUI.showPickBackdrop(this.ui, this.room,
              m.locked ? '叫地主中' : '正在选将');
          }
          RoomUI.openDdzPick(m, { onPick: (id) => this.send({ t: 'ddzpick', charId: id }) });
          return true;
        }
        // ★ 斗地主：竞价进度 / 提示语 / 是否轮到自己
        case 'ddzcall':
          if (this._ddz) {
            if (m.players) this._ddz.players = m.players;
            this._ddz.call = m.call;
            RoomUI.renderDdzCall(m.call, this._ddz);
            if (m.call && m.call.tip) RoomUI.setStatus(m.call.tip, 'ok');
          }
          return true;
        case 'pool':
          this._pool = m;
          RoomUI.openPick(Object.assign({}, m, { mySeat: this.mySeat }),
            { onPick: (id) => this.send({ t: 'pick', charId: id }) });
          return true;
        case 'kick':
          RoomUI.setStatus('无法加入：' + (m.reason || '房间已满'), 'err');
          return true;
        default:
          return false;
      }
    }

    onInit(m) {
      super.onInit(m);
      RoomUI.closeAll();
      this.onState('game:init');
    }

    onOver(m) {
      try { this.ui.showGameOver(!!(m && m.win), this.viewGame); } catch (e) {}
      this.onState('game:over');
    }

    leave() {
      const wasJz = this.kind === 'junzheng';
      this.close();
      if (wasJz && this.ui && typeof this.ui.backToModeScreen === 'function') {
        this.ui.backToModeScreen();
        return;
      }
      if (global.document && global.document.getElementById) {
        const start = global.document.getElementById('start-screen');
        if (start && start.classList) start.classList.remove('hidden');
      }
    }

    close() {
      RoomUI.closeAll();
      if (this.ui) this.ui._netView = false;   // 回到单机时恢复普通渲染
      super.close();
    }
  }
  Net.RoomGuestSession = RoomGuestSession;

  /* ================= 工厂 ================= */
  Net.createRoom = function (role, opts) {
    const C = role === 'host' ? RoomHostSession : RoomGuestSession;
    return new C(opts || {});
  };

  /** 纯函数：分队 / 座次（自测用） */
  Net.Room = {
    TEAM_OF_SLOT: TEAM_OF_SLOT,
    SEATS_OF_TEAM: SEATS_OF_TEAM,
    POOL_SIZE: POOL_SIZE,
    shuffle: shuffle,
    assign(teamOfSlot) {
      const seatOfSlot = new Array(4).fill(0);
      ['A', 'B'].forEach((team) => {
        const slots = [0, 1, 2, 3].filter((i) => teamOfSlot[i] === team);
        const seats = shuffle(SEATS_OF_TEAM[team]);
        slots.forEach((s, i) => { seatOfSlot[s] = seats[i]; });
      });
      return seatOfSlot;
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
