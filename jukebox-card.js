/*
 * Jukebox Card for Home Assistant
 * Original project: https://github.com/lukx/home-assistant-jukebox
 *
 * Additional configuration options:
 * - entities: accepts entity ID strings or { entity, name } objects.
 *   name is optional and overrides the speaker's friendly name.
 * - columns: positive integer for a fixed number of grid columns.
 *   Omit to use the original-style wrapping layout.
 * - show_media_title: true to show the current media title (default: false).
 *   Configured station names are preferred when the URL, keys= value or
 *   media filename matches.
 * - media_content_type: tells the media player what kind of media to play.
 *   The default is audio/mp4. Set this only if your player needs another
 *   media type, such as audio/mpeg for MP3.
 *   Set it at the card level to apply to all stations, or inside a link
 *   to apply to that station only. A link's setting takes priority.
 *   Inside a link, type is also accepted as a shorter name; if both are
 *   set, media_content_type is used.
 *
 * Compatibility and layout improvements:
 * - Native speaker tabs and equal-height station buttons.
 * - Per-speaker station highlighting, with immediate feedback on selection.
 *   Override --jukebox-active-color and --jukebox-active-text-color to customize.
 * - Compact media row with volume controls and optional inline title.
 * - Volume indicator for players with volume but no mute support.
 * - Fixed 40px minimum media-row height; blank when controls are hidden.
 */

class JukeboxCard extends HTMLElement {
  constructor() {
    super();
    this._hass = null;
    this._config = null;
    this._selectedSpeaker = null;
    this._entityConfigs = [];
    this._stationSelections = new Map();
    this._built = false;
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.entities) || config.entities.length === 0) {
      throw new Error('You need to define your media player entities');
    }
    if (!Array.isArray(config.links)) {
      throw new Error('You need to define links');
    }

    const showMediaTitle = config.show_media_title === true;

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

    this._config = {
      ...config,
      show_media_title: showMediaTitle,
    };
    this._entityConfigs = entityConfigs;
    for (const [entityId, selection] of this._stationSelections) {
      if (!entityConfigs.some((entry) => entry.entity === entityId) ||
          !config.links.some((link) => link?.url === selection.url)) {
        this._stationSelections.delete(entityId);
      }
    }

    if (this._built) {
      this._built = false;
      this._selectedSpeaker = null;
      this.replaceChildren();
      if (this._hass) this._build();
    }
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
    const columns = Number.isInteger(Number(this._config?.columns)) && Number(this._config.columns) > 0
      ? Number(this._config.columns)
      : 3;
    const rows = Math.max(1, Math.ceil((this._config?.links?.length || 0) / columns));
    return Math.max(3, 2 + rows);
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
    content.appendChild(this._buildSpeakerTabs(validEntities));
    content.appendChild(this._buildMediaPlayerSection());
    content.appendChild(this._buildStationList());

    card.appendChild(content);
    this.appendChild(card);
    this._built = true;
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

  _buildStationList() {
    const list = document.createElement('div');
    list.className = 'jukebox-station-list';

    const columns = Number(this._config.columns);
    if (Number.isInteger(columns) && columns > 0) {
      list.classList.add('fixed-columns');
      list.style.setProperty('--jukebox-columns', String(columns));
    }

    this._stationButtons = [];

    this._config.links.forEach((link) => {
      if (!link || !link.url) return;

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jukebox-station-button';
      button.textContent = link.name || link.url;
      button.title = link.name || link.url;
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
        if (previousSelection) {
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

  _findMatchingLink(...values) {
    const candidates = values.filter(Boolean).map((value) => String(value).trim());
    if (!candidates.length) return null;

    // Prefer exact URL or station-name matches before the looser identity
    // comparison, which can be ambiguous for generic stream filenames.
    for (const candidate of candidates) {
      const exact = this._config.links.find((link) => link?.url === candidate);
      if (exact) return exact;
    }
    for (const candidate of candidates) {
      const byName = this._config.links.find((link) =>
        link?.url && typeof link.name === 'string' &&
        link.name.trim().toLowerCase() === candidate.toLowerCase());
      if (byName) return byName;
    }

    const identities = candidates.map((value) => this._stationIdentity(value));
    return this._config.links.find((link) => {
      if (!link?.url) return false;
      const linkIdentity = this._stationIdentity(link.url);
      return identities.includes(linkIdentity);
    }) || null;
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
    const matchedLink = selectedUrl
      ? this._config.links.find((link) => link?.url === selectedUrl)
      : null;

    if (this._config.show_media_title && this._mediaTitle) {
      const mediaTitle =
        (matchedLink && (matchedLink.name || matchedLink.url)) ||
        attrs.media_title ||
        '';
      this._mediaTitle.textContent = mediaTitle;
      this._mediaTitle.hidden = !isActiveMedia || !mediaTitle;
    }

    this._stationButtons?.forEach((button) => {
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

      .jukebox-speaker-tabs {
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

      .jukebox-speaker-tabs::-webkit-scrollbar {
        display: none;
      }

      .jukebox-speaker-tab {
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

      .jukebox-station-button.active {
        background-color: var(--jukebox-active-color, rgba(128, 128, 128, 0.18));
        color: var(--jukebox-active-text-color, var(--primary-text-color, #212121));
        box-shadow: none;
      }

      /* A subtle tint of the HA theme's foreground adapts to light/dark
         modes without turning the selected button into a solid dark fill. */
      @supports (background-color: color-mix(in srgb, black 14%, transparent)) {
        .jukebox-station-button.active {
          background-color: var(--jukebox-active-color,
            color-mix(in srgb, var(--primary-text-color, #212121) 14%, transparent));
        }
      }

      .jukebox-station-list.fixed-columns .jukebox-station-button {
        width: 100%;
        min-width: 0;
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

        .jukebox-station-list,
        .jukebox-station-list.fixed-columns {
          padding-left: 6px;
          padding-right: 6px;
        }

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
