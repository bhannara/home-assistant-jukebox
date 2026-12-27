# Jukebox Card for Home Assistant

> Originally created by [@lukx](https://github.com/lukx) as [home-assistant-jukebox](https://github.com/lukx/home-assistant-jukebox). This fork extends the original card with local media browsing and additional playback controls.

A compact custom dashboard card for playing radio stations, other media links, and local music on Home Assistant media players. Select a speaker, choose what to play, and adjust its volume independently for each room.

## Features

- Configurable media links, including internet radio streams.
- Multiple speakers with optional custom names.
- Two source layouts: separate **Links** and **Media** tabs, or a combined list.
- Local audio browsing with subfolders and automatic refresh.
- Optional current media title, fixed link-grid columns, and configurable media types.
- Drag-to-reorder lists, with browser-local storage and a reset option.
- Selection of individual or all tracks in a folder for queue-based playback, with optional repeat.
- Theme-aware playback highlighting and controls.

Designed for Home Assistant 2025.5 and later. Playback capabilities depend on the selected media player.

## Screenshot

[View the original Jukebox Card screenshot](https://github.com/lukx/home-assistant-jukebox/blob/master/screenshot.png) (upstream version).

## Installation

### Using HACS (recommended)

1. Install [HACS](https://www.hacs.dev/) if you have not already done so.
2. Open HACS in Home Assistant and select **Custom repositories** from the three-dot menu.
3. Enter the GitHub URL of **this fork** and choose **Dashboard** (called Lovelace or Frontend in older HACS versions).
4. Add the repository, select Jukebox Card, and download it.
5. Make sure the dashboard resource is registered, then refresh your browser.

The resource is typically `/hacsfiles/home-assistant-jukebox/jukebox-card.js` when the repository is named `home-assistant-jukebox`.

### Manual installation

1. Download `jukebox-card.js` from this repository.
2. Copy it to `/config/www/jukebox-card.js`.
3. Under **Settings → Dashboards → Resources** (in the three-dot menu), add the resource as a JavaScript module:

   | URL | Type |
   | --- | --- |
   | `/local/jukebox-card.js` | JavaScript module |

   If you manage resources through YAML, use the equivalent resource entry:

   ```yaml
   - url: /local/jukebox-card.js
     type: module
   ```

   See [Managing dashboards](https://www.home-assistant.io/dashboards/dashboards/) for resource configuration. Do not register the HACS and manual copies at the same time.

4. Refresh the dashboard. If a browser still loads an old version after updating, clear its cache or change the resource URL's version query string.

## Configuration

Add a **Manual** card in the dashboard editor and paste the configuration below. The same card configuration can be placed under `cards:` in a YAML dashboard.

### Basic example

```yaml
type: custom:jukebox-card
entities:
  - media_player.living_room
  - entity: media_player.kitchen
    name: Kitchen
links:
  - url: http://streams.greenhost.nl:8080/jazz
    name: Concertzender Jazz
  - url: http://stream.srg-ssr.ch/m/rsj/mp3_128
    name: Radio Swiss Jazz
source_layout: tabs
columns: 2
show_media_title: true
```

Replace the example entity IDs and stream URLs with your own. Radio streams can be found through [Radio Browser](https://www.radio-browser.info/).

### Configuration options

| Option | Default | Description |
| --- | --- | --- |
| `type` | Required | `custom:jukebox-card`. |
| `entities` | Required | A non-empty list of media player entity IDs, or objects with `entity` and an optional `name` alias. |
| `links` | Required | A list of objects with `url` and optional `name`. Use `[]` for a media-only card. |
| `source_layout` | `tabs` | `tabs` for separate source tabs; `list` for links followed by media in a scrollable list. |
| `links_tab_name` | `Links` | Label for the links tab. |
| `media_tab_name` | `Media` | Label for the media tab. |
| `media_folder` | See below | Home Assistant Media Source folder ID. Defaults to `media-source://media_source/local` in tabs mode; omit in list mode to show links only. |
| `columns` | Automatic | Positive integer specifying the number of link-grid columns in tabs mode. |
| `allow_reorder` | `false` | Enable list order editing and reset. |
| `reorder_id` | Configured speakers | Optional unique ID for independent saved list orders. |
| `show_media_title` | `false` | Display the current media title. |
| `media_content_type` | `audio/mp4` | Default content type for links. Override per link with `media_content_type` or `type`. |

## Local media

The card uses Home Assistant's [Media Source](https://www.home-assistant.io/integrations/media_source/) integration. Media stored in Home Assistant can be browsed directly, including subfolders.

For example, if your files are in `/config/www/media/child-music`, add or merge the following into `configuration.yaml`:

```yaml
homeassistant:
  media_dirs:
    media: /config/www/media
```

Restart Home Assistant after changing its media directory configuration. Use the directory key and its relative folder path in the card:

```yaml
media_folder: media-source://media_source/media/child-music
```

For the default local media directory, use an ID such as `media-source://media_source/local/music`. Files in `/config/www` are also served under `/local/`; choose a media directory outside `www` for private files.

### Combined list example

```yaml
type: custom:jukebox-card
entities:
  - media_player.living_room
links:
  - url: http://streams.greenhost.nl:8080/jazz
    name: Concertzender Jazz
source_layout: list
media_folder: media-source://media_source/media/child-music
allow_reorder: true
show_media_title: true
```

Configured links appear first, followed by folders and audio tracks. The media listing refreshes when entering the Media tab in tabs mode, and periodically (every 60 seconds while the card and document are active) in list mode.

For a links-only card, use `source_layout: list` without `media_folder`. For a media-only card, use an empty `links: []` with a media folder.

## List reordering

Set `allow_reorder: true` to show the order editor.

1. Select the sort icon to enter edit mode.
2. Drag items using their handles, or use the arrow keys on a focused item.
3. Select the check icon to finish, or use the reset icon in edit mode to restore the original order.

Link order and each media folder's order are stored separately in the current browser, not in the Home Assistant YAML configuration. The default order follows the YAML link order and, for media, folders first followed by items sorted by name.

In list mode, the reset option restores the link list and the currently open media folder. Set a distinct `reorder_id` on cards that use the same speakers but need independent order preferences.

## Multi-track playback and repeat

Multi-track selection is available on media players that support queueing, such as supported [Music Assistant](https://www.music-assistant.io/) players. Use the Music Assistant media player entity when playing through Music Assistant.

1. Open the desired media folder and select the checkbox icon to enter selection mode.
2. Select individual tracks or use the top checkbox to select all playable tracks in the current folder.
3. Optionally enable the repeat icon if the player supports repeat.
4. Select the centered play button to start playback.

Only tracks in the current folder are included; links and subfolders are not selected. The first track replaces the existing queue and the remaining tracks are added in visible list order. The player's shuffle setting still applies.

Repeat loops the selected queue, including a single selected track. The card requests repeat to be turned off for ordinary playback, non-repeating selection, and when stopping. If repeat cannot be confirmed, the card reports a warning without blocking playback. Repeat is a player setting, so playback initiated outside the card may use the player's current setting.

A separate Music Assistant media library is not required when the player supports playback of Home Assistant Media Source items. Wait until queue submission and repeat setting finish before closing the dashboard.

## Theme customization

Playback highlighting follows the current Home Assistant theme. Override these CSS custom properties through your theme if desired:

| CSS variable | Purpose |
| --- | --- |
| `--jukebox-active-color` | Background of the playing link or media row. |
| `--jukebox-active-text-color` | Text and icon color of the playing row. |

Source selection, checkboxes, and the repeat indicator use the theme's primary color.

## Acknowledgements

Thanks to [@lukx](https://github.com/lukx) for the original [Jukebox Card](https://github.com/lukx/home-assistant-jukebox), and to the Home Assistant project, [Bob_NL](https://community.home-assistant.io/u/Bob_NL), and the contributors to the [Chromecast Radio](https://community.home-assistant.io/t/chromecast-radio-with-station-and-player-selection/12732) discussion that inspired the original card.
