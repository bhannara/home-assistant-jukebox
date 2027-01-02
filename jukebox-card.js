/*
 * Jukebox Card for Home Assistant
 * Original project: https://github.com/lukx/home-assistant-jukebox
 *
 * Configuration:
 * - entities: media player entity IDs or { entity, name } objects.
 *   name is an optional speaker alias.
 * - links: list of { url, name } objects for configured media.
 *   name is optional.
 * - source_layout: tabs (default) or list.
 *   List mode displays links first, followed by media if configured.
 * - links_tab_name: Links (default).
 * - media_tab_name: Media (default).
 * - media_folder: Home Assistant media source folder ID.
 *   Tabs mode defaults to media-source://media_source/local.
 *   List mode displays links only if omitted.
 *   Example: media-source://media_source/local/music
 * - columns: positive integer for fixed grid columns in tabs mode.
 *   Omit to use the wrapping layout.
 * - allow_reorder: enable the list order editor (default: false).
 *   Use the sort button to enter/exit edit mode. Drag handles or use
 *   arrow keys on focused items; links and each folder are ordered separately.
 *   Order is saved in this browser, not in the HA configuration. New items
 *   follow saved items; removed items are discarded on a successful refresh.
 *   The reset button is visible only in edit mode and restores the default
 *   order of the visible list (YAML link order or folders first, then names).
 *   In list mode, it resets links and the current media folder only.
 * - reorder_id: optional unique ID for independent order preferences.
 *   Defaults to the configured speaker IDs. Cards with the same speakers
 *   share the saved link order unless each card has a distinct reorder_id.
 *   Set different IDs for cards with different link lists; reusing an ID
 *   is intended only for cards that share the same ordering preferences.
 * - show_media_title: show the current media title (default: false).
 * - media_content_type: default media type for links (audio/mp4).
 *   Can be overridden per link using media_content_type or type.
 *
 * Media browsing:
 * - Supports subfolders and automatic refresh on tab entry.
 * - On players with queue support (e.g. Music Assistant), use the
 *   selection button to choose multiple tracks or all tracks in the
 *   current folder. Links and subfolders are not included.
 *   The checkbox on the selection row toggles all tracks; click the
 *   remaining playback area or centered play icon to start playback.
 *   On players with repeat support, select 3× or 5× for that many complete
 *   plays of the selection, or the repeat icon for indefinite looping.
 *   Select one option at a time; deselect it for one play. Finite repeats
 *   enqueue consecutive copies of the selection with player repeat off
 *   (up to 1000 submitted tracks); the player must support duplicate
 *   queue items. Turn off player Autoplay to end playback after the queue.
 *   Player repeat is applied after queue submission; a reset is requested
 *   on ordinary playback, finite or non-repeating selection, or Stop.
 *   Repeated tracks show 3×, 5× or the repeat icon beside their play icon.
 *   Indicators show the chosen or inferred count, not remaining plays, and
 *   are cleared on Stop, new playback or detected completion.
 *   With Music Assistant versions exposing queue items via get_queue,
 *   indicators are also inferred from the active queue on dashboard load,
 *   speaker/tab changes and periodic refresh. No additional HA entities,
 *   configuration or Music Assistant credentials are required.
 *   Repeat all shows the repeat icon; repeat off shows 3× or 5× only when
 *   each distinct track in the complete queue occurs exactly 3 or 5 times.
 *   Matching uses local media IDs or resolved HA media URLs (including
 *   Music Assistant builtin track and sound_effect URIs), not filenames.
 *   For repeat indicators, builtin URLs with an authSig field (which may
 *   be redacted) via an unlisted local network address may match the full
 *   path under media_folder. Conflicting unlisted addresses for the same
 *   path prevent queue-based repeat inference.
 *   Reconstruction is best-effort (up to 1000 queue items); edited queues,
 *   removed played items or inaccessible metadata may prevent restoration.
 *   Queue summaries are checked before fetching the complete item list.
 *   Inferred indicators expire if verification becomes unavailable; exact
 *   local selections remain supported without queue access.
 *   Repeat setting failures do not block playback and are reported when
 *   unconfirmed.
 *   Tracks are queued in visible order (replace first, then add); player
 *   shuffle settings still apply. No separate Music Assistant library
 *   is needed for supported Home Assistant media-source playback.
 *   Wait until queue submission finishes before closing the dashboard.
 *   Stop cancels further submissions and stops the selected speaker.
 *   Queue errors are retained per speaker across tab and folder changes.
 *   Selection is temporary and separate from the order editor.
 * - List mode refreshes configured media every 60 seconds while the
 *   card is mounted and the document is visible.
 *
 * Theme customization (playback highlighting):
 * - --jukebox-active-color
 * - --jukebox-active-text-color
 */

class JukeboxCard extends HTMLElement {
  constructor() {
    super();
    this._hass = null;
    this._config = null;
    this._selectedSpeaker = null;
    this._entityConfigs = [];
    this._stationSelections = new Map();
    this._musicFolders = new Map();
    this._linkIndex = new Map();
    this._linkNames = new Map();
    this._linkIdentities = new Map();
    this._musicButtons = [];
    this._mediaSelecting = false;
    this._selectedMedia = new Set();
    this._mediaRepeatCount = 1;
    this._repeatRequests = new Map();
    this._repeatTargets = new Map();
    this._repeatQueueReads = new Map();
    this._repeatQueueTimer = null;
    this._repeatQueueFocus = null;
    this._playbackIntents = new Map();
    this._mediaQueueJob = null;
    this._mediaQueueErrors = new Map();
    this._mediaSelectionView = null;
    this._mediaSelectButton = null;
    this._mediaSelectBar = null;
    this._mediaSelectAllButton = null;
    this._mediaPlaySelectedButton = null;
    this._mediaRepeatButtons = [];
    this._mediaQueueStatus = null;
    this._orderEditing = false;
    this._orderButton = null;
    this._orderResetButton = null;
    this._orderDefaults = new WeakMap();
    this._orderDrag = null;
    this._orderFallback = new Map();
    this._musicRequest = 0;
    this._musicLoading = false;
    this._musicSignature = null;
    this._listRefreshTimer = null;
    this._combinedMaxHeight = 300;
    this._listHeightFrame = null;
    this._listHeightObserver = null;
    this._listHeightListeners = [];
    this._listHeightAncestors = [];
    this._listHeightClips = new Set();
    this._onListHeightChange = () => this._scheduleListHeight();
    this._mode = 'radio';
    this._musicPath = [];
    this._built = false;
  }

  connectedCallback() {
    this._syncListRefresh();
    this._syncListHeight();
    this._syncRepeatQueuePolling();
    if (this._built && this._config?.source_layout === 'list' &&
        this._musicList && !this._musicLoading) {
      this._loadMusic(true);
    }
  }

  disconnectedCallback() {
    this._setMediaSelecting(false);
    this._setOrderEditing(false, false);
    this._stopListRefresh();
    this._stopListHeight();
    this._stopRepeatQueuePolling();
    this._repeatQueueReads.clear();
  }

  _stopListRefresh() {
    if (this._listRefreshTimer !== null) {
      clearInterval(this._listRefreshTimer);
      this._listRefreshTimer = null;
    }
  }

  _syncListRefresh() {
    this._stopListRefresh();
    if (!this.isConnected || this._config?.source_layout !== 'list' || !this._config.media_folder) return;
    this._listRefreshTimer = setInterval(() => {
      if (this.isConnected && document.visibilityState !== 'hidden' &&
          this._built && this._musicList && !this._musicLoading) {
        this._loadMusic(true);
      }
    }, 60000);
  }

  _stopListHeight() {
    if (this._listHeightFrame !== null) {
      window.cancelAnimationFrame(this._listHeightFrame);
      this._listHeightFrame = null;
    }
    this._listHeightObserver?.disconnect();
    this._listHeightObserver = null;
    for (const [target, type] of this._listHeightListeners) {
      target.removeEventListener(type, this._onListHeightChange);
    }
    this._listHeightListeners = [];
    this._listHeightAncestors = [];
    this._listHeightClips = new Set();
  }

  _syncListHeight() {
    this._stopListHeight();
    if (!this.isConnected || this._config?.source_layout !== 'list' ||
        !this._musicScroll || !window.requestAnimationFrame) return;

    const listen = (target, type) => {
      if (target?.addEventListener) {
        target.addEventListener(type, this._onListHeightChange, { passive: true });
        this._listHeightListeners.push([target, type]);
      }
    };
    listen(window, 'resize');
    listen(window, 'scroll');
    listen(window.visualViewport, 'resize');
    listen(window.visualViewport, 'scroll');

    // Home Assistant dashboards may scroll inside a shadow DOM container
    // instead of the document. Listen directly to enclosing scroll areas.
    const seen = new Set();
    let ancestor = this.parentElement || this.getRootNode?.()?.host;
    while (ancestor && !seen.has(ancestor)) {
      seen.add(ancestor);
      const style = window.getComputedStyle?.(ancestor);
      if (style && /^(auto|scroll|overlay)$/.test(style.overflowY)) {
        this._listHeightAncestors.push(ancestor);
        listen(ancestor, 'scroll');
      }
      ancestor = ancestor.parentElement || ancestor.getRootNode?.()?.host;
    }

    if (typeof ResizeObserver === 'function') {
      this._listHeightObserver = new ResizeObserver(this._onListHeightChange);
      this._listHeightObserver.observe(this);
      for (const el of this._listHeightAncestors) this._listHeightObserver.observe(el);
    }
    this._scheduleListHeight();
  }

  _scheduleListHeight() {
    if (!this.isConnected || this._config?.source_layout !== 'list' ||
        !this._musicScroll || !window.requestAnimationFrame ||
        this._listHeightFrame !== null) return;
    this._listHeightFrame = window.requestAnimationFrame(() => {
      this._listHeightFrame = null;
      this._measureListHeight();
    });
  }

  _measureListHeight() {
    const scroll = this._musicScroll;
    if (!this.isConnected || this._config?.source_layout !== 'list' ||
        !scroll?.getBoundingClientRect) return;
    const rect = scroll.getBoundingClientRect();
    if (!Number.isFinite(rect.top) || rect.width <= 0) return;

    const viewport = window.visualViewport;
    const viewportHeight = Number(viewport?.height || window.innerHeight);
    const viewportTop = Number(viewport?.offsetTop || 0);
    if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return;
    let visibleTop = viewportTop;
    let visibleBottom = viewportTop + viewportHeight;

    for (const el of this._listHeightAncestors) {
      // The document scroll root is already handled by the viewport.
      // Do not infer an auto-sized wrapper's height from its card; doing
      // so would create a shrinking feedback loop.
      if (el === document.documentElement || el === document.body) continue;
      if (el.scrollHeight > el.clientHeight + 1) this._listHeightClips.add(el);
      if (!this._listHeightClips.has(el)) continue;
      const bounds = el.getBoundingClientRect();
      if (el.clientHeight > 0 && Number.isFinite(bounds.top)) {
        const top = bounds.top + (el.clientTop || 0);
        visibleTop = Math.max(visibleTop, top);
        visibleBottom = Math.min(visibleBottom, top + el.clientHeight);
      }
    }

    // Keep the previous limit while entirely offscreen. Near the bottom,
    // allow at least two rows so the list remains usable.
    if (visibleBottom <= visibleTop || rect.top >= visibleBottom || rect.bottom <= visibleTop) return;
    const usableHeight = Math.max(1, Math.floor(visibleBottom - visibleTop - 16));
    const minimum = Math.min(88, usableHeight);
    const remaining = Math.floor(visibleBottom - Math.max(rect.top, visibleTop) - 16);
    const maximum = Math.max(minimum, Math.min(usableHeight, remaining));

    if (maximum !== this._combinedMaxHeight) {
      this._combinedMaxHeight = maximum;
      scroll.style.setProperty('--jukebox-combined-max-height', maximum + 'px');
    }
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.entities) || config.entities.length === 0) {
      throw new Error('You need to define your media player entities');
    }
    if (!Array.isArray(config.links)) {
      throw new Error('You need to define links');
    }

    const sourceLayout = config.source_layout ?? 'tabs';
    if (sourceLayout !== 'tabs' && sourceLayout !== 'list') {
      throw new Error('source_layout must be tabs or list');
    }
    const showMediaTitle = config.show_media_title === true;
    const tabName = (name, fallback) =>
      typeof name === 'string' && name.trim() ? name.trim() : fallback;
    const mediaFolder = config.media_folder ??
      (sourceLayout === 'list' ? null : 'media-source://media_source/local');
    if (mediaFolder !== null && (typeof mediaFolder !== 'string' ||
        !mediaFolder.trim().startsWith('media-source://media_source/'))) {
      throw new Error('media_folder must be a local media source ID, e.g. media-source://media_source/local/kids');
    }

    const entityConfigs = config.entities.map((entry) => {
      if (typeof entry === 'string' && entry.trim()) {
        return { entity: entry.trim(), name: null };
      }
      if (entry && typeof entry === 'object' && typeof entry.entity === 'string' && entry.entity.trim()) {
        return {
          entity: entry.entity.trim(),
          name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : null,
        };
      }
      throw new Error('Each entity must be an entity ID string or an object with `entity` and optional `name`');
    });

    this._setMediaSelecting(false);
    if (this._mediaQueueJob) this._mediaQueueJob.cancelled = true;
    this._playbackIntents.clear();
    this._stopRepeatQueuePolling();
    this._repeatQueueReads.clear();
    for (const entityId of this._repeatTargets.keys()) this._clearRepeatTargets(entityId);
    this._mediaQueueErrors.clear();
    this._mediaSelectionView = null;
    this._mediaSelectButton = null;
    this._mediaSelectBar = null;
    this._mediaSelectAllButton = null;
    this._mediaPlaySelectedButton = null;
    this._mediaRepeatButtons = [];
    this._mediaQueueStatus = null;
    this._setOrderEditing(false, false);
    this._orderButton = null;
    this._orderResetButton = null;
    this._stationList = null;
    this._stopListHeight();
    this._combinedMaxHeight = 300;
    this._config = {
      ...config,
      show_media_title: showMediaTitle,
      allow_reorder: config.allow_reorder === true,
      source_layout: sourceLayout,
      media_folder: mediaFolder === null ? null : mediaFolder.trim(),
      links_tab_name: tabName(config.links_tab_name, 'Links'),
      media_tab_name: tabName(config.media_tab_name, 'Media'),
    };
    this._musicRequest += 1;
    this._musicLoading = false;
    this._musicSignature = null;
    this._musicList = null;
    this._musicStatus = null;
    this._musicScroll = null;
    this._sourceTabs = null;
    this._radioPanel = null;
    this._musicFolders.clear();
    this._musicButtons = [];
    this._mode = 'radio';
    this._musicPath = this._config.media_folder
      ? [{ id: this._config.media_folder, title: '' }] : [];
    this._entityConfigs = entityConfigs;
    this._rebuildLinkIndex();
    for (const entityId of this._stationSelections.keys()) {
      if (!entityConfigs.some((entry) => entry.entity === entityId)) {
        this._stationSelections.delete(entityId);
      }
    }

    if (this._built) {
      this._built = false;
      this._selectedSpeaker = null;
      this.replaceChildren();
      if (this._hass) this._build();
    }
    this._syncListRefresh();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    if (!this._built) this._build();
    this._update();
  }

  get hass() {
    return this._hass;
  }

  getCardSize() {
    if (this._config?.source_layout === 'list') {
      const linkCount = this._config.links.filter((link) => link?.url).length;
      const mediaCount = this._config.media_folder ? (this._musicList?.children.length || 1) : 0;
      const listHeight = Math.min((linkCount + mediaCount) * 44, this._combinedMaxHeight);
      return Math.max(3, 2 + Math.ceil(listHeight / 50));
    }
    const columns = Number.isInteger(Number(this._config?.columns)) && Number(this._config.columns) > 0
      ? Number(this._config.columns)
      : 3;
    const rows = Math.max(1, Math.ceil((this._config?.links?.length || 0) / columns));
    return Math.max(3, 3 + rows);
  }

  _build() {
    if (!this._hass || !this._config) return;

    const validEntities = this._entityConfigs.filter((entry) => this._hass.states[entry.entity]);

    const style = document.createElement('style');
    style.textContent = this._styles();
    this.appendChild(style);

    const card = document.createElement('ha-card');
    card.className = 'jukebox-card';

    if (validEntities.length === 0) {
      const error = document.createElement('div');
      error.className = 'jukebox-error';
      error.textContent = 'Jukebox: configured media_player entities were not found.';
      card.appendChild(error);
      this.appendChild(card);
      this._built = true;
      return;
    }

    const firstPlaying = validEntities.find(
      (entry) => this._hass.states[entry.entity]?.state === 'playing'
    );
    this._selectedSpeaker = (firstPlaying || validEntities[0]).entity;

    const content = document.createElement('div');
    content.className = 'jukebox-content';
    const combined = this._config.source_layout === 'list';
    const speakers = this._buildSpeakerTabs(validEntities);
    content.appendChild(combined && (this._config.allow_reorder || this._config.media_folder)
      ? this._buildActionBar(speakers, true) : speakers);
    if (!combined) {
      content.appendChild(this._buildActionBar(this._buildSourceTabs()));
    }
    content.appendChild(this._buildMediaPlayerSection());

    if (!combined) {
      this._radioPanel = document.createElement('div');
      this._radioPanel.className = 'jukebox-radio-panel';
      this._radioPanel.appendChild(this._buildStationList());
      content.appendChild(this._radioPanel);
    }
    this._musicPanel = this._buildMusicPanel(combined);
    this._musicPanel.hidden = !combined;
    content.appendChild(this._musicPanel);

    card.appendChild(content);
    this.appendChild(card);
    this._built = true;
    if (combined) {
      this._syncListHeight();
      if (this._config.media_folder) this._loadMusic();
    }
  }

  _buildSpeakerTabs(entities) {
    const tabs = document.createElement('div');
    tabs.className = 'jukebox-speaker-tabs';
    tabs.setAttribute('role', 'tablist');

    entities.forEach((entry) => {
      const entityId = entry.entity;
      const state = this._hass.states[entityId];
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jukebox-speaker-tab';
      button.dataset.entityId = entityId;
      button.setAttribute('role', 'tab');
      button.textContent = entry.name || state?.attributes?.friendly_name || entityId;
      button.addEventListener('click', () => {
        if (this._selectedSpeaker !== entityId) this._setMediaSelecting(false);
        this._selectedSpeaker = entityId;
        this._update();
      });
      tabs.appendChild(button);
    });

    this._tabs = tabs;
    return tabs;
  }

  _buildVolumeControls() {
    const mediaRow = document.createElement('div');
    mediaRow.className = 'jukebox-media-row';

    const volume = document.createElement('div');
    volume.className = 'jukebox-volume';

    const muteButton = document.createElement('ha-icon-button');
    muteButton.className = 'jukebox-mute';
    muteButton.label = 'Mute or unmute';
    const muteIcon = document.createElement('ha-icon');
    muteIcon.setAttribute('icon', 'mdi:volume-high');
    muteButton.appendChild(muteIcon);
    muteButton.addEventListener('click', () => this._toggleMute());

    const volumeIndicator = document.createElement('ha-icon-button');
    volumeIndicator.className = 'jukebox-volume-indicator';
    volumeIndicator.label = 'Volume';
    volumeIndicator.setAttribute('aria-disabled', 'true');
    volumeIndicator.tabIndex = -1;
    const volumeIndicatorIcon = document.createElement('ha-icon');
    volumeIndicatorIcon.setAttribute('icon', 'mdi:volume-high');
    volumeIndicator.appendChild(volumeIndicatorIcon);

    const sliderContainer = document.createElement('div');
    sliderContainer.className = 'jukebox-volume-slider-container';

    const slider = document.createElement('ha-slider');
    slider.className = 'jukebox-volume-slider volume-slider';
    slider.setAttribute('labeled', '');
    slider.min = 0;
    slider.max = 100;
    slider.step = 1;
    slider.addEventListener('change', (event) => {
      const value = Number(event.currentTarget.value);
      this._setVolume(value / 100);
    });
    sliderContainer.appendChild(slider);

    const stopButton = document.createElement('ha-icon-button');
    stopButton.className = 'jukebox-stop';
    stopButton.label = 'Stop playback';
    const stopIcon = document.createElement('ha-icon');
    stopIcon.setAttribute('icon', 'mdi:stop');
    stopButton.appendChild(stopIcon);
    stopButton.addEventListener('click', () => this._stop());

    volume.append(muteButton, volumeIndicator, sliderContainer, stopButton);

    mediaRow.appendChild(volume);

    this._volumeControls = volume;
    this._muteButton = muteButton;
    this._muteIcon = muteIcon;
    this._volumeIndicator = volumeIndicator;
    this._volumeSliderContainer = sliderContainer;
    this._volumeSlider = slider;
    this._stopButton = stopButton;

    return mediaRow;
  }

  _buildMediaPlayerSection() {
    const section = document.createElement('div');
    section.className = 'jukebox-media-player';

    if (this._config.show_media_title) {
      section.classList.add('with-title');
      section.appendChild(this._buildMediaTitle());
    } else {
      this._mediaTitle = null;
    }

    section.appendChild(this._buildVolumeControls());

    return section;
  }

  _buildMediaTitle() {
    const title = document.createElement('div');
    title.className = 'jukebox-media-title';
    title.hidden = true;
    this._mediaTitle = title;
    return title;
  }

  _buildSourceTabs() {
    const tabs = document.createElement('div');
    tabs.className = 'jukebox-source-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Select audio source');

    for (const [mode, title] of [
      ['radio', this._config.links_tab_name],
      ['music', this._config.media_tab_name],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jukebox-source-tab';
      button.dataset.mode = mode;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', mode === this._mode ? 'true' : 'false');
      button.classList.toggle('selected', mode === this._mode);
      button.title = title;
      const indicator = document.createElement('span');
      indicator.className = 'jukebox-source-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'jukebox-source-label';
      label.textContent = title;
      button.append(indicator, label);
      button.addEventListener('click', () => this._selectMode(mode));
      tabs.appendChild(button);
    }

    this._sourceTabs = tabs;
    return tabs;
  }

  _selectMode(mode) {
    if (!this._sourceTabs || !this._radioPanel || (mode !== 'radio' && mode !== 'music')) return;
    const changed = this._mode !== mode;
    if (changed) {
      this._setMediaSelecting(false);
      this._setOrderEditing(false, false);
    }
    this._mode = mode;
    this._radioPanel.hidden = mode !== 'radio';
    this._musicPanel.hidden = mode !== 'music';
    this._sourceTabs.querySelectorAll('.jukebox-source-tab').forEach((tab) => {
      const selected = tab.dataset.mode === mode;
      tab.classList.toggle('selected', selected);
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
    if (mode === 'music' && changed) this._loadMusic();
    this._update();
  }

  _buildActionBar(tabs, speakers = false) {
    const bar = document.createElement('div');
    bar.className = 'jukebox-order-bar' + (speakers ? ' jukebox-order-speakers' : '');
    const makeButton = (label, iconName, action, extraClass = '') => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jukebox-order-toggle' + extraClass;
      const icon = document.createElement('ha-icon');
      icon.setAttribute('icon', iconName);
      button.appendChild(icon);
      button.title = label;
      button.setAttribute('aria-label', label);
      button.addEventListener('click', action);
      return button;
    };
    bar.appendChild(tabs);
    if (this._config.allow_reorder) {
      const button = makeButton('Edit order', 'mdi:sort-variant',
        () => this._setOrderEditing(!this._orderEditing));
      button.setAttribute('aria-pressed', 'false');
      const reset = makeButton('Reset order', 'mdi:restore',
        () => this._resetCurrentOrder(), ' jukebox-order-reset');
      reset.hidden = true;
      bar.append(reset, button);
      this._orderButton = button;
      this._orderResetButton = reset;
    }
    if (this._config.media_folder) {
      const select = makeButton('Select media', 'mdi:checkbox-marked-outline',
        () => this._setMediaSelecting(!this._mediaSelecting), ' jukebox-media-select-toggle');
      select.setAttribute('aria-pressed', 'false');
      select.hidden = true;
      bar.insertBefore(select, tabs);
      this._mediaSelectButton = select;
    }
    return bar;
  }

  _setOrderEditing(editing, refresh = true) {
    if (editing && (!this._config?.allow_reorder || this._mediaQueueJob)) return;
    if (this._orderEditing === editing) return;
    if (editing) this._setMediaSelecting(false);
    if (!editing) this._finishOrderDrag(false);
    this._orderEditing = editing;
    this.classList.toggle('jukebox-order-editing', editing);
    if (this._orderButton) {
      const label = editing ? 'Done editing order' : 'Edit order';
      this._orderButton.title = label;
      this._orderButton.setAttribute('aria-label', label);
      this._orderButton.setAttribute('aria-pressed', String(editing));
      this._orderButton.firstElementChild.setAttribute('icon', editing ? 'mdi:check' : 'mdi:sort-variant');
    }
    if (this._orderResetButton) this._orderResetButton.hidden = !editing;
    this.querySelectorAll('.jukebox-order-handle').forEach((handle) => {
      this._updateOrderHandle(handle.parentElement, handle);
    });
    this._syncMediaSelection();
    // A background update must not replace rows while they are being dragged.
    if (!editing && refresh && this._config?.source_layout === 'list' && this._musicList) {
      this._loadMusic(true);
    }
  }

  _orderKey(folderId = null) {
    const customId = typeof this._config.reorder_id === 'string' && this._config.reorder_id.trim();
    const scope = customId ? ['id', customId] : ['entities', ...new Set(this._entityConfigs.map((entry) => entry.entity).sort())];
    return 'jukebox-card:order:v1:' + JSON.stringify([
      this._hass?.user?.id || '', scope, folderId === null ? ['links'] : ['media', folderId],
    ]);
  }

  _readOrder(key) {
    if (this._orderFallback.has(key)) {
      const order = this._orderFallback.get(key);
      if (order === null) {
        // Complete a previously blocked reset once storage is available.
        this._removeOrder(key);
      }
      return order;
    }
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return null;
      const order = JSON.parse(raw);
      return Array.isArray(order) && order.every((id) => typeof id === 'string') ? order : null;
    } catch (_error) {
      return null;
    }
  }

  _writeOrder(key, order) {
    if (!key) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(order));
      this._orderFallback.delete(key);
    } catch (_error) {
      // Storage can be unavailable in private mode or when its quota is full.
      this._orderFallback.set(key, order.slice());
    }
  }

  _removeOrder(key) {
    this._orderFallback.delete(key);
    try {
      window.localStorage.removeItem(key);
    } catch (_error) {
      // A reset still applies in memory if persistent storage is unavailable.
      this._orderFallback.set(key, null);
    }
  }

  _orderRows(list) {
    return Array.from(list.children).filter((row) => row.dataset.reorderId !== undefined);
  }

  _applyOrderRows(list, desired, current = this._orderRows(list)) {
    // Reorder only misplaced rows. In particular, do not detach/reinsert
    // buttons (and their custom elements) when the order is already correct.
    let next = current[0] || null;
    for (const row of desired) {
      if (row.parentElement !== list) continue;
      if (row === next) next = row.nextSibling;
      else list.insertBefore(row, next);
    }
  }

  _restoreOrder(list, key) {
    list.dataset.orderKey = key;
    const rows = this._orderRows(list);
    // Capture the freshly rendered default order before applying preferences.
    this._orderDefaults.set(list, rows);
    const saved = this._readOrder(key);
    if (!saved) return;
    const positions = new Map(saved.map((id, index) => [id, index]));
    // Unlisted rows keep their normal relative order and follow saved rows.
    const ordered = rows.slice().sort((a, b) => (positions.get(a.dataset.reorderId) ?? saved.length) -
      (positions.get(b.dataset.reorderId) ?? saved.length));
    this._applyOrderRows(list, ordered, rows);
    const current = ordered.map((row) => row.dataset.reorderId);
    if (current.length !== saved.length || current.some((id, i) => id !== saved[i])) {
      this._writeOrder(key, current);
    }
  }

  _resetCurrentOrder() {
    if (!this._orderEditing || !this._config.allow_reorder) return;
    this._finishOrderDrag(false);
    const combined = this._config.source_layout === 'list';

    if (combined || this._mode === 'radio') {
      const list = this._stationList;
      if (list) this._resetOrder(list, list.dataset.orderKey || this._orderKey());
    }
    if (combined || this._mode === 'music') {
      const folder = this._musicPath[this._musicPath.length - 1];
      if (this._musicList && folder) this._resetOrder(this._musicList, this._orderKey(folder.id));
    }
  }

  _resetOrder(list, key) {
    this._removeOrder(key);
    // A pending folder browse may not have rendered this folder yet. Its
    // response will use the default order because the preference is removed.
    if (list.dataset.orderKey !== key) return;
    const defaults = this._orderDefaults.get(list);
    if (defaults) this._applyOrderRows(list, defaults);
  }

  _updateOrderHandle(row, handle) {
    handle.hidden = !this._orderEditing;
    if (this._orderEditing) row.setAttribute('aria-label', 'Move ' + row.title + ' (arrow keys)');
    else row.removeAttribute('aria-label');
  }

  _addOrderHandle(row, list, id) {
    if (!this._config.allow_reorder) return;
    row.dataset.reorderId = id;
    if (row.classList.contains('jukebox-station-button')) {
      const label = document.createElement('span');
      label.className = 'jukebox-order-link-label';
      label.textContent = row.textContent;
      row.replaceChildren(label);
    }
    const handle = document.createElement('span');
    handle.className = 'jukebox-order-handle';
    handle.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('ha-icon');
    icon.setAttribute('icon', 'mdi:drag-vertical');
    handle.appendChild(icon);
    row.appendChild(handle);
    this._updateOrderHandle(row, handle);
    handle.addEventListener('pointerdown', (event) => this._startOrderDrag(event, list, row));
    row.addEventListener('keydown', (event) => {
      if (!this._orderEditing || this._orderDrag) return;
      const step = ({ ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 })[event.key];
      if (!step) return;
      event.preventDefault();
      const rows = this._orderRows(list);
      const from = rows.indexOf(row);
      if (this._moveOrderRow(list, rows, from, from + step)) {
        row.focus();
        this._writeOrder(list.dataset.orderKey, rows.map((item) => item.dataset.reorderId));
      }
    });
  }

  _enableOrderList(list) {
    list.addEventListener('pointermove', (event) => {
      const drag = this._orderDrag;
      if (!drag || drag.list !== list || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      drag.x = event.clientX;
      drag.y = event.clientY;
      this._updateOrderDrag();
      this._scheduleOrderScroll();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      list.addEventListener(type, (event) => {
        const drag = this._orderDrag;
        if (drag?.list !== list || drag.pointerId !== event.pointerId) return;
        this._finishOrderDrag(type === 'pointerup');
      });
    }
  }

  _startOrderDrag(event, list, row) {
    if (!this._orderEditing || this._orderDrag || event.isPrimary === false ||
        (event.button !== 0 && event.pointerType !== 'touch')) return;
    const rows = this._orderRows(list);
    if (rows.length < 2) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      // Capture on the stable list, not the row which changes DOM position.
      list.setPointerCapture(event.pointerId);
    } catch (_error) {
      return;
    }
    this._orderDrag = {
      list, row, rows, currentRows: rows.slice(),
      pointerId: event.pointerId, key: list.dataset.orderKey,
      x: event.clientX, y: event.clientY, scroll: this._orderScrollParent(list), frame: null,
      grid: list.classList.contains('jukebox-station-list'),
      rtl: window.getComputedStyle(list).direction === 'rtl',
      lastMove: null,
    };
    row.classList.add('jukebox-order-dragging');
    this._scheduleOrderScroll();
  }

  _moveOrderRow(list, rows, from, to) {
    if (from < 0 || to < 0 || from === to || !rows[from] || !rows[to]) return false;
    const row = rows[from], target = rows[to];
    list.insertBefore(row, from < to ? target.nextSibling : target);
    rows.splice(from, 1);
    rows.splice(to, 0, row);
    return true;
  }

  _updateOrderDrag() {
    const drag = this._orderDrag;
    if (!drag) return;
    if (drag.scroll) {
      const bounds = this._orderScrollBounds(drag.scroll);
      if (drag.y < bounds.top || drag.y > bounds.bottom) return;
    }

    // The active list is not rebuilt during editing. Reuse its current row
    // order and avoid querying every row if the pointer is still on the drag.
    const rows = drag.currentRows;
    const from = rows.indexOf(drag.row);
    if (from < 0) return;
    const current = drag.row.getBoundingClientRect();
    const contains = (rect) => drag.x >= rect.left && drag.x <= rect.right &&
      drag.y >= rect.top && drag.y <= rect.bottom;
    if (contains(current)) return;

    for (let to = 0; to < rows.length; to++) {
      if (to === from) continue;
      const rect = rows[to].getBoundingClientRect();
      if (!contains(rect)) continue;

      // Within the same grid row, use horizontal midpoints; between grid
      // rows (and in vertical lists), use vertical midpoints.
      const horizontal = drag.grid &&
        Math.min(rect.bottom, current.bottom) > Math.max(rect.top, current.top);
      const axis = horizontal ? 'x' : 'y';
      const midpoint = horizontal ? (rect.left + rect.right) / 2 : (rect.top + rect.bottom) / 2;
      const direction = Math.sign(to - from);
      const physicalDirection = horizontal && drag.rtl ? -direction : direction;
      const position = drag[axis];

      // Crossing a midpoint makes a move deliberate. A small tolerance
      // keeps touch input responsive; reversal requires clear movement so
      // that relayout of differently sized buttons cannot cause oscillation.
      if ((position - midpoint) * physicalDirection < -3) return;
      if (drag.lastMove && direction !== drag.lastMove.direction &&
          (position - drag.lastMove[axis]) * physicalDirection < 6) return;

      if (this._moveOrderRow(drag.list, rows, from, to)) {
        drag.lastMove = { x: drag.x, y: drag.y, direction };
      }
      return;
    }
  }

  _orderScrollParent(list) {
    let node = list;
    const seen = new Set();
    while (node && !seen.has(node)) {
      seen.add(node);
      const style = window.getComputedStyle(node);
      if (/^(auto|scroll|overlay)$/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) return node;
      node = node.parentElement || node.getRootNode?.()?.host;
    }
    const root = document.scrollingElement;
    return root && root.scrollHeight > root.clientHeight + 1 ? root : null;
  }

  _orderScrollBounds(el) {
    const height = window.innerHeight;
    if (el === document.scrollingElement) return { top: 0, bottom: height };
    const rect = el.getBoundingClientRect();
    return { top: Math.max(0, rect.top), bottom: Math.min(height, rect.bottom) };
  }

  _orderScrollSpeed(drag) {
    const { top, bottom } = this._orderScrollBounds(drag.scroll);
    const edge = Math.min(36, (bottom - top) / 3);
    if (edge <= 0) return 0;
    if (drag.y < top + edge && drag.y >= top - edge) return -Math.ceil((top + edge - drag.y) / 4);
    if (drag.y > bottom - edge && drag.y <= bottom + edge) return Math.ceil((drag.y - bottom + edge) / 4);
    return 0;
  }

  _scheduleOrderScroll() {
    const drag = this._orderDrag;
    if (!drag?.scroll || drag.frame !== null || !this._orderScrollSpeed(drag)) return;
    drag.frame = window.requestAnimationFrame(() => {
      drag.frame = null;
      if (this._orderDrag !== drag) return;
      const speed = this._orderScrollSpeed(drag);
      if (!speed) return;
      const before = drag.scroll.scrollTop;
      drag.scroll.scrollTop += speed;
      if (drag.scroll.scrollTop === before) return;
      this._updateOrderDrag();
      this._scheduleOrderScroll();
    });
  }

  _finishOrderDrag(save) {
    const drag = this._orderDrag;
    if (!drag) return;
    this._orderDrag = null;
    if (drag.frame !== null) window.cancelAnimationFrame(drag.frame);
    drag.row.classList.remove('jukebox-order-dragging');
    if (drag.list.hasPointerCapture(drag.pointerId)) drag.list.releasePointerCapture(drag.pointerId);
    const rows = this._orderRows(drag.list);
    if (save) {
      if (rows.length !== drag.rows.length || rows.some((row, i) => row !== drag.rows[i])) {
        this._writeOrder(drag.key, rows.map((row) => row.dataset.reorderId));
      }
    } else {
      this._applyOrderRows(drag.list, drag.rows, rows);
    }
  }

  _buildMusicPanel(combined = false) {
    const panel = document.createElement('div');
    panel.className = 'jukebox-music-panel';

    if (this._config.media_folder) panel.appendChild(this._buildMediaSelectionBar());
    else panel.appendChild(this._buildMediaQueueStatus());

    const scroll = combined ? document.createElement('div') : null;
    if (scroll) {
      scroll.className = 'jukebox-music-list jukebox-combined-list';
      // Fixed links are always first and do not get rebuilt during media refresh.
      scroll.appendChild(this._buildStationList(true));
      panel.appendChild(scroll);
    }

    this._musicStatus = null;
    this._musicList = null;
    if (!combined || this._config.media_folder) {
      const status = document.createElement('div');
      status.className = 'jukebox-music-status';
      status.setAttribute('role', 'status');
      status.hidden = true;

      const list = document.createElement('div');
      list.className = combined ? 'jukebox-media-list-section' : 'jukebox-music-list';
      if (this._config.allow_reorder) this._enableOrderList(list);
      (scroll || panel).append(status, list);
      this._musicStatus = status;
      this._musicList = list;
    }
    this._musicScroll = scroll || this._musicList;
    return panel;
  }

  _supportsMediaQueue() {
    // Home Assistant MediaPlayerEntityFeature.MEDIA_ENQUEUE.
    return Boolean(Number(this._hass?.states?.[this._selectedSpeaker]?.attributes?.supported_features) & 2097152);
  }

  _supportsMediaRepeat(entityId = this._selectedSpeaker, hass = this._hass) {
    // Home Assistant MediaPlayerEntityFeature.REPEAT_SET.
    return Boolean(Number(hass?.states?.[entityId]?.attributes?.supported_features) & 262144);
  }

  async _setPlayerRepeat(entityId, hass, repeat, fresh = false) {
    // Serialize repeat changes per speaker. Coalesce concurrent off
    // requests unless a new queue needs a fresh setting.
    const previous = this._repeatRequests.get(entityId);
    if (!fresh && repeat === 'off' && previous?.repeat === repeat) return previous.promise;
    const send = async () => hass.callService('media_player', 'repeat_set', { entity_id: entityId, repeat });
    const promise = previous ? previous.promise.catch(() => {}).then(send) : send();
    const request = { repeat, promise };
    this._repeatRequests.set(entityId, request);
    try {
      await promise;
    } finally {
      if (this._repeatRequests.get(entityId) === request) this._repeatRequests.delete(entityId);
    }
  }

  _repeatState(entityId, hass) {
    // Read the latest state rather than the HA snapshot from the play click.
    const state = this._hass?.states?.[entityId] || hass?.states?.[entityId];
    const attrs = state?.attributes || {};
    const active = Object.prototype.hasOwnProperty.call(attrs, 'active_queue')
      ? Boolean(attrs.active_queue) : ['playing', 'paused', 'buffering'].includes(state?.state);
    const mode = ['off', 'one', 'all'].includes(attrs.repeat) ? attrs.repeat : null;
    return { active, mode };
  }

  async _preparePlayerRepeat(entityId, hass) {
    // No active queue means some integrations silently ignore repeat_set.
    // Skip redundant resets if repeat is already off and no request is pending.
    const { active, mode } = this._repeatState(entityId, hass);
    if (!this._repeatRequests.has(entityId) && (!active || mode === 'off')) return;
    try {
      await this._setPlayerRepeat(entityId, hass, 'off');
    } catch (error) {
      // A failed preliminary reset must never prevent music from playing.
      console.warn('Jukebox: preliminary repeat reset failed', error);
    }
  }

  async _applyPlaybackRepeat(entityId, hass, repeat, current) {
    // A successful repeat_set can be a no-op while the queue is inactive.
    // Apply to the new queue, then allow HA state updates to catch up.
    // At most two requests, with bounded verification and cancellation.
    for (let attempt = 0; attempt < 2 && current(); attempt++) {
      const activeAtSend = this._repeatState(entityId, hass).active;
      let sent = false;
      try {
        await this._setPlayerRepeat(entityId, hass, repeat, true);
        sent = true;
      } catch (error) {
        console.warn('Jukebox: repeat setting failed', error);
      }
      for (let check = 0; check <= 5 && current(); check++) {
        const { active, mode } = this._repeatState(entityId, hass);
        if (active && mode === repeat) return true;
        // Some repeat-capable integrations do not publish their repeat
        // attribute. Accept a successful request to an already active queue.
        if (sent && activeAtSend && active && mode === null) return true;
        if (check < 5) await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    return false;
  }

  _repeatWarning(repeat) {
    return repeat === 'all' ? 'Unable to confirm repeat playback.'
      : 'Unable to confirm repeat is off. Playback may repeat.';
  }

  _buildMediaQueueStatus() {
    const status = document.createElement('div');
    status.className = 'jukebox-music-status jukebox-media-queue-status';
    status.setAttribute('role', 'status');
    status.hidden = true;
    this._mediaQueueStatus = status;
    return status;
  }

  _buildMediaSelectionBar() {
    const section = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'jukebox-media-selection-bar';
    bar.hidden = true;
    const selectAll = document.createElement('button');
    selectAll.type = 'button';
    selectAll.className = 'jukebox-media-select-all';
    selectAll.title = 'Select all';
    selectAll.setAttribute('aria-label', 'Select all');
    selectAll.setAttribute('role', 'checkbox');
    selectAll.setAttribute('aria-checked', 'false');
    const checkbox = document.createElement('ha-icon');
    checkbox.setAttribute('icon', 'mdi:checkbox-blank-outline');
    selectAll.appendChild(checkbox);
    selectAll.addEventListener('click', () => this._toggleAllMedia());

    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'jukebox-media-play-selected';
    const icon = document.createElement('ha-icon');
    icon.setAttribute('icon', 'mdi:play');
    play.title = 'Play selected';
    play.setAttribute('aria-label', 'Play selected');
    play.appendChild(icon);
    play.addEventListener('click', () => this._playSelectedMedia());

    const repeatButtons = [3, 5, Infinity].map((count) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jukebox-media-repeat';
      button.hidden = true;
      if (count === Infinity) {
        // Preserve the original native repeat icon and appearance.
        button.title = 'Repeat selected tracks indefinitely';
        const repeatIcon = document.createElement('ha-icon');
        repeatIcon.setAttribute('icon', 'mdi:repeat');
        button.appendChild(repeatIcon);
      } else {
        button.classList.add('jukebox-media-repeat-count');
        button.title = 'Play selected tracks ' + count + ' times';
        button.textContent = count + '×';
      }
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        if (!this._mediaSelecting || !this._supportsMediaRepeat() || this._mediaQueueJob || button.disabled) return;
        this._mediaRepeatCount = this._mediaRepeatCount === count ? 1 : count;
        this._mediaQueueErrors.delete(this._selectedSpeaker);
        this._syncMediaSelection();
      });
      return { count, button };
    });

    bar.append(selectAll, play, ...repeatButtons.map(({ button }) => button));
    section.append(bar, this._buildMediaQueueStatus());

    this._mediaSelectBar = bar;
    this._mediaSelectAllButton = selectAll;
    this._mediaPlaySelectedButton = play;
    this._mediaRepeatButtons = repeatButtons;
    return section;
  }

  _setMediaSelecting(selecting) {
    if (selecting && (!this._config?.media_folder || !this._supportsMediaQueue() ||
        this._mediaQueueJob)) return;
    if (selecting) {
      this._setOrderEditing(false, false);
      this._mediaQueueErrors.delete(this._selectedSpeaker);
    }
    this._mediaSelecting = selecting;
    this._mediaRepeatCount = 1;
    if (this._selectedMedia.size) this._selectedMedia = new Set();
    this._syncMediaSelection();
  }

  _toggleMediaTrack(url) {
    if (!this._mediaSelecting || this._mediaQueueJob ||
        (this._musicLoading && this._musicSignature === null) ||
        !this._mediaSelectionView?.urls.has(url)) return;
    const selected = new Set(this._selectedMedia);
    if (selected.has(url)) selected.delete(url);
    else selected.add(url);
    this._selectedMedia = selected;
    this._mediaQueueErrors.delete(this._selectedSpeaker);
    this._syncMediaSelection();
  }

  _toggleAllMedia() {
    if (!this._mediaSelecting || this._mediaQueueJob ||
        (this._musicLoading && this._musicSignature === null)) return;
    const urls = this._mediaSelectionView?.urls;
    if (!urls?.size) return;
    this._selectedMedia = new Set(this._selectedMedia.size === urls.size ? [] : urls);
    this._mediaQueueErrors.delete(this._selectedSpeaker);
    this._syncMediaSelection();
  }

  _setChangedAttribute(element, name, value) {
    if (value === null) {
      if (element.getAttribute(name) !== null) element.removeAttribute(name);
    } else if (element.getAttribute(name) !== value) {
      element.setAttribute(name, value);
    }
  }

  _syncMediaSelection() {
    if (!this._config) return;
    const available = this._supportsMediaQueue();
    const repeatAvailable = available && this._supportsMediaRepeat();
    const visible = this._config.source_layout === 'list' || this._mode === 'music';
    const job = this._mediaQueueJob;
    if ((!available || !visible) && this._mediaSelecting) {
      this._mediaSelecting = false;
      this._selectedMedia = new Set();
    }
    const selecting = this._mediaSelecting;
    if (!selecting || !repeatAvailable) this._mediaRepeatCount = 1;
    const busy = Boolean(job);
    const blocked = Boolean(job && job.entityId === this._selectedSpeaker);
    const disabled = busy || (this._musicLoading && this._musicSignature === null);
    const previous = this._mediaSelectionView;
    const music = this._musicButtons;
    const stations = this._stationButtons || [];
    const rowsChanged = !previous || previous.music !== music || previous.musicCount !== music.length;
    const urls = rowsChanged ? new Set(music.map((button) => button.dataset.stationUrl)) : previous.urls;

    // Only reconcile against the folder when actual media rows change.
    if (rowsChanged && this._selectedMedia.size) {
      this._selectedMedia = new Set([...this._selectedMedia].filter((url) => urls.has(url)));
    }

    // Ordinary HA state updates and queue progress do not change checkbox
    // state. Skip the selection DOM pass when its inputs are unchanged.
    if (previous && !rowsChanged && previous.stations === stations &&
        previous.selected === this._selectedMedia && previous.selecting === selecting &&
        previous.available === available && previous.visible === visible &&
        previous.repeatAvailable === repeatAvailable && previous.repeatCount === this._mediaRepeatCount &&
        previous.busy === busy && previous.blocked === blocked && previous.disabled === disabled) {
      this._syncMediaQueueStatus();
      return;
    }
    this._mediaSelectionView = {
      music, musicCount: music.length, stations, urls, selected: this._selectedMedia,
      selecting, available, visible, busy, blocked, disabled,
      repeatAvailable, repeatCount: this._mediaRepeatCount,
    };

    for (const button of stations) {
      if (button.disabled !== blocked) button.disabled = blocked;
    }
    if (this._orderButton && this._orderButton.disabled !== busy) this._orderButton.disabled = busy;
    if (!this._mediaSelectButton || !this._mediaSelectBar) {
      this._syncMediaQueueStatus();
      return;
    }

    const attr = (element, name, value) => this._setChangedAttribute(element, name, value);
    const toggle = this._mediaSelectButton;
    if (toggle.hidden !== (!visible || !available)) toggle.hidden = !visible || !available;
    if (toggle.disabled !== busy) toggle.disabled = busy;
    attr(toggle, 'aria-pressed', String(selecting));
    const label = selecting ? 'Done selecting media' : 'Select media';
    if (toggle.title !== label) toggle.title = label;
    attr(toggle, 'aria-label', label);
    attr(toggle.firstElementChild, 'icon', selecting ? 'mdi:close' : 'mdi:checkbox-marked-outline');

    const count = this._selectedMedia.size;
    const all = urls.size > 0 && count === urls.size;
    const selectAll = this._mediaSelectAllButton;
    if (selectAll.disabled !== (disabled || !urls.size)) selectAll.disabled = disabled || !urls.size;
    const allLabel = all ? 'Deselect all' : 'Select all';
    if (selectAll.title !== allLabel) selectAll.title = allLabel;
    attr(selectAll, 'aria-label', allLabel);
    attr(selectAll, 'aria-checked', all ? 'true' : count ? 'mixed' : 'false');
    attr(selectAll.firstElementChild, 'icon', all ? 'mdi:checkbox-marked' :
      count ? 'mdi:minus-box' : 'mdi:checkbox-blank-outline');
    if (this._mediaPlaySelectedButton.disabled !== (disabled || !count)) {
      this._mediaPlaySelectedButton.disabled = disabled || !count;
    }

    this._mediaSelectBar.classList.toggle('jukebox-repeat-options', repeatAvailable);
    for (const { count: repeatCount, button } of this._mediaRepeatButtons) {
      if (button.hidden !== !repeatAvailable) button.hidden = !repeatAvailable;
      if (button.disabled !== disabled) button.disabled = disabled;
      attr(button, 'aria-pressed', String(this._mediaRepeatCount === repeatCount));
    }

    for (const button of music) {
      const checked = selecting && this._selectedMedia.has(button.dataset.stationUrl);
      attr(button.firstElementChild, 'icon', selecting
        ? (checked ? 'mdi:checkbox-marked' : 'mdi:checkbox-blank-outline') : 'mdi:music-note');
      // The original trailing play icon is hidden only while selecting.
      if (button.children[3].hidden !== selecting) button.children[3].hidden = selecting;
      button.classList.toggle('jukebox-track-checked', checked);
      const rowDisabled = selecting ? disabled : blocked;
      if (button.disabled !== rowDisabled) button.disabled = rowDisabled;
      if (selecting) {
        attr(button, 'role', 'checkbox');
        attr(button, 'aria-checked', String(checked));
        attr(button, 'aria-pressed', null);
      } else if (button.getAttribute('role') === 'checkbox') {
        attr(button, 'role', null);
        attr(button, 'aria-checked', null);
        attr(button, 'aria-pressed', String(button.classList.contains('active')));
      }
    }

    if (this._mediaSelectBar.hidden !== !selecting) {
      this._mediaSelectBar.hidden = !selecting;
      this._scheduleListHeight();
    }
    this._syncMediaQueueStatus();
  }

  _syncMediaQueueStatus() {
    const status = this._mediaQueueStatus;
    if (!status) return;
    const job = this._mediaQueueJob;
    const currentJob = job && job.config === this._config && job.entityId === this._selectedSpeaker;
    const message = currentJob
      ? (job.stopRequested ? 'Stopping queue submission…' : 'Queuing ' + job.completed + ' of ' + job.total + '…')
      : this._mediaQueueErrors.get(this._selectedSpeaker) || '';
    // Reuse the same status node on Links when needed. It occupies no
    // space while idle, and an error remains visible across tab changes.
    const onLinks = this._config.source_layout === 'tabs' && this._mode === 'radio' && Boolean(message);
    const parent = onLinks ? this._radioPanel?.parentElement
      : (this._mediaSelectBar?.parentElement || this._musicPanel);
    if (parent && status.parentElement !== parent) {
      if (onLinks) parent.insertBefore(status, this._radioPanel);
      else parent.appendChild(status);
    }
    if (status.textContent !== message) status.textContent = message;
    if (status.hidden !== !message) {
      status.hidden = !message;
      this._scheduleListHeight();
    }
  }

  async _playSelectedMedia() {
    if (!this._mediaSelecting || !this._supportsMediaQueue() ||
        (this._musicLoading && this._musicSignature === null) ||
        this._mediaQueueJob || !this._selectedSpeaker || !this._musicList) return;
    // Snapshot visible order, speaker and HA connection. Folder navigation
    // or another speaker tab must never retarget an in-progress queue.
    const remaining = new Set(this._selectedMedia);
    const tracks = Array.from(this._musicList.children)
      .filter((button) => remaining.delete(button.dataset.stationUrl))
      .map((button) => ({ url: button.dataset.stationUrl, type: button.dataset.mediaContentType || 'audio/mpeg' }));
    if (!tracks.length) return;
    const entityId = this._selectedSpeaker;
    const hass = this._hass;
    const repeatSupported = this._supportsMediaRepeat(entityId, hass);
    const repeatCount = repeatSupported ? this._mediaRepeatCount : 1;
    const indefinite = repeatCount === Infinity;
    const total = tracks.length * (indefinite ? 1 : repeatCount);
    // Finite repetition expands the queue. Limit this new mode without
    // changing the behavior of ordinary or indefinitely repeated queues.
    if (repeatCount > 1 && !indefinite && total > 1000) {
      this._mediaQueueErrors.set(entityId, 'Repeat selection exceeds 1000 tracks. Select fewer tracks or repeats.');
      this._syncMediaQueueStatus();
      return;
    }
    const job = {
      entityId, hass, config: this._config, total, completed: 0,
      repeatSupported,
      cancelled: false, inFlight: false, stopRequested: false, stopAfterPending: false, stopPromise: null,
    };
    const intent = {};
    this._clearRepeatTargets(entityId);
    this._invalidateRepeatQueue(entityId);
    this._mediaQueueJob = job;
    this._playbackIntents.set(entityId, intent);
    this._mediaQueueErrors.delete(entityId);
    this._syncMediaSelection();

    let failure = '';
    try {
      // Clear old repeat when applicable, without blocking queue submission
      // if the preliminary command fails.
      if (repeatSupported && !job.cancelled) {
        job.inFlight = true;
        try {
          await this._preparePlayerRepeat(entityId, hass);
        } finally {
          job.inFlight = false;
        }
      }
      for (let i = 0; i < job.total && !job.cancelled; i++) {
        // Repeat the complete visible sequence rather than each track.
        const track = tracks[i % tracks.length];
        job.inFlight = true;
        try {
          if (!job.completed) {
            // Only the first track becomes the optimistic playback selection.
            await this._requestPlayback(track.url, track.type, entityId, hass, 'replace');
          } else {
            await this._sendPlayMedia(track.url, track.type, entityId, hass, 'add');
          }
        } finally {
          job.inFlight = false;
        }
        job.completed++;
        this._syncMediaQueueStatus();
      }
    } catch (error) {
      failure = 'Unable to queue all selected tracks (' + job.completed + ' of ' + job.total + ' submitted).';
      console.warn('Jukebox: media queue submission failed', error);
    } finally {
      // Always set the mode on the new queue. Never loop an incomplete
      // selection after a partial submission failure.
      if (repeatSupported && !job.cancelled && job.completed) {
        const mode = indefinite && job.completed === job.total ? 'all' : 'off';
        job.inFlight = true;
        try {
          const applied = await this._applyPlaybackRepeat(entityId, hass, mode,
            () => !job.cancelled && this._playbackIntents.get(entityId) === intent);
          if (!applied && !job.cancelled) {
            const warning = this._repeatWarning(mode);
            failure = failure ? failure + ' ' + warning : warning;
          }
        } finally {
          job.inFlight = false;
        }
      }
      let stopResult = null;
      if (job.stopRequested) {
        // The first stop was sent immediately. If a play request was still
        // outstanding then, stop once more after it settles, so a late
        // response cannot restart playback. Do not wait for the first stop
        // before sending the follow-up; keep the same-speaker lock until
        // both requests finish.
        if (job.stopAfterPending) {
          const [, result] = await Promise.all([job.stopPromise,
            this._tryQueueStop(entityId, hass, job.repeatSupported, true)]);
          stopResult = result;
        } else {
          stopResult = await job.stopPromise;
        }
      }
      this._mediaQueueJob = null;
      if (job.config === this._config) {
        if (!job.cancelled && this._playbackIntents.get(entityId) === intent) {
          // Let MA's queue update settle. Do not infer successful repetition
          // from a locally known partial or failed submission.
          this._invalidateRepeatQueue(entityId, 5000, failure ? {
            urls: tracks.map((track) => track.url), completed: job.completed, total: job.total,
          } : null);
        }
        if (repeatCount > 1 && !failure && !job.cancelled && job.completed === job.total &&
            this._playbackIntents.get(entityId) === intent) {
          this._repeatTargets.set(entityId, {
            urls: new Set(tracks.map((track) => track.url)), count: repeatCount,
            seenActive: false, timer: null,
          });
        }
        const stopError = stopResult && this._stopError(stopResult);
        if (stopError) {
          this._mediaQueueErrors.set(entityId, stopError);
        } else if (failure && !job.stopRequested) {
          this._mediaQueueErrors.set(entityId, failure);
        } else if (this._selectedSpeaker === entityId) {
          this._setMediaSelecting(false);
        }
      }
      this._update();
    }
  }

  _setMusicStatus(message) {
    this._musicStatus.textContent = message;
    this._musicStatus.hidden = !message;
  }

  _prepareMusicList() {
    // This element is reused for every folder; never reset a previous folder
    // when the next folder is still loading.
    if (this._config.allow_reorder) {
      this._orderDefaults.delete(this._musicList);
      delete this._musicList.dataset.orderKey;
    }
    this._musicList.replaceChildren();
    this._musicButtons = [];
    // Show a parent navigation row only in a subfolder.
    if (this._musicPath.length > 1) {
      const back = this._buildMusicRow('Parent folder', 'mdi:arrow-left');
      back.classList.add('jukebox-music-parent');
      back.title = 'Current folder: ' + this._musicPath.slice(1).map((part) => part.title).join(' / ');
      back.setAttribute('aria-label', 'Parent folder');
      back.addEventListener('click', () => {
        if (!this._orderEditing && this._musicPath.length > 1) {
          this._musicPath.pop();
          this._loadMusic();
        }
      });
      this._musicList.appendChild(back);
    }
  }

  async _loadMusic(background = false) {
    const folder = this._musicPath[this._musicPath.length - 1];
    if (!folder || !this._hass || !this._musicList) return;
    if (background && (this._musicLoading || this._orderEditing)) return;
    const request = ++this._musicRequest;
    this._musicLoading = true;
    if (!background) {
      this._selectedMedia = new Set();
      this._mediaRepeatCount = 1;
      this._musicSignature = null;
      this._prepareMusicList();
      this._setMusicStatus('Loading music…');
      this._syncMediaSelection();
    }

    try {
      // Use HA's authenticated media browser rather than public /local URLs.
      const result = await this._hass.callWS({
        type: 'media_source/browse_media',
        media_content_id: folder.id,
      });
      if (request !== this._musicRequest || (background && this._orderEditing)) return;
      const children = Array.isArray(result?.children) ? result.children : [];
      const directories = [];
      const tracks = [];

      for (const item of children) {
        if (!item || typeof item.media_content_id !== 'string' || !item.media_content_id) continue;
        if (!item.media_content_id.startsWith('media-source://media_source/')) continue;
        if (item.can_expand && !item.can_play) {
          directories.push(item);
        } else if (item.can_play &&
            (String(item.media_content_type || '').startsWith('audio/') ||
             /\.mp3$/i.test(item.media_content_id) ||
             /\.mp3$/i.test(item.title || ''))) {
          tracks.push(item);
        }
      }

      const compare = (a, b) => String(a.title || a.media_content_id).localeCompare(
        String(b.title || b.media_content_id), undefined, { numeric: true, sensitivity: 'base' });
      directories.sort(compare);
      tracks.sort(compare);

      const signature = JSON.stringify([folder.id, directories.map((item) =>
        [item.media_content_id, item.title]), tracks.map((item) =>
        [item.media_content_id, item.title, item.media_content_type])]);
      const emptyMessage = directories.length || tracks.length ? '' : 'No playable music found in this folder.';
      if (background && this._musicSignature === signature) {
        this._setMusicStatus(emptyMessage);
        return;
      }

      const scroll = this._musicScroll;
      const scrollTop = background ? scroll?.scrollTop : undefined;
      if (background) this._prepareMusicList();

      for (const item of directories) {
        const button = this._buildMusicRow(item.title || 'Folder', 'mdi:folder', 'mdi:chevron-right');
        button.addEventListener('click', () => {
          if (this._orderEditing) return;
          this._musicPath.push({ id: item.media_content_id, title: item.title || 'Folder' });
          this._loadMusic();
        });
        this._addOrderHandle(button, this._musicList, 'folder:' + item.media_content_id);
        this._musicList.appendChild(button);
      }

      const links = tracks.map((item) => ({
        url: item.media_content_id,
        name: String(item.title || item.media_content_id.split('/').pop() || 'Music')
          .replace(/\.mp3$/i, ''),
        media_content_type: String(item.media_content_type || '').startsWith('audio/')
          ? item.media_content_type : 'audio/mpeg',
      }));
      this._cacheMusicFolder(folder.id, directories, links);

      for (const link of links) {
        const button = this._buildMusicRow(link.name, 'mdi:music-note', 'mdi:play', true);
        button.dataset.stationUrl = link.url;
        button.dataset.mediaContentType = link.media_content_type;
        button.addEventListener('click', () => {
          if (this._mediaSelecting) this._toggleMediaTrack(button.dataset.stationUrl);
          else this._playStation(button);
        });
        this._musicButtons.push(button);
        this._addOrderHandle(button, this._musicList, 'track:' + link.url);
        this._musicList.appendChild(button);
      }

      if (this._config.allow_reorder) this._restoreOrder(this._musicList, this._orderKey(folder.id));
      this._musicSignature = signature;
      this._setMusicStatus(emptyMessage);
      if (background && scroll && Number.isFinite(scrollTop)) scroll.scrollTop = scrollTop;
      this._update();
    } catch (error) {
      if (request !== this._musicRequest || (background && this._orderEditing)) return;
      this._setMusicStatus(background && this._musicSignature !== null
        ? 'Unable to refresh media. Showing the last available list.'
        : 'Unable to load music. Check the folder path and Media Source configuration.');
      console.warn('Jukebox: media browse failed', error);
    } finally {
      if (request === this._musicRequest) {
        this._musicLoading = false;
        this._syncMediaSelection();
      }
    }
  }

  _buildMusicRow(title, leadingIcon, trailingIcon, repeatMarker = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jukebox-music-row';
    button.title = title;
    const leading = document.createElement('ha-icon');
    leading.setAttribute('icon', leadingIcon);
    const name = document.createElement('span');
    name.className = 'jukebox-music-name';
    name.textContent = title;
    button.append(leading, name);
    if (repeatMarker) {
      const marker = document.createElement('span');
      marker.className = 'jukebox-music-repeat-marker';
      marker.setAttribute('role', 'img');
      marker.hidden = true;
      const icon = document.createElement('ha-icon');
      icon.setAttribute('icon', 'mdi:repeat');
      icon.setAttribute('aria-hidden', 'true');
      const count = document.createElement('span');
      marker.append(icon, count);
      button.appendChild(marker);
    }
    if (trailingIcon) {
      const trailing = document.createElement('ha-icon');
      trailing.setAttribute('icon', trailingIcon);
      button.appendChild(trailing);
    }
    return button;
  }

  _buildStationList(asRows = false) {
    const list = document.createElement('div');
    list.className = asRows ? 'jukebox-link-list-section' : 'jukebox-station-list';
    this._stationList = list;

    const columns = Number(this._config.columns);
    if (!asRows && Number.isInteger(columns) && columns > 0) {
      list.classList.add('fixed-columns');
      list.style.setProperty('--jukebox-columns', String(columns));
    }

    this._stationButtons = [];
    const occurrences = new Map();
    if (this._config.allow_reorder) this._enableOrderList(list);

    this._config.links.forEach((link) => {
      if (!link || !link.url) return;

      const name = link.name || link.url;
      const button = asRows
        ? this._buildMusicRow(name, 'mdi:link-variant', 'mdi:play')
        : document.createElement('button');
      if (!asRows) {
        button.type = 'button';
        button.className = 'jukebox-station-button';
        button.textContent = name;
        button.title = name;
      }
      button.dataset.stationUrl = link.url;
      button.dataset.mediaContentType =
        link.media_content_type ||
        link.type ||
        this._config.media_content_type ||
        'audio/mp4';

      button.addEventListener('click', () => this._playStation(button));
      this._stationButtons.push(button);
      if (this._config.allow_reorder) {
        const url = String(link.url);
        const occurrence = occurrences.get(url) || 0;
        occurrences.set(url, occurrence + 1);
        this._addOrderHandle(button, list, JSON.stringify([url, occurrence]));
      }
      list.appendChild(button);
    });

    if (this._config.allow_reorder) this._restoreOrder(list, this._orderKey());
    return list;
  }

  _toggleMute() {
    const state = this._hass?.states?.[this._selectedSpeaker];
    if (!state) return;
    if (!Object.prototype.hasOwnProperty.call(state.attributes || {}, 'is_volume_muted')) return;

    this._hass.callService('media_player', 'volume_mute', {
      entity_id: this._selectedSpeaker,
      is_volume_muted: !Boolean(state.attributes?.is_volume_muted),
    });
  }

  _stop() {
    if (!this._selectedSpeaker) return;
    const entityId = this._selectedSpeaker;
    const hass = this._hass;
    this._mediaRepeatCount = 1;
    this._clearRepeatTargets(entityId);
    this._invalidateRepeatQueue(entityId);
    const job = this._mediaQueueJob;
    if (job?.entityId === this._selectedSpeaker) {
      if (!job.stopRequested) {
        job.cancelled = true;
        job.stopRequested = true;
        job.stopAfterPending = job.inFlight;
        job.stopPromise = this._tryQueueStop(job.entityId, job.hass, job.repeatSupported);
        this._update();
      }
      return;
    }
    const previous = this._playbackIntents.get(entityId);
    const playing = previous?.playing ? previous : previous?.playingRequest;
    const intent = {};
    this._playbackIntents.set(entityId, intent);
    this._mediaQueueErrors.delete(entityId);
    this._update();
    const stop = this._tryQueueStop(entityId, hass);
    if (playing?.playing) {
      // If an ordinary play call is already in flight, stop again after it
      // settles, unless a newer playback intent supersedes this stop.
      intent.playingRequest = playing;
      intent.stopPromise = stop;
      playing.stopIntent = intent;
    } else {
      stop.then((result) => this._reportStop(entityId, intent, result));
    }
  }

  async _tryQueueStop(entityId, hass, repeatSupported = this._supportsMediaRepeat(entityId, hass), fresh = false) {
    // Dispatch repeat reset before the queue may become inactive, but
    // never wait for the command before sending Stop.
    const resetRequest = repeatSupported ? this._setPlayerRepeat(entityId, hass, 'off', fresh) : Promise.resolve();
    const [stop, reset] = await Promise.allSettled([
      this._requestStop(entityId, hass), resetRequest,
    ]);
    if (stop.status === 'rejected') console.warn('Jukebox: stop playback failed', stop.reason);
    if (reset.status === 'rejected') console.warn('Jukebox: repeat reset failed', reset.reason);
    return { stopped: stop.status === 'fulfilled', repeatCleared: reset.status === 'fulfilled' };
  }

  _reportStop(entityId, intent, result) {
    if (this._playbackIntents.get(entityId) !== intent) return;
    const error = this._stopError(result);
    if (error) this._mediaQueueErrors.set(entityId, error);
    else this._mediaQueueErrors.delete(entityId);
    this._syncMediaQueueStatus();
  }

  _stopError({ stopped, repeatCleared }) {
    if (!stopped) return repeatCleared ? 'Unable to confirm playback stopped.'
      : 'Unable to confirm playback stopped or repeat cleared.';
    return repeatCleared ? '' : 'Playback stopped, but unable to turn off repeat.';
  }

  async _requestStop(entityId, hass) {
    const selection = this._stationSelections.get(entityId);
    if (selection) selection.pendingUntil = 0;
    return hass.callService('media_player', 'media_stop', { entity_id: entityId });
  }

  _setVolume(value) {
    if (!this._selectedSpeaker || Number.isNaN(value)) return;
    this._hass.callService('media_player', 'volume_set', {
      entity_id: this._selectedSpeaker,
      volume_level: Math.max(0, Math.min(1, value)),
    });
  }

  async _playStation(button) {
    if (this._orderEditing) return;
    const entityId = this._selectedSpeaker;
    if (!entityId || this._mediaQueueJob?.entityId === entityId) return;
    const hass = this._hass;
    const { stationUrl, mediaContentType } = button.dataset;
    const repeatSupported = this._supportsMediaRepeat(entityId, hass);
    const request = { pending: repeatSupported };
    this._clearRepeatTargets(entityId);
    this._invalidateRepeatQueue(entityId);
    this._playbackIntents.set(entityId, request);
    const current = () => this._playbackIntents.get(entityId) === request;
    this._mediaQueueErrors.delete(entityId);
    try {
      if (repeatSupported) {
        this._update();
        await this._preparePlayerRepeat(entityId, hass);
      }
      // Stop, a newer play request or a selection queue may supersede this.
      if (!current()) return;
      // Existing players without repeat support retain the original play
      // path. For repeat-capable players, keep Stop usable during startup.
      request.playing = repeatSupported;
      try {
        await this._requestPlayback(stationUrl, mediaContentType, entityId, hass);
      } finally {
        request.playing = false;
      }
      if (repeatSupported && current()) {
        const applied = await this._applyPlaybackRepeat(entityId, hass, 'off', current);
        if (!applied && current()) this._mediaQueueErrors.set(entityId, this._repeatWarning('off'));
      }
    } catch (error) {
      console.warn('Jukebox: play_media failed', error);
    } finally {
      const stopIntent = request.stopIntent;
      if (stopIntent && this._playbackIntents.get(entityId) === stopIntent) {
        const [, result] = await Promise.all([stopIntent.stopPromise,
          this._tryQueueStop(entityId, hass, repeatSupported, true)]);
        delete stopIntent.playingRequest;
        delete stopIntent.stopPromise;
        this._reportStop(entityId, stopIntent, result);
      }
      if (current() && request.pending) {
        request.pending = false;
        this._update();
      }
    }
  }

  _sendPlayMedia(url, type, entityId, hass, enqueue) {
    return hass.callService('media_player', 'play_media', {
      entity_id: entityId,
      media_content_id: url,
      media_content_type: type || 'audio/mp4',
      ...(enqueue ? { enqueue } : {}),
    });
  }

  async _requestPlayback(url, type, entityId, hass, enqueue) {
    // HA may report the previous station (or no media_content_id) while
    // play_media is starting. Remember the requested station per speaker.
    const previousSelection = this._stationSelections.get(entityId);
    const selection = { url, pendingUntil: Date.now() + 15000 };
    this._stationSelections.set(entityId, selection);
    this._update();

    setTimeout(() => {
      if (this._stationSelections.get(entityId) === selection &&
          selection.pendingUntil) {
        this._update();
      }
    }, 15000);

    try {
      await this._sendPlayMedia(url, type, entityId, hass, enqueue);
    } catch (error) {
      // Do not leave a failed or unconfirmed play request highlighted forever.
      if (this._stationSelections.get(entityId) === selection) {
        if (previousSelection && this._linkIndex.has(previousSelection.url)) {
          this._stationSelections.set(entityId, previousSelection);
        } else {
          this._stationSelections.delete(entityId);
        }
        this._update();
      }
      throw error;
    }
  }

  _stationIdentity(value) {
    if (!value) return '';

    const source = String(value).trim();
    const match = source.match(/[?&]keys=([^&#]+)/i);
    if (match) {
      try {
        return `keys:${decodeURIComponent(match[1])}`;
      } catch (_error) {
        return `keys:${match[1]}`;
      }
    }

    let cleanSource = source.split(/[?#]/)[0];
    try {
      cleanSource = decodeURIComponent(cleanSource);
    } catch (_error) {
      // Keep the original text when percent-decoding fails.
    }

    const filename = cleanSource.split('/').pop() || cleanSource;
    const basename = filename.replace(/\.[^.]+$/, '');

    return `media:${basename}`;
  }

  _localMediaIdentity(value) {
    const id = String(value || '').trim();
    if (!id.startsWith('media-source://media_source/')) return '';
    try {
      return `local:${decodeURIComponent(id)}`;
    } catch (_error) {
      return `local:${id}`;
    }
  }

  _resolvedLocalMediaIdentity(value, allowQueueAlias = false, onAlias = null) {
    let source = String(value || '').trim();
    // Music Assistant may wrap an HA media URL as a builtin track or
    // sound effect. Decode only an outer encoding, never an already raw URL.
    const builtin = source.match(/^builtin:\/\/(?:track|sound_effect)\//);
    if (builtin) {
      source = source.slice(builtin[0].length);
      if (!/^https?:\/\//i.test(source) && !source.startsWith('/media/')) {
        try {
          source = decodeURIComponent(source);
        } catch (_error) {
          return '';
        }
      }
    }

    let path, aliasOrigin = null;
    if (source.startsWith('/media/')) {
      path = source.split(/[?#]/)[0];
    } else if (/^https?:\/\//i.test(source)) {
      try {
        const url = new URL(source);
        if (!url.pathname.startsWith('/media/')) return '';
        // Match only paths served by this Home Assistant instance, not an
        // unrelated station that happens to contain the same /media path.
        const bases = [
          window.location?.origin,
          this._hass?.config?.internal_url,
          this._hass?.config?.external_url,
          this._hass?.auth?.data?.hassUrl,
        ];
        if (typeof this._hass?.hassUrl === 'function') {
          try {
            bases.push(this._hass.hassUrl(''));
          } catch (_error) {
            // The other origins remain usable during connection changes.
          }
        }
        const knownOrigin = bases.some((base) => {
          if (!base) return false;
          try {
            return new URL(base).origin === url.origin;
          } catch (_error) {
            return false;
          }
        });
        if (!knownOrigin) {
          // MA may use HA's automatically discovered LAN address even when
          // the dashboard is opened via a different origin. Restrict this
          // fallback to the read-only repeat analysis of signed builtin URLs.
          if (!allowQueueAlias || !builtin || !this._isLocalQueueUrl(url)) return '';
          aliasOrigin = url.origin;
        }
        path = url.pathname;
      } catch (_error) {
        return '';
      }
    } else {
      return '';
    }

    // /media/<directory key>/<path> maps to the HA media-source ID.
    const identifier = path.slice('/media/'.length);
    if (!identifier.includes('/')) return '';
    const identity = this._localMediaIdentity('media-source://media_source/' + identifier);
    if (aliasOrigin) {
      const folder = this._localMediaIdentity(this._config?.media_folder).replace(/\/+$/, '');
      // Match the entire directory and filename, never just the basename.
      // Reject aliases outside the configured media tree.
      if (!folder || !identity.startsWith(folder + '/') ||
          identity.slice('local:media-source://media_source/'.length)
            .split('/').some((part) => part === '.' || part === '..')) return '';
      onAlias?.(aliasOrigin);
    }
    return identity;
  }

  _isLocalQueueUrl(url) {
    // authSig may be empty because MA redacts it in the queue response.
    if (!url.searchParams.has('authSig') || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host.endsWith('.local') ||
      /^(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|169\.254\.)[0-9.]+$/.test(host) ||
      /^\[(?:::1|(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):[0-9a-f:]+)\]$/.test(host);
  }

  _cacheMusicFolder(folderId, directories, links) {
    const nextDirectories = new Set(directories.map((item) => item.media_content_id));
    const previous = this._musicFolders.get(folderId);
    const removed = [...(previous?.directories || [])]
      .filter((id) => !nextDirectories.has(id));

    // Forget deleted subfolders and their cached descendants, but keep
    // previously browsed folders that still exist.
    while (removed.length) {
      const id = removed.pop();
      if (id === folderId) continue;
      if (this._config.allow_reorder) this._removeOrder(this._orderKey(id));
      const cached = this._musicFolders.get(id);
      if (!cached) continue;
      this._musicFolders.delete(id);
      for (const child of cached.directories) removed.push(child);
    }
    this._musicFolders.set(folderId, { directories: nextDirectories, links });
    this._rebuildLinkIndex();
  }

  _rebuildLinkIndex() {
    this._linkIndex.clear();
    this._linkNames.clear();
    this._linkIdentities.clear();

    const addMatch = (index, key, url) => {
      if (!key) return;
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(url);
    };
    const addLink = (link) => {
      if (!link?.url) return;
      // Keep configured links first, even if a browsed file uses the same URL.
      if (!this._linkIndex.has(link.url)) this._linkIndex.set(link.url, link);
      if (typeof link.name === 'string') {
        addMatch(this._linkNames, link.name.trim().toLowerCase(), link.url);
      }
      addMatch(this._linkIdentities, this._stationIdentity(link.url), link.url);
      addMatch(this._linkIdentities, this._localMediaIdentity(link.url), link.url);
    };

    this._config.links.forEach(addLink);
    for (const folder of this._musicFolders.values()) folder.links.forEach(addLink);

    // A deleted file must no longer supply a stale selection or title.
    for (const [entityId, selection] of this._stationSelections) {
      if (!this._linkIndex.has(selection.url)) this._stationSelections.delete(entityId);
    }
  }

  _findMatchingLink(mediaContentId, mediaTitle) {
    const id = String(mediaContentId || '').trim();
    const title = String(mediaTitle || '').trim();
    const candidates = [id, title].filter(Boolean);
    const uniqueLink = (urls) => urls?.size === 1
      ? this._linkIndex.get(urls.values().next().value) : null;

    // An exact media ID takes precedence over titles and rewritten URLs.
    const exactId = this._linkIndex.get(id);
    if (exactId) return exactId;

    // A local media source ID specifies a particular file. Never substitute
    // another folder's file (or a link) with the same name if it is unknown.
    const localIdentity = this._localMediaIdentity(id) || this._resolvedLocalMediaIdentity(id);
    if (localIdentity) return uniqueLink(this._linkIdentities.get(localIdentity));

    const exactTitle = this._linkIndex.get(title);
    if (exactTitle) return exactTitle;
    for (const candidate of candidates) {
      const byName = this._linkNames.get(candidate.toLowerCase());
      if (!byName?.size) continue;
      if (byName.size === 1) return uniqueLink(byName);

      // An ambiguous title must not fall through to a filename match based
      // on that same title. A distinct reported media ID may disambiguate it.
      if (id && id.toLowerCase() !== candidate.toLowerCase()) {
        const byId = this._linkIdentities.get(this._stationIdentity(id));
        if (byId) {
          const common = new Set([...byName].filter((url) => byId.has(url)));
          const match = uniqueLink(common);
          if (match) return match;
        }
      }
      // Let _syncStationSelection retain the last known selection while
      // the player does not provide an unambiguous match.
      return null;
    }

    const matched = new Set();
    for (const candidate of candidates) {
      const byIdentity = this._linkIdentities.get(this._stationIdentity(candidate));
      if (byIdentity) for (const url of byIdentity) matched.add(url);
    }
    return uniqueLink(matched);
  }

  _syncStationSelection(entityId, state) {
    if (!state) return;
    const active = ['playing', 'paused', 'buffering'].includes(state.state);
    const attrs = state.attributes || {};
    const matched = active
      ? this._findMatchingLink(attrs.media_content_id, attrs.media_title)
      : null;
    const selection = this._stationSelections.get(entityId);

    // A confirmed station match always ends the pending window.
    if (matched && matched.url === selection?.url) {
      selection.pendingUntil = 0;
      return;
    }

    // Keep the optimistic selection while the player is starting/switching.
    if (selection?.pendingUntil > Date.now()) return;

    if (matched) {
      this._stationSelections.set(entityId, { url: matched.url, pendingUntil: 0 });
    } else if (active && selection) {
      // Links (including radio streams) may omit or rewrite their metadata;
      // keep their previous selection as before. For local music with
      // unrecognized but reported metadata, do not keep a stale track/title
      // forever. If metadata is temporarily absent, keep the selection.
      if (this._localMediaIdentity(selection.url) && (attrs.media_content_id || attrs.media_title)) {
        this._stationSelections.delete(entityId);
      } else {
        selection.pendingUntil = 0;
      }
    } else if (!active) {
      // Idle/off/stopped players must not retain an old playback highlight.
      this._stationSelections.delete(entityId);
    }
  }

  _stopRepeatQueuePolling() {
    if (this._repeatQueueTimer !== null) {
      clearInterval(this._repeatQueueTimer);
      this._repeatQueueTimer = null;
    }
    this._setRepeatQueueFocus(null);
  }

  _cancelRepeatQueueRead(entityId, retryImmediately = true) {
    const read = this._repeatQueueReads.get(entityId);
    if (!read?.request) return;
    read.request.cancel?.();
    read.request = null;
    if (retryImmediately) {
      read.nextAt = 0;
      read.signature = null;
    }
  }

  _setRepeatQueueFocus(entityId) {
    if (this._repeatQueueFocus === entityId) return;
    this._cancelRepeatQueueRead(this._repeatQueueFocus);
    this._repeatQueueFocus = entityId;
    const read = this._repeatQueueReads.get(entityId);
    if (read) read.nextAt = 0;
  }

  _repeatQueueServiceAvailable() {
    const service = this._hass?.services?.music_assistant?.get_queue;
    // Older MA integrations expose get_queue without item-list support.
    return Boolean(service && typeof this._hass.callWS === 'function' &&
      (!service.fields || Object.prototype.hasOwnProperty.call(service.fields, 'limit') ||
        Object.values(service.fields).some((section) =>
          section?.fields && Object.prototype.hasOwnProperty.call(section.fields, 'limit'))));
  }

  _repeatQueueVisible() {
    return Boolean(this.isConnected && this._built && this._config?.media_folder &&
      (this._config.source_layout === 'list' || this._mode === 'music'));
  }

  _syncRepeatQueuePolling() {
    if (!this._repeatQueueVisible() || !this._repeatQueueServiceAvailable()) {
      this._stopRepeatQueuePolling();
      return;
    }
    if (this._repeatQueueTimer === null) {
      this._repeatQueueTimer = setInterval(() => this._pollRepeatQueue(), 5000);
    }
    this._pollRepeatQueue();
  }

  _repeatMediaIdentity(value, onAlias = null) {
    return this._localMediaIdentity(value) || this._resolvedLocalMediaIdentity(value, true, onAlias);
  }

  _newRepeatQueueRead(delay = 0, failedSubmission = null) {
    return {
      lastAt: 0, nextAt: 0, retryAt: 0, holdUntil: Date.now() + delay,
      signature: null, request: null, snapshot: null, fullAt: 0,
      suppression: failedSubmission ? {
        identities: new Set(failedSubmission.urls.map((url) => this._repeatMediaIdentity(url)).filter(Boolean)),
        // A rejected service call might still have queued one more item.
        maxSubmitted: Math.min(failedSubmission.total, failedSubmission.completed + 1),
        queueId: null, queueIds: null,
      } : null,
    };
  }

  _invalidateRepeatQueue(entityId, delay = 15000, failedSubmission = null) {
    // Replacing the record invalidates late responses without blocking playback.
    if (!this._repeatQueueReads.has(entityId) && !this._repeatQueueServiceAvailable()) return;
    this._cancelRepeatQueueRead(entityId);
    this._repeatQueueReads.set(entityId, this._newRepeatQueueRead(delay, failedSubmission));
  }

  _repeatQueueContext(entityId) {
    const state = this._hass?.states?.[entityId];
    const attrs = state?.attributes || {};
    const intent = this._playbackIntents.get(entityId);
    if (!this._repeatQueueVisible() || document.visibilityState === 'hidden' ||
        !this._repeatQueueServiceAvailable() || this._selectedSpeaker !== entityId ||
        !['playing', 'paused', 'buffering'].includes(state?.state) || !attrs.active_queue ||
        this._mediaQueueJob?.entityId === entityId || intent?.pending || intent?.playing) return null;
    return { state, attrs, queueId: String(attrs.active_queue) };
  }

  _queueMediaKey(item, onAlias = null) {
    // Queue item IDs identify occurrences, not tracks. Resolve the media
    // identity instead, ignoring signed URL query strings only for known
    // HA media-source URLs. Never guess from a basename or display title.
    const media = item?.media_item;
    const stream = item?.stream_details || item?.streamdetails;
    const candidates = [media?.uri, item?.uri, item?.media_content_id, media?.item_id, stream?.item_id]
      .filter((value) => typeof value === 'string' && value.trim());
    for (const source of candidates) {
      const identity = this._repeatMediaIdentity(source, onAlias);
      if (identity) return identity;
    }
    // Opaque provider URIs are useful for counting the complete queue, but
    // cannot be matched to a local media row. Plain titles are not IDs.
    const uri = candidates.find((value) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value));
    return uri ? 'uri:' + uri : '';
  }

  async _fetchRepeatQueue(entityId, current, data = {}) {
    if (!current()) return null;
    const result = await this._hass.callWS({
      type: 'call_service', domain: 'music_assistant', service: 'get_queue',
      target: { entity_id: entityId }, service_data: data, return_response: true,
    });
    return current() ? result?.response?.[entityId] || null : null;
  }

  _repeatQueueMetadataValid(queue, queueId) {
    return queue && queue.active === true && String(queue.queue_id) === queueId &&
      ['off', 'one', 'all'].includes(queue.repeat_mode) &&
      Number.isInteger(queue.items) && queue.items >= 0 &&
      (!queue.items || typeof queue.current_item?.queue_item_id === 'string');
  }

  _repeatQueueMetadataMatches(a, b) {
    return a.items === b.items && a.repeat_mode === b.repeat_mode &&
      a.shuffle_enabled === b.shuffle_enabled && String(a.queue_id) === String(b.queue_id);
  }

  async _readRepeatQueue(entityId, summary, current) {
    const pageSize = 200;
    const queueId = String(summary.queue_id);
    const compatible = (page, offset) =>
      this._repeatQueueMetadataValid(page, queueId) && this._repeatQueueMetadataMatches(page, summary) &&
      Array.isArray(page.queue_items) &&
      page.queue_items.length === Math.min(pageSize, summary.items - offset);
    const collect = async () => {
      const ids = [], keys = [], currentIds = [], aliasOrigins = [];
      const aliases = new Map();
      let aliasConflict = false;
      for (let offset = 0; offset < summary.items; offset += pageSize) {
        const page = await this._fetchRepeatQueue(entityId, current,
          { limit: pageSize, ...(offset ? { offset } : {}) });
        if (page && !Array.isArray(page.queue_items)) throw new Error('Queue items unavailable');
        if (!compatible(page, offset)) return null;
        currentIds.push(page.current_item.queue_item_id);
        for (const item of page.queue_items) {
          ids.push(item?.queue_item_id);
          let origin = null;
          const key = this._queueMediaKey(item, (value) => { origin = value; });
          keys.push(key);
          aliasOrigins.push(origin);
          if (origin) {
            // Two different unverified LAN origins for one path may
            // represent different files. Do not infer a repeat by merging them.
            if (aliases.has(key) && aliases.get(key) !== origin) aliasConflict = true;
            else aliases.set(key, origin);
          }
        }
      }
      const queueIds = new Set(ids);
      if (ids.some((id) => typeof id !== 'string' || !id) || queueIds.size !== ids.length ||
          (ids.length && (!queueIds.has(summary.current_item?.queue_item_id) ||
            currentIds.some((id) => !queueIds.has(id))))) return null;
      return { ids, keys, queueIds, aliasOrigins, aliasConflict };
    };
    const first = await collect();
    if (!first) return null;
    if (summary.items > pageSize) {
      // A first-item check cannot detect same-size edits in later pages.
      // Confirm the entire occurrence sequence before accepting a multipage
      // snapshot. This is only done on full reads, not on summary checks.
      const second = await collect();
      if (!second || first.ids.some((id, i) => id !== second.ids[i] ||
          first.keys[i] !== second.keys[i] || first.aliasOrigins[i] !== second.aliasOrigins[i])) return null;
    }
    return {
      queueId, mode: summary.repeat_mode, queueIds: first.queueIds, keys: first.keys,
      items: summary.items, shuffle: summary.shuffle_enabled, aliasConflict: first.aliasConflict,
      currentKey: this._queueMediaKey(summary.current_item),
      identities: new Set(first.keys.filter((key) => key.startsWith('local:'))),
    };
  }

  _repeatQueueSnapshotReusable(snapshot, summary, fullAt) {
    return snapshot && Date.now() - fullAt < 60000 &&
      snapshot.queueId === String(summary.queue_id) && snapshot.mode === summary.repeat_mode &&
      snapshot.items === summary.items && snapshot.shuffle === summary.shuffle_enabled &&
      (!summary.items || snapshot.queueIds.has(summary.current_item?.queue_item_id)) &&
      (!summary.next_item?.queue_item_id || snapshot.queueIds.has(summary.next_item.queue_item_id));
  }

  _inferQueueRepeat(snapshot) {
    if (snapshot.aliasConflict || !snapshot.identities.size) return 1;
    if (snapshot.mode === 'all') return Infinity;
    // Native repeat-one is not the card's repeat-selection mode.
    if (snapshot.mode !== 'off' || snapshot.keys.some((key) => !key)) return 1;
    const counts = new Map();
    for (const key of snapshot.keys) counts.set(key, (counts.get(key) || 0) + 1);
    const count = counts.values().next().value;
    return [3, 5].includes(count) && [...counts.values()].every((value) => value === count)
      ? count : 1;
  }

  _applyQueueRepeat(entityId, snapshot, read) {
    const count = this._inferQueueRepeat(snapshot);
    const suppression = read.suppression;
    if (suppression) {
      // A partial local submission must not gain an inferred badge. Do
      // not clear this guard on a transient idle notification.
      if (!suppression.queueIds) {
        const unrelated = suppression.identities.size && snapshot.identities.size &&
          ![...snapshot.identities].some((id) => suppression.identities.has(id));
        // Before the first verification, another client may have replaced
        // the failed selection with the same tracks. A complete repeat
        // pattern larger than the failed submission could have produced
        // is evidence of a new or externally extended queue.
        const exceedsSubmission = count > 1 && snapshot.items > suppression.maxSubmitted;
        if (!unrelated && !exceedsSubmission) {
          suppression.queueIds = snapshot.queueIds;
          suppression.queueId = snapshot.queueId;
          return false;
        }
      } else if (suppression.queueId === snapshot.queueId &&
          [...snapshot.queueIds].some((id) => suppression.queueIds.has(id))) return false;
      read.suppression = null;
    }

    const previous = this._repeatTargets.get(entityId);
    if (previous && !previous.inferred) {
      const known = new Set([...previous.urls].map((url) => this._repeatMediaIdentity(url)));
      const sameSelection = count === previous.count && known.size === snapshot.identities.size &&
        [...known].every((id) => snapshot.identities.has(id));
      if (sameSelection) {
        previous.queueId = snapshot.queueId;
        previous.queueIds = snapshot.queueIds;
        return false;
      }
      const sameQueue = previous.queueId === snapshot.queueId && previous.queueIds &&
        [...snapshot.queueIds].some((id) => previous.queueIds.has(id));
      const retainedItems = sameQueue && [...snapshot.queueIds].every((id) => previous.queueIds.has(id));
      const modeChanged = snapshot.mode !== (previous.count === Infinity ? 'all' : 'off');
      const differentTrack = snapshot.currentKey.startsWith('local:') && !known.has(snapshot.currentKey);
      const compatibleTracks = snapshot.keys.length && snapshot.keys.every((key) => known.has(key));
      // Keep a verified local count if MA merely removes played items.
      // Before first verification a complete different repeat pattern
      // takes precedence; opaque or partially consumed queues are ambiguous.
      if (!modeChanged && !differentTrack &&
          (retainedItems || (!previous.queueIds && count === 1 &&
            (!snapshot.keys.every((key) => key.startsWith('local:')) ||
              (compatibleTracks && snapshot.keys.length < known.size * previous.count))))) {
        if (!previous.queueIds && compatibleTracks) {
          previous.queueId = snapshot.queueId;
          previous.queueIds = snapshot.queueIds;
        }
        return false;
      }
    }

    if (count === 1) {
      if (!previous) return false;
      this._clearRepeatTargets(entityId);
      return true;
    }
    if (previous?.inferred && previous.count === count && previous.queueId === snapshot.queueId &&
        previous.identities.size === snapshot.identities.size &&
        [...previous.identities].every((id) => snapshot.identities.has(id))) {
      previous.observedAt = Date.now();
      return false;
    }
    this._clearRepeatTargets(entityId);
    this._repeatTargets.set(entityId, {
      identities: snapshot.identities, count, inferred: true,
      queueId: snapshot.queueId, observedAt: Date.now(), seenActive: true, timer: null,
    });
    return true;
  }

  _expireInferredRepeat(entityId) {
    const target = this._repeatTargets.get(entityId);
    if (target?.inferred && (!this._repeatQueueServiceAvailable() ||
        Date.now() - target.observedAt >= 90000)) {
      this._clearRepeatTargets(entityId);
      return true;
    }
    return false;
  }

  async _pollRepeatQueue() {
    const entityId = this._selectedSpeaker;
    if (this._expireInferredRepeat(entityId)) this._update();
    const context = this._repeatQueueContext(entityId);
    if (!context) {
      // Keep the UI focus during short idle/startup states. A genuine
      // speaker/tab change can still request an immediate summary, while
      // rapid state changes cannot bypass the normal minimum interval.
      if (this._repeatQueueVisible() && document.visibilityState !== 'hidden' &&
          this._repeatQueueServiceAvailable()) {
        this._setRepeatQueueFocus(entityId);
        this._cancelRepeatQueueRead(entityId, false);
        const read = this._repeatQueueReads.get(entityId);
        if (read) read.nextAt = Math.min(read.nextAt, read.lastAt + 5000);
      } else {
        this._setRepeatQueueFocus(null);
      }
      return;
    }
    this._setRepeatQueueFocus(entityId);
    let read = this._repeatQueueReads.get(entityId);
    if (!read) {
      read = this._newRepeatQueueRead();
      this._repeatQueueReads.set(entityId, read);
    }
    const now = Date.now();
    if (read.request || now < read.holdUntil || now < read.retryAt) return;
    const { attrs, state, queueId } = context;
    const signature = JSON.stringify([queueId, state.state, attrs.repeat, attrs.shuffle,
      this._repeatMediaIdentity(attrs.media_content_id) ||
      String(attrs.media_content_id || attrs.media_title || '').split('?')[0]]);
    if (now < read.nextAt && (read.signature === signature || now - read.lastAt < 5000)) return;

    const request = { expired: false };
    read.request = request;
    read.lastAt = now;
    read.nextAt = now + 30000;
    read.signature = signature;
    const sameContext = () => this._repeatQueueReads.get(entityId) === read &&
      read.request === request && this._repeatQueueContext(entityId)?.queueId === queueId;
    const current = () => !request.expired && sameContext();
    const retry = (delay) => { read.retryAt = read.nextAt = Date.now() + delay; };
    let timeout, changed = false;
    try {
      const result = await Promise.race([
        (async () => {
          // No limit requests the cached queue summary, not the item list.
          const summary = await this._fetchRepeatQueue(entityId, current);
          if (!this._repeatQueueMetadataValid(summary, queueId)) return { retry: 60000 };
          if (summary.items > 1000) return { retry: 60000 };
          const previous = this._repeatTargets.get(entityId);
          const latestRepeat = this._hass.states[entityId]?.attributes?.repeat;
          if (['off', 'one', 'all'].includes(latestRepeat) && latestRepeat !== summary.repeat_mode) return { retry: 5000 };
          if (!summary.items || (!read.suppression && (!previous || previous.inferred) &&
              (summary.repeat_mode === 'one' || (summary.repeat_mode === 'off' &&
                summary.items % 3 !== 0 && summary.items % 5 !== 0)))) return { noPattern: true };
          if (this._repeatQueueSnapshotReusable(read.snapshot, summary, read.fullAt)) {
            return { snapshot: { ...read.snapshot, currentKey: this._queueMediaKey(summary.current_item) } };
          }
          const snapshot = await this._readRepeatQueue(entityId, summary, current);
          return snapshot ? { snapshot, full: true } : { retry: 5000 };
        })(),
        new Promise((resolve, reject) => {
          request.cancel = () => {
            request.expired = true;
            clearTimeout(timeout);
            resolve(null);
          };
          timeout = setTimeout(() => {
            request.expired = true;
            reject(new Error('Queue verification timed out'));
          }, 15000);
        }),
      ]);
      if (!current()) return;
      if (result.retry) {
        retry(result.retry);
        return;
      }
      if (result.noPattern) {
        read.snapshot = null;
        read.retryAt = 0;
        if (this._repeatTargets.get(entityId)?.inferred) {
          this._clearRepeatTargets(entityId);
          changed = true;
        }
        return;
      }
      const snapshot = result.snapshot;
      const latest = this._hass.states[entityId]?.attributes || {};
      const local = this._repeatMediaIdentity(latest.media_content_id);
      if ((!local || snapshot.identities.has(local)) &&
          (!['off', 'one', 'all'].includes(latest.repeat) || latest.repeat === snapshot.mode)) {
        read.retryAt = 0;
        read.snapshot = snapshot;
        if (result.full) read.fullAt = Date.now();
        changed = this._applyQueueRepeat(entityId, snapshot, read);
      } else {
        read.snapshot = null;
        retry(5000);
      }
    } catch (_error) {
      if (sameContext()) retry(60000);
    } finally {
      clearTimeout(timeout);
      const valid = sameContext();
      if (read.request === request) {
        read.request = null;
        if (!valid) {
          read.nextAt = 0;
          read.signature = null;
        }
      }
      if (valid && changed) this._update();
    }
  }

  _clearRepeatTargets(entityId) {
    const target = this._repeatTargets.get(entityId);
    if (target && target.timer !== null) clearTimeout(target.timer);
    this._repeatTargets.delete(entityId);
  }

  _repeatTargetActive(target, state) {
    if (!['playing', 'paused', 'buffering'].includes(state?.state)) return false;
    const attrs = state.attributes || {};
    if (target.inferred) {
      if (!attrs.active_queue || String(attrs.active_queue) !== target.queueId) return false;
      if (['off', 'one', 'all'].includes(attrs.repeat) &&
          attrs.repeat !== (target.count === Infinity ? 'all' : 'off')) return false;
      const identity = this._repeatMediaIdentity(attrs.media_content_id);
      return !identity || target.identities.has(identity);
    }
    const matched = this._findMatchingLink(attrs.media_content_id, attrs.media_title);
    // Some players do not expose recognizable media metadata. In that case,
    // their active state is the best available evidence.
    return !matched || target.urls.has(matched.url);
  }

  _syncRepeatTargets(entityId, state) {
    if (this._expireInferredRepeat(entityId)) return;
    const target = this._repeatTargets.get(entityId);
    if (!target) return;
    if (this._repeatTargetActive(target, state)) {
      target.seenActive = true;
      if (target.timer !== null) {
        clearTimeout(target.timer);
        target.timer = null;
      }
      return;
    }
    if (target.timer !== null) return;
    // Allow time for the first track to start and for brief idle states
    // between tracks. Clear only if the latest state is still inactive
    // or identifies a different known track.
    target.timer = setTimeout(() => {
      if (this._repeatTargets.get(entityId) !== target) return;
      target.timer = null;
      if (!this._repeatTargetActive(target, this._hass?.states[entityId])) {
        this._clearRepeatTargets(entityId);
      }
      this._update();
    }, target.seenActive ? 1500 : 15000);
  }

  _syncRepeatMarker(button, target) {
    const marker = button.children[2];
    const url = button.dataset.stationUrl;
    const repeated = target?.inferred
      ? target.identities.has(button._jukeboxRepeatIdentity ??= this._localMediaIdentity(url))
      : target?.urls.has(url);
    const count = repeated ? target.count : 1;
    if (marker.hidden !== (count === 1)) marker.hidden = count === 1;
    if (count === 1 || marker.dataset.repeatCount === String(count)) return;
    marker.dataset.repeatCount = String(count);
    marker.children[0].hidden = count !== Infinity;
    marker.children[1].hidden = count === Infinity;
    marker.children[1].textContent = count === Infinity ? '' : count + '×';
    const label = count === Infinity ? 'Repeat indefinitely' : 'Repeat ' + count + ' times';
    marker.title = label;
    this._setChangedAttribute(marker, 'aria-label', label);
  }

  _update() {
    if (!this._built || !this._hass) return;

    // Track background speakers too, so switching tabs never erases their
    // state and stops/external station changes are reflected when returning.
    for (const { entity } of this._entityConfigs) {
      const player = this._hass.states[entity];
      this._syncStationSelection(entity, player);
      this._syncRepeatTargets(entity, player);
    }

    let state = this._hass.states[this._selectedSpeaker];
    if (!state) {
      const fallback = this._entityConfigs.find((entry) => this._hass.states[entry.entity]);
      if (!fallback) return;
      this._setMediaSelecting(false);
      this._selectedSpeaker = fallback.entity;
      state = this._hass.states[fallback.entity];
    }

    this._tabs?.querySelectorAll('.jukebox-speaker-tab').forEach((tab) => {
      const selected = tab.dataset.entityId === this._selectedSpeaker;
      tab.classList.toggle('selected', selected);
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    });

    const attrs = state.attributes || {};
    const hasVolume = Object.prototype.hasOwnProperty.call(attrs, 'volume_level');
    const hasMute = Object.prototype.hasOwnProperty.call(attrs, 'is_volume_muted');
    const muted = Boolean(attrs.is_volume_muted);

    const isActiveMedia = state.state === 'playing' || state.state === 'paused';
    const queueJob = this._mediaQueueJob?.entityId === this._selectedSpeaker ? this._mediaQueueJob : null;
    const pendingPlay = Boolean(this._playbackIntents.get(this._selectedSpeaker)?.pending);
    const showControls = (isActiveMedia && (hasVolume || hasMute)) || Boolean(queueJob) || pendingPlay;

    if (this._volumeControls) {
      this._volumeControls.hidden = !showControls;
    }

    if (this._volumeSliderContainer) {
      this._volumeSliderContainer.hidden = !hasVolume;
    }

    if (this._volumeSlider) {
      this._volumeSlider.value = Math.round((Number(attrs.volume_level) || 0) * 100);
      this._volumeSlider.disabled = muted;
    }

    if (this._muteButton) {
      this._muteButton.hidden = !hasMute;
      if (this._muteIcon) {
        this._muteIcon.setAttribute('icon', muted ? 'mdi:volume-off' : 'mdi:volume-high');
      }
    }

    if (this._volumeIndicator) {
      this._volumeIndicator.hidden = hasMute || !hasVolume;
    }

    if (this._stopButton) {
      this._stopButton.hidden = !hasVolume && !queueJob && !pendingPlay;
      this._stopButton.disabled = queueJob ? queueJob.stopRequested : !isActiveMedia && !pendingPlay;
    }

    const selectedUrl = this._stationSelections.get(this._selectedSpeaker)?.url;
    const matchedLink = selectedUrl ? this._linkIndex.get(selectedUrl) : null;

    if (this._config.show_media_title && this._mediaTitle) {
      const mediaTitle =
        (matchedLink && (matchedLink.name || matchedLink.url)) ||
        attrs.media_title ||
        '';
      this._mediaTitle.textContent = mediaTitle;
      this._mediaTitle.hidden = !isActiveMedia || !mediaTitle;
    }

    this._syncMediaSelection();
    const repeatTarget = this._repeatTargets.get(this._selectedSpeaker);
    for (const button of this._musicButtons) this._syncRepeatMarker(button, repeatTarget);
    for (const buttons of [this._stationButtons || [], this._musicButtons]) {
      for (const button of buttons) {
        const active = Boolean(selectedUrl) && button.dataset.stationUrl === selectedUrl;
        button.classList.toggle('active', active);
        if (button.getAttribute('role') !== 'checkbox') {
          this._setChangedAttribute(button, 'aria-pressed', String(active));
        }
      }
    }
    this._syncRepeatQueuePolling();
  }

  _styles() {
    return `
      jukebox-card,
      jukebox-card *,
      jukebox-card *::before,
      jukebox-card *::after {
        box-sizing: border-box;
      }

      jukebox-card {
        display: block;
        width: 100%;
        min-width: 0;
      }

      jukebox-card > ha-card.jukebox-card {
        display: block;
        width: 100%;
        min-width: 0;
        overflow: hidden;
      }

      .jukebox-content {
        display: block;
        width: 100%;
        min-width: 0;
      }

      .jukebox-speaker-tabs,
      .jukebox-source-tabs {
        display: flex;
        width: 100%;
        min-width: 0;
        min-height: 40px;
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: none;
        background-color: var(--divider-color, rgba(142, 142, 147, 0.3));
        color: var(--primary-text-color, #333);
      }

      .jukebox-speaker-tabs::-webkit-scrollbar,
      .jukebox-source-tabs::-webkit-scrollbar {
        display: none;
      }

      .jukebox-speaker-tab,
      .jukebox-source-tab {
        position: relative;
        flex: 1 0 auto;
        min-width: 0;
        height: 48px;
        margin: 0;
        padding: 0 18px;
        border: 0;
        border-radius: 0;
        outline: 0;
        background: transparent;
        color: inherit;
        font-family: inherit;
        font-size: 14px;
        font-weight: 500;
        line-height: 48px;
        text-align: center;
        white-space: nowrap;
        cursor: pointer;
        opacity: 0.78;
        -webkit-appearance: none;
        appearance: none;
      }

      .jukebox-speaker-tab.selected {
        opacity: 1;
      }

      .jukebox-speaker-tab.selected::after {
        content: '';
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 2px;
        background: currentColor;
      }

      /* The source tabs are a lighter, secondary navigation row. */
      .jukebox-source-tabs {
        background: transparent;
        min-height: 44px;
        padding: 2px 8px;
        gap: 8px;
        align-items: center;
      }

      .jukebox-source-tab {
        display: inline-flex;
        flex: 1 1 0;
        align-items: center;
        justify-content: center;
        gap: 8px;
        height: 40px;
        line-height: 40px;
        padding: 0 12px;
        border-radius: 6px;
        color: var(--primary-text-color);
        font-size: 14px;
        font-weight: 500;
        opacity: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        -webkit-tap-highlight-color: transparent;
      }

      .jukebox-source-indicator {
        position: relative;
        display: inline-block;
        flex: 0 0 16px;
        width: 16px;
        height: 16px;
        border: 1.5px solid currentColor;
        border-radius: 50%;
        color: var(--secondary-text-color, #666);
      }

      .jukebox-source-tab.selected .jukebox-source-indicator {
        color: var(--primary-color, #03a9f4);
      }

      .jukebox-source-tab.selected .jukebox-source-indicator::after {
        content: '';
        position: absolute;
        width: 8px;
        height: 8px;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        background-color: currentColor;
        border-radius: 50%;
      }

      .jukebox-source-label {
        display: block;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      /* Opt-in ordering uses the existing tab row; no reserved toolbar. */
      .jukebox-order-bar {
        display: flex;
        align-items: center;
        min-width: 0;
        width: 100%;
      }

      .jukebox-order-bar > .jukebox-speaker-tabs,
      .jukebox-order-bar > .jukebox-source-tabs {
        flex: 1 1 0;
        min-width: 0;
      }

      .jukebox-order-speakers {
        background-color: var(--divider-color, rgba(142, 142, 147, 0.3));
      }

      .jukebox-order-speakers > .jukebox-speaker-tabs {
        background: transparent;
      }

      .jukebox-order-toggle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 36px;
        width: 36px;
        height: 40px;
        margin: 0 8px 0 0;
        padding: 0;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--secondary-text-color, #666);
        cursor: pointer;
      }

      /* Align the 20px selection icon with the media checkbox column. */
      .jukebox-media-select-toggle {
        margin: 0;
        margin-inline-start: 8px;
      }

      .jukebox-order-toggle:disabled {
        opacity: 0.45;
        cursor: default;
      }

      .jukebox-order-toggle ha-icon,
      .jukebox-order-handle ha-icon {
        --mdc-icon-size: 20px;
        pointer-events: none;
      }

      .jukebox-order-handle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 26px;
        width: 26px;
        height: 32px;
        color: var(--secondary-text-color, #666);
        cursor: grab;
        touch-action: none;
        user-select: none;
      }

      /* Keep 44px media rows unchanged: 28px handle + 16px row padding. */
      .jukebox-music-row > .jukebox-order-handle {
        height: 28px;
      }

      .jukebox-order-editing [data-reorder-id] {
        cursor: default;
        user-select: none;
      }

      .jukebox-order-editing .jukebox-music-row[data-reorder-id] > ha-icon:last-of-type {
        display: none;
      }

      .jukebox-order-link-label {
        display: contents;
      }

      .jukebox-order-editing .jukebox-station-button[data-reorder-id] {
        gap: 4px;
        padding-inline: 4px;
      }

      .jukebox-order-editing .jukebox-order-link-label {
        display: block;
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }

      .jukebox-order-dragging {
        outline: 2px solid var(--primary-color, #03a9f4);
        outline-offset: -2px;
        opacity: 0.75;
      }

      .jukebox-order-dragging .jukebox-order-handle {
        cursor: grabbing;
      }

      .jukebox-order-toggle:focus-visible,
      .jukebox-order-editing .jukebox-station-button:focus-visible {
        outline: 2px solid var(--primary-color, #039be5);
        outline-offset: -2px;
      }

      .jukebox-media-row {
        display: flex;
        align-items: center;
        width: 100%;
        min-width: 0;
        min-height: 40px;
      }

      .jukebox-volume {
        direction: ltr;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: var(--ha-space-3, 12px);
        width: 100%;
        min-width: 0;
        padding-inline: var(--ha-space-2, 8px);
      }

      .jukebox-volume-slider-container {
        width: 100%;
        min-width: 0;
      }

      .jukebox-volume-slider-container ha-slider {
        width: 100%;
        min-width: 100px;
      }

      .jukebox-volume ha-icon-button {
        --ha-icon-button-size: 32px;
        --mdc-icon-size: 20px;
        flex: 0 0 auto;
        color: var(--primary-text-color);
      }

      .jukebox-volume .jukebox-volume-indicator {
        pointer-events: none;
      }

      .jukebox-media-player {
        display: flex;
        align-items: center;
        width: 100%;
        min-width: 0;
        padding: 4px 8px 2px;
      }

      .jukebox-media-title {
        display: flex;
        align-items: center;
        flex: 0 1 34%;
        max-width: 34%;
        min-width: 0;
        min-height: 40px;
        box-sizing: border-box;
        padding: 0 8px;
        color: var(--secondary-text-color);
        font-size: 12px;
        font-weight: 400;
        line-height: 16px;
        text-align: left;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .jukebox-media-title[hidden] {
        display: none;
      }

      .jukebox-media-player > .jukebox-media-row {
        flex: 1 1 auto;
        width: 100%;
      }

      .jukebox-media-player.with-title > .jukebox-media-row {
        flex: 1 1 0;
        width: auto;
      }

      .jukebox-station-list {
        display: flex;
        flex-flow: row wrap;
        align-items: stretch;
        width: 100%;
        min-width: 0;
        padding: 0 8px 10px;
        gap: 0;
      }

      .jukebox-station-list.fixed-columns {
        display: grid;
        grid-template-columns: repeat(var(--jukebox-columns), minmax(0, 1fr));
        align-items: stretch;
        width: 100%;
        padding: 4px 8px 10px;
        gap: 4px;
      }

      .jukebox-station-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 auto;
        height: 40px;
        min-width: 64px;
        max-width: 100%;
        margin: 0;
        padding: 0 12px;
        border: 0;
        border-radius: 6px;
        outline: 0;
        background: transparent;
        color: var(--primary-text-color);
        font-family: inherit;
        font-size: 14px;
        font-weight: 500;
        line-height: 40px;
        text-align: center;
        text-transform: uppercase;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
        -webkit-appearance: none;
        appearance: none;
        -webkit-tap-highlight-color: transparent;
      }

      .jukebox-station-button:hover {
        background: var(--secondary-background-color);
      }

      .jukebox-station-button.active,
      .jukebox-music-row.active {
        background-color: var(--jukebox-active-color, rgba(128, 128, 128, 0.18));
        color: var(--jukebox-active-text-color, var(--primary-text-color, #212121));
        box-shadow: none;
      }

      /* A subtle tint of the HA theme's foreground adapts to light/dark
         modes without turning the selected button into a solid dark fill. */
      @supports (background-color: color-mix(in srgb, black 14%, transparent)) {
        .jukebox-station-button.active,
        .jukebox-music-row.active {
          background-color: var(--jukebox-active-color,
            color-mix(in srgb, var(--primary-text-color, #212121) 14%, transparent));
        }
      }

      .jukebox-station-list.fixed-columns .jukebox-station-button {
        width: 100%;
        min-width: 0;
      }

      .jukebox-music-panel {
        padding: 0 8px 10px;
        min-width: 0;
      }

      /* Match the media rows: 8px inset, 20px icon, 12px gap and
         a 44px minimum height. Sibling buttons keep selection, playback
         and repeat separate, without nested interactive elements. */
      .jukebox-media-selection-bar {
        position: relative;
        container-type: inline-size;
        display: flex;
        align-items: stretch;
        width: 100%;
        min-width: 0;
        min-height: 44px;
        border-radius: 6px;
      }

      .jukebox-media-select-all,
      .jukebox-media-play-selected,
      .jukebox-media-repeat {
        display: flex;
        align-items: center;
        min-height: 44px;
        padding: 8px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--primary-text-color, #212121);
        font: inherit;
        font-size: 14px;
        text-align: left;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
      }

      .jukebox-media-select-all {
        flex: 0 0 auto;
        padding-inline-end: 12px;
      }

      .jukebox-media-play-selected {
        position: static;
        flex: 1 1 auto;
        min-width: 0;
        padding-inline-start: 0;
      }

      .jukebox-media-repeat {
        flex: 0 0 auto;
        padding-inline-start: 12px;
        color: var(--secondary-text-color, #666);
      }

      .jukebox-media-repeat-count {
        flex: 0 0 28px;
        width: 28px;
        padding: 0;
        justify-content: center;
        white-space: nowrap;
        font-size: 13px;
        font-weight: 500;
      }

      /* Keep the play icon centered in the full row at ordinary widths.
         In narrower cards center it in the remaining playback area so the
         repeat controls never cover it. */
      @container (max-width: 240px) {
        .jukebox-media-selection-bar.jukebox-repeat-options > .jukebox-media-play-selected {
          position: relative;
        }
      }

      @container (max-width: 180px) {
        .jukebox-media-repeat-count {
          flex-basis: 24px;
          width: 24px;
          font-size: 12px;
        }
        .jukebox-media-repeat:not(.jukebox-media-repeat-count) {
          padding-inline: 4px;
        }
        .jukebox-media-selection-bar.jukebox-repeat-options > .jukebox-media-play-selected {
          min-width: 32px;
          padding-inline: 0;
        }
      }

      .jukebox-media-repeat[aria-pressed="true"] {
        color: var(--primary-color, #03a9f4);
      }

      /* Center the circular play control across the entire row,
         preserving the separate select-all and playback hit areas. */
      .jukebox-media-play-selected::before,
      .jukebox-media-play-selected ha-icon {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        pointer-events: none;
      }

      .jukebox-media-play-selected::before {
        content: "";
        width: 32px;
        height: 32px;
        border-radius: 50%;
        background: var(--secondary-text-color, #666);
      }

      .jukebox-media-play-selected ha-icon {
        color: var(--card-background-color, var(--primary-background-color, #fff));
      }

      .jukebox-media-select-all[aria-checked="true"],
      .jukebox-media-select-all[aria-checked="mixed"],
      .jukebox-track-checked > ha-icon:first-child {
        color: var(--primary-color, #03a9f4);
      }

      .jukebox-media-play-selected ha-icon,
      .jukebox-media-select-all ha-icon,
      .jukebox-media-repeat ha-icon {
        flex: 0 0 auto;
        --mdc-icon-size: 20px;
      }

      .jukebox-media-select-all:hover:not(:disabled),
      .jukebox-media-play-selected:hover:not(:disabled),
      .jukebox-media-repeat:hover:not(:disabled) {
        background: var(--secondary-background-color, rgba(128,128,128,.08));
      }

      .jukebox-media-select-all:disabled,
      .jukebox-media-play-selected:disabled,
      .jukebox-media-repeat:disabled {
        opacity: 0.45;
        cursor: default;
      }

      .jukebox-media-select-all:focus-visible,
      .jukebox-media-play-selected:focus-visible,
      .jukebox-media-repeat:focus-visible {
        outline: 2px solid var(--primary-color, #039be5);
        outline-offset: -2px;
      }

      .jukebox-music-status {
        padding: 12px 8px;
        color: var(--secondary-text-color, #666);
        font-size: 13px;
        overflow-wrap: anywhere;
      }

      .jukebox-media-queue-status {
        padding: 4px 8px 8px;
      }

      .jukebox-music-list {
        max-height: 300px;
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        scrollbar-color: var(--divider-color, rgba(128, 128, 128, 0.3)) transparent;
      }

      /* Combined list uses the available viewport height calculated at
         runtime and scrolls only when the content exceeds that height. */
      .jukebox-combined-list {
        max-height: var(--jukebox-combined-max-height, 300px);
      }

      /* Chromium/WebKit use the explicit pixel width. The standard
         thin scrollbar is a fallback for browsers such as Firefox. */
      @supports selector(::-webkit-scrollbar) {
        .jukebox-music-list {
          scrollbar-width: auto;
          scrollbar-color: auto;
        }
      }

      .jukebox-music-list::-webkit-scrollbar {
        width: 5px;
        height: 5px;
      }

      .jukebox-music-list::-webkit-scrollbar-track {
        background: transparent;
      }

      .jukebox-music-list::-webkit-scrollbar-thumb {
        background: var(--divider-color, rgba(128, 128, 128, 0.3));
        border-radius: 8px;
      }

      .jukebox-music-row {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 44px;
        padding: 8px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--primary-text-color, #212121);
        font: inherit;
        font-size: 14px;
        text-align: left;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
      }

      .jukebox-music-row ha-icon {
        flex: 0 0 auto;
        --mdc-icon-size: 20px;
      }

      .jukebox-music-repeat-marker {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 auto;
        min-width: 20px;
        line-height: 20px;
        color: var(--primary-color, #039be5);
        font-size: 12px;
        font-weight: 500;
        white-space: nowrap;
      }

      .jukebox-music-row.active > .jukebox-music-repeat-marker {
        color: var(--jukebox-active-text-color, var(--primary-color, #039be5));
      }

      .jukebox-music-row[role="checkbox"] > .jukebox-music-repeat-marker,
      .jukebox-order-editing .jukebox-music-repeat-marker {
        display: none;
      }

      .jukebox-music-name {
        flex: 1;
        min-width: 0;
        text-overflow: ellipsis;
        white-space: nowrap;
        overflow: hidden;
      }

      .jukebox-music-row:hover:not(.active) {
        background: var(--secondary-background-color, rgba(128,128,128,.08));
      }

      .jukebox-music-parent {
        color: var(--secondary-text-color, #666);
        font-size: 13px;
      }

      .jukebox-speaker-tab:focus-visible,
      .jukebox-source-tab:focus-visible,
      .jukebox-music-row:focus-visible {
        outline: 2px solid var(--primary-color, #039be5);
        outline-offset: -2px;
      }

      .jukebox-error {
        padding: 16px;
        color: var(--error-color, #db4437);
      }

      jukebox-card [hidden] {
        display: none !important;
      }

      @media (max-width: 420px) {
        .jukebox-speaker-tab {
          padding: 0 12px;
          font-size: 13px;
        }

        .jukebox-volume {
          gap: 8px;
          padding-inline: 4px;
        }

        .jukebox-volume-slider-container ha-slider {
          min-width: 64px;
        }

        .jukebox-station-list,
        .jukebox-station-list.fixed-columns {
          padding-left: 6px;
          padding-right: 6px;
        }

        .jukebox-source-tab,
        .jukebox-station-button {
          padding: 0 8px;
          font-size: 13px;
        }
      }
    `;
  }
}

if (!customElements.get('jukebox-card')) {
  customElements.define('jukebox-card', JukeboxCard);
}

window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === 'jukebox-card')) {
  window.customCards.push({
    type: 'jukebox-card',
    name: 'Jukebox Card',
    preview: false,
    description: 'Jukebox Card for Home Assistant.',
  });
}
