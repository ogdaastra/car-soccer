import { CAR_BODIES, GAME_MODE_LIST, GameModeId } from '../physics/constants';
import { AzurePublicRoom, MatchFormat, QueueStatusPayload, RoomStatePayload } from '../net/protocol';
import { AzureConnectionPref, BackendCapabilities } from '../net/onlineManager';

export interface OnlineModalCallbacks {
  onCreateAzure: (format: MatchFormat, gameMode: GameModeId, name: string, connPref: AzureConnectionPref) => void;
  onJoinAzure: (roomCode: string, name: string, connPref: AzureConnectionPref) => void;
  onRefreshAzureRooms: () => Promise<{ available: boolean; rooms: AzurePublicRoom[] }>;
  onWsCreateRoom: (wsUrl: string, format: MatchFormat, gameMode: GameModeId, name: string) => void;
  onWsJoinRoom: (wsUrl: string, roomCode: string, name: string) => void;
  onWsQuickMatch: (wsUrl: string, format: MatchFormat, name: string) => void;
  onCancelQueue: () => void;
  onSwitchTeam: (team: 0 | 1) => void;
  onSetFormat: (format: MatchFormat) => void;
  onSetGameMode: (mode: GameModeId) => void;
  onSetFillBots?: (fill: boolean) => void;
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
  gameMode: GameModeId;
  connPref: AzureConnectionPref;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function modeLabel(mode: GameModeId | undefined): string {
  if (mode === 'heatseeker') return 'Heatseeker';
  if (mode === 'dropshot') return 'Dropshot';
  if (mode === 'snowday') return 'Snow Day';
  if (mode === 'hoops') return 'Hoops';
  return 'Soccar';
}

function loadOnlinePrefs(): OnlinePrefs {
  const defaultWs = (import.meta.env.VITE_WS_URL as string | undefined) ?? '';
  try {
    const raw = localStorage.getItem(ONLINE_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<OnlinePrefs>;
      return {
        name:
          typeof p.name === 'string' && p.name.trim()
            ? p.name.trim().slice(0, 16)
            : `Player${Math.floor(100 + Math.random() * 899)}`,
        wsUrl: typeof p.wsUrl === 'string' && p.wsUrl.trim() ? p.wsUrl.trim() : defaultWs,
        format: p.format === '2v2' || p.format === '3v3' || p.format === '4v4' ? p.format : '1v1',
        gameMode: p.gameMode === 'heatseeker' || p.gameMode === 'dropshot' || p.gameMode === 'snowday' || p.gameMode === 'hoops' ? p.gameMode : 'soccar',
        connPref: p.connPref === 'relay' ? 'relay' : 'auto',
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    name: `Player${Math.floor(100 + Math.random() * 899)}`,
    wsUrl: defaultWs,
    format: '1v1',
    gameMode: 'soccar',
    connPref: 'auto',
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

  private activeTab: 'azure' | 'server' = 'azure';
  private prefs: OnlinePrefs;
  private joinCodeInput = '';
  private roomState: RoomStatePayload | null = null;
  private queueStatus: QueueStatusPayload | null = null;
  private statusText = 'Host or join a room directly on this Azure site — zero third-party domains required.';
  private statusError = false;
  private copiedUntil = 0;

  // Same-origin Azure backend status & live room browser
  private azureSignalState: 'checking' | 'ready' | 'unavailable' = 'checking';
  private dedicatedSameOriginUrl: string | null = null;
  private liveRooms: AzurePublicRoom[] = [];
  private refreshingRooms = false;
  private roomPollTimer: number | null = null;

  constructor(root: HTMLElement, cb: OnlineModalCallbacks) {
    this.root = root;
    this.cb = cb;
    this.prefs = loadOnlinePrefs();
    this.renderShell();
  }

  get playerName(): string {
    return this.prefs.name;
  }

  /** Use the signed-in account name if the player still has the random default name */
  adoptAccountName(name: string): void {
    if (/^Player\d{3}$/.test(this.prefs.name) && name.trim()) {
      this.prefs.name = name.trim().slice(0, 16);
    }
  }

  get wsUrl(): string {
    return this.prefs.wsUrl;
  }

  get connPref(): AzureConnectionPref {
    return this.prefs.connPref;
  }

  applyBackendCapabilities(caps: BackendCapabilities): void {
    this.azureSignalState = caps.azureSignalAvailable ? 'ready' : 'unavailable';
    this.liveRooms = caps.rooms;
    if (caps.dedicatedWsUrl) {
      this.dedicatedSameOriginUrl = caps.dedicatedWsUrl;
      if (!this.prefs.wsUrl || this.prefs.wsUrl.includes('localhost')) {
        this.prefs.wsUrl = caps.dedicatedWsUrl;
        saveOnlinePrefs(this.prefs);
      }
      if (!caps.azureSignalAvailable) {
        this.activeTab = 'server';
      }
    }
    if (this.isOpen && !this.roomState && !this.queueStatus) {
      this.renderBody();
    }
  }

  setOpen(open: boolean): void {
    this.isOpen = open;
    this.root.querySelector('#online-backdrop')?.classList.toggle('open', open);
    if (open) {
      this.renderBody();
      if (!this.roomState && !this.queueStatus && this.activeTab === 'azure') {
        void this.refreshLiveRooms();
        this.startRoomBrowserPoll();
      }
    } else {
      this.stopRoomBrowserPoll();
    }
  }

  private startRoomBrowserPoll(): void {
    this.stopRoomBrowserPoll();
    this.roomPollTimer = window.setInterval(() => {
      if (this.isOpen && !this.roomState && !this.queueStatus && this.activeTab === 'azure') {
        void this.refreshLiveRooms(true);
      }
    }, 6000);
  }

  private stopRoomBrowserPoll(): void {
    if (this.roomPollTimer !== null) {
      clearInterval(this.roomPollTimer);
      this.roomPollTimer = null;
    }
  }

  async refreshLiveRooms(silent = false): Promise<void> {
    if (this.refreshingRooms) return;
    this.refreshingRooms = true;
    if (!silent && this.isOpen && !this.roomState && !this.queueStatus) {
      this.updateLiveRoomsRegion();
    }
    try {
      const res = await this.cb.onRefreshAzureRooms();
      this.azureSignalState = res.available ? 'ready' : 'unavailable';
      this.liveRooms = res.rooms;
    } finally {
      this.refreshingRooms = false;
      if (this.isOpen && !this.roomState && !this.queueStatus && this.activeTab === 'azure') {
        this.updateLiveRoomsRegion();
        this.updateAzureBadge();
      }
    }
  }

  setRoomState(state: RoomStatePayload | null): void {
    const prevPhase = this.roomState?.phase;
    this.roomState = state;
    if (state) {
      this.stopRoomBrowserPoll();
    } else if (this.isOpen && !this.queueStatus) {
      void this.refreshLiveRooms();
      this.startRoomBrowserPoll();
    }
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
      this.activeTab = 'azure';
    }
    if (this.isOpen) this.renderBody();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="online-backdrop" id="online-backdrop">
        <div class="online-modal" role="dialog" aria-label="Online Multiplayer">
          <header class="online-head">
            <div>
              <div class="lab-kicker">AZURE-HOSTED 120HZ ONLINE · SOCCAR · HEATSEEKER · DROPSHOT</div>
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
    const maxPerTeam = st.format === '4v4' ? 4 : st.format === '3v3' ? 3 : st.format === '2v2' ? 2 : 1;
    const myPlayer = st.players.find((p) => p.id === st.yourId);
    const inviteUrl = this.buildInviteLink(st);
    const copied = performance.now() < this.copiedUntil;
    const curMode: GameModeId = st.gameMode ?? 'soccar';

    const transportLabel =
      st.transport === 'azure_rtc'
        ? 'AZURE ONLINE · DIRECT WEBRTC'
        : st.transport === 'azure_relay'
        ? 'AZURE ONLINE · FIREWALL-SAFE HTTPS RELAY'
        : st.transport === 'ws'
        ? 'DEDICATED 120HZ SERVER ROOM'
        : 'WEBRTC P2P ROOM CODE';

    const renderTeamList = (list: typeof bluePlayers, team: 0 | 1) => {
      const rows = list
        .map((p) => {
          const bodyName = CAR_BODIES[p.bodyIndex]?.name ?? 'Octane';
          const youTag = p.id === st.yourId ? '<span class="pill-tag you">YOU</span>' : '';
          const hostTag = p.isHost ? '<span class="pill-tag host">HOST</span>' : '';
          const pingTag = p.pingMs > 0 ? `<span class="ping-meta">${p.pingMs}ms</span>` : '';
          return `
            <div class="roster-row">
              <div class="roster-name">${escapeHtml(p.name)} ${youTag} ${hostTag}</div>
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

    const formatBtns = (['1v1', '2v2', '3v3', '4v4'] as MatchFormat[])
      .map(
        (fmt) =>
          `<button class="seg-btn ${st.format === fmt ? 'active' : ''}" data-room-fmt="${fmt}" ${
            !isHost || st.phase !== 'lobby' ? 'disabled' : ''
          }>${fmt.toUpperCase()}</button>`
      )
      .join('');

    const modeBtns = GAME_MODE_LIST.map(
      (m) =>
        `<button class="seg-btn ${curMode === m.id ? 'active' : ''}" data-room-mode="${m.id}" ${
          !isHost || st.phase !== 'lobby' ? 'disabled' : ''
        }>${m.name}</button>`
    ).join('');

    const inMatch =
      st.phase === 'countdown' ||
      st.phase === 'playing' ||
      st.phase === 'goal_scored' ||
      st.phase === 'goal_replay';
    const winCond = curMode === 'heatseeker' ? 'First to 7' : '5:00';

    el.innerHTML = `
      <div class="room-banner">
        <div>
          <div class="room-code-kicker">${transportLabel}</div>
          <div class="room-code-value" id="room-code-val">${st.roomCode}</div>
        </div>
        <div class="room-share-actions">
          <button class="online-btn secondary" id="btn-copy-invite">${copied ? 'Copied Invite Link!' : 'Copy Invite Link'}</button>
        </div>
      </div>

      <div class="room-format-row">
        <span>Game Mode</span>
        <div class="seg-group" style="width: 290px;">${modeBtns}</div>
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
              ${isHost ? `<button class="online-btn primary" id="btn-room-rematch">Rematch (${winCond})</button>` : '<span class="wait-note">Waiting for Host to start rematch...</span>'}
              ${isHost ? `<button class="online-btn secondary" id="btn-return-lobby">Lobby</button>` : ''}
            `
            : isHost
            ? `${st.transport !== 'ws' ? `<label class="fill-bots-row"><input type="checkbox" id="chk-fill-bots" ${st.fillWithBots ? 'checked' : ''}/> Fill empty spots with bots (they hand over when people join)</label>` : ''}
               <button class="online-btn primary" id="btn-start-match">Start ${modeLabel(curMode)} ${st.format.toUpperCase()} (${winCond})</button>`
            : `<span class="wait-note">Waiting for Host to start ${modeLabel(curMode)} match...</span>`
        }
        <button class="online-btn danger" id="btn-leave-room">Leave to Free Play</button>
      </div>
    `;

    el.querySelector('#btn-copy-invite')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(inviteUrl).catch(() => {});
      this.copiedUntil = performance.now() + 2200;
      this.renderBody();
    });
    el.querySelectorAll<HTMLButtonElement>('[data-room-mode]').forEach((btn) => {
      btn.addEventListener('click', () => this.cb.onSetGameMode(btn.dataset.roomMode as GameModeId));
    });
    el.querySelectorAll<HTMLButtonElement>('[data-room-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => this.cb.onSetFormat(btn.dataset.roomFmt as MatchFormat));
    });
    el.querySelector('#btn-join-blue')?.addEventListener('click', () => this.cb.onSwitchTeam(0));
    el.querySelector('#btn-join-orange')?.addEventListener('click', () => this.cb.onSwitchTeam(1));
    el.querySelector('#btn-start-match')?.addEventListener('click', () => this.cb.onStartMatch());
    el.querySelector<HTMLInputElement>('#chk-fill-bots')?.addEventListener('change', (e) => this.cb.onSetFillBots?.((e.target as HTMLInputElement).checked));
    el.querySelector('#btn-room-rematch')?.addEventListener('click', () => this.cb.onRematch());
    el.querySelector('#btn-return-lobby')?.addEventListener('click', () => this.cb.onReturnLobby());
    el.querySelector('#btn-resume-match')?.addEventListener('click', () => this.cb.onClose());
    el.querySelector('#btn-leave-room')?.addEventListener('click', () => this.cb.onLeave());
  }

  private renderAzureBadgeHtml(): string {
    if (this.azureSignalState === 'ready') {
      return `<span class="azure-badge ready">AZURE SAME-ORIGIN READY · ZERO EXTERNAL SITES</span>`;
    }
    if (this.azureSignalState === 'checking') {
      return `<span class="azure-badge checking">Checking Azure /api/signal...</span>`;
    }
    return `<span class="azure-badge fallback">Local / Non-Azure Host (Fallback Mode)</span>`;
  }

  private updateAzureBadge(): void {
    const slot = this.root.querySelector('#azure-badge-slot');
    if (slot) slot.innerHTML = this.renderAzureBadgeHtml();
  }

  private renderLiveRoomsHtml(): string {
    if (this.refreshingRooms && this.liveRooms.length === 0) {
      return `<div class="live-rooms-empty">Scanning rooms on this Azure site...</div>`;
    }
    if (this.azureSignalState === 'unavailable') {
      return `<div class="live-rooms-empty">Live room list appears automatically when hosted on Azure Static Web Apps (<code>/api/signal</code>).</div>`;
    }
    if (this.liveRooms.length === 0) {
      return `<div class="live-rooms-empty">No open rooms right now — create one above and colleagues on this Azure site will see it here immediately.</div>`;
    }

    return this.liveRooms
      .map((r) => {
        const isFull = r.playerCount >= r.maxPlayers;
        const statusTag =
          r.phase === 'lobby'
            ? `<span class="pill-tag you">LOBBY</span>`
            : `<span class="pill-tag host">IN MATCH</span>`;
        const mTag = modeLabel(r.gameMode).toUpperCase();
        return `
          <div class="live-room-row">
            <div class="live-room-info">
              <div class="live-room-top">
                <strong>${escapeHtml(r.hostName)}</strong>
                <span class="live-room-code">${r.roomCode}</span>
                ${statusTag}
              </div>
              <div class="live-room-meta">${mTag} · ${r.format.toUpperCase()} · ${r.playerCount}/${r.maxPlayers} players</div>
            </div>
            <button class="online-btn secondary mini-join" data-join-room="${r.roomCode}" ${isFull ? 'disabled' : ''}>
              ${isFull ? 'Full' : 'Join'}
            </button>
          </div>
        `;
      })
      .join('');
  }

  private updateLiveRoomsRegion(): void {
    const container = this.root.querySelector('#live-rooms-list');
    if (!container) return;
    container.innerHTML = this.renderLiveRoomsHtml();
    this.bindLiveRoomJoinButtons(container);
  }

  private bindLiveRoomJoinButtons(container: Element): void {
    const nameInput = this.root.querySelector<HTMLInputElement>('#inp-player-name');
    container.querySelectorAll<HTMLButtonElement>('[data-join-room]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.joinRoom || '';
        const name = nameInput?.value.trim().slice(0, 16) || this.prefs.name;
        this.prefs.name = name;
        saveOnlinePrefs(this.prefs);
        this.cb.onJoinAzure(code, name, this.prefs.connPref);
      });
    });
  }

  private renderConnectView(el: Element): void {
    const fmtBtns = (['1v1', '2v2', '3v3', '4v4'] as MatchFormat[])
      .map(
        (fmt) =>
          `<button class="seg-btn ${this.prefs.format === fmt ? 'active' : ''}" data-pick-fmt="${fmt}">${fmt.toUpperCase()}</button>`
      )
      .join('');

    const modeBtns = GAME_MODE_LIST.map(
      (m) =>
        `<button class="seg-btn ${this.prefs.gameMode === m.id ? 'active' : ''}" data-pick-mode="${m.id}">${m.name}</button>`
    ).join('');

    el.innerHTML = `
      <div class="online-field-row">
        <label for="inp-player-name">Your Display Name</label>
        <input class="online-input" id="inp-player-name" type="text" maxlength="16" value="${escapeHtml(this.prefs.name)}" placeholder="Enter player name" />
      </div>

      <div class="seg-group" style="margin-bottom: 14px;">
        <button class="seg-btn ${this.activeTab === 'azure' ? 'active' : ''}" id="tab-online-p2p">Azure Online (Built-In)</button>
        <button class="seg-btn ${this.activeTab === 'server' ? 'active' : ''}" id="tab-online-server">Dedicated 120Hz Server</button>
      </div>

      ${
        this.activeTab === 'azure'
          ? `
        <div class="azure-badge-row" id="azure-badge-slot">${this.renderAzureBadgeHtml()}</div>

        <div class="online-card">
          <div class="online-card-title">Host Room on This Azure Site</div>
          <p class="online-card-sub">100% hosted on your Azure domain via <code>/api/signal</code> (no blocked third-party domains). Uses direct LAN/WebRTC when allowed, or automatically falls back to pure HTTPS port 443 through strict corporate firewalls.</p>
          <div class="seg-group" style="margin-bottom: 8px;">${modeBtns}</div>
          <div class="seg-group" style="margin-bottom: 10px;">${fmtBtns}</div>
          <div class="conn-pref-row">
            <span>Network Mode</span>
            <div class="seg-group" style="flex: 1;">
              <button class="seg-btn ${this.prefs.connPref === 'auto' ? 'active' : ''}" data-conn-pref="auto">Auto (WebRTC &rarr; HTTPS)</button>
              <button class="seg-btn ${this.prefs.connPref === 'relay' ? 'active' : ''}" data-conn-pref="relay">Firewall-Safe HTTPS Only</button>
            </div>
          </div>
          <button class="online-btn primary full" id="btn-p2p-create">Create ${modeLabel(this.prefs.gameMode)} ${this.prefs.format.toUpperCase()} Azure Room</button>
        </div>

        <div class="online-card">
          <div class="online-card-head">
            <div class="online-card-title" style="margin-bottom: 0;">Live Rooms on This Azure Site</div>
            <button class="mini-btn" id="btn-refresh-rooms">Refresh</button>
          </div>
          <div class="live-rooms-list" id="live-rooms-list">${this.renderLiveRoomsHtml()}</div>
        </div>

        <div class="online-card">
          <div class="online-card-title">Join by Room Code</div>
          <div class="join-row">
            <input class="online-input code" id="inp-p2p-code" type="text" maxlength="8" value="${escapeHtml(this.joinCodeInput)}" placeholder="ROOM CODE (E.G. 7K4M9P)" />
            <button class="online-btn secondary" id="btn-p2p-join">Join Room</button>
          </div>
        </div>
      `
          : `
        ${
          this.dedicatedSameOriginUrl
            ? `<div class="azure-badge-row"><span class="azure-badge ready">SAME-ORIGIN 120HZ AZURE SERVER DETECTED</span></div>`
            : ''
        }
        <div class="online-card">
          <div class="online-card-title">Azure Dedicated 120Hz Server URL</div>
          <p class="online-card-sub">Optional upgrade: deploy this repo with <code>server/Dockerfile</code> to <strong>Azure Container Apps</strong> or <strong>Azure App Service</strong> to host both the game &amp; 120Hz WebSockets on one <code>*.azurecontainerapps.io</code> / <code>*.azurewebsites.net</code> URL.</p>
          <input class="online-input" id="inp-ws-url" type="text" value="${escapeHtml(this.prefs.wsUrl)}" placeholder="wss://your-app.azurecontainerapps.io/ws" />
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
          <div class="seg-group" style="margin-bottom: 8px;">${modeBtns}</div>
          <div class="seg-group" style="margin-bottom: 10px;">${fmtBtns}</div>
          <div class="join-row" style="margin-bottom: 10px;">
            <button class="online-btn secondary" id="btn-ws-create">Create Room</button>
            <input class="online-input code" id="inp-ws-code" type="text" maxlength="8" value="${escapeHtml(this.joinCodeInput)}" placeholder="ROOM CODE" />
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
      this.activeTab = 'azure';
      this.renderBody();
      void this.refreshLiveRooms(true);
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

    el.querySelectorAll<HTMLButtonElement>('[data-pick-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.prefs.gameMode = btn.dataset.pickMode as GameModeId;
        saveOnlinePrefs(this.prefs);
        this.renderBody();
      });
    });

    if (this.activeTab === 'azure') {
      el.querySelectorAll<HTMLButtonElement>('[data-conn-pref]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.prefs.connPref = btn.dataset.connPref === 'relay' ? 'relay' : 'auto';
          saveOnlinePrefs(this.prefs);
          this.renderBody();
        });
      });

      const codeInput = el.querySelector<HTMLInputElement>('#inp-p2p-code')!;
      codeInput.addEventListener('input', () => {
        this.joinCodeInput = codeInput.value.toUpperCase();
      });
      el.querySelector('#btn-p2p-create')!.addEventListener('click', () => {
        this.cb.onCreateAzure(this.prefs.format, this.prefs.gameMode, syncName(), this.prefs.connPref);
      });
      el.querySelector('#btn-p2p-join')!.addEventListener('click', () => {
        this.cb.onJoinAzure(codeInput.value, syncName(), this.prefs.connPref);
      });
      el.querySelector('#btn-refresh-rooms')?.addEventListener('click', () => {
        void this.refreshLiveRooms();
      });
      const listEl = el.querySelector('#live-rooms-list');
      if (listEl) this.bindLiveRoomJoinButtons(listEl);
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
        this.cb.onWsCreateRoom(syncWs(), this.prefs.format, this.prefs.gameMode, syncName());
      });
      el.querySelector('#btn-ws-join')!.addEventListener('click', () => {
        this.cb.onWsJoinRoom(syncWs(), codeInput.value, syncName());
      });
    }
  }
}
