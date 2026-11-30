import { CAR_BODIES } from '../physics/constants';
import { MatchFormat, QueueStatusPayload, RoomStatePayload } from '../net/protocol';

export interface OnlineModalCallbacks {
  onCreateP2P: (format: MatchFormat, name: string) => void;
  onJoinP2P: (roomCode: string, name: string) => void;
  onWsCreateRoom: (wsUrl: string, format: MatchFormat, name: string) => void;
  onWsJoinRoom: (wsUrl: string, roomCode: string, name: string) => void;
  onWsQuickMatch: (wsUrl: string, format: MatchFormat, name: string) => void;
  onCancelQueue: () => void;
  onSwitchTeam: (team: 0 | 1) => void;
  onSetFormat: (format: MatchFormat) => void;
  onStartMatch: () => void;
  onRematch: () => void;
  onReturnLobby: () => void;
  onLeave: () => void;
  onClose: () => void;
}

const ONLINE_PREFS_KEY = 'rl_online_prefs_v1';

interface OnlinePrefs {
  name: string;
  wsUrl: string;
  format: MatchFormat;
}

function loadOnlinePrefs(): OnlinePrefs {
  const defaultWs = (import.meta.env.VITE_WS_URL as string | undefined) ?? '';
  try {
    const raw = localStorage.getItem(ONLINE_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<OnlinePrefs>;
      return {
        name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 16) : `Player${Math.floor(100 + Math.random() * 899)}`,
        wsUrl: typeof p.wsUrl === 'string' && p.wsUrl.trim() ? p.wsUrl.trim() : defaultWs,
        format: p.format === '2v2' || p.format === '3v3' ? p.format : '1v1',
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    name: `Player${Math.floor(100 + Math.random() * 899)}`,
    wsUrl: defaultWs,
    format: '1v1',
  };
}

function saveOnlinePrefs(prefs: OnlinePrefs): void {
  try {
    localStorage.setItem(ONLINE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export class OnlineModal {
  private root: HTMLElement;
  private cb: OnlineModalCallbacks;
  public isOpen = false;

  private activeTab: 'p2p' | 'server' = 'p2p';
  private prefs: OnlinePrefs;
  private joinCodeInput = '';
  private roomState: RoomStatePayload | null = null;
  private queueStatus: QueueStatusPayload | null = null;
  private statusText = 'Create a zero-server P2P room or connect to a dedicated 120Hz server.';
  private statusError = false;
  private copiedUntil = 0;

  constructor(root: HTMLElement, cb: OnlineModalCallbacks) {
    this.root = root;
    this.cb = cb;
    this.prefs = loadOnlinePrefs();
    this.renderShell();
  }

  get playerName(): string {
    return this.prefs.name;
  }

  get wsUrl(): string {
    return this.prefs.wsUrl;
  }

  setOpen(open: boolean): void {
    this.isOpen = open;
    this.root.querySelector('#online-backdrop')?.classList.toggle('open', open);
    if (open) this.renderBody();
  }

  setRoomState(state: RoomStatePayload | null): void {
    const prevPhase = this.roomState?.phase;
    this.roomState = state;
    // Auto-close modal when kickoff countdown starts so player jumps straight into gameplay!
    if (state && (state.phase === 'countdown' || state.phase === 'playing') && prevPhase !== state.phase) {
      this.setOpen(false);
    } else if (this.isOpen) {
      this.renderBody();
    }
  }

  setQueueStatus(status: QueueStatusPayload | null): void {
    this.queueStatus = status;
    if (this.isOpen) this.renderBody();
  }

  setStatus(text: string, isError = false): void {
    this.statusText = text;
    this.statusError = isError;
    if (this.isOpen) {
      const el = this.root.querySelector('#online-status-banner');
      if (el) {
        el.textContent = text;
        el.classList.toggle('error', isError);
      }
    }
  }

  prefillJoinCode(code: string, wsUrl?: string): void {
    this.joinCodeInput = code.toUpperCase();
    if (wsUrl) {
      this.prefs.wsUrl = wsUrl;
      this.activeTab = 'server';
      saveOnlinePrefs(this.prefs);
    } else {
      this.activeTab = 'p2p';
    }
    if (this.isOpen) this.renderBody();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="online-backdrop" id="online-backdrop">
        <div class="online-modal" role="dialog" aria-label="Online Multiplayer">
          <header class="online-head">
            <div>
              <div class="lab-kicker">EXACT 120HZ ONLINE MULTIPLAYER · 1V1 · 2V2 · 3V3</div>
              <h2 class="lab-title">PLAY ONLINE</h2>
            </div>
            <button class="lab-close-btn" id="btn-online-close">Close</button>
          </header>
          <div class="online-status-banner" id="online-status-banner"></div>
          <div class="online-body" id="online-body"></div>
        </div>
      </div>
    `;

    const backdrop = this.root.querySelector('#online-backdrop')!;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.cb.onClose();
    });
    this.root.querySelector('#btn-online-close')!.addEventListener('click', () => this.cb.onClose());
    this.renderBody();
  }

  private buildInviteLink(state: RoomStatePayload): string {
    const u = new URL(window.location.href);
    u.search = '';
    u.searchParams.set('room', state.roomCode);
    if (state.transport === 'ws' && this.prefs.wsUrl) {
      u.searchParams.set('ws', this.prefs.wsUrl);
    }
    return u.toString();
  }

  private renderBody(): void {
    const statusEl = this.root.querySelector('#online-status-banner');
    if (statusEl) {
      statusEl.textContent = this.statusText;
      statusEl.classList.toggle('error', this.statusError);
    }

    const body = this.root.querySelector('#online-body')!;
    if (this.queueStatus) {
      this.renderQueueView(body, this.queueStatus);
    } else if (this.roomState) {
      this.renderRoomView(body, this.roomState);
    } else {
      this.renderConnectView(body);
    }
  }

  private renderQueueView(el: Element, q: QueueStatusPayload): void {
    el.innerHTML = `
      <div class="online-queue-card">
        <div class="queue-spinner"></div>
        <h3>SEARCHING ${q.format.toUpperCase()} QUICK MATCH</h3>
        <p>Players found: <strong>${q.waiting} / ${q.needed}</strong> · Exact 120Hz Dedicated Server</p>
        <button class="online-btn danger" id="btn-cancel-queue">Cancel Queue</button>
      </div>
    `;
    el.querySelector('#btn-cancel-queue')!.addEventListener('click', () => this.cb.onCancelQueue());
  }

  private renderRoomView(el: Element, st: RoomStatePayload): void {
    const isHost = st.hostId === st.yourId;
    const bluePlayers = st.players.filter((p) => p.team === 0);
    const orangePlayers = st.players.filter((p) => p.team === 1);
    const maxPerTeam = st.format === '3v3' ? 3 : st.format === '2v2' ? 2 : 1;
    const myPlayer = st.players.find((p) => p.id === st.yourId);
    const inviteUrl = this.buildInviteLink(st);
    const copied = performance.now() < this.copiedUntil;

    const renderTeamList = (list: typeof bluePlayers, team: 0 | 1) => {
      const rows = list
        .map((p) => {
          const bodyName = CAR_BODIES[p.bodyIndex]?.name ?? 'Octane';
          const youTag = p.id === st.yourId ? '<span class="pill-tag you">YOU</span>' : '';
          const hostTag = p.isHost ? '<span class="pill-tag host">HOST</span>' : '';
          const pingTag = p.pingMs > 0 ? `<span class="ping-meta">${p.pingMs}ms</span>` : '';
          return `
            <div class="roster-row">
              <div class="roster-name">${p.name} ${youTag} ${hostTag}</div>
              <div class="roster-meta">${bodyName} ${pingTag}</div>
            </div>
          `;
        })
        .join('');
      const openSlots = Math.max(0, maxPerTeam - list.length);
      const empties = Array.from({ length: openSlots })
        .map(() => `<div class="roster-row empty">Open Slot (${team === 0 ? 'Blue' : 'Orange'})</div>`)
        .join('');
      return rows + empties;
    };

    const formatBtns = (['1v1', '2v2', '3v3'] as MatchFormat[])
      .map(
        (fmt) =>
          `<button class="seg-btn ${st.format === fmt ? 'active' : ''}" data-room-fmt="${fmt}" ${
            !isHost || st.phase !== 'lobby' ? 'disabled' : ''
          }>${fmt.toUpperCase()}</button>`
      )
      .join('');

    const inMatch = st.phase === 'countdown' || st.phase === 'playing' || st.phase === 'goal_scored';

    el.innerHTML = `
      <div class="room-banner">
        <div>
          <div class="room-code-kicker">${st.transport === 'p2p' ? 'WEBRTC P2P ROOM CODE' : 'DEDICATED SERVER ROOM'}</div>
          <div class="room-code-value" id="room-code-val">${st.roomCode}</div>
        </div>
        <div class="room-share-actions">
          <button class="online-btn secondary" id="btn-copy-invite">${copied ? 'Copied Invite Link!' : 'Copy Invite Link'}</button>
        </div>
      </div>

      <div class="room-format-row">
        <span>Match Format</span>
        <div class="seg-group" style="width: 220px;">${formatBtns}</div>
      </div>

      <div class="teams-grid">
        <div class="team-col blue">
          <div class="team-col-head">
            <span>BLUE TEAM (${bluePlayers.length}/${maxPerTeam})</span>
            ${
              st.phase === 'lobby' && myPlayer?.team !== 0 && bluePlayers.length < maxPerTeam
                ? `<button class="mini-btn" id="btn-join-blue">Join Blue</button>`
                : ''
            }
          </div>
          ${renderTeamList(bluePlayers, 0)}
        </div>
        <div class="team-col orange">
          <div class="team-col-head">
            <span>ORANGE TEAM (${orangePlayers.length}/${maxPerTeam})</span>
            ${
              st.phase === 'lobby' && myPlayer?.team !== 1 && orangePlayers.length < maxPerTeam
                ? `<button class="mini-btn" id="btn-join-orange">Join Orange</button>`
                : ''
            }
          </div>
          ${renderTeamList(orangePlayers, 1)}
        </div>
      </div>

      <div class="room-footer">
        ${
          inMatch
            ? `
              <button class="online-btn primary" id="btn-resume-match">Back to Match</button>
              ${isHost ? `<button class="online-btn secondary" id="btn-return-lobby">End to Lobby</button>` : ''}
            `
            : st.phase === 'post_match'
            ? `
              ${isHost ? `<button class="online-btn primary" id="btn-room-rematch">Rematch (5:00)</button>` : '<span class="wait-note">Waiting for Host to start rematch...</span>'}
              ${isHost ? `<button class="online-btn secondary" id="btn-return-lobby">Lobby</button>` : ''}
            `
            : isHost
            ? `<button class="online-btn primary" id="btn-start-match">Start ${st.format.toUpperCase()} Match (5:00)</button>`
            : `<span class="wait-note">Waiting for Host to start match...</span>`
        }
        <button class="online-btn danger" id="btn-leave-room">Leave to Free Play</button>
      </div>
    `;

    el.querySelector('#btn-copy-invite')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(inviteUrl).catch(() => {});
      this.copiedUntil = performance.now() + 2200;
      this.renderBody();
    });
    el.querySelectorAll<HTMLButtonElement>('[data-room-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => this.cb.onSetFormat(btn.dataset.roomFmt as MatchFormat));
    });
    el.querySelector('#btn-join-blue')?.addEventListener('click', () => this.cb.onSwitchTeam(0));
    el.querySelector('#btn-join-orange')?.addEventListener('click', () => this.cb.onSwitchTeam(1));
    el.querySelector('#btn-start-match')?.addEventListener('click', () => this.cb.onStartMatch());
    el.querySelector('#btn-room-rematch')?.addEventListener('click', () => this.cb.onRematch());
    el.querySelector('#btn-return-lobby')?.addEventListener('click', () => this.cb.onReturnLobby());
    el.querySelector('#btn-resume-match')?.addEventListener('click', () => this.cb.onClose());
    el.querySelector('#btn-leave-room')?.addEventListener('click', () => this.cb.onLeave());
  }

  private renderConnectView(el: Element): void {
    const fmtBtns = (['1v1', '2v2', '3v3'] as MatchFormat[])
      .map(
        (fmt) =>
          `<button class="seg-btn ${this.prefs.format === fmt ? 'active' : ''}" data-pick-fmt="${fmt}">${fmt.toUpperCase()}</button>`
      )
      .join('');

    el.innerHTML = `
      <div class="online-field-row">
        <label for="inp-player-name">Your Display Name</label>
        <input class="online-input" id="inp-player-name" type="text" maxlength="16" value="${this.prefs.name}" placeholder="Enter player name" />
      </div>

      <div class="seg-group" style="margin-bottom: 16px;">
        <button class="seg-btn ${this.activeTab === 'p2p' ? 'active' : ''}" id="tab-online-p2p">P2P Room (Zero Server)</button>
        <button class="seg-btn ${this.activeTab === 'server' ? 'active' : ''}" id="tab-online-server">Dedicated Server (Quick Match)</button>
      </div>

      ${
        this.activeTab === 'p2p'
          ? `
        <div class="online-card">
          <div class="online-card-title">Create Instant Private Room (WebRTC P2P)</div>
          <p class="online-card-sub">Works immediately on Azure Static Web Apps &amp; Vercel with zero backend. Host runs authoritative 120Hz RocketSim WASM; friends join with a 6-letter code or invite link.</p>
          <div class="seg-group" style="margin-bottom: 12px;">${fmtBtns}</div>
          <button class="online-btn primary full" id="btn-p2p-create">Create ${this.prefs.format.toUpperCase()} P2P Room</button>
        </div>

        <div class="online-card">
          <div class="online-card-title">Join Friend's Room</div>
          <div class="join-row">
            <input class="online-input code" id="inp-p2p-code" type="text" maxlength="8" value="${this.joinCodeInput}" placeholder="ROOM CODE (E.G. 7K4M9P)" />
            <button class="online-btn secondary" id="btn-p2p-join">Join Room</button>
          </div>
        </div>
      `
          : `
        <div class="online-card">
          <div class="online-card-title">Dedicated 120Hz Server URL</div>
          <p class="online-card-sub">Deploy <code>server/</code> to Azure Container Apps or Azure App Service for fair-ping authoritative 120Hz physics &amp; public Quick Match.</p>
          <input class="online-input" id="inp-ws-url" type="text" value="${this.prefs.wsUrl}" placeholder="wss://your-app.azurecontainerapps.io  or  ws://localhost:8787" />
        </div>

        <div class="online-card">
          <div class="online-card-title">Public Quick Match</div>
          <div class="qm-grid">
            <button class="online-btn primary" data-ws-qm="1v1">Queue 1v1</button>
            <button class="online-btn primary" data-ws-qm="2v2">Queue 2v2</button>
            <button class="online-btn primary" data-ws-qm="3v3">Queue 3v3</button>
          </div>
        </div>

        <div class="online-card">
          <div class="online-card-title">Custom Server Room</div>
          <div class="seg-group" style="margin-bottom: 10px;">${fmtBtns}</div>
          <div class="join-row" style="margin-bottom: 10px;">
            <button class="online-btn secondary" id="btn-ws-create">Create Room</button>
            <input class="online-input code" id="inp-ws-code" type="text" maxlength="8" value="${this.joinCodeInput}" placeholder="ROOM CODE" />
            <button class="online-btn secondary" id="btn-ws-join">Join</button>
          </div>
        </div>
      `
      }
    `;

    const nameInput = el.querySelector<HTMLInputElement>('#inp-player-name')!;
    const syncName = () => {
      const val = nameInput.value.trim().slice(0, 16);
      if (val) {
        this.prefs.name = val;
        saveOnlinePrefs(this.prefs);
      }
      return this.prefs.name;
    };
    nameInput.addEventListener('input', syncName);

    el.querySelector('#tab-online-p2p')!.addEventListener('click', () => {
      this.activeTab = 'p2p';
      this.renderBody();
    });
    el.querySelector('#tab-online-server')!.addEventListener('click', () => {
      this.activeTab = 'server';
      this.renderBody();
    });

    el.querySelectorAll<HTMLButtonElement>('[data-pick-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.prefs.format = btn.dataset.pickFmt as MatchFormat;
        saveOnlinePrefs(this.prefs);
        this.renderBody();
      });
    });

    if (this.activeTab === 'p2p') {
      const codeInput = el.querySelector<HTMLInputElement>('#inp-p2p-code')!;
      codeInput.addEventListener('input', () => {
        this.joinCodeInput = codeInput.value.toUpperCase();
      });
      el.querySelector('#btn-p2p-create')!.addEventListener('click', () => {
        this.cb.onCreateP2P(this.prefs.format, syncName());
      });
      el.querySelector('#btn-p2p-join')!.addEventListener('click', () => {
        this.cb.onJoinP2P(codeInput.value, syncName());
      });
    } else {
      const wsInput = el.querySelector<HTMLInputElement>('#inp-ws-url')!;
      const codeInput = el.querySelector<HTMLInputElement>('#inp-ws-code')!;
      const syncWs = () => {
        this.prefs.wsUrl = wsInput.value.trim();
        saveOnlinePrefs(this.prefs);
        return this.prefs.wsUrl;
      };
      wsInput.addEventListener('input', syncWs);
      codeInput.addEventListener('input', () => {
        this.joinCodeInput = codeInput.value.toUpperCase();
      });

      el.querySelectorAll<HTMLButtonElement>('[data-ws-qm]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.cb.onWsQuickMatch(syncWs(), btn.dataset.wsQm as MatchFormat, syncName());
        });
      });
      el.querySelector('#btn-ws-create')!.addEventListener('click', () => {
        this.cb.onWsCreateRoom(syncWs(), this.prefs.format, syncName());
      });
      el.querySelector('#btn-ws-join')!.addEventListener('click', () => {
        this.cb.onWsJoinRoom(syncWs(), codeInput.value, syncName());
      });
    }
  }
}
