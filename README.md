# FeckOff - Discord Server Management Plugin

A BetterDiscord plugin for finding and dealing with annoying Discord servers. Monitor which servers are pinging you the most, then mute or leave them in bulk.

## Why?

You're in 100 servers. Your notifications are constantly blowing up. But which servers are actually the problem? FeckOff lets you monitor incoming pings in real-time so you can identify the culprits, then mass-mute or mass-leave them without clicking through Discord's menus 50 times.

Or flip it around - you muted everything ages ago and now you want to unmute the servers you actually care about. Same deal, just in reverse.

## Features

### Live Notification Monitoring ("Listen" Mode)
The core feature - track which servers are pinging you in real-time. Switch to the "Listen" tab and watch the message counts roll in. Now you know exactly which servers to deal with.

**Note:** Only tracks servers that actually notify you. Muted servers won't appear since Discord doesn't send notification events for them.

### Bulk Server Leave
Identified the annoying servers? Leave them all at once:
- 3-second countdown before leaving
- Checkbox confirmation for 1-2 servers
- Type-to-confirm for 3+ servers (prevents accidents)
- Automatic rate-limit handling with exponential backoff
- Can't accidentally leave servers you own

### Bulk Server Muting
Mute or unmute multiple servers at once with customizable settings:
- Mute duration: 15 min, 1 hr, 3 hrs, 8 hrs, 24 hrs, or indefinitely
- Notification level: All messages, only @mentions, or nothing
- Suppress @everyone/@here mentions
- Suppress role mentions
- Toggle mobile push notifications

## Installation

1. Install [BetterDiscord](https://betterdiscord.app/) if you haven't already
2. Download `FeckOff.plugin.js`
3. Place it in your BetterDiscord plugins folder:
   - Windows: `%appdata%/BetterDiscord/plugins`
   - Mac: `~/Library/Application Support/BetterDiscord/plugins`
   - Linux: `~/.config/BetterDiscord/plugins`
4. Enable the plugin in Discord's plugin settings

## Usage

### Opening the Settings Panel
- Use the keyboard shortcut (default: `Ctrl+Shift+F`)
- Or click the plugin settings in BetterDiscord

### Quick Leave
Hold the configured key (default: `Backspace`) and click on any server icon in your server list to instantly leave it.

### Bulk Operations
1. Open the settings panel
2. Use search/sort to find servers
3. Select servers using checkboxes (or "Select All")
4. Click "Leave Selected" or "Mute Selected"
5. Confirm your action

## Configuration

| Setting | Description | Default |
|---------|-------------|---------|
| Settings Shortcut | Keyboard combo to open settings | Ctrl+Shift+F |
| Leave Key | Hold this key + click server to leave | Backspace |
| Sort Mode | How to sort the server list | A-Z |

## Rate Limiting

The plugin handles Discord's rate limits automatically:
- Progressive delays between operations (1.5s to 3min)
- Random jitter to avoid detection patterns
- Automatic retry on failure
- Progress tracking with cancel option

## License

MIT

---

Made by YouStayGold
