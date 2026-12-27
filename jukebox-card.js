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
 * - show_media_title: show the current media title (default: false).
 * - media_content_type: default media type for links (audio/mp4).
 *   Can be overridden per link using media_content_type or type.
 *
 * Media browsing:
 * - Supports subfolders and automatic refresh on tab entry.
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
    if (this._built && this._config?.source_layout === 'list' &&
        this._musicList && !this._musicLoading) {
      this._loadMusic(true);
    }
  }

  disconnectedCallback() {
    this._stopListRefresh();
    this._stopListHeight();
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

    this._stopListHeight();
    this._combinedMaxHeight = 300;
    this._config = {
      ...config,
      show_media_title: showMediaTitle,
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
    content.appendChild(this._buildSpeakerTabs(validEntities));
    if (!combined) content.appendChild(this._buildSourceTabs());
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

  _buildMusicPanel(combined = false) {
    const panel = document.createElement('div');
    panel.className = 'jukebox-music-panel';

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
      (scroll || panel).append(status, list);
      this._musicStatus = status;
      this._musicList = list;
    }
    this._musicScroll = scroll || this._musicList;
    return panel;
  }

  _setMusicStatus(message) {
    this._musicStatus.textContent = message;
    this._musicStatus.hidden = !message;
  }

  _prepareMusicList() {
    this._musicList.replaceChildren();
    this._musicButtons = [];
    // No dedicated toolbar: show a parent navigation row only in a subfolder.
    if (this._musicPath.length > 1) {
      const back = this._buildMusicRow('Parent folder', 'mdi:arrow-left');
      back.classList.add('jukebox-music-parent');
      back.title = 'Current folder: ' + this._musicPath.slice(1).map((part) => part.title).join(' / ');
      back.setAttribute('aria-label', 'Parent folder');
      back.addEventListener('click', () => {
        if (this._musicPath.length > 1) {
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
    if (background && this._musicLoading) return;
    const request = ++this._musicRequest;
    this._musicLoading = true;
    if (!background) {
      this._musicSignature = null;
      this._prepareMusicList();
      this._setMusicStatus('Loading music…');
    }

    try {
      // Use HA's authenticated media browser rather than public /local URLs.
      const result = await this._hass.callWS({
        type: 'media_source/browse_media',
        media_content_id: folder.id,
      });
      if (request !== this._musicRequest) return;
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
          this._musicPath.push({ id: item.media_content_id, title: item.title || 'Folder' });
          this._loadMusic();
        });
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
        const button = this._buildMusicRow(link.name, 'mdi:music-note', 'mdi:play');
        button.dataset.stationUrl = link.url;
        button.dataset.mediaContentType = link.media_content_type;
        button.addEventListener('click', () => this._playStation(button));
        this._musicButtons.push(button);
        this._musicList.appendChild(button);
      }

      this._musicSignature = signature;
      this._setMusicStatus(emptyMessage);
      if (background && scroll && Number.isFinite(scrollTop)) scroll.scrollTop = scrollTop;
      this._update();
    } catch (error) {
      if (request !== this._musicRequest) return;
      this._setMusicStatus(background && this._musicSignature !== null
        ? 'Unable to refresh media. Showing the last available list.'
        : 'Unable to load music. Check the folder path and Media Source configuration.');
      console.warn('Jukebox: media browse failed', error);
    } finally {
      if (request === this._musicRequest) this._musicLoading = false;
    }
  }

  _buildMusicRow(title, leadingIcon, trailingIcon) {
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

    const columns = Number(this._config.columns);
    if (!asRows && Number.isInteger(columns) && columns > 0) {
      list.classList.add('fixed-columns');
      list.style.setProperty('--jukebox-columns', String(columns));
    }

    this._stationButtons = [];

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
      list.appendChild(button);
    });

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
    const selection = this._stationSelections.get(this._selectedSpeaker);
    if (selection) selection.pendingUntil = 0;
    this._hass.callService('media_player', 'media_stop', {
      entity_id: this._selectedSpeaker,
    });
  }

  _setVolume(value) {
    if (!this._selectedSpeaker || Number.isNaN(value)) return;
    this._hass.callService('media_player', 'volume_set', {
      entity_id: this._selectedSpeaker,
      volume_level: Math.max(0, Math.min(1, value)),
    });
  }

  _playStation(button) {
    const entityId = this._selectedSpeaker;
    if (!entityId) return;

    // HA may report the previous station (or no media_content_id) while
    // play_media is starting. Remember the requested station per speaker.
    const previousSelection = this._stationSelections.get(entityId);
    const selection = {
      url: button.dataset.stationUrl,
      pendingUntil: Date.now() + 15000,
    };
    this._stationSelections.set(entityId, selection);
    this._update();

    // Do not leave a failed or unconfirmed play request highlighted forever.
    const onFailure = (error) => {
      if (this._stationSelections.get(entityId) === selection) {
        if (previousSelection && this._linkIndex.has(previousSelection.url)) {
          this._stationSelections.set(entityId, previousSelection);
        } else {
          this._stationSelections.delete(entityId);
        }
        this._update();
      }
      console.warn('Jukebox: play_media failed', error);
    };

    try {
      Promise.resolve(this._hass.callService('media_player', 'play_media', {
        entity_id: entityId,
        media_content_id: selection.url,
        media_content_type: button.dataset.mediaContentType || 'audio/mp4',
      })).catch(onFailure);
    } catch (error) {
      onFailure(error);
    }

    setTimeout(() => {
      if (this._stationSelections.get(entityId) === selection &&
          selection.pendingUntil) {
        this._update();
      }
    }, 15000);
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

  _cacheMusicFolder(folderId, directories, links) {
    const nextDirectories = new Set(directories.map((item) => item.media_content_id));
    const previous = this._musicFolders.get(folderId);
    const removed = [...(previous?.directories || [])]
      .filter((id) => !nextDirectories.has(id));

    // Forget deleted subfolders and their cached descendants, but keep
    // previously browsed folders that still exist.
    while (removed.length) {
      const id = removed.pop();
      const cached = this._musicFolders.get(id);
      if (!cached || id === folderId) continue;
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
    const localIdentity = this._localMediaIdentity(id);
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
      // Certain integrations omit or rewrite the stream URL or title.
      // Keep this speaker's last known station until playback stops or
      // the player reports another recognizable station.
      selection.pendingUntil = 0;
    } else if (!active) {
      // Idle/off/stopped players must not retain an old playback highlight.
      this._stationSelections.delete(entityId);
    }
  }

  _update() {
    if (!this._built || !this._hass) return;

    // Track background speakers too, so switching tabs never erases their
    // state and stops/external station changes are reflected when returning.
    for (const { entity } of this._entityConfigs) {
      this._syncStationSelection(entity, this._hass.states[entity]);
    }

    let state = this._hass.states[this._selectedSpeaker];
    if (!state) {
      const fallback = this._entityConfigs.find((entry) => this._hass.states[entry.entity]);
      if (!fallback) return;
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
    const showControls = isActiveMedia && (hasVolume || hasMute);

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
      this._stopButton.hidden = !hasVolume;
      this._stopButton.disabled = !isActiveMedia;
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

    [...(this._stationButtons || []), ...this._musicButtons].forEach((button) => {
      const active = Boolean(selectedUrl) && button.dataset.stationUrl === selectedUrl;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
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

      .jukebox-music-status {
        padding: 12px 8px;
        color: var(--secondary-text-color, #666);
        font-size: 13px;
        overflow-wrap: anywhere;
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
